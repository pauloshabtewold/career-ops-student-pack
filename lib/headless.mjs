// One way to call a model without a person watching, shared by every new caller (cover letters, outreach drafts,
// unknown questions, reviewer, outcome classification). It keeps the lockdown the daily triage proved: no tools, project
// settings only, no MCP servers, the CLAUDE.md exclusion, an empty temp folder and the prompt on stdin, so posting or
// mail text cannot make the model act and the fixed token cost per call is the same for every student. Every call
// appends a usage-ledger row with the tokens the agent reported, a failed or timed-out call too.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODEX_DISABLED_FEATURES, CODEX_EXTRA_FLAGS, agentCallOptions, quoteIf, resolveAgentPath, shellForm } from './agent.mjs';
import { leverOpts, resolve as resolveLever } from './levers.mjs';
import { runText } from './run.mjs';
import { withTempDir } from './temp-dir.mjs';
import { ConfigError, loadStudentConfig } from './config.mjs';
import { capLine, capStatus, clampDetail, effectiveCap, UsageCapError } from './shared/usage-cap.mjs';
import { writeAtomic } from './tsv.mjs';
import { append, ledgerRow, read as readLedger, tokensOf } from './usage-ledger.mjs';

const PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// Spawn error codes of an agent binary that never ran.
const NEVER_STARTED = new Set(['ENOENT', 'EACCES']);
// Drafting runs at the mid tier, and every spend_tier runs triage, the reviewer and the inbox pass on sonnet (premium
// only raises the effort). opus needs allowTop: the A/B judge (once per comparison) and the one posting re-check a
// student asks for in a session (daily-triage --recheck --model opus).
export const MID = Object.freeze({ claude: 'sonnet', codex: 'medium' });
export const JUDGE_MODEL = 'opus';
// Sonnet floor for every Claude call: a model name below Sonnet (haiku in any spelling) runs as sonnet, so no config or
// caller can pick a weaker model. Codex calls are untouched.
export const claudeFloor = (model) => (/haiku/i.test(String(model ?? '')) ? MID.claude : model);

// A headless agent call failed or was refused.
export class HeadlessError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'HeadlessError';
    this.cause = cause;
  }
}

// Claude's usage object (claude -p --output-format json, or the result event of stream-json) as ledger columns. Every
// caller goes through this one mapping so a change in the CLI's usage fields is fixed in one place.
export const normalizeUsage = (u) => (u ? { input: u.input_tokens ?? 0, cache_read: u.cache_read_input_tokens ?? 0, cache_write: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0 } : null);

// claude -p --output-format json: result text, usage, and modelUsage keyed by the resolved model id.
// A reply that is not JSON (an older client or a wrapper script) keeps its text and is recorded as unmeasured.
// is_error true (a rate limit, no credit, a lapsed login) sets error to the first line of the result text, so runHeadless
// throws and logs a failed call instead of handing that text to the caller as the answer; the usage it reported is kept.
export function parseClaude(stdout) {
  let obj;
  try {
    obj = JSON.parse(stdout);
  } catch {
    return { text: String(stdout ?? ''), model: null, usage: null };
  }
  return {
    text: String(obj.result ?? ''),
    model: Object.keys(obj.modelUsage ?? {}).join(',') || null,
    usage: normalizeUsage(obj.usage),
    ...(obj?.is_error ? { error: String(obj.result ?? '').split('\n')[0] || 'no result text' } : {}),
  };
}

// codex exec --json: usage arrives on turn.completed events, summed over the call. input is codex's input_tokens as
// reported (cached input included); cache_read records the cached share of it.
export function parseCodex(stdout) {
  let usage = null;
  let text = '';
  let model = null;
  for (const line of String(stdout).split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.model) model = ev.model;
    if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') text = String(ev.item.text ?? '');
    if (ev.type === 'turn.completed' && ev.usage) {
      usage ??= { input: 0, cache_read: 0, cache_write: 0, output: 0 };
      usage.input += ev.usage.input_tokens ?? 0;
      usage.cache_read += ev.usage.cached_input_tokens ?? 0;
      usage.output += ev.usage.output_tokens ?? 0;
    }
  }
  return { text, model, usage };
}

// json false keeps the plain-text reply for a caller whose argv is pinned elsewhere; its ledger row then says unmeasured.
export function claudeArgs({ model, shell, packRoot = PACK_ROOT, json = true }) {
  const settings = join(packRoot, 'templates', 'triage-claude-settings.json');
  return ['-p', '--tools', shell ? '""' : '', '--setting-sources', 'project', '--strict-mcp-config', '--settings', quoteIf(shell, settings), '--model', model, ...(json ? ['--output-format', 'json'] : [])];
}

// argv for codex exec: no approval prompts, ephemeral session, read-only sandbox.
export function codexArgs({ effort, tmp, out, shell }) {
  return [
    '-a', 'never', 'exec', '--json', '--ephemeral', '--skip-git-repo-check', ...CODEX_EXTRA_FLAGS, '-s', 'read-only', '--color', 'never',
    ...CODEX_DISABLED_FEATURES.flatMap((f) => ['--disable', f]),
    '-c', `model_reasoning_effort=${effort}`, '-C', quoteIf(shell, tmp), '-o', quoteIf(shell, out), '-',
  ];
}

function callOnce({ agent, agentPath, model, effort, prompt, runner, platform, packRoot, tempPrefix, json, timeoutMs }) {
  const shell = shellForm(agentPath, platform);
  return withTempDir(tempPrefix ?? `headless-${agent}-`, (tmp) => {
    const base = agentCallOptions({ cwd: tmp, prompt, shell, agentPath });
    // A caller's shorter per-call limit; the agent limit stays the ceiling.
    const opts = timeoutMs ? { ...base, timeout: Math.min(timeoutMs, base.timeout) } : base;
    if (agent === 'claude') return parseClaude(runner(quoteIf(shell, agentPath), claudeArgs({ model, shell, packRoot, json }), opts));
    const out = join(tmp, 'last.txt');
    const parsed = parseCodex(runner(quoteIf(shell, agentPath), codexArgs({ effort, tmp, out, shell }), opts));
    const last = existsSync(out) ? readFileSync(out, 'utf8') : '';
    return { ...parsed, text: last.trim() ? last : parsed.text };
  });
}

// templates/headless-brief.md without its comment: the lean instructions lever T10 puts in place of a caller's own.
export const leanBrief = (packRoot = PACK_ROOT) => readFileSync(join(packRoot, 'templates', 'headless-brief.md'), 'utf8').replace(/<!--[\s\S]*?-->\s*/, '').trim();

// Tuning levers on the prompt and the call, each off until the pack's docs/lever-verdicts.json records a pass; off, the
// prompt and effort are exactly the caller's. T10 replaces the caller's standard instruction block (instructions, a
// passage of the prompt) with templates/headless-brief.md; T11 adds the tested word limit and asks for no reasoning
// text; T12 runs codex bulk steps at low effort (web search is already off in CODEX_EXTRA_FLAGS, and the empty temp
// folder loads no AGENTS file).
export function applyPromptLevers({ prompt, instructions = '', wordLimit = null, packRoot = PACK_ROOT, levers = leverOpts(packRoot) }) {
  let out = String(prompt ?? '');
  if (instructions && out.includes(instructions) && resolveLever('T10', levers).on) out = out.replace(instructions, leanBrief(packRoot));
  const t11 = resolveLever('T11', levers);
  if (wordLimit && t11.on) out = `${out}\n\nAnswer in at most ${Number(t11.value) || wordLimit} words. No reasoning, no preamble.`;
  return out;
}

// The codex effort of a call: low for a bulk step only while T12 is on, else the caller's effort (medium when unset).
// Takes (agent, bulk, effort, levers) or one object { agent, bulk, effort, levers | verdicts, overrides }; levers may
// be an object with an isOn(id) function, lever options or a verdict file object.
export function bulkEffort(agent, bulk, effort, levers) {
  if (typeof levers?.isOn === 'function') return agent === 'codex' && bulk && levers.isOn('T12') ? 'low' : (effort ?? MID.codex);
  const a = typeof agent === 'object' && agent !== null ? agent : { agent, bulk, effort, levers };
  const opts = a.levers ?? (a.verdicts !== undefined ? { verdicts: a.verdicts, overrides: a.overrides ?? {} } : leverOpts());
  const leverArg = opts && 'levers' in opts && !('verdicts' in opts) ? { verdicts: opts, overrides: {} } : opts;
  const given = a.effort ?? MID.codex;
  return a.agent === 'codex' && a.bulk && resolveLever('T12', leverArg).on ? 'low' : given;
}

// Daily usage cap (lib/shared/usage-cap.mjs). The config is read from cfgRoot = root ?? dirname(dataDir): no caller
// passes root, and dataDir is <root>/data in every default layout, so a lowered usage_cap applies without threading root
// through each caller. A missing config/student.yml or a ConfigError gives DEFAULT_CAP (the caller's own config load
// reports a broken file); a --data-dir outside the root also falls back to DEFAULT_CAP, never above it.
async function resolveCap(root, dataDir) {
  try {
    const cfg = await loadStudentConfig({ root: root ?? dirname(dataDir) });
    return effectiveCap(cfg?.usage_cap);
  } catch (err) {
    if (err instanceof ConfigError) return effectiveCap(null);
    throw err;
  }
}

const MARKER_FILE = 'usage-cap.json';

function readMarker(dataDir) {
  try {
    return JSON.parse(readFileSync(join(dataDir, MARKER_FILE), 'utf8'));
  } catch {
    return {};
  }
}

// Each kind (ping, stop, clamp) is logged once per date: data/usage-cap.json records the last date per kind, so the
// run-log is never re-scanned. The line also goes to stderr for a person watching.
function noteOnce(dataDir, kind, date, line) {
  const marker = readMarker(dataDir);
  if (marker[kind] === date) return;
  mkdirSync(dataDir, { recursive: true });
  appendFileSync(join(dataDir, 'run-log.md'), `- ${new Date().toISOString()} ${line}\n`);
  process.stderr.write(`${line}\n`);
  writeAtomic(join(dataDir, MARKER_FILE), `${JSON.stringify({ ...marker, [kind]: date })}\n`);
}

// Today's cap status for a data dir, logging a clamped config value once a day. The pack loader's clampConnectLimits
// has no data dir and writes no log, so the usage_cap clamp line is written here.
export async function usageCapStatus({ dataDir, root = null, date }) {
  const { cap, clamped } = await resolveCap(root, dataDir);
  const rows = await readLedger(dataDir, { from: date, to: date });
  const status = capStatus(rows, { date, cap, tokensOf });
  if (clamped.length) noteOnce(dataDir, 'clamp', date, capLine(status, 'clamp', clamped.map(clampDetail).join(', ')));
  return status;
}

/**
 * runHeadless({ agent, model?, effort?, prompt, step, feature, dataDir, date, rows?, allowTop?, runner?, agentPath?, tempPrefix?, json?, timeoutMs? })
 * tempPrefix names the empty temp folder the call runs in, so each caller's folders stay recognizable. timeoutMs is a
 * shorter per-call limit for a short call; the agent's own limit (AGENT_TIMEOUT_MS) stays the ceiling.
 * instructions, wordLimit and bulk feed the T10, T11 and T12 levers (applyPromptLevers, bulkEffort); root is the student
 * folder whose config/levers.yml may turn them off.
 * Returns { text, model, usage }. usage is null when the agent reported none; the ledger row then says unmeasured.
 * With a dataDir the daily usage cap is checked first: at the net it throws UsageCapError, spawns nothing and writes no
 * ledger row (a call that never started would double count); crossing the ping share logs one line a day.
 */
export async function runHeadless({ agent = 'claude', model, effort, prompt, step, feature, dataDir, date, rows = 1, allowTop = false, source = 'scheduled', tempPrefix, json = true, timeoutMs, instructions = '', wordLimit = null, bulk = false, root = null, runner = runText, agentPath, platform = process.platform, packRoot = PACK_ROOT }) {
  const resolvedModel = agent === 'claude' ? claudeFloor(model ?? MID.claude) : (model ?? MID.claude);
  if (agent === 'claude' && resolvedModel === JUDGE_MODEL && !allowTop) throw new HeadlessError('opus needs allowTop; drafting runs at the mid tier');
  const path = agentPath ?? resolveAgentPath(agent);
  if (!path) throw new HeadlessError(`${agent} was not found`);
  const day = date ?? new Date().toISOString().slice(0, 10);
  if (dataDir) {
    const before = await usageCapStatus({ dataDir, root, date: day });
    if (before.stop) {
      noteOnce(dataDir, 'stop', day, capLine(before, 'stop'));
      throw new UsageCapError(before);
    }
  }
  const record = (res, status) => {
    if (!dataDir) return undefined;
    const label = (agent === 'claude' ? res.model ?? resolvedModel : res.model ?? `codex-${effort ?? MID.codex}`) + (status ? ` (${status})` : '');
    return append(dataDir, ledgerRow({ date: date ?? new Date().toISOString().slice(0, 10), step, feature, agent, model: label, rows, usage: res.usage, source }));
  };
  let res;
  try {
    const levers = leverOpts(packRoot, root);
    const fullPrompt = instructions || wordLimit ? applyPromptLevers({ prompt, instructions, wordLimit, packRoot, levers }) : prompt;
    res = callOnce({ agent, agentPath: path, model: resolvedModel, effort: bulkEffort(agent, bulk, effort ?? MID.codex, levers), prompt: fullPrompt, runner, platform, packRoot, tempPrefix, json, timeoutMs });
  } catch (err) {
    // The ledger header is fixed, so the status rides in the model column: "sonnet (timeout)" or "sonnet (failed)", with
    // the tokens of any usage the killed call already printed. A failed call always writes a row; its tokens are
    // unmeasured when it printed no usage.
    const partial = err?.stdout ? (agent === 'claude' ? parseClaude(String(err.stdout)) : parseCodex(String(err.stdout))) : {};
    // claude can exit non-zero with its usage-limit or sign-in text only in the is_error reply on stdout; that text, not
    // "Command failed", is what a caller's limit and sign-in checks need to see.
    const reason = partial.error ? `${agent} reported an error: ${partial.error}` : `${agent} call failed: ${String(err?.stderr || err?.message || err).split('\n')[0]}`;
    // A call whose agent never started (missing or not executable) spent nothing, so it writes no ledger row.
    if (NEVER_STARTED.has(err?.code)) throw new HeadlessError(reason, err);
    try {
      await record({ model: partial.model ?? null, usage: partial.usage ?? null }, err?.code === 'ETIMEDOUT' ? 'timeout' : 'failed');
    } catch (ledgerErr) {
      // The call's own failure stays the error the caller sees; the ledger failure rides along in its message.
      throw new HeadlessError(`${reason} (ledger row not written: ${String(ledgerErr?.message ?? ledgerErr).split('\n')[0]})`, err);
    }
    throw new HeadlessError(reason, err);
  }
  if (res.error) {
    await record(res, 'failed');
    throw new HeadlessError(`${agent} reported an error: ${res.error}`);
  }
  await record(res);
  if (dataDir) {
    const after = await usageCapStatus({ dataDir, root, date: day });
    if (after.ping) noteOnce(dataDir, 'ping', day, capLine(after, 'ping'));
  }
  return res;
}

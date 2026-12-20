// The scheduled read runner: page, form and Gmail reads in the student's own Chrome through `claude -p --chrome` and
// Claude in Chrome. The pure rules (argv, prompts, audit, answer parsing, block classification, gate) live in
// lib/shared/read-runner-core.mjs; this file spawns the agent, holds one preflight per process, enforces the time limits
// and records every skipped read in data/skipped-reads.json so the browser queue lists it. It only reads: it never
// fills, clicks, submits or sends; lib/read-hook.mjs blocks any other call before it runs. Like lib/headless.mjs
// runHeadless, each spawn checks the daily usage cap first and runs from an empty temp folder, so no CLAUDE.md or
// AGENTS.md is loaded into a read. Scheduled reads do not run on Windows: the group kill below is POSIX-only, so the
// runner skips them there as not-connected.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentEnv, resolveAgentPath } from './agent.mjs';
import { createClock } from './clock.mjs';
import { loadStudentConfig } from './config.mjs';
import { withLock } from './dir-lock.mjs';
import { normalizeUsage, usageCapStatus } from './headless.mjs';
import { classifyLinkedInPage } from './shared/linkedin-guard.mjs';
import { appendDigestLines } from './triage-budget.mjs';
import { append as appendLedger, ledgerRow } from './usage-ledger.mjs';
import {
  CAPTURE_SCRIPT, GMAIL_LIST_SCRIPT, GMAIL_SCRIPT_LINKS, GMAIL_SCRIPT_TEXT, GMAIL_THREAD_SCRIPT, READ_SCRIPTS, SAFE_ID, assembleParts, nextScriptFor, parseCapture, parseGmailList,
  parseGmailThread, readOutputFromCapture, runCap, scriptFor,
} from './shared/page-capture.mjs';
import {
  GMAIL_CAP, GMAIL_HOST, HOOK_LOG_ENV, POLICY_ENV, PREFLIGHT_TIMEOUT_MS, READ_TIMEOUT_MS, SKIP_REASONS, auditStream, buildArgs,
  classifyBlock, formPrompt, gmailPrompt, gmailReadTimeout, hookCoverage, hookSettings, pagePrompt, pageReadTimeout, parseResult, preflightProblem,
  permissionRefusals, preflightPrompt, readGateOpen, readPolicy, scriptOutputs,
} from './shared/read-runner-core.mjs';

export const SKIPPED_FILE = 'skipped-reads.json';
// The Gmail message ids a "read cut" line already named (readGmail), newest last, at most CUTS_KEEP: a reply read sees
// the same message every hour for three days.
export const CUTS_FILE = 'read-cuts.json';
const CUTS_KEEP = 500;
// The "<threadId> <list date>" keys a "read gap" line already named (readGmail), kept the same way: a conversation left
// uncaptured is named again only when new mail changes its list date.
export const GAPS_FILE = 'read-gaps.json';
export const PROBE_FILE = 'read-probe.json';
// A parent's preflight pass is trusted by its child readers for this long; an older or malformed value costs the child
// one preflight of its own. 15 minutes covers one hourly run's children with margin; a value older than that may predate
// an extension disconnect, so the child preflights again.
export const PREFLIGHT_ENV_MS = 15 * 60 * 1000;
const KILL_GRACE_MS = 2000;
// The most tokens one read spawn may use, counted the way the daily cap counts them (input, cache read, cache write and
// output; shared/usage-cap.mjs). The cap is checked only before a spawn, and a chunked read's cost grows with the square
// of its turns (every part stays in the context), so a long Gmail read could pass the whole daily net in one spawn. The
// runner stops a read at the lower of this and what is left of today's net, as a usage-cap skip. Half the 2.4M net keeps
// one read from taking the whole day while leaving room for the longest page read measured so far.
export const READ_TOKEN_CEILING = 1200000;
const HOOK_PATH = fileURLToPath(new URL('./read-hook.mjs', import.meta.url));
// Claude Code runs a hook command through sh, so each path is single-quoted.
const shQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
const HOOK_SETTINGS = hookSettings(`${shQuote(process.execPath)} ${shQuote(HOOK_PATH)}`);

const groupAlive = (pid) => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};
const signalGroup = (child, sig) => {
  try {
    process.kill(-child.pid, sig);
  } catch {
    try {
      child.kill(sig);
    } catch {
      // already gone
    }
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Read children still running. Each runs in its own process group, which a scheduled run's group kill does not reach,
// so the runner passes that kill on: SIGTERM or SIGINT to this process signals every live read group (then the signal's
// default action runs unless the host process handles it), and an exit of this process kills them outright.
const liveChildren = new Set();
const killLive = () => {
  for (const c of liveChildren) signalGroup(c, 'SIGKILL');
};
const onSignal = (sig) => {
  for (const c of liveChildren) signalGroup(c, 'SIGTERM');
  liveChildren.clear();
  unwatch();
  if (process.listenerCount(sig) === 0) process.kill(process.pid, sig);
};
const SIGNAL_HANDLERS = { SIGTERM: () => onSignal('SIGTERM'), SIGINT: () => onSignal('SIGINT') };
function unwatch() {
  process.off('exit', killLive);
  for (const [sig, h] of Object.entries(SIGNAL_HANDLERS)) process.off(sig, h);
}
function track(child) {
  if (!liveChildren.size) {
    process.on('exit', killLive);
    for (const [sig, h] of Object.entries(SIGNAL_HANDLERS)) process.on(sig, h);
  }
  liveChildren.add(child);
}
function untrack(child) {
  liveChildren.delete(child);
  if (!liveChildren.size) unwatch();
}
// The number of read children running now (tests).
export const liveReadCount = () => liveChildren.size;

// One agent call in its own process group with the prompt on stdin. At the limit the whole group gets SIGTERM, then
// SIGKILL after the grace period, and the promise resolves only once the group is gone (scheduled.mjs runChild's rule),
// so a hung read leaves no orphan. On a normal close the group gets SIGTERM too, for any process claude left behind.
// With a tokenLimit the stream-json usage of each assistant message is summed as it arrives, and the group is stopped the
// same way once the sum passes the limit (overBudget). Resolves { code, stdout, timedOut, overBudget, streamed, missing }
// and never rejects; streamed is the summed usage in ledger form, or null when no message reported any.
export function spawnClaude(agentPath, args, prompt, timeoutMs, { env = process.env, graceMs = KILL_GRACE_MS, cwd, tokenLimit = null } = {}) {
  return new Promise((done) => {
    let child;
    try {
      child = spawn(agentPath, args, { env, cwd, stdio: ['pipe', 'pipe', 'ignore'], detached: true });
    } catch (err) {
      done({ code: 1, stdout: '', timedOut: false, overBudget: false, streamed: null, missing: err.code === 'ENOENT' });
      return;
    }
    track(child);
    let stdout = '';
    let pending = '';
    const meter = usageMeter();
    let overBudget = false;
    let timedOut = false;
    let stopping = null;
    let ended = false;
    const stop = async () => {
      signalGroup(child, 'SIGTERM');
      const until = Date.now() + graceMs;
      while (groupAlive(child.pid) && Date.now() < until) await sleep(50);
      if (groupAlive(child.pid)) signalGroup(child, 'SIGKILL');
      for (let i = 0; i < 50 && groupAlive(child.pid); i++) await sleep(50);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stopping = stop();
    }, timeoutMs);
    const finish = async (code, missing = false) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      if (stopping) await stopping;
      else if (child.pid) signalGroup(child, 'SIGTERM');
      untrack(child);
      done({ code: timedOut || overBudget ? null : code, stdout, timedOut, overBudget, streamed: meter.usage(), missing });
    };
    child.stdout.on('data', (d) => {
      stdout += d;
      pending += d;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) meter.add(line);
      if (tokenLimit !== null && !overBudget && !stopping && meter.total() > tokenLimit) {
        overBudget = true;
        clearTimeout(timer);
        stopping = stop();
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    child.on('error', (err) => finish(1, err.code === 'ENOENT'));
    child.on('close', (code) => finish(code ?? 1));
  });
}

// The running token count of one stream-json run: each assistant event's message usage, counted once per message id (a
// message with several content blocks comes as several events carrying the same usage).
function usageMeter() {
  const byMessage = new Map();
  let anon = 0;
  return {
    add(line) {
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        return;
      }
      const u = e?.type === 'assistant' ? normalizeUsage(e.message?.usage) : null;
      if (u) byMessage.set(e.message.id ?? `#${anon++}`, u);
    },
    total: () => [...byMessage.values()].reduce((n, u) => n + u.input + u.cache_read + u.cache_write + u.output, 0),
    usage: () => (byMessage.size ? [...byMessage.values()].reduce((a, u) => ({ input: a.input + u.input, cache_read: a.cache_read + u.cache_read, cache_write: a.cache_write + u.cache_write, output: a.output + u.output })) : null),
  };
}

const atomicWrite = (file, text) => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
};
const readJson = (file, fallback) => {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
  } catch {
    return fallback;
  }
};

// The skipped-reads list { id, kind, url | query, reason, at }, one entry per item id.
export const readSkips = (paths) => {
  const value = readJson(join(paths.dataDir, SKIPPED_FILE), []);
  return Array.isArray(value) ? value : [];
};

export async function recordSkip(paths, entry) {
  const file = join(paths.dataDir, SKIPPED_FILE);
  mkdirSync(dirname(file), { recursive: true });
  await withLock(file, () => {
    const rest = readSkips(paths).filter((e) => e?.id !== entry.id);
    atomicWrite(file, `${JSON.stringify([...rest, entry], null, 2)}\n`);
  });
}

// A later successful read of the same item removes its entry, so the list never grows past what is still unread.
export async function clearSkip(paths, id) {
  const file = join(paths.dataDir, SKIPPED_FILE);
  if (!existsSync(file)) return;
  await withLock(file, () => {
    const all = readSkips(paths);
    const rest = all.filter((e) => e?.id !== id);
    if (rest.length !== all.length) atomicWrite(file, `${JSON.stringify(rest, null, 2)}\n`);
  });
}

// The ids among ids no line of the given file's kind ("read cut", "read gap") named yet, recorded as named.
async function unnamed(paths, name, ids) {
  if (!ids.length) return [];
  const file = join(paths.dataDir, name);
  mkdirSync(dirname(file), { recursive: true });
  return withLock(file, () => {
    const seen = readJson(file, []);
    const known = Array.isArray(seen) ? seen.map(String) : [];
    const fresh = [...new Set(ids)].filter((id) => !known.includes(id));
    if (fresh.length) atomicWrite(file, `${JSON.stringify([...known, ...fresh].slice(-CUTS_KEEP))}\n`);
    return fresh;
  });
}

// The sha256 of the capture scripts this checkout runs. read-probe.mjs stores it in every pass it records, and a pass
// for other scripts reads back as 'stale', which closes the read gate (readGateOpen wants 'pass'): a probe proves only
// the scripts it ran, so a change to a capture script or its transport needs a new probe before scheduled reads resume.
// The short forms are hashed too: they are the scripts most runs of a read send.
export const READ_SCRIPTS_HASH = createHash('sha256').update([...READ_SCRIPTS, ...READ_SCRIPTS.map(nextScriptFor)].join('\n')).digest('hex');
const currentPass = (entry) => (entry && typeof entry === 'object' && entry.result === 'pass' && entry.scripts !== READ_SCRIPTS_HASH ? { ...entry, result: 'stale' } : entry);

// The read-probe record, with every pass recorded for other capture scripts (the record and each task) read as 'stale'.
export const readProbeRecord = (paths) => {
  const record = readJson(join(paths.dataDir, PROBE_FILE), null);
  if (!record || typeof record !== 'object' || Array.isArray(record)) return record;
  const tasks = record.tasks && typeof record.tasks === 'object' ? Object.fromEntries(Object.entries(record.tasks).map(([k, v]) => [k, currentPass(v)])) : record.tasks;
  return { ...currentPass(record), ...(tasks === undefined ? {} : { tasks }) };
};

// The session-fill thread's in-page form read script, or null until that module exists; form reads (the probe's form
// task and prepare's scheduled form reads) stay off without it.
export async function formReadScript() {
  try {
    const mod = await import('./form-read-script.mjs');
    return typeof mod.FORM_READ_SCRIPT === 'string' ? mod.FORM_READ_SCRIPT : null;
  } catch {
    return null;
  }
}

const hostOf = (url) => {
  try {
    return new URL(String(url)).host;
  } catch {
    return '';
  }
};

let preflightMemo = null;
// Tests start each case with a fresh process-level preflight.
export const resetPreflight = () => {
  preflightMemo = null;
};

const trustedEnvPass = (env, nowMs) => {
  const m = /^ok:(\d+)$/.exec(String(env.CAREER_OPS_PREFLIGHT ?? ''));
  return Boolean(m) && nowMs - Number(m[1]) >= 0 && nowMs - Number(m[1]) <= PREFLIGHT_ENV_MS;
};

// The env a parent merges into its child readers' env after a passed preflight, so a child does not spawn its own.
export const preflightEnv = (result, now = Date.now) => (result?.ok ? { CAREER_OPS_PREFLIGHT: `ok:${now()}` } : {});

const usageOf = (stdout) => {
  for (const line of String(stdout).split('\n').reverse()) {
    try {
      const e = JSON.parse(line);
      if (e?.type === 'result') return { usage: normalizeUsage(e.usage), model: Object.keys(e.modelUsage ?? {}).join(',') || null };
    } catch {
      // not a JSON line
    }
  }
  return { usage: null, model: null };
};

// Whether today's usage cap stops a spawn: { stop, detail, left, day }, day being the cap's own day and left the tokens
// still under its net. The day is the local day in the configured timezone, never the caller's today: a caller that
// dates by UTC and one that dates by the local day would otherwise count one evening as two days. A cap check that fails
// stops the spawn too, so a broken ledger never lets reads run past the cap.
async function capStop({ paths, now }) {
  try {
    const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
    const day = createClock({ timezone: config?.timezone }).localTime(new Date(now())).date;
    const status = await usageCapStatus({ dataDir: paths.dataDir, root: paths.root, date: day });
    return { stop: Boolean(status.stop), detail: status.stop ? 'the daily usage cap is reached' : null, left: Math.max(0, status.cap.tokensPerDay - status.tokens), day };
  } catch (err) {
    return { stop: true, detail: `usage cap check failed: ${String(err?.message ?? err).split('\n')[0]}` };
  }
}

// One spawn plus its ledger row (every runner call costs a claude -p run, so the digest's token line shows it); the row
// carries the caller's step name (readGmail's step, alert-mail for the alert read), read-runner when none is given. With a
// today the daily usage cap is checked first, as runHeadless does, the row is dated the cap's own day (capStop), and the
// spawn is stopped once it uses more than the lower of READ_TOKEN_CEILING (deps.tokenCeiling in tests) and the tokens
// left that day. A run stopped before its result event (a time limit or that stop) is recorded with the usage its
// messages reported, so the next spawn's cap check counts it. policy is the readPolicy() the hook enforces; the agent
// gets agentEnv so a launchd PATH still finds node. The spawn runs from an empty temp folder that also holds the hook
// log, returned as hookLog.
async function callAgent({ paths, today, deps, prompt, timeoutMs, policy, step = 'read-runner' }) {
  if ((deps.platform ?? process.platform) === 'win32') return { missing: true, unsupported: true, stdout: '', timedOut: false, code: 1 };
  const base = deps.env ?? process.env;
  const agentPath = deps.agentPath ?? resolveAgentPath('claude', { env: base });
  if (!agentPath) return { missing: true, stdout: '', timedOut: false, code: 1 };
  let tokenLimit = null;
  let capDay = null;
  if (today) {
    const cap = await capStop({ paths, now: deps.now ?? Date.now });
    if (cap.stop) return { capped: true, detail: cap.detail, stdout: '', timedOut: false, code: 1 };
    capDay = cap.day;
    tokenLimit = Math.min(deps.tokenCeiling ?? READ_TOKEN_CEILING, cap.left);
  }
  const dir = mkdtempSync(join(tmpdir(), 'read-runner-'));
  try {
    const hookLogFile = join(dir, 'hook.log');
    const env = { ...agentEnv(agentPath, base), [POLICY_ENV]: policy, [HOOK_LOG_ENV]: hookLogFile };
    const res = await spawnClaude(agentPath, buildArgs({ model: deps.model ?? 'sonnet', settings: HOOK_SETTINGS }), prompt, timeoutMs, { env, graceMs: deps.graceMs, cwd: dir, tokenLimit });
    res.tokenLimit = tokenLimit;
    res.hookLog = existsSync(hookLogFile) ? readFileSync(hookLogFile, 'utf8') : '';
    if (capDay) {
      const { usage, model } = usageOf(res.stdout);
      await appendLedger(paths.dataDir, ledgerRow({ date: capDay, step, feature: 'R1', agent: 'claude', model: model ?? deps.model ?? 'sonnet', rows: 1, usage: usage ?? res.streamed })).catch(() => {});
    }
    return res;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const missingDetail = (res) => (res.unsupported ? 'scheduled reads do not run on Windows' : 'claude not found');

// { ok } or { ok: false, reason, detail }, once per process; a fresh CAREER_OPS_PREFLIGHT from the parent is trusted.
export function preflight({ paths, today, deps = {} } = {}) {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  if (trustedEnvPass(env, now())) return Promise.resolve({ ok: true, reused: true });
  preflightMemo ??= (async () => {
    const res = await callAgent({ paths, today, deps, prompt: preflightPrompt(), timeoutMs: deps.timeouts?.preflight ?? PREFLIGHT_TIMEOUT_MS, policy: readPolicy() });
    if (res.capped) return { ok: false, reason: 'usage-cap', detail: res.detail };
    if (res.missing) return { ok: false, reason: 'not-connected', detail: missingDetail(res) };
    if (res.timedOut) return { ok: false, reason: 'timeout' };
    const problem = preflightProblem(res.stdout, res.hookLog);
    if (problem) return { ok: false, reason: 'not-connected', detail: problem };
    return { ok: true };
  })();
  return preflightMemo;
}

// One line to the caller and, with a today, the day's digest.
function logLine({ paths, today, say, line }) {
  say(line);
  if (!today) return;
  try {
    appendDigestLines({ dataDir: paths.dataDir, today, heading: 'Scheduled reads', lines: [line] });
  } catch {
    // the skip file is the record the queue reads
  }
}

// One log line and one recorded skip for a read that did not happen. trace ({ turns, seconds } of a spawned read) comes
// back with the reason, so a caller such as the read probe can say how far the read got.
async function skip({ paths, today, say, item, reason, detail, trace = {} }) {
  const host = item.host || 'none';
  logLine({ paths, today, say, line: `read skipped: ${item.step} ${host} (${reason}${detail ? `; ${detail}` : ''})` });
  const entry = { id: item.id, kind: item.kind, ...(item.url ? { url: item.url } : {}), ...(item.query ? { query: item.query } : {}), reason, at: new Date((item.now ?? Date.now)()).toISOString() };
  await recordSkip(paths, entry);
  return { ok: false, reason, ...(detail ? { detail } : {}), ...trace };
}

// The model turns of one stream-json run: its distinct assistant messages.
const turnCount = (stdout) => {
  const ids = new Set();
  let anon = 0;
  for (const line of String(stdout).split('\n')) {
    try {
      const e = JSON.parse(line);
      if (e?.type === 'assistant') ids.add(e.message?.id ?? `#${anon++}`);
    } catch {
      // not a JSON line
    }
  }
  return ids.size;
};

// Where a read stopped, from its stream: the last tool it called and what the last run of a supplied script returned
// (PENDING, DONE, a part, or other), and whether that run was the short form. Names only, never page text.
function whereItStopped(audit, scripts, shortForms) {
  const last = audit.calls.at(-1);
  const out = scriptOutputs(audit, scripts).at(-1);
  const kind = (v) => {
    try {
      const o = JSON.parse(v);
      if (o?.pending === true) return '{"pending":true}';
      if (o?.done === true) return '{"done":true}';
      if (Number.isInteger(o?.part) && Number.isInteger(o?.of)) return `part ${o.part} of ${o.of}`;
    } catch {
      // not JSON
    }
    return 'other';
  };
  const result = out ? `${kind(out.value)} from the ${shortForms.includes(out.script) ? 'short form' : 'full script'}` : 'none';
  return `last call ${last ? last.name.replace(/^mcp__claude-in-chrome__/, '') : 'none'}, last script result ${result}`;
}

// The skip detail's first line for a read the permission check refused calls in, or null when it refused none: how many
// calls of which tool.
function refusalLine(audit) {
  const names = permissionRefusals(audit).map((n) => n.replace(/^mcp__claude-in-chrome__/, ''));
  if (!names.length) return null;
  return `${names.length} ${[...new Set(names)].join('/')} call(s) refused by the permission check (no verdict)`;
}

// In a scheduled run the runner checks the gate itself, so a caller that forgot it still cannot start a browser.
async function scheduledGateClosed({ paths, deps, task }) {
  const env = deps.env ?? process.env;
  if (env.CAREER_OPS_SCHEDULED !== '1') return false;
  const config = deps.config !== undefined ? deps.config : await loadStudentConfig({ root: paths.root }).catch(() => null);
  return !readGateOpen(config, readProbeRecord(paths), task);
}

// Item kinds that would act rather than read. A scheduled run never runs one: nothing approves, sends or fills unattended.
const WRITE_KINDS = new Set(['approve', 'send', 'fill', 'submit']);

// The shared read path: gate backstop, preflight, spawn, audit, model status, then the caller's parse.
async function runRead({ paths, today, say = console.log, deps = {}, item, task, prompt, scripts, host, parse, timeoutMs = READ_TIMEOUT_MS, shortForms = [] }) {
  const ctx = { paths, today, say, item: { ...item, host, now: deps.now } };
  if ((deps.env ?? process.env).CAREER_OPS_SCHEDULED === '1' && WRITE_KINDS.has(item.kind)) return skip({ ...ctx, reason: 'scheduled-write-refused' });
  if (await scheduledGateClosed({ paths, deps, task })) return skip({ ...ctx, reason: 'scheduled-reads-off' });
  const pre = await preflight({ paths, today, deps });
  if (!pre.ok) return skip({ ...ctx, reason: pre.reason, detail: pre.detail });
  const clock = deps.clock ?? Date.now;
  const started = clock();
  const res = await callAgent({ paths, today, deps, prompt, timeoutMs: deps.timeouts?.read ?? timeoutMs, policy: readPolicy({ scripts, host }), step: item.step });
  if (res.capped) return skip({ ...ctx, reason: 'usage-cap', detail: res.detail });
  if (res.missing) return skip({ ...ctx, reason: 'not-connected', detail: missingDetail(res) });
  const spawned = { ...ctx, trace: { turns: turnCount(res.stdout), seconds: Math.round((clock() - started) / 1000) } };
  const audit = auditStream(res.stdout, { scripts, host });
  const stopped = whereItStopped(audit, scripts, shortForms);
  if (res.overBudget) return skip({ ...spawned, reason: 'usage-cap', detail: `the read passed its token limit of ${res.tokenLimit}; ${stopped}` });
  if (res.timedOut) return skip({ ...spawned, reason: 'timeout', detail: stopped });
  if (audit.unexpected) return skip({ ...spawned, reason: 'audit', detail: audit.unexpected });
  const uncovered = hookCoverage(audit.calls, res.hookLog);
  if (uncovered) return skip({ ...spawned, reason: 'audit', detail: uncovered });
  // A read that failed after the permission check refused calls is named for the refusals, not the agent's answer: the
  // detail is the refusals, where the read stopped, then any parse error (cause), which is kept.
  const refused = refusalLine(audit);
  const failed = (reason, detail, cause = null) => skip({ ...spawned, ...(refused ? { reason: 'permission-check', detail: [refused, stopped, cause].filter(Boolean).join('; ') } : { reason, detail }) });
  const answer = parseResult(res.stdout);
  if (!answer) return failed('no-answer', stopped);
  if (answer.status !== 'ok') {
    const reason = SKIP_REASONS.includes(answer.status) ? answer.status : 'error';
    if (reason === 'error') return failed(reason, `the agent answered ${answer.status}; ${stopped}`);
    // The refusal says Claude Code asks for no approval here, so an agent may call it a permission prompt; the page
    // classifier checks sign-in and CAPTCHA on its own, so those answers stand.
    if (reason === 'permission-prompt') return failed(reason);
    return skip({ ...spawned, reason });
  }
  const outputs = scriptOutputs(audit, scripts);
  // A page that patched built-ins before the read can forge a capture, the address in it included (page-capture.mjs),
  // so every result must also have run in a tab on the read's host by the Tab Context footer, which the page cannot write.
  const untrusted = outputs.find((o) => !o.tabUrl || !host || hostOf(o.tabUrl) !== host);
  if (untrusted) return skip({ ...spawned, reason: 'no-answer', detail: untrusted.tabUrl ? 'a script ran in a tab on another host' : 'a script result had no Tab Context footer naming its tab' });
  // One script, or a script and its short form, whose results come back in call order.
  const outputOf = (script) => outputs.filter((o) => [script].flat().includes(o.script)).map((o) => o.value);
  // The same results' Tab Context footer addresses, in the same order (extension output, not javascript_tool output).
  const tabsOf = (script) => outputs.filter((o) => [script].flat().includes(o.script)).map((o) => o.tabUrl);
  let result;
  try {
    result = parse(outputOf, tabsOf);
  } catch (err) {
    const message = String(err.message).split('\n')[0];
    return failed('no-answer', message, message);
  }
  if (result.skip) return skip({ ...spawned, reason: result.skip, detail: result.detail });
  await clearSkip(paths, item.id);
  return { ok: true, ...result.value, ...spawned.trace };
}

// A new random nonce per read (page-capture.mjs scriptFor), so a page cannot plant transport state under a name it knows
// in advance; deps.nonce fixes it for tests.
const newNonce = (deps) => deps.nonce ?? randomBytes(8).toString('hex');
// One read's copy of a capture script: the printed script with this read's nonce, or a script that is no capture kind
// as it is (no nonce check, no short form).
const kitOf = (script, nonce) => scriptFor(script, nonce) ?? { script, next: null, runs: runCap(script), nonce: null };

// The complete captures of one script's runs, or an Error naming what went wrong (thrown, so runRead records no-answer).
// Only the first complete capture is used, and a later capture left incomplete does not discard it.
function assembled(runs, what, { nonce = null } = {}) {
  const { texts, problem, missing } = assembleParts(runs, { nonce });
  if (problem) throw new Error(`${what}: ${problem}`);
  if (missing && !texts.length) throw new Error(`${what}: ${missing}`);
  if (!texts.length) throw new Error(runs.length ? `${what} was still running after ${runs.length} run(s)` : `${what} returned nothing`);
  return texts;
}

// { ok: true, output } in the 'URL:'/'TITLE:' frame text the page parsers read, or { ok: false, reason }.
// script is the printed capture script to run (CAPTURE_SCRIPT, FRAME_CAPTURE_SCRIPT for the guard probe, or
// LINKEDIN_JOBS_CAPTURE_SCRIPT for a job-search page); the read runs its own copy with a new nonce. The capture is the
// first one whose parts all came back (page-capture.mjs assembleParts); a part cut off, repeated with other text, from
// another read, or missing with no complete capture is a no-answer skip that names it. The time limit grows with the
// script's run cap (read-runner-core.mjs pageReadTimeout).
export function readPage({ paths, id, kind = 'read', step = id, url, today, say, deps = {}, script = CAPTURE_SCRIPT }) {
  const host = hostOf(url);
  const kit = kitOf(script, newNonce(deps));
  const both = kit.next ? [kit.script, kit.next] : [kit.script];
  return runRead({
    paths, today, say, deps, task: 'page', host, scripts: both, shortForms: kit.next ? [kit.next] : [], timeoutMs: pageReadTimeout(kit.runs),
    item: { id, kind, step, url },
    prompt: pagePrompt({ url, script: kit.script, runs: kit.runs, next: kit.next }),
    parse: (outputOf) => {
      const runs = outputOf(both);
      const [raw] = assembled(runs, 'the capture script', { nonce: kit.nonce });
      const capture = parseCapture(raw);
      if (hostOf(capture.url) !== host) return { skip: 'audit', detail: 'the page ended on another host' };
      const block = classifyBlock(capture, classifyLinkedInPage);
      return block ? { skip: block } : { value: { output: readOutputFromCapture(capture), capture } };
    },
  });
}

// { ok: true, fields } from the given in-page form read script, or { ok: false, reason }.
export function readForm({ paths, id, kind = 'form', step = id, url, script, today, say, deps = {} }) {
  const host = hostOf(url);
  return runRead({
    paths, today, say, deps, task: 'form', host, scripts: [script],
    item: { id, kind, step, url },
    prompt: formPrompt({ url, script }),
    parse: (outputOf) => {
      const [raw] = outputOf(script);
      if (raw === undefined) throw new Error('the form read script returned nothing');
      const fields = JSON.parse(raw);
      if (!fields || typeof fields !== 'object') throw new Error('form read returned no fields');
      if (typeof fields.url === 'string' && hostOf(fields.url) !== host) return { skip: 'audit', detail: 'the form ended on another host' };
      return { value: { fields } };
    },
  });
}

// The skipped-reads entry id of one conversation a read of item id could not finish.
const threadSkipId = (id, threadId) => `${id}:thread:${threadId}`;
// The thread id in a conversation capture's first part (parseGmailThread's shape starts {"host":..,"threadId":..}), or
// null when that part did not come or holds no plain-token id.
const threadIdOfHead = (head) => {
  const m = /^\{"host":"[^"]*","threadId":"([^"]*)"/.exec(String(head ?? ''));
  return m && SAFE_ID.test(m[1]) ? m[1] : null;
};
// The thread id in a conversation's tab address (.../mail/u/0/#all/<threadId>, where the read loads it) as the Tab
// Context footer names it, or null for any other address.
const threadIdOfTab = (tab) => {
  const m = /\/mail\/u\/\d+\/#all\/([^/?#]+)$/.exec(String(tab ?? ''));
  return m && SAFE_ID.test(m[1]) ? m[1] : null;
};

// { ok: true, messages, longThreads } from at most cap conversations of one Gmail search, or { ok: false, reason }.
// Message ids are plain tokens only and all text is data. hostOverride is the read probe's 127.0.0.1 origin. Both
// scripts carry this read's nonce. This function is responsible for keeping one long conversation from costing the
// whole read, every hour, without hiding a conversation that keeps getting mail. It works by:
// 1. Using every conversation whose parts all came; a conversation left with a part missing is a skip of its own, named
//    by its thread id from its first part, and the rest of the read stands. longThreads lists those ids (null when the
//    first part did not come either). The line says whether it had more parts than the thread script's run cap allows
//    or the read stopped early, without guessing why.
// 2. Recording each named one in the skipped-reads list with its search-list row date, so the browser queue lists it
//    for a session read (browser-queue.mjs done marks it read by hand and takes it off the queue).
// 3. Telling the next read of this item to leave out every conversation in that list. A conversation is held out only
//    while its list row shows the date it was skipped with: a new message changes that date, and the skip is then
//    cleared, so the read after that opens it again (the date, not a time limit, because a recruiter's reply usually
//    lands in an existing conversation and should be read the next hour, not a day later). An entry with no date, or a
//    row with none, holds nothing. An entry whose conversation the search no longer lists is cleared.
// 4. Naming each listed conversation within cap that was not held out and came back with no capture at all, once per
//    conversation and list date (GAPS_FILE; a row with no date is named on every read). A capture with no thread id in
//    its parts (its first part never came, or the browser tool's filter withheld every part it handed out) takes the
//    thread id of the tab its first result ran in, from the Tab Context footer, which the page cannot write; it is then
//    skipped and held out by that id like any other. One whose conversation came back whole later in the read (a
//    reload) is dropped. With no thread id in the footer either, it is named without an id and no skip is placed: the
//    list order says nothing about which conversation it was.
// A message the thread script cut at its size limits (cut: true) gets a log line naming it once (CUTS_FILE), since its
// later links, the jobs of a large alert digest, were not read.
export async function readGmail({ paths, id, kind = 'read', step = id, query, cap = GMAIL_CAP, today, say = console.log, deps = {}, hostOverride = null }) {
  const host = hostOverride ? hostOf(hostOverride) : GMAIL_HOST;
  const origin = hostOverride ?? `https://${GMAIL_HOST}`;
  const nonce = newNonce(deps);
  const list = scriptFor(GMAIL_LIST_SCRIPT, nonce);
  const thread = scriptFor(GMAIL_THREAD_SCRIPT, nonce);
  const LIST = [list.script, list.next];
  const THREAD = [thread.script, thread.next];
  const prefix = threadSkipId(id, '');
  const skipEntries = new Map(readSkips(paths).filter((e) => String(e?.id ?? '').startsWith(prefix)).map((e) => [String(e.id).slice(prefix.length), e]).filter(([t]) => SAFE_ID.test(t)));
  const skipThreads = [...skipEntries.keys()];
  const res = await runRead({
    paths, today, say, deps, task: 'gmail', host, scripts: [LIST, THREAD].flat(), shortForms: [list.next, thread.next], timeoutMs: gmailReadTimeout(cap),
    item: { id, kind, step, query },
    prompt: gmailPrompt({ query, cap, listScript: list.script, threadScript: thread.script, hostOverride, listRuns: list.runs, threadRuns: thread.runs, listNext: list.next, threadNext: thread.next, skipThreads }),
    parse: (outputOf, tabsOf) => {
      const [rawList] = assembled(outputOf(LIST), 'the Gmail list script', { nonce });
      const parsed = parseGmailList(rawList);
      if (!parsed.listFound) return { skip: 'no-answer', detail: 'the Gmail list did not load' };
      const known = new Map(parsed.rows.map((r) => [r.threadId, r]));
      const held = (t) => {
        const date = String(skipEntries.get(t)?.date ?? '');
        return date !== '' && known.get(t)?.date === date;
      };
      const threads = assembleParts(outputOf(THREAD), { nonce, tabs: tabsOf(THREAD) });
      if (threads.problem) throw new Error(`the Gmail thread script: ${threads.problem}`);
      const messages = [];
      const captured = [];
      for (const raw of threads.texts.slice(0, cap)) {
        const conv = parseGmailThread(raw);
        if (hostOf(conv.url) !== host) return { skip: 'audit', detail: 'a conversation opened on another host' };
        captured.push(conv.threadId);
        if (conv.threadId && (!known.has(conv.threadId) || held(conv.threadId))) continue;
        const row = known.get(conv.threadId) ?? {};
        for (const m of conv.messages) messages.push({ ...m, threadId: conv.threadId, subject: row.subject ?? '' });
      }
      const whole = captured.filter(Boolean);
      const longThreads = threads.incomplete.flatMap((c) => {
        const own = threadIdOfHead(c.head);
        const tabId = own ? null : threadIdOfTab(c.tab);
        if (tabId && whole.includes(tabId)) return [];
        const threadId = own ?? tabId;
        return [{ threadId, missing: c.missing, of: c.of, blocked: c.blocked === true, date: known.get(threadId)?.date ?? '' }];
      });
      captured.push(...longThreads.map((c) => c.threadId));
      const opened = [...known.keys()].filter((t) => !skipThreads.includes(t)).slice(0, cap);
      const gaps = opened.filter((t) => !captured.includes(t)).map((t) => ({ t, date: known.get(t)?.date ?? '' }));
      const released = skipThreads.filter((t) => known.has(t) && !held(t));
      return { value: { messages, listFound: true, threads: parsed.rows.length, longThreads, listed: [...known.keys()], released, gaps } };
    },
  });
  if (!res.ok) return res;
  const { listed, longThreads, released, gaps, ...value } = res;
  const at = () => new Date((deps.now ?? Date.now)()).toISOString();
  for (const t of [...skipThreads.filter((t) => !listed.includes(t)), ...released]) await clearSkip(paths, threadSkipId(id, t));
  for (const { threadId, missing, of, date, blocked } of longThreads) {
    // The first run of a script answers PENDING, so a conversation of thread.runs parts or more cannot finish in its runs.
    // A blocked part's missing text already names the filter, so it gets no second reason.
    const why = blocked ? '' : of >= thread.runs ? `: its ${of} parts are more than one read's ${thread.runs} runs of the thread script allow` : ': the read stopped before the conversation\'s last part';
    logLine({ paths, today, say, line: `read skipped: ${step} ${host} conversation ${threadId ?? '(id not read)'} (no-answer; ${missing}${why}, the other conversations were read)` });
    if (threadId) await recordSkip(paths, { id: threadSkipId(id, threadId), kind: 'read', url: `${origin}/mail/u/0/#all/${threadId}`, reason: 'no-answer', date, at: at() });
  }
  // A row with no date has no key that new mail would change, so its gap is named on every read.
  const freshGaps = await unnamed(paths, GAPS_FILE, gaps.filter((g) => g.date).map(({ t, date }) => `${t} ${date}`));
  for (const { t } of gaps.filter((g) => !g.date || freshGaps.includes(`${g.t} ${g.date}`))) {
    logLine({ paths, today, say, line: `read gap: ${step} ${host} conversation ${t} was listed but no capture of it came back` });
  }
  const cuts = value.messages.filter((x) => x.cut);
  const named = await unnamed(paths, CUTS_FILE, cuts.map((m) => m.id));
  for (const m of cuts.filter((x) => named.includes(x.id))) {
    logLine({ paths, today, say, line: `read cut: ${step} ${host} message ${m.id} (more than ${GMAIL_SCRIPT_TEXT} characters or ${GMAIL_SCRIPT_LINKS} links; what came after the cut, such as later jobs of an alert digest, was not read)` });
  }
  return { ...value, longThreads: longThreads.map((t) => t.threadId) };
}

// The scheduled read runner: page, form and Gmail reads in the student's own Chrome through `claude -p --chrome` and
// Claude in Chrome. The pure rules (argv, prompts, audit, answer parsing, block classification, gate) live in
// lib/shared/read-runner-core.mjs; this file spawns the agent, holds one preflight per process, enforces the time limits
// and records every skipped read in data/skipped-reads.json so the browser queue lists it. It only reads: it never
// fills, clicks, submits or sends; lib/read-hook.mjs blocks any other call before it runs. Like lib/headless.mjs
// runHeadless, each spawn checks the daily usage cap first and runs from an empty temp folder, so no CLAUDE.md or
// AGENTS.md is loaded into a read. Scheduled reads do not run on Windows: the group kill below is POSIX-only, so the
// runner skips them there as not-connected.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentEnv, resolveAgentPath } from './agent.mjs';
import { loadStudentConfig } from './config.mjs';
import { withLock } from './dir-lock.mjs';
import { normalizeUsage, usageCapStatus } from './headless.mjs';
import { classifyLinkedInPage } from './shared/linkedin-guard.mjs';
import { appendDigestLines } from './triage-budget.mjs';
import { append as appendLedger, ledgerRow } from './usage-ledger.mjs';
import {
  CAPTURE_SCRIPT, GMAIL_LIST_SCRIPT, GMAIL_THREAD_SCRIPT, parseCapture, parseGmailList, parseGmailThread, readOutputFromCapture,
} from './shared/page-capture.mjs';
import {
  GMAIL_CAP, GMAIL_HOST, HOOK_LOG_ENV, POLICY_ENV, PREFLIGHT_TIMEOUT_MS, READ_TIMEOUT_MS, SKIP_REASONS, auditStream, buildArgs,
  classifyBlock, formPrompt, gmailPrompt, hookCoverage, hookSettings, pagePrompt, parseResult, preflightProblem, preflightPrompt,
  readGateOpen, readPolicy, scriptOutputs,
} from './shared/read-runner-core.mjs';

export const SKIPPED_FILE = 'skipped-reads.json';
export const PROBE_FILE = 'read-probe.json';
// A parent's preflight pass is trusted by its child readers for this long; an older or malformed value costs the child
// one preflight of its own. 15 minutes covers one hourly run's children with margin; a value older than that may predate
// an extension disconnect, so the child preflights again.
export const PREFLIGHT_ENV_MS = 15 * 60 * 1000;
const KILL_GRACE_MS = 2000;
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
// Resolves { code, stdout, timedOut, missing } and never rejects.
export function spawnClaude(agentPath, args, prompt, timeoutMs, { env = process.env, graceMs = KILL_GRACE_MS, cwd } = {}) {
  return new Promise((done) => {
    let child;
    try {
      child = spawn(agentPath, args, { env, cwd, stdio: ['pipe', 'pipe', 'ignore'], detached: true });
    } catch (err) {
      done({ code: 1, stdout: '', timedOut: false, missing: err.code === 'ENOENT' });
      return;
    }
    track(child);
    let stdout = '';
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
      done({ code: timedOut ? null : code, stdout, timedOut, missing });
    };
    child.stdout.on('data', (d) => { stdout += d; });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    child.on('error', (err) => finish(1, err.code === 'ENOENT'));
    child.on('close', (code) => finish(code ?? 1));
  });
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

export const readProbeRecord = (paths) => readJson(join(paths.dataDir, PROBE_FILE), null);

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

// Whether today's usage cap stops a spawn: { stop, detail }. A cap check that fails stops the spawn too, so a broken
// ledger never lets reads run past the cap.
async function capStop({ paths, today }) {
  try {
    const status = await usageCapStatus({ dataDir: paths.dataDir, root: paths.root, date: today });
    return { stop: Boolean(status.stop), detail: status.stop ? 'the daily usage cap is reached' : null };
  } catch (err) {
    return { stop: true, detail: `usage cap check failed: ${String(err?.message ?? err).split('\n')[0]}` };
  }
}

// One spawn plus its ledger row (every runner call costs a claude -p run, so the digest's token line shows it); the row
// carries the caller's step name (readGmail's step, alert-mail for the alert read), read-runner when none is given. With a
// today the daily usage cap is checked first, as runHeadless does. policy is the readPolicy() the hook enforces; the
// agent gets agentEnv so a launchd PATH still finds node. The spawn runs from an empty temp folder that also holds the
// hook log, returned as hookLog.
async function callAgent({ paths, today, deps, prompt, timeoutMs, policy, step = 'read-runner' }) {
  if ((deps.platform ?? process.platform) === 'win32') return { missing: true, unsupported: true, stdout: '', timedOut: false, code: 1 };
  const base = deps.env ?? process.env;
  const agentPath = deps.agentPath ?? resolveAgentPath('claude', { env: base });
  if (!agentPath) return { missing: true, stdout: '', timedOut: false, code: 1 };
  if (today) {
    const cap = await capStop({ paths, today });
    if (cap.stop) return { capped: true, detail: cap.detail, stdout: '', timedOut: false, code: 1 };
  }
  const dir = mkdtempSync(join(tmpdir(), 'read-runner-'));
  try {
    const hookLogFile = join(dir, 'hook.log');
    const env = { ...agentEnv(agentPath, base), [POLICY_ENV]: policy, [HOOK_LOG_ENV]: hookLogFile };
    const res = await spawnClaude(agentPath, buildArgs({ model: deps.model ?? 'sonnet', settings: HOOK_SETTINGS }), prompt, timeoutMs, { env, graceMs: deps.graceMs, cwd: dir });
    res.hookLog = existsSync(hookLogFile) ? readFileSync(hookLogFile, 'utf8') : '';
    if (today) {
      const { usage, model } = usageOf(res.stdout);
      await appendLedger(paths.dataDir, ledgerRow({ date: today, step, feature: 'R1', agent: 'claude', model: model ?? deps.model ?? 'sonnet', rows: 1, usage })).catch(() => {});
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

// One log line and one recorded skip for a read that did not happen.
async function skip({ paths, today, say, item, reason, detail }) {
  const host = item.host || 'none';
  const line = `read skipped: ${item.step} ${host} (${reason}${detail ? `; ${detail}` : ''})`;
  say(line);
  if (today) {
    try {
      appendDigestLines({ dataDir: paths.dataDir, today, heading: 'Scheduled reads', lines: [line] });
    } catch {
      // the skip file below is the record the queue reads
    }
  }
  const entry = { id: item.id, kind: item.kind, ...(item.url ? { url: item.url } : {}), ...(item.query ? { query: item.query } : {}), reason, at: new Date((item.now ?? Date.now)()).toISOString() };
  await recordSkip(paths, entry);
  return { ok: false, reason };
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
async function runRead({ paths, today, say = console.log, deps = {}, item, task, prompt, scripts, host, parse }) {
  const ctx = { paths, today, say, item: { ...item, host, now: deps.now } };
  if ((deps.env ?? process.env).CAREER_OPS_SCHEDULED === '1' && WRITE_KINDS.has(item.kind)) return skip({ ...ctx, reason: 'scheduled-write-refused' });
  if (await scheduledGateClosed({ paths, deps, task })) return skip({ ...ctx, reason: 'scheduled-reads-off' });
  const pre = await preflight({ paths, today, deps });
  if (!pre.ok) return skip({ ...ctx, reason: pre.reason, detail: pre.detail });
  const res = await callAgent({ paths, today, deps, prompt, timeoutMs: deps.timeouts?.read ?? READ_TIMEOUT_MS, policy: readPolicy({ scripts, host }), step: item.step });
  if (res.capped) return skip({ ...ctx, reason: 'usage-cap', detail: res.detail });
  if (res.missing) return skip({ ...ctx, reason: 'not-connected', detail: missingDetail(res) });
  if (res.timedOut) return skip({ ...ctx, reason: 'timeout' });
  const audit = auditStream(res.stdout, { scripts, host });
  if (audit.unexpected) return skip({ ...ctx, reason: 'audit', detail: audit.unexpected });
  const uncovered = hookCoverage(audit.calls, res.hookLog);
  if (uncovered) return skip({ ...ctx, reason: 'audit', detail: uncovered });
  const answer = parseResult(res.stdout);
  if (!answer) return skip({ ...ctx, reason: 'no-answer' });
  if (answer.status !== 'ok') return skip({ ...ctx, reason: SKIP_REASONS.includes(answer.status) ? answer.status : 'error' });
  const outputs = scriptOutputs(audit, scripts);
  const outputOf = (script) => outputs.filter((o) => o.script === script).map((o) => o.value);
  let result;
  try {
    result = parse(outputOf);
  } catch (err) {
    return skip({ ...ctx, reason: 'no-answer', detail: String(err.message).split('\n')[0] });
  }
  if (result.skip) return skip({ ...ctx, reason: result.skip, detail: result.detail });
  await clearSkip(paths, item.id);
  return { ok: true, ...result.value };
}

// { ok: true, output } in the 'URL:'/'TITLE:' frame text the page parsers read, or { ok: false, reason }.
// script is the capture script to run (CAPTURE_SCRIPT, or LINKEDIN_JOBS_CAPTURE_SCRIPT for a job-search page).
export function readPage({ paths, id, kind = 'read', step = id, url, today, say, deps = {}, script = CAPTURE_SCRIPT }) {
  const host = hostOf(url);
  return runRead({
    paths, today, say, deps, task: 'page', host, scripts: [script],
    item: { id, kind, step, url },
    prompt: pagePrompt({ url, script }),
    parse: (outputOf) => {
      const [raw] = outputOf(script);
      if (raw === undefined) throw new Error('the capture script returned nothing');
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

// { ok: true, messages } from at most cap conversations of one Gmail search, or { ok: false, reason }. Message ids are
// plain tokens only and all text is data. hostOverride is the read probe's 127.0.0.1 origin.
export function readGmail({ paths, id, kind = 'read', step = id, query, cap = GMAIL_CAP, today, say, deps = {}, hostOverride = null }) {
  const host = hostOverride ? hostOf(hostOverride) : GMAIL_HOST;
  return runRead({
    paths, today, say, deps, task: 'gmail', host, scripts: [GMAIL_LIST_SCRIPT, GMAIL_THREAD_SCRIPT],
    item: { id, kind, step, query },
    prompt: gmailPrompt({ query, cap, listScript: GMAIL_LIST_SCRIPT, threadScript: GMAIL_THREAD_SCRIPT, hostOverride }),
    parse: (outputOf) => {
      const [rawList] = outputOf(GMAIL_LIST_SCRIPT);
      if (rawList === undefined) throw new Error('the Gmail list script returned nothing');
      const list = parseGmailList(rawList);
      if (!list.listFound) return { skip: 'no-answer', detail: 'the Gmail list did not load' };
      const known = new Map(list.rows.map((r) => [r.threadId, r]));
      const messages = [];
      for (const raw of outputOf(GMAIL_THREAD_SCRIPT).slice(0, cap)) {
        const thread = parseGmailThread(raw);
        if (hostOf(thread.url) !== host) return { skip: 'audit', detail: 'a conversation opened on another host' };
        if (thread.threadId && !known.has(thread.threadId)) continue;
        const row = known.get(thread.threadId) ?? {};
        for (const m of thread.messages) messages.push({ ...m, threadId: thread.threadId, subject: row.subject ?? '' });
      }
      return { value: { messages, listFound: true, threads: list.rows.length } };
    },
  });
}

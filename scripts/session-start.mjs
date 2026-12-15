#!/usr/bin/env node
// Runs first in every Claude Code or Codex session (see AGENTS.student.md). Output is at most six lines because the
// agent reads it before anything else: update result, integrity restore, budget session and clamps, interview trigger,
// switch states. For a manual-automation student it also runs the weekly zero-token free-rule recheck (one line when
// rows came back). A sandboxed or offline agent cannot reach the pack remote, so a failed update check is one quiet
// line and never stops the rest. Once onboarding is done the last lines are the guided part: a SETUP line while setup
// is incomplete, then one line with the code-built Next/Type/Why block when lever T14 is on, or the guided pattern rule
// when it is off. A manual student also gets the zero-token after-apply due step (OA, interview, follow-up and offer
// reminders, stale close-outs, open inbox proposals) with one line counting what is due today, and one line naming any
// run-health problem the ledger shows (a failing inbox check, a failed daily run); on such a day an "up to date" update
// line gives way to them. When nothing watches LinkedIn between sessions (manual automation, or chrome_in_schedule not
// yes) and outreach waits on a reply or an accept, the first line says to run the reply and accept reads first.
// A manual student has no schedule to find jobs, so when no daily run has finished in SESSION_DAILY_HOURS the session
// starts the zero-model daily run (scripts/daily.mjs, which never calls a model, opens a browser or sends anything) as a
// detached process and says so in one line; it installs no schedule. Outreach emails still waiting for a reply get one
// line asking the agent to read those replies with its Gmail connector (read only) and hand them to reply-watch poll,
// which only drafts.
// Usage: session-start.mjs [--root R]
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readActionLog } from '../lib/action-log.mjs';
import { refreshOverride } from '../lib/agents-override.mjs';
import { parseArgs, runCli, isMain } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig, presetProblem } from '../lib/config.mjs';
import { LockTimeoutError } from '../lib/dir-lock.mjs';
import { verifyAndRestore } from '../lib/integrity.mjs';
import { isOn, readOverrides } from '../lib/levers.mjs';
import { readProfileAnswers } from '../lib/profile-answers.mjs';
import { guidedFooter, nextStep, patternRule } from '../lib/next-step.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runText } from '../lib/run.mjs';
import { oneLine } from '../lib/text.mjs';
import { readTsv } from '../lib/tsv.mjs';
import { closedStage, contactRecords, inviteAccepted } from '../lib/outreach-state.mjs';
import { runUpdate } from '../update.mjs';
import { pipelineState, readSetupState, setupComplete } from './setup-flow.mjs';
import { recheckLine, weeklyRecheck } from './fail-audit.mjs';
import { runAfterApply } from './after-apply.mjs';
import { lastSuccess, readRuns } from '../lib/run-ledger.mjs';
import { assessRuns } from '../lib/shared/run-health-core.mjs';
import { REPLY_POLL_MARK, replyQuery } from './reply-watch.mjs';

const MAX_LINES = 6;
// Manual has no schedule, but the session itself starts the zero-model finding run (sessionDiscovery), so the line says
// that rather than that nothing finds jobs.
export const MANUAL_LINE = 'automation is manual: no schedule, so finding runs at session start (at most once a day); say "turn on scheduled discovery" for a daily schedule';
const OFFLINE_LINE = 'update check skipped (offline)';
const UNREACHABLE_RE = /could not reach|unreachable|update check (skipped|failed)/i;
const NETWORK_CODES = new Set(['ETIMEDOUT', 'ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH']);
const NETWORK_RE = /unable to access|could not resolve host|could not read from remote|timed out|network is unreachable|connection (refused|reset|timed out)/i;

// Only a failure to reach the remote reads as offline. Anything else (a malformed config/plugins.yml, a plugin copy
// that cannot be written) means the safety check and plugin sync did not run while the network was fine.
function isNetworkFailure(err) {
  return NETWORK_CODES.has(err?.code) || NETWORK_RE.test(`${err?.message ?? ''} ${err?.stderr ?? ''}`);
}

// The plugin sync's routine lines (each pack plugin copied, and trusted again, on every run) say nothing the student
// acts on and would fill the line cap before a warning; a plugin whose permissions changed still prints its own line.
const ROUTINE_RE = /^plugin \S+: (copied|trusted again)$/;

// Every way of saying the remote could not be reached becomes the same single line.
function collapseOffline(lines) {
  const out = [];
  let seen = false;
  for (const line of lines) {
    if (!UNREACHABLE_RE.test(line)) out.push(line);
    else if (!seen) {
      out.push(OFFLINE_LINE);
      seen = true;
    }
  }
  return out;
}

function runBudgetSessionStart({ root, packRoot }) {
  try {
    const out = runText(process.execPath, [join(packRoot, 'scripts', 'budget.mjs'), 'session-start', '--root', root]);
    return out.split('\n').map((l) => l.trim()).filter(Boolean);
  } catch (err) {
    return [`budget session start failed: ${String(err.stderr || err.message).split('\n')[0]}`];
  }
}

// Saved answers for the unknown-question count; an unreadable profile.yml counts every question and never stops the run.
function answersOf(root) {
  if (!root) return null;
  try {
    return readProfileAnswers(root) ?? {};
  } catch {
    return null;
  }
}

// The guided tail: a SETUP line while setup is incomplete, then the pattern rule (T14 off) or the Next/Type/Why block
// (T14 on). oneLine folds the block into a single line, which sessionStart uses to stay within MAX_LINES.
export function guidedLines({ dataDir, root = null, t14On = isOn('T14'), oneLine: fold = false }) {
  const setup = readSetupState(dataDir);
  const lines = setupComplete(setup) ? [] : ['SETUP: run node student/scripts/setup-flow.mjs and follow its Next line'];
  if (!t14On) return [...lines, patternRule()];
  const block = guidedFooter(nextStep({ setup: { ...setup, installed: true, interview: true }, pipeline: pipelineState(dataDir, { answers: answersOf(root) }) }));
  return [...lines, ...(fold ? [block.join(' ')] : block)];
}

// A manual-automation student has no schedule to run daily.mjs, so the zero-token free-rule recheck runs here, at most
// once a week (data/.fail-recheck). A held pipeline lock is not waited on: the next session tries again. One line only
// when rows came back, or when it failed.
async function manualRecheck({ root, dataDir, config }) {
  try {
    const res = await weeklyRecheck({ root, dataDir, config, today: createClock({ timezone: config.timezone }).today(), lockOptions: { timeoutMs: 0 } });
    return res?.reopened ? [recheckLine(res)] : [];
  } catch (err) {
    return err instanceof LockTimeoutError ? [] : [`weekly free-rule recheck not run (${oneLine(err.message)})`];
  }
}

// Run-health codes that only mean "no schedule", which a manual student has on purpose.
const NO_SCHEDULE = /^(daily-none|daily-stale|fresh-|gap:)/;
const UP_TO_DATE = /^(pack|upstream): up to date\b/;
const DUE_ITEMS_SHOWN = 3;

// A manual student has no daily.mjs, so the zero-token after-apply due step runs here (its reminders, drafts, calendar
// files and stale close-outs are the daily run's). One line with the due-today count and the first items, every set:,
// stale: and proposal: line as it is, and one line of run-health problems that are not just the missing schedule; nothing
// when none has anything.
export async function manualDue({ root, dataDir, config, due = runAfterApply, nowMs = Date.now() }) {
  const lines = [];
  try {
    const res = await due('due', {}, { root, dataDir, config, say: () => {} });
    const items = (res?.lines ?? []).filter((l) => /^today: /.test(l)).map((l) => l.slice('today: '.length));
    if (items.length) lines.push(`due today: ${items.length} (${items.slice(0, DUE_ITEMS_SHOWN).join('; ')}${items.length > DUE_ITEMS_SHOWN ? '; ...' : ''}); say "daily run" for the full list`);
    // Every line that changed a tracker row or waits for the student shows as it is: a stale row closed as Rejected
    // (stale: ... closed as Rejected, set: #N Rejected, or a failed set-status), a stale row proposed for closing, and an
    // open inbox proposal or pending interview time (proposal:), so nothing changes or waits without a line saying so.
    lines.push(...(res?.lines ?? []).filter((l) => /^(?:set|stale|proposal): /.test(l)));
  } catch (err) {
    lines.push(`due-today check not run (${oneLine(err.message)})`);
  }
  try {
    const labels = { runsFile: 'data/student-runs.tsv', freshJob: 'the hourly schedule entry', dailyStart: 'at its scheduled time', timeZone: createClock({ timezone: config?.timezone }).timeZone, machine: 'this computer' };
    const problems = assessRuns(await readRuns(dataDir), nowMs, labels, { fresh: false }).filter((p) => !NO_SCHEDULE.test(p.code));
    if (problems.length) lines.push(`run health: ${problems.map((p) => p.text).join(' ')}`);
  } catch (err) {
    lines.push(`run health not read (${oneLine(err.message)})`);
  }
  return lines;
}

// Outreach waiting on the other side: open contacts with an invite not yet accepted, or whose last message from the
// student has no reply after it. Without scheduled reads nothing watches them between sessions, so the session reads
// replies and accepts first (the browser queue lists those reads at its top).
export const REPLY_READS_LINE = (n) => `outreach: ${n} contact(s) wait for a reply or an accept; read them first: "run my browser queue" (its LinkedIn messages and accepted invitations reads come first)`;
export async function awaitingOutreach(dataDir, nowMs = Date.now()) {
  const { rows } = await readTsv(join(dataDir, 'contacts.tsv'));
  const actions = await readActionLog(join(dataDir, 'action-log.tsv'));
  return contactRecords(rows, actions).filter((c) => {
    if (closedStage(c, nowMs)) return false;
    if (c.connects && !inviteAccepted(c)) return true;
    const lastSent = Math.max(-Infinity, ...c.messages, ...c.nudges);
    return Number.isFinite(lastSent) && lastSent > Math.max(-Infinity, ...c.replies);
  }).length;
}
// The inbox nudge: with no scheduled inbox pass, a session opens with "check my inbox" once the inbox has gone more
// than INBOX_NUDGE_HOURS without a read (the session read's mark or the pass's, whichever is later), so a student on
// manual automation does not go days without reading OA mail. A backend other than connector or paste reads no mail.
export const INBOX_NUDGE_HOURS = 24;
const INBOX_MARKS = ['.student-inbox-last-read', '.student-inbox-last-pass'];
const OPEN_APPLICATION = /^\|\s*\d+\s*\|(?:[^|]*\|){4}\s*(Applied|Responded|Assessment|Interview|Offer)\s*\|/im;
export function inboxNudge({ dataDir, config, nowMs = Date.now() }) {
  if (!config || config.mailbox?.schedule === 'on' || !['connector', 'paste'].includes(config.mailbox?.backend ?? 'connector')) return null;
  const marks = INBOX_MARKS.map((f) => Number(existsSync(join(dataDir, f)) ? readFileSync(join(dataDir, f), 'utf8').trim() : NaN)).filter(Number.isFinite);
  const last = marks.length ? Math.max(...marks) : null;
  if (last !== null && nowMs - last <= INBOX_NUDGE_HOURS * 3600000) return null;
  // Never read: only once an application is out (a tracker row at Applied or later), since until then no mail waits.
  if (last === null && !OPEN_APPLICATION.test(existsSync(join(dataDir, 'applications.md')) ? readFileSync(join(dataDir, 'applications.md'), 'utf8') : '')) return null;
  return `inbox: ${last === null ? 'not read here yet' : `not read for ${Math.floor((nowMs - last) / 3600000)} h`}; say "check my inbox" first, so no OA deadline or interview invite waits unseen`;
}
const unwatched = (config) => config.automation === 'manual' || config.chrome_in_schedule !== 'yes';

// The zero-model daily run for a manual student. Due when neither a scheduled daily run (ledger kind daily) nor a
// session-started one (kind session-daily, which daily.mjs --record-run writes) finished in SESSION_DAILY_HOURS, and no
// session started one in SESSION_DAILY_RETRY_HOURS (data/.session-daily-start, so a run still going or one that failed is
// not started again at every session). A root without the upstream scanner (a test root) has nothing to run.
export const SESSION_DAILY_HOURS = 20;
export const SESSION_DAILY_RETRY_HOURS = 2;
export const SESSION_DAILY_MARK = '.session-daily-start';
export const SESSION_DAILY_KIND = 'session-daily';
export const sessionDailyLine = (pid) => `finding: no daily run in ${SESSION_DAILY_HOURS} h, so today's zero-model finding run started in the background (pid ${pid}; no model call, nothing sent); its digest lands in data/digest/ and new rows in data/pipeline.md`;
export async function sessionDiscovery({ root, packRoot, dataDir, nowMs = Date.now(), spawnFn = spawn }) {
  if (!existsSync(join(root, 'scan.mjs'))) return null;
  const rows = await readRuns(dataDir).catch(() => []);
  const ms = (v) => Date.parse(String(v ?? ''));
  const last = Math.max(-Infinity, ...['daily', SESSION_DAILY_KIND].map((k) => ms(lastSuccess(rows, k))).filter(Number.isFinite));
  if (nowMs - last < SESSION_DAILY_HOURS * 3600000) return null;
  const mark = join(dataDir, SESSION_DAILY_MARK);
  const started = Number(existsSync(mark) ? readFileSync(mark, 'utf8').trim() : NaN);
  if (Number.isFinite(started) && nowMs - started < SESSION_DAILY_RETRY_HOURS * 3600000) return null;
  mkdirSync(join(dataDir, 'logs'), { recursive: true });
  const fd = openSync(join(dataDir, 'logs', 'session-daily.log'), 'a');
  try {
    const child = spawnFn(process.execPath, [join(packRoot, 'scripts', 'daily.mjs'), '--root', root, '--data-dir', dataDir, '--record-run'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], windowsHide: true });
    child.unref?.();
    writeFileSync(mark, `${nowMs}\n`);
    return child.pid ?? 0;
  } finally {
    closeSync(fd);
  }
}

// Outreach replies by email for a manual student: with no scheduled reply watch, replies to the outreach emails of the
// last 30 days are read once per session by the agent's Gmail connector, read only, and handed to reply-watch poll (it
// drafts answers into a batch; nothing is sent). Not repeated within REPLY_CHECK_HOURS of the last poll
// (data/.reply-watch-last-poll, which reply-watch poll writes).
export const REPLY_CHECK_HOURS = 4;
export const replyCheckLine = (query) => `replies: outreach emails wait for an answer; read them first with the Gmail connector (read only) using the search ${query}, save the messages as a JSON list of { id, from, subject, text, date } and run node student/scripts/reply-watch.mjs poll --input <file> (it drafts replies into a batch for your OK; nothing is sent)`;
export async function replyCheck({ dataDir, config, nowMs = Date.now() }) {
  if (!config || config.automation !== 'manual' || !['connector', 'paste'].includes(config.mailbox?.backend ?? 'connector')) return null;
  const mark = join(dataDir, REPLY_POLL_MARK);
  const last = Number(existsSync(mark) ? readFileSync(mark, 'utf8').trim() : NaN);
  if (Number.isFinite(last) && nowMs - last < REPLY_CHECK_HOURS * 3600000) return null;
  const query = replyQuery(await readActionLog(join(dataDir, 'action-log.tsv')), nowMs);
  return query ? replyCheckLine(query) : null;
}

export async function sessionStart({ root, packRoot, dataDir = resolvePaths({ root }).dataDir, update = runUpdate, refresh = refreshOverride, verify = verifyAndRestore, t14On, due, nowMs = Date.now(), discover = null }) {
  const lines = [];
  try {
    lines.push(...collapseOffline((await update({ root, packRoot, safetyOnly: true })).lines).filter((l) => !ROUTINE_RE.test(l)));
  } catch (err) {
    lines.push(isNetworkFailure(err) ? OFFLINE_LINE : `pack update failed: ${oneLine(err?.message) || 'unknown error'}`);
  }
  // Runs after the update step because that step can replace AGENTS.student.md. An unwritable folder costs one line.
  try {
    const res = refresh({ root, packRoot });
    if (res.line) lines.push(res.line);
  } catch (err) {
    lines.push(`AGENTS.override.md not refreshed (${oneLine(err.message) || 'write failed'})`);
  }
  // verify is injectable so tests that point packRoot at this checkout never restore its working tree from HEAD.
  const integrity = verify({ packRoot });
  if (integrity.restored || !integrity.ok) lines.push(integrity.message);
  lines.push(...runBudgetSessionStart({ root, packRoot }));

  let config = null;
  let problem = null;
  try {
    config = await loadStudentConfig({ root });
  } catch (err) {
    problem = `config problem: ${String(err.message).split('\n')[0]}`;
  }
  const presets = config && presetProblem(config, packRoot ?? resolvePaths({ root }).packRoot);
  if (presets) problem = `config problem: ${presets}`;
  // The last lines decide what the agent does next, so they are never the ones cut by the line cap.
  let tail;
  // A file that exists but does not load is a typo to fix, not a missing setup: the interview re-run reads the file first
  // and could not offer the student's own values back, so it is not started over a broken file.
  if (problem) tail = ['CONFIG: config/student.yml does not load (the config problem line names it); ask the student to fix that line in the file, then run session-start again. Do not start the interview over it'];
  else if (!config || !config.onboarding.complete) tail = ['INTERVIEW: run student/interview/interview.md before anything else'];
  else {
    if (config.automation === 'manual') {
      // Manual runs no scheduled finding, so each session says so once; the student may have chosen it on purpose. The
      // session then starts the zero-model daily run itself when none finished in SESSION_DAILY_HOURS. Only the CLI passes
      // discover (sessionDiscovery), so a caller that builds the lines starts no background process.
      let found = null;
      try {
        const pid = discover && await discover({ root, packRoot: packRoot ?? resolvePaths({ root }).packRoot, dataDir, nowMs });
        if (pid !== null && pid !== undefined) found = sessionDailyLine(pid);
      } catch (err) {
        found = `finding: today's zero-model finding run not started (${oneLine(err.message)})`;
      }
      lines.push(MANUAL_LINE, ...(found ? [found] : []), ...(await manualRecheck({ root, dataDir, config })));
      try {
        const replies = await replyCheck({ dataDir, config, nowMs });
        if (replies) lines.splice(lines.indexOf(MANUAL_LINE), 0, replies);
      } catch (err) {
        lines.push(`reply check not run (${oneLine(err.message)})`);
      }
      const dueLines = await manualDue({ root, dataDir, config, ...(due ? { due } : {}) });
      // On a day with something due, an "up to date" update line says nothing the student acts on: it gives way.
      if (dueLines.length) for (let i = lines.length - 1; i >= 0; i--) if (UP_TO_DATE.test(lines[i])) lines.splice(i, 1);
      lines.push(...dueLines);
    }
    let waitingLine = null;
    if (unwatched(config)) {
      try {
        const waiting = await awaitingOutreach(dataDir);
        // After the warnings and ahead of the manual and due lines, so it is the first thing to do in the session.
        const at = lines.indexOf(MANUAL_LINE);
        if (waiting) {
          waitingLine = REPLY_READS_LINE(waiting);
          lines.splice(at < 0 ? lines.length : at, 0, waitingLine);
        }
      } catch (err) {
        lines.push(`outreach wait check not run (${oneLine(err.message)})`);
      }
    }
    // After the warnings (update, integrity, clamps, stops) and ahead of the reply-reads, manual and due lines: reading
    // the inbox comes first among the things to do, and the line cap never drops a warning for it.
    const nudge = inboxNudge({ dataDir, config, nowMs });
    if (nudge) {
      const todo = lines.findIndex((l) => l === MANUAL_LINE || (waitingLine && l === waitingLine));
      lines.splice(todo < 0 ? lines.length : todo, 0, nudge);
    }
    const on = t14On ?? isOn('T14', { overrides: readOverrides(root) });
    tail = [`outreach=${config.switches.outreach} handshake=${config.switches.handshake}`, ...guidedLines({ dataDir, root, t14On: on, oneLine: true })];
  }
  // When the head still overflows, the budget session id is the line that gives way: warnings (override, integrity,
  // clamps, stops, a failed update) come first, so a cut never hides one.
  const all = problem ? [problem, ...lines] : lines;
  const plain = (l) => /^session \S+$/.test(l);
  const head = [...all.filter((l) => !plain(l)), ...all.filter(plain)];
  return [...head.slice(0, MAX_LINES - tail.length), ...tail];
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: {} });
  const paths = resolvePaths({ root: flags.root });
  // Under node --test (NODE_TEST_CONTEXT, inherited by spawned scripts) the CLI starts no background finding run: a test's
  // temp root must not get a detached daily.mjs that outlives it (on Windows it keeps the folder locked).
  const discover = process.env.NODE_TEST_CONTEXT ? null : sessionDiscovery;
  for (const l of await sessionStart({ root: paths.root, packRoot: paths.packRoot, discover })) console.log(l);
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);

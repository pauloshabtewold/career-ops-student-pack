#!/usr/bin/env node
// Entry point the installed schedule starts. It runs the inbox pass first when mailbox.schedule is on, then the
// zero-token daily run, then, only for scheduled-discovery-plus-triage, the model triage, each as its own child process
// so one cannot stop the other. The inbox pass goes first so an OA or invite it reads is in the same morning's due-today
// block and due ping, and alert rows it stages are graded the same run.
// daily.mjs gets 60 minutes. The triage child gets a timeout that scales with the chunks the student's triage budget
// allows today and stays under run_lock_hours (triageChildTimeoutMs in daily-triage.mjs); it also gets that timeout as
// --deadline so it ends cleanly before the kill.
// Usage: scheduled.mjs [--root R] [--data-dir D] [--today YYYY-MM-DD] [--log-file F] [--agent claude|codex] [--agent-path PATH] [--claude PATH] [--check] [--fresh]
// --fresh is the hourly entry; it also pushes once when no daily run has started for 30 hours (dailyGapPush, push set
// up only). The zero-token fresh-scan.mjs, then (under scheduled-discovery-plus-triage, when it added
// rows) daily-triage.mjs --hourly on at most 20 of them, then autopilot.mjs --hourly, whose reads (replies, contact
// search) go only through the read runner (lib/read-runner.mjs) while readGateOpen holds; nothing scheduled submits or
// sends. Both entries set CAREER_OPS_SCHEDULED=1 for themselves and their children, so the browser queue refuses to run
// and the read runner checks the gate itself.
// A paused schedule (data/.schedule-paused, set by schedule.mjs pause) exits 0 and starts nothing. Each run is recorded in
// data/student-runs.tsv; missed daily slots since the last success are written to data/.missed-runs.txt for the digest,
// and the daily steps run once, followed by the autopilot (scripts/autopilot.mjs).
// --check starts nothing: it tests each enabled step (daily run dry run, inbox pass check, triage agent present), prints
// one 'check <step>: ok|off|failed (<reason>)' line per step and exits 1 when an enabled step failed. schedule.mjs verify uses it.
// Exit 0 always otherwise: a scheduler that sees a failure retries, and every step already reports its own problems.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { resolveAgentPath, AGENT_TIMEOUT_MS } from '../lib/agent.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { clearDailyRun, dayDone, lastSuccess, markDailyRun, missedLine, missedSlots, pausedDates, readRuns, recordRun } from '../lib/run-ledger.mjs';
import { oneLine, stepErrorText } from '../lib/text.mjs';
import { appendDigestLines } from '../lib/triage-budget.mjs';
import { prefilterTriage, stepRunners, sweepDue } from '../lib/ingest.mjs';
import { readProbeRecord } from '../lib/read-runner.mjs';
import { readGateOpen } from '../lib/shared/read-runner-core.mjs';
import { defaultRunner } from '../lib/upstream.mjs';
import { ping, pushSetUp } from '../lib/outreach-ping.mjs';
import { startSweepIfDue } from './ats-sweep.mjs';
import { AUTOPILOT_STOPPED_LINE, HOURLY_STOPPED_LINE } from './autopilot.mjs';
import { effectiveLimits } from './budget.mjs';
import { HOURLY_LIMIT, TRIAGE_STOPPED_LINE, plannedChunks, triageChildTimeoutMs } from './daily-triage.mjs';
import { refreshHealth } from './health-line.mjs';
import { falseDropSample } from './false-drop-sample.mjs';
import { weeklyJudge } from './fail-audit.mjs';
import { FAIL_AUDIT_MARK } from './weekly-feedback.mjs';
import { FRESH_ALL_FAILED_LINE, FRESH_STOPPED_LINE } from './fresh-scan.mjs';
import { fastLaneSettings } from '../lib/shared/fast-lane.mjs';
import { ackGiven } from '../lib/shared/linkedin-guard.mjs';
import { INBOX_FAILED_LINE } from './inbox-pass.mjs';
import { PAUSE_FILE } from './schedule.mjs';

const CHILD_TIMEOUT_MS = 60 * 60 * 1000;
// The inbox pass child gets the agent's own 15 minutes; its agent call ends at the --deadline passed to it.
const INBOX_TIMEOUT_MS = AGENT_TIMEOUT_MS;
// The child's own deadline falls this much before the wrapper's kill, so a timed-out agent call still writes its digest line.
const INBOX_DEADLINE_MARGIN_MS = 60 * 1000;

// A schedule installed before the agent flags existed passes only --claude; it keeps working until reinstalled.
const agentFlagsFor = ({ agent, agentPath, claude }) => (agentPath ? ['--agent', agent, '--agent-path', agentPath] : claude ? ['--claude', claude] : []);

export const MISSED_FILE = '.missed-runs.txt';
// The start of both lines daily.mjs prints when it stops early: a config parse error or a setup error (main), or an error
// inside the locked run, such as a failed snapshot. A held lock prints its own line ("another run is in progress").
export const DAILY_STOPPED_LINE = 'student-daily: stopped';

// The autopilot runs on every non-manual schedule once setup is done. Setup records chrome_in_schedule with the schedule
// probe (yes or no); a key still unset after onboarding counts as no, so the batches are prepared and only the Chrome
// steps wait. Before onboarding is complete the schedule runs the discovery and triage steps only.
export function runsAutopilot(config) {
  if (!config || config.automation === 'manual') return false;
  return ['yes', 'no'].includes(config.chrome_in_schedule) || Boolean(config.onboarding?.complete);
}

// Writes the missed-slots line the digest reads, or removes a stale one; a first run has nothing missed and days recorded
// as paused are never missed runs. A ledger that cannot be read counts as nothing missed, so the run itself still goes ahead.
export async function catchUp({ dataDir, root = null, config, kind, start, out }) {
  const file = join(dataDir, MISSED_FILE);
  try {
    const rows = await readRuns(dataDir);
    const missed = missedSlots({ lastSuccess: lastSuccess(rows, kind), now: new Date(start), tz: config?.timezone, kind, skip: pausedDates(rows, config?.timezone) });
    const line = missedLine(missed);
    if (line) writeFileSync(file, `${line}\n`);
    else rmSync(file, { force: true });
    // The next run after the computer was off or asleep pushes the missed count when a push URL is set up.
    if (line) await notifyPush({ dataDir, root, config, kind: 'missed', line, count: missed.dates.length + missed.count, out });
  } catch (err) {
    rmSync(file, { force: true });
    out(`scheduled: run ledger unreadable (${oneLine(err.message)}); missed runs not counted`);
  }
}

// Each script runs as its own child process, so a crash or timeout in the daily run cannot stop triage and the reverse.
// daily.mjs gets --via-scheduled so it knows this wrapper already starts triage.
export async function scheduledRun({ root, packRoot, passThrough, agent, agentPath, claude, dataDir = resolvePaths({ root }).dataDir, today, runner = defaultRunner, out = (s) => console.log(s), falseDrop = falseDropSample, judge = weeklyJudge }) {
  if (existsSync(join(dataDir, PAUSE_FILE))) {
    out('scheduled: paused (node student/scripts/schedule.mjs resume turns it back on)');
    // The paused day is recorded so the next run does not list it as a missed run.
    const now = new Date().toISOString();
    await recordRun(dataDir, { start: now, end: now, kind: 'daily', status: 'paused' }).catch(() => {});
    return 0;
  }
  // RunAtLoad starts this entry at every login and at install, so a day whose daily run already finished ok is not run
  // again.
  const ranToday = await dailyRanToday({ root, dataDir, today });
  if (ranToday) {
    out(`scheduled: the daily run already finished today (${ranToday}); nothing to do`);
    return 0;
  }
  const start = new Date().toISOString();
  mkdirSync(dataDir, { recursive: true });
  // While this run is in progress the hourly job sends nothing (autopilot.mjs --hourly reads the marker).
  markDailyRun(dataDir);
  try {
    return await dailySteps({ root, packRoot, passThrough, agent, agentPath, claude, dataDir, today, runner, out, start, falseDrop, judge });
  } finally {
    clearDailyRun(dataDir);
  }
}

// The start of the daily run that made today done, or null: one that finished ok with no failed step, or a second ok
// run, so a day whose triage (or another step) failed runs once more. Today is the student's local date
// (config.timezone, or --today); an unreadable ledger or config counts as not run, so the run goes ahead.
export async function dailyRanToday({ root, dataDir, today = null, load = loadStudentConfig }) {
  try {
    const config = await load({ root }).catch(() => null);
    const clock = createClock({ timezone: config?.timezone });
    const day = today ?? clock.today();
    return dayDone(await readRuns(dataDir), 'daily', (start) => clock.localTime(new Date(start)).date === day);
  } catch {
    return null;
  }
}

async function dailySteps({ root, packRoot, passThrough, agent, agentPath, claude, dataDir, today, runner, out, start, falseDrop, judge }) {
  const early = await loadStudentConfig({ root }).catch(() => null);
  await catchUp({ dataDir, root, config: early, kind: 'daily', start, out });
  let ran = 0;
  // { name, why } per step that crashed, timed out or printed its stop line, as the personal scheduled.mjs keeps them.
  const failed = [];
  const day = today ?? createClock({ timezone: early?.timezone }).today();
  // Every child exits 0 after catching its own errors, so its stop line, not its exit code, says it did nothing.
  const child = (script, extra = [], timeout = CHILD_TIMEOUT_MS, failLines = []) => {
    ran++;
    const name = script.replace(/\.mjs$/, '');
    try {
      const text = String(runner(process.execPath, [join(packRoot, 'scripts', script), ...extra, ...passThrough], { cwd: root, timeout }) ?? '');
      if (text.trim()) out(text.trimEnd());
      const stop = text.split('\n').find((l) => failLines.some((f) => l.startsWith(f)));
      if (!stop) return true;
      failed.push({ name, why: stop.trim() });
      return stop.trim();
    } catch (err) {
      out(`scheduled: ${script} stopped (${stepErrorText(err)})`);
      failed.push({ name, why: `${script} stopped (${stepErrorText(err)})` });
      return `${script} stopped (${stepErrorText(err)})`;
    }
  };
  const agentFlags = agentFlagsFor({ agent, agentPath, claude });
  // The inbox pass runs before daily.mjs, as the personal run does, so an OA or invite it reads this morning is in
  // today's due-today block and due ping; the pass pushes its own count-only alert for them when push is set up.
  // inbox-pass.mjs reads --agent and --agent-path only, so a schedule with just --claude lets it use the configured agent.
  if (early?.mailbox?.schedule === 'on') child('inbox-pass.mjs', [...(agentPath ? agentFlags : []), '--deadline', String(Date.now() + INBOX_TIMEOUT_MS - INBOX_DEADLINE_MARGIN_MS)], INBOX_TIMEOUT_MS, [INBOX_FAILED_LINE]);
  const daily = child('daily.mjs', ['--via-scheduled'], CHILD_TIMEOUT_MS, [DAILY_STOPPED_LINE]);
  // A daily stop is reported by stoppedDigest (its Failures line) and the failed ledger row, never by a failed-step line:
  // a digest daily.mjs already wrote is kept exactly as it is. Only the daily entry goes: a step that failed before it
  // (the inbox pass) keeps its failed-step line and its place in the failure push count.
  if (daily !== true) {
    stoppedDigest({ dataDir, today: day, why: daily, out });
    const at = failed.findIndex((f) => f.name === 'daily');
    if (at >= 0) failed.splice(at, 1);
  }
  // The digest has read the missed runs; a later manual daily run must not repeat them.
  rmSync(join(dataDir, MISSED_FILE), { force: true });
  let config = null;
  try {
    config = await loadStudentConfig({ root });
  } catch (err) {
    out(`scheduled: config unreadable (${oneLine(err.message)}); daily triage skipped`);
  }
  if (config?.automation === 'scheduled-discovery-plus-triage') {
    // The deadline is when this wrapper's timeout kills the child. daily-triage stops starting chunks it could not finish
    // by then, because a kill mid-call would lose that chunk's ledger row while the agent kept spending.
    const timeout = triageTimeout({ config, dataDir, today });
    child('daily-triage.mjs', [...agentFlags, '--deadline', String(Date.now() + timeout)], timeout, [TRIAGE_STOPPED_LINE]);
    // Sundays: the false-drop sample (one call at the triage tier on the triage agent). It runs here and not in daily.mjs,
    // which makes no model call, and in process rather than as a child, so the daily children stay the same on every
    // day of the week; its rate lines and any warning go into today's digest after daily.mjs wrote it.
    if (isSunday(day)) {
      try {
        const res = await falseDrop({ root, dataDir, packRoot, config, today: day, deps: { agentPath: agentPath ?? claude ?? null } });
        for (const line of res.lines) out(line);
        if (res.status === 'failed') failed.push({ name: 'false-drop-sample', why: res.lines[0] });
      } catch (err) {
        out(`scheduled: false-drop-sample stopped (${stepErrorText(err)})`);
        failed.push({ name: 'false-drop-sample', why: `false-drop-sample stopped (${stepErrorText(err)})` });
      }
    }
    // The re-judge of the week's judgment FAILs at the triage tier with the triage prompt (fail-audit weeklyJudge),
    // unattended, so it never waits for a session the student may not open. It is due on a Sunday, and after a missed
    // Sunday on the next scheduled run (7 days since the last judge that finished, FAIL_AUDIT_MARK, as the liveness sweep).
    const judgeMark = join(dataDir, FAIL_AUDIT_MARK);
    if (sweepDue(existsSync(judgeMark) ? readFileSync(judgeMark, 'utf8') : '', day)) {
      try {
        const res = await judge({ root, dataDir, packRoot, config, today: day, deps: { agentPath: agentPath ?? claude ?? null } });
        for (const line of res.lines) out(line);
        if (res.status === 'failed') failed.push({ name: 'fail-audit', why: res.lines.at(-1) });
        else writeFileSync(judgeMark, `${day}\n`);
      } catch (err) {
        out(`scheduled: fail-audit judge stopped (${stepErrorText(err)})`);
        failed.push({ name: 'fail-audit', why: `fail-audit judge stopped (${stepErrorText(err)})` });
      }
    }
  }
  if (runsAutopilot(config)) child('autopilot.mjs', [], CHILD_TIMEOUT_MS, [AUTOPILOT_STOPPED_LINE]);
  failedStepLines({ dataDir, today: day, failed, out });
  await failurePush({ dataDir, root, config: config ?? early, count: (daily !== true ? 1 : 0) + failed.length, out });
  try {
    // A run whose daily step or every step stopped did nothing the day needed, so it is not a success: run health
    // reports it and the next run lists this day as missed. Any other failed step leaves the run ok, as personal records
    // it, with failed=<step> in detail so the next start that day runs once more (dailyRanToday).
    const status = daily !== true || (ran && failed.length === ran) ? 'failed' : 'ok';
    await recordRun(dataDir, { start, end: new Date().toISOString(), kind: 'daily', status, detail: failed.length ? `failed=${failed.map((f) => f.name).join(',')}` : '' });
  } catch (err) {
    out(`scheduled: run not recorded (${oneLine(err.message)})`);
  }
  // daily.mjs stored its Health line before the inbox pass, triage and autopilot ran; rewrite it so the digest and the
  // run log count their failures too.
  try {
    await refreshHealth({ root, dataDir, date: day });
  } catch (err) {
    out(`scheduled: health line not updated (${oneLine(err.message)})`);
  }
  return 0;
}

// The hourly job's alert for a daily run that stopped (the computer was on, since the hourly job ran, but no daily run
// started): once the newest daily run in the ledger started DAILY_GAP_HOURS ago or more, one count-only push, once per gap
// (DAILY_GAP_MARKER holds the start of the daily run the gap follows). Only with push set up and automation not manual;
// a ledger with no daily run yet (a fresh install) has no gap. Returns whether it pushed. deps { fetch, env } for tests.
export const DAILY_GAP_HOURS = 30;
export const DAILY_GAP_MARKER = '.daily-gap-pushed';
export async function dailyGap({ dataDir, root = null, config, nowMs = Date.now(), out = () => {}, deps = {} }) {
  if (!config || config.automation === 'manual' || !pushSetUp(config)) return false;
  const last = (await readRuns(dataDir)).filter((r) => r.kind === 'daily' && Number.isFinite(Date.parse(r.start ?? ''))).map((r) => r.start).sort().at(-1);
  if (!last || nowMs - Date.parse(last) < DAILY_GAP_HOURS * 3600000) return false;
  const marker = join(dataDir, DAILY_GAP_MARKER);
  if (existsSync(marker) && readFileSync(marker, 'utf8').trim() === last) return false;
  writeFileSync(marker, `${last}\n`);
  await notifyPush({ dataDir, root, config, kind: 'stale-daily', line: `no daily run since ${last}`, count: 1, out, deps });
  return true;
}

// Push for run problems follows lib/outreach-ping.mjs pushSetUp, the rule the inbox pass's urgent push follows too.
export { pushSetUp };

// One count-only push (kind failure or missed) when push is set up; with none the digest lines are all the student gets.
// A push failure is kept in pings.md by ping().
async function notifyPush({ dataDir, root = null, config, kind, line, count, out, deps = {} }) {
  if (!count || !pushSetUp(config)) return;
  try {
    await ping({ dataDir, root, config: { ...config, outreach: { ...config.outreach, ping: 'push' } }, kind, line, count, ...(deps.fetch ? { fetchFn: deps.fetch } : {}), ...(deps.env ? { env: deps.env } : {}) });
  } catch (err) {
    out(`scheduled: ${kind} push not sent (${oneLine(err.message)})`);
  }
}

// One count-only push per run that had a failed step (a daily stop counts as one).
async function failurePush({ dataDir, root = null, config, count, out }) {
  await notifyPush({ dataDir, root, config, kind: 'failure', line: `${count} scheduled step${count === 1 ? '' : 's'} failed`, count, out });
}

// One digest line and one run-log line per failed step, in the personal wording ("daily step <name> failed (<why>)"),
// which the shared health line counts wherever in the digest it stands.
function failedStepLines({ dataDir, today, failed, out }) {
  if (!failed.length) return;
  try {
    appendDigestLines({ dataDir, today, heading: 'Scheduled run', lines: failed.map((f) => `daily step ${f.name} failed (${f.why}); the run went on`) });
  } catch (err) {
    out(`scheduled: digest line not written (${oneLine(err.message)})`);
  }
  try {
    const at = new Date().toISOString();
    appendFileSync(join(dataDir, 'run-log.md'), failed.map((f) => `- ${at} scheduled: daily step ${f.name} failed (${f.why})\n`).join(''));
  } catch (err) {
    out(`scheduled: run-log line not written (${oneLine(err.message)})`);
  }
}

// What the stop line says about the rest of the day: daily.mjs stopped before writing its digest, which can be before its
// feeds and merge (a config or snapshot error) or after some of them (an error while building the digest), but this
// wrapper still starts the inbox pass, daily triage and autopilot after it when the config turns them on, and their
// lines and spend show the same day.
const STOPPED_TAIL = 'it stopped before its digest, so its feeds and merge may not have run; the inbox pass, triage and autopilot still run when turned on';

// daily.mjs stopped before its digest, so the day would otherwise have no digest and the health line nothing to read;
// one it already wrote (it always has a Failures section) is kept as it is. A digest whose sections are only ones other
// steps appended (the hourly job's Hourly section, which can come before the daily run) gets the stop line under its
// own Failures heading, so the digest the student reads says the daily run stopped and the health line reads FAIL.
function stoppedDigest({ dataDir, today, why, out }) {
  const file = join(dataDir, 'digest', `student-${today}.md`);
  if (existsSync(file)) {
    const headings = readFileSync(file, 'utf8').match(/^## .*$/gm) ?? [];
    if (!headings.length || headings.includes('## Failures')) return;
    try {
      appendDigestLines({ dataDir, today, heading: 'Failures', lines: [`daily run: ${why}; ${STOPPED_TAIL}`] });
    } catch (err) {
      out(`scheduled: digest line not written (${oneLine(err.message)})`);
    }
    return;
  }
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, [`# Student daily run ${today}`, '', '## Failures', `- daily run: ${why}; ${STOPPED_TAIL}`, ''].join('\n'));
  } catch (err) {
    out(`scheduled: digest not written (${oneLine(err.message)})`);
  }
}

const isSunday = (day) => new Date(`${day}T00:00:00Z`).getUTCDay() === 0;
// The date of the last fail-audit judge that finished (data/.fail-audit-judge), shared with weekly-feedback.mjs.
export { FAIL_AUDIT_MARK };

// The rows the hourly fresh scan added (fresh-scan.mjs prints `fresh-scan: N new row(s)`; it has run the free rules on
// them already), or 0.
export const freshAdded = (text) => Number(/^fresh-scan: (\d+) new row/m.exec(String(text ?? ''))?.[1] ?? 0);
export const HOURLY_TRIAGE_TIMEOUT_MS = 30 * 60 * 1000;
// The rows scripts/fast-lane-resolve.mjs moved to their employer posting this hour (its last line), or 0.
export const resolvedCount = (text) => Number(/^fast-lane-resolve: (\d+) resolved/m.exec(String(text ?? ''))?.[1] ?? 0);

// Hourly triage of the rows the fresh scan just added: at most HOURLY_LIMIT (20), newest first, counted against today's
// triage_budget.daily (daily-triage.mjs --hourly). Only under automation scheduled-discovery-plus-triage; otherwise one
// digest line says why it was skipped. daily-triage takes the .student-triage lock with no wait and says so when another
// triage holds it, and writes its own digest line when today's budget is spent.
export async function hourlyTriage({ added, root, dataDir, child, out, load = loadStudentConfig, today = null, agentFlags = [] }) {
  if (!added) return 'none';
  const config = await load({ root }).catch(() => null);
  if (config?.automation !== 'scheduled-discovery-plus-triage') {
    const day = today ?? createClock({ timezone: config?.timezone }).today();
    const line = `hourly triage skipped: automation is ${config?.automation ?? 'unset'}, not scheduled-discovery-plus-triage; new rows wait for triage`;
    // The line goes into the digest once a day (a marker file names the day it was written); the run log gets it hourly.
    const marker = join(dataDir, SKIP_LINE_MARKER);
    let written = null;
    try { written = readFileSync(marker, 'utf8').trim(); } catch { written = null; }
    if (written !== day) {
      appendDigestLines({ dataDir, today: day, heading: 'Daily triage', lines: [line] });
      writeFileSync(marker, `${day}\n`);
    }
    out(`scheduled: ${line} (${added} new this hour)`);
    return 'skipped';
  }
  child('daily-triage.mjs', ['--hourly', '--limit', String(HOURLY_LIMIT), ...agentFlags, '--deadline', String(Date.now() + HOURLY_TRIAGE_TIMEOUT_MS)], [TRIAGE_STOPPED_LINE], HOURLY_TRIAGE_TIMEOUT_MS);
  return 'ran';
}
// The day the hourly "triage skipped" digest line was last written.
export const SKIP_LINE_MARKER = '.hourly-triage-skipped';

// Feeds the hourly entry reads more often than the daily run: the job-alert mail (only while mailbox.schedule is on and
// the Gmail read gate is open, one day back; the Gmail-id seen file keeps a message from being staged twice) and the
// Apple and AMD big-tech feed (zero model calls), each at most once every HOURLY_FEED_HOURS by its own time in
// data/.hourly-feeds.json, written before the read so a failing source is not asked again every hour. When either ran,
// merge-post moves the staged rows into Pending and the free title rules run on them, as in the daily run.
export const HOURLY_FEED_HOURS = 3;
export const HOURLY_FEEDS_FILE = '.hourly-feeds.json';
// A few minutes of slack, so an hourly run that starts a little early is not pushed to the next hour.
const FEED_SLACK_MS = 10 * 60000;
export function hourlyFeedsDue({ dataDir, config, nowMs = Date.now(), gmailOpen = null }) {
  let marks = {};
  try {
    marks = JSON.parse(readFileSync(join(dataDir, HOURLY_FEEDS_FILE), 'utf8')) ?? {};
  } catch {
    marks = {};
  }
  const due = (k) => !(nowMs - Date.parse(marks[k] ?? '') < HOURLY_FEED_HOURS * 3600000 - FEED_SLACK_MS);
  const gmail = gmailOpen ?? readGateOpen(config, readProbeRecord({ dataDir }), 'gmail');
  return { alertMail: Boolean(config) && config.mailbox?.schedule === 'on' && gmail && due('alertMail'), bigtech: Boolean(config) && due('bigtech'), marks };
}
export function hourlyFeeds({ root, packRoot, dataDir, config, runner = defaultRunner, out = () => {}, nowMs = Date.now(), gmailOpen = null }) {
  const due = hourlyFeedsDue({ dataDir, config, nowMs, gmailOpen });
  if (!due.alertMail && !due.bigtech) return [];
  const at = new Date(nowMs).toISOString();
  writeFileSync(join(dataDir, HOURLY_FEEDS_FILE), `${JSON.stringify({ ...due.marks, ...(due.alertMail ? { alertMail: at } : {}), ...(due.bigtech ? { bigtech: at } : {}) })}\n`);
  const today = createClock({ timezone: config?.timezone }).localTime(new Date(nowMs)).date;
  const { pack } = stepRunners({ root, dataDir, packRoot, runner });
  const ran = [];
  const step = (name, fn) => {
    try {
      const text = String(fn() ?? '');
      out(`scheduled: hourly ${name}: ${oneLine(text.trim().split('\n').at(-1) ?? '') || 'done'}`);
      ran.push(name);
    } catch (err) {
      out(`scheduled: hourly ${name} stopped (${stepErrorText(err)})`);
    }
  };
  if (due.alertMail) step('alert-mail', () => pack('alert-mail.mjs', ['--today', today, '--days', '1']));
  if (due.bigtech) step('bigtech-feed', () => pack('bigtech-feed.mjs', ['--today', today]));
  if (ran.length) {
    step('merge-post', () => pack('merge-post.mjs', ['--today', today]));
    step('prefilter', () => prefilterTriage(pack));
  }
  return ran;
}

// The hourly entry: the fresh-jobs scan, then autopilot.mjs --hourly (the reply watch, which drafts only, and the
// contact search), both reading only through the read runner when readGateOpen. It exits 0 without work while paused.
// Each run is recorded in data/student-runs.tsv with kind fresh, which the daily missed-slot check never counts; a
// failed record is reported and never fails the run.
// Once a week it also starts the full ATS sweep (scripts/ats-sweep.mjs) as its own detached process, which runs for
// hours without holding this hourly run; sweep replaces startSweepIfDue in tests.
const withoutLogFile = (args) => args.filter((a, i) => a !== '--log-file' && args[i - 1] !== '--log-file');

export async function freshRun({ root, packRoot, passThrough, agent, agentPath, claude, dataDir = resolvePaths({ root }).dataDir, runner = defaultRunner, out = (s) => console.log(s), sweep = startSweepIfDue }) {
  if (existsSync(join(dataDir, PAUSE_FILE))) {
    // A paused row for the hourly kind too, as the personal scheduled.mjs writes, so run health reads a paused stretch as
    // paused and not as a stopped schedule once the student resumes.
    const now = new Date().toISOString();
    await recordRun(dataDir, { start: now, end: now, kind: 'fresh', status: 'paused' }).catch((err) => out(`scheduled: paused hourly run not recorded (${stepErrorText(err)})`));
    return 0;
  }
  const start = new Date().toISOString();
  // Any failed part fails the row, as the personal scheduled.mjs records it: a child that throws, a scan whose every
  // board failed, or a scan or hourly read that stopped. Both children exit 0 on those, so their output decides; an
  // outage recorded as ok would hide it from run health (FRESH_FAIL_RUN).
  let failed = false;
  const child = (script, extra, failLines, timeout = CHILD_TIMEOUT_MS) => {
    try {
      const text = String(runner(process.execPath, [join(packRoot, 'scripts', script), ...extra, ...passThrough], { cwd: root, timeout }) ?? '');
      if (text.trim()) out(text.trimEnd());
      if (text.split('\n').some((l) => failLines.some((f) => l.startsWith(f)))) failed = true;
      return text;
    } catch (err) {
      failed = true;
      out(`scheduled: ${script} stopped (${stepErrorText(err)})`);
      return '';
    }
  };
  // The fast-lane steps never fail the hourly run: a step that stops is named in the run output and the run goes on.
  const side = (script, extra) => {
    try {
      const text = String(runner(process.execPath, [join(packRoot, 'scripts', script), ...extra, ...withoutLogFile(passThrough)], { cwd: root, timeout: CHILD_TIMEOUT_MS }) ?? '');
      if (text.trim()) out(text.trimEnd());
      return text;
    } catch (err) {
      out(`scheduled: fast lane step ${script} stopped (${stepErrorText(err)}); the hourly run goes on`);
      return '';
    }
  };
  // Only once LinkedIn is in use (the acknowledgement): without it no LinkedIn card is read, so no row carries an age.
  const laneConfig = await loadStudentConfig({ root }).catch(() => null);
  const laneOn = fastLaneSettings(laneConfig?.fast_lane).enabled && ackGiven(laneConfig?.outreach?.linkedin_risk_ack);
  const scan = child('fresh-scan.mjs', [], [FRESH_ALL_FAILED_LINE, FRESH_STOPPED_LINE]);
  // With the fast lane on, the once-a-day 24-hour catch-up reads after the hourly scan, then the new 24-hour LinkedIn rows
  // are looked up at their employer, so a row read or resolved this hour is triaged and ranked this hour.
  const catchUp = laneOn ? side('fresh-scan.mjs', ['--fast-lane']) : '';
  const resolved = laneOn ? resolvedCount(side('fast-lane-resolve.mjs', [])) : 0;
  await hourlyTriage({ added: freshAdded(scan) + freshAdded(catchUp) + resolved, root, dataDir, child, out, agentFlags: agentFlagsFor({ agent, agentPath, claude }) });
  child('autopilot.mjs', ['--hourly'], [HOURLY_STOPPED_LINE]);
  if (laneOn) side('rank-queue.mjs', ['--fast-lane-digest']);
  try {
    await recordRun(dataDir, { start, end: new Date().toISOString(), kind: 'fresh', status: failed ? 'failed' : 'ok' });
  } catch (err) {
    out(`scheduled: hourly run not recorded (${stepErrorText(err)})`);
  }
  const config = await loadStudentConfig({ root }).catch(() => null);
  try {
    hourlyFeeds({ root, packRoot, dataDir, config, runner, out });
  } catch (err) {
    out(`scheduled: hourly feeds not run (${stepErrorText(err)})`);
  }
  try {
    await dailyGap({ dataDir, root, config, out });
  } catch (err) {
    out(`scheduled: daily-run gap not checked (${stepErrorText(err)})`);
  }
  try {
    const pid = sweep({ root, packRoot, dataDir });
    // ats-sweep.mjs only proposes when the config cannot be read, so the line must not promise portals.yml changes then.
    if (pid) out(!config
      ? `scheduled: weekly ATS sweep started (pid ${pid}); config/student.yml was not read, so the sweep only proposes boards: proposals land in data/board-proposals.md`
      : config.ats_sweep?.auto_add === false
      ? `scheduled: weekly ATS sweep started (pid ${pid}); proposals land in data/board-proposals.md`
      : `scheduled: weekly ATS sweep started (pid ${pid}); boards that pass the audit go into portals.yml (sweep_companies block), the rest land in data/board-proposals.md`);
  } catch (err) {
    out(`scheduled: weekly ATS sweep not started (${stepErrorText(err)})`);
  }
  return 0;
}

// Tests each enabled step without running it: the daily run through its own --dry-run, the inbox pass through its --check
// (one real Gmail search), the triage agent by looking for its binary. Returns the report lines and whether any failed.
export async function scheduledCheck({ root, packRoot, passThrough, agent, agentPath, claude, runner = defaultRunner }) {
  const lines = [];
  const probe = (script, extra) => {
    try {
      return { ok: true, text: String(runner(process.execPath, [join(packRoot, 'scripts', script), ...extra, ...passThrough], { cwd: root, timeout: INBOX_TIMEOUT_MS })) };
    } catch (err) {
      return { ok: false, text: String(err.stdout ?? ''), reason: stepErrorText(err) };
    }
  };
  const daily = probe('daily.mjs', ['--dry-run']);
  lines.push(daily.ok ? 'check daily run: ok' : `check daily run: failed (${daily.reason})`);
  let config = null;
  try {
    config = await loadStudentConfig({ root });
  } catch (err) {
    lines.push(`check config: failed (${oneLine(err.message)})`);
  }
  const flags = agentFlagsFor({ agent, agentPath, claude });
  if (config?.mailbox?.schedule !== 'on') lines.push('check inbox pass: off');
  else {
    const inbox = probe('inbox-pass.mjs', ['--check', ...(agentPath ? flags : [])]);
    const failed = /inbox pass check: failed \((.*)\)/.exec(inbox.text);
    lines.push(inbox.ok ? 'check inbox pass: ok' : `check inbox pass: failed (${failed?.[1] ?? inbox.reason})`);
  }
  if (config?.automation !== 'scheduled-discovery-plus-triage') lines.push('check triage: off');
  else {
    const configured = config.agent ?? 'claude';
    const found = agentPath ?? claude ?? resolveAgentPath(configured);
    lines.push(found ? 'check triage: ok' : `check triage: failed (${configured} not found)`);
  }
  return { lines, failed: lines.some((l) => /: failed \(/.test(l)) };
}

// A throw while sizing the run (an unreadable ledger or pipeline) falls back to the 60-minute timeout every child had.
function triageTimeout({ config, dataDir, today }) {
  try {
    const day = today ?? createClock({ timezone: config.timezone }).today();
    return triageChildTimeoutMs({ chunks: plannedChunks({ config, dataDir, today: day }), runLockHours: effectiveLimits(config).values.run_lock_hours });
  } catch {
    return CHILD_TIMEOUT_MS;
  }
}

async function main() {
  // A scheduled run: the browser queue refuses and the read runner checks the read gate itself, here and in every child.
  process.env.CAREER_OPS_SCHEDULED = '1';
  const { flags } = parseArgs(process.argv.slice(2), { flags: { agent: 'string', 'agent-path': 'string', claude: 'string', 'log-file': 'string', check: 'boolean', fresh: 'boolean' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  // The schedule points --log-file at data/logs, which a student may have deleted since install; both children append to it.
  if (flags.logFile) mkdirSync(dirname(flags.logFile), { recursive: true });
  const passThrough = [
    '--root', paths.root,
    '--data-dir', paths.dataDir,
    ...(flags.today ? ['--today', flags.today] : []),
    ...(flags.logFile ? ['--log-file', flags.logFile] : []),
  ];
  if (flags.fresh) return freshRun({ root: paths.root, packRoot: paths.packRoot, passThrough, agent: flags.agent, agentPath: flags.agentPath, claude: flags.claude, dataDir: paths.dataDir });
  if (flags.check) {
    const report = await scheduledCheck({ root: paths.root, packRoot: paths.packRoot, passThrough, agent: flags.agent, agentPath: flags.agentPath, claude: flags.claude });
    for (const line of report.lines) console.log(line);
    return report.failed ? 1 : 0;
  }
  try {
    return await scheduledRun({ root: paths.root, packRoot: paths.packRoot, passThrough, agent: flags.agent, agentPath: flags.agentPath, claude: flags.claude, dataDir: paths.dataDir, today: flags.today });
  } catch (err) {
    if (err instanceof UsageError) throw err;
    console.log(`scheduled: stopped (${oneLine(err.message)})`);
    return 0;
  }
}

if (isMain(import.meta.url)) await runCli(main);

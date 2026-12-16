#!/usr/bin/env node
// Zero-token unattended run. It never opens a browser, never calls a language model and never sends anything:
// upstream is reached only through its command-line scripts (lib/upstream.mjs runner) and the pack steps are
// local file work. A failed step lands in the digest and the run still exits 0, so a scheduler never retries it.
// Usage: daily.mjs [--root R] [--data-dir D] [--today YYYY-MM-DD] [--log-file F] [--via-scheduled] [--record-run] [--dry-run]
// --dry-run prints the planned steps and writes nothing. --via-scheduled is passed only by scheduled.mjs. --record-run
// (the session start of a manual student) records the run in data/student-runs.tsv as kind session-daily.
// The weekly ATS sweep (scripts/ats-sweep.mjs startSweepIfDue) is started from here too when due, detached, so a student
// with no hourly schedule still sweeps. The look-alike suggestions run once 7 days have passed since the last ones
// (data/.lookalike-week), so a Sunday the computer was off is caught up on the next run. A run that finished pings the
// optional heartbeat URL in HEALTHCHECK_URL (the environment, else .env beside the data folder; never committed): a
// monitoring service that stops hearing it alerts the student that the computer is off or the schedule stopped.
// Files: data/.student-daily.lock (run lock), data/.snapshots/<date>/, data/digest/student-<date>.md, data/run-log.md
// The digest's Today section comes from lib/digest.mjs: applied, outreach this week, replies waiting, the rows waiting in
// the pipeline's Flagged section, missed runs (data/.missed-runs.txt from scheduled.mjs), the day's token estimate, on
// Sundays the applied rows of the week by source (lib/feed-health.mjs appliedBySource) and, every 50 submitted
// applications, the skill list. After the ingest steps, Flagged aggregator, alert and LinkedIn rows get a zero-model
// employer lookup (flagged.mjs auto-resolve). The github-lists step runs one pass per enabled list plus one, so every
// list is read each day. On Sundays the notes add the Flagged rows expired that week by source and the look-alike
// suggestions (count and top 3). Flagged rows unresolved for 14 days move to Skipped (scripts/flagged.mjs expire), and the
// scan step reads a portals.yml copy without the entries robots.txt denies (lib/ingest.mjs robotsGatePortals).
// The Pipeline section also counts the rows waiting for triage and names the boards the weekly ATS sweep added to
// portals.yml since the last digest; the Run health section judges data/student-runs.tsv with the shared
// run-health-core.mjs (the hourly checks once the ledger holds an hourly row).
// The after-apply step gets the count of replies waiting and prints 'today:' lines, which open the Today section as its
// due-today block; when anything is due, sendDuePing sends one count-only ping through lib/outreach-ping.mjs (kind due:
// a push only with outreach.ping push, always a line in data/outreach/pings.md), and a failed push never fails the run.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { ISO_DATE, createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { LockTimeoutError, acquireLock, releaseLock, withLock } from '../lib/dir-lock.mjs';
import { appliedBySource, feedHealth } from '../lib/feed-health.mjs';
import { LIVENESS_MARK, enabledListCount, failedGate, ingestStepNames, ingestSteps, presetFeedPlugins, robotsGatePortals, stepRunners, sweepDue } from '../lib/ingest.mjs';
import { parsePipeline, sectionRows, serializePipeline } from '../lib/pipeline-md.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { oneLine, stepErrorText } from '../lib/text.mjs';
import { defaultRunner } from '../lib/upstream.mjs';
import { effectiveLimits, unconfirmedSubmitLines } from './budget.mjs';
import { readActionLog } from '../lib/action-log.mjs';
import { readRuns } from '../lib/run-ledger.mjs';
import { sweepAddedSince } from '../lib/shared/board-proposals.mjs';
import { assessRuns } from '../lib/shared/run-health-core.mjs';
import { backlogLines } from '../lib/triage-budget.mjs';
import { backlogCount } from './backfill.mjs';
import { listBatches, readBatch } from '../lib/batch-file.mjs';
import { summaryLines, waitingCounts } from '../lib/digest.mjs';
import { ping as outreachPing } from '../lib/outreach-ping.mjs';
import { acceptCheckLine, weeklySentBy } from '../lib/outreach-state.mjs';
import { lookAtLines } from './rank-queue.mjs';
import { readRotation } from './fresh-scan.mjs';
import { DAILY_TOP } from './liveness-sweep.mjs';
import { brokenSearches } from '../lib/shared/search-rotation.mjs';
import { writeHealth } from './health-line.mjs';
import { skillList } from './skill-list.mjs';
import { picksReport, weeklyFilterReport } from './filter-report.mjs';
import { perDayEstimate } from '../lib/usage-cost.mjs';
import { append as appendLedger, read as readLedger, zeroRow } from '../lib/usage-ledger.mjs';
import { DAILY_STOPPED_LINE, MISSED_FILE } from './scheduled.mjs';
import { readProbeRecord } from '../lib/read-runner.mjs';
import { readGateOpen } from '../lib/shared/read-runner-core.mjs';
import { outreachState } from './outreach-state.mjs';
import { expireRows, expiredBySource, flaggedCount, recordExpired } from './flagged.mjs';
import { recheckLine, weeklyRecheck } from './fail-audit.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import { outcomeReportLines } from './outcome-report.mjs';
import { startSweepIfDue } from './ats-sweep.mjs';
import { recordRun } from '../lib/run-ledger.mjs';
import { parseEnv } from 'node:util';

const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const SEND_ACTIONS = new Set(['apply.submit', 'apply.easy_apply']);

const readIf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');

export const isSunday = (today) => new Date(`${today}T00:00:00Z`).getUTCDay() === 0;

// The monthly steps run once, on the first run in days 1 to 7 of a month, so a laptop asleep on the 1st still catches up.
export function monthlyDue(today, marker) {
  return Number(today.slice(8, 10)) <= 7 && marker.trim() !== today.slice(0, 7);
}

export function snapshot({ dataDir, today, keep }) {
  const snaps = join(dataDir, '.snapshots');
  const dir = join(snaps, today);
  mkdirSync(dir, { recursive: true });
  for (const name of ['applications.md', 'pipeline.md']) {
    if (existsSync(join(dataDir, name))) copyFileSync(join(dataDir, name), join(dir, name));
  }
  const folders = readdirSync(snaps, { withFileTypes: true }).filter((e) => e.isDirectory() && ISO_DATE.test(e.name)).map((e) => e.name).sort();
  const dropped = folders.slice(0, Math.max(0, folders.length - keep));
  for (const name of dropped) rmSync(join(snaps, name), { recursive: true, force: true });
  return dropped.length;
}

// Returns the held lock, or null when a live run owns it; a holder past the run lock age is a hung run and is replaced.
async function acquireRunLock(lockFile, staleMs, now) {
  const lockOptions = { staleMs, timeoutMs: 0 };
  try {
    return { lock: await acquireLock(lockFile, lockOptions), owner: null };
  } catch (err) {
    if (!(err instanceof LockTimeoutError)) throw err;
    const startedAt = Date.parse(err.owner?.started_at ?? '');
    if (Number.isFinite(startedAt) && now().getTime() - startedAt >= staleMs && err.owner?.token) {
      releaseLock(err.lockDir, err.owner.token);
      const lock = await acquireLock(lockFile, lockOptions).catch(() => null);
      if (lock) return { lock, owner: null };
    }
    return { lock: null, owner: err.owner };
  }
}

const MONTHLY_STEPS = ['cycle', 'discover-github-lists', 'audit-portals'];

// Step names in run order. Monthly and Sunday steps are listed only on the days they run.
// sweepMark is the text of data/.liveness-sweep (sweepDue); without one the sweep is planned on Sundays.
export function plannedSteps({ today, markerText, hasConfig, feeds = [], alerts = false, sweepMark = '', lookalikeMark = '' }) {
  if (!hasConfig) return ['config'];
  return ['snapshot', ...(monthlyDue(today, markerText) ? MONTHLY_STEPS : []), ...ingestStepNames({ sweep: sweepDue(sweepMark, today), feeds, alerts }), 'flagged-auto-resolve', 'liveness-top', ...(sweepDue(lookalikeMark, today) ? ['lookalike'] : []), 'verify-pipeline', ...AFTER_STEPS];
}

// The date of the last look-alike suggestions that finished. Due on a Sunday, then 7 days after the last (sweepDue), so a
// missed Sunday is caught up on the next run.
export const LOOKALIKE_MARK = '.lookalike-week';

// After the ingest: today's after-apply reminders, drafts and stale close-outs, then the anonymous metrics counts (sent
// only when the switch is on and a Worker URL is set; scripts/metrics.mjs).
const AFTER_STEPS = ['after-apply', 'metrics'];

// The job-alert read is a scheduled Gmail read through Claude in Chrome, so it runs only while the read gate is open for
// Gmail: chrome_in_schedule yes and a pass read probe (tools/read-probe.mjs) with its gmail task.
export const alertsOn = (config, dataDir) => readGateOpen(config, readProbeRecord({ dataDir }), 'gmail');

// A preset that cannot be read leaves the extra feeds out; github-lists and the scan still run.
function feedsFor(root, config) {
  try {
    return presetFeedPlugins({ root, presets: config?.presets ?? [] });
  } catch {
    return [];
  }
}

// The after-apply 'today:' lines of a step's output, without the prefix: the digest's due-today items.
export const todayItems = (out) => String(out ?? '').split('\n').map((l) => l.trim()).filter((l) => /^today: /.test(l)).map((l) => l.slice(7));

function runSteps({ root, dataDir, packRoot, today, config, limits, runner, results, flags, portalsGate = null, repliesWaiting = null, dueToday = [] }) {
  const step = (name, fn) => {
    try {
      const out = fn();
      // github-lists puts its count line first; a time-budget deferral warning is shown as an extra line. after-apply and
      // metrics show every line: an automatic Discard and the whole metrics notice must reach the student. after-apply's
      // 'today:' lines go to the due-today block instead, so they are not listed twice.
      const extra = ['github-lists', ...AFTER_STEPS].includes(name) ? String(out ?? '').split('\n').map((l) => l.trim()).filter(Boolean).slice(1).filter((l) => !/^today: /.test(l)) : [];
      results.push({ name, ok: true, detail: oneLine(out), extra });
    } catch (err) {
      results.push({ name, ok: false, detail: stepErrorText(err) });
    }
  };
  const { upstream, pack } = stepRunners({ root, dataDir, packRoot, runner });

  if (!config) {
    results.push({ name: 'config', ok: false, detail: 'config/student.yml is missing; run the personalization interview' });
    return;
  }
  let dropped = 0;
  step('snapshot', () => {
    dropped = snapshot({ dataDir, today, keep: limits.snapshots_kept });
    return `kept the newest ${limits.snapshots_kept}, removed ${dropped}`;
  });
  const markerFile = join(dataDir, '.student-monthly');
  if (monthlyDue(today, readIf(markerFile))) {
    step('cycle', () => pack('cycle.mjs'));
    step('discover-github-lists', () => pack('discover-github-lists.mjs'));
    step('audit-portals', () => upstream('audit-portals.mjs', ['--summary']));
    writeFileSync(markerFile, `${today.slice(0, 7)}\n`);
  }
  ingestSteps({ root, dataDir, packRoot, today, runner, step, sweep: sweepDue(readIf(join(dataDir, LIVENESS_MARK)), today), feeds: feedsFor(root, config), flag: (line) => flags.push(line), alerts: alertsOn(config, dataDir), portalsGate, listPasses: enabledListCount(dataDir) + 1 });
  step('flagged-auto-resolve', () => pack('flagged.mjs', ['auto-resolve', '--today', today]));
  // The daily top check between weekly sweeps: the best-scored Pending rows through the ATS API only (no browser), so a
  // posting that closed this week leaves Pending before it reaches an apply batch.
  step('liveness-top', () => pack('liveness-sweep.mjs', ['--top', String(DAILY_TOP), '--today', today]));
  // Weekly look-alike suggestions (zero model calls); they are suggestions in data/lookalike-suggestions.md only. Marked
  // only after a run that finished, so a failed one runs again the next day.
  if (sweepDue(readIf(join(dataDir, LOOKALIKE_MARK)), today)) {
    step('lookalike', () => {
      const out = pack('lookalike.mjs', ['--today', today]);
      writeFileSync(join(dataDir, LOOKALIKE_MARK), `${today}\n`);
      return out;
    });
  }
  // Upstream's tracker health check; a failure (damaged tracker, broken report link) lands in the Failures section.
  step('verify-pipeline', () => upstream('verify-pipeline.mjs'));
  step('after-apply', () => {
    const out = pack('after-apply.mjs', ['due', '--today', today, ...(Number.isInteger(repliesWaiting) ? ['--replies-waiting', String(repliesWaiting)] : [])]);
    dueToday.push(...todayItems(out));
    return out;
  });
  step('metrics', () => pack('metrics.mjs', ['send', '--today', today]));
}

// A health check that throws becomes one digest line; it never fails the run.
function healthLines({ dataDir, today, results, alertMailUnread = false }) {
  let lines;
  try {
    lines = feedHealth({ dataDir, today, results, alertMailUnread });
  } catch (err) {
    lines = [`- not checked (${oneLine(err.message)})`];
  }
  const broken = linkedinSearchLines(readRotation(dataDir));
  return broken.length ? [...lines.filter((l) => l !== '- no feed flagged'), ...broken] : lines;
}

// One feed-health line per LinkedIn saved search whose last loaded pages held no job card (the hourly rotation's
// zero-card count, lib/shared/search-rotation.mjs brokenSearches): the classic search page may be gone, so the feed is
// treated as broken rather than quiet.
export const linkedinSearchLines = (rotation) => brokenSearches(rotation).map((s) => `- linkedin-search: DEAD, "${s.keywords}" loaded ${s.runs} result pages in a row with no job card; LinkedIn may have retired the classic search page, so this feed is treated as broken; open the search in Chrome and check it by hand`);

// data/.digest-mark is "<date>\t<written at>\t<written at on the day before>": when the last digest was written, so the
// next day's digest can count submits made after it (the autopilot submits after the day's digest).
const DIGEST_MARK = '.digest-mark';

function readMark(dataDir, today) {
  const [date = '', at = '', before = ''] = readIf(join(dataDir, DIGEST_MARK)).trim().split('\t');
  return { since: Date.parse(date === today ? before : at), at, date };
}

function writeMark(dataDir, today) {
  const mark = readMark(dataDir, today);
  const before = mark.date === today ? readIf(join(dataDir, DIGEST_MARK)).trim().split('\t')[2] ?? '' : mark.at;
  writeFileSync(join(dataDir, DIGEST_MARK), `${today}\t${new Date().toISOString()}\t${before}\n`);
}

// Today's submits plus earlier-day submits made after the last digest of an earlier day, so autopilot submits count in
// the next digest instead of on no day at all.
function appliedSinceLastDigest(actions, dataDir, today) {
  const { since } = readMark(dataDir, today);
  return actions.filter((r) => SEND_ACTIONS.has(r.action) && (r.date === today || (Number.isFinite(since) && r.date < today && r.ms > since))).length;
}

// The skill list every 50 submitted applications (scripts/skill-list.mjs). It has its own guard so an unreadable bank or
// job text costs one line, not the whole Today summary.
async function autoSkillList({ root, dataDir, today }) {
  try {
    return await skillList({ root, dataDir, today, trigger: 'auto' });
  } catch (err) {
    return { made: false, lines: [`Skill list not built (${oneLine(err.message)})`] };
  }
}

// The zero-model top 10 for the digest; a ranking that fails is one line, never a failed digest.
async function lookAtFact({ dataDir, config, today }) {
  try {
    const lines = await lookAtLines({ dataDir, config, today });
    return lines.length ? lines : null;
  } catch (err) {
    return [`not ranked (${oneLine(err.message)})`];
  }
}

// A fact that cannot be read becomes { error }, which the digest prints as 'not counted (<reason>)', never 0.
async function factOf(fn) {
  try {
    return await fn();
  } catch (err) {
    return { error: oneLine(err.message) };
  }
}

// Feed-health lines that are warnings in the Today section: a feed with no rows against its usual yield, EMPTY, or DEAD.
export const feedWarnings = (lines) => lines.filter((l) => /: (EMPTY,|DEAD,|0 new rows today)/.test(l)).map((l) => `feed ${l.replace(/^- /, '')}`);

// The code-built summary (lib/digest.mjs). Each read failure becomes that line's 'not counted'; the run never fails on
// it. Browser steps waiting for a session are appended by the autopilot, which knows whether the read gate was open.
async function digestSummary({ root, dataDir, today, nowMs, config, limits, dueToday = [], warnings = [] }) {
  try {
    const actions = await factOf(() => readActionLog(join(dataDir, 'action-log.tsv')));
    const fromActions = (fn) => (actions.error ? actions : fn(actions));
    // A submit click never confirmed, blocked or dropped counts as sent with no Applied row; it is due until closed.
    if (!actions.error) dueToday.push(...unconfirmedSubmitLines(actions, nowMs));
    const state = await factOf(() => outreachState(dataDir, nowMs));
    // Model triage runs only under scheduled-discovery-plus-triage; otherwise the found rows get a zero-model ranking.
    const lookAt = config?.automation === 'scheduled-discovery-plus-triage' ? null : await lookAtFact({ dataDir, config, today });
    const skill = await autoSkillList({ root, dataDir, today });
    return { skillMade: skill.made, lines: summaryLines({
      warnings,
      dueToday,
      applied: fromActions((a) => appliedSinceLastDigest(a, dataDir, today)),
      outreach: fromActions((a) => ({ ...weeklySentBy(a, nowMs), connectLimit: limits.connect_per_rolling_7d })),
      replies: state.error ? state : state.due.filter((d) => d.action === 'reply' || d.action === 'referral-ask').length,
      acceptCheck: state.error ? null : acceptCheckLine(state.pendingInvites ?? 0),
      lookAt,
      missed: readIf(join(dataDir, MISSED_FILE)).trim() || null,
      // The 7-day mean of the usage ledger once it holds measured days (printed as measured), else the constants.
      estimate: perDayEstimate(config, { ledgerRows: await readLedger(dataDir).catch(() => []), today }),
      skillList: skill.lines,
      flagged: await factOf(() => flaggedCount(readIf(join(dataDir, 'pipeline.md')))),
      appliedBySource: isSunday(today) ? appliedBySource({ dataDir, today }) : null,
      filterReport: isSunday(today) ? [...(await weeklyFilterReport({ dataDir, today })).lines, ...(await picksReport({ dataDir, today })).lines] : null,
      ...waitingCounts(listBatches(dataDir).map((id) => readBatch(dataDir, id)), actions.error ? [] : actions),
    }) };
  } catch (err) {
    return { skillMade: false, lines: ['## Today', `- summary not built (${oneLine(err.message)})`, ''] };
  }
}

// Run-health problems as warnings at the top of the Today section, so a missed or failing run is read first; the Run
// health section below keeps the full text. 'no problem found', an empty ledger and an unread one are not warnings.
export const healthWarnings = (lines) => (lines ?? []).map((l) => String(l).replace(/^- /, '')).filter((l) => !/^(no problem found|no scheduled run recorded yet|not checked\b)/.test(l)).map((l) => `run health: ${l}`);

// The run ledger judged at nowMs, one line per problem. An empty ledger (a manual run, a new install) has nothing to judge.
export async function runHealthLines({ dataDir, config, nowMs }) {
  try {
    const rows = await readRuns(dataDir);
    if (!rows.length) return ['- no scheduled run recorded yet'];
    const labels = { runsFile: 'data/student-runs.tsv', freshJob: 'the hourly schedule entry, scheduled.mjs --fresh', dailyStart: 'at its scheduled time', timeZone: createClock({ timezone: config?.timezone }).timeZone, machine: 'this computer' };
    const problems = assessRuns(rows, nowMs, labels, { fresh: rows.some((r) => r.kind === 'fresh') });
    return problems.length ? problems.map((p) => `- ${p.text}`) : ['- no problem found'];
  } catch (err) {
    return [`- not checked (${oneLine(err.message)})`];
  }
}

// The boards the weekly ATS sweep added to portals.yml after the last digest of an earlier day (data/ats-sweep.json).
function sweepLines(dataDir, today) {
  try {
    const state = JSON.parse(readIf(join(dataDir, 'ats-sweep.json')) || '{}');
    const since = readMark(dataDir, today).since;
    const added = sweepAddedSince(state, since);
    // The robots.txt skips follow the added list's rule: only the sweep that made them, reported once.
    const skipped = sweepAddedSince({ ...state, added: state.robotsSkipped, addedAt: state.robotsSkippedAt }, since);
    return [
      ...(added.length ? [`- Weekly ATS sweep added ${added.length} board(s) to portals.yml (sweep_companies block): ${added.join(', ')}`] : []),
      ...skipped.map((l) => `- Weekly ATS sweep: ${l}`),
    ];
  } catch (err) {
    return [`- Weekly ATS sweep result not read (${oneLine(err.message)})`];
  }
}

// The Inbox sections already in today's digest: the scheduled run starts the inbox pass before daily.mjs, so its lines
// are kept when the digest is written again below.
export function carriedInboxSections(existing) {
  const out = [];
  let keep = false;
  for (const line of String(existing ?? '').split('\n')) {
    if (/^#{1,2} /.test(line)) keep = line === '## Inbox';
    if (keep) out.push(line);
  }
  while (out.length && out.at(-1).trim() === '') out.pop();
  return out.length ? ['', ...out] : [];
}

// Writes the digest and returns the number of failed steps.
function writeDigest({ dataDir, today, results, notes, flags = [], summary = [], health = [], config = null, feedLines = healthLines({ dataDir, today, results }) }) {
  const pending = sectionRows(parsePipeline(readIf(join(dataDir, 'pipeline.md')) || '# Pipeline\n'), 'Pending').length;
  const failed = results.filter((r) => !r.ok);
  const digest = [
    `# Student daily run ${today}`,
    '',
    '## Steps',
    ...results.flatMap((r) => [`- ${r.name}: ${r.ok ? 'ok' : 'FAILED'}${r.detail ? ` (${r.detail})` : ''}`, ...(r.extra ?? []).map((e) => `- ${r.name}: ${e}`)]),
    '',
    '## Failures',
    ...(failed.length || flags.length ? [...failed.map((r) => `- ${r.name}`), ...flags.map((f) => `- ${f}`)] : ['- none']),
    '',
    ...(notes.length ? ['## Notes', ...notes.map((n) => `- ${n}`), ''] : []),
    '## Feed health',
    ...feedLines,
    '',
    '## Pipeline',
    `- Pending rows: ${pending}`,
    ...backlogLines(backlogCount(readIf(join(dataDir, 'pipeline.md'))), config ?? {}).map((l) => `- ${l}`),
    ...sweepLines(dataDir, today),
    '',
    ...(health.length ? ['## Run health', ...health, ''] : []),
    ...summary,
    ...carriedInboxSections(readIf(join(dataDir, 'digest', `student-${today}.md`))),
  ].join('\n');
  mkdirSync(join(dataDir, 'digest'), { recursive: true });
  writeFileSync(join(dataDir, 'digest', `student-${today}.md`), digest);
  writeMark(dataDir, today);
  return failed.length;
}

// Read-only: no lock, snapshot, digest, run log or log file is touched.
async function dryRunReport({ root, dataDir, today }) {
  let hasConfig = false;
  let configError = '';
  let feeds = [];
  let alerts = false;
  try {
    const config = await loadStudentConfig({ root });
    hasConfig = Boolean(config);
    feeds = feedsFor(root, config);
    alerts = alertsOn(config, dataDir);
  } catch (err) {
    configError = oneLine(err.message);
  }
  const steps = plannedSteps({ today, markerText: readIf(join(dataDir, '.student-monthly')), hasConfig, feeds, alerts, sweepMark: readIf(join(dataDir, LIVENESS_MARK)), lookalikeMark: readIf(join(dataDir, LOOKALIKE_MARK)) });
  console.log(`student-daily dry run: ${steps.length} step(s) would run: ${steps.join(', ')}`);
  if (configError) console.log(`student-daily dry run: config/student.yml is unreadable (${configError}); a real run would stop at the config step`);
  return 0;
}

// Flagged rows unresolved for 14 days move to Skipped under the pipeline lock; a failure costs one note, never the run.
async function expireFlagged(dataDir, today, notes) {
  const file = join(dataDir, 'pipeline.md');
  if (!existsSync(file)) return;
  try {
    const res = await withLock(file, () => {
      const doc = parsePipeline(readFileSync(file, 'utf8'));
      const out = expireRows(doc, today);
      if (out.expired + out.stamped) writeAtomic(file, serializePipeline(doc));
      return out;
    });
    recordExpired(dataDir, today, res.sources);
    if (res.expired) notes.push(`flagged: ${res.expired} row(s) unresolved for 14 days moved to Skipped ('flagged, not resolved')`);
  } catch (err) {
    notes.push(`flagged rows not expired (${oneLine(err.message)})`);
  }
}

// The Sunday notes: Flagged rows expired this week by source, the look-alike suggestions written that day and the
// full outcome report (scripts/outcome-report.mjs outcomeReportLines: rates by source, fit band, posting age and resume
// variant, the refit progress and the verdict; none before the first applied row).
export function sundayNotes(dataDir, today) {
  const notes = [];
  const bySrc = [...expiredBySource(dataDir, today)].sort((a, b) => b[1] - a[1]);
  notes.push(`flagged expired this week by source: ${bySrc.length ? bySrc.map(([src, n]) => `${src} ${n}`).join(', ') : 'none'}`);
  const names = [...readIf(join(dataDir, 'lookalike-suggestions.md')).matchAll(/^\d+\. ([^:\n]+):/gm)].map((m) => m[1].trim());
  notes.push(`look-alike companies: ${names.length} suggestion(s)${names.length ? ` (${names.slice(0, 3).join(', ')}); say which to add` : ''}`);
  notes.push(...outcomeReportLines({ dataDir, today }).map((l) => l.trim()));
  return notes;
}

// The zero-token free-rule recheck (fail-audit.mjs recheck) once a week, under every automation value: a rule fixed
// since, or a location added to the config, brings back the Skipped rows it dropped without anyone saying "daily run".
// The run is weekly by data/.fail-recheck, so a laptop asleep on a Sunday catches up on its next run. A failure costs
// one note, never the run.
async function recheckWeekly({ root, dataDir, config, today, notes }) {
  try {
    const res = await weeklyRecheck({ root, dataDir, config, today });
    if (res) notes.push(recheckLine(res));
  } catch (err) {
    notes.push(`weekly free-rule recheck not run (${oneLine(err.message)})`);
  }
}

// The robots.txt gate for the scan step, taken before the steps because it fetches. A gate that throws skips that day's
// scan (fail closed) and says so in one note.
async function scanGate(root, dataDir, config, notes, fetchFn) {
  if (!config) return null;
  const gate = await robotsGatePortals({ root, dataDir, fetch: fetchFn }).catch(failedGate);
  notes.push(...gate.notes);
  return gate;
}

// The morning ping for the items due today: kind due, count only (lib/outreach-ping.mjs keeps it in pings.md, and posts
// it only when outreach.ping is push). Nothing to send when nothing is due, and at most one a day: data/outreach/
// due-ping.json holds the day of the last one, so a re-run or a catch-up run the same day sends nothing more. A failure
// is recorded, never thrown, so the daily run still exits 0.
export async function sendDuePing({ dataDir, root = null, config, count, fetchFn = globalThis.fetch, env = process.env, now = new Date(), today = now.toISOString().slice(0, 10) }) {
  if (!(count > 0)) return null;
  const mark = join(dataDir, 'outreach', 'due-ping.json');
  try {
    if (existsSync(mark) && JSON.parse(readFileSync(mark, 'utf8'))?.date === today) return { kept: false, pushed: false, skipped: 'already pinged today' };
  } catch {
    // An unreadable mark is replaced below: one more ping beats none.
  }
  try {
    const res = await outreachPing({ dataDir, root, config: config ?? {}, kind: 'due', line: `${count} item(s) due today; see the due today block of the digest`, count, fetchFn, env, now });
    writeFileSync(mark, `${JSON.stringify({ date: today })}\n`);
    return res;
  } catch (err) {
    return { kept: false, pushed: false, error: oneLine(err?.message ?? String(err)) };
  }
}

// The weekly ATS sweep when due (startSweepIfDue: 7 days since the last start, no live sweep), detached, so it runs for
// hours without holding this run; the hourly entry starts it too. A failure to start is one note, never the run.
export function startWeeklySweep({ root, packRoot, dataDir, config, notes, sweep = startSweepIfDue, nowMs = Date.now() }) {
  try {
    const pid = sweep({ root, packRoot, dataDir, nowMs });
    if (pid) notes.push(`weekly ATS sweep started (pid ${pid}); ${config.ats_sweep?.auto_add === false ? 'proposals land in data/board-proposals.md' : 'boards that pass the audit go into portals.yml (sweep_companies block), the rest land in data/board-proposals.md'}`);
    return pid ?? null;
  } catch (err) {
    notes.push(`weekly ATS sweep not started (${oneLine(err.message)})`);
    return null;
  }
}

// The run-health heartbeat: one GET to the https URL in HEALTHCHECK_URL (the environment, else the .env file beside the
// data folder, which a scheduled job reads since it has no shell profile) after a run that finished. A monitoring
// service (a healthchecks-style dead-man check) alerts the student when it stops hearing it, so a computer that is off
// is caught away from it. No URL set: nothing is sent. The request carries nothing but the URL; a failure is one note.
export const HEARTBEAT_ENV = 'HEALTHCHECK_URL';
export const HEARTBEAT_TIMEOUT_MS = 10000;
export async function heartbeat({ root, dataDir, env = process.env, envFile = join(root ?? dirname(dataDir), '.env'), fetchFn = globalThis.fetch }) {
  let url = env[HEARTBEAT_ENV] ?? '';
  if (!url) {
    try {
      url = existsSync(envFile) ? (parseEnv(readFileSync(envFile, 'utf8'))[HEARTBEAT_ENV] ?? '') : '';
    } catch {
      url = '';
    }
  }
  url = String(url).trim();
  if (!url) return { sent: false, reason: 'not set' };
  if (!/^https:\/\/\S+$/.test(url)) return { sent: false, reason: `${HEARTBEAT_ENV} is not an https URL` };
  try {
    const res = await fetchFn(url, { method: 'GET', signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS) });
    return res?.ok ? { sent: true } : { sent: false, reason: `HTTP ${res?.status ?? '?'}` };
  } catch (err) {
    return { sent: false, reason: oneLine(err?.message ?? String(err)) };
  }
}

// Outreach replies waiting for an answer, for the after-apply due-today block; null when they cannot be read.
async function repliesWaitingCount(dataDir, nowMs) {
  try {
    return (await outreachState(dataDir, nowMs)).due.filter((d) => d.action === 'reply' || d.action === 'referral-ask').length;
  } catch {
    return null;
  }
}

// The steps, the digest and the zero-token ledger rows of one locked run; returns how many steps failed and ran.
async function lockedRun({ root, dataDir, packRoot, today, now, config, limits, runner, notes, fetchFn, pingFetch = globalThis.fetch, env = process.env, sweep = startSweepIfDue }) {
  const results = [];
  const flags = [];
  const dueToday = [];
  const repliesWaiting = config ? await repliesWaitingCount(dataDir, now().getTime()) : null;
  const portalsGate = await scanGate(root, dataDir, config, notes, fetchFn);
  try {
    runSteps({ root, dataDir, packRoot, today, config, limits, runner, results, flags, portalsGate, repliesWaiting, dueToday });
  } finally {
    portalsGate?.cleanup();
  }
  if (config) startWeeklySweep({ root, packRoot, dataDir, config, notes, sweep, nowMs: now().getTime() });
  if (config) await expireFlagged(dataDir, today, notes);
  if (config && isSunday(today)) {
    try {
      notes.push(...sundayNotes(dataDir, today));
    } catch (err) {
      notes.push(`sunday notes not built (${oneLine(err.message)})`);
    }
  }
  if (config) await recheckWeekly({ root, dataDir, config, today, notes });
  // With the scheduled inbox pass off and the Gmail read gate closed nothing reads the job-alert mail, so the digest says so.
  const feedLines = healthLines({ dataDir, today, results, alertMailUnread: Boolean(config) && config.mailbox?.schedule !== 'on' && !alertsOn(config, dataDir) });
  const health = config ? await runHealthLines({ dataDir, config, nowMs: now().getTime() }) : [];
  const { lines: summary, skillMade } = config ? await digestSummary({ root, dataDir, today, nowMs: now().getTime(), config, limits, dueToday, warnings: [...healthWarnings(health), ...feedWarnings(feedLines)] }) : { lines: [], skillMade: false };
  const failedCount = writeDigest({ dataDir, today, results, notes, flags, summary, health, config, feedLines });
  if (config) await sendDuePing({ dataDir, root, config, count: dueToday.length, fetchFn: pingFetch, env, now: now(), today });
  if (config) {
    const zero = (step, feature) => zeroRow({ date: today, step, feature, rows: 1 });
    await appendLedger(dataDir, [zero('digest', 'U5'), zero('catch-up', 'G5'), zero('reply-rates', 'G4'), ...(skillMade ? [zero('skill-gap', 'H5')] : [])]);
  }
  return { failedCount, ran: results.length };
}

// Always returns 0, so a scheduler never retries; a failed step is a line in the digest.
// fetchFn: fetch-shaped, for the scan step's robots.txt gate only; pingFetch and env: the due ping's fetch and environment.
export async function dailyRun({ root, dataDir, packRoot, today, now, logFile, runner = defaultRunner, dryRun = false, viaScheduled = false, recordRunKind = null, fetchFn = globalThis.fetch, pingFetch = globalThis.fetch, env = process.env, sweep = startSweepIfDue }) {
  const say = (line) => {
    console.log(line);
    if (logFile) appendFileSync(logFile, `${line}\n`);
  };
  if (dryRun) return dryRunReport({ root, dataDir, today });
  const stamp = () => now().toISOString();
  const runLog = join(dataDir, 'run-log.md');
  mkdirSync(dataDir, { recursive: true });
  if (logFile) mkdirSync(dirname(logFile), { recursive: true });
  const log = (line) => appendFileSync(runLog, `${line}\n`);

  const config = await loadStudentConfig({ root });
  const limits = config ? effectiveLimits(config).values : effectiveLimits({}).values;
  const { lock, owner } = await acquireRunLock(join(dataDir, '.student-daily'), limits.run_lock_hours * HOUR_MS, now);
  if (!lock) {
    log(`ABORT ${stamp()} student-daily: another run holds the lock (pid ${owner?.pid ?? 'unknown'})`);
    say('student-daily: another run is in progress; nothing ran');
    return 0;
  }
  // scheduled.mjs passes --via-scheduled; without it this is a manual run or a schedule from before the triage wrapper, and neither triages.
  const notes = !viaScheduled && config?.automation === 'scheduled-discovery-plus-triage'
    ? ["this run did not triage: triage runs only when the schedule starts scheduled.mjs; if update.mjs says the schedule is from an older pack, I'll reinstall the schedule (node student/scripts/schedule.mjs install), approve? Type: reinstall my schedule"]
    : [];
  const started = stamp();
  const record = async (status, detail = '') => {
    if (!recordRunKind) return;
    await recordRun(dataDir, { start: started, end: stamp(), kind: recordRunKind, status, detail }).catch((err) => say(`student-daily: run not recorded (${oneLine(err.message)})`));
  };
  try {
    log(`START ${stamp()} student-daily ${today}`);
    const { failedCount, ran } = await lockedRun({ root, dataDir, packRoot, today, now, config, limits, runner, notes, fetchFn, pingFetch, env, sweep });
    log(`END ${stamp()} student-daily ok=${ran - failedCount} failed=${failedCount}`);
    say(`student-daily: ${ran - failedCount} step(s) ok, ${failedCount} failed; digest at data/digest/student-${today}.md`);
    await record('ok', failedCount ? `failed=${failedCount}` : '');
    const beat = await heartbeat({ root, dataDir, env, fetchFn: pingFetch });
    if (!beat.sent && beat.reason !== 'not set') log(`heartbeat ${stamp()} not sent (${beat.reason})`);
    // The health line reads the digest just written; a failure to build it never fails the run.
    say(await writeHealth({ root, dataDir, date: today }).catch((err) => `health ${today}: not built (${oneLine(err.message)})`));
  } catch (err) {
    log(`END ${stamp()} student-daily error=${oneLine(err.message)}`);
    say(`${DAILY_STOPPED_LINE} early (${oneLine(err.message)})`);
    await record('failed', oneLine(err.message));
  } finally {
    lock.release();
  }
  return 0;
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: { 'log-file': 'string', 'via-scheduled': 'boolean', 'record-run': 'boolean' } });
  let paths = null;
  try {
    paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
    let timezone = '';
    try {
      timezone = (await loadStudentConfig({ root: paths.root }))?.timezone ?? '';
    } catch {
      timezone = '';
    }
    const clock = createClock({ today: flags.today, timezone });
    return await dailyRun({ root: paths.root, dataDir: paths.dataDir, packRoot: paths.packRoot, today: clock.today(), now: clock.now, logFile: flags.logFile, dryRun: flags.dryRun, viaScheduled: flags.viaScheduled, recordRunKind: flags.recordRun ? 'session-daily' : null });
  } catch (err) {
    // The scheduler must see exit 0 even when a step or the setup fails, so unexpected errors are logged and swallowed.
    // Usage errors are the caller's mistake and still exit 2 through runCli.
    if (err instanceof UsageError) throw err;
    const line = `${DAILY_STOPPED_LINE} (${oneLine(err.message)})`;
    // A dry run promises to write nothing, so its failure is printed and never logged.
    if (paths && !flags.dryRun) {
      try {
        mkdirSync(paths.dataDir, { recursive: true });
        appendFileSync(join(paths.dataDir, 'run-log.md'), `END ${new Date().toISOString()} ${line}\n`);
      } catch {
        // the console line below is the only record left
      }
    }
    console.log(line);
    return 0;
  }
}

if (isMain(import.meta.url)) {
  await runCli(main);
}

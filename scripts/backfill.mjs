#!/usr/bin/env node
// One-shot backfill with zero model calls: every finding source once, with the first-run caps raised so the student
// starts from a large pool, and triage left to the daily run, which grades the backlog a day's budget at a time.
// Order: the github-lists hook (up to INTERVIEW_MAX_LIST_PASSES passes, so every enabled list is read; up to
// backfill.first_run new rows from first-read lists), fresh-scan once per
// saved LinkedIn search while the read gate is open (readGateOpen: chrome_in_schedule yes and a pass read probe; each read
// is one past-week page through the read runner and lib/linkedin-read.mjs finishFresh; boards new to the seen file add
// up to backfill.first_scan postings; budget.mjs check and log come first, and the first refusal or skip ends the
// LinkedIn reads), otherwise fresh-scan once for the boards alone with the LinkedIn reads reported as 'skipped: scheduled
// reads off; run my browser queue', the full scan, the big-tech feed, the preset feed plugins, alert-mail over
// backfill.alert_days days while the read gate is open for Gmail (else skipped the same way), the
// merge into Pending, then the weekly ATS sweep started now as its own detached process (startSweep: the 7-day wait is
// skipped, a live sweep lock still holds). No LinkedIn, triage or safety cap is raised: it ends with the backlog against
// the student's own daily triage budget and, when that backlog is more than a week of it, the commands that price and
// raise the budget (lib/triage-budget.mjs backlogLines).
// The github-lists plugin returns at most FIRST_RUN_MAX (200) new rows from lists it reads for the first time and marks
// the rest seen for good, so the backfill raises that cap to backfill.first_run (2000 by default, as the personal
// github-feed's --first-run) for its github-lists step, and the back catalog it exists for is not cut at 200 rows.
// After each source it records the statuses so far in data/student-backfill.progress.json; a backfill cut short (the
// first-run time limit, a closed laptop) resumes from that file and does not run again a source it staged, except the
// merge, which runs every time so the rows staged by this run reach Pending; a run that reached the end without new rows
// marks the file complete, so the next run starts over instead of resuming. Each run counts the Pending rows in
// data/pipeline.md when it starts; the progress file keeps found: true once a run's merge left more Pending rows than
// that, so a resumed run whose earlier attempt already added rows still counts them. When every step has run and some
// attempt added Pending rows, it writes data/student-backfill.json
// { date, sources: { name: staged|skipped|failed } } and removes the progress file; otherwise (offline, every source
// failed, or a child that swallows its fetch errors and exits 0) it writes no marker and prints how to run it again.
// The per-source statuses are information only: a child's exit code does not prove it found a row, the Pending count
// does. first-run.mjs runs the backfill, in place of its ingest steps, while the marker is absent. --only runs one source
// and writes neither file; --dry-run lists the sources and runs nothing.
// Usage: backfill.mjs [--dry-run] [--only S] [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0 always (a failed source is a line); 2 usage.
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { INTERVIEW_MAX_LIST_PASSES, STEP_TIMEOUT_MS, failedGate, ingestSteps, presetFeedPlugins, robotsGatePortals, stepRunners } from '../lib/ingest.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { parsePipeline, sectionRows } from '../lib/pipeline-md.mjs';
import { oneLine, stepErrorText } from '../lib/text.mjs';
import { backlogLines } from '../lib/triage-budget.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import { defaultRunner } from '../lib/upstream.mjs';
import { readProbeRecord } from '../lib/read-runner.mjs';
import { readGateOpen } from '../lib/shared/read-runner-core.mjs';
import { readArchetypes, savedSearches } from './alert-plan.mjs';
import { startSweep } from './ats-sweep.mjs';

export const BACKFILL_MARKER = 'student-backfill.json';
export const BACKFILL_PROGRESS = 'student-backfill.progress.json';
export const BACKFILL_DEFAULTS = Object.freeze({ first_scan: 200, alert_days: 30 });
// The github-lists first-run cap for the backfill's github-lists step, as the personal backfill's first_run.
export const BACKFILL_FIRST_RUN = 2000;

// The backfill caps from config (backfill.first_scan, backfill.alert_days) over BACKFILL_DEFAULTS. A cap set to anything
// but a positive whole number is refused with a UsageError naming the key, so a typo never runs an unbounded or empty read.
export function backfillCaps(config = {}) {
  const set = config?.backfill && typeof config.backfill === 'object' ? config.backfill : {};
  for (const key of Object.keys(BACKFILL_DEFAULTS)) {
    if (set[key] === undefined || set[key] === null) continue;
    if (!Number.isInteger(set[key]) || set[key] <= 0) throw new UsageError(`backfill.${key} in config/student.yml expects a positive whole number, not ${JSON.stringify(set[key])}`);
  }
  return { ...BACKFILL_DEFAULTS, ...set };
}

// backfill.first_run from config, else BACKFILL_FIRST_RUN; refused like the other caps when it is not a positive whole number.
export function backfillFirstRun(config = {}) {
  const value = config?.backfill?.first_run;
  if (value === undefined || value === null) return BACKFILL_FIRST_RUN;
  if (!Number.isInteger(value) || value <= 0) throw new UsageError(`backfill.first_run in config/student.yml expects a positive whole number, not ${JSON.stringify(value)}`);
  return value;
}
const REFUSED = /LinkedIn read (not allowed|paused)/;
const STOPPED = /^fresh-scan: stopped/;
const SEARCH_READ = /LinkedIn search .* read \(/;
const READS_OFF = 'scheduled reads off; run my browser queue';
const SKIPPED = /skipped: scheduled reads off/;
const NEW_ROWS = /^fresh-scan: (\d+) new row\(s\)/m;
const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

// What one fresh-scan run printed. fresh-scan exits 0 also when it stopped or LinkedIn refused the read, so only its
// lines tell them apart: read is true when a LinkedIn search was read or the run added rows, and it did not stop.
export function freshScanOutcome(stdout) {
  const text = String(stdout ?? '');
  const lines = text.split('\n').map((l) => l.trim());
  const stopped = lines.find((l) => STOPPED.test(l)) ?? null;
  const refused = lines.find((l) => REFUSED.test(l)) ?? null;
  const skipped = lines.find((l) => SKIPPED.test(l)) ?? null;
  const added = Number(NEW_ROWS.exec(text)?.[1] ?? 0);
  return { stopped, refused, skipped, read: !stopped && (lines.some((l) => SEARCH_READ.test(l)) || added > 0) };
}

// Source names in run order; feeds are the preset feed plugins the student enabled.
export function backfillSources(feeds = []) {
  return ['github-lists', 'fresh-scan', 'scan', 'bigtech-feed', ...feeds, 'alert-mail', 'merge-post', 'ats-sweep'];
}

// The saved LinkedIn search texts across every track, each once: the linkedin_searches entries, else the archetype
// queries for that track's kind.
export function backfillSearches(config = {}, archetypes = []) {
  const tracks = config.tracks?.length ? config.tracks : [{}];
  const out = [];
  for (const track of tracks) {
    for (const s of savedSearches({ config: { ...config, tracks: [track] }, archetypes })) {
      if (!out.some((k) => k.toLowerCase() === s.keywords.toLowerCase())) out.push(s.keywords);
    }
  }
  return out;
}

// The preset feed plugins and the saved LinkedIn searches one backfill reads; a preset that cannot be read leaves the
// extra feeds out.
export function backfillWork({ root, dataDir, config = {} }) {
  let feeds = [];
  try {
    feeds = presetFeedPlugins({ root, presets: config.presets ?? [] });
  } catch {
    feeds = [];
  }
  return { feeds, searches: backfillSearches(config, readArchetypes(dataDir)) };
}

// The sum of the child time limits one backfill can use, each STEP_TIMEOUT_MS (lib/ingest.mjs): the github-lists hook
// INTERVIEW_MAX_LIST_PASSES times, fresh-scan once per saved search, the scan and its one retry, the big-tech feed, each
// preset feed, alert-mail and the merge, plus one more for startup and the sweep start. first-run.mjs gives the backfill
// child this long, so its time limit never stops a backfill whose children are each still inside theirs.
export function backfillTimeoutMs({ feeds = [], searches = [], alerts = false } = {}) {
  const steps = INTERVIEW_MAX_LIST_PASSES + Math.max(1, searches.length) + 2 + 1 + feeds.length + (alerts ? 1 : 0) + 1 + 1;
  return steps * STEP_TIMEOUT_MS;
}

// Pending rows with no triage= note yet.
export function backlogCount(pipelineText) {
  return sectionRows(parsePipeline(pipelineText || '# Pipeline\n'), 'Pending').filter(({ row }) => !row.notes.has('triage')).length;
}

// Every row in the Pending section, triaged or not.
export function pendingCount(pipelineText) {
  return sectionRows(parsePipeline(pipelineText || '# Pipeline\n'), 'Pending').length;
}

/** deps: runner (child processes), sweep (startSweep's shape), out. Returns { sources, backlog, pendingBefore, pendingAfter }. */
export async function backfill({ paths, today, only = null, dryRun = false, deps = {} }) {
  const { root, dataDir, packRoot } = paths;
  const out = deps.out ?? ((l) => console.log(l));
  const runner = deps.runner ?? defaultRunner;
  const sweep = deps.sweep ?? startSweep;
  const config = (await loadStudentConfig({ root }).catch(() => null)) ?? {};
  const probe = deps.probe !== undefined ? deps.probe : readProbeRecord({ dataDir });
  const caps = backfillCaps(config);
  const firstRun = backfillFirstRun(config);
  const { feeds, searches } = backfillWork({ root, dataDir, config });
  const names = backfillSources(feeds);
  if (only && !names.includes(only)) throw new UsageError(`--only expects one of: ${names.join(', ')}`);
  const progressFile = join(dataDir, BACKFILL_PROGRESS);
  const pipelineFile = join(dataDir, 'pipeline.md');
  const readPipeline = () => (existsSync(pipelineFile) ? readFileSync(pipelineFile, 'utf8') : '');
  // Only a run cut short today or yesterday (a run past midnight, a first run the time limit stopped) resumes; an older
  // progress file is a stale run whose staged sources would be skipped for no reason.
  const saved = only ? null : readJson(progressFile);
  const ageDays = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${saved?.date}T00:00:00Z`)) / 86400000;
  // A file marked complete is from a run that reached the end and found nothing: its 'staged' only means a source ran, so a
  // rerun runs every source again, as the message that run printed says.
  const progress = ageDays >= 0 && ageDays <= 1 && saved?.complete !== true ? saved : null;
  // The sources an earlier, cut-short backfill staged; the merge is never skipped.
  const earlier = Object.fromEntries(Object.entries(progress?.sources ?? {}).filter(([name, status]) => status === 'staged' && names.includes(name) && name !== 'merge-post'));
  const wanted = (name) => (!only || only === name) && !earlier[name];
  if (dryRun) {
    out(`backfill dry run: would run ${names.filter(wanted).join(', ')}`);
    return { sources: {}, backlog: null };
  }
  mkdirSync(dataDir, { recursive: true });
  const sources = { ...earlier };
  if (Object.keys(earlier).length) out(`backfill: resuming; staged by an earlier run: ${Object.keys(earlier).join(', ')}`);
  // The rows an earlier attempt merged are already in the count taken here, so its found flag carries them over; a
  // stored count would not do, because the daily run moves Pending rows on between attempts.
  const pendingBefore = pendingCount(readPipeline());
  let found = progress?.found === true;
  const grew = () => pendingCount(readPipeline()) > pendingBefore;
  const report = (name, status, detail = '') => {
    sources[name] = status;
    out(`backfill: ${name} ${status}${detail ? ` (${detail})` : ''}`);
    if (!only) writeAtomic(progressFile, `${JSON.stringify({ date: today, found, sources }, null, 2)}\n`);
  };
  // ingestSteps calls step for each of its steps; only the ones this pass asks for run. A step's flag line (the scan's
  // board errors, which its first output line does not show) is added to that step's detail.
  const flagged = [];
  const flag = (l) => flagged.push(oneLine(l));
  const withFlags = (detail) => [detail, ...flagged.splice(0)].filter(Boolean).join('; ');
  const stepOnly = (set) => (name, fn) => {
    if (!set.has(name) || !wanted(name)) return;
    try {
      const detail = oneLine(fn());
      report(name, 'staged', withFlags(detail));
    } catch (err) {
      const detail = stepErrorText(err);
      report(name, 'failed', withFlags(detail));
    }
  };
  const { pack } = stepRunners({ root, dataDir, packRoot, runner });
  const base = { root, dataDir, packRoot, today, runner, feeds };

  ingestSteps({ ...base, step: stepOnly(new Set(['github-lists'])), listPasses: INTERVIEW_MAX_LIST_PASSES, firstRunMax: firstRun });

  if (wanted('fresh-scan')) {
    const lines = [];
    // staged only when some search read; failed when a run stopped, threw or read nothing without a refusal (offline);
    // skipped when there was no saved search or LinkedIn refused before any read.
    let read = false;
    let failed = false;
    // Like alert-mail, the LinkedIn searches read only through the open read gate; with it closed one run still reads the
    // boards at the raised first-scan cap, and no LinkedIn page is opened.
    const chrome = readGateOpen(config, probe);
    if (!chrome) {
      lines.push(`LinkedIn searches skipped: ${READS_OFF}`);
      try {
        const got = freshScanOutcome(pack('fresh-scan.mjs', ['--today', today, '--first-scan', String(caps.first_scan)]));
        if (got.read) read = true;
        if (got.stopped) lines.push(got.stopped);
      } catch (err) {
        failed = true;
        lines.push(stepErrorText(err));
      }
    } else if (!searches.length) lines.push('no saved LinkedIn search');
    for (const text of chrome ? searches : []) {
      try {
        const got = freshScanOutcome(pack('fresh-scan.mjs', ['--today', today, '--first-scan', String(caps.first_scan), '--linkedin-window', 'week', '--search', text]));
        if (got.read) read = true;
        else if (!got.refused && !got.skipped) failed = true;
        lines.push(got.stopped ?? got.refused ?? (got.skipped ? `LinkedIn searches skipped: ${READS_OFF}` : `"${text}" ${got.read ? 'read' : 'not read'}`));
        if (got.stopped || got.refused || got.skipped) break;
      } catch (err) {
        failed = true;
        lines.push(stepErrorText(err));
        break;
      }
    }
    report('fresh-scan', read ? 'staged' : failed ? 'failed' : 'skipped', lines.join('; '));
  }

  // The scan's robots.txt gate fetches, so it is taken before the synchronous steps (lib/ingest.mjs); its notes join the
  // scan step's detail like the step's own flag lines.
  const gate = wanted('scan') ? await robotsGatePortals({ root, dataDir, fetch: deps.fetchFn ?? globalThis.fetch }).catch(failedGate) : null;
  for (const note of gate?.notes ?? []) flag(note);
  try {
    ingestSteps({ ...base, step: stepOnly(new Set(['scan', 'bigtech-feed', ...feeds])), flag, portalsGate: gate });
  } finally {
    gate?.cleanup();
  }

  if (wanted('alert-mail')) {
    if (!readGateOpen(config, probe, 'gmail')) report('alert-mail', 'skipped', READS_OFF);
    else {
      try {
        report('alert-mail', 'staged', oneLine(pack('alert-mail.mjs', ['--days', String(caps.alert_days), '--today', today])));
      } catch (err) {
        report('alert-mail', 'failed', stepErrorText(err));
      }
    }
  }

  if (wanted('merge-post')) {
    try {
      const merged = oneLine(pack('merge-post.mjs', ['--today', today]));
      found ||= grew();
      report('merge-post', 'staged', merged);
    } catch (err) {
      found ||= grew();
      report('merge-post', 'failed', stepErrorText(err));
    }
  }

  if (wanted('ats-sweep')) {
    try {
      const pid = sweep({ root, packRoot, dataDir });
      if (pid) report('ats-sweep', 'staged', `started (pid ${pid}); it runs for hours on its own`);
      else report('ats-sweep', 'skipped', 'a sweep is running, or this root has no upstream sweep');
    } catch (err) {
      report('ats-sweep', 'failed', stepErrorText(err));
    }
  }

  const text = readPipeline();
  const backlog = backlogCount(text);
  const pendingAfter = pendingCount(text);
  for (const l of backlogLines(backlog, config ?? {})) out(l);
  if (!only) {
    found ||= pendingAfter > pendingBefore;
    if (found) {
      out(`backfill: Pending has ${pendingAfter} row(s), ${pendingBefore} when this run started`);
      writeAtomic(join(dataDir, BACKFILL_MARKER), `${JSON.stringify({ date: today, sources }, null, 2)}\n`);
      rmSync(progressFile, { force: true });
    } else {
      writeAtomic(progressFile, `${JSON.stringify({ date: today, found, complete: true, sources }, null, 2)}\n`);
      out(`backfill: Pending has ${pendingAfter} row(s), ${pendingBefore} when this run started: no finding source staged, so data/${BACKFILL_MARKER} is not written; the next plain first-run.mjs runs the backfill again, or run node student/scripts/backfill.mjs`);
    }
  }
  return { sources, backlog, pendingBefore, pendingAfter };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: { only: 'string' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
  const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
  await backfill({ paths, today, only: flags.only ?? null, dryRun: Boolean(flags.dryRun), deps });
  return 0;
}

if (isMain(import.meta.url)) await runCli(() => main());

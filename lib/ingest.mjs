// The ordered steps that bring new postings into data/pipeline.md. The unattended daily run and the first run share
// this list so the two can never drift apart. Upstream is reached only through its command-line scripts.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { loadMerged } from './presets.mjs';
import { scanErrorLine, scanFileCounts } from './scan-errors.mjs';
import { withTempDir } from './temp-dir.mjs';

// Ceiling for one child step. A step that runs past it is killed and recorded as failed; the later steps still run.
export const STEP_TIMEOUT_MS = 30 * 60 * 1000;

// The robots.txt gate itself lives in lib/portals-gate.mjs; the callers take it before the synchronous steps (it
// fetches robots.txt) and hand it in as portalsGate / gate.
export { failedGate, robotsGatePortals } from './portals-gate.mjs';

// Options for an upstream scan.mjs child under a gate: CAREER_OPS_PORTALS names the gated copy, written now from the
// portals.yml of this moment. A copy that cannot be written throws, so the scan fails rather than run unchecked.
const gateOpts = (gate) => {
  const file = gate?.prepare?.() ?? null;
  return file ? { env: { ...process.env, CAREER_OPS_PORTALS: file } } : {};
};
const GATE_FAILED_LINE = 'scan skipped: the robots.txt check failed, so the scan did not run unchecked';

// Child-process helpers rooted at the career-ops folder: one for upstream scripts, one for pack scripts.
export function stepRunners({ root, dataDir, packRoot, runner }) {
  return {
    upstream: (script, args = [], opts = {}) => runner(process.execPath, [join(root, script), ...args], { cwd: root, timeout: STEP_TIMEOUT_MS, ...opts }),
    pack: (script, args = []) => runner(process.execPath, [join(packRoot, 'scripts', script), ...args, '--root', root, '--data-dir', dataDir], { cwd: root, timeout: STEP_TIMEOUT_MS }),
  };
}

// One invocation of the sliced scan stops starting companies after this long, and a single company is cut off after at
// most SLICE_COMPANY_MS beyond it, so a slice ends well inside a 10-minute command limit.
export const SCAN_SLICE_MS = 5 * 60 * 1000;
const SLICE_COMPANY_MS = 90 * 1000;
const SLICE_MIN_START_MS = 30 * 1000;
const SLICE_STATE = 'student-first-scan.json';

const wasKilled = (err) => err?.code === 'ETIMEDOUT' || err?.killed || err?.signal;

// The interview reads at most this many slices; what is left stays for the daily run, which scans everything.
export const INTERVIEW_MAX_SLICES = 2;
// The interview's github-lists step runs the plugin up to this many times, so every enabled list is read before the scan.
export const INTERVIEW_MAX_LIST_PASSES = 6;

const RESEARCH_BLOCK = /^[ \t]*# student-pack:start research_companies\r?\n([\s\S]*?)^[ \t]*# student-pack:end research_companies[ \t]*(?=\r?$)/m;
const squash = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Names of the boards research added, from the research_companies block of portals.yml.
export function researchNames(portalsText) {
  const hit = RESEARCH_BLOCK.exec(portalsText);
  const list = hit ? yaml.load(hit[1]) : null;
  return new Set((Array.isArray(list) ? list : []).map((c) => c?.name).filter((n) => typeof n === 'string'));
}

// The order a slice reads the companies in: the boards research just added, then the student's target employers, then the
// rest with the ones whose name or careers URL holds a city from the student's locations first (the earlier the location,
// the earlier the board). The preset seeds carry no location, so a name or URL that names a city is the only hint there is.
// The order inside each group is the file's.
export function scanOrder(companies, { researched = new Set(), targets = [], locations = [] }) {
  const targetKeys = new Set(targets.map(squash));
  const cities = locations.map((l) => squash(String(l).split(',')[0])).filter((c) => c && !/^remote/.test(c));
  const rank = (c) => {
    if (researched.has(c.name)) return 0;
    if (targetKeys.has(squash(c.name))) return 1;
    const hay = squash(`${c.name} ${c.careers_url ?? ''}`);
    const near = cities.findIndex((city) => hay.includes(city));
    return near === -1 ? 3 + cities.length : 2 + near;
  };
  return companies.map((c, i) => ({ c, i, r: rank(c) })).sort((a, b) => a.r - b.r || a.i - b.i).map(({ c }) => c.name);
}

// The first run's scan in slices: one upstream `scan.mjs --company <name>` per enabled company in portals.yml, as many as
// fit in budgetMs, then a line saying how many are left. data/student-first-scan.json keeps the companies done today and
// the slices used, so the next call continues where this one stopped. Companies go in scanOrder; maxSlices stops the pass
// after that many slices and leaves the rest to the daily run. A company that is cut off by its own limit or fails twice
// is left to the daily run, which scans everything. reset starts a fresh pass. The result is a one-line detail for the
// step report.
// gate (robotsGatePortals): a company it skipped is not scanned and counts as done; the others scan with its copy.
export function sliceScan({ root, dataDir, upstream, today, budgetMs = SCAN_SLICE_MS, now = Date.now, reset = false, maxSlices = Infinity, targets = [], locations = [], gate = null }) {
  const portals = join(root, 'portals.yml');
  const portalsText = existsSync(portals) ? readFileSync(portals, 'utf8') : '';
  const doc = portalsText ? yaml.load(portalsText) : null;
  const enabled = (Array.isArray(doc?.tracked_companies) ? doc.tracked_companies : []).filter((c) => c && c.enabled !== false && typeof c.name === 'string');
  const names = scanOrder([...new Map(enabled.map((c) => [c.name, c])).values()], { researched: researchNames(portalsText), targets, locations });
  const file = join(dataDir, SLICE_STATE);
  let state = { today, done: [], slow: [], slices: 0 };
  if (!reset && existsSync(file)) {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (saved.today === today && Array.isArray(saved.done) && Array.isArray(saved.slow)) state = { slices: 0, ...saved };
    } catch {
      // An unreadable state file starts a fresh pass.
    }
  }
  const slow = () => (state.slow.length ? `; ${state.slow.length} not finished (${state.slow.join(', ')}), left to the daily run` : '');
  const report = () => {
    const remaining = names.filter((n) => !state.done.includes(n)).length;
    const done = names.length - remaining;
    if (!remaining) return `scan complete: ${names.length} companies${slow()}`;
    if (state.slices >= maxSlices) return `scan stopped after ${state.slices} slices: ${done} of ${names.length} companies done, ${remaining} left to the daily run; go on to the next step${slow()}`;
    return `scan partial: ${done} of ${names.length} companies done, ${remaining} left; run the same command again${slow()}`;
  };
  if (state.slices >= maxSlices) return report();
  if (gate?.failed) return GATE_FAILED_LINE;
  const opts = gateOpts(gate);
  const started = now();
  for (const name of names) {
    if (state.done.includes(name)) continue;
    if (gate?.skipped?.has(name)) {
      state.done.push(name);
      continue;
    }
    const left = budgetMs - (now() - started);
    if (left < SLICE_MIN_START_MS) break;
    const timeout = Math.min(STEP_TIMEOUT_MS, Math.max(left, SLICE_COMPANY_MS));
    try {
      try {
        upstream('scan.mjs', ['--company', name], { timeout, ...opts });
      } catch (err) {
        if (wasKilled(err)) throw err;
        upstream('scan.mjs', ['--company', name], { timeout, ...opts });
      }
    } catch {
      state.slow.push(name);
    }
    state.done.push(name);
    writeFileSync(file, JSON.stringify(state));
  }
  state.slices += 1;
  writeFileSync(file, JSON.stringify(state));
  return report();
}

const UPSTREAM_COUNT = /github-lists ingest: \d+ found, \d+ new\.?/;
const STATS_FILE = 'student-github-stats.tsv';

const statsLines = (dataDir) => {
  const file = join(dataDir, STATS_FILE);
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
};

// Upstream counts what the host admitted after its own gate, which is 0 for a list the pack already merged. The plugin's
// own stats rows (date name fetched eligible unique_new parse_errors failed) written during this step say what was read.
export function withListStats(output, dataDir, linesBefore, passes = 1) {
  const rows = statsLines(dataDir).slice(linesBefore).map((l) => l.split('\t')).filter((r) => r[0] !== 'date');
  // A list read in more than one pass has one row per pass: it counts once, with eligible and deferred from its latest
  // row; new and already-queued rows are summed because each pass adds different rows.
  const latest = new Map();
  for (const r of rows) latest.set(r[1], r);
  const readRows = rows.filter((r) => r[6] !== '1');
  const readLatest = [...latest.values()].filter((r) => r[6] !== '1');
  const sumOf = (list, i) => list.reduce((n, r) => n + (Number(r[i]) || 0), 0);
  const failed = latest.size - readLatest.length;
  // A list can show 0 new rows without being broken: its rows were already queued by another list, or the time budget
  // cut off the employer lookup (deferred) and the rows wait for a later run.
  const queued = sumOf(readRows, 8);
  const deferred = sumOf(readLatest, 7);
  const text = `github-lists: ${readLatest.length} list(s) read${passes > 1 ? ` in ${passes} runs` : ''}, ${sumOf(readLatest, 3)} eligible postings, ${sumOf(readRows, 4)} new rows${queued ? `, ${queued} already in queue from another list` : ''}${deferred ? `, ${deferred} waiting for the next run (time budget)` : ''}${failed ? `, ${failed} failed` : ''}`;
  if (!UPSTREAM_COUNT.test(output)) return output;
  // Any other output (a time-budget deferral warning) follows the count line, so a step's first line is always the count.
  const rest = output.replace(UPSTREAM_COUNT, '').split('\n').map((l) => l.trim()).filter(Boolean);
  return [text, ...rest].join('\n');
}

// sweep adds the weekly liveness check between the scan and the merge; the first run has no postings old enough to sweep.
// Active or trial lists that are not read: never read (no last_read), or whose last attempt failed after their last read.
// Names, in registry order. Dates are the pack's local ones, the same the plugin writes.
export function openLists(dataDir) {
  try {
    const registry = JSON.parse(readFileSync(join(dataDir, 'student-github-sources.json'), 'utf8'));
    return (registry.sources ?? [])
      .filter((x) => x.status === 'active' || x.status === 'trial')
      .filter((x) => {
        const read = [x.last_ingest, x.last_read].map((d) => String(d ?? '')).sort().at(-1);
        return !x.last_read || Boolean(x.last_attempt && String(x.last_attempt) >= read);
      })
      .map((x) => x.name);
  } catch {
    return [];
  }
}

// Active or trial lists not read today (last_read before today, or never), in registry order: the daily run reads every
// enabled list each day, and one hook run reads only about two before its 11 second host budget runs out.
export function listsNotReadToday(dataDir, today) {
  try {
    const registry = JSON.parse(readFileSync(join(dataDir, 'student-github-sources.json'), 'utf8'));
    return (registry.sources ?? []).filter((x) => (x.status === 'active' || x.status === 'trial') && String(x.last_read ?? '') < String(today)).map((x) => x.name);
  } catch {
    return [];
  }
}

// Active or trial lists, the daily run's listPasses base (one more pass than lists covers a pass that reads none).
export function enabledListCount(dataDir) {
  try {
    const registry = JSON.parse(readFileSync(join(dataDir, 'student-github-sources.json'), 'utf8'));
    return (registry.sources ?? []).filter((x) => x.status === 'active' || x.status === 'trial').length;
  } catch {
    return 0;
  }
}

// Names of the lists whose read failed in the stats rows from index `linesBefore` on (column 7 is `failed`).
const failedSince = (dataDir, linesBefore) => new Set(statsLines(dataDir).slice(linesBefore).map((l) => l.split('\t')).filter((r) => r[0] !== 'date' && r[6] === '1').map((r) => r[1]));

// Active or trial lists whose latest stats row (in the whole file) still has rows the time budget deferred: name -> count.
export function deferredLists(dataDir) {
  try {
    const registry = JSON.parse(readFileSync(join(dataDir, 'student-github-sources.json'), 'utf8'));
    const enabled = new Set((registry.sources ?? []).filter((x) => x.status === 'active' || x.status === 'trial').map((x) => x.name));
    const latest = new Map();
    for (const l of statsLines(dataDir)) {
      const r = l.split('\t');
      if (r[0] !== 'date' && r[6] !== '1') latest.set(r[1], Number(r[7]) || 0);
    }
    return new Map([...latest].filter(([name, n]) => n > 0 && enabled.has(name)));
  } catch {
    return new Map();
  }
}

// alerts adds the zero-model job-alert read through Claude in Chrome when the gmail read gate is open (scripts/alert-mail.mjs) before the merge.
// bigtech-feed (scripts/bigtech-feed.mjs) reads the big-tech careers sites no scan.mjs provider covers, after the feeds.
// The weekly liveness sweep runs when SWEEP_DAYS or more have passed since the date in data/.liveness-sweep, not on
// Sundays only, so a laptop that was off or asleep on the sweep's day catches up on its next daily run. With no date
// yet (a new install, whose postings are too new to sweep) the first sweep waits for a Sunday.
export const LIVENESS_MARK = '.liveness-sweep';
export const SWEEP_DAYS = 7;
export function sweepDue(markText, today) {
  const last = Date.parse(`${String(markText ?? '').trim()}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(now)) return false;
  if (!Number.isFinite(last)) return new Date(now).getUTCDay() === 0;
  return now - last >= SWEEP_DAYS * 86400000;
}

export function ingestStepNames({ sweep = false, feeds = [], alerts = false } = {}) {
  return ['github-lists', ...feeds, 'bigtech-feed', 'scan', ...(alerts ? ['alert-mail'] : []), ...(sweep ? ['liveness-sweep'] : []), 'merge-post', 'prefilter+triage'];
}

// step(name, fn) runs one step and records its outcome; the caller decides what a failure means.
// scan, when given, replaces the one-shot scan step (the first run passes the sliced scan).
// listPasses > 1 (the interview, and the daily run with one pass per enabled list plus one) runs the github-lists hook
// again while lists remain unread today, at most listPasses times in all, because one hook run stops at the 11 second
// host budget and reads about two lists.
// firstRunMax, when given (the backfill's backfill.first_run), replaces the github-lists first-run cap for this step: the
// upstream host passes no option to a hook, so it reaches the plugin as STUDENT_FIRST_RUN_MAX.
// portalsGate: the robotsGatePortals result the caller took before the steps (the gate fetches robots.txt, and the steps
// run synchronously); the one-shot scan reads its portals copy. A sliced scan gets it from its own caller.
// The plugin's count of list rows with no employer posting found, staged as needs-url (plugins/github-lists/index.mjs).
const NEEDS_URL_LINE = /^github-lists: \d+ row\(s\) with no employer posting found sent to Flagged as needs-url/;

export function ingestSteps({ root, dataDir, packRoot, today, runner, step, sweep = false, feeds = [], scan = null, flag = () => {}, listPasses = 1, alerts = false, portalsGate = null, firstRunMax = null }) {
  const { upstream, pack } = stepRunners({ root, dataDir, packRoot, runner });
  step('github-lists', () => {
    const before = statsLines(dataDir).length;
    // STUDENT_PACK_ROOT lets the plugin's first-run cap count over this pack's prefilter rules (plugins/github-lists/_admit.mjs).
    const env = { env: { ...process.env, STUDENT_TODAY: today, STUDENT_PACK_ROOT: packRoot, ...(firstRunMax === null ? {} : { STUDENT_FIRST_RUN_MAX: String(firstRunMax) }) } };
    let out = upstream('plugins.mjs', ['run', 'github-lists'], env);
    let passes = 1;
    // A list that failed in this step is not asked for again in it; it is reported and left to the daily run.
    const untried = () => {
      const failed = failedSince(dataDir, before);
      return listsNotReadToday(dataDir, today).filter((n) => !failed.has(n));
    };
    const progress = () => ({ unread: untried().length, deferred: [...deferredLists(dataDir).values()].reduce((n, x) => n + x, 0) });
    let now = progress();
    // Keep going while a pass shrinks the unread lists or the deferred rows; stop at listPasses or when a pass changes neither.
    // Each pass logs its own needs-url count (plugins/github-lists staged those rows); only the last pass's output is
    // kept below, so an earlier pass's count line is carried over here.
    const earlier = [];
    while (passes < listPasses && (now.unread > 0 || now.deferred > 0)) {
      earlier.push(...String(out ?? '').split('\n').filter((l) => NEEDS_URL_LINE.test(l)));
      out = upstream('plugins.mjs', ['run', 'github-lists'], env);
      passes++;
      const next = progress();
      const moved = next.unread < now.unread || next.deferred < now.deferred;
      now = next;
      if (!moved) break;
    }
    const text = withListStats(out, dataDir, before, passes);
    const lines = [text, ...earlier];
    const open = openLists(dataDir);
    if (open.length) lines.push(`${open.length} list(s) still unread or failed (${open.join(', ')}), left to the daily run`);
    const waiting = [...deferredLists(dataDir).keys()].filter((n) => !open.includes(n));
    if (waiting.length) lines.push(`${waiting.length} list(s) have rows waiting (${waiting.join(', ')}), left to the daily run`);
    return lines.join('\n');
  });
  for (const id of feeds) step(id, () => upstream('plugins.mjs', ['run', id]));
  step('bigtech-feed', () => pack('bigtech-feed.mjs', ['--today', today]));
  // A board fetch that dies mid-scan ("terminated") makes scan.mjs exit non-zero after it has recorded the boards that
  // worked. One more pass reads only what is still unseen, so a flaky board does not cost the student that run. Only an
  // exit the scan chose itself is retried: a STEP_TIMEOUT_MS kill or a signal is not, so the step costs at most one
  // timeout.
  // flag(line) reports a problem the step's exit code does not show (boards the scan could not read).
  step('scan', () => {
    if (scan) return scan(upstream);
    if (portalsGate?.failed) return GATE_FAILED_LINE;
    const opts = gateOpts(portalsGate);
    const before = scanFileCounts(dataDir);
    try {
      return upstream('scan.mjs', [], opts);
    } catch (err) {
      if (err?.code === 'ETIMEDOUT' || err?.killed || err?.signal) throw err;
      return upstream('scan.mjs', [], opts);
    } finally {
      try {
        const line = scanErrorLine(dataDir, before);
        if (line) flag(line);
      } catch {
        // An unreadable scan record must not turn a finished scan into a failed step.
      }
    }
  });
  if (alerts) step('alert-mail', () => pack('alert-mail.mjs', ['--today', today]));
  if (sweep) {
    step('liveness-sweep', () => {
      const out = pack('liveness-sweep.mjs');
      // Marked only after a sweep that finished, so a failed one runs again on the next daily run.
      writeFileSync(join(dataDir, LIVENESS_MARK), `${today}\n`);
      return out;
    });
  }
  step('merge-post', () => pack('merge-post.mjs', ['--today', today]));
  step('prefilter+triage', () => prefilterTriage(pack));
}

// The free title rules over untriaged Pending rows (prefilter.mjs), with their FAIL lines applied (apply-triage.mjs).
// pack is stepRunners().pack. The inbox pass runs this after its own merge-post too, because the scheduled run starts it
// after daily.mjs: an alert row it stages would otherwise reach the paid triage without the title rules (PI-2).
export function prefilterTriage(pack) {
  const verdicts = pack('prefilter.mjs');
  if (!verdicts.trim()) return 'no title-level rejects';
  return withTempDir('ingest-triage-', (tmp) => {
    const file = join(tmp, 'prefilter.txt');
    writeFileSync(file, verdicts);
    return pack('apply-triage.mjs', [file]);
  });
}

// Feed plugins besides github-lists that this student's presets ask for and the student enabled. A plugin the
// student has not enabled is left out, so the run does not report a refusal every day.
export function presetFeedPlugins({ root, presets = [] }) {
  const file = join(root, 'config', 'plugins.yml');
  if (!existsSync(file)) return [];
  const enabled = (yaml.load(readFileSync(file, 'utf8')) ?? {}).plugins ?? {};
  const merged = presets.length ? loadMerged(presets) : null;
  const feeds = [];
  if (merged?.sources?.nyc_jobs && enabled['nyc-jobs']?.enabled === true) feeds.push('nyc-jobs');
  if (merged?.sources?.usajobs && enabled.usajobs?.enabled === true) feeds.push('usajobs');
  return feeds;
}

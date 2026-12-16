// Recruiting cycle (owner decision 2026-12-10, review item F-03): a company+title applied to or rejected in an earlier
// cycle no longer blocks the same company+title posted this cycle, at merge-post and at the triage free filters. A row
// of this cycle, a row with no date and the tracker row's own URL still block. Fake companies and hosts only, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { plan as mergePlan } from '../../scripts/merge-post.mjs';
import { freeFilters } from '../../scripts/daily-triage.mjs';
import { parsePipeline, sectionRows } from '../../lib/pipeline-md.mjs';
import { parseConfig } from '../../lib/config.mjs';
import { recruitingCycleStart } from '../../lib/presets.mjs';
import { ingestSteps } from '../../lib/ingest.mjs';
import { appliedLine, recordApplied } from '../../lib/shared/applied-row.mjs';
import { CYCLE_START_RE, cycleStart, inCycle, parseTracker, trackerIndex } from '../../lib/shared/job-filters.mjs';

const PACK = fileURLToPath(new URL('../../', import.meta.url));
const GH = 'https://job-boards.greenhouse.io/globex/jobs';
const LEVER = 'https://jobs.lever.co/globex';
const TODAY = '2026-12-10';
// Last cycle (before 2026-08-01), this cycle, and no date.
const TRACKER = [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
  '|---|---|---|---|---|---|---|---|---|---|',
  `| 1 | 2026-02-15 | Globex | Software Engineering Intern | 4.0/5 | Applied | n | - | | ${GH}/100 |`,
  `| 2 | 2025-11-03 | Globex | Data Intern | 4.0/5 | Rejected | n | - | | ${GH}/101 |`,
  `| 3 | 2026-09-20 | Globex | QA Intern | 4.0/5 | Applied | n | - | | ${GH}/102 |`,
  `| 4 | | Globex | ML Intern | 4.0/5 | Applied | n | - | | ${GH}/103 |`,
].join('\n');
const pipe = (pending = []) => `# Pipeline\n\n## Pending\n\n${pending.join('\n')}\n\n## Flagged\n\n## Skipped\n\n## Processed\n`;
const staged = (url, title) => `- [ ] ${url} | Globex | ${title} | Remote | note: src=github-lists`;
const STAGING = [
  staged(`${GH}/200`, 'Software Engineering Intern'),
  staged(`${GH}/201`, 'Data Intern'),
  staged(`${GH}/202`, 'QA Intern'),
  staged(`${GH}/203`, 'ML Intern'),
  staged(`${GH}/100`, 'Software Engineering Intern'),
];

test('cycleStart: the cycle starts on the configured day of this year once it has passed, else last year', () => {
  assert.equal(cycleStart(TODAY), '2026-08-01');
  assert.equal(cycleStart('2026-07-31'), '2025-08-01');
  assert.equal(cycleStart('2026-08-01'), '2026-08-01');
  assert.equal(cycleStart('2026-03-01', '01-15'), '2026-01-15');
  assert.equal(cycleStart(''), '');
  assert.throws(() => cycleStart(TODAY, '13-01'), /MM-DD/);
  assert.equal(inCycle('2026-07-31', '2026-08-01'), false);
  assert.equal(inCycle('', '2026-08-01'), true);
  assert.equal(inCycle('Sept 2025', '2026-08-01'), true);
});

test('trackerIndex: only this cycle and undated rows block a company+title; every applied URL still blocks', () => {
  const idx = trackerIndex(parseTracker(TRACKER), { today: TODAY, cycleFrom: cycleStart(TODAY) });
  assert.deepEqual([...idx.applied.keys()].sort(), ['globex|ml intern', 'globex|qa intern']);
  assert.deepEqual([...idx.appliedUrls.keys()], [`${GH}/100`, `${GH}/101`, `${GH}/102`, `${GH}/103`]);
  // Without a cycle every applied row blocks, as before.
  assert.equal(trackerIndex(parseTracker(TRACKER), { today: TODAY }).applied.size, 4);
});

test('merge-post: a last-cycle Applied or Rejected row lets this cycle\'s posting in; this-cycle, undated and same-URL rows block it', () => {
  const doc = parsePipeline(pipe());
  const res = mergePlan({ doc, stagingText: STAGING.join('\n'), applicationsText: TRACKER, blacklistText: '', sidecar: { lookup: () => null }, today: TODAY });
  assert.deepEqual(sectionRows(doc, 'Pending').map(({ row }) => row.url), [`${GH}/200`, `${GH}/201`]);
  assert.equal(res.stats.dupCT, 2, JSON.stringify(res.stats));
  assert.equal(res.stats.dupUrl, 1, JSON.stringify(res.stats));
});

test('merge-post: a later cycle start puts a February row in the current cycle, so it blocks again', () => {
  const doc = parsePipeline(pipe());
  const res = mergePlan({ doc, stagingText: STAGING[0], applicationsText: TRACKER, blacklistText: '', sidecar: { lookup: () => null }, today: TODAY, cycleStart: '01-01' });
  assert.deepEqual(sectionRows(doc, 'Pending').map(({ row }) => row.url), []);
  assert.equal(res.stats.dupCT, 1, JSON.stringify(res.stats));
});

test('freeFilters: last-cycle rows pass on any board; this-cycle and undated rows still FAIL on another board', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cycle-free-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  mkdirSync(data);
  writeFileSync(join(data, 'pipeline.md'), pipe([
    staged(`${LEVER}/1`, 'Software Engineering Intern'),
    staged(`${LEVER}/2`, 'Data Intern'),
    staged(`${LEVER}/3`, 'QA Intern'),
    staged(`${LEVER}/4`, 'ML Intern'),
  ]));
  writeFileSync(join(data, 'applications.md'), TRACKER);
  const res = freeFilters({ config: {}, root, dataDir: data, today: TODAY, left: 100, levers: undefined });
  // freeFilters keeps pickOrder: equal dates go later file position first.
  assert.deepEqual(res.keep.map((r) => r.url), [`${LEVER}/2`, `${LEVER}/1`]);
  assert.deepEqual(res.failLines.map((l) => l.split(' | ')[1]), [`${LEVER}/4`, `${LEVER}/3`]);
  // The last-cycle Rejected row's own posting is still that application.
  writeFileSync(join(data, 'pipeline.md'), pipe([staged(`${GH}/101`, 'Data Intern')]));
  const same = freeFilters({ config: {}, root, dataDir: data, today: TODAY, left: 100, levers: undefined });
  assert.deepEqual(same.keep, []);
  assert.match(same.failLines[0] ?? '', /already applied \(#2\)/);
});

// The key is unset by default since FD-4 (2026-12-11): the primary preset's rollover month decides, and 08-01 is the
// start with no preset (tests/scripts/review-fix-2026-12-11-g2.test.mjs covers the presets).
test('config: recruiting_cycle_start defaults to 08-01 and rejects a value that is not MM-DD', () => {
  const defaults = readFileSync(join(PACK, 'templates', 'student.defaults.yml'), 'utf8');
  assert.equal(recruitingCycleStart(parseConfig('', defaults)), '08-01');
  assert.equal(parseConfig('recruiting_cycle_start: "06-15"\n', defaults).recruiting_cycle_start, '06-15');
  assert.throws(() => parseConfig('recruiting_cycle_start: "August"\n', defaults), /recruiting_cycle_start/);
});

test('merge-post CLI: --cycle-start is honoured and a malformed value exits 2', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cycle-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  mkdirSync(data);
  writeFileSync(join(data, 'pipeline.md'), pipe());
  writeFileSync(join(data, 'applications.md'), TRACKER);
  writeFileSync(join(data, 'pipeline.staging.md'), `${STAGING[0]}\n`);
  const run = (extra) => spawnSync(process.execPath, [join(PACK, 'scripts', 'merge-post.mjs'), '--root', root, '--data-dir', data, '--today', TODAY, ...extra], { encoding: 'utf8' });
  assert.equal(run(['--cycle-start', 'Aug']).status, 2);
  const blocked = run(['--cycle-start', '01-01', '--dry-run']);
  assert.equal(blocked.status, 0, blocked.stderr);
  assert.equal(JSON.parse(blocked.stdout.split('\n')[0]).dupCT, 1);
  const open = run([]);
  assert.equal(open.status, 0, open.stderr);
  assert.equal(JSON.parse(open.stdout.split('\n')[0]).added, 1);
});

// The daily run, first-run and backfill merge through ingestSteps, and the inbox pass, all with --today only.
test('daily ingest merge-post: the configured recruiting_cycle_start applies; an unreadable config merges on the default with a warning', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cycle-ingest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  mkdirSync(data);
  mkdirSync(join(root, 'config'));
  const stderr = [];
  const runner = (cmd, args, opts) => {
    const r = spawnSync(cmd, args, { ...opts, encoding: 'utf8' });
    stderr.push(r.stderr);
    if (r.status !== 0) throw Object.assign(new Error(`exit ${r.status}`), { stderr: r.stderr });
    return r.stdout;
  };
  const mergeOnce = (configText) => {
    writeFileSync(join(root, 'config', 'student.yml'), configText);
    writeFileSync(join(data, 'pipeline.md'), pipe());
    writeFileSync(join(data, 'applications.md'), TRACKER);
    writeFileSync(join(data, 'pipeline.staging.md'), `${STAGING[0]}\n`);
    let out = null;
    const step = (name, fn) => { if (name === 'merge-post') out = fn(); };
    ingestSteps({ root, dataDir: data, packRoot: PACK, today: TODAY, runner, step });
    return JSON.parse(String(out).split('\n')[0]);
  };
  // A January 1 start puts the February Applied row in this cycle, so the title still blocks.
  assert.deepEqual([mergeOnce('recruiting_cycle_start: "01-01"\n').dupCT, readFileSync(join(data, 'pipeline.md'), 'utf8').includes(`${GH}/200`)], [1, false]);
  // A bad unrelated key: the merge still runs, on August 1, which reopens the title, and says why.
  const res = mergeOnce('recruiting_cycle_start: "01-01"\nusage_cap: nonsense\n');
  assert.equal(res.added, 1, JSON.stringify(res));
  assert.match(stderr.join('\n'), /merge-post: config not read \(.*\); using recruiting_cycle_start 08-01/);
});

test('config: recruiting_cycle_start rejects a day the month does not have', () => {
  assert.deepEqual(['02-29', '04-30', '12-31', '01-31'].map((v) => CYCLE_START_RE.test(v)), [true, true, true, true]);
  assert.deepEqual(['02-30', '02-31', '04-31', '06-31', '09-31', '11-31', '00-10', '06-00'].map((v) => CYCLE_START_RE.test(v)), [false, false, false, false, false, false, false, false]);
  const defaults = readFileSync(join(PACK, 'templates', 'student.defaults.yml'), 'utf8');
  assert.throws(() => parseConfig('recruiting_cycle_start: "02-30"\n', defaults), /recruiting_cycle_start/);
});

// merge-tracker.mjs matches company + fuzzy role when the old row has no URL or an aggregator's, so a reopened title's
// submit lands on last cycle's row. A scripted upstream answers the dry run as merge-tracker.mjs does for that case.
test('applied row: a submit merge-tracker files under an earlier-cycle row fails loudly, naming the row, and moves nothing', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cycle-applied-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2025-11-03 | Globex | Data Intern | N/A | Rejected | n | - | | |',
    '| 2 | 2025-10-01 | Globex | QA Intern | 3.0/5 | Evaluated | n | - | | https://www.linkedin.com/jobs/view/9 |',
    '| 3 | | Globex | ML Intern | N/A | Rejected | n | - | | |',
  ].join('\n'));
  const scripted = (num, role) => {
    const calls = [];
    const run = async (script, args) => {
      calls.push([script, ...args].join(' '));
      if (script === 'reserve-report-num.mjs') return { code: 0, stdout: args.length ? '' : '007\n', stderr: '' };
      if (script === 'merge-tracker.mjs') return { code: 0, stdout: `⏭️  Skipping 007-globex-applied.tsv: re-eval of #${num} Globex \u2014 ${role} produced no score (N/A); keeping N/A`, stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };
    return { run, calls };
  };
  const submit = (num, role, cycleFrom) => {
    const up = scripted(num, role);
    return recordApplied({ dataRoot: root, plan: { company: 'Globex', role, url: `${GH}/201` }, date: TODAY, run: up.run, env: {}, cycleFrom }).then((res) => ({ res, calls: up.calls }));
  };
  const rejected = await submit(1, 'Data Intern', cycleStart(TODAY));
  assert.equal(rejected.res.state, 'failed');
  assert.equal(rejected.res.earlierCycle, true);
  assert.match(rejected.res.detail, /#1 dated 2025-11-03, an application from an earlier recruiting cycle/);
  assert.match(appliedLine(rejected.res, { company: 'Globex', role: 'Data Intern' }), /not written .*different req or job ids in Notes.*then add it with a tracker-additions TSV and merge-tracker\.mjs, not set-status\.mjs/);
  // An earlier-cycle Evaluated row is not moved to Applied either: it is last cycle's posting.
  const evaluated = await submit(2, 'QA Intern', cycleStart(TODAY));
  assert.equal(evaluated.res.state, 'failed');
  assert.ok(!evaluated.calls.some((c) => c.startsWith('set-status.mjs')), evaluated.calls.join('; '));
  // An undated row's cycle is unknown, and with no cycle every row matches as before.
  assert.deepEqual((await submit(3, 'ML Intern', cycleStart(TODAY))).res, { state: 'kept', num: 3, status: 'Rejected' });
  assert.deepEqual((await submit(1, 'Data Intern', '')).res, { state: 'kept', num: 1, status: 'Rejected' });
});

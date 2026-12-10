// Recruiting cycle (owner decision 2026-12-10, review item F-03): a company+title applied to or rejected in an earlier
// cycle no longer blocks the same company+title posted this cycle, at merge-post and at the triage free filters. A row
// of this cycle, a row with no date and the tracker row's own URL still block. Fake companies and hosts only, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { plan as mergePlan } from '../../scripts/merge-post.mjs';
import { freeFilters } from '../../scripts/daily-triage.mjs';
import { parsePipeline, sectionRows } from '../../lib/pipeline-md.mjs';
import { parseConfig } from '../../lib/config.mjs';
import { cycleStart, inCycle, parseTracker, trackerIndex } from '../../lib/shared/job-filters.mjs';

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
  assert.deepEqual(res.keep.map((r) => r.url), [`${LEVER}/1`, `${LEVER}/2`]);
  assert.deepEqual(res.failLines.map((l) => l.split(' | ')[1]), [`${LEVER}/3`, `${LEVER}/4`]);
  // The last-cycle Rejected row's own posting is still that application.
  writeFileSync(join(data, 'pipeline.md'), pipe([staged(`${GH}/101`, 'Data Intern')]));
  const same = freeFilters({ config: {}, root, dataDir: data, today: TODAY, left: 100, levers: undefined });
  assert.deepEqual(same.keep, []);
  assert.match(same.failLines[0] ?? '', /already applied \(#2\)/);
});

test('config: recruiting_cycle_start defaults to 08-01 and rejects a value that is not MM-DD', () => {
  const defaults = readFileSync(join(PACK, 'templates', 'student.defaults.yml'), 'utf8');
  assert.equal(parseConfig('', defaults).recruiting_cycle_start, '08-01');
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

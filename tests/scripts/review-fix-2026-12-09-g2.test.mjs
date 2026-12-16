// Job-finding review fixes of 2026-12-09 (group g2): no real posting is lost to a company+title dedupe. fresh-scan keys a
// repeat on host, company, title and place, so one title in two cities on one board is two openings (F-01). merge-post
// blocks a company+title from applications.md only once it was applied to (F-03), never removes a Pending row (F-04,
// FD-03), and keeps the shared same-board rule for staged rows. The shared filterRows never lets a row with no URL knock
// out the applyable copy (T-35). Fake companies and hosts only, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitNew } from '../../scripts/fresh-scan.mjs';
import { plan as mergePlan } from '../../scripts/merge-post.mjs';
import { parsePipeline, sectionRows } from '../../lib/pipeline-md.mjs';
import { filterRows } from '../../lib/shared/job-filters.mjs';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { freeFilters } from '../../scripts/daily-triage.mjs';

const GH = 'https://job-boards.greenhouse.io/acmerobotics/jobs';
const LEVER = 'https://jobs.lever.co/acmerobotics';
const pipe = (pending) => parsePipeline(`# Pipeline\n\n## Pending\n\n${pending.join('\n')}\n\n## Flagged\n\n## Skipped\n\n## Processed\n`);
const apps = (rows) =>
  ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', ...rows.map((r, i) => `| ${i + 1} | 2026-10-01 | ${r[0]} | ${r[1]} | 4.0/5 | ${r[2]} | n | - | |`)].join('\n');
const merge = (doc, stagingText, applicationsText = '') => mergePlan({ doc, stagingText, applicationsText, blacklistText: '', sidecar: { lookup: () => null }, today: '2026-12-09' });
const pendingUrls = (doc) => sectionRows(doc, 'Pending').map(({ row }) => row.url);

test('F-01 splitNew: one title in a second city on the same board is a new opening; the same city under a new url is a repeat', () => {
  const queued = [{ url: `${GH}/111`, company: 'Acme Robotics', title: 'Software Engineer Intern', location: 'New York, NY', section: 'Pending', checkbox: ' ' }];
  const jobs = [
    { url: `${GH}/222`, company: 'Acme Robotics', title: 'Software Engineer Intern', location: 'Austin, TX' },
    { url: `${GH}/333`, company: 'Acme Robotics', title: 'Software Engineer Intern', location: 'New York, NY' },
    { url: `${GH}/444`, company: 'Acme Robotics', title: 'Data Analyst Intern', location: 'Denver, CO' },
    { url: `${GH}/555`, company: 'Acme Robotics', title: 'Data Analyst Intern', location: 'Boston, MA' },
  ];
  const { fresh, repeats } = splitNew(jobs, { seen: new Set(), pipelineRows: queued });
  assert.deepEqual(fresh.map((j) => j.url), [`${GH}/222`, `${GH}/444`, `${GH}/555`]);
  assert.deepEqual(repeats.map((j) => j.url), [`${GH}/333`]);
});

test('F-03 merge-post: a SKIP or Discarded tracker row no longer blocks a new posting with its company and title; an applied one does', () => {
  const doc = pipe([]);
  const staging = [
    `- [ ] ${GH}/900 | Globex | Software Engineering Intern | Remote | note: src=github-feed`,
    `- [ ] ${GH}/901 | Globex | Data Intern | Remote | note: src=github-feed`,
    `- [ ] ${GH}/902 | Globex | QA Intern | Remote | note: src=github-feed`,
  ].join('\n');
  const res = merge(doc, staging, apps([['Globex', 'Software Engineering Intern', 'SKIP'], ['Globex', 'Data Intern', 'Discarded'], ['Globex', 'QA Intern', 'Applied']]));
  assert.deepEqual(pendingUrls(doc), [`${GH}/900`, `${GH}/901`]);
  assert.equal(res.stats.dupCT, 1, JSON.stringify(res.stats));
});

test('F-04 FD-03 merge-post: a Pending row is never removed, even one that repeats an applied title or another Pending row', () => {
  const doc = pipe([
    `- [ ] ${GH}/10 | Acme Robotics | Data Analyst Intern | New York, NY | note: src=fresh-scan`,
    `- [ ] ${LEVER}/11 | Acme Robotics | Data Analyst Intern | Austin, TX | note: src=fresh-scan`,
    `- [ ] ${GH}/12 | Acme Robotics | QA Intern | Remote | note: src=fresh-scan`,
  ]);
  const res = merge(doc, '', apps([['Acme Robotics', 'QA Intern', 'Applied']]));
  assert.deepEqual(pendingUrls(doc), [`${GH}/10`, `${LEVER}/11`, `${GH}/12`]);
  assert.ok(!res.changes.some((c) => /drop/.test(c)), res.changes.join('\n'));
});

test('F-02 merge-post: two requisitions of one title on one board both queue; the title on another board is still one opening', () => {
  const doc = pipe([`- [ ] ${GH}/20 | Acme Robotics | Robotics Intern | Seattle, WA | note: src=fresh-scan`]);
  const staging = [
    `- [ ] ${GH}/21 | Acme Robotics | Robotics Intern | Austin, TX | note: src=github-feed`,
    `- [ ] ${GH}/30 | Acme Robotics | Firmware Intern | Seattle, WA | note: src=github-feed`,
    `- [ ] ${GH}/31 | Acme Robotics | Firmware Intern | Austin, TX | note: src=github-feed`,
    `- [ ] ${LEVER}/22 | Acme Robotics | Robotics Intern | Austin, TX | note: src=github-feed`,
    `- [ ] https://simplify.jobs/p/abc | Acme Robotics | Firmware Intern | Austin, TX | note: src=github-feed`,
  ].join('\n');
  const res = merge(doc, staging);
  assert.deepEqual(pendingUrls(doc), [`${GH}/20`, `${GH}/21`, `${GH}/30`, `${GH}/31`]);
  assert.equal(res.stats.dupCT, 2, JSON.stringify(res.stats));
});

test('T-35 filterRows: a needs-url row ahead of the real posting never knocks it out; the cross-board twin still drops', () => {
  const rows = [
    { url: 'needs-url:linkedin-1', company: 'Acme Robotics', title: 'ML Intern', location: 'Remote' },
    { url: `${GH}/40`, company: 'Acme Robotics', title: 'ML Intern', location: 'Remote' },
    { url: `${LEVER}/41`, company: 'Acme Robotics', title: 'ML Intern', location: 'Remote' },
  ];
  const { kept, dropped } = filterRows(rows);
  assert.ok(kept.some((r) => r.url === `${GH}/40`), JSON.stringify(dropped));
  assert.deepEqual(dropped.map((d) => d.row.url), [`${LEVER}/41`]);
});

// merge-post keeps every Pending row, so a cross-board twin of a triaged, flagged or tracked posting reaches triage. The
// free filters FAIL it as a duplicate with a logged reason and no model call, as personal's knownDuplicates does.
test('F-04 F-03 freeFilters: a cross-board twin of a triaged Pending or tracker row is FAILed as a duplicate; same-board and aggregator twins are not', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'g2-free-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  mkdirSync(data);
  writeFileSync(join(data, 'pipeline.md'), [
    '# Pipeline', '', '## Pending', '',
    `- [ ] ${GH}/10 | Acme Robotics | QA Intern | Austin, TX | note: src=fresh-scan; triage=top; score=4.2`,
    `- [ ] ${LEVER}/11 | Acme Robotics | QA Intern | Austin, TX | note: src=fresh-scan`,
    `- [ ] ${GH}/12 | Acme Robotics | QA Intern | Denver, CO | note: src=fresh-scan`,
    '- [ ] https://jobs.lever.co/initrode/7 | Initrode | Data Intern | Remote | note: src=github-lists',
    '- [ ] https://jobs.lever.co/globex/77 | Globex | Data Intern | Remote | note: src=github-lists',
    '', '## Flagged', '', '- https://simplify.jobs/p/xyz | Initrode | Data Intern | Remote | note: flag=needs-url', '', '## Skipped', '', '## Processed', '',
  ].join('\n'));
  writeFileSync(join(data, 'applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |', '|---|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-12-01 | Globex | Data Intern | 2.0/5 | SKIP | n | - | | https://job-boards.greenhouse.io/globex/jobs/5 |',
  ].join('\n'));
  const res = freeFilters({ config: {}, root, dataDir: data, today: '2026-12-09', left: 100, levers: undefined });
  // freeFilters keeps pickOrder: equal dates go later file position first.
  assert.deepEqual(res.keep.map((r) => r.url), ['https://jobs.lever.co/initrode/7', `${GH}/12`]);
  assert.deepEqual(res.failLines, [
    'TRIAGE: FAIL | https://jobs.lever.co/globex/77 | 0.0 | duplicate of https://job-boards.greenhouse.io/globex/jobs/5',
    `TRIAGE: FAIL | ${LEVER}/11 | 0.0 | duplicate of ${GH}/10`,
  ]);
  assert.deepEqual(res.drops.filter((d) => d.rule === 'duplicate').map((d) => d.row.url), ['https://jobs.lever.co/globex/77', `${LEVER}/11`]);
});

const UUID = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
test('QR-3 one posting under two URL spellings on one board is one opening at merge and at triage; another id stays two', (t) => {
  const doc = pipe([`- [ ] ${LEVER}/${UUID} | Acme Robotics | QA Intern | Austin, TX | note: src=fresh-scan`]);
  const res = merge(doc, [
    `- [ ] ${LEVER}/${UUID}/apply | Acme Robotics | QA Intern | Austin, TX | note: src=github-lists`,
    '- [ ] https://amazon.jobs/jobs/2800001 | Amazon | SDE Intern | Seattle, WA | note: src=github-lists',
    '- [ ] https://www.amazon.jobs/en/jobs/2800001/sde-intern | Amazon | SDE Intern | Seattle, WA | note: src=bigtech',
    '- [ ] https://www.amazon.jobs/en/jobs/2800999/sde-intern | Amazon | SDE Intern | Austin, TX | note: src=bigtech',
  ].join('\n'));
  assert.deepEqual(pendingUrls(doc), [`${LEVER}/${UUID}`, 'https://amazon.jobs/jobs/2800001', 'https://www.amazon.jobs/en/jobs/2800999/sde-intern']);
  assert.equal(res.stats.dupCT, 2, JSON.stringify(res.stats));
  const root = mkdtempSync(join(tmpdir(), 'g2-id-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  mkdirSync(data);
  writeFileSync(join(data, 'pipeline.md'), [
    '# Pipeline', '', '## Pending', '',
    `- [ ] ${LEVER}/${UUID} | Acme Robotics | QA Intern | Austin, TX | note: src=fresh-scan; triage=top; score=4.2`,
    `- [ ] ${LEVER}/${UUID}/apply | Acme Robotics | QA Intern | Austin, TX | note: src=github-lists`,
    `- [ ] ${LEVER}/1f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b | Acme Robotics | QA Intern | Denver, CO | note: src=fresh-scan`,
    '', '## Flagged', '', '## Skipped', '', '## Processed', '',
  ].join('\n'));
  const ff = freeFilters({ config: {}, root, dataDir: data, today: '2026-12-09', left: 100, levers: undefined });
  assert.deepEqual(ff.keep.map((r) => r.url), [`${LEVER}/1f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b`]);
});

test('QR-4 splitNew: one title as LinkedIn cards in two cities is one requisition, a repeat; on an employer board it is two', () => {
  const LI = 'https://www.linkedin.com/jobs/view';
  const queued = [{ url: `${LI}/4001`, company: 'Acme Robotics', title: 'ML Intern', location: 'New York, NY', section: 'Pending', checkbox: ' ' }];
  const jobs = [{ url: `${LI}/4002`, company: 'Acme Robotics', title: 'ML Intern', location: 'New York City Metropolitan Area' }, { url: `${LI}/4003`, company: 'Acme Robotics', title: 'ML Intern', location: 'Austin, TX' }];
  const { fresh, repeats } = splitNew(jobs, { seen: new Set(), pipelineRows: queued });
  assert.deepEqual(fresh, []);
  assert.deepEqual(repeats.map((j) => j.url), [`${LI}/4002`, `${LI}/4003`]);
});

// Workday puts the city and the title in the path, and internship titles often start with the year, so a leading number
// there is free text: two requisitions sharing '2026-...' or a street-number city segment stay two openings.
const WD = 'https://acmerobotics.wd5.myworkdayjobs.com/Acme_Careers/job';
const YEAR_A = `${WD}/Austin-TX/2026-Summer-QA-Internship_R220001`;
const YEAR_B = `${WD}/Denver-CO/2026-Summer-QA-Internship_R220077`;
const STREET_A = `${WD}/1600-Robot-Way/QA-Intern_R1`;
const STREET_B = `${WD}/1600-Robot-Way/QA-Intern_R2`;
test('QR2-1 two Workday requisitions whose slugs start with the same year or street number both queue, at merge and at triage', (t) => {
  const doc = pipe([]);
  const res = merge(doc, [YEAR_A, YEAR_B, STREET_A, STREET_B].map((u, i) => `- [ ] ${u} | Acme Robotics | ${i < 2 ? '2026 Summer QA Internship' : 'QA Intern'} | ${i % 2 ? 'Denver, CO' : 'Austin, TX'} | note: src=github-lists`).join('\n'));
  assert.deepEqual(pendingUrls(doc), [YEAR_A, YEAR_B, STREET_A, STREET_B]);
  assert.equal(res.stats.workdayRepost, 0, JSON.stringify(res.stats));
  assert.equal(res.stats.dupCT, 0, JSON.stringify(res.stats));
  const root = mkdtempSync(join(tmpdir(), 'g2-wd-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  mkdirSync(data);
  writeFileSync(join(data, 'pipeline.md'), [
    '# Pipeline', '', '## Pending', '',
    `- [ ] ${YEAR_A} | Acme Robotics | 2026 Summer QA Internship | Austin, TX | note: src=github-lists; triage=top; score=4.2`,
    `- [ ] ${YEAR_B} | Acme Robotics | 2026 Summer QA Internship | Denver, CO | note: src=github-lists`,
    `- [ ] ${STREET_A} | Acme Robotics | QA Intern | Austin, TX | note: src=github-lists; triage=top; score=4.0`,
    `- [ ] ${STREET_B} | Acme Robotics | QA Intern | Denver, CO | note: src=github-lists`,
    '', '## Flagged', '', '## Skipped', '', '## Processed', '',
  ].join('\n'));
  const ff = freeFilters({ config: {}, root, dataDir: data, today: '2026-12-09', left: 100, levers: undefined });
  // freeFilters keeps pickOrder: equal dates go later file position first.
  assert.deepEqual(ff.keep.map((r) => r.url), [STREET_B, YEAR_B]);
  assert.deepEqual(ff.failLines, []);
});

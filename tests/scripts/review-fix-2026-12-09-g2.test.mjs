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

const GH = 'https://job-boards.greenhouse.io/acmerobotics/jobs';
const LEVER = 'https://jobs.lever.co/acmerobotics';
const pipe = (pending) => parsePipeline(`# Pipeline\n\n## Pending\n\n${pending.join('\n')}\n\n## Flagged\n\n## Skipped\n\n## Processed\n`);
const apps = (rows) =>
  ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', ...rows.map((r, i) => `| ${i + 1} | 2025-10-01 | ${r[0]} | ${r[1]} | 4.0/5 | ${r[2]} | n | - | |`)].join('\n');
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

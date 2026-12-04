// lib/shared/board-proposals.mjs: scan-ats-full offers into board proposals, the audit file and the report.
//
// Run:  node --test --test-concurrency=1 tests/shared/board-proposals.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditFileText, boardOf, proposalsMarkdown, proposeBoards, withAudit } from '../../lib/shared/board-proposals.mjs';

const offers = [
  { company: 'Kestrel Data', title: 'Software Engineer, New Grad', url: 'https://job-boards.greenhouse.io/kestreldata/jobs/111', location: 'Remote', source: 'greenhouse-api' },
  { company: 'Kestrel Data', title: 'Junior Data Engineer', url: 'https://boards.greenhouse.io/kestreldata/jobs/112', location: 'Denver, CO', source: 'greenhouse-api' },
  { company: 'Lumen Freight', title: 'Associate Software Engineer', url: 'https://jobs.lever.co/lumenfreight/abc-123', location: 'Chicago, IL', source: 'lever-api' },
  { company: 'Tracked Co', title: 'Software Engineer I', url: 'https://jobs.ashbyhq.com/trackedco/xyz', source: 'ashby-api' },
  { company: 'Renamed Inc', title: 'SDET I', url: 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Austin/SDET_R1', source: 'workday' },
  { company: 'Blocked Corp', title: 'QA Engineer', url: 'https://apply.workable.com/blockedcorp/j/ABC/', source: 'workable' },
  { company: 'Own Site', title: 'Engineer', url: 'https://careers.example.com/jobs/1', source: 'x' },
];
const tracked = [{ name: 'Tracked Co', careers_url: 'https://jobs.ashbyhq.com/trackedco' }, { name: 'Acme Holdings', careers_url: 'https://acme.wd5.myworkdayjobs.com/External' }];

test('P6 normal: board hosts map to a board key and careers URL', () => {
  assert.deepEqual(boardOf('https://boards.greenhouse.io/KestrelData/jobs/1'), { kind: 'greenhouse', slug: 'kestreldata', careers_url: 'https://job-boards.greenhouse.io/KestrelData' });
  assert.equal(boardOf('https://acme.wd5.myworkdayjobs.com/en-US/External/job/x').slug, 'acme/external');
  assert.equal(boardOf('https://join.com/companies/foo/123').careers_url, 'https://join.com/companies/foo');
  assert.equal(boardOf('not a url'), null);
});

test('P6 normal: untracked boards are proposed by match count; tracked boards (by board or name) and blocked names are not', () => {
  const props = proposeBoards({ offers, tracked, blocked: ['Blocked Corp'] });
  assert.deepEqual(props.map((p) => [p.company, p.kind, p.matches]), [['Kestrel Data', 'greenhouse', 2], ['Lumen Freight', 'lever', 1]]);
  assert.deepEqual(props[0].titles, ['Software Engineer, New Grad', 'Junior Data Engineer']);
});

test('P6 normal: the audit file lists the proposals and audit verdicts join back by name; the report pastes only usable boards', () => {
  const props = proposeBoards({ offers, tracked });
  const yml = auditFileText(props);
  assert.match(yml, /tracked_companies:\n  - name: "Kestrel Data"\n    careers_url: "https:\/\/job-boards\.greenhouse\.io\/kestreldata"\n    enabled: true/);
  const audited = withAudit(props, [{ name: 'Kestrel Data', verdict: 'ok', count: 14, detail: '14 postings' }, { name: 'Lumen Freight', verdict: 'empty', count: 0, detail: 'zero' }]);
  assert.equal(audited[0].audit.verdict, 'ok');
  const md = proposalsMarkdown({ date: '2026-12-05', proposals: audited, sweep: { companiesScanned: 40, postingsKept: 6 } });
  assert.match(md, /Nothing here is added on its own/);
  const auto = proposalsMarkdown({ date: '2026-12-05', proposals: audited, sweep: { companiesScanned: 40, postingsKept: 6 }, autoAdd: true, added: [audited[0]] });
  assert.ok(!auto.includes('Nothing here is added on its own'), auto);
  assert.match(auto, /Boards that pass the audit with 2 or more matches are added to portals\.yml on their own \(sweep_companies block, at most 25 a week\); delete a line to remove a board and it is not added again\. Say which of the rest to add\./);
  assert.match(auto, /## Added to portals\.yml\n\n- Kestrel Data: https:\/\/job-boards\.greenhouse\.io\/kestreldata\n/);
  assert.match(md, /\| 1 \| Kestrel Data \| greenhouse \| 2 \| ok \(14\) \|/);
  const paste = md.split('```yaml')[1];
  assert.ok(paste.includes('Kestrel Data') && !paste.includes('Lumen Freight'), paste);
});

test('P6 edge: no offers gives an empty audit file and a no-new-boards report', () => {
  assert.equal(auditFileText([]), '# Board proposals from the weekly ATS sweep; not the user portals.yml.\ntracked_companies: []\n');
  assert.match(proposalsMarkdown({ date: '2026-12-05', proposals: [] }), /No new boards this week/);
  assert.deepEqual(withAudit([{ company: 'X' }], { rows: [] })[0].audit, null);
});

// Review fix 16: one company can have two boards; each proposal takes the audit row for its own board.
test('P6 edge: two proposals for one company on different boards each get their own audit row', () => {
  const props = [{ company: 'Acme', careers_url: 'https://jobs.lever.co/acme' }, { company: 'Acme', careers_url: 'https://jobs.ashbyhq.com/acme' }];
  const audited = withAudit(props, [{ name: 'Acme', careers_url: 'https://jobs.ashbyhq.com/acme', verdict: 'ok', count: 9 }, { name: 'Acme', careers_url: 'https://jobs.lever.co/acme', verdict: 'empty', count: 0 }]);
  assert.deepEqual(audited.map((p) => p.audit.verdict), ['empty', 'ok']);
  assert.equal(withAudit([props[0], props[1]], [{ name: 'Acme', verdict: 'ok' }])[1].audit, null, 'a name shared by two proposals with no board to tell them apart is not guessed');
});

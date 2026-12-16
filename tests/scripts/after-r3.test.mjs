// Round-3 after-apply fixes in the CLI: the prep pack of a role applied outside a batch reads the posting from the
// job-text store through the tracker row (url or jd= note), and labels requirements met / partly / missing against cv.md.
// Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../scripts/after-apply.mjs';
import { jdFileName } from '../../lib/jd-store.mjs';
import { postingRefOf, postingRequirements } from '../../lib/shared/after-apply.mjs';

const URL_A = 'https://job-boards.greenhouse.io/northwind/jobs/123';
const POSTING = [
  'Software Engineer Intern',
  '',
  'Requirements:',
  '- Python and SQL',
  '- Kubernetes and Terraform',
  '- React, TypeScript and GraphQL',
  '',
  'About us:',
  'We build robots.',
].join('\n');
const CV = '# Riley Example\n\n## Skills\nPython, SQL, React, Git\n';

function setup(t, rowTail) {
  const root = mkdtempSync(join(tmpdir(), 'after-r3-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data', 'jds'), { recursive: true });
  mkdirSync(join(root, 'config'));
  mkdirSync(join(root, 'interview-prep'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: Riley Example\n');
  writeFileSync(join(root, 'cv.md'), CV);
  writeFileSync(join(root, 'interview-prep', 'story-bank.md'), '## Stories\n\n### [Data] Inventory dashboard\n**A (Action):** Wrote SQL queries in Python.\n**Best for questions about:** data work\n');
  writeFileSync(join(root, 'data', 'applications.md'), ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', `| 1 | 2026-11-20 | Northwind Robotics | Software Engineer Intern | 4.2/5 | Applied | no | none | ${rowTail} |`, ''].join('\n'));
  return { root, data: join(root, 'data') };
}
const prepFor = async (s) => {
  await main(['interview', '--company', 'Northwind Robotics', '--at', '2026-12-09T10:00', '--root', s.root, '--data-dir', s.data, '--today', '2026-12-03'], { say: () => {} });
  return readFileSync(join(s.data, 'prep', '2026-12-09-northwind-robotics.md'), 'utf8');
};

test('r3: requirements are met, partly or missing by the resume words; without a resume they stay met or partly', () => {
  const reqs = postingRequirements(POSTING, [], 5, { cv: CV });
  assert.deepEqual(reqs.map((r) => r.state), ['met', 'missing', 'partly']);
  assert.deepEqual(postingRequirements(POSTING, []).map((r) => r.state), ['met or partly', 'met or partly', 'met or partly']);
  // A triage gap still wins over the resume words.
  assert.equal(postingRequirements(POSTING, ['Python and SQL'], 5, { cv: CV })[0].state, 'missing');
});

test('r3: a tracker row gives its posting url and jd= note; report links never count', () => {
  assert.deepEqual(postingRefOf(['Acme', 'Intern', '[1](reports/001-acme.md)', 'src=gh; jd=abcd1234abcd1234.txt', `[ashby](${URL_A})`]), { jd: 'abcd1234abcd1234.txt', url: URL_A });
  assert.deepEqual(postingRefOf(['Acme', 'Intern', 'none', '']), { jd: '', url: '' });
});

test('r3: a role applied outside a batch gets its posting, requirements and stories from the tracker url', async (t) => {
  const s = setup(t, `src=manual | ${URL_A}`);
  writeFileSync(join(s.data, 'jds', jdFileName(URL_A)), POSTING);
  const prep = await prepFor(s);
  assert.match(prep, /Posting \(archived\): .*jds/);
  assert.match(prep, /- Python and SQL: met\./);
  assert.match(prep, /- Kubernetes and Terraform: missing\./);
  assert.match(prep, /- React, TypeScript and GraphQL: partly met\./);
  assert.match(prep, /\[Data\] Inventory dashboard/);
});

test('r3: the jd= note token finds the saved posting too', async (t) => {
  const s = setup(t, `src=manual; jd=${jdFileName(URL_A)}`);
  writeFileSync(join(s.data, 'jds', jdFileName(URL_A)), POSTING);
  const prep = await prepFor(s);
  assert.match(prep, /- Kubernetes and Terraform: missing\./);
});

test('r3: an Applied row with no reply gets one check-in draft after followup_first_days, never twice, capped per run', async () => {
  const { afterApply, emptyStore, zonedMs } = await import('../../lib/shared/after-apply.mjs');
  const tz = 'America/Los_Angeles';
  const nowMs = zonedMs('2026-12-15', '07:00', tz);
  const row = (num, company, date, status = 'Applied') => ({ num: String(num), company, role: 'Data Intern', status, date, lastDate: date, fromLog: true, appliedOn: date });
  const tracker = [row(1, 'Contoso', '2026-12-01'), row(2, 'Fabrikam', '2026-12-10'), row(3, 'Litware', '2026-10-01'), row(4, 'Tailspin', '2026-12-01', 'Responded'), row(5, 'Adatum', '2026-11-30'), row(6, 'Woodgrove', '2026-11-29'), row(7, 'Northwind', '2026-11-28')];
  const first = afterApply('due', { store: emptyStore(), nowMs, tz, tracker, name: 'Riley' });
  const checkins = first.lines.filter((l) => /check-in on/.test(l));
  // 14 to 17 days old: Northwind, Woodgrove, Adatum, Contoso are due; at most 3 a run, oldest first. Fabrikam (5 days) is
  // too new, Litware is past the 45-day stale limit (it closes instead), and Tailspin got a reply.
  assert.deepEqual(checkins.map((l) => /check-in on (\w+)/.exec(l)[1]), ['Northwind', 'Woodgrove', 'Adatum']);
  assert.equal(first.drafts.filter((d) => /-checkin\.md$/.test(d.name)).length, 3);
  assert.match(first.drafts[0].text, /I applied for the Data Intern role at Northwind on 2026-11-28/);
  assert.match(first.drafts[0].text, /nothing is sent without your OK/);
  const second = afterApply('due', { store: first.store, nowMs, tz, tracker, name: 'Riley' });
  assert.deepEqual(second.lines.filter((l) => /check-in on/.test(l)).map((l) => /check-in on (\w+)/.exec(l)[1]), ['Contoso'], 'the rest next run, none twice');
  const third = afterApply('due', { store: second.store, nowMs, tz, tracker, name: 'Riley' });
  assert.equal(third.lines.filter((l) => /check-in on/.test(l)).length, 0);
});

test('r3: the daily due places the work blocks of a new open OA once, and again only when its deadline changes', async () => {
  const { afterApply, emptyStore, zonedMs } = await import('../../lib/shared/after-apply.mjs');
  const tz = 'America/Los_Angeles';
  const nowMs = zonedMs('2026-12-03', '07:00', tz);
  const oa = afterApply('oa', { store: emptyStore(), input: { company: 'Contoso', deadline: '2026-12-08', received: '2026-12-03' }, nowMs, tz });
  const first = afterApply('due', { store: oa.store, nowMs, tz });
  assert.ok(first.lines.some((l) => /^oa plan: Contoso \(due 2026-12-08\): prep /.test(l)), first.lines.join('\n'));
  assert.ok(first.events.some((e) => /^oa-block\./.test(e.uid)));
  const again = afterApply('due', { store: first.store, nowMs, tz });
  assert.ok(!again.lines.some((l) => /^oa plan:/.test(l)), 'planned once');
  const moved = afterApply('oa', { store: again.store, input: { company: 'Contoso', deadline: '2026-12-10', received: '2026-12-03' }, nowMs, tz });
  assert.ok(afterApply('due', { store: moved.store, nowMs, tz }).lines.some((l) => /^oa plan: Contoso \(due 2026-12-10\)/.test(l)), 'a new deadline is planned again');
});

test('r3: no check-in for an application the outreach follow-up already covers (submitted through the apply flow)', async () => {
  const { checkinRows } = await import('../../lib/shared/after-apply.mjs');
  const rows = [{ num: '1', company: 'Contoso', role: 'Data Intern', status: 'Applied', date: '2026-12-01', lastDate: '2026-12-01' }, { num: '2', company: 'Fabrikam', role: 'Data Intern', status: 'Applied', date: '2026-12-01', lastDate: '2026-12-01' }];
  assert.deepEqual(checkinRows(rows, { today: '2026-12-15', covered: ['Contoso'] }).map((r) => r.company), ['Fabrikam']);
});

test('r3 fix: the check-in states the ledger Applied date, never the tracker Date column, and no date without one', async (t) => {
  const { afterApply, emptyStore, zonedMs } = await import('../../lib/shared/after-apply.mjs');
  const { trackerRows } = await import('../../scripts/after-apply.mjs');
  const root = mkdtempSync(join(tmpdir(), 'after-r3-date-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-11-02 | Contoso | Data Intern | 4.0/5 | Applied | no | none | |',
    '| 2 | 2026-11-29 | Fabrikam | Data Intern | 4.0/5 | Applied | no | none | |',
    '',
  ].join('\n'));
  // Row 1 was evaluated on 2026-11-02 and set to Applied on 2026-11-28; row 2 has no ledger line.
  writeFileSync(join(data, 'status-log.tsv'), '1\t2026-11-28\tEvaluated\tApplied\tset-status\t\n');
  const tracker = trackerRows(data);
  assert.deepEqual(tracker.map((r) => r.appliedOn), ['2026-11-28', '']);
  const tz = 'America/Los_Angeles';
  const out = afterApply('due', { store: emptyStore(), nowMs: zonedMs('2026-12-15', '07:00', tz), tz, tracker, name: 'Riley' });
  const text = (company) => out.drafts.find((d) => d.name.includes(company.toLowerCase()) && /-checkin\.md$/.test(d.name))?.text ?? '';
  assert.match(text('Contoso'), /I applied for the Data Intern role at Contoso on 2026-11-28 and/);
  assert.doesNotMatch(text('Contoso'), /2026-11-02/);
  assert.match(text('Fabrikam'), /I applied for the Data Intern role at Fabrikam and wanted to follow up/);
  assert.doesNotMatch(text('Fabrikam'), /2026-11-29/);
});

test('r3 fix: the intel-note fallback takes a note whose leading words are the company, never a longer name', async (t) => {
  const s = setup(t, 'src=manual');
  // "Northwind" alone is a different company from Northwind Robotics; its note must not be picked.
  writeFileSync(join(s.root, 'interview-prep', 'northwind-data-intern.md'), '# other company\n');
  writeFileSync(join(s.root, 'interview-prep', 'northwindrobotics-intern.md'), '# other company\n');
  assert.match(await prepFor(s), /No research note yet/);
  writeFileSync(join(s.root, 'interview-prep', 'northwind-robotics-software-engineer-intern.md'), '# intel\n');
  assert.match(await prepFor(s), /- Note: .*northwind-robotics-software-engineer-intern\.md/);
});

test('r3 fix: "Box" never picks the note of "boxed-..."', async (t) => {
  const s = setup(t, 'src=manual');
  writeFileSync(join(s.root, 'interview-prep', 'boxed-data-intern.md'), '# other company\n');
  const prep = async () => {
    await main(['interview', '--company', 'Box', '--at', '2026-12-09T10:00', '--root', s.root, '--data-dir', s.data, '--today', '2026-12-03'], { say: () => {} });
    return readFileSync(join(s.data, 'prep', '2026-12-09-box.md'), 'utf8');
  };
  assert.match(await prep(), /No research note yet/);
  writeFileSync(join(s.root, 'interview-prep', 'box-data-intern.md'), '# intel\n');
  assert.match(await prep(), /- Note: .*box-data-intern\.md/);
});

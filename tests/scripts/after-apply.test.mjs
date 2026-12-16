// scripts/after-apply.mjs: the CLI over lib/shared/after-apply.mjs. Drafts, prep packs and calendar files land under
// data/, every .ics reads back, stale rows close only through set-status.mjs, and the inbox hooks an OA and an invite.
// Fake data only.
//
// Run:  node --test --test-concurrency=1 tests/scripts/after-apply.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../scripts/after-apply.mjs';
import { main as inbox } from '../../scripts/inbox.mjs';
import { parseIcs } from '../../lib/shared/calendar-ics.mjs';
// Calendar uids are '<id>@career-ops.local'; built here so the PII lint does not read them as email addresses.
const uid = (id) => `${id}@career-ops.local`;

const APPS = [
  '# Applications', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|',
  '| 1 | 2026-11-20 | Northwind Robotics | Software Engineer Intern | 4.2/5 | Applied | no | none | |',
  '| 2 | 2026-09-01 | Contoso Analytics | Analyst Intern | 3.9/5 | Applied | no | none | |',
  '| 3 | 2026-11-25 | Fabrikam | Data Intern | 4.0/5 | Applied | no | none | |', '',
].join('\n');

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'after-apply-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: Riley Example\n');
  writeFileSync(join(root, 'data', 'applications.md'), APPS);
  return { root, data: join(root, 'data') };
}
const run = async (s, argv, deps = {}) => {
  const lines = [];
  const code = await main([...argv, '--root', s.root, '--data-dir', s.data, '--today', '2026-12-03'], { say: (l) => lines.push(String(l)), ...deps });
  return { code, lines };
};

test('oa reads the deadline from the mail text, writes a valid .ics with 3-day and 1-day alarms and the connector list', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.root, 'mail.txt'), 'Please complete the CodeSignal assessment within 7 days.');
  const r = await run(s, ['oa', '--company', 'Northwind Robotics', '--text', join(s.root, 'mail.txt'), '--received', '2026-12-03T17:00:00Z']);
  assert.equal(r.code, 0);
  assert.match(r.lines[0], /^oa: Northwind Robotics, Software Engineer Intern due 2026-12-10/);
  const ics = readdirSync(join(s.data, 'calendar')).filter((f) => f.endsWith('.ics'));
  assert.equal(ics.length, 1);
  const [event] = parseIcs(readFileSync(join(s.data, 'calendar', ics[0]), 'utf8'));
  assert.deepEqual(event.alarms, [4320, 1440]);
  const pending = JSON.parse(readFileSync(join(s.data, 'calendar', 'pending.json'), 'utf8'));
  assert.equal(pending[0].summary, 'OA due: Northwind Robotics, Software Engineer Intern');
  const cal = await run(s, ['calendar', '--mark-added', pending[0].iCalUID]);
  assert.match(cal.lines.at(-1), /1 marked added, 0 pending/);
});

test('invite with a busy list drafts 3 slots signed with the first name; due closes the stale row through set-status.mjs only', async (t) => {
  const s = setup(t);
  mkdirSync(join(s.data, 'calendar'), { recursive: true });
  writeFileSync(join(s.data, 'calendar', 'busy.json'), JSON.stringify([{ start: '2026-12-08T17:30:00Z', end: '2026-12-08T18:30:00Z' }]));
  writeFileSync(join(s.root, 'invite.txt'), 'We would like to invite you to a phone screen. What times work for you?');
  const r = await run(s, ['invite', '--company', 'Fabrikam', '--contact', 'Sam Lee', '--text', join(s.root, 'invite.txt')]);
  const draft = readdirSync(join(s.data, 'drafts', 'after-apply'));
  assert.equal(draft.length, 1);
  const text = readFileSync(join(s.data, 'drafts', 'after-apply', draft[0]), 'utf8');
  assert.equal((text.match(/^- \w+day, /gm) ?? []).length, 3);
  assert.match(text, /Best,\nRiley/);
  assert.match(text, /Times checked against your calendar busy list/);
  assert.ok(!/Tuesday, December 8/.test(text), 'the busy Tuesday is not offered');
  assert.match(r.lines[0], /reply drafted offering 3 slot/);
  // Review 2: a row with no status history is only proposed; once the status-log shows when it turned Applied, it closes.
  const calls = [];
  const noLog = await run(s, ['due'], { runner: async (argv) => (calls.push({ argv }), { code: 0 }) });
  assert.deepEqual(calls, []);
  assert.ok(noLog.lines.some((l) => /^stale: Contoso Analytics, Analyst Intern looks stale .*proposed Rejected \(ghosted\), not changed: no status history/.test(l)), noLog.lines.join('\n'));
  writeFileSync(join(s.data, 'status-log.tsv'), '2\t2026-09-01\tEvaluated\tApplied\tmanual\t\n');
  // Closing on silence is opt-in.
  writeFileSync(join(s.root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\nafter_apply:\n  stale_max_per_run: 3\n');
  const due = await run(s, ['due'], { runner: async (argv, opts) => (calls.push({ argv, cwd: opts.cwd }), { code: 0 }) });
  // PD-014: a stale Applied row closes as Rejected with a ghosted note.
  assert.deepEqual(calls.map((c) => c.argv.slice(0, 4)), [['set-status.mjs', '--row', '2', 'Rejected']]);
  assert.equal(calls[0].cwd, s.root);
  assert.match(calls[0].argv.join(' '), /--note ghosted: no reply 93 days \(Applied, limit 45\)/);
  assert.ok(due.lines.includes('notice: #2 marked Rejected (stale)'), due.lines.join('\n'));
});

// after_apply.stale_max_per_run (re-review NIT): the schema accepts it, a set value is honoured, a negative one is refused.
test('after_apply.stale_max_per_run in student.yml loads and is honoured; a negative value is refused', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.data, 'status-log.tsv'), '2\t2026-09-01\tEvaluated\tApplied\tmanual\t\n');
  const { loadStudentConfig } = await import('../../lib/config.mjs');
  assert.equal((await loadStudentConfig({ root: s.root })).after_apply.stale_max_per_run, 0, 'the default closes none');
  const byDefault = await run(s, ['due'], { runner: async () => assert.fail('by default a stale row closes only on the student\'s word') });
  assert.ok(byDefault.lines.some((l) => /not changed: stale rows close only on your word \(after_apply\.stale_max_per_run 0\); close it now with after-apply\.mjs stale --accept 2/.test(l)), byDefault.lines.join('\n'));
  writeFileSync(join(s.root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\nafter_apply:\n  stale_max_per_run: 1\n');
  assert.equal((await loadStudentConfig({ root: s.root })).after_apply.stale_max_per_run, 1);
  const calls = [];
  await run(s, ['due'], { runner: async (argv) => (calls.push(argv), { code: 0 }) });
  assert.deepEqual(calls.map((a) => a.slice(0, 4)), [['set-status.mjs', '--row', '2', 'Rejected']]);
  writeFileSync(join(s.root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\nafter_apply:\n  stale_max_per_run: -1\n');
  await assert.rejects(loadStudentConfig({ root: s.root }), /stale_max_per_run/);
});

test('interview builds the prep pack from the plan that was sent, the archived posting and the story bank', async (t) => {
  const s = setup(t);
  mkdirSync(join(s.data, 'fill-plans', 'b1'), { recursive: true });
  mkdirSync(join(s.data, 'jds'), { recursive: true });
  const { jdFileName } = await import('../../lib/jd-store.mjs');
  const url = 'https://job-boards.greenhouse.io/northwind/jobs/123';
  writeFileSync(join(s.data, 'jds', jdFileName(url)), 'Python automation and debugging for robots.');
  writeFileSync(join(s.data, 'fill-plans', 'b1', '1.json'), JSON.stringify({ company: 'Northwind Robotics', role: 'Software Engineer Intern', url, resume: '/tmp/r.pdf', cover: '/tmp/c.md' }));
  mkdirSync(join(s.root, 'interview-prep'));
  writeFileSync(join(s.root, 'interview-prep', 'story-bank.md'), '## Stories\n\n### [Testing] Robot test rig\n**A (Action):** Wrote Python automation.\n**Best for questions about:** debugging\n');
  const r = await run(s, ['interview', '--company', 'Northwind Robotics', '--at', '2026-12-09T10:00']);
  const prep = readFileSync(join(s.data, 'prep', '2026-12-09-northwind-robotics.md'), 'utf8');
  assert.match(prep, /Resume: \/tmp\/r\.pdf/);
  assert.match(prep, /Cover letter: \/tmp\/c\.md/);
  assert.match(prep, new RegExp(`Posting \\(archived\\): ${join(s.data, 'jds').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(prep, /\[Testing\] Robot test rig \(best for: debugging\)/);
  const ics = readdirSync(join(s.data, 'calendar')).find((f) => f.startsWith('interview'));
  assert.deepEqual(parseIcs(readFileSync(join(s.data, 'calendar', ics), 'utf8'))[0].alarms, [1440, 60]);
  assert.match(r.lines[0], /reminders 1 day and 1 hour before/);
  await assert.rejects(run(s, ['interview', '--company', 'X', '--at', 'tomorrow']), /YYYY-MM-DDTHH:MM/);
  await assert.rejects(run(s, ['oa']), /needs --company/);
});

test('the inbox hooks an OA mail: Assessment set, deadline read, reminders and the calendar file written', async (t) => {
  const s = setup(t);
  const input = join(s.root, 'msgs.json');
  writeFileSync(input, JSON.stringify([{ id: 'a1', from: 'CodeSignal <no-reply@codesignal.example.com>', subject: 'Northwind Robotics assessment', snippet: 'Northwind Robotics invites you to complete the online assessment within 5 days.', date: '2026-12-03T17:00:00.000Z' }]));
  const lines = [];
  const runner = async () => ({ code: 0, stdout: '' });
  await inbox(['--backend', 'connector', '--input', input, '--root', s.root, '--data-dir', s.data, '--today', '2026-12-03'], { runner, assessmentDomains: ['codesignal.example.com'], out: (l) => lines.push(String(l)) });
  const text = lines.join('\n');
  assert.match(text, /## After applying\n- oa: Northwind Robotics, Software Engineer Intern due 2026-12-08/);
  assert.match(text, /notice: oa: Northwind Robotics, Software Engineer Intern due 2026-12-08/);
  assert.ok(existsSync(join(s.data, 'calendar', 'pending.json')));
});

// ---- next plan M-003: interviewers as contacts, their outreach items, closing dates and calendar replace by uid ----

const { listBatches, readBatch } = await import('../../lib/batch-file.mjs');
const outreachItems = (data) => listBatches(data).map((id) => readBatch(data, id)).filter((b) => b.kind === 'outreach').flatMap((b) => b.items);

test('M-003-S1 interview --interviewer twice stores two records and upserts both into contacts.tsv as type interviewer', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.data, 'contacts.tsv'), 'date\tcompany\tname\tstage\n2026-11-01\tNorthwind Robotics\tLi Wei\taccepted\n');
  const r = await run(s, ['interview', '--company', 'Northwind Robotics', '--at', '2026-12-09T10:00', '--interviewer', 'Ana Ruiz:Engineering Manager', '--interviewer=Li Wei']);
  assert.equal(r.code, 0);
  const store = JSON.parse(readFileSync(join(s.data, 'after-apply.json'), 'utf8'));
  assert.deepEqual(store.interviews[0].interviewers.map((x) => [x.name, x.role, x.thanks, x.note]), [['Ana Ruiz', 'Engineering Manager', 'none', ''], ['Li Wei', '', 'none', '']]);
  const contacts = readFileSync(join(s.data, 'contacts.tsv'), 'utf8').trim().split('\n');
  assert.equal(contacts[0], 'date\tcompany\tname\tstage\ttype\trole');
  assert.ok(contacts.includes('2026-11-01\tNorthwind Robotics\tLi Wei\taccepted\tinterviewer\t'), 'the existing row keeps its stage and gains the type');
  assert.ok(contacts.includes('2026-12-03\tNorthwind Robotics\tAna Ruiz\tinterviewer\tinterviewer\tEngineering Manager'), contacts.join('\n'));
  assert.ok(r.lines.some((l) => /contacts: 2 interviewer\(s\) in data\/contacts\.tsv \(1 new\)/.test(l)), r.lines.join('\n'));
  // The intros wait on an outreach batch, one per interviewer, flagged interviewer=1.
  const items = outreachItems(s.data);
  assert.deepEqual(items.map((i) => [i.action, i.channel, i.target, i.interviewer]), [['intro', 'linkedin', 'Ana Ruiz', 1], ['intro', 'linkedin', 'Li Wei', 1]]);
  // Running it again queues nothing twice.
  await run(s, ['interview', '--company', 'Northwind Robotics', '--at', '2026-12-09T10:00', '--interviewer', 'Ana Ruiz']);
  assert.equal(outreachItems(s.data).length, 2);
  await assert.rejects(run(s, ['due', '--interviewer', 'Ana Ruiz']), /go with invite, interview or interviewed/);
  await assert.rejects(run(s, ['interview', '--company', 'X', '--at', '2026-12-09T10:00', '--interviewer', ':Lead']), /needs a name/);
});

test('M-003-S2 interview with only --contact NAME stores exactly one interviewer named NAME', async (t) => {
  const s = setup(t);
  await run(s, ['interview', '--company', 'Fabrikam', '--at', '2026-12-09T10:00', '--contact', 'Sam Lee']);
  const store = JSON.parse(readFileSync(join(s.data, 'after-apply.json'), 'utf8'));
  assert.deepEqual(store.interviews[0].interviewers.map((x) => x.name), ['Sam Lee']);
});

test('M-003-S3 and S13 interviewed queues one thank-you email (with the debrief line) and one connect request per interviewer; an unknown address waits', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.data, 'contacts.tsv'), 'date\tcompany\tname\tstage\temail\n2026-11-01\tNorthwind Robotics\tAna Ruiz\taccepted\tana.ruiz@example.com\n');
  await run(s, ['interview', '--company', 'Northwind Robotics', '--at', '2026-12-09T10:00', '--interviewer', 'Ana Ruiz:Engineering Manager', '--interviewer', 'Li Wei']);
  const r = await run(s, ['interviewed', '--company', 'Northwind Robotics', '--date', '2026-12-09', '--note', 'Ana Ruiz: I liked hearing how your team tests firmware', '--note', 'Li Wei: Thanks for explaining the deploy pipeline']);
  const items = outreachItems(s.data).filter((i) => i.action !== 'intro');
  const thanks = items.filter((i) => i.action === 'thanks');
  assert.deepEqual(thanks.map((i) => [i.target, i.channel, i.to, i.interviewer]), [['Ana Ruiz', 'email', 'ana.ruiz@example.com', 1]]);
  assert.match(thanks[0].message, /I liked hearing how your team tests firmware\./);
  assert.equal(thanks[0].subject, 'Thank you: Software Engineer Intern at Northwind Robotics');
  assert.ok(r.lines.some((l) => /the thank-you to Li Wei at Northwind Robotics needs an email address/.test(l)), r.lines.join('\n'));
  const connects = items.filter((i) => i.action === 'connect');
  assert.deepEqual(connects.map((i) => [i.target, i.channel, i.message, i.interviewer]), [['Ana Ruiz', 'linkedin', '', 1], ['Li Wei', 'linkedin', '', 1]]);
  assert.ok(connects.every((i) => i.not_before === '2026-12-09T18:45:00.000Z'), 'connect requests wait until the round is over');
  // Once the address is known, running interviewed again adds only the missing thank-you.
  writeFileSync(join(s.data, 'contacts.tsv'), `${readFileSync(join(s.data, 'contacts.tsv'), 'utf8')}2026-12-03\tNorthwind Robotics\tLi Wei\tinterviewer\tli.wei@example.com\tinterviewer\t\n`);
  await run(s, ['interviewed', '--company', 'Northwind Robotics', '--date', '2026-12-09', '--note', 'Li Wei: Thanks for explaining the deploy pipeline']);
  const after = outreachItems(s.data).filter((i) => i.action === 'thanks');
  assert.deepEqual(after.map((i) => i.target), ['Ana Ruiz', 'Li Wei']);
  assert.match(after[1].message, /Thanks for explaining the deploy pipeline\./);
});

test('M-003-S6 due reads closing dates from unsubmitted apply batch rows and Evaluated tracker rows, and writes events and .ics files', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.data, 'applications.md'), `${APPS.trimEnd()}\n| 4 | 2026-11-30 | Tailspin Toys | Data Intern | 4.1/5 | Evaluated | no | none | closes=2026-12-15 |\n| 5 | 2026-11-30 | Litware | QA Intern | 3.8/5 | Applied | no | none | closes=2026-12-16 |\n`);
  writeFileSync(join(s.data, 'pipeline.md'), ['# Pipeline', '', '## Pending', '', '- https://jobs.example.com/a/1 | Adatum | Ops Intern | Remote | note: closes=2026-12-18', '- https://jobs.example.com/b/2 | Proseware | Lab Intern | Remote | note: closes=2026-12-19', '- https://jobs.example.com/c/3 | Woodgrove | IT Intern | Remote | note: closes=2026-12-20', ''].join('\n'));
  mkdirSync(join(s.data, 'batches'), { recursive: true });
  const batch = { id: '2026-12-02-apply-1', date: '2026-12-02', kind: 'apply', items: [{ company: 'Adatum', role: 'Ops Intern', link: 'https://jobs.example.com/a/1' }, { company: 'Proseware', role: 'Lab Intern', link: 'https://jobs.example.com/b/2' }], finishYourself: [], approved: null };
  writeFileSync(join(s.data, 'batches', `${batch.id}.json`), JSON.stringify(batch));
  writeFileSync(join(s.data, 'action-log.tsv'), 'ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail\n2026-12-02T18:00:00.000Z\t2026-12-02\ts1\tapply.submit\thttps://jobs.example.com/b/2\tProseware\t\tbatch=2026-12-02-apply-1;item=2\n');
  const r = await run(s, ['due']);
  const pending = JSON.parse(readFileSync(join(s.data, 'calendar', 'pending.json'), 'utf8'));
  const closing = pending.filter((e) => e.iCalUID.startsWith('closing-')).map((e) => [e.iCalUID, e.start.date, e.reminders.overrides.map((o) => o.minutes)]);
  assert.deepEqual(closing.sort(), [
    [uid('closing-adatum.ops-intern-2026-12-18'), '2026-12-18', [2340, 900]],
    [uid('closing-tailspin-toys.data-intern-2026-12-15'), '2026-12-15', [2340, 900]],
  ], 'the submitted batch item, the row in no batch and the Applied tracker row get no closing event');
  const ics = readdirSync(join(s.data, 'calendar')).filter((f) => f.endsWith('.ics'));
  assert.ok(ics.includes('closing-adatum.ops-intern-2026-12-18.ics') && ics.includes('closing-tailspin-toys.data-intern-2026-12-15.ics'), ics.join(', '));
  assert.deepEqual(parseIcs(readFileSync(join(s.data, 'calendar', 'closing-adatum.ops-intern-2026-12-18.ics'), 'utf8'))[0].alarms, [2340, 900]);
  assert.ok(r.lines.some((l) => /^calendar: 2 event\(s\) written/.test(l)), r.lines.join('\n'));
  assert.ok(!r.lines.some((l) => /^wrote .*\.ics$/.test(l)), 'due sums its calendar files up in one line');
});

test('M-003-S7 due twice on one day leaves one pending.json entry per uid; an event marked added is not offered again until it changes', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.data, 'applications.md'), `${APPS.trimEnd()}\n| 4 | 2026-11-30 | Tailspin Toys | Data Intern | 4.1/5 | Evaluated | no | none | closes=2026-12-15 |\n`);
  await run(s, ['oa', '--company', 'Northwind Robotics', '--deadline', '2026-12-10']);
  await run(s, ['due']);
  await run(s, ['due']);
  const pending = () => JSON.parse(readFileSync(join(s.data, 'calendar', 'pending.json'), 'utf8'));
  const uids = pending().map((e) => e.iCalUID);
  assert.equal(uids.length, new Set(uids).size, uids.join(', '));
  // The first due also placed the open OA's work block (the workload plan); the second due did not place it again.
  assert.deepEqual(uids.sort(), [uid('closing-tailspin-toys.data-intern-2026-12-15'), uid('oa-block.northwind-robotics.software-engineer-intern'), uid('oa.northwind-robotics.software-engineer-intern')]);
  await run(s, ['calendar', '--mark-added', uid('closing-tailspin-toys.data-intern-2026-12-15')]);
  await run(s, ['due']);
  assert.deepEqual(pending().map((e) => e.iCalUID).sort(), [uid('oa-block.northwind-robotics.software-engineer-intern'), uid('oa.northwind-robotics.software-engineer-intern')]);
  // A changed closing date is a new uid and is offered again.
  writeFileSync(join(s.data, 'applications.md'), `${APPS.trimEnd()}\n| 4 | 2026-11-30 | Tailspin Toys | Data Intern | 4.1/5 | Evaluated | no | none | closes=2026-12-17 |\n`);
  await run(s, ['due']);
  assert.ok(pending().some((e) => e.iCalUID === uid('closing-tailspin-toys.data-intern-2026-12-17')));
});

// ---- M-003 review fixes ----

test('M-003 fix S1 an intro a switch keeps off a batch stays offered and its text is a draft file; once on a batch it is queued', async (t) => {
  const s = setup(t);
  const store = () => JSON.parse(readFileSync(join(s.data, 'after-apply.json'), 'utf8'));
  const argv = ['interview', '--company', 'Northwind Robotics', '--at', '2026-12-09T10:00', '--interviewer', 'Ana Ruiz'];
  const nowMs = Date.parse('2026-12-03T18:00:00Z');
  const off = await run(s, argv, { nowMs, config: { timezone: 'America/Los_Angeles', switches: { outreach: 'drafts' } } });
  assert.deepEqual(outreachItems(s.data), []);
  assert.equal(store().interviews[0].interviewers[0].intro, 'none');
  const drafts = readdirSync(join(s.data, 'drafts', 'after-apply'));
  assert.ok(drafts.includes('2026-12-03-northwind-robotics-intro-ana-ruiz.md'), drafts.join(', '));
  assert.ok(off.lines.some((l) => /outreach is drafts/.test(l)), off.lines.join('\n'));
  await run(s, argv, { nowMs, config: { timezone: 'America/Los_Angeles' } });
  assert.deepEqual(outreachItems(s.data).map((i) => [i.action, i.target, i.expires]), [['intro', 'Ana Ruiz', '2026-12-09T18:00:00.000Z']]);
  assert.equal(store().interviews[0].interviewers[0].intro, 'queued');
});

test('M-003 fix S8 the interviewer upsert keeps an existing contact type and role', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.data, 'contacts.tsv'), 'date\tcompany\tname\tstage\ttype\trole\n2026-11-01\tNorthwind Robotics\tAna Ruiz\tasked\trecruiter\tRecruiter\n');
  await run(s, ['interview', '--company', 'Northwind Robotics', '--at', '2026-12-09T10:00', '--interviewer', 'Ana Ruiz:Engineering Manager']);
  const rows = readFileSync(join(s.data, 'contacts.tsv'), 'utf8').trim().split('\n');
  assert.deepEqual(rows.slice(1), ['2026-11-01\tNorthwind Robotics\tAna Ruiz\tasked\trecruiter\tRecruiter']);
});

test('M-003 fix S2 a thank-you mail-send recorded (gmail.send on its interviewer item) drops out of due today', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.data, 'applications.md'), APPS.replace('| Applied | no | none | |\n| 2 |', '| Interview | no | none | |\n| 2 |'));
  writeFileSync(join(s.data, 'contacts.tsv'), 'date\tcompany\tname\tstage\temail\n2026-11-01\tNorthwind Robotics\tAna Ruiz\taccepted\tana.ruiz@example.com\n');
  await run(s, ['interview', '--company', 'Northwind Robotics', '--at', '2026-12-09T10:00', '--interviewer', 'Ana Ruiz'], { nowMs: Date.parse('2026-12-03T18:00:00Z') });
  await run(s, ['interviewed', '--company', 'Northwind Robotics', '--date', '2026-12-09', '--note', 'Ana Ruiz: thanks for the firmware tour'], { nowMs: Date.parse('2026-12-09T23:00:00Z') });
  const before = await run(s, ['due'], { nowMs: Date.parse('2026-12-10T16:00:00Z') });
  assert.ok(before.lines.some((l) => /^today: thank-you Northwind Robotics to Ana Ruiz/.test(l)), before.lines.join('\n'));
  const id = listBatches(s.data).find((b) => readBatch(s.data, b).items.some((i) => i.action === 'thanks'));
  const n = readBatch(s.data, id).items.findIndex((i) => i.action === 'thanks') + 1;
  writeFileSync(join(s.data, 'action-log.tsv'), `ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail\n2026-12-10T17:00:00.000Z\t2026-12-10\ts1\tgmail.send\tAna Ruiz\tNorthwind Robotics\t\temail=ana.ruiz@example.com;batch=${id};item=${n}\n`);
  const after = await run(s, ['due'], { nowMs: Date.parse('2026-12-10T18:00:00Z') });
  assert.ok(!after.lines.some((l) => /^today: thank-you/.test(l)), after.lines.join('\n'));
  const stored = JSON.parse(readFileSync(join(s.data, 'after-apply.json'), 'utf8'));
  assert.equal(stored.interviews[0].interviewers[0].thanks, 'sent');
});

test('M-003 fix S3 due prunes pending.json of events that no longer apply and lists added ones to remove', async (t) => {
  const s = setup(t);
  const tracker = (status) => writeFileSync(join(s.data, 'applications.md'), `${APPS.trimEnd()}\n| 4 | 2026-11-30 | Tailspin Toys | Data Intern | 4.1/5 | ${status} | no | none | closes=2026-12-15 |\n| 5 | 2026-11-30 | Litware | QA Intern | 3.8/5 | Evaluated | no | none | closes=2026-12-16 |\n`);
  tracker('Evaluated');
  await run(s, ['due']);
  const pending = () => JSON.parse(readFileSync(join(s.data, 'calendar', 'pending.json'), 'utf8')).map((e) => e.iCalUID).sort();
  assert.deepEqual(pending(), [uid('closing-litware.qa-intern-2026-12-16'), uid('closing-tailspin-toys.data-intern-2026-12-15')]);
  await run(s, ['calendar', '--mark-added', uid('closing-litware.qa-intern-2026-12-16')]);
  // Both rows are applied to now: the unadded closing leaves pending.json, the added one is listed for removal.
  writeFileSync(join(s.data, 'applications.md'), `${APPS.trimEnd()}\n| 4 | 2026-11-30 | Tailspin Toys | Data Intern | 4.1/5 | Applied | no | none | closes=2026-12-15 |\n| 5 | 2026-11-30 | Litware | QA Intern | 3.8/5 | Applied | no | none | closes=2026-12-16 |\n`);
  const r = await run(s, ['due']);
  assert.deepEqual(pending(), []);
  assert.deepEqual(JSON.parse(readFileSync(join(s.data, 'calendar', 'remove.json'), 'utf8')), [uid('closing-litware.qa-intern-2026-12-16')]);
  assert.ok(r.lines.some((l) => /1 added event\(s\) no longer apply; delete them by iCalUID/.test(l)), r.lines.join('\n'));
  const cleared = await run(s, ['calendar', '--mark-removed', uid('closing-litware.qa-intern-2026-12-16')]);
  assert.match(cleared.lines.at(-1), /1 marked removed, 0 left to remove/);
  assert.deepEqual(JSON.parse(readFileSync(join(s.data, 'calendar', 'added.json'), 'utf8')), {});
});

// ---- M-003 re-review fixes ----

// One run with the clock and --today on the same local day (America/Los_Angeles).
const runAt = async (s, argv, nowIso, deps = {}) => {
  const lines = [];
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date(nowIso));
  const code = await main([...argv, '--root', s.root, '--data-dir', s.data, '--today', today], { say: (l) => lines.push(String(l)), nowMs: Date.parse(nowIso), ...deps });
  return { code, lines };
};
const calJson = (s, f, fallback) => (existsSync(join(s.data, 'calendar', f)) ? JSON.parse(readFileSync(join(s.data, 'calendar', f), 'utf8')) : fallback);
const asInterview = () => APPS.replace('| Applied | no | none | |\n| 2 |', '| Interview | no | none | |\n| 2 |');

test('M-003 re-review R1 an interview added to the calendar and then held is never listed for removal; added.json keeps the local day', async (t) => {
  for (const [at, heldIso, dueIsos] of [['2026-12-09T17:00', '2026-12-09T23:00:00Z', ['2026-12-10T16:00:00Z']], ['2026-12-09T10:00', '2026-12-09T20:00:00Z', ['2026-12-09T22:00:00Z', '2026-12-10T16:00:00Z']]]) {
    const s = setup(t);
    writeFileSync(join(s.data, 'applications.md'), asInterview());
    await runAt(s, ['interview', '--company', 'Northwind Robotics', '--at', at], '2026-12-03T18:00:00Z');
    const id = uid('interview.northwind-robotics.software-engineer-intern');
    await runAt(s, ['calendar', '--mark-added', id], '2026-12-03T18:05:00Z');
    assert.equal(calJson(s, 'added.json', {})[id].split('|')[1], '2026-12-09', 'the local day, not the UTC day');
    await runAt(s, ['interviewed', '--company', 'Northwind Robotics', '--date', '2026-12-09'], heldIso);
    for (const iso of dueIsos) {
      const r = await runAt(s, ['due'], iso);
      assert.deepEqual(calJson(s, 'remove.json', []), [], `${at} due at ${iso}: ${r.lines.join(' | ')}`);
    }
    assert.equal(calJson(s, 'added.json', {})[id], undefined, 'an event that has ended leaves added.json');
  }
});

test('M-003 re-review nit N4 a remove.json entry stays until it is marked removed or its event ends, then leaves added.json too', async (t) => {
  const s = setup(t);
  const tracker = (status) => writeFileSync(join(s.data, 'applications.md'), `${APPS.trimEnd()}\n| 4 | 2026-11-30 | Tailspin Toys | Data Intern | 4.1/5 | ${status} | no | none | closes=2026-12-15 |\n`);
  tracker('Evaluated');
  await runAt(s, ['due'], '2026-12-10T16:00:00Z');
  const id = uid('closing-tailspin-toys.data-intern-2026-12-15');
  await runAt(s, ['calendar', '--mark-added', id], '2026-12-10T16:05:00Z');
  tracker('Applied');
  for (const iso of ['2026-12-11T16:00:00Z', '2026-12-14T16:00:00Z']) {
    await runAt(s, ['due'], iso);
    assert.deepEqual(calJson(s, 'remove.json', []), [id], iso);
  }
  // T2: on its own day the event has started, so it is no longer listed; it leaves added.json once it has ended.
  await runAt(s, ['due'], '2026-12-15T20:00:00Z');
  assert.deepEqual(calJson(s, 'remove.json', []), []);
  assert.ok(calJson(s, 'added.json', {})[id]);
  await runAt(s, ['due'], '2026-12-16T16:00:00Z');
  assert.deepEqual(calJson(s, 'remove.json', []), []);
  assert.deepEqual(calJson(s, 'added.json', {}), {});
});

test('M-003 re-review R2 and R3 a moved round queues a fresh intro; a later round queues a thank-you to a person thanked in an earlier round', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.data, 'applications.md'), asInterview());
  writeFileSync(join(s.data, 'contacts.tsv'), 'date\tcompany\tname\tstage\temail\n2026-11-01\tNorthwind Robotics\tAna Ruiz\taccepted\tana.ruiz@example.com\n');
  const iv = ['interview', '--company', 'Northwind Robotics', '--interviewer', 'Ana Ruiz'];
  await runAt(s, [...iv, '--at', '2026-12-09T10:00'], '2026-12-03T18:00:00Z');
  await runAt(s, [...iv, '--at', '2026-12-07T15:00'], '2026-12-04T18:00:00Z');
  const intros = outreachItems(s.data).filter((i) => i.action === 'intro');
  assert.deepEqual(intros.map((i) => i.expires), ['2026-12-09T18:00:00.000Z', '2026-12-07T23:00:00.000Z']);
  assert.match(intros[1].message, /Monday, December 7/);
  await runAt(s, ['interviewed', '--company', 'Northwind Robotics', '--date', '2026-12-07'], '2026-12-07T23:30:00Z');
  const id = listBatches(s.data).find((b) => readBatch(s.data, b).items.some((i) => i.action === 'thanks'));
  const n = readBatch(s.data, id).items.findIndex((i) => i.action === 'thanks') + 1;
  writeFileSync(join(s.data, 'action-log.tsv'), `ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail\n2026-12-08T17:00:00.000Z\t2026-12-08\ts1\tgmail.send\tAna Ruiz\tNorthwind Robotics\t\temail=ana.ruiz@example.com;batch=${id};item=${n}\n`);
  await runAt(s, ['due'], '2026-12-08T18:00:00Z');
  await runAt(s, [...iv, '--at', '2026-12-16T10:00'], '2026-12-10T18:00:00Z');
  const r = await runAt(s, ['interviewed', '--company', 'Northwind Robotics', '--date', '2026-12-16'], '2026-12-16T20:00:00Z');
  assert.deepEqual(outreachItems(s.data).filter((i) => i.action === 'thanks').map((i) => [i.target, i.round]), [['Ana Ruiz', '2026-12-07'], ['Ana Ruiz', '2026-12-16']]);
  assert.ok(r.lines.some((l) => /1 thank-you\(s\) drafted/.test(l)), r.lines.join('\n'));
  const due = await runAt(s, ['due'], '2026-12-17T16:00:00Z');
  assert.ok(due.lines.some((l) => /^today: thank-you Northwind Robotics to Ana Ruiz/.test(l)), due.lines.join('\n'));
});

test('M-003 re-review nit N5 an unchanged intro draft is written once, not again every day it waits', async (t) => {
  const s = setup(t);
  const argv = ['interview', '--company', 'Northwind Robotics', '--at', '2026-12-09T10:00', '--interviewer', 'Ana Ruiz'];
  const config = { timezone: 'America/Los_Angeles', switches: { outreach: 'drafts' } };
  for (const iso of ['2026-12-03T18:00:00Z', '2026-12-04T18:00:00Z', '2026-12-05T18:00:00Z']) await runAt(s, argv, iso, { config });
  assert.deepEqual(readdirSync(join(s.data, 'drafts', 'after-apply')).filter((f) => /-intro-/.test(f)), ['2026-12-03-northwind-robotics-intro-ana-ruiz.md']);
});

// ---- M-003 third review ----

test('M-003 third review T2 an interview recorded as held before its booked end is not listed for removal', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.data, 'applications.md'), asInterview());
  await runAt(s, ['interview', '--company', 'Northwind Robotics', '--at', '2026-12-09T10:00'], '2026-12-03T18:00:00Z');
  const id = uid('interview.northwind-robotics.software-engineer-intern');
  await runAt(s, ['calendar', '--mark-added', id], '2026-12-03T18:05:00Z');
  await runAt(s, ['interviewed', '--company', 'Northwind Robotics', '--date', '2026-12-09'], '2026-12-09T18:30:00Z');
  await runAt(s, ['due'], '2026-12-09T18:35:00Z');
  assert.deepEqual(calJson(s, 'remove.json', []), []);
});

test('M-003 third review T4 an ended event still emitted stays marked added and is not offered again', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.data, 'applications.md'), asInterview());
  await runAt(s, ['interview', '--company', 'Northwind Robotics', '--at', '2026-12-09T10:00'], '2026-12-03T18:00:00Z');
  const id = uid('interview.northwind-robotics.software-engineer-intern');
  await runAt(s, ['calendar', '--mark-added', id], '2026-12-03T18:05:00Z');
  for (const iso of ['2026-12-09T19:00:00Z', '2026-12-09T21:00:00Z']) {
    const r = await runAt(s, ['due'], iso);
    assert.ok(!calJson(s, 'pending.json', []).some((e) => e.iCalUID === id), `${iso}: ${r.lines.join(' | ')}`);
    assert.ok(calJson(s, 'added.json', {})[id], iso);
  }
});

test('M-003 third review T3 a person met again in a later round gets no second connect request', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.data, 'applications.md'), asInterview());
  writeFileSync(join(s.data, 'contacts.tsv'), 'date\tcompany\tname\tstage\temail\n2026-11-01\tNorthwind Robotics\tAna Ruiz\taccepted\tana.ruiz@example.com\n');
  const iv = ['interview', '--company', 'Northwind Robotics', '--interviewer', 'Ana Ruiz'];
  await runAt(s, [...iv, '--at', '2026-12-09T10:00'], '2026-12-03T18:00:00Z');
  await runAt(s, ['interviewed', '--company', 'Northwind Robotics', '--date', '2026-12-09'], '2026-12-09T20:00:00Z');
  await runAt(s, [...iv, '--at', '2026-12-16T10:00'], '2026-12-10T18:00:00Z');
  await runAt(s, ['interviewed', '--company', 'Northwind Robotics', '--date', '2026-12-16'], '2026-12-16T20:00:00Z');
  const items = outreachItems(s.data);
  assert.deepEqual(items.filter((i) => i.action === 'connect').map((i) => i.target), ['Ana Ruiz']);
  assert.equal(items.filter((i) => i.action === 'thanks').length, 2, 'the thank-you is still once per round');
});

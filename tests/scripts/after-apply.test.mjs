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
  assert.ok(noLog.lines.some((l) => /^stale: Contoso Analytics, Analyst Intern looks stale .*proposed Discarded, not changed: no status history/.test(l)), noLog.lines.join('\n'));
  writeFileSync(join(s.data, 'status-log.tsv'), '2\t2026-09-01\tEvaluated\tApplied\tmanual\t\n');
  const due = await run(s, ['due'], { runner: async (argv, opts) => (calls.push({ argv, cwd: opts.cwd }), { code: 0 }) });
  assert.deepEqual(calls.map((c) => c.argv.slice(0, 3)), [['set-status.mjs', '2', 'Discarded']]);
  assert.equal(calls[0].cwd, s.root);
  assert.match(calls[0].argv.join(' '), /closed as stale: Applied for 93 days \(limit 45\); prior status Applied/);
  assert.ok(due.lines.includes('notice: #2 marked Discarded (stale)'), due.lines.join('\n'));
});

// after_apply.stale_max_per_run (re-review NIT): the schema accepts it, a set value is honoured, a negative one is refused.
test('after_apply.stale_max_per_run in student.yml loads and is honoured; a negative value is refused', async (t) => {
  const s = setup(t);
  writeFileSync(join(s.data, 'status-log.tsv'), '2\t2026-09-01\tEvaluated\tApplied\tmanual\t\n');
  writeFileSync(join(s.root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\nafter_apply:\n  stale_max_per_run: 0\n');
  const { loadStudentConfig } = await import('../../lib/config.mjs');
  assert.equal((await loadStudentConfig({ root: s.root })).after_apply.stale_max_per_run, 0);
  const due = await run(s, ['due'], { runner: async () => assert.fail('over the per-run limit nothing is closed') });
  assert.ok(due.lines.some((l) => /proposed Discarded, not changed: 1 rows look stale at once \(limit 0 a run\)/.test(l)), due.lines.join('\n'));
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

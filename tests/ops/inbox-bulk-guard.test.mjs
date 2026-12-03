// The October-style misread: a talent-community newsletter from the company's own domain with interview wording. The
// phrase rule reads it as an interview invite and the sender is the company, but bulk mail never changes a status: it
// stays a proposal even when the classifier agrees. A real invite from the same domain still sets Interview.
//
// Run:  node --test --test-concurrency=1 tests/ops/inbox-bulk-guard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideOutcome } from '../../lib/outcome-rules.mjs';
import { main } from '../../scripts/inbox.mjs';

const OWN = 'Northwind Robotics Careers <careers@northwindrobotics.example.com>';
const NEWSLETTER = 'Northwind Robotics Talent Community: we would like to invite you to an interview prep webinar. Tips to ace your interview inside. Unsubscribe | Manage preferences';
const INVITE = 'Hi Riley, we would like to invite you to an interview for the Software Engineer Intern role. What times work next week?';

test('decideOutcome: a newsletter with interview wording from the company domain is a proposal even when the agent agrees', async () => {
  const res = await decideOutcome({ from: OWN, subject: 'Your Northwind news', snippet: NEWSLETTER }, 'Northwind Robotics', { classify: async () => 'interview' });
  assert.equal(res.status, undefined);
  assert.equal(res.proposal, 'Interview');
  assert.equal(res.by, 'bulk');
  const real = await decideOutcome({ from: OWN, subject: 'Interview invitation', snippet: INVITE }, 'Northwind Robotics', { classify: async () => 'interview' });
  assert.equal(real.status, 'Interview');
});

test('inbox: the newsletter stays a proposal with no reply draft; the real invite sets Interview and drafts 3 slots', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'inbox-bulk-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\n');
  writeFileSync(join(root, 'data', 'applications.md'), ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', '| 1 | 2026-11-20 | Northwind Robotics | Software Engineer Intern | 4.2/5 | Applied | no | none | |', ''].join('\n'));
  const input = join(root, 'msgs.json');
  const run = async (snippet, id) => {
    writeFileSync(input, JSON.stringify([{ id, from: OWN, subject: 'Northwind Robotics', snippet, date: '2026-12-03T17:00:00.000Z' }]));
    const calls = [];
    const lines = [];
    await main(['--backend', 'connector', '--input', input, '--root', root, '--data-dir', join(root, 'data'), '--today', '2026-12-03', '--classify-outcomes'], { runner: async (argv) => (calls.push(argv), { code: 0 }), classify: async () => 'interview', out: (l) => lines.push(String(l)) });
    return { sets: calls.filter((c) => c[0] === 'set-status.mjs'), text: lines.join('\n') };
  };
  const bulk = await run(NEWSLETTER, 'n1');
  assert.deepEqual(bulk.sets, [], 'no status change from the newsletter');
  assert.match(bulk.text, /## Proposed status changes\n- n1 Northwind Robotics: asks for an interview; consider Interview/);
  assert.doesNotMatch(bulk.text, /reply drafted/, 'a newsletter gets no slot reply draft');
  const real = await run(INVITE, 'i1');
  assert.equal(real.sets.length, 1);
  assert.ok(real.sets[0].includes('Interview'));
  assert.match(real.text, /notice: Northwind Robotics: marked Interview/);
  assert.match(real.text, /- interview: Northwind Robotics reply drafted offering 3 slot/);
});

// SYNTHETIC FIXTURE: placeholder companies, example.com addresses and fake mail only.
// M-005 review r2 fixes: R2-S1 outcome mail takes the newest message's id, sender and date; R2-S2 relay-sent outcome mail
// naming a tracked company is a proposal with T7 on and no classifier; R2-S3 the same-URL guard keys postings with
// lib/url-key.mjs; R2-S4 the unread rest of the matching conversations is named in the digest; N-r2-1 pause and resume
// footers end with the two closing lines. No browser, model, network, Gmail or launchctl is reached: the Gmail read is a
// fake read runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { resolvePaths } from '../../lib/paths.mjs';
import { autopilot, linkKey, readOutcomeMail } from '../../scripts/autopilot.mjs';
import { main as inboxMain } from '../../scripts/inbox.mjs';
import { pauseCommand } from '../../scripts/schedule.mjs';
import { makeRoot, TODAY } from '../helpers/script-harness.mjs';

const BASE = 'daily_target: 5\nscore_floor: 3.0\nchrome_in_schedule: yes\n';
const GMAIL_PASS = { result: 'pass', tasks: { gmail: { result: 'pass' } } };
const scriptOf = (args) => basename(String(args?.[0] ?? ''));
const REGRET = 'We regret to inform you that we decided to move forward with other candidates.';
const addr = (local, host) => [local, host].join('@');
const OWN = addr('recruiting', 'northwindrobotics.example.com');

test('R2-S3 query ids keep postings apart; a tracking parameter does not', () => {
  const base = 'https://boards.example.com/fake/jobs';
  assert.notEqual(linkKey(`${base}?gh_jid=4001`), linkKey(`${base}?gh_jid=4002`));
  assert.equal(linkKey(`${base}?gh_jid=4001`), linkKey(`${base}?gh_jid=4001&utm_source=feed`));
  assert.equal(linkKey('not a url '), 'not a url');
});

test('R2-S1 the newest message gives the id, sender and date, so a seen receipt never hides the reply', async () => {
  const r = makeRoot({ config: 'presets: []\n' });
  try {
    // The Gmail read returns each conversation's newest message; the student's own earlier message is not it.
    const readGmail = async () => ({ ok: true, threads: 1, messages: [{ id: 'bbb2', from: OWN, subject: 'Update on your application', text: REGRET, date: 'Mon, Oct 26, 2026, 9:14 AM' }] });
    const { mails } = await readOutcomeMail({ paths: { root: r.root, dataDir: r.data }, query: 'q', date: TODAY, deps: { readGmail } });
    assert.equal(mails.length, 1);
    assert.equal(mails[0].id, 'id-bbb2');
    assert.equal(mails[0].from, OWN);
    assert.ok(mails[0].snippet.includes('regret'));
    assert.ok(String(mails[0].date).startsWith('2026-10-26'), `the mail keeps its own date: ${mails[0].date}`);
    r.write('data/applications.md', ['# Applications', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', '| 1 | 2026-10-10 | Northwind Robotics | Data Intern | 4.2/5 | Applied | no | none | |', ''].join('\n'));
    r.write('data/.student-inbox-seen', 'id-aaa1\n');
    r.write('data/m.json', JSON.stringify(mails));
    const calls = [];
    await inboxMain(['--backend', 'connector', '--input', r.file('data/m.json'), '--root', r.root, '--data-dir', r.data, '--today', TODAY], {
      runner: async (a) => (calls.push(a.join(' ')), { code: 0, stdout: '' }),
      t7On: false,
      classify: async () => 'rejection',
      out: () => {},
    });
    assert.deepEqual(calls.filter((c) => c.startsWith('set-status')), ['set-status.mjs --row 1 Rejected --note prior status Applied; from mail id-bbb2']);
  } finally {
    r.cleanup();
  }
});

test('R2-S2 with T7 on and no classifier, a relay-sent rejection naming the tracked company is one proposal line', async () => {
  const r = makeRoot({ config: 'presets: []\n' });
  try {
    r.write('data/applications.md', ['# Applications', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', '| 1 | 2026-10-10 | Northwind Robotics | Data Intern | 4.2/5 | Applied | no | none | |', ''].join('\n'));
    r.write('data/m.json', JSON.stringify([{ id: 'id-r1', from: addr('no-reply', 'greenhouse-mail.io'), subject: 'Northwind Robotics: update on your application', snippet: REGRET, date: '2026-10-26T15:00:00.000Z' }]));
    const calls = [];
    const lines = [];
    await inboxMain(['--backend', 'connector', '--input', r.file('data/m.json'), '--root', r.root, '--data-dir', r.data, '--today', TODAY], {
      runner: async (a) => (calls.push(a.join(' ')), { code: 0, stdout: '' }),
      t7On: true,
      out: (l) => lines.push(String(l)),
    });
    assert.deepEqual(calls.filter((c) => c.startsWith('set-status')), []);
    assert.equal(lines.filter((l) => /^- id-r1 Northwind Robotics: /.test(l)).length, 1, lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('R2-S4 the digest names the matching conversations left unread', async () => {
  const r = makeRoot({ config: BASE });
  try {
    const runner = (cmd, args) => (scriptOf(args) === 'inbox.mjs' ? 'inbox: 1 read, 1 proposal(s), 0 set\n' : scriptOf(args) === 'rank-queue.mjs' ? '[]' : '');
    const mails = [{ id: 'id-x1', from: OWN, subject: 'Fake Co interview', snippet: 'Next steps' }];
    const res = await autopilot({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: TODAY, deps: { runner, probe: GMAIL_PASS, out: () => {}, readOutcomeMail: async () => ({ mails, more: 3 }) } });
    assert.ok(res.lines.includes('outcome mail: 3 more matching conversation(s) not read yet; the next scheduled run reads them'), res.lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('N-r2-1 pause and resume footers end with the two closing lines', () => {
  const r = makeRoot();
  try {
    for (const [cmd, opts] of [['pause', {}], ['resume', { installed: () => false }], ['resume', { installed: () => true }]]) {
      const said = [];
      pauseCommand(cmd, r.data, { ...opts, say: (l) => said.push(l) });
      assert.deepEqual(said.slice(-2), ['You can always ask me for more.', 'Just ask and approve.'], `${cmd}: ${said.join(' / ')}`);
    }
  } finally {
    r.cleanup();
  }
});

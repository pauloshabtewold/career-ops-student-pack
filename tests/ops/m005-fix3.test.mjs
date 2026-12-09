// SYNTHETIC FIXTURE: placeholder companies, example.com addresses and fake mail only.
// M-005 review r3 fix R3-M1: the outcome search excludes no phrase, so a rejection that opens "Thank you for applying" is
// read and reaches set-status. The Gmail read is a fake read runner; no browser, model, network or Gmail is reached.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OUTCOME_QUERY, readOutcomeMail } from '../../scripts/autopilot.mjs';
import { main as inboxMain } from '../../scripts/inbox.mjs';
import { makeRoot, TODAY } from '../helpers/script-harness.mjs';

const addr = (local, host) => [local, host].join('@');

test('R3-M1 the outcome search excludes no phrase, and a rejection opening "Thank you for applying" reaches set-status', async () => {
  assert.ok(!/(^|\s)-"/.test(OUTCOME_QUERY) && !/(^|\s)-\w/.test(OUTCOME_QUERY), OUTCOME_QUERY);
  const r = makeRoot({ config: 'presets: []\n' });
  try {
    const text = 'Thank you for applying to the Data Analyst role. After careful review we have decided to move forward with other candidates. We wish you the best.';
    const readGmail = async () => ({ ok: true, threads: 1, messages: [{ id: 'rej9', from: addr('recruiting', 'northwindrobotics.example.com'), subject: 'Your application', text }] });
    const { mails } = await readOutcomeMail({ paths: { root: r.root, dataDir: r.data }, query: OUTCOME_QUERY, date: TODAY, deps: { readGmail } });
    r.write('data/applications.md', ['# Applications', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', '| 1 | 2026-10-10 | Northwind Robotics | Data Analyst | 4.2/5 | Applied | no | none | |', ''].join('\n'));
    r.write('data/m.json', JSON.stringify(mails.map((m) => ({ date: '2026-10-26T15:00:00.000Z', ...m }))));
    const calls = [];
    await inboxMain(['--backend', 'connector', '--input', r.file('data/m.json'), '--root', r.root, '--data-dir', r.data, '--today', TODAY], {
      runner: async (a) => (calls.push(a.join(' ')), { code: 0, stdout: '' }),
      t7On: false,
      classify: async () => 'rejection',
      out: () => {},
    });
    assert.deepEqual(calls.filter((c) => c.startsWith('set-status')), ['set-status.mjs --row 1 Rejected --note prior status Applied; from mail id-rej9']);
  } finally {
    r.cleanup();
  }
});

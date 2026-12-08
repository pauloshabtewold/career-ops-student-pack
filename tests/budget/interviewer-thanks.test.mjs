// budget.mjs interviewer exemption (next plan M-003, PD-018): an approved item whose batch line carries interviewer=1 and
// whose target is an interviewer recorded for that company in data/after-apply.json skips contacts_per_company and the
// one-active-contact-per-company rule; the approval is still required, and interviewer=1 on anyone the store does not
// hold changes nothing. Every check runs through the CLI in a scratch pack pinned to local noon on DAY. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DAY, at, liRow, makePack, row, run, shiftDate } from '../helpers/budget-harness.mjs';
import { ACME, OB, approve, out } from '../helpers/outreach-harness.mjs';

const PANEL = ['Panel One', 'Panel Two', 'Panel Three'];
const ANA = 'Ana Ruiz';
const LI = 'Li Wei';
const ago = (days) => at(shiftDate(DAY, -days), 12, 0);
// Three people at the company already contacted, on LinkedIn and by email, all still active.
const HISTORY = PANEL.flatMap((name, i) => [
  liRow({ ts: ago(4 + i), action: 'linkedin.message', target: name, company: ACME }),
  row({ ts: ago(2 + i), action: 'gmail.send', target: name, company: ACME, detail: `email=p${i}@example.com;batch=2026-03-01-outreach-1;item=${i + 1}` }),
]);
const ITEMS = [
  { company: ACME, role: `${ANA} (thank-you)`, action: 'thanks', channel: 'email', target: ANA, to: 'ana.ruiz@example.com', subject: 'Thank you: interview at Acme Example', message: 'Hi Ana, thank you.', interviewer: 1 },
  { company: ACME, role: `${ANA} (connect)`, action: 'connect', channel: 'linkedin', target: ANA, message: '', interviewer: 1 },
  { company: ACME, role: `${LI} (thank-you)`, action: 'thanks', channel: 'email', target: LI, to: 'li.wei@example.com', subject: 'Thank you: interview at Acme Example', message: 'Hi Li, thank you.', interviewer: 1 },
  { company: ACME, role: `${LI} (connect)`, action: 'connect', channel: 'linkedin', target: LI, message: '', interviewer: 1 },
];
const STORE = { v: 1, oas: [], interviews: [{ key: 'acme-example.any', company: ACME, role: '', state: 'done', date: shiftDate(DAY, -1), interviewers: [{ name: ANA, role: 'Engineering Manager', intro: 'none', thanks: 'drafted', note: '' }] }], offers: [], rejections: [], asked: [] };

async function withPack({ approved = true, items = ITEMS, store = STORE } = {}, fn) {
  const p = await makePack({ rows: HISTORY });
  try {
    mkdirSync(join(p.dataDir, 'batches'), { recursive: true });
    writeFileSync(join(p.dataDir, 'batches', `${OB}.json`), JSON.stringify({ id: OB, date: DAY, kind: 'outreach', items, finishYourself: [], approved: null }));
    if (store) writeFileSync(join(p.dataDir, 'after-apply.json'), JSON.stringify(store));
    if (approved) approve(p, '1,2,3,4');
    return await fn(p);
  } finally {
    p.cleanup();
  }
}
const email = (p, target, to, n) => run(p, ['check', 'gmail.send', '--target', target, '--company', ACME, '--email', to, '--batch-id', OB, '--item', String(n), '--approval', 'send all']);
const connect = (p, target, n) => run(p, ['check', 'linkedin.connect', '--target', target, '--company', ACME, '--pending', '50', '--batch-id', OB, '--item', String(n), '--approval', 'send all']);

test('M-003-S4 a thank-you and a connect request to a fourth recorded interviewer pass with an unspent approval and are refused without one', async () => {
  await withPack({}, async (p) => {
    const thanks = email(p, ANA, 'ana.ruiz@example.com', 1);
    assert.equal(thanks.code, 0, `approved thank-you to the fourth person: ${out(thanks)}`);
    const req = connect(p, ANA, 2);
    assert.equal(req.code, 0, `approved connect to the fourth person: ${out(req)}`);
    // The pre-click row spends the item under the same exemption, and a spent item is refused afterwards.
    const pending = run(p, ['log', 'gmail.pending', '--target', ANA, '--company', ACME, '--email', 'ana.ruiz@example.com', '--batch-id', OB, '--item', '1', '--approval', 'send all']);
    assert.equal(pending.code, 0, `gmail.pending passes the same rules: ${out(pending)}`);
    const again = email(p, ANA, 'ana.ruiz@example.com', 1);
    assert.equal(again.code, 3, `a spent item is refused: ${out(again)}`);
  });
  await withPack({ approved: false }, async (p) => {
    const thanks = email(p, ANA, 'ana.ruiz@example.com', 1);
    assert.equal(thanks.code, 3, `no approval: ${out(thanks)}`);
    assert.match(out(thanks), /no unused logged approval/);
    assert.equal(connect(p, ANA, 2).code, 3, 'no approval: connect refused');
  });
});

test('M-003-S5 interviewer=1 on a target the after-apply store does not hold gets contacts_per_company and the one-active-contact rule', async () => {
  await withPack({}, async (p) => {
    const thanks = email(p, LI, 'li.wei@example.com', 3);
    assert.equal(thanks.code, 3, `an unrecorded person: ${out(thanks)}`);
    assert.match(out(thanks), /already has an active contact/);
    const req = connect(p, LI, 4);
    assert.equal(req.code, 3, `an unrecorded person: ${out(req)}`);
    assert.match(out(req), /targets contacted at Acme Example: 3 of 3 used/);
  });
  // The flag alone never opens the exemption: no store, or a store for another company, refuses the recorded name too.
  await withPack({ store: null }, async (p) => assert.equal(email(p, ANA, 'ana.ruiz@example.com', 1).code, 3));
  await withPack({ store: { ...STORE, interviews: [{ ...STORE.interviews[0], company: 'Globex Example' }] } }, async (p) => assert.equal(connect(p, ANA, 2).code, 3));
  // A recorded interviewer on an item without interviewer=1 gets the rules as well.
  await withPack({ items: ITEMS.map(({ interviewer, ...it }) => it) }, async (p) => assert.equal(email(p, ANA, 'ana.ruiz@example.com', 1).code, 3));
});

test('M-003 fix S7 an interviewer intro is refused once its expires time (the round start) has passed', async () => {
  const intro = (expires) => [{ company: ACME, role: `${ANA} (intro before the interview)`, action: 'intro', channel: 'linkedin', target: ANA, message: 'Hi Ana, I am looking forward to meeting you.', interviewer: 1, expires }];
  const message = (p) => run(p, ['check', 'linkedin.message', '--target', ANA, '--company', ACME, '--length', '44', '--batch-id', OB, '--item', '1', '--approval', 'send all']);
  await withPack({ items: intro(at(shiftDate(DAY, -1), 12, 0)) }, async (p) => {
    const late = message(p);
    assert.equal(late.code, 3, out(late));
    assert.match(out(late), /expired at .*; it no longer applies/);
  });
  await withPack({ items: intro(at(shiftDate(DAY, 1), 12, 0)) }, async (p) => {
    const early = message(p);
    assert.doesNotMatch(out(early), /expired/, out(early));
  });
});

test('M-003 re-review R2 an approved intro written for a round that has since moved is refused before its old expiry', async () => {
  const oldStart = at(shiftDate(DAY, 2), 12, 0);
  const intro = [{ company: ACME, role: `${ANA} (intro before the interview)`, action: 'intro', channel: 'linkedin', target: ANA, message: 'Hi Ana, I am looking forward to meeting you.', interviewer: 1, job: '', expires: oldStart, round: oldStart }];
  const store = (start) => ({ ...STORE, interviews: [{ ...STORE.interviews[0], state: 'scheduled', at: start, date: shiftDate(DAY, 1), interviewers: [{ name: ANA, role: '', intro: 'queued', thanks: 'none', note: '' }] }] });
  const message = (p) => run(p, ['check', 'linkedin.message', '--target', ANA, '--company', ACME, '--length', '44', '--batch-id', OB, '--item', '1', '--approval', 'send all']);
  await withPack({ items: intro, store: store(at(shiftDate(DAY, 1), 9, 0)) }, async (p) => {
    const moved = message(p);
    assert.equal(moved.code, 3, out(moved));
    assert.match(out(moved), /is an intro for the round at .*; the interview is now at .*, so it no longer applies/);
  });
  await withPack({ items: intro, store: store(oldStart) }, async (p) => {
    assert.doesNotMatch(out(message(p)), /no longer applies/);
  });
});

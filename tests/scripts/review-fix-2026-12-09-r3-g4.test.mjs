// Review fix 2026-12-09 round 3, group G4 (pack side): O-01 a sent referral-link email is not redrafted, L-2 planRound
// leaves out a contact budget.mjs would refuse (the hygiene rules, not only the send caps), O-06 an unconfirmed LinkedIn
// click counts as its send (parity with personal), and O-08 a LinkedIn reply from a name known at two companies is not
// guessed. Synthetic people, companies and mail only; nothing is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeBatches } from '../../lib/batch-file.mjs';
import { contactRecords, nextAction } from '../../lib/outreach-state.mjs';
import { planDay } from '../../scripts/outreach-day.mjs';
import { planRound } from '../../scripts/outreach-drafts.mjs';
import { main as replyWatchMain, matchContact } from '../../scripts/reply-watch.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readActionLog } from '../../lib/action-log.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { FOUND_FILE, FOUND_HEADER } from '../../scripts/outreach-day.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { makePack, readLog, run } from '../helpers/budget-harness.mjs';
import { A, ACME, EMAIL, OB, approve, contact, out, writeContacts } from '../helpers/outreach-harness.mjs';

// ---- O-01 ----

test('O-01 the gmail.pending and gmail.send of a referral-link item carry kind=referral-link, and planDay then drafts no second one', async () => {
  const p = await makePack();
  try {
    writeContacts(p.dataDir, []);
    writeBatches(p.dataDir, { date: OB.slice(0, 10), kind: 'outreach', items: [{ company: ACME, role: `${A} (referral-link, email to ${EMAIL[A]})`, score: null, preview: 'x', link: '', message: 'Hi, a synthetic referral-link note.', action: 'referral-link', channel: 'email', target: A, to: EMAIL[A], subject: 'Referral for job 4000123' }] });
    approve(p, '1');
    const ids = ['--target', A, '--company', ACME, '--email', EMAIL[A], '--batch-id', OB, '--item', '1', '--approval', 'send all'];
    for (const action of ['gmail.pending', 'gmail.send']) {
      const r = run(p, ['log', action, ...ids]);
      assert.equal(r.code, 0, `${action}: ${out(r)}`);
    }
    const rows = (await readLog(p)).filter((r) => r.action.startsWith('gmail.'));
    assert.deepEqual(rows.map((r) => [r.action, /(?:^|;)kind=referral-link(?:;|$)/.test(r.detail)]), [['gmail.pending', true], ['gmail.send', true]]);

    const recruiter = { company: ACME, name: A, headline: `University Recruiter at ${ACME}`, email: EMAIL[A], email_source: 'posting' };
    const app = { company: ACME, title: 'Software Engineer Intern', url: 'https://boards.greenhouse.io/acme/jobs/4000123', date: '2026-03-01' };
    const plan = (actionRows) => planDay({ queue: [], found: [recruiter], records: [], contactRows: [contact('2026-03-05', ACME, 'Ref Friend', 'referred')], actionRows, applied: new Map([['acme example', app]]), config: {}, nowMs: Date.parse('2026-03-10T15:00:00Z'), limits: { connect: 4, message: 10, email: 10 } });
    assert.deepEqual(plan([]).jobs.map((j) => j.kind), ['referral-link'], 'before the send the referral-link email is drafted');
    assert.deepEqual(plan(rows.slice(1)).jobs, [], 'after the logged send it is not drafted again');
    assert.deepEqual(plan(rows.slice(0, 1)).jobs, [], 'an unconfirmed pending click holds it too');
  } finally {
    p.cleanup();
  }
});

// ---- L-2 ----

test('L-2 planRound leaves out a contact budget.mjs would refuse on a hygiene rule, and defers one past a daily cap', () => {
  const today = '2026-03-10';
  const nowMs = Date.parse(`${today}T15:00:00Z`);
  const row = (date, action, target, company, detail = '') => ({ ts: `${date}T12:00:00.000Z`, date, action, target, company, detail, ms: Date.parse(`${date}T12:00:00Z`) });
  const actionRows = [row('2026-03-01', 'linkedin.connect', 'Dee Declined', 'Dco Example'), row('2026-03-02', 'linkedin.declined', 'Dee Declined', 'Dco Example'), row(today, 'gmail.send', 'Old Mail', 'Mco Example', 'email=old@example.com')];
  const plan = planRound({
    due: [
      { name: 'Dee Declined', company: 'Dco Example', action: 'warm-opener' },
      { name: 'Wren Opener', company: 'Wco Example', action: 'warm-opener' },
      { name: 'Eve Email', company: 'Eco Example', action: 'warm-opener', channel: 'email', email: 'eve@example.com' },
    ],
    actionRows,
    config: { timezone: 'America/Chicago', limits: { email_per_day: 1 } },
    today,
    nowMs,
  });
  assert.deepEqual(plan.due.map((d) => d.name), ['Wren Opener']);
  assert.equal(plan.refused, 1, 'the declined contact is left out');
  assert.equal(plan.deferred, 1, 'the email past the daily email cap waits for a later day');
});

// ---- O-06 (parity) ----

test('O-06 contactRecords counts an unconfirmed linkedin.pending as the send it stands for, once', () => {
  const ms = (d) => Date.parse(`2026-11-${d}T15:00:00Z`);
  const r = (d, action, detail = '') => ({ ts: new Date(ms(d)).toISOString(), date: `2026-11-${d}`, action, target: 'Pat Sample', company: 'Pco Example', detail, ms: ms(d) });
  const nowMs = ms('21');
  const base = [r('10', 'linkedin.connect'), r('11', 'linkedin.accept')];
  const pending = r('12', 'linkedin.pending', 'batch=b1;item=1;kind=linkedin.message');
  const next = (rows) => nextAction(contactRecords([], rows, nowMs)[0], { nowMs, openPostings: new Set() }).action;
  assert.equal(next(base), 'warm-opener');
  assert.notEqual(next([...base, pending]), 'warm-opener', 'no second opener after the unconfirmed one');
  assert.equal(contactRecords([], [...base, pending, r('12', 'linkedin.message', 'batch=b1;item=1')], nowMs)[0].messages.length, 1, 'the confirming send is not counted twice');
});

// ---- O-08 ----

test('O-08 a LinkedIn reply from a name known at two companies is not matched to either', () => {
  const actionRows = [
    { action: 'linkedin.connect', target: 'Ann Lee', company: 'Acme Example' },
    { action: 'linkedin.message', target: 'Ann Lee', company: 'Globex Example' },
  ];
  const m = { channel: 'linkedin', from: 'Ann Lee', text: 'Thanks for reaching out.' };
  assert.deepEqual(matchContact(m, { actionRows }), { name: 'Ann Lee', ambiguous: ['Acme Example', 'Globex Example'] });
  assert.equal(matchContact(m, { actionRows: actionRows.slice(1) }).company, 'Globex Example', 'one company: matched');
  assert.equal(matchContact(m, { actionRows: actionRows.slice(1), found: [{ name: 'Ann Lee', company: 'Globex Example Inc.' }] }).company, 'Globex Example', 'the same company spelled two ways is one');
});

test('O-08 M-1 a namesake found by search but never written to does not hide the reply of the contact who was messaged', () => {
  const actionRows = [{ action: 'linkedin.message', target: 'Ann Lee', company: 'Acme Example' }];
  const found = [{ name: 'Ann Lee', company: 'Globex Example', headline: 'Engineer at Globex Example' }, { name: 'Ann Lee', company: 'Acme Example', headline: 'Recruiter at Acme Example' }];
  const m = { channel: 'linkedin', from: 'Ann Lee', text: 'Please stop messaging me.' };
  const who = matchContact(m, { actionRows, found });
  assert.equal(who.ambiguous, undefined);
  assert.equal(who.company, 'Acme Example');
  assert.equal(who.headline, 'Recruiter at Acme Example', 'the headline of the matched company, not the namesake');
  assert.deepEqual(matchContact(m, { actionRows: [], found }).ambiguous, ['Globex Example', 'Acme Example'], 'with no send, two found companies are still not guessed');
  assert.equal(matchContact(m, { actionRows: [{ action: 'linkedin.pending', target: 'Ann Lee', company: 'Acme Example', detail: 'kind=linkedin.message' }], found }).company, 'Acme Example', 'an unconfirmed click counts as the send');
});

test('O-08 M-1 a stop request is logged as declined despite a found-only namesake, and a still-ambiguous reply stays unread for the next read', async () => {
  const LOG_HEADER = ['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'];
  const r = makeRoot();
  try {
    r.write('cv.md', '# Sam Placeholder\n\n- Built a Python service\n');
    const sent = (company) => ({ ts: '2026-11-20T15:00:00Z', date: '2026-11-20', session: 's', action: 'linkedin.message', target: 'Ann Lee', company, approval: 'send all', detail: 'batch=b0;item=1' });
    const log = join(r.data, 'action-log.tsv');
    writeFileSync(join(r.data, FOUND_FILE), serializeTsv(FOUND_HEADER, [{ found: '2026-11-19', company: 'Globex Example', name: 'Ann Lee', headline: 'Engineer at Globex Example' }]));
    const poll = async (id) => {
      const input = join(r.root, `${id}.json`);
      writeFileSync(input, JSON.stringify([{ id, ts: '2026-12-03T14:00:00Z', channel: 'linkedin', from: 'Ann Lee', subject: '', text: 'Please stop messaging me.' }]));
      const lines = [];
      const code = await replyWatchMain(['poll', '--input', input, '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], { say: (l) => lines.push(String(l)), nowFn: () => new Date('2026-12-03T15:00:00Z'), headless: async () => assert.fail('no drafting call') });
      return { code, out: lines.join('\n') };
    };
    writeFileSync(log, serializeTsv(LOG_HEADER, [sent('Acme Example')]));
    const one = await poll('li-1');
    assert.equal(one.code, 0, one.out);
    assert.ok((await readActionLog(log)).some((x) => x.action === 'linkedin.declined' && x.target === 'Ann Lee' && x.company === 'Acme Example'), one.out);
    writeFileSync(log, serializeTsv(LOG_HEADER, [sent('Acme Example'), sent('Globex Example')]));
    for (let i = 0; i < 2; i++) {
      const res = await poll('li-2');
      assert.match(res.out, /Ann Lee: that name was written to at .* stays unread/, `read ${i + 1}`);
    }
    assert.ok(!(await readActionLog(log)).some((x) => x.action === 'linkedin.reply' || x.action === 'linkedin.declined'), 'nothing is guessed for either company');
  } finally {
    r.cleanup();
  }
});

test('S-3 parity: an unconfirmed linkedin.pending message takes its message room in planRound, once', () => {
  const today = '2026-03-10';
  const nowMs = Date.parse(`${today}T15:00:00Z`);
  const at = (action, item, detail = '') => ({ ts: `${today}T12:00:00.000Z`, date: today, action, target: `Sent Person${item}`, company: `Sco${item} Example`, detail: `batch=b1;item=${item}${detail}`, ms: Date.parse(`${today}T12:00:00Z`) });
  const logged = [at('linkedin.message', 1), at('linkedin.message', 2)];
  const openers = Array.from({ length: 3 }, (_, i) => ({ name: `Wren Opener${i}`, company: `Wco${i} Example`, action: 'warm-opener' }));
  const plan = (actionRows) => planRound({ due: openers, actionRows, config: { timezone: 'America/Chicago', limits: { message_per_day: 4 } }, today, nowMs });
  assert.equal(plan(logged).due.length, 2);
  const pending = at('linkedin.pending', 3, ';kind=linkedin.message');
  assert.equal(plan([...logged, pending]).due.length, 1, 'the click may have gone out');
  assert.equal(plan([...logged, pending, at('linkedin.message', 3)]).due.length, 1, 'its confirming send is not counted twice');
});

test('S-2 a paused LinkedIn guard defers due LinkedIn contacts instead of counting them refused', () => {
  const today = '2026-03-10';
  const nowMs = Date.parse(`${today}T15:00:00Z`);
  const guard = { ts: `${today}T10:00:00.000Z`, date: today, action: 'linkedin.guard', target: '', company: '', detail: 'state=logged-out', ms: Date.parse(`${today}T10:00:00Z`) };
  const plan = planRound({ due: [{ name: 'Wren Opener', company: 'Wco Example', action: 'warm-opener' }], actionRows: [guard], config: { timezone: 'America/Chicago' }, today, nowMs });
  assert.deepEqual(plan.due, [], 'nothing is drafted while the guard is paused');
  assert.equal(plan.deferred, 1);
  assert.equal(plan.refused, 0);
});

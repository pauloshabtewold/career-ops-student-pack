// Phase 4 outreach rules in scripts/budget.mjs: the LinkedIn guard stops or pauses every LinkedIn action, automated
// LinkedIn reads need the risk acknowledgement and keep their own hourly limits (a wait, never a refusal), the daily
// email limit of 10, one active contact per company per channel, and an approved item scheduled for later waits.
// Synthetic people and companies only.
//
// Run:  node --test tests/budget/outreach-p4.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CEILINGS, evaluate, evaluateCheck } from '../../scripts/budget.mjs';
import { DAY, at, baseConfig, liRow, many, row } from '../helpers/budget-harness.mjs';

const NOW = at(DAY, 15, 0);
const ACKED = baseConfig({ outreach: { linkedin_risk_ack: '2026-12-07' } });
const ev = (action, { args = {}, history = [], config = ACKED, now = NOW } = {}) => evaluate({ action, args, history, config, session: 's1', now });
const guard = (state, h = 10) => row({ ts: at(DAY, h, 0), action: 'linkedin.guard', detail: `state=${state}` });

test('the new ceilings tighten down: 10 emails a day, 3 contact searches and 2 inbox reads an hour', () => {
  assert.deepEqual({ ...CEILINGS.email_per_day }, { value: 10, unit: 'count', tighten: 'down', period: 'day' });
  assert.equal(CEILINGS.linkedin_contact_search_per_hour.value, 3);
  assert.equal(CEILINGS.linkedin_inbox_read_per_hour.value, 2);
});

test('a checkpoint, captcha or restricted page stops every LinkedIn action until a clear; other kinds go on', () => {
  for (const state of ['checkpoint', 'captcha', 'restricted']) {
    const history = [guard(state)];
    for (const action of ['linkedin.contact_search', 'linkedin.inbox_read', 'linkedin.fresh_search', 'linkedin.profile_view']) {
      const res = ev(action, { args: { target: 'ex' }, history });
      assert.equal(res.status, 'refused', `${state} ${action}`);
      assert.match(res.reason, new RegExp(`${state} page`));
      assert.equal(res.unlogged, true, 'the guard row is the record; no refusal row');
    }
    assert.equal(ev('linkedin.profile_view', { args: { target: 'ex' }, history: [...history, guard('ok', 11)] }).status, 'refused', 'a signed-in read does not lift a stop');
    assert.equal(ev('linkedin.profile_view', { args: { target: 'ex' }, history: [...history, row({ ts: at(DAY, 12, 0), action: 'linkedin.guard_clear' })] }).status, 'ok');
  }
});

test('signed out pauses LinkedIn actions; a signed-in read resumes them', () => {
  const paused = [guard('logged-out')];
  assert.match(ev('linkedin.profile_view', { args: { target: 'ex' }, history: paused }).reason, /paused/);
  assert.equal(ev('linkedin.profile_view', { args: { target: 'ex' }, history: [...paused, guard('ok', 11)] }).status, 'ok');
});

test('contact search and inbox reads need the one-time risk acknowledgement', () => {
  const plain = baseConfig();
  for (const action of ['linkedin.contact_search', 'linkedin.inbox_read']) {
    const res = ev(action, { config: plain });
    assert.equal(res.status, 'refused', action);
    assert.match(res.reason, /risk notice not acknowledged/);
    assert.equal(ev(action).status, 'ok', `${action} after the ack`);
  }
});

test('hourly read limits wait for the hour to free up instead of refusing', () => {
  const searches = many(3, (i) => liRow({ ts: at(DAY, 14, 10 + i * 5), action: 'linkedin.contact_search' }));
  const res = ev('linkedin.contact_search', { history: searches });
  assert.equal(res.status, 'wait');
  assert.equal(res.earliest, new Date(at(DAY, 15, 10).getTime()).toISOString());
  assert.equal(ev('linkedin.contact_search', { history: searches.slice(1) }).status, 'ok');
  const reads = many(2, (i) => liRow({ ts: at(DAY, 14, 30 + i * 10), action: 'linkedin.inbox_read' }));
  assert.equal(ev('linkedin.inbox_read', { history: reads }).status, 'wait');
  assert.equal(ev('linkedin.inbox_read', { history: reads, now: at(DAY, 15, 31) }).status, 'ok');
});

test('the tenth email of the day is the last; the eleventh is refused', () => {
  const sent = (n) => many(n, (i) => row({ ts: at(DAY, 9, i), action: 'gmail.send', target: `ex-${i}`, company: `Example ${i}`, detail: `email=ex${i}@example.com` }));
  const args = { target: 'Riley Sample', company: 'Example Robotics', email: 'riley@example.com' };
  assert.equal(ev('gmail.send', { args, history: sent(9) }).status, 'ok');
  const res = ev('gmail.send', { args, history: sent(10) });
  assert.equal(res.status, 'refused');
  assert.match(res.reason, /emails today: 10 of 10/);
  assert.equal(ev('gmail.send', { args, history: sent(9), config: baseConfig({ limits: { email_per_day: 5 } }) }).status, 'refused', 'a lower config limit tightens it');
});

test('one active contact per company per channel: a recruiter email and one engineer on LinkedIn at once', () => {
  const engineerMsg = liRow({ ts: at(DAY, 9, 0), action: 'linkedin.message', target: 'Jordan Fixture', company: 'Example Robotics' });
  const recruiterMail = row({ ts: at(DAY, 9, 5), action: 'gmail.send', target: 'Riley Sample', company: 'Example Robotics', detail: 'email=riley@example.com' });
  assert.equal(ev('gmail.send', { args: { target: 'Riley Sample', company: 'Example Robotics', email: 'riley@example.com' }, history: [engineerMsg] }).status, 'ok', 'email next to an active LinkedIn contact');
  assert.equal(ev('linkedin.message', { args: { target: 'Jordan Fixture', company: 'Example Robotics', length: 100 }, history: [recruiterMail] }).status, 'ok', 'LinkedIn next to an active email contact');
  const second = ev('linkedin.message', { args: { target: 'Morgan Mock', company: 'Example Robotics', length: 100 }, history: [engineerMsg, recruiterMail] });
  assert.equal(second.status, 'refused');
  assert.match(second.reason, /active contact \(Jordan Fixture\) on linkedin/);
  const secondMail = ev('gmail.send', { args: { target: 'Casey Stub', company: 'Example Robotics', email: 'casey@example.com' }, history: [engineerMsg, recruiterMail] });
  assert.match(secondMail.reason, /active contact \(Riley Sample\) on email/);
});

test('an approved item scheduled for later waits until its time', () => {
  const approve = row({ ts: at(DAY, 8, 0), action: 'batch.approve', approval: 'send all', detail: 'batch=b1;items=1' });
  const batch = { id: 'b1', items: [{ action: 'warm-opener', channel: 'linkedin', target: 'Jordan Fixture', company: 'Example Robotics', not_before: at(DAY, 16, 0).toISOString() }] };
  const args = { target: 'Jordan Fixture', company: 'Example Robotics', length: 100, batchId: 'b1', item: 1 };
  const early = evaluateCheck({ action: 'linkedin.message', args, history: [approve], config: ACKED, session: 's1', now: NOW, batch });
  assert.equal(early.status, 'wait');
  assert.equal(early.earliest, at(DAY, 16, 0).toISOString());
  const later = evaluateCheck({ action: 'linkedin.message', args, history: [approve], config: ACKED, session: 's1', now: at(DAY, 16, 1), batch });
  assert.equal(later.status, 'ok');
});

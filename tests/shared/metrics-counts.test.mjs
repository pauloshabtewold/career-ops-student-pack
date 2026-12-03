// lib/shared/metrics-counts.mjs: counts from tracker, drops, scores and the action log; the strict validateCounts used by
// the sender and the Worker; drop reason buckets.
//
// Run:  node --test --test-concurrency=1 tests/shared/metrics-counts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_COUNT, METRIC_KEYS, countsFrom, dropBucket, sumCounts, validateCounts } from '../../lib/shared/metrics-counts.mjs';

const NOW = Date.parse('2026-12-03T12:00:00Z');

test('countsFrom counts drops by bucket, scores by band, statuses, the day\'s sends and replies, and interview sources', () => {
  const p = countsFrom({
    day: '2026-12-03',
    drops: ['Title pre-filter: above entry level (Senior Engineer)', 'location outside the allowed locations', 'requires US citizenship', 'gibberish'],
    scores: [4.2, 3.6, 1.1],
    tracker: [{ date: '2026-12-03', status: 'Applied' }, { date: '2026-11-01', status: 'Interview' }],
    actions: [
      { date: '2026-12-03', action: 'linkedin.connect' }, { date: '2026-12-03', action: 'gmail.send', detail: 'followup=1;batch=b' },
      { date: '2026-12-03', action: 'gmail.send', detail: 'batch=b' }, { date: '2026-12-03', action: 'linkedin.reply' }, { date: '2026-12-02', action: 'linkedin.message' },
    ],
    interviews: [{ source: 'referral' }, { source: 'weird' }],
    extra: { oa_open: 2, not_a_key: 5 },
  });
  assert.deepEqual(p, {
    v: 1,
    day: '2026-12-03',
    counts: {
      drop_experience: 1, drop_location: 1, drop_sponsorship: 1, drop_other: 1, score_4: 2, score_1: 1, applications_new: 1, status_applied: 1, status_interview: 1,
      msg_linkedin_connect: 1, msg_email_followup: 1, msg_email: 1, msg_replies: 1, interview_referral: 1, interview_cold: 1, oa_open: 2,
    },
  });
  assert.equal(validateCounts(p, { nowMs: NOW }).ok, true);
  assert.equal(dropBucket('Staffing agency posting'), 'agency');
  assert.deepEqual(sumCounts([p, { counts: { oa_open: 1, junk: 9 } }]).oa_open, 3);
});

test('validateCounts rejects anything but known count names and whole numbers', () => {
  const ok = { v: 1, day: '2026-12-03', counts: { status_applied: 3 } };
  const bad = (payload, re) => {
    const r = validateCounts(payload, { nowMs: NOW });
    assert.equal(r.ok, false, JSON.stringify(payload));
    assert.match(r.errors.join('; '), re);
  };
  assert.equal(validateCounts(ok, { nowMs: NOW }).ok, true);
  bad({ ...ok, company: 'Northwind' }, /unknown field company/);
  bad({ ...ok, counts: { email_riley: 1 } }, /unknown count/);
  bad({ ...ok, counts: { status_applied: 'Northwind Robotics' } }, /whole number/);
  bad({ ...ok, counts: { status_applied: 1.5 } }, /whole number/);
  bad({ ...ok, counts: { status_applied: -1 } }, /whole number/);
  bad({ ...ok, counts: { status_applied: 5001 } }, /whole number/);
  bad({ ...ok, counts: {} }, /counts is empty/);
  bad({ ...ok, v: 2 }, /v must be 1/);
  bad({ ...ok, day: '2026-02-30' }, /real YYYY-MM-DD/);
  bad({ ...ok, day: '2026-12-06' }, /within 2 days/);
  bad([ok], /JSON object/);
  bad(null, /JSON object/);
  bad({ ...ok, counts: Object.fromEntries(METRIC_KEYS.map((k) => [k, 1])), pad: 'x'.repeat(5000) }, /over 4096 bytes/);
});

test('review 7: a day outside today-2..today+1 and a count over MAX_COUNT (5000) are refused, so old days cannot be filled', () => {
  const day = (d, n = 1) => validateCounts({ v: 1, day: d, counts: { status_applied: n } }, { nowMs: Date.parse('2026-12-03T12:00:00Z') });
  assert.equal(MAX_COUNT, 5000);
  for (const d of ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']) assert.equal(day(d).ok, true, d);
  assert.match(day('2026-11-30').errors.join(';'), /day must be within 2 days before and 1 day after today/);
  assert.match(day('2026-01-01').errors.join(';'), /within 2 days/);
  assert.match(day('2026-12-05').errors.join(';'), /within 2 days/);
  assert.match(day('2026-12-03', 5001).errors.join(';'), /whole number from 0 to 5000/);
  assert.equal(day('2026-12-03', 5000).ok, true);
});

test('review 16: message features the action log records: a connect with a note, and a long note (150+ characters)', () => {
  const actions = [
    { date: '2026-12-03', action: 'linkedin.connect', detail: '' },
    { date: '2026-12-03', action: 'linkedin.connect', detail: 'note=80' },
    { date: '2026-12-03', action: 'linkedin.connect', detail: 'tier=free;note=190' },
  ];
  const { counts } = countsFrom({ day: '2026-12-03', actions });
  assert.deepEqual([counts.msg_linkedin_connect, counts.msg_linkedin_connect_note, counts.msg_linkedin_note_long], [3, 2, 1]);
  assert.ok(METRIC_KEYS.includes('msg_linkedin_connect_note') && METRIC_KEYS.includes('msg_linkedin_note_long'));
});

// lib/shared/job-rank.mjs: referral and warm tiers, soft nudges, fresh boost by real posted date, ghost penalty, at most
// 2 per company, role-type mix, in-process holds and the live check that backfills a dead row. Fake companies only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dailyCountLine, likelyGhost, rankJobs, roleType } from '../../lib/shared/job-rank.mjs';

const r = (n, company, score, extra = {}) => ({ url: `https://jobs.example.com/${String(n).padStart(2, '0')}`, company, key: company.toLowerCase(), title: 'Software Engineer', location: 'Remote', score, ageDays: null, ...extra });
const urls = (rows) => rows.map((x) => Number(x.url.slice(-2)));

test('referral first, then warm, then score; a weak-fit or ghost contact row stays in line', () => {
  const { picks } = rankJobs([r(1, 'A', 4.8), r(2, 'B', 3.1, { warm: true }), r(3, 'C', 2.9, { referral: true }), r(4, 'D', 1.5, { referral: true }), r(5, 'E', 4.0, { referral: true, reposts: 3 })]);
  assert.deepEqual(urls(picks), [3, 2, 1, 5, 4]);
  assert.match(picks[0].why, /referral ready/);
  assert.match(picks.at(-1).why, /contact kept in line/);
});

test('fresh boost only with a real posted date of 3 days or less; ghost penalty; soft nudge', () => {
  const { picks } = rankJobs([r(1, 'A', 4.0), r(2, 'B', 3.8, { ageDays: 2 }), r(3, 'C', 4.4, { ageDays: 60 }), r(4, 'D', 3.6, { title: 'Robotics Software Engineer' })], { softPrefs: [{ match: 'robotics', weight: 0.5 }] });
  assert.deepEqual(urls(picks), [2, 4, 1, 3]);
  assert.equal(picks[0].adjusted, 4.1);
  assert.equal(picks[3].adjusted, 3.9);
  assert.match(picks[1].why, /prefers robotics/);
  assert.equal(likelyGhost({ ageDays: null }), false);
});

test('at most 2 per company, in-process companies held, n caps the list, bench keeps the rest in order', () => {
  const rows = [r(1, 'A', 5), r(2, 'A', 4.9), r(3, 'A', 4.8), r(4, 'B', 4.7), r(5, 'Held', 4.9), r(6, 'C', 3)];
  const { picks, bench, held } = rankJobs(rows, { n: 3, inProcess: new Set(['held']) });
  assert.deepEqual(urls(picks), [1, 2, 4]);
  assert.deepEqual(urls(bench), [3, 6]);
  assert.deepEqual(held.map((h) => h.why), ['company in process']);
});

// PD-025: the role-type mix cap is opt-in (rank.role_mix); unset, the list is score order.
test('role mix: with roleMix 0.5 one role type takes at most half of n while another type is eligible; unset it is off', () => {
  const rows = [1, 2, 3, 4, 5].map((n) => r(n, `S${n}`, 5 - n / 10)).concat([r(6, 'D1', 3, { title: 'Data Analyst' }), r(7, 'D2', 2.9, { title: 'Data Analyst' })]);
  assert.deepEqual(urls(rankJobs(rows, { n: 4, roleMix: 0.5 }).picks), [1, 2, 6, 7]);
  assert.deepEqual(urls(rankJobs(rows, { n: 4 }).picks), [1, 2, 3, 4]);
  assert.equal(roleType('Software Engineering Intern'), 'software-intern');
  assert.equal(roleType('QA Automation Engineer'), 'test-role');
});

test('an anomaly row is held for the person and never picked, whatever its score', () => {
  const { picks, held } = rankJobs([r(1, 'A', 4.9, { anomaly: true }), r(2, 'B', 3)]);
  assert.deepEqual(urls(picks), [2]);
  assert.match(held[0].why, /posting text addressed the AI/);
});

test('spares: rows past n that still fit the company limit with the picks and today\'s applications, in rank order', () => {
  const rows = [r(1, 'A', 5), r(2, 'A', 4.9), r(3, 'A', 4.8), r(4, 'B', 4.7), r(5, 'C', 4.6), r(6, 'D', 4.5)];
  const res = rankJobs(rows, { n: 2, spares: 3, appliedToday: new Map([['b', 1]]) });
  assert.deepEqual(urls(res.picks), [1, 2]);
  assert.deepEqual(urls(res.spares), [4, 5, 6], 'A is full with two picks; B has one slot left');
  const tight = rankJobs(rows, { n: 2, spares: 3, appliedToday: new Map([['b', 2]]) });
  assert.deepEqual(urls(tight.spares), [5, 6]);
});

test('the weak-fit guard compares the raw triage score, not a weighted one', () => {
  const { picks } = rankJobs([r(1, 'A', 30, { triage: 1.5, referral: true }), r(2, 'B', 35, { triage: 3.5 })]);
  assert.deepEqual(urls(picks), [2, 1]);
});

test('dailyCountLine tells the user the setting and how to lower it', () => {
  assert.match(dailyCountLine(10), /applications per day: 10\)\. Ask to lower it any time/);
});

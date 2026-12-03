// lib/shared/outreach-plan.mjs: contact order and tie strength, one contact per company per channel, warm targets and
// the week-ahead rule, the half-and-half budget, message kinds, send spreading, recipient-time-zone mornings, call slots
// and the apply-now-or-wait decision. Synthetic people and companies only.
//
// Run:  node --test tests/shared/outreach-plan.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { channelFor, contactKind, emailNotBefore, holdDecision, linkedinKind, onePerChannel, outreachAhead, proposeTimes, rankContacts, splitBudget, spreadTimes, tieScore, warmTargets, zonedMs, zonedParts } from '../../lib/shared/outreach-plan.mjs';

const school = 'State University';

test('contact kinds follow the five lanes; a hiring manager only when the posting names them', () => {
  assert.equal(contactKind({ known: true, headline: 'CTO' }), 'known');
  assert.equal(contactKind({ headline: 'University Recruiter at Example Robotics' }), 'university-recruiter');
  assert.equal(contactKind({ headline: 'Technical Recruiter, Infrastructure' }), null, 'a non-university recruiter is not a lane');
  assert.equal(contactKind({ headline: 'Software Engineer | State University alum' }, { school }), 'alumni-engineer');
  assert.equal(contactKind({ headline: 'Software Engineer I' }, { school }), 'early-career-engineer');
  assert.equal(contactKind({ headline: 'Senior Staff Engineer' }, { school }), null);
  assert.equal(contactKind({ name: 'Pat Lead', headline: 'Engineering Manager' }), null);
  assert.equal(contactKind({ name: 'Pat Lead', headline: 'Engineering Manager' }, { postingManager: 'pat lead' }), 'hiring-manager');
});

test('moderately weak ties rank first inside a lane', () => {
  assert.equal(tieScore({ degree: 2, mutual: 4 }), 3);
  assert.equal(tieScore({ degree: 2, mutual: 12 }), 2);
  assert.equal(tieScore({ degree: 1 }), 1);
  assert.equal(tieScore({ degree: 3 }), 0);
  const ranked = rankContacts([
    { name: 'A', headline: 'Software Engineer I', degree: 2, mutual: 12 },
    { name: 'B', headline: 'Software Engineer', degree: 2, mutual: 3 },
    { name: 'C', headline: 'Campus Recruiter', degree: 3 },
    { name: 'D', headline: 'Software Engineer, State University alum', degree: 3 },
    { name: 'E', headline: 'VP Engineering' },
  ], { school });
  assert.deepEqual(ranked.map((c) => `${c.name}:${c.kind}`), ['C:university-recruiter', 'D:alumni-engineer', 'B:early-career-engineer', 'A:early-career-engineer']);
});

test('recruiter with a sourced address goes by email, the rest by LinkedIn; one active contact per company per channel', () => {
  assert.equal(channelFor({ kind: 'university-recruiter', email: 'r@example.com' }), 'email');
  assert.equal(channelFor({ kind: 'university-recruiter' }), 'linkedin');
  assert.equal(channelFor({ kind: 'alumni-engineer', email: 'x@example.com' }), 'linkedin');
  const items = [
    { company: 'Acme', channel: 'email', name: 'R' },
    { company: 'Acme', channel: 'linkedin', name: 'E1' },
    { company: 'acme', channel: 'linkedin', name: 'E2' },
    { company: 'Beta', channel: 'linkedin', name: 'B1' },
  ];
  assert.deepEqual(onePerChannel(items).map((i) => i.name), ['R', 'E1', 'B1']);
  assert.deepEqual(onePerChannel(items, new Set(['beta|linkedin'])).map((i) => i.name), ['R', 'E1']);
});

const queue = Array.from({ length: 80 }, (_, i) => ({ company: `Co${String(Math.floor(i / 2)).padStart(2, '0')}`, url: `u${i}` }));

test('warm targets are the distinct companies ranked 11 to 50', () => {
  const t = warmTargets(queue);
  assert.equal(t[0].company, 'Co05');
  assert.equal(t.at(-1).company, 'Co24');
  assert.equal(t.length, 20);
});

test('outreach runs until every company a week of applications reaches has a contact', () => {
  const all = new Set(queue.map((r) => r.company.toLowerCase()));
  assert.deepEqual(outreachAhead({ queue, appsPerDay: 10, warmed: all }), { ahead: true, missing: [] });
  const partial = new Set([...all].filter((c) => c !== 'co30'));
  const res = outreachAhead({ queue, appsPerDay: 10, warmed: partial });
  assert.equal(res.ahead, false);
  assert.deepEqual(res.missing.map((r) => r.company), ['Co30']);
  assert.equal(outreachAhead({ queue, appsPerDay: 2, warmed: new Set(['co05', 'co06']) }).ahead, true, 'two a day reaches rank 14');
});

test('budget splits half today, half warm-up; unused same-day share goes to warm-up', () => {
  assert.deepEqual(splitBudget(10, 9), { sameDay: 5, warmup: 5 });
  assert.deepEqual(splitBudget(10, 2), { sameDay: 2, warmup: 8 });
  assert.deepEqual(splitBudget(9, 9), { sameDay: 5, warmup: 4 });
  assert.deepEqual(splitBudget(0, 3), { sameDay: 0, warmup: 0 });
});

test('LinkedIn kinds: connect with no note, advice first, referral by job id after a reply, same-day direct', () => {
  assert.equal(linkedinKind({}), 'connect');
  assert.equal(linkedinKind({ accepted: true }), 'advice');
  assert.equal(linkedinKind({ accepted: true, sameDay: true }), 'same-day');
  assert.equal(linkedinKind({ accepted: true, messaged: true }), 'wait');
  assert.equal(linkedinKind({ accepted: true, messaged: true, replied: true }), 'wait', 'no job id, no referral ask');
  assert.equal(linkedinKind({ accepted: true, messaged: true, replied: true, jobId: 'R-1' }), 'referral-ask');
});

test('zone helpers round-trip across a DST change', () => {
  const ms = zonedMs('2026-11-01', '09:00', 'America/Chicago');
  assert.equal(new Date(ms).toISOString(), '2026-11-01T15:00:00.000Z');
  assert.deepEqual(zonedParts(ms, 'America/Chicago'), { date: '2026-11-01', hour: 9, minute: 0, weekday: 0 });
  assert.equal(new Date(zonedMs('2026-07-01', '09:00', 'America/Chicago')).toISOString(), '2026-07-01T14:00:00.000Z');
});

test('sends spread evenly through the window and never before now', () => {
  const times = spreadTimes(4, { date: '2026-12-03', start: '09:00', end: '17:00', timeZone: 'UTC' });
  assert.deepEqual(times, ['2026-12-03T10:00:00.000Z', '2026-12-03T12:00:00.000Z', '2026-12-03T14:00:00.000Z', '2026-12-03T16:00:00.000Z']);
  const late = spreadTimes(2, { date: '2026-12-03', nowMs: Date.parse('2026-12-03T16:50:00Z'), start: '09:00', end: '17:00', timeZone: 'UTC' });
  assert.equal(late[0].slice(0, 10), '2026-12-04', 'too late today moves to tomorrow');
  assert.ok(late.every((t) => Date.parse(t) >= Date.parse('2026-12-03T16:50:00Z')));
});

test('emails go on a weekday morning in the recipient zone; thanks and invite replies go now', () => {
  const thuEvening = Date.parse('2026-12-03T23:00:00Z');
  assert.equal(emailNotBefore({ nowMs: thuEvening, timeZone: 'America/New_York' }), '2026-12-04T13:30:00.000Z', 'Friday 08:30 New York');
  const friLate = Date.parse('2026-12-04T20:00:00Z');
  assert.equal(emailNotBefore({ nowMs: friLate, timeZone: 'America/Los_Angeles' }), '2026-12-07T16:30:00.000Z', 'skips the weekend to Monday 08:30 Pacific');
  const inWindow = Date.parse('2026-12-03T14:00:00Z');
  assert.equal(emailNotBefore({ nowMs: inWindow, timeZone: 'America/New_York' }), '2026-12-03T14:00:00.000Z');
  assert.equal(emailNotBefore({ nowMs: thuEvening, timeZone: 'America/New_York', kind: 'thanks' }), new Date(thuEvening).toISOString());
  assert.equal(emailNotBefore({ nowMs: thuEvening, timeZone: 'America/New_York', kind: 'invite-reply' }), new Date(thuEvening).toISOString());
});

test('call slots: Tuesday to Thursday mid-morning, not the last slot, clear of busy time and a day out', () => {
  const now = Date.parse('2026-12-03T12:00:00Z'); // Thursday
  const slots = proposeTimes({ nowMs: now, timeZone: 'UTC', busy: [{ start: '2026-12-08T09:30:00Z', end: '2026-12-08T10:30:00Z' }] });
  assert.equal(slots.length, 3);
  assert.equal(slots[0], '2026-12-08T11:00:00.000Z', 'Tuesday 10:00 and 10:30 clash with the busy block plus buffer');
  assert.equal(slots[1], '2026-12-09T10:00:00.000Z');
  assert.equal(slots[2], '2026-12-10T10:00:00.000Z');
  assert.ok(slots.every((s) => !s.endsWith('11:30:00.000Z')), 'the last slot of the day is never offered');
});

test('apply now or wait: hold only for a likely referral, three days at most; week-old with no warm contact applies now', () => {
  const today = '2026-12-03';
  assert.deepEqual(holdDecision({ today, referred: true, askedOn: '2026-12-02' }).hold, false);
  const asked = holdDecision({ today, askedOn: '2026-12-02' });
  assert.equal(asked.hold, true);
  assert.equal(asked.until, '2026-12-05');
  assert.equal(holdDecision({ today, askedOn: '2026-11-30' }).hold, false, 'three days have passed');
  assert.equal(holdDecision({ today, connectOn: '2026-12-02', postedDays: 2 }).hold, true);
  assert.equal(holdDecision({ today, connectOn: '2026-12-02', postedDays: 7 }).hold, false, 'a week-old posting applies now');
  assert.match(holdDecision({ today, connectOn: '2026-12-02', postedDays: 8 }).reason, /apply now/);
  assert.equal(holdDecision({ today, connectOn: '2026-12-02', postedDays: 2, holdOnConnect: false }).hold, false);
  assert.equal(holdDecision({ today, connectOn: '2026-11-29', postedDays: 2 }).hold, false);
  assert.equal(holdDecision({ today, postedDays: 1 }).hold, false);
});

test('job ids come from a note first, then the posting URL', async () => {
  const { jobIdOf } = await import('../../lib/shared/outreach-plan.mjs');
  assert.equal(jobIdOf({ url: 'https://boards.greenhouse.io/example/jobs/4012345', notes: 'req=JR-77 posted~2d' }), 'JR-77');
  assert.equal(jobIdOf({ url: 'https://boards.greenhouse.io/example/jobs/4012345' }), '4012345');
  assert.equal(jobIdOf({ url: 'https://example.com/careers?gh_jid=55512' }), '55512');
  assert.equal(jobIdOf({ url: 'https://example.wd5.myworkdayjobs.com/en-US/careers/job/Austin/Software-Intern_R-104233' }), 'R-104233');
  assert.equal(jobIdOf({ url: 'https://jobs.lever.co/example/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b' }), '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b');
  assert.equal(jobIdOf({ url: 'https://www.linkedin.com/jobs/view/3999123456/' }), '3999123456');
  assert.equal(jobIdOf({ url: 'https://example.com/careers/software-intern' }), '');
});

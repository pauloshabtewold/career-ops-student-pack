// lib/shared/after-apply.mjs: deadlines, OA reminders and workload plan, interview slots and scheduling links, follow-up
// timing, stale close-outs, bulk-mail guard, story matching and the afterApply command runner. Fake data only.
//
// Run:  node --test --test-concurrency=1 tests/shared/after-apply.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, afterApply, assessmentPhrase, bulkMail, emptyStore, followupDue, localParts, matchStories, oaReminders, parseDeadline,
  markQueued, proposeSlots, schedulingLink, slotLabel, staleRows, withAfterApplyActivity, workloadPlan, zonedMs,
} from '../../lib/shared/after-apply.mjs';
// Closing stale rows on silence is opt-in (default stale_max_per_run 0); these cases test the close path.
const OPT_IN_CLOSE = { stale_max_per_run: 3 };
// Calendar uids are '<id>@career-ops.local'; built here so the PII lint does not read them as email addresses.
const uid = (id) => `${id}@career-ops.local`;

const TZ = 'America/Los_Angeles';
const RECEIVED = '2026-12-03T17:05:00Z'; // Thursday 09:05 in Los Angeles
const NOW = Date.parse(RECEIVED);

test('parseDeadline reads relative windows, dates, weekdays and ISO dates, and answers null when none is stated', () => {
  const d = (t, r = RECEIVED) => parseDeadline(t, { received: r, tz: TZ })?.date ?? null;
  assert.equal(d('Please complete the assessment within 7 days.'), '2026-12-10');
  assert.equal(d('You will have seven days to finish.'), '2026-12-10');
  assert.equal(d('The link expires in five business days.'), '2026-12-10');
  assert.equal(d('a 14-day window to finish'), '2026-12-17');
  assert.equal(d('within 2 weeks'), '2026-12-17');
  assert.equal(d('Complete it by Friday, December 11.'), '2026-12-11');
  assert.equal(d('deadline is 12/15'), '2026-12-15');
  assert.equal(d('Due 2026-12-20, sent 2026-12-01'), '2026-12-20', 'an ISO date before the mail date is skipped');
  assert.equal(d('due by Monday'), '2026-12-07');
  assert.equal(d('Complete by January 5'), '2027-01-05', 'a month before the mail date rolls to next year');
  assert.equal(d('Thanks for applying. We will be in touch.'), null);
  const hours = parseDeadline('You have 72 hours to complete it.', { received: RECEIVED, tz: TZ });
  assert.deepEqual([hours.date, hours.time], ['2026-12-06', '09:05'], 'an hours window keeps the received time');
  assert.equal(parseDeadline('within 48 hours', { received: '2026-12-03', tz: TZ }).date, '2026-12-05', 'date-only mail rounds hours up to days');
  assert.equal(parseDeadline('within 7 days', { received: 'not a date' }), null);
});

test('review 3: an explicit date beats a relative phrase, and a timed-test duration is not a deadline', () => {
  const d = (t, r = RECEIVED) => parseDeadline(t, { received: r, tz: TZ });
  assert.equal(d('You will have 2 hours to complete the test once you begin. Please complete it by December 10.').date, '2026-12-10');
  assert.equal(d('Interviews will take place in 2 weeks. Complete the assessment by Dec 9').date, '2026-12-09');
  assert.equal(d('You will have 90 minutes, or 2 hours to complete the test once you begin.'), null, 'a duration alone states no deadline');
  assert.equal(d('Interviews will take place in 2 weeks.'), null, 'a bare "in 2 weeks" is not a deadline');
  assert.equal(d('Complete it by 12/15 or by December 20.').date, '2026-12-15', 'the earliest explicit date wins');
  assert.equal(d('deadline is 10/12/2026').note, 'read as month/day', 'a date both orders could read is flagged (US order)');
  assert.equal(d('deadline is 1/5').date, '2027-01-05', 'a date with no year before the mail date rolls to next year');
  assert.equal(d('deadline is 1/5/2026').date, '2026-01-05', 'an explicit year never rolls over (the caller reports it as passed)');
});

test('review 6: an RFC 2822 mail date works as the received date on any weekday', () => {
  for (const [received, due] of [['Mon, 30 Nov 2026 10:00:00 -0500', '2026-12-07'], ['Thu, 03 Dec 2026 10:00:00 -0500', '2026-12-10'], ['Tue, 01 Dec 2026 10:00:00 -0500', '2026-12-08']]) {
    assert.equal(parseDeadline('Please complete within 7 days.', { received, tz: 'America/New_York' })?.date, due, received);
    const oa = afterApply('oa', { store: emptyStore(), input: { company: 'Fabrikam', text: 'Please complete within 7 days.', received }, nowMs: NOW, tz: 'America/New_York' });
    assert.deepEqual([oa.store.oas[0].arrived, oa.store.oas[0].deadline], [addDays(due, -7), due], received);
  }
});

test('oaReminders: arrival, 3 days and 1 day before; a reminder already past at arrival is left out', () => {
  assert.deepEqual(oaReminders({ arrived: '2026-12-03', deadline: '2026-12-10' }).map((r) => `${r.kind} ${r.date}`), ['arrival 2026-12-03', '3d 2026-12-07', '1d 2026-12-09']);
  assert.deepEqual(oaReminders({ arrived: '2026-12-03', deadline: '2026-12-05' }).map((r) => r.kind), ['arrival', '1d']);
  assert.deepEqual(oaReminders({ arrived: '2026-12-03', deadline: null }).map((r) => r.kind), ['arrival']);
});

test('workloadPlan orders by deadline then rank, keeps blocks in the OA hours clear of busy times, and leaves an impossible OA unplaced', () => {
  const oas = [
    { company: 'Alder', deadline: '2026-12-05', rank: 2 },
    { company: 'Birch', deadline: '2026-12-05', rank: 1 },
    { company: 'Cedar', deadline: '2026-12-04' },
    { company: 'Done Co', deadline: '2026-12-01' },
  ];
  const busy = [{ start: '2026-12-04T02:00:00Z', end: '2026-12-04T03:00:00Z' }]; // Dec 3 18:00-19:00 local
  const plan = workloadPlan(oas, { nowMs: NOW, tz: TZ, hours: ['18:00-21:00'], busy });
  assert.deepEqual(plan.map((p) => p.company), ['Done Co', 'Cedar', 'Birch', 'Alder']);
  assert.match(plan[0].unplaced, /passed/);
  const local = (ms) => localParts(ms, TZ);
  assert.deepEqual([local(plan[1].prep.start).date, local(plan[1].prep.start).time, local(plan[1].work.end).time], ['2026-12-03', '19:00', '21:00'], 'Cedar starts after the busy hour');
  assert.equal(local(plan[2].prep.start).date, '2026-12-04', 'Birch (rank 1) gets the day before');
  assert.equal(plan[3].onDeadlineDay, true, 'Alder only fits on the deadline day');
  for (const p of plan.filter((x) => x.work)) assert.ok(p.work.start === p.prep.end, 'prep sits right before the work block');
  const none = workloadPlan([{ company: 'Tight', deadline: '2026-12-03' }], { nowMs: zonedMs('2026-12-03', '20:30', TZ), tz: TZ, hours: ['18:00-21:00'] });
  assert.match(none[0].unplaced, /no 120-minute opening/);
});

test('proposeSlots: one per day on Tue to Thu mid-morning, buffers around busy times, never the last start of a day', () => {
  const slots = proposeSlots({ nowMs: NOW, tz: TZ, busy: [{ start: '2026-12-08T17:30:00Z', end: '2026-12-08T18:30:00Z' }] });
  assert.equal(slots.length, 3);
  const days = slots.map((s) => localParts(s.start, TZ));
  assert.deepEqual(days.map((d) => d.weekday), ['Wed', 'Thu', 'Tue'], 'Tue Dec 8 is busy at 9:30-10:30 so the next Tue is used');
  assert.ok(days.every((d) => d.time >= '09:30' && d.time < '10:30'), days.map((d) => d.time).join(','));
  assert.equal(new Set(days.map((d) => d.date)).size, 3, 'one slot per day');
  const late = proposeSlots({ nowMs: NOW, tz: TZ, days: ['Mon', 'Fri'], hours: ['14:00-16:00'], minutes: 60, count: 2 });
  assert.deepEqual(late.map((s) => [localParts(s.start, TZ).weekday, localParts(s.start, TZ).time]), [['Fri', '14:00'], ['Mon', '14:00']], 'best hours override the default; 15:00 is the last start and never offered');
  assert.match(slotLabel(slots[0], TZ), /^Wednesday, December 9, 9:30 AM to 10:15 AM PST$/);
});

test('schedulingLink finds booking pages, never a plain careers link', () => {
  assert.equal(schedulingLink('Pick a time: https://calendly.com/northwind-recruiting/30min. Thanks'), 'https://calendly.com/northwind-recruiting/30min');
  assert.equal(schedulingLink('Book here https://app.goodtime.io/book/abc123'), 'https://app.goodtime.io/book/abc123');
  assert.equal(schedulingLink('Schedule via https://jobs.ashbyhq.com/northwind/interview/schedule/xyz'), 'https://jobs.ashbyhq.com/northwind/interview/schedule/xyz');
  assert.equal(schedulingLink('See https://northwind.example.com/careers and https://jobs.ashbyhq.com/northwind'), null);
});

test('review 5: a job-posting link on an ATS host is not a booking page', () => {
  for (const url of ['https://jobs.lever.co/acme/1b2c3d4e-0000-4000-8000-000000000001', 'https://job-boards.greenhouse.io/acme/jobs/4100001', 'https://jobs.ashbyhq.com/acme/6100003', 'https://acme.rippling.com/careers/1', 'https://jobs.ashbyhq.com/acme/booking-engineer']) {
    assert.equal(schedulingLink(`We would like to interview you for ${url}. What times work?`), null, url);
  }
  assert.equal(schedulingLink('Pick a slot https://app.greenhouse.io/interviews/self_schedule/abc'), 'https://app.greenhouse.io/interviews/self_schedule/abc');
  const invite = afterApply('invite', { store: emptyStore(), input: { company: 'Acme', text: 'Interview for https://jobs.lever.co/acme/1b2c3d4e. What times work?' }, nowMs: NOW, tz: TZ, busy: [], busyKnown: true });
  assert.match(invite.drafts[0].name, /-slots\.md$/, 'the 3-slot reply is drafted, not a booking');
});

test('review 2: stale close-out skips rows with live after-apply items, uses their dates, and never mass-closes', () => {
  const at = zonedMs('2026-12-12', '09:00', TZ);
  const store = { ...emptyStore(), interviews: [{ key: 'k1', company: 'Iv Co', state: 'scheduled', date: '2026-12-20' }], offers: [{ key: 'k2', company: 'Offer Co', deadline: '2027-01-20', received: '2026-11-11' }], oas: [{ key: 'k3', company: 'Oa Co', arrived: '2026-11-01', deadline: '2026-11-08', done: true }] };
  const tracker = [
    { num: '1', company: 'Iv Co', status: 'Interview', lastDate: '2026-11-10', fromLog: true },
    { num: '2', company: 'Offer Co', status: 'Offer', lastDate: '2026-11-11', fromLog: true },
    { num: '3', company: 'Oa Co', status: 'Assessment', lastDate: '2026-10-01', fromLog: true },
  ];
  assert.deepEqual(withAfterApplyActivity(tracker, store, '2026-12-12').map((r) => r.lastDate), ['2026-12-12', '2026-12-12', '2026-11-01']);
  const due = afterApply('due', { settings: OPT_IN_CLOSE, store, nowMs: at, tz: TZ, tracker });
  assert.deepEqual(due.statusChanges.map((c) => c.num), ['3'], 'only the row with nothing live is closed');
  const noLog = afterApply('due', { settings: OPT_IN_CLOSE, store: emptyStore(), nowMs: at, tz: TZ, tracker: [{ num: '9', company: 'Hand Co', status: 'Applied', lastDate: '2026-09-01', fromLog: false }] });
  assert.deepEqual(noLog.statusChanges, [], 'a row with no status history is proposed, not changed');
  assert.match(noLog.lines.join('\n'), /stale: Hand Co looks stale \(Applied \d+ days\); proposed Rejected \(ghosted\), not changed: no status history/);
  // Round 7: a burst of stale rows is spread out, the oldest stale_max_per_run closing this run and the rest proposed.
  const many = Array.from({ length: 5 }, (_, i) => ({ num: String(20 + i), company: `Old ${i}`, status: 'Applied', lastDate: `2026-09-0${5 - i}`, fromLog: true }));
  const mass = afterApply('due', { settings: OPT_IN_CLOSE, store: emptyStore(), nowMs: at, tz: TZ, tracker: many });
  assert.deepEqual(mass.statusChanges.map((c) => c.num), ['24', '23', '22'], 'the oldest stale_max_per_run rows close this run');
  assert.equal(mass.lines.filter((l) => /proposed Rejected \(ghosted\), not changed: 5 rows look stale at once \(limit 3 a run\)/.test(l)).length, 2);
});

test('review 9: a follow-up is drafted once per step, not again every day', () => {
  let store = afterApply('interviewed', { store: emptyStore(), input: { company: 'Northwind Robotics', role: 'SWE Intern', date: '2026-12-09' }, nowMs: NOW, tz: TZ }).store;
  const tracker = [{ num: '7', company: 'Northwind Robotics', role: 'SWE Intern', status: 'Interview', lastDate: '2026-12-09', fromLog: true }];
  const day1 = afterApply('due', { settings: OPT_IN_CLOSE, store, nowMs: zonedMs('2026-12-19', '08:00', TZ), tz: TZ, tracker });
  assert.equal(day1.drafts.filter((d) => /followup-1/.test(d.name)).length, 1);
  const day2 = afterApply('due', { settings: OPT_IN_CLOSE, store: day1.store, nowMs: zonedMs('2026-12-20', '08:00', TZ), tz: TZ, tracker });
  assert.equal(day2.drafts.filter((d) => /followup-1/.test(d.name)).length, 0);
  store = day2.store;
});

test('followupDue, staleRows, bulkMail and assessmentPhrase', () => {
  assert.deepEqual(followupDue({ interviewDate: '2026-12-08' }), { thankYouBy: '2026-12-09', next: '2026-12-18', sentCount: 0, done: false });
  assert.equal(followupDue({ interviewDate: '2026-12-08', sent: ['2026-12-18'] }).next, '2026-12-25');
  assert.equal(followupDue({ interviewDate: '2026-12-08', sent: ['2026-12-18', '2026-12-25', '2027-01-01'] }).done, true, 'at most 1 plus 2 more');
  const rows = [
    { num: '1', company: 'A', status: 'Applied', lastDate: '2026-10-01' },
    { num: '2', company: 'B', status: 'Applied', lastDate: '2026-11-30' },
    { num: '3', company: 'C', status: 'Rejected', lastDate: '2026-01-01' },
    { num: '4', company: 'D', status: 'Interview', lastDate: '2026-11-01' },
  ];
  assert.deepEqual(staleRows(rows, { today: '2026-12-03', staleDays: { Applied: 45, Interview: 30 } }).map((r) => [r.num, r.days]), [['1', 63], ['4', 32]]);
  assert.deepEqual(staleRows(rows, { today: '2026-12-03', staleDays: { Applied: 0 } }), [], '0 never closes');
  assert.ok(bulkMail('Tips to ace your interview ... Unsubscribe | Manage preferences'));
  assert.ok(!bulkMail('We would like to invite you to an interview next week.'));
  assert.ok(assessmentPhrase('Please complete the online assessment'));
  assert.ok(!assessmentPhrase('Thanks for applying'));
});

test('matchStories ranks story-bank blocks by words shared with the posting and shows titles only', () => {
  const bank = [
    '# Story Bank', '', '## Stories', '',
    '### [Testing] Flaky test triage', '**A (Action):** Built a retry dashboard in Python for the CI suite.', '**R (Result):** Cut flaky reruns by 40%.', '**Best for questions about:** debugging, automation',
    '', '### [Team] Club treasurer', '**A (Action):** Ran the budget spreadsheet.', '**Best for questions about:** ownership',
  ].join('\n');
  const got = matchStories(bank, 'We need Python automation for CI and debugging skills.');
  assert.equal(got[0].title, '[Testing] Flaky test triage');
  for (const w of ['automation', 'debugging', 'python']) assert.ok(got[0].matched.includes(w), w);
  assert.ok(!JSON.stringify(got).includes('40%'), 'no figure from a story reaches the pack');
  assert.equal(got.length, 1, 'a story sharing no word is left out');
});

test('afterApply oa: deadline read, reminders, a calendar event; no deadline asks once', () => {
  const r = afterApply('oa', { store: emptyStore(), input: { company: 'Northwind Robotics', role: 'SWE Intern', text: 'Please complete the CodeSignal assessment within 7 days.', received: RECEIVED }, nowMs: NOW, tz: TZ, name: 'Riley' });
  assert.equal(r.store.oas[0].deadline, '2026-12-10');
  assert.match(r.lines[0], /due 2026-12-10 .*reminders arrival 2026-12-03, 3d 2026-12-07, 1d 2026-12-09\. No help is given during an OA/);
  assert.deepEqual(r.events[0].reminders, [4320, 1440]);
  assert.equal(r.events[0].date, '2026-12-10');
  const a = afterApply('oa', { store: emptyStore(), input: { company: 'Contoso', text: 'Here is your assessment link.', received: RECEIVED }, nowMs: NOW, tz: TZ });
  assert.ok(a.lines.some((l) => /^ask: Contoso OA has no deadline/.test(l)));
  const again = afterApply('oa', { store: a.store, input: { company: 'Contoso', text: 'Reminder: assessment link.', received: RECEIVED }, nowMs: NOW, tz: TZ });
  assert.ok(!again.lines.some((l) => l.startsWith('ask:')), 'asked only once');
  const given = afterApply('oa', { store: again.store, input: { company: 'Contoso', deadline: '2026-12-12' }, nowMs: NOW, tz: TZ });
  assert.equal(given.store.oas.length, 1, 'the answer updates the same OA');
  assert.equal(given.store.oas[0].deadline, '2026-12-12');
});

test('afterApply plan breaks a deadline tie by the tracker score: the higher-scored OA gets the earlier block', () => {
  let store = emptyStore();
  for (const company of ['Low Co', 'High Co']) store = afterApply('oa', { store, input: { company, deadline: '2026-12-08' }, nowMs: NOW, tz: TZ }).store;
  const tracker = [{ num: '1', company: 'Low Co', score: '3.6/5' }, { num: '2', company: 'High Co', score: '4.4/5' }];
  const plan = afterApply('plan', { store, nowMs: NOW, tz: TZ, tracker });
  assert.deepEqual(plan.lines.map((l) => /^oa plan: (\w+ Co)/.exec(l)?.[1]), ['High Co', 'Low Co']);
});

test('afterApply plan drafts an extension request for an OA that cannot fit, and invite drafts 3 slots or prepares a booking', () => {
  let store = afterApply('oa', { store: emptyStore(), input: { company: 'Tight Co', deadline: '2026-12-03' }, nowMs: zonedMs('2026-12-03', '20:30', TZ), tz: TZ }).store;
  const plan = afterApply('plan', { store, nowMs: zonedMs('2026-12-03', '20:30', TZ), tz: TZ, name: 'Riley' });
  assert.match(plan.lines[0], /Tight Co due 2026-12-03: no 120-minute opening/);
  assert.match(plan.drafts[0].name, /tight-co-oa-extension\.md$/);
  assert.match(plan.drafts[0].text, /extend the deadline/);
  assert.match(plan.drafts[0].text, /Draft only: nothing is sent without your OK/);
  const invite = afterApply('invite', { store: emptyStore(), input: { company: 'Northwind Robotics', role: 'SWE Intern', contact: 'Sam Lee', text: 'We would like to invite you to an interview. What times work?' }, nowMs: NOW, tz: TZ, name: 'Riley', busy: [], busyKnown: true });
  assert.match(invite.drafts[0].text, /^Subject: Re: interview for SWE Intern at Northwind Robotics/);
  assert.equal((invite.drafts[0].text.match(/^- \w+day, /gm) ?? []).length, 3, 'three slots offered');
  assert.match(invite.drafts[0].text, /Hi Sam,/);
  assert.match(invite.drafts[0].text, /Times checked against your calendar/);
  const link = afterApply('invite', { store: emptyStore(), input: { company: 'Northwind Robotics', text: 'Book a slot: https://calendly.com/northwind/interview' }, nowMs: NOW, tz: TZ });
  assert.match(link.lines[0], /booking prepared for your OK/);
  assert.match(link.drafts[0].text, /Nothing is booked before your OK/);
  store = link.store;
  assert.equal(store.interviews[0].state, 'invited');
});

test('afterApply interview writes a 1-day and 1-hour reminder event and the prep pack; due closes stale rows and drafts follow-ups', () => {
  const iv = afterApply('interview', { store: emptyStore(), input: { company: 'Northwind Robotics', role: 'SWE Intern', at: '2026-12-09T10:00', prep: { resume: 'data/output/r.pdf', posting: 'data/jds/x.txt', stories: [] } }, nowMs: NOW, tz: TZ });
  assert.deepEqual(iv.events[0].reminders, [1440, 60]);
  assert.equal(iv.events[0].start, zonedMs('2026-12-09', '10:00', TZ));
  assert.match(iv.prep.text, /# Interview prep: Northwind Robotics, SWE Intern/);
  assert.match(iv.prep.text, /Resume: data\/output\/r\.pdf/);
  assert.match(iv.prep.text, /Cover letter: none on file/);
  assert.match(iv.prep.text, /No research note yet/);
  assert.match(iv.prep.text, /interview\/practice mode/);
  const done = afterApply('interviewed', { store: iv.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', date: '2026-12-09' }, nowMs: NOW, tz: TZ, name: 'Riley' });
  assert.match(done.drafts[0].name, /thank-you\.md$/);
  const later = zonedMs('2026-12-19', '08:00', TZ);
  const tracker = [{ num: '7', company: 'Northwind Robotics', role: 'SWE Intern', status: 'Interview', lastDate: '2026-12-09' }, { num: '8', company: 'Old Co', role: 'Analyst', status: 'Applied', lastDate: '2026-10-01', fromLog: true }];
  const due = afterApply('due', { settings: OPT_IN_CLOSE, store: done.store, nowMs: later, tz: TZ, name: 'Riley', tracker });
  assert.ok(due.drafts.some((d) => /followup-1\.md$/.test(d.name)), due.lines.join('\n'));
  // PD-014: a stale Applied row closes as Rejected with a ghosted note.
  assert.deepEqual(due.statusChanges, [{ num: '8', status: 'Rejected', note: 'ghosted: no reply 79 days (Applied, limit 45)' }]);
  const rejected = afterApply('due', { settings: OPT_IN_CLOSE, store: done.store, nowMs: later, tz: TZ, tracker: [{ ...tracker[0], status: 'Rejected' }] });
  assert.ok(!rejected.drafts.length, 'no follow-up once the process moved on');
});

test('afterApply offer and rejected: deadline tracked with compare and negotiate pointers; feedback ask, keep-warm and cooldown', () => {
  const offer = afterApply('offer', { store: emptyStore(), input: { company: 'Northwind Robotics', text: 'We are pleased to extend an offer. Please let us know by December 14.', received: RECEIVED }, nowMs: NOW, tz: TZ });
  assert.match(offer.lines[0], /decide by 2026-12-14\. Compare offers with the ofertas mode and prepare with the offer-prep mode/);
  assert.equal(offer.events[0].date, '2026-12-14');
  const rej = afterApply('rejected', { store: emptyStore(), input: { company: 'Contoso', contact: 'Dana Wu' }, nowMs: NOW, tz: TZ, name: 'Riley' });
  assert.deepEqual(rej.drafts.map((d) => d.name.replace(/^\d{4}-\d{2}-\d{2}-/, '')), ['contoso-feedback-ask.md', 'contoso-keep-warm.md']);
  assert.equal(rej.store.rejections[0].reapplyAfter, '2027-06-01');
  assert.throws(() => afterApply('nope', { nowMs: NOW, tz: TZ }), /unknown after-apply command/);
});

// ---- next plan M-003: interviewers, thank-yous, calendar events and the due-today lines ----

const AT = '2026-12-09T10:00';
const scheduled = (input = {}, nowMs = NOW) => afterApply('interview', { store: emptyStore(), input: { company: 'Northwind Robotics', role: 'SWE Intern', at: AT, ...input }, nowMs, tz: TZ, name: 'Riley' });

test('M-003-S1 interview with two --interviewer entries stores two interviewer records and returns both as interviewer contacts', () => {
  const r = scheduled({ interviewers: ['Ana Ruiz:Engineering Manager', 'Li Wei'] });
  assert.deepEqual(r.store.interviews[0].interviewers, [
    { name: 'Ana Ruiz', role: 'Engineering Manager', intro: 'none', thanks: 'none', note: '' },
    { name: 'Li Wei', role: '', intro: 'none', thanks: 'none', note: '' },
  ], 'intro stays none until the repo has put it on a batch (markQueued)');
  // The intro text is a draft file too, so a rail or a switch that keeps it off a batch never loses it.
  assert.deepEqual(r.drafts.map((d) => d.name).filter((n) => /intro/.test(n)), ['2026-12-03-northwind-robotics-intro-ana-ruiz.md', '2026-12-03-northwind-robotics-intro-li-wei.md']);
  assert.match(r.drafts[0].text, /^Subject: LinkedIn note to Ana Ruiz\n\nHi Ana,/);
  assert.deepEqual(r.contacts, [
    { name: 'Ana Ruiz', company: 'Northwind Robotics', type: 'interviewer', role: 'Engineering Manager' },
    { name: 'Li Wei', company: 'Northwind Robotics', type: 'interviewer', role: '' },
  ]);
  // A round already past drafts no intro, so the stored records keep intro none.
  const past = scheduled({ interviewers: ['Ana Ruiz:Engineering Manager', 'Li Wei'] }, zonedMs('2026-12-10', '09:00', TZ));
  assert.deepEqual(past.store.interviews[0].interviewers.map((x) => [x.name, x.role, x.intro, x.thanks, x.note]), [['Ana Ruiz', 'Engineering Manager', 'none', 'none', ''], ['Li Wei', '', 'none', 'none', '']]);
  assert.equal(past.requests.length, 0);
});

test('M-003-S2 interview with only --contact NAME stores exactly one interviewer record named NAME', () => {
  const r = scheduled({ contact: 'Sam Lee' });
  assert.equal(r.store.interviews[0].interviewers.length, 1);
  assert.equal(r.store.interviews[0].interviewers[0].name, 'Sam Lee');
  assert.equal(r.store.interviews[0].contact, 'Sam Lee');
  // Names from invite text are data: control characters and pipes are flattened, never kept.
  const odd = scheduled({ interviewers: ['Dana | Wu\u0007:Lead\nEngineer'] });
  assert.deepEqual(odd.store.interviews[0].interviewers.map((x) => [x.name, x.role]), [['Dana Wu', 'Lead Engineer']]);
});

test('M-003-S3 a scheduled interview drafts one warm no-ask intro per interviewer; interviewed queues one thank-you each, due 24 hours after the round', async () => {
  const { hasFirstMessageAsk } = await import('../../lib/shared/outreach-text.mjs');
  const r = scheduled({ interviewers: ['Ana Ruiz:Engineering Manager', 'Li Wei', 'Kim Park'] });
  const intros = r.requests.filter((q) => q.kind === 'intro');
  assert.deepEqual(intros.map((q) => q.target), ['Ana Ruiz', 'Li Wei', 'Kim Park']);
  for (const q of intros) {
    assert.equal(q.channel, 'linkedin');
    assert.equal(hasFirstMessageAsk(q.text), false, q.text);
    assert.doesNotMatch(q.text, /\?|refer|resume|job opening/i, 'an intro asks for nothing');
    assert.match(q.text, new RegExp(`^Hi ${q.target.split(' ')[0]},`));
  }
  // S7: each intro expires at the round's start, so it never goes out after the interview.
  for (const q of intros) assert.equal(q.expires, new Date(zonedMs('2026-12-09', '10:00', TZ)).toISOString());
  // An intro not yet on a batch is offered again; once the repo marks it queued, the same round drafts no second intro,
  // and a moved round offers each intro again with the new day and expiry (R2).
  assert.equal(afterApply('interview', { store: r.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', at: AT }, nowMs: NOW, tz: TZ, name: 'Riley' }).requests.length, 3);
  markQueued(r.store, 'Northwind Robotics', ['Ana Ruiz', 'li wei', 'Kim Park'], 'SWE Intern');
  assert.deepEqual(r.store.interviews[0].interviewers.map((x) => x.intro), ['queued', 'queued', 'queued']);
  assert.equal(afterApply('interview', { store: r.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', at: AT }, nowMs: NOW, tz: TZ, name: 'Riley' }).requests.length, 0);
  const again = afterApply('interview', { store: r.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', at: '2026-12-09T11:00' }, nowMs: NOW, tz: TZ, name: 'Riley' });
  assert.deepEqual(again.requests.map((q) => [q.kind, q.expires]), [0, 1, 2].map(() => ['intro', new Date(zonedMs('2026-12-09', '11:00', TZ)).toISOString()]));
  assert.equal(again.store.interviews[0].interviewers.length, 3, 'a reschedule keeps the interviewers');
  const done = afterApply('interviewed', { store: again.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', date: '2026-12-09' }, nowMs: zonedMs('2026-12-09', '15:00', TZ), tz: TZ, name: 'Riley' });
  const thanks = done.requests.filter((q) => q.kind === 'thanks');
  assert.deepEqual(thanks.map((q) => q.target), ['Ana Ruiz', 'Li Wei', 'Kim Park']);
  const roundEnd = zonedMs('2026-12-09', '11:45', TZ);
  for (const q of thanks) {
    assert.equal(q.channel, 'email');
    assert.equal(Date.parse(q.dueBy) - roundEnd, 24 * 3600000, 'due 24 hours after the round');
  }
  assert.ok(done.store.interviews[0].interviewers.every((x) => x.thanks === 'drafted'));
});

test('M-003-S13 each thank-you carries that interviewer\'s debrief line, and a LinkedIn connect request to each follows the round', () => {
  const r = scheduled({ interviewers: ['Ana Ruiz:Engineering Manager', 'Li Wei'] });
  const done = afterApply('interviewed', { store: r.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', date: '2026-12-09', notes: ['Ana Ruiz: I enjoyed hearing how your team tests the robot arm firmware', 'li wei: Thank you for the tour of the data pipeline.', 'Pat Doe: not on the panel'] }, nowMs: zonedMs('2026-12-09', '15:00', TZ), tz: TZ, name: 'Riley' });
  const byName = (kind, name) => done.requests.find((q) => q.kind === kind && q.target === name);
  assert.match(byName('thanks', 'Ana Ruiz').text, /\n\nI enjoyed hearing how your team tests the robot arm firmware\.\n\n/);
  assert.doesNotMatch(byName('thanks', 'Ana Ruiz').text, /data pipeline/, 'one line per person, never another person\'s');
  assert.match(byName('thanks', 'Li Wei').text, /Thank you for the tour of the data pipeline\./);
  assert.equal(done.store.interviews[0].interviewers[0].note, 'I enjoyed hearing how your team tests the robot arm firmware');
  assert.ok(done.lines.some((l) => /debrief note for "Pat Doe" matches no recorded interviewer/.test(l)), done.lines.join('\n'));
  const connects = done.requests.filter((q) => q.kind === 'connect');
  assert.deepEqual(connects.map((q) => q.target), ['Ana Ruiz', 'Li Wei']);
  for (const q of connects) {
    assert.equal(q.text, '', 'a connect request carries no note');
    assert.equal(Date.parse(q.notBefore), zonedMs('2026-12-09', '10:45', TZ), 'not before the round ends');
  }
  assert.equal(done.drafts.length, 2, 'a readable draft per interviewer is kept too');
});

test('M-003-S6 due writes one event per closing date, OA due, interview, thank-you due and follow-up due with their reminders', () => {
  let store = afterApply('oa', { store: emptyStore(), input: { company: 'Contoso', deadline: '2026-12-12', received: '2026-12-03' }, nowMs: NOW, tz: TZ }).store;
  store = afterApply('interview', { store, input: { company: 'Northwind Robotics', role: 'SWE Intern', at: AT, interviewers: ['Ana Ruiz'] }, nowMs: NOW, tz: TZ, name: 'Riley' }).store;
  store = afterApply('interview', { store, input: { company: 'Fabrikam', at: '2026-12-01T10:00', interviewers: ['Li Wei'] }, nowMs: zonedMs('2026-11-30', '09:00', TZ), tz: TZ }).store;
  store = afterApply('interviewed', { store, input: { company: 'Fabrikam', date: '2026-12-01' }, nowMs: zonedMs('2026-12-01', '15:00', TZ), tz: TZ, name: 'Riley' }).store;
  const tracker = [{ num: '9', company: 'Fabrikam', role: '', status: 'Interview', lastDate: '2026-12-01' }];
  const closings = [{ company: 'Tailspin Toys', role: 'Data Intern', date: '2026-12-20' }, { company: 'Tailspin Toys', role: 'Data Intern', date: '2026-12-20' }, { company: 'Old Co', date: '2026-11-01' }];
  const due = afterApply('due', { settings: OPT_IN_CLOSE, store, nowMs: zonedMs('2026-12-01', '18:00', TZ), tz: TZ, name: 'Riley', tracker, closings });
  const byUid = Object.fromEntries(due.events.map((e) => [e.uid, e]));
  // All-day alarms land at 9:00 (minutes before the 00:00 start): 2 days and 1 day before a closing.
  assert.deepEqual(byUid[uid('closing-tailspin-toys.data-intern-2026-12-20')], { uid: uid('closing-tailspin-toys.data-intern-2026-12-20'), title: 'Closes: Tailspin Toys, Data Intern', description: 'The posting closes on this day; apply before it does.', date: '2026-12-20', reminders: [2340, 900] });
  assert.ok(!due.events.some((e) => /old-co/.test(e.uid)), 'a past closing date gets no event');
  assert.deepEqual(byUid[uid('oa.contoso')].reminders, [4320, 1440]);
  assert.equal(byUid[uid('oa.contoso')].date, '2026-12-12');
  const iv = byUid[uid('interview.northwind-robotics.swe-intern')];
  assert.deepEqual(iv.reminders, [1440, 60]);
  assert.equal(iv.start, zonedMs('2026-12-09', '10:00', TZ));
  // The thank-you is a timed event ending at its 24-hour deadline (the round ended 10:45, recorded at 15:00 that day).
  const ty = byUid[uid('thank-you-fabrikam-2026-12-02')];
  assert.deepEqual([ty.start, ty.end, ty.reminders], [zonedMs('2026-12-02', '10:15', TZ), zonedMs('2026-12-02', '10:45', TZ), [60]]);
  assert.match(ty.description, /Li Wei/);
  assert.deepEqual(byUid[uid('follow-up-fabrikam-2026-12-11')].reminders, [900]);
  assert.equal(due.events.length, new Set(due.events.map((e) => e.uid)).size, 'one event per uid');
});

test('M-003-S7 the same due on the same day yields the same uids, so the repo replaces each entry', () => {
  const store = afterApply('oa', { store: emptyStore(), input: { company: 'Contoso', deadline: '2026-12-12', received: '2026-12-03' }, nowMs: NOW, tz: TZ }).store;
  const run = () => afterApply('due', { store, nowMs: NOW, tz: TZ, closings: [{ company: 'Tailspin Toys', date: '2026-12-20' }] }).events.map((e) => e.uid).sort();
  assert.deepEqual(run(), run());
  // The open OA's work block is placed by the daily due too (once per deadline; this store was never saved back).
  assert.deepEqual(run(), [uid('closing-tailspin-toys-2026-12-20'), uid('oa-block.contoso'), uid('oa.contoso')]);
});

test('M-003-S14 due prints today: lines for items due today, offer deadlines within 3 days, stale rows and replies waiting', () => {
  const today = '2026-12-09';
  const nowMs = zonedMs(today, '07:00', TZ);
  let store = afterApply('oa', { store: emptyStore(), input: { company: 'Contoso', deadline: today, received: '2026-12-03' }, nowMs: NOW, tz: TZ }).store;
  store = afterApply('interview', { store, input: { company: 'Northwind Robotics', at: `${today}T10:00` }, nowMs: NOW, tz: TZ }).store;
  store = afterApply('offer', { store, input: { company: 'Globex', deadline: '2026-12-11' }, nowMs: NOW, tz: TZ }).store;
  // S9: Old Co closes as Discarded in this run, so it is not due today; New Co (no status history) stays a proposal.
  const tracker = [{ num: '4', company: 'Old Co', role: 'Analyst', status: 'Applied', lastDate: '2026-09-01', fromLog: true }, { num: '5', company: 'New Co', role: 'Analyst', status: 'Applied', lastDate: '2026-09-01', fromLog: false }];
  const due = afterApply('due', { settings: OPT_IN_CLOSE, store, nowMs, tz: TZ, tracker, closings: [{ company: 'Tailspin Toys', role: 'Data Intern', date: today }], repliesWaiting: 2 });
  const lines = due.lines.filter((l) => l.startsWith('today: '));
  assert.deepEqual(lines, [
    'today: oa Contoso due today',
    'today: interview Northwind Robotics at 10:00',
    'today: offer Globex decide by 2026-12-11 (2 day(s))',
    'today: closing Tailspin Toys Data Intern closes today',
    'today: replies 2',
  ]);
  // A stale row left as a proposal is a weekly line, not a due-today item (rating v2, stale close-outs).
  assert.ok(due.lines.some((l) => /^stale: New Co, Analyst looks stale \(Applied 99 days\)/.test(l)), due.lines.join('\n'));
  assert.deepEqual(due.statusChanges.map((c) => c.num), ['4']);
  const quiet = afterApply('due', { store: emptyStore(), nowMs, tz: TZ });
  assert.deepEqual(quiet.lines, ['after-apply: nothing due today']);
});

// ---- M-003 review fixes ----

test('M-003 fix M1 running interviewed again with no --date keeps the recorded round date, end and thank-you deadline', () => {
  const r = scheduled({ interviewers: ['Ana Ruiz', 'Li Wei'] });
  const first = afterApply('interviewed', { store: r.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', date: '2026-12-09' }, nowMs: zonedMs('2026-12-09', '15:00', TZ), tz: TZ, name: 'Riley' });
  const before = first.store.interviews[0];
  const again = afterApply('interviewed', { store: first.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', notes: ['Li Wei: thanks for the pipeline tour'] }, nowMs: zonedMs('2026-12-10', '11:00', TZ), tz: TZ, name: 'Riley' });
  const after = again.store.interviews[0];
  assert.deepEqual([after.date, after.roundEnd, after.thankYouBy], [before.date, before.roundEnd, before.thankYouBy]);
  assert.equal(after.thankYouBy, new Date(zonedMs('2026-12-10', '10:45', TZ)).toISOString());
  assert.ok(again.lines.some((l) => /first follow-up 2026-12-19/.test(l)), again.lines.join('\n'));
  // A new --date records another round.
  const next = afterApply('interviewed', { store: again.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', date: '2026-12-16' }, nowMs: zonedMs('2026-12-16', '18:00', TZ), tz: TZ, name: 'Riley' });
  assert.equal(next.store.interviews[0].date, '2026-12-16');
});

test('M-003 fix S2 a thank-you the send path recorded is no longer due: not in today lines, the push count or a new request', () => {
  const r = scheduled({ interviewers: ['Ana Ruiz', 'Li Wei'] });
  const done = afterApply('interviewed', { store: r.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', date: '2026-12-09' }, nowMs: zonedMs('2026-12-09', '15:00', TZ), tz: TZ, name: 'Riley' });
  const tracker = [{ num: '1', company: 'Northwind Robotics', role: 'SWE Intern', status: 'Interview', lastDate: '2026-12-09' }];
  const nowMs = zonedMs('2026-12-10', '08:00', TZ);
  const one = afterApply('due', { store: done.store, nowMs, tz: TZ, tracker, thanksSent: [{ company: 'northwind robotics', target: 'ana ruiz', at: '2026-12-10T15:30:00.000Z' }] });
  assert.deepEqual(one.lines.filter((l) => l.startsWith('today: thank-you')), ['today: thank-you Northwind Robotics to Li Wei by 10:45']);
  assert.deepEqual(one.store.interviews[0].interviewers.map((x) => x.thanks), ['sent', 'drafted']);
  const both = afterApply('due', { store: one.store, nowMs, tz: TZ, tracker, thanksSent: [{ company: 'Northwind Robotics', target: 'Li Wei', at: '2026-12-10T15:40:00.000Z' }] });
  assert.equal(both.lines.filter((l) => l.startsWith('today:')).length, 0, both.lines.join('\n'));
  assert.ok(!both.events.some((e) => e.uid.startsWith('thank-you-')), 'no thank-you event once all are sent');
  const rerun = afterApply('interviewed', { store: both.store, input: { company: 'Northwind Robotics', role: 'SWE Intern' }, nowMs, tz: TZ, name: 'Riley' });
  assert.equal(rerun.requests.filter((q) => q.kind === 'thanks').length, 0);
});

test('M-003 nit N2 uids key on company and role, and names with no Latin letter get distinct keys', () => {
  const due = afterApply('due', { store: emptyStore(), nowMs: NOW, tz: TZ, closings: [{ company: 'Tailspin Toys', role: 'Data Intern', date: '2026-12-20' }, { company: 'Tailspin Toys', role: 'QA Intern', date: '2026-12-20' }, { company: '株式会社テスト', date: '2026-12-21' }, { company: '株式会社サンプル', date: '2026-12-21' }] });
  const uids = due.events.map((e) => e.uid);
  assert.equal(uids.length, 4, uids.join(', '));
  assert.equal(new Set(uids).size, 4);
  assert.ok(uids.every((u) => !/closing--/.test(u)), uids.join(', '));
});

// ---- M-003 re-review fixes ----

test('M-003 re-review R2 a round moved earlier offers each queued intro again with the new day in its text and the new start as its expiry', () => {
  const r = scheduled({ interviewers: ['Ana Ruiz'] }, zonedMs('2026-12-03', '09:00', TZ));
  assert.match(r.requests[0].text, /Wednesday, December 9/);
  markQueued(r.store, 'Northwind Robotics', ['Ana Ruiz'], 'SWE Intern');
  const moved = afterApply('interview', { store: r.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', at: '2026-12-07T15:00' }, nowMs: zonedMs('2026-12-04', '09:00', TZ), tz: TZ, name: 'Riley' });
  assert.equal(moved.store.interviews[0].interviewers[0].intro, 'none');
  const intro = moved.requests.find((q) => q.kind === 'intro');
  assert.match(intro.text, /Monday, December 7/);
  assert.equal(intro.expires, new Date(zonedMs('2026-12-07', '15:00', TZ)).toISOString());
  assert.equal(intro.round, intro.expires);
});

test('M-003 re-review R3 a later round thanks a person met again: state starts over, an earlier send does not count, and the line counts the requests made', () => {
  const r1 = scheduled({ interviewers: ['Ana Ruiz'] }, zonedMs('2026-12-03', '09:00', TZ));
  const d1 = afterApply('interviewed', { store: r1.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', date: '2026-12-09' }, nowMs: zonedMs('2026-12-09', '15:00', TZ), tz: TZ, name: 'Riley' });
  const tracker = [{ num: '1', company: 'Northwind Robotics', role: 'SWE Intern', status: 'Interview', lastDate: '2026-12-09' }];
  const sent = [{ company: 'Northwind Robotics', role: 'SWE Intern', target: 'Ana Ruiz', at: '2026-12-10T16:00:00.000Z', round: '2026-12-09' }];
  const s1 = afterApply('due', { store: d1.store, nowMs: zonedMs('2026-12-10', '09:00', TZ), tz: TZ, tracker, thanksSent: sent });
  assert.equal(s1.store.interviews[0].interviewers[0].thanks, 'sent');
  const r2 = afterApply('interview', { store: s1.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', at: '2026-12-16T10:00', interviewers: ['Ana Ruiz', 'Li Wei'] }, nowMs: zonedMs('2026-12-12', '09:00', TZ), tz: TZ, name: 'Riley' });
  assert.deepEqual(r2.store.interviews[0].interviewers.map((x) => [x.name, x.intro, x.thanks]), [['Ana Ruiz', 'none', 'none'], ['Li Wei', 'none', 'none']]);
  const d2 = afterApply('interviewed', { store: r2.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', date: '2026-12-16' }, nowMs: zonedMs('2026-12-16', '15:00', TZ), tz: TZ, name: 'Riley' });
  assert.deepEqual(d2.requests.filter((q) => q.kind === 'thanks').map((q) => [q.target, q.round]), [['Ana Ruiz', '2026-12-16'], ['Li Wei', '2026-12-16']]);
  assert.ok(d2.lines.some((l) => /done 2026-12-16; 2 thank-you\(s\) drafted/.test(l)), d2.lines.join('\n'));
  // The round-1 send is before round 2 ended (and names round 1): Ana is still owed her round-2 thank-you.
  const due2 = afterApply('due', { store: d2.store, nowMs: zonedMs('2026-12-17', '08:00', TZ), tz: TZ, tracker, thanksSent: sent });
  assert.deepEqual(due2.lines.filter((l) => l.startsWith('today: thank-you')), ['today: thank-you Northwind Robotics to Ana Ruiz, Li Wei by 10:45']);
  // A re-run after one thank-you was sent counts only the request it makes.
  const one = afterApply('due', { store: d2.store, nowMs: zonedMs('2026-12-17', '08:00', TZ), tz: TZ, tracker, thanksSent: [{ ...sent[0], at: '2026-12-17T15:00:00.000Z', round: '2026-12-16' }] });
  const rerun = afterApply('interviewed', { store: one.store, input: { company: 'Northwind Robotics', role: 'SWE Intern' }, nowMs: zonedMs('2026-12-17', '09:00', TZ), tz: TZ, name: 'Riley' });
  assert.ok(rerun.lines.some((l) => /1 thank-you\(s\) drafted/.test(l)), rerun.lines.join('\n'));
});

test('M-003 re-review nit N1 queued and sent state match company and role, not the company alone', () => {
  let store = scheduled({ interviewers: ['Ana Ruiz'] }).store;
  store = afterApply('interview', { store, input: { company: 'Northwind Robotics', role: 'QA Intern', at: AT, interviewers: ['Ana Ruiz'] }, nowMs: NOW, tz: TZ, name: 'Riley' }).store;
  markQueued(store, 'Northwind Robotics', ['Ana Ruiz'], 'QA Intern');
  assert.deepEqual(store.interviews.map((iv) => [iv.role, iv.interviewers[0].intro]), [['SWE Intern', 'none'], ['QA Intern', 'queued']]);
  for (const role of ['SWE Intern', 'QA Intern']) store = afterApply('interviewed', { store, input: { company: 'Northwind Robotics', role, date: '2026-12-09' }, nowMs: zonedMs('2026-12-09', '15:00', TZ), tz: TZ, name: 'Riley' }).store;
  const due = afterApply('due', { store, nowMs: zonedMs('2026-12-10', '08:00', TZ), tz: TZ, thanksSent: [{ company: 'Northwind Robotics', role: 'QA Intern', target: 'Ana Ruiz', at: '2026-12-10T15:00:00.000Z' }] });
  assert.deepEqual(due.store.interviews.map((iv) => [iv.role, iv.interviewers[0].thanks]), [['SWE Intern', 'drafted'], ['QA Intern', 'sent']]);
});

test('M-003 re-review nit N2 interviewed with the recorded --date is a re-run: the round end and deadline stay put', () => {
  const r = scheduled({ interviewers: ['Ana Ruiz'] });
  const first = afterApply('interviewed', { store: r.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', date: '2026-12-09' }, nowMs: zonedMs('2026-12-09', '15:00', TZ), tz: TZ, name: 'Riley' });
  const again = afterApply('interviewed', { store: first.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', date: '2026-12-09' }, nowMs: zonedMs('2026-12-10', '11:00', TZ), tz: TZ, name: 'Riley' });
  assert.deepEqual([again.store.interviews[0].roundEnd, again.store.interviews[0].thankYouBy], [first.store.interviews[0].roundEnd, first.store.interviews[0].thankYouBy]);
  assert.ok(again.lines.some((l) => /done 2026-12-09 \(round date kept\)/.test(l)), again.lines.join('\n'));
});

test('M-003 re-review nit N3 a record keyed before the slug change (a company with no Latin letter) still matches', () => {
  const old = { ...emptyStore(), interviews: [{ key: 'any', company: '株式会社テスト', role: '', state: 'scheduled', at: new Date(zonedMs('2026-12-09', '10:00', TZ)).toISOString(), date: '2026-12-09', minutes: 45, followups: [], interviewers: [] }] };
  const done = afterApply('interviewed', { store: old, input: { company: '株式会社テスト', date: '2026-12-09' }, nowMs: zonedMs('2026-12-09', '15:00', TZ), tz: TZ, name: 'Riley' });
  assert.equal(done.store.interviews.length, 1);
  assert.equal(done.store.interviews[0].state, 'done');
  assert.equal(done.store.interviews[0].roundEnd, new Date(zonedMs('2026-12-09', '10:45', TZ)).toISOString());
});

test('M-003 third review T1 a thank-you tagged with its round counts even when sent before the booked end', () => {
  const r = scheduled({ interviewers: ['Ana Ruiz'] }, zonedMs('2026-12-03', '09:00', TZ));
  const done = afterApply('interviewed', { store: r.store, input: { company: 'Northwind Robotics', role: 'SWE Intern', date: '2026-12-09' }, nowMs: zonedMs('2026-12-09', '10:30', TZ), tz: TZ, name: 'Riley' });
  assert.equal(done.store.interviews[0].roundEnd, new Date(zonedMs('2026-12-09', '10:45', TZ)).toISOString());
  const at = new Date(zonedMs('2026-12-09', '10:38', TZ)).toISOString();
  const tagged = afterApply('due', { store: done.store, nowMs: zonedMs('2026-12-10', '08:00', TZ), tz: TZ, thanksSent: [{ company: 'Northwind Robotics', role: 'SWE Intern', target: 'Ana Ruiz', at, round: '2026-12-09' }] });
  assert.equal(tagged.store.interviews[0].interviewers[0].thanks, 'sent');
  assert.ok(!tagged.lines.some((l) => l.startsWith('today: thank-you')), tagged.lines.join('\n'));
  // An untagged send before the round ended still does not count.
  const untagged = afterApply('due', { store: done.store, nowMs: zonedMs('2026-12-10', '08:00', TZ), tz: TZ, thanksSent: [{ company: 'Northwind Robotics', role: 'SWE Intern', target: 'Ana Ruiz', at }] });
  assert.equal(untagged.store.interviews[0].interviewers[0].thanks, 'drafted');
});


// Pipeline 7 outreach and after-apply (shared modules): style narrowing floor and off switch, the referral hold only
// while chatting, an applied posting still open for the ask, the hiring-manager lane, drafter inputs and the reader
// verifier, the company domain, deadline-less OA lines, ghosted close-outs, thank-yous without brackets and the
// debrief prompt, proposed interview times, prep-pack gaps, the resume variant and the inbox sign-in health check.
// Pure functions on fixture data; fake people and companies only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STYLE_IDS } from '../../lib/shared/outreach-text.mjs';
import { STYLE_MIN_CONTACTS, contactKind, holdDecision, narrowStyles, openForAsk } from '../../lib/shared/outreach-plan.mjs';
import { draftPrompt, verifierFlags } from '../../lib/shared/outreach-text.mjs';
import { companyDomain } from '../../lib/shared/email-address.mjs';
import { addDays, afterApply, emptyStore, parseProposedTime, prepPackText, thankYouDraft, zonedMs } from '../../lib/shared/after-apply.mjs';
import { appliedTsv, resumeVariant } from '../../lib/shared/applied-row.mjs';
import { INBOX_AUTH, assessRuns } from '../../lib/shared/run-health-core.mjs';
// Closing stale rows on silence is opt-in (default stale_max_per_run 0); these cases test the close path.
const OPT_IN_CLOSE = { stale_max_per_run: 3 };

const TZ = 'America/Los_Angeles';
const all = [...STYLE_IDS];
const statsOf = (rows) => Object.fromEntries(all.map((s, i) => [s, rows[i]]));

// Ruling: the floor is per arm (CI-M-011-001 "STYLE_MIN_CONTACTS = 30 per arm"; tests/shared/outreach-styles.test.mjs
// M-001-S5 keeps that reading): an arm under 30 contacts is never dropped, however far behind it is.
test('M-011-AC1 narrowStyles drops no arm with fewer than 30 contacts and keeps every style when narrowing is off', () => {
  assert.equal(STYLE_MIN_CONTACTS, 30);
  // Every arm at 29: under the floor, nothing is judged even though one arm leads by far.
  const under = narrowStyles({ stats: statsOf([{ exposed: 29, replied: 1 }, { exposed: 29, replied: 15 }, { exposed: 29, replied: 9 }, { exposed: 29, replied: 6 }]), active: all, all, days: 21 });
  assert.deepEqual(under.dropped, []);
  assert.deepEqual(under.active, all);
  // The weak arm at 29 stays while an eligible weak arm at 30 drops.
  const mixed = narrowStyles({ stats: statsOf([{ exposed: 29, replied: 1 }, { exposed: 30, replied: 15 }, { exposed: 30, replied: 1 }, { exposed: 30, replied: 9 }]), active: all, all, days: 21 });
  assert.ok(mixed.active.includes(all[0]), 'the arm under 30 is kept');
  assert.ok(!mixed.dropped.includes(all[0]));
  // Every arm at 30: the far-behind arm would drop, unless narrowing is off.
  const full = statsOf([{ exposed: 30, replied: 1 }, { exposed: 30, replied: 15 }, { exposed: 30, replied: 9 }, { exposed: 30, replied: 6 }]);
  assert.ok(narrowStyles({ stats: full, active: all, all, days: 21 }).dropped.length > 0, 'narrowing on drops the weak arm');
  const off = narrowStyles({ stats: full, active: all, all, days: 21, enabled: false });
  assert.deepEqual(off.dropped, []);
  assert.deepEqual(off.active, all);
});

test('M-011-AC2 holdDecision holds an application only while a contact is chatting, not on a pending connect', () => {
  const today = '2026-12-15';
  assert.equal(holdDecision({ today, connectOn: '2026-12-14', postedDays: 2 }).hold, false, 'a connection request alone does not hold');
  const chatting = holdDecision({ today, connectOn: '2026-12-14', postedDays: 2, stage: 'chatting' });
  assert.equal(chatting.hold, true);
  assert.match(chatting.reason, /wait until/);
});

test('M-011-AC3 an applied posting with no closed signal counts as open for the referral ask', () => {
  assert.equal(openForAsk({ status: 'Applied', liveness: 'active', notes: 'src=greenhouse' }), true);
  assert.equal(openForAsk({ status: 'Applied' }), true);
  assert.equal(openForAsk({ status: 'Applied', liveness: 'expired' }), false);
  assert.equal(openForAsk({ status: 'Applied', notes: 'posting closed 2026-12-10' }), false);
  assert.equal(openForAsk({ status: 'Applied', closed: true }), false);
});

test('M-011-AC4 contactKind puts a manager headline at the company in the hiring-manager lane and the school alum in alumni-engineer', () => {
  // Round 3: the manager headline must also name a team or function word of the posting title.
  assert.equal(contactKind({ name: 'Sam Example', headline: 'Engineering Manager, Payments at Fakeco Labs', company: 'Fakeco Labs' }, { postingTitle: 'Software Engineer, Payments' }), 'hiring-manager');
  assert.equal(contactKind({ name: 'Sam Example', headline: 'Head of Data at Fakeco Labs', company: 'Fakeco Labs' }, { postingTitle: 'Data Intern' }), 'hiring-manager');
  assert.equal(contactKind({ name: 'Ari Example', headline: 'Software Engineer at Fakeco Labs | State Tech alum', company: 'Fakeco Labs' }, { school: 'State Tech' }), 'alumni-engineer');
  assert.notEqual(contactKind({ name: 'Sam Example', headline: 'Engineering Manager', company: 'Fakeco Labs' }), 'hiring-manager', 'a manager headline naming no employer stays out');
});

test('M-011-AC15 M-011-AC5 draftPrompt carries headline, lane, posting title and one profile line; verifierFlags marks invented praise', () => {
  const items = [{ id: '1', channel: 'linkedin', kind: 'same-day', lane: 'hiring-manager', posting: { title: 'Data Intern', jobId: 'R-77' }, contact: { name: 'Sam Example', headline: 'Engineering Manager at Fakeco Labs', profile: 'Leads the data platform team in Austin.' } }];
  const prompt = draftPrompt({ items, posting: { company: 'Fakeco Labs', title: 'Data Intern', jobId: 'R-77' }, tag: 't' });
  const fenceStart = prompt.indexOf('CONTACT-1');
  assert.ok(fenceStart >= 0);
  const fence = prompt.slice(fenceStart, prompt.indexOf('CONTACT-1', fenceStart + 10) + 20);
  for (const line of ['Headline: Engineering Manager at Fakeco Labs', 'Lane: hiring-manager', 'Posting: Data Intern (job id R-77)', 'Profile: Leads the data platform team in Austin.']) {
    assert.ok(fence.includes(line), `${line} inside the contact fence`);
  }
  const facts = 'Sam Example. Engineering Manager at Fakeco Labs. Leads the data platform team in Austin.';
  const flags = verifierFlags('Hi Sam. I was impressed by your keynote on vector search. I would love to help your team.', facts);
  assert.equal(flags.length, 1);
  assert.match(flags[0], /keynote on vector search/);
  assert.deepEqual(verifierFlags('How does your team plan its data platform work?', facts), [], 'a question is never flagged');
  assert.deepEqual(verifierFlags('Your team leads the data platform in Austin.', facts), [], 'a statement backed by the contact facts passes');
  // A greeting on its own line never joins the first sentence, so the reader's name in it backs no claim there.
  const named = 'Riley Example\nAcme Example\nSoftware Engineer at Acme Example';
  assert.deepEqual(verifierFlags('Hi Riley,\n\nI was impressed by your keynote on vector search. I would like to learn more.', named), ['about the reader with nothing in the contact facts: "I was impressed by your keynote on vector search."']);
});

test('M-011-AC6 companyDomain derives the employer domain from its careers host and returns null for ATS hosts', () => {
  assert.equal(companyDomain('https://careers.acme.com/jobs/123'), 'acme.com');
  assert.equal(companyDomain('https://jobs.acme.co.uk/role'), 'acme.co.uk');
  for (const url of ['https://boards.greenhouse.io/acme/jobs/1', 'https://jobs.lever.co/acme/1', 'https://jobs.ashbyhq.com/acme/1', 'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/1']) {
    assert.equal(companyDomain(url), null, url);
  }
});

test('M-011-AC7 a deadline-less OA gets a daily due line and an assumed-deadline reminder 5 days after arrival', () => {
  const arrived = '2026-12-10';
  const store = afterApply('oa', { store: emptyStore(), input: { company: 'Contoso', received: arrived }, nowMs: zonedMs(arrived, '09:00', TZ), tz: TZ }).store;
  const day1 = afterApply('due', { store, nowMs: zonedMs('2026-12-11', '07:00', TZ), tz: TZ });
  assert.ok(day1.lines.includes(`oa Contoso has no deadline: assume ${addDays(arrived, 5)}`), day1.lines.join('\n'));
  const day4 = afterApply('due', { store, nowMs: zonedMs('2026-12-14', '07:00', TZ), tz: TZ });
  assert.ok(day4.lines.some((l) => l.startsWith('reminder: Contoso OA has no deadline; assume it is due 2026-12-15')), day4.lines.join('\n'));
});

test('M-011-AC8 once a deadline is given the assumed reminder is replaced', () => {
  const arrived = '2026-12-10';
  let store = afterApply('oa', { store: emptyStore(), input: { company: 'Contoso', received: arrived }, nowMs: zonedMs(arrived, '09:00', TZ), tz: TZ }).store;
  store = afterApply('oa', { store, input: { company: 'Contoso', deadline: '2026-12-20', received: arrived }, nowMs: zonedMs('2026-12-11', '09:00', TZ), tz: TZ }).store;
  const day4 = afterApply('due', { store, nowMs: zonedMs('2026-12-14', '07:00', TZ), tz: TZ });
  assert.ok(!day4.lines.some((l) => /has no deadline/.test(l)), day4.lines.join('\n'));
});

test('M-011-AC9 a stale Applied row closes as Rejected with a ghosted note and a stale Interview row gives a proposal line only', () => {
  const tracker = [
    { num: '8', company: 'Old Co', role: 'Analyst', status: 'Applied', lastDate: '2026-10-01', fromLog: true },
    { num: '9', company: 'Slow Co', role: 'Analyst', status: 'Interview', lastDate: '2026-10-01', fromLog: true },
  ];
  const due = afterApply('due', { settings: OPT_IN_CLOSE, store: emptyStore(), nowMs: zonedMs('2026-12-15', '08:00', TZ), tz: TZ, tracker });
  assert.deepEqual(due.statusChanges, [{ num: '8', status: 'Rejected', note: 'ghosted: no reply 75 days (Applied, limit 45)' }]);
  assert.ok(due.lines.some((l) => /Slow Co.*proposed Rejected, not changed: an interview is closed only by you/.test(l)), due.lines.join('\n'));
});

test('M-011-AC10 the thank-you has no bracket placeholder and interviewed without notes prints a debrief prompt', () => {
  const plain = thankYouDraft({ company: 'Northwind Robotics', role: 'SWE Intern', contact: '', name: '' });
  assert.doesNotMatch(plain.body, /\[|\]/);
  assert.match(plain.body, /Best,$/);
  const nowMs = zonedMs('2026-12-09', '15:00', TZ);
  let store = afterApply('interview', { store: emptyStore(), input: { company: 'Northwind Robotics', role: 'SWE Intern', at: '2026-12-09T10:00' }, nowMs, tz: TZ }).store;
  const done = afterApply('interviewed', { store, input: { company: 'Northwind Robotics', role: 'SWE Intern', date: '2026-12-09' }, nowMs, tz: TZ, name: 'Riley' });
  assert.ok(done.lines.includes('debrief: Northwind Robotics - say what you discussed with each interviewer'), done.lines.join('\n'));
  for (const d of done.drafts) assert.doesNotMatch(d.text ?? d.body ?? JSON.stringify(d), /\[Add|\[your name\]/);
});

test('M-011-AC11 parseProposedTime reads an explicit date and time with its zone and returns null for vague text', () => {
  const nowMs = Date.parse('2026-12-15T12:00:00Z');
  const got = parseProposedTime('Could you do Tuesday Dec 22 at 2:00 PM PT?', TZ, { nowMs });
  assert.equal(got.date, '2026-12-22');
  assert.equal(got.time, '14:00');
  assert.equal(new Date(got.ms).toISOString(), '2026-12-22T22:00:00.000Z');
  assert.equal(parseProposedTime('Are you free sometime next week?', TZ, { nowMs }), null);
  assert.equal(parseProposedTime('How about Tuesday afternoon?', TZ, { nowMs }), null);
});

test('M-011-AC12 prepPack lists the triage missing requirements as gaps to prepare first', () => {
  const text = prepPackText({ company: 'Northwind Robotics', role: 'SWE Intern', prep: { gaps: ['Kafka', 'Go'] } });
  const at = text.indexOf('## Gaps the posting asks for (from triage)');
  assert.ok(at >= 0);
  assert.ok(at < text.indexOf('## What you sent'));
  assert.match(text, /- Kafka: prepare an honest answer/);
  assert.match(text, /- Go: prepare an honest answer/);
});

test('M-011-AC13 the Applied row carries the resume variant id', () => {
  const variant = resumeVariant({ track: 'Software', intern: true, hash: 'a1b2c3d4e5f6a7b8c9' });
  assert.equal(variant, 'software/intern/a1b2c3d4e5f6a7b8');
  const tsv = appliedTsv({ num: 12, date: '2026-12-15', company: 'Fakeco Labs', role: 'Data Intern', url: 'https://jobs.example.com/1', note: 'src=greenhouse', variant });
  assert.match(tsv.split('\n')[1], /src=greenhouse; variant=software\/intern\/a1b2c3d4e5f6a7b8/);
});

test('M-011-AC14 assessRuns reports INBOX_AUTH when the newest inbox run failed on a connector sign-in', () => {
  const NOW = Date.parse('2026-12-15T12:00:00Z');
  const LABELS = { runsFile: 'data/student-runs.tsv', freshJob: 'the hourly job', dailyStart: 'at 05:00', timeZone: 'UTC', machine: 'this computer' };
  const H = 3600000;
  const base = [{ kind: 'daily', start: new Date(NOW - 7 * H).toISOString(), status: 'ok', detail: '' }, ...Array.from({ length: 48 }, (_, i) => ({ kind: 'fresh', start: new Date(NOW - (i + 0.5) * H).toISOString(), status: 'ok', detail: '' }))];
  const failed = [...base, { kind: 'inbox', start: new Date(NOW - 2 * H).toISOString(), status: 'fail', detail: 'gmail connector: token expired, sign in again' }];
  const problems = assessRuns(failed, NOW, LABELS);
  assert.ok(problems.some((p) => p.code === INBOX_AUTH), JSON.stringify(problems));
  assert.ok(!JSON.stringify(problems).includes('token expired'), 'the detail cell never leaves the machine');
  const fine = [...base, { kind: 'inbox', start: new Date(NOW - 2 * H).toISOString(), status: 'ok', detail: 'read 4 threads' }];
  assert.ok(!assessRuns(fine, NOW, LABELS).some((p) => p.code === INBOX_AUTH));
});

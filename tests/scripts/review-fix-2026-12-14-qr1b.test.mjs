// Seventh review quality gate qr-1b (2026-12-14), pack side: the regressions and gaps it found in the g4, g5 and g6
// fixes. QR1B-1: the usual rejection wordings are a rejection again, a busy "Unfortunately, we" is not. QR1B-2: a
// first-person referral followed by a question in the same sentence is a referral made. QR1B-3 (rows in the QR2-6 salary
// table): a salary or hiring budget and an "(overtime pay applies)" note are base pay. QR1B-4: budget.mjs refuses
// apply.pending for any dropped item. QR1B-5: drop and finish respect each other. QR1B-6: fill-plan --again refuses a
// submitted, mid-submit, dropped or finish-yourself item. QR1B-7: a relayed Indeed reply with a reader-filled jobs array
// is a reply, and the inbox-pass prompt says so. QR1B-8: a contact named on a recorded interview is skipped by
// outreach-day and outreach-drafts whatever their contacts.tsv type. Fake people, companies and links only; temp roots,
// no model, no network.
//
// Run:  node --test --test-concurrency=1 tests/scripts/review-fix-2026-12-14-qr1b.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addFinishYourself, readBatch, writeBatches } from '../../lib/batch-file.mjs';
import { companyKey } from '../../lib/company-key.mjs';
import { classifyMail } from '../../lib/mail-classify.mjs';
import { contactRecords, interviewerSet } from '../../lib/outreach-state.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { indeedRelayed } from '../../lib/shared/alert-parsers.mjs';
import { replyEvent } from '../../lib/shared/reply-watch.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { main as gateMain } from '../../scripts/apply-gate.mjs';
import { main as batchMain } from '../../scripts/batch.mjs';
import { againTarget } from '../../scripts/fill-plan.mjs';
import { buildPrompt } from '../../scripts/inbox-pass.mjs';
import { planDay } from '../../scripts/outreach-day.mjs';
import { outreachDrafts } from '../../scripts/outreach-drafts.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';
import { CV, DAY, PROFILE } from '../helpers/outreach-verify-harness.mjs';

const ev = (text) => replyEvent({ from: 'Riley Sample <riley.sample@example.com>', subject: 'Re: hello', text });

// ---- QR1B-1 ----

test('QR1B-1 the usual rejection wordings are a rejection; a busy or scheduling "Unfortunately, we" is not', () => {
  for (const t of [
    'Hi Casey, thanks for reaching out. Unfortunately, we are moving forward with other candidates for this role.',
    'Unfortunately, we will not be able to offer you a position at this time.',
    "Unfortunately, we won't be able to move you to the next round.",
    'Unfortunately, we have filled the position.',
    'Unfortunately, we have selected another candidate.',
    'Unfortunately, we will be moving forward with other applicants.',
    "Unfortunately, we're going with someone else.",
    'Unfortunately, we have decided to move forward with other candidates.',
    'Unfortunately, we have gone with another candidate.',
    'Unfortunately, we have chosen to move forward with another applicant.',
    'Unfortunately, we are not able to offer you the role.',
    'Unfortunately, we will be moving on with other candidates.',
    // QR2-7: a different candidate, another applicant and other finalists are still people.
    "Unfortunately, we're moving forward with a different candidate for this role.",
    'Unfortunately, we have selected another applicant.',
    "Unfortunately, we're proceeding with another applicant whose background is a closer match.",
    // QR3-5: adjectives before the person, and a student or an intern, are still people.
    'Unfortunately, we are moving forward with other qualified candidates for this internship.',
    "Unfortunately, we've chosen another student for the summer role.",
    'Unfortunately, we have selected another intern candidate whose experience is a closer fit.',
    'Unfortunately, we went with a different, more experienced candidate.',
    "Unfortunately, we're going forward with other students whose coursework matches more closely.",
  ]) assert.equal(ev(t), 'rejection', t);
  assert.equal(ev("Hey! Unfortunately, we're slammed this week. Can we talk next week?"), 'question');
  assert.equal(ev("Unfortunately, we can't meet Thursday. Can we do Friday?"), 'question');
  assert.equal(ev("Unfortunately, we're closed Monday for the holiday."), 'other');
  // QR2-7: a different interview format, schedule, vendor or time slot is no rejection.
  assert.equal(ev('Unfortunately, we are proceeding with a different interview format now: could you do a video call on Friday?'), 'question');
  assert.equal(ev("Unfortunately, we'll be moving forward with a different schedule, so your interview is now Friday at 2pm."), 'other');
  assert.equal(ev('Unfortunately, we went with another vendor for the scheduling tool, so please use this new link to book your interview.'), 'other');
  assert.equal(ev('Unfortunately, we have chosen a different time slot for your interview: Thursday at 3pm.'), 'other');
  // QR3-5: a room or a date is still no person.
  assert.equal(ev('Unfortunately, we are moving forward with a different room for your onsite, details below.'), 'other');
  assert.equal(ev('Unfortunately, we have chosen another date for the panel: does Thursday work?'), 'question');
});

// ---- QR1B-2 ----

test('QR1B-2 a referral followed by a question in the same sentence is a referral made; a question about the referral is not', () => {
  for (const t of [
    'I just referred you, can you let me know if you get the email?',
    "I've referred you for the SWE intern role, could you send me your updated resume too?",
    'Hi Casey, I submitted a referral for you, let me know if you hear anything?',
    'I referred you. Did you get an email?',
    'Referral is in! Did you get the confirmation?',
    "I've referred you, you should get an email when the system processes it.",
  ]) assert.equal(ev(t), 'referral-made', t);
  assert.equal(ev('Is your referral in? Let me know which role.'), 'question');
  assert.equal(ev('Should I put in a referral for you?'), 'question');
  assert.equal(ev('Let me know once your referral is in.'), 'other');
  // QR2-6: a referral offered on a condition (before, unless, till) is not made yet; one made before a deadline is.
  assert.equal(ev('Before I put in a referral for you, can you send me your latest resume?'), 'question');
  assert.equal(ev('Happy to help. Before I put in a referral for you, could you tell me which req you want?'), 'question');
  assert.equal(ev("Sure, but before I submitted a referral for you I'd want to see your resume."), 'other');
  assert.equal(ev('Till I put in a referral for you, hold off on applying.'), 'other');
  assert.equal(ev('Before the deadline I put in a referral for you, so watch for the Workday email.'), 'referral-made');
  // QR3-12: a past referral made before something else is a referral made.
  assert.equal(ev("Before I referred you, I double-checked that the req is still open. You're all set."), 'referral-made');
  assert.equal(ev('Right before I submitted a referral for you this morning, I confirmed the hiring manager is still looking.'), 'referral-made');
});

// ---- QR1B-4 and QR1B-5 ----

const TODAY = '2026-12-14';
const HEADER = ['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'];
const LINK = (n) => `https://boards.greenhouse.io/examplerobotics/jobs/${9800 + n}`;
const ENV = { ...process.env, CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '', CLAUDE_CODE_ENTRYPOINT: 'cli' };

function applyRoot(t, rows = []) {
  const r = makeRoot();
  t.after(r.cleanup);
  const items = [1, 2, 3].map((n) => ({ company: `Example Co ${n}`, role: 'Software Engineering Intern', link: LINK(n), plan: '' }));
  const [id] = writeBatches(r.data, { date: TODAY, kind: 'apply', items });
  const row = (action, n, approval = '') => ({ ts: `${TODAY}T15:00:00.000Z`, date: TODAY, session: 's', action, target: LINK(n), company: `Example Co ${n}`, approval, detail: `batch=${id};item=${n}` });
  writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(HEADER, rows.map(([a, n, ap]) => row(a, n, ap))));
  const gate = async (argv) => {
    const lines = [];
    const code = await gateMain([...argv, '--root', r.root, '--data-dir', r.data], { say: (l) => lines.push(l), env: ENV });
    return { code, out: lines.join('\n') };
  };
  const status = async () => {
    const lines = [];
    await batchMain(['status', id, '--root', r.root, '--data-dir', r.data], { say: (l) => lines.push(l) });
    return lines.join('\n');
  };
  const budget = (args) => spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'budget.mjs'), ...args, '--root', r.root, '--data-dir', r.data], { cwd: PACK_ROOT, encoding: 'utf8', env: ENV });
  return { r, id, gate, status, budget };
}

test('QR1B-4 budget.mjs refuses apply.pending for a dropped item that was never blocked; --user-clicked still records it', async (t) => {
  const { id, gate, budget } = applyRoot(t);
  assert.equal((await gate(['drop', '--batch-id', id, '--item', '1', '--reason', 'posting closed'])).code, 0);
  const pending = (n, extra = ['--go']) => budget(['log', 'apply.pending', '--kind', 'apply.submit', '--batch-id', id, '--item', String(n), '--company', `Example Co ${n}`, '--target', LINK(n), '--approval', 'submit it', ...extra]);
  const refused = pending(1);
  assert.equal(refused.status, 3, refused.stdout + refused.stderr);
  assert.match(refused.stdout, /item 1 of batch .* is dropped \(posting closed\): the student is not applying.*do not click Submit/);
  assert.equal(pending(2).status, 0, 'an item that was not dropped still passes');
  const own = pending(1, ['--user-clicked']);
  assert.equal(own.status, 0, own.stdout + own.stderr);
});

test('QR1B-5 finish refuses a dropped item, and drop takes an item off finish these yourself', async (t) => {
  const { r, id, gate, status } = applyRoot(t);
  // drop, then finish: refused, nothing written.
  assert.equal((await gate(['drop', '--batch-id', id, '--item', '1', '--reason', 'posting closed'])).code, 0);
  const finish = await gate(['finish', '--batch-id', id, '--item', '1', '--reason', 'CAPTCHA']);
  assert.equal(finish.code, 3, finish.out);
  assert.match(finish.out, /item 1 of .* is dropped \(posting closed\): the student is not applying, so it does not go on finish these yourself; nothing was recorded/);
  assert.deepEqual(readBatch(r.data, id).finishYourself ?? [], []);
  // finish, then drop: the item leaves finish these yourself and the status says dropped.
  assert.equal((await gate(['finish', '--batch-id', id, '--item', '2', '--reason', 'CAPTCHA'])).code, 0);
  const drop = await gate(['drop', '--batch-id', id, '--item', '2', '--reason', 'changed my mind']);
  assert.equal(drop.code, 0, drop.out);
  assert.match(drop.out, /is dropped: changed my mind; it leaves the fill list and the blocked list, and finish these yourself/);
  assert.deepEqual(readBatch(r.data, id).finishYourself, []);
  const out = await status();
  assert.match(out, /^1\. Example Co 1 \| .* \| dropped \(not applying\)$/m, out);
  assert.match(out, /^2\. Example Co 2 \| .* \| dropped \(not applying\)$/m, out);
  assert.doesNotMatch(out, /finish/i, out);
});

// ---- QR1B-6 ----

test('QR1B-6 fill-plan --again refuses a submitted, mid-submit, dropped or finish-yourself item and still finds a waiting one', async (t) => {
  const { r, id } = applyRoot(t, [
    ['apply.pending', 1, 'submit it'], ['apply.submit', 1, 'submit it'],
    ['apply.pending', 2, 'submit it'],
    ['apply.dropped', 3, 'posting closed'],
  ]);
  const manifestFor = (n) => {
    const dir = join(r.data, 'packages', `${TODAY}-item${n}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ url: LINK(n) }));
    return join(dir, 'Jordan_Testwell_resume.pdf');
  };
  assert.throws(() => againTarget(r.data, manifestFor(1)), /--again: item 1 of .* is already submitted, so it is not prepared again/);
  assert.throws(() => againTarget(r.data, manifestFor(2)), /item 2 of .* is mid-submit/);
  assert.throws(() => againTarget(r.data, manifestFor(3)), /item 3 of .* is dropped/);
  // A finish-yourself item, and a waiting one in a second batch.
  const [id2] = writeBatches(r.data, { date: TODAY, kind: 'apply', items: [4, 5].map((n) => ({ company: `Example Co ${n}`, role: 'Software Engineering Intern', link: LINK(n), plan: '' })) });
  addFinishYourself(r.data, id2, { company: 'Example Co 4', role: 'Software Engineering Intern', link: LINK(4), reason: 'CAPTCHA' });
  assert.throws(() => againTarget(r.data, manifestFor(4)), /item 1 of .* is on finish these yourself/);
  assert.deepEqual((({ batchId, item }) => ({ batchId, item }))(againTarget(r.data, manifestFor(5))), { batchId: id2, item: 2 });
  assert.notEqual(id, id2);
});

// ---- QR1B-7 ----

const at = (local, domain) => [local, domain].join('@');
const RELAY = {
  id: 'relay',
  from: `Acme Recruiting <${at('acme-7f3a2c', 'indeedemail.com')}>`,
  subject: 'Interview request from Acme',
  snippet: "Thanks for applying to the Software Engineer Intern role at Acme. We'd like to schedule an interview",
  jobs: [{ title: 'Software Engineer Intern', company: 'Acme', link: 'https://www.indeed.com/viewjob?jk=1a2b3c4d5e6f7a8b' }],
  links: ['https://www.indeed.com/viewjob?jk=1a2b3c4d5e6f7a8b'],
};

test('QR1B-7 a relayed Indeed reply with a reader-filled jobs array or job link is a reply; a real alert keeps its jobs', () => {
  assert.equal(indeedRelayed(RELAY), true);
  assert.equal(indeedRelayed({ ...RELAY, jobs: [] }), true, 'links alone');
  const ctx = { assessmentDomains: [], companies: [{ name: 'Acme' }] };
  assert.equal(classifyMail(RELAY, ctx).kind, 'interview');
  const alert = { id: 'alert', from: `Indeed <${at('alert', 'indeedemail.com')}>`, subject: 'Software Engineer Intern at Contoso and 9 more new jobs', snippet: 'Jobs for you. Data Intern Contoso Austin, TX', jobs: [{ title: 'Data Intern', company: 'Contoso', site: 'indeed', link: 'https://www.indeed.com/rc/clk?jk=0123456789abcdef' }], links: ['https://www.indeed.com/rc/clk?jk=0123456789abcdef'] };
  assert.equal(indeedRelayed(alert), false);
  const c = classifyMail(alert, ctx);
  assert.equal(c.kind, 'alert');
  assert.deepEqual(c.jobs.map((j) => j.company), ['Contoso']);
});

test('QR1B-7 the inbox-pass prompt tells the reader to give a relayed Indeed reply no jobs and no links', () => {
  const prompt = buildPrompt({ epoch: 1765670400, companies: ['Acme'] });
  assert.match(prompt, /Mail from indeedemail\.com whose subject or snippet reads as a message about the student's application .* is a relayed reply, not a job alert: do not read its body, and give it no jobs and no links\./);
});

// ---- QR1B-8 ----

const ACME = 'Acme Example';
const STORE = { v: 1, oas: [], interviews: [{ company: ACME, role: 'Software Engineering Intern', state: 'scheduled', interviewers: [{ name: 'Pat Example' }] }], offers: [], rejections: [], asked: [] };

test('QR1B-8 interviewerSet reads contacts.tsv type and the after-apply store', () => {
  const keys = interviewerSet({ contactRows: [{ name: 'Dana Example', company: ACME, type: 'interviewer' }, { name: 'Pat Example', company: ACME, type: 'peer' }], store: STORE });
  assert.deepEqual([...keys].sort(), [`dana example|${companyKey(ACME)}`, `pat example|${companyKey(ACME)}`]);
  assert.equal(interviewerSet({ contactRows: [{ name: 'Pat Example', company: ACME, type: 'peer' }] }).size, 0);
});

test('QR1B-8 outreach-day plans nothing for a peer who later became an interviewer', () => {
  const nowMs = Date.parse('2026-12-03T14:00:00Z');
  const contactRows = [
    { date: '2026-11-20', company: ACME, name: 'Pat Example', stage: 'peer', type: 'peer', role: '' },
    { date: '2026-11-21', company: ACME, name: 'Pat Example', stage: 'connect' },
    { date: '2026-11-22', company: ACME, name: 'Pat Example', stage: 'accepted' },
  ];
  const queue = [{ company: ACME, title: 'Software Engineering Intern', url: 'https://boards.greenhouse.io/acme/jobs/4000001' }];
  const plan = (interviewStore) => planDay({ queue, found: [], records: contactRecords(contactRows, []), contactRows, interviewStore, config: { daily_target: 2 }, nowMs, limits: { connect: 4, message: 10, email: 10 } });
  assert.deepEqual(plan(null).jobs.map((j) => [j.contact?.name, j.kind]), [['Pat Example', 'same-day']]);
  assert.deepEqual(plan(STORE).jobs.filter((j) => j.contact?.name === 'Pat Example'), []);
});

test('QR1B-8 outreach-drafts drafts nothing for a due contact named on a recorded interview', async () => {
  const run = async (store) => {
    const r = makeRoot();
    try {
      r.write('cv.md', CV);
      r.write('config/profile.yml', PROFILE);
      r.write('data/contacts.tsv', serializeTsv(['date', 'company', 'name', 'stage', 'type'], [{ date: '2026-11-20', company: ACME, name: 'Pat Example', stage: 'accepted', type: 'peer' }]));
      r.write('data/pipeline.md', '# Pipeline\n\n## Pending\n\n');
      if (store) r.write('data/after-apply.json', JSON.stringify(store));
      let calls = 0;
      const headless = async () => {
        calls += 1;
        throw new Error('no model in this test');
      };
      const paths = resolvePaths({ root: r.root, dataDir: r.data });
      const res = await outreachDrafts({ paths, today: DAY, replies: [], deps: { headless, state: { due: [{ name: 'Pat Example', company: ACME, action: 'warm-opener' }], followups: [] }, t6On: false }, say: () => {} });
      return { calls, flagged: res.flagged.length };
    } finally {
      r.cleanup();
    }
  };
  const before = await run(null);
  assert.ok(before.calls > 0 && before.flagged === 1, JSON.stringify(before));
  assert.deepEqual(await run(STORE), { calls: 0, flagged: 0 });
});

// The files the tests above read stay where the pack keeps them.
test('QR1B the after-apply store name matches after-apply.mjs', () => {
  assert.match(readFileSync(join(PACK_ROOT, 'scripts', 'after-apply.mjs'), 'utf8'), /export const STORE_FILE = 'after-apply\.json';/);
});

// ---- QR2-10 ----

// [subject, snippet, relayed]. Mail from an Indeed alert address with a reader-filled jobs array: a message about the
// seeker's own application is a relay; alert-list subjects and an alert's "schedule an interview directly from Indeed"
// or "book a call" copy are not, so the alert keeps its jobs.
const RELAY_TABLE = [
  ['Acme Corp wants to interview you', 'Hi Casey, we reviewed your profile and would love to chat on Thursday.', true],
  ['Question about your availability', 'Hi Casey, are you available for a phone screen next Tuesday at 2pm?', true],
  ['Update on your Data Analyst Intern application', 'Thank you for your patience.', true],
  ['Acme Corp: Data Analyst Intern', 'Hi Casey, thank you for applying. Could you share your transcript?', true],
  ['Interview request from Acme', 'We would like to meet you.', true],
  ['Re: Data Analyst Intern', 'Sounds good, see you then.', true],
  ['New jobs similar to your application at Acme', 'Data Analyst Intern - Beta Corp - Remote. Easily apply.', false],
  ['Hiring now: Data Analyst Intern', 'Acme is hiring. Schedule an interview directly from Indeed. $22 an hour.', false],
  ['5 new Data Analyst Intern jobs in Austin, TX', 'Acme Corp is interviewing now - book a call with the hiring team.', false],
  ['Jobs based on your recent application', 'Data Analyst Intern - Beta Corp - Remote.', false],
  ['Data Analyst Intern at Acme and 9 more new jobs', 'Acme - Austin, TX. Easily apply. Responsive employer.', false],
  // QR3-6: a count of new messages and these snippets are about the application; a saved-search snippet is not.
  ['You have 1 new message from Acme Corp', 'Hi Casey, thanks for your interest in the Data Analyst Intern role.', true],
  ['2 new messages about your application', 'Acme Corp replied.', true],
  ['Acme Corp: Data Analyst Intern', 'Please use the link below to schedule your interview with our team lead.', true],
  ['Acme Corp', 'Regarding your application for Data Analyst Intern: we would like to learn more about your availability.', true],
  ['Data Analyst Intern at Acme', 'Acme Corp sent you a message: are you free Tuesday?', true],
  ['Jobs for Data Analyst Intern in Austin', 'Regarding your saved search: 12 new matches.', false],
];

test('QR2-10: an Indeed message about the application is a relay; alert copy in the subject or snippet is not', () => {
  const jobs = [{ title: 'Data Analyst Intern', company: 'Acme', site: 'indeed', link: 'https://www.indeed.com/viewjob?jk=1a2b3c4d5e6f7a8b' }];
  const from = `Indeed <${at('alert-9x2', 'indeedemail.com')}>`;
  const wrong = RELAY_TABLE.filter(([subject, snippet, want]) => indeedRelayed({ from, subject, snippet, jobs, text: snippet }) !== want);
  assert.deepEqual(wrong, []);
});

// Review fix 2026-12-11 (fifth review), group G3 inbox and outreach (pack side): FR-2 alert-sender mail that stages no
// job no longer fills the capped inbox pass, OU-1 an exchange is a reply after one of our messages, OU-2 interns, co-ops,
// part-time staff, former employees and people at other companies are no contact lane, OU-3 the InMail guard reads only
// the profile card, FR-4 outreach-day picks the referral ask channel with the unconfirmed sends counted, OU-6 more
// first-message ask phrasings are caught. Synthetic people, companies and mail only; nothing is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyMail } from '../../lib/mail-classify.mjs';
import { contactRecords, nextAction, stageOf } from '../../lib/outreach-state.mjs';
import { contactKind } from '../../lib/shared/outreach-plan.mjs';
import { profileProblem } from '../../lib/shared/linkedin-send.mjs';
import { hasFirstMessageAsk } from '../../lib/shared/outreach-text.mjs';
import { runInbox } from '../../scripts/inbox.mjs';
import { inboxPass } from '../../scripts/inbox-pass.mjs';
import { planDay } from '../../scripts/outreach-day.mjs';
import { answerText, claudeStream, makeInboxRoot, msg, runPass } from '../helpers/inbox-harness.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

// ---- FR-2 ----

const LI_MESSAGE = 'LinkedIn <messages-noreply@linkedin.com>';
const LI_NOTICE = 'LinkedIn <notifications-noreply@linkedin.com>';
const HANDSHAKE = 'Handshake <no-reply@joinhandshake.com>';

test('FR-2 LinkedIn message and notification mail is no alert: it is marked seen, while alert-site mail with no job stays unseen', async () => {
  assert.deepEqual(classifyMail({ id: 'n1', from: LI_NOTICE, subject: 'You appeared in 9 searches this week', snippet: 'See who is looking.' }, { companies: [] }), { id: 'n1', kind: 'ignore' });
  assert.deepEqual(classifyMail({ id: 'h1', from: HANDSHAKE, subject: 'Career fair this Thursday', snippet: 'Register for the event.' }, { companies: [] }), { id: 'h1', kind: 'ignore', alert: 'handshake-alert' });
  const r = makeRoot();
  try {
    r.write('data/applications.md', '# Applications\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n');
    const date = '2026-11-20T15:00:00.000Z';
    const input = join(r.root, 'msgs.json');
    writeFileSync(input, JSON.stringify([
      { id: 'li-msg', from: LI_MESSAGE, subject: 'Sam sent you a message', snippet: 'Hi there', date, jobs: [] },
      { id: 'li-note', from: LI_NOTICE, subject: 'You appeared in 9 searches', snippet: 'See who', date, jobs: [] },
      { id: 'hs-event', from: HANDSHAKE, subject: 'Career fair this Thursday', snippet: 'Register now', date, jobs: [] },
    ]));
    const res = await runInbox(['--backend', 'connector', '--input', input, '--root', r.root, '--data-dir', r.data, '--today', '2026-11-21'], { runner: async () => ({ code: 0, stdout: '' }), assessmentDomains: [], out: () => {}, findAtEmployer: async () => ({ url: null, how: 'none' }) });
    const seenFile = join(r.data, '.student-inbox-seen');
    const seen = existsSync(seenFile) ? readFileSync(seenFile, 'utf8').split('\n').filter(Boolean) : [];
    assert.deepEqual(seen.sort(), ['li-msg', 'li-note'], 'the alert-mail read never reads these senders, so seen loses nothing');
    assert.deepEqual(res.unstaged, ['hs-event'], 'the Handshake mail stays unseen for the alert-mail full-body read');
  } finally {
    r.cleanup();
  }
});

test('FR-2 on a cap day the next pass also skips alert-site mail that staged no job, so it stops filling the 40-message cap', async () => {
  const r = makeInboxRoot();
  try {
    const event = msg('hs-701', HANDSHAKE, 'Career fair this Thursday', 'Register for the event.', { jobs: [] });
    const plain = msg('p-701', 'Friend <friend@example.org>', 'Hello', 'Lunch on Friday?');
    const agent = (messages, notRead) => ({ claude: (args) => (args.includes('stream-json') ? claudeStream({ answer: answerText(messages, notRead) }) : '') });
    await runPass(r, { inboxPass, handlers: agent([event, plain], 12) });
    assert.deepEqual(r.read('data/.student-inbox-overflow').trim().split('\n').sort(), ['hs-701', 'p-701']);
    assert.equal(readFileSync(join(r.data, '.student-inbox-seen'), 'utf8').includes('hs-701'), false, 'still unseen: the alert-mail read can stage its jobs');
    const second = await runPass(r, { inboxPass, handlers: agent([], 0) });
    assert.match(JSON.stringify(second.calls.claude[0]), /do not count them toward the 40-message cap: (?:hs-701 p-701|p-701 hs-701)/);
  } finally {
    r.cleanup();
  }
});

// ---- OU-1 ----

const OU1 = { target: 'Bo Burst', company: 'Burst Example' };
const at = (date, action, detail = '') => ({ ts: `${date}T15:00:00Z`, ms: Date.parse(`${date}T15:00:00Z`), action, ...OU1, detail });
const NOW1 = Date.parse('2026-03-10T18:00:00Z');
const open = new Set(['burst example']);

test('OU-1 two replies in one burst after one opener are one exchange: a reply is due, not a referral ask', () => {
  const rows = [at('2026-03-01', 'linkedin.connect'), at('2026-03-02', 'linkedin.accept'), at('2026-03-03', 'linkedin.message'), at('2026-03-04', 'linkedin.reply', 'reply=r1'), at('2026-03-05', 'linkedin.reply', 'reply=r2')];
  const c = contactRecords([], rows).find((x) => x.name === OU1.target);
  assert.equal(stageOf(c, NOW1), 'chatting');
  assert.equal(nextAction(c, { nowMs: NOW1, openPostings: open }).action, 'reply');
});

test('OU-1 a reply after each of two messages is two exchanges, so the ask is due', () => {
  const rows = [at('2026-03-01', 'linkedin.connect'), at('2026-03-02', 'linkedin.accept'), at('2026-03-03', 'linkedin.message'), at('2026-03-04', 'linkedin.reply', 'reply=r1'), at('2026-03-05', 'linkedin.message'), at('2026-03-06', 'linkedin.reply', 'reply=r2')];
  const c = contactRecords([], rows).find((x) => x.name === OU1.target);
  assert.equal(stageOf(c, NOW1), 'rapport');
  assert.equal(nextAction(c, { nowMs: NOW1, openPostings: open }).action, 'referral-ask');
});

// ---- OU-2 ----

test('OU-2 interns, co-ops, part-time staff, former employees and people at another company get no contact lane', () => {
  const kind = (headline) => contactKind({ name: 'Pat Example', company: 'Acme', headline });
  for (const h of ['Software Engineering Intern at Acme', 'SWE Intern @ Acme', 'Software Engineer Co-op', 'Former Software Engineer at Acme', 'Software Engineer at Beta Corp / ex-Acme', 'Part-time Software Developer', 'Software Engineer Intern (Summer 2026)', 'Technical Recruiting Intern at Acme', 'Software Engineer at Beta Corp']) {
    assert.equal(kind(h), null, h);
  }
  assert.equal(kind('Software Engineer I at Acme'), 'early-career-engineer');
  assert.equal(kind('Software Engineer at Acme Robotics'), 'early-career-engineer', 'a longer form of the company name is the same company');
  assert.equal(kind('University Recruiter - Interns and New Grads at Acme'), 'university-recruiter', 'a recruiter of interns is not an intern');
  assert.equal(kind('Campus Recruiting, Internship Program'), 'university-recruiter');
  assert.equal(contactKind({ headline: 'Software Engineer at Beta Corp' }), 'early-career-engineer', 'with no saved company the at-company test does not apply');
});

// ---- OU-3 ----

test('OU-3 a Try Premium upsell in the LinkedIn navigation does not refuse a message to a 1st-degree connection', () => {
  const page = (card) => ({ text: `Home My Network Jobs Messaging Notifications Me For Business Try Premium for $0\nContact Alpha\nSoftware Engineer\n${card}\nAbout\nBuilds things.` });
  assert.equal(profileProblem('linkedin.message', page('· 1st Message More'), 'Contact Alpha'), null);
  assert.match(profileProblem('linkedin.message', page('Message More Send InMail'), 'Contact Alpha'), /InMail/, 'an InMail control on the card still refuses');
  assert.match(profileProblem('linkedin.message', page('Message with Premium More'), 'Contact Alpha'), /InMail/);
});

// ---- FR-4 ----

test('FR-4 planDay sends the referral ask on the channel of an unconfirmed pending email, as outreach-state does', () => {
  const who = { target: 'Pen Pending', company: 'Pend Example' };
  const row = (date, action, detail = '') => ({ ts: `${date}T15:00:00Z`, ms: Date.parse(`${date}T15:00:00Z`), date, action, ...who, detail });
  const actionRows = [
    row('2026-03-01', 'linkedin.connect'),
    row('2026-03-02', 'linkedin.accept'),
    row('2026-03-03', 'linkedin.message', 'batch=b1;item=1'),
    row('2026-03-04', 'linkedin.reply', 'reply=r1'),
    row('2026-03-05', 'gmail.pending', 'batch=b2;item=1;email=pen@pend.example.com'),
    row('2026-03-08', 'linkedin.reply', 'reply=r2'),
  ];
  const records = contactRecords([], actionRows);
  const queue = [{ company: who.company, title: 'Software Engineering Intern', url: 'https://boards.greenhouse.io/pend/jobs/4500001' }];
  const plan = planDay({ queue, found: [], records, actionRows, config: { daily_target: 2 }, nowMs: NOW1, limits: { connect: 4, message: 10, email: 10 } });
  const job = plan.jobs.find((j) => j.kind === 'referral-ask');
  assert.ok(job, JSON.stringify(plan));
  assert.equal(job.channel, 'email');
  assert.equal(job.contact.email, 'pen@pend.example.com');
});

// ---- OU-6 ----

test('OU-6 common referral and introduction asks are caught in a first message, warm openers are not', () => {
  for (const t of ['Any chance of a referral?', "I'd love a referral if you're comfortable.", 'Is a referral possible for the SWE intern role?', 'Would you introduce me to someone on the hiring team?', 'Could you help me get an interview?', 'Mind dropping my name to the recruiter?']) {
    assert.equal(hasFirstMessageAsk(t), true, t);
  }
  for (const t of ["Hi Sam, I'm a CS student at State and loved your talk on caching. Would you be open to a short chat about your team?", 'I saw your post about the referral program and found it useful.', 'I got a referral from my professor to read your blog.', 'Could you help me understand what the interview loop looks like?', "I'd love to hear how you got started; any chance of a 15 minute chat?", 'Happy to connect with you and learn about your work on the hiring tools team.']) {
    assert.equal(hasFirstMessageAsk(t), false, t);
  }
});

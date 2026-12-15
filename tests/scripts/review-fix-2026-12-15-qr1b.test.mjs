// Eighth review, quality gate 1b fixes (2026-12-15). Each test names its finding. QR1B-1: a made-up name written as an
// initialism and one common word ("U.S. Express", "B.S. Award") is flagged by the letter gate, while a sentence that
// starts after "U.S." stays clean. QR1B-2: a connection request closed because the person is already a 1st-degree
// connection is logged as linkedin.connected, never as an accepted request, in the drafter's known facts and in the
// pilot report. QR1B-3: a base range followed by its OTE or on-call range is still the base range. QR1B-4: a closure
// followed by a question in the same sentence still closes the posting. QR1B-5: employer words relayed through Indeed
// ("instant interview", "are hiring", "easily apply") are no alert copy. QR1B-6: a firm owned, hired, retained, engaged or
// contracted by us is another organization. QR1B-7: more resume asks are caught in a first message, and advice about
// "my profile" or a resume reviewed by a mentor is not one. QR1B-8: the item's own SmartRecruiters one-click form and a
// Taleo login step are not another posting's form. Fake people and companies only; temp roots, no model, no network.
//
// Run:  node --test --test-concurrency=1 tests/scripts/review-fix-2026-12-15-qr1b.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serializeTsv } from '../../lib/tsv.mjs';
import { writeBatches } from '../../lib/batch-file.mjs';
import { contactRecords, inviteAccepted } from '../../lib/outreach-state.mjs';
import { check } from '../../lib/fact-gate.mjs';
import { indeedRelayed } from '../../lib/shared/alert-parsers.mjs';
import { ruleCategoryOf } from '../../lib/shared/answer-rules.mjs';
import { postedRange, salaryAnswer } from '../../lib/shared/form-answers.mjs';
import { otherPostingForm } from '../../lib/shared/form-url.mjs';
import { hasFirstMessageAsk } from '../../lib/shared/outreach-text.mjs';
import { replyEvent } from '../../lib/shared/reply-watch.mjs';
import { main as linkedinSend } from '../../scripts/linkedin-send.mjs';
import { knownTrueFacts } from '../../scripts/outreach-drafts.mjs';
import { FOUND_FILE, FOUND_HEADER } from '../../scripts/outreach-day.mjs';
import { outreachState } from '../../scripts/outreach-state.mjs';
import { pilotReport } from '../../scripts/pilot-report.mjs';
import { DAY, makePack, readLog } from '../helpers/budget-harness.mjs';
import { A, ACME, OB, approve } from '../helpers/outreach-harness.mjs';

// ---- QR1B-1 ----

const CV = '# Casey Sample\n\n## Education\n- Example State University, B.S. in Data Science, authorized to work in the U.S.\n\n## Experience\n### Example Shop\n- Built a weekly shipment report in SQL and Python for the operations team.\n';
const gate = (text, company = 'Acme Labs', cv = CV) => check(text, { cv, answers: '', posting: `${company} is hiring a Data Intern.`, company, role: 'Data Intern' });

test('QR1B-1 an initialism and one common word is checked as a name: an invented one is flagged', () => {
  const cases = [
    ['I interned at U.S. Express last summer.', 'U.S. Express'],
    ['I won the U.S. Open last year.', 'U.S. Open'],
    ['My B.S. Award came from the dean.', 'B.S. Award'],
    ['I volunteered at U.S. Medical in Austin.', 'U.S. Medical'],
    ['I trained at U.S. Energy for a month.', 'U.S. Energy'],
  ];
  for (const [text, name] of cases) assert.ok(gate(text).includes(name), `${text}: ${JSON.stringify(gate(text))}`);
});

test('QR1B-1 a sentence that starts after an initialism stays clean, and a CV name with initials still passes', () => {
  assert.deepEqual(gate('I am authorized to work in the U.S. My weekly shipment report taught me a lot.'), []);
  assert.deepEqual(gate('I am finishing my B.S. Building a weekly shipment report in SQL taught me a lot.'), []);
  assert.deepEqual(gate('I am authorized to work in the U.S. I built a weekly shipment report in SQL and Python for the operations team.'), []);
  assert.deepEqual(gate('I am authorized to work in the U.S. Python is my main tool.'), []);
  assert.deepEqual(gate('I am authorized to work in the U.S. In my weekly shipment report I used SQL.'), []);
  const cv = `${CV}### U.S. Express\n- Answered customer questions at U.S. Express.\n`;
  assert.deepEqual(gate('I answered customer questions at U.S. Express.', 'Acme Labs', cv), []);
});

// ---- QR1B-2 ----

const ROW = (action, ts, extra = {}) => ({ ts, date: ts.slice(0, 10), ms: Date.parse(ts), action, target: A, company: ACME, detail: '', ...extra });

test('QR1B-2 the known facts of a warm opener never claim an accepted request after an already-connected close', () => {
  const rows = [ROW('linkedin.closed', '2026-12-15T10:00:00Z', { detail: `batch=${OB};item=1` }), ROW('linkedin.connected', '2026-12-15T10:00:01Z')];
  const facts = knownTrueFacts({ action: 'warm-opener', contact: { name: A, company: ACME } }, { actionRows: rows, contactRows: [] });
  assert.ok(!facts.some((f) => /accept/i.test(f)), JSON.stringify(facts));
  assert.ok(facts.some((f) => /already a LinkedIn connection/.test(f)), JSON.stringify(facts));
  // A real accept still reads as one.
  const real = knownTrueFacts({ action: 'warm-opener', contact: { name: A, company: ACME } }, { actionRows: [ROW('linkedin.connect', '2026-12-10T10:00:00Z'), ROW('linkedin.accept', '2026-12-12T10:00:00Z')], contactRows: [] });
  assert.ok(real.some((f) => /accepted the student's LinkedIn connection request/.test(f)), JSON.stringify(real));
  // linkedin.connected moves the contact on like an accept.
  const [c] = contactRecords([], [ROW('linkedin.connected', '2026-12-15T10:00:01Z')]);
  assert.equal(inviteAccepted(c), true);
});

test('QR1B-2 pending on a 1st-degree profile logs linkedin.connected, no accept row; the pilot report counts no accept', async () => {
  const p = await makePack({ config: 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n' });
  try {
    const url = 'https://www.linkedin.com/in/example-contact-alpha/';
    const [id] = writeBatches(p.dataDir, { date: DAY, kind: 'outreach', items: [{ company: ACME, role: `${A} (connect, no note)`, action: 'connect', channel: 'linkedin', target: A, message: '', score: null, link: '' }] });
    assert.equal(id, OB);
    writeFileSync(join(p.dataDir, FOUND_FILE), serializeTsv(FOUND_HEADER, [{ found: '2026-02-01', company: ACME, name: A, headline: 'Engineer', degree: '2', mutual: '0', email: '', email_source: '', profile_url: url, timezone: '', source: 'web' }]));
    approve(p, '1');
    const page = join(p.root, 'page.txt');
    writeFileSync(page, `Home My Network Jobs Messaging Notifications\n${A}\nEngineer at Somewhere\n· 1st\nMessage More\nAbout\nPeople also viewed\nSam Other Connect`);
    const said = [];
    const code = await linkedinSend(['pending', '--batch-id', OB, '--item', '1', '--url', url, '--page-file', page, '--pending', '40', '--root', p.root, '--data-dir', p.dataDir, '--today', DAY], { say: (l) => said.push(String(l)), fetchFn: async () => ({ ok: true }) });
    assert.equal(code, 3, said.join('\n'));
    assert.match(said.join('\n'), /recorded as connected/);
    const log = await readLog(p);
    assert.ok(log.some((r) => r.action === 'linkedin.connected' && r.target === A && r.company === ACME), JSON.stringify(log));
    assert.ok(!log.some((r) => r.action === 'linkedin.accept'), 'no accepted request is logged');
    const state = await outreachState(p.dataDir, Date.parse(`${DAY}T20:00:00Z`));
    assert.deepEqual(state.due.filter((d) => d.name === A).map((d) => d.action), ['warm-opener'], JSON.stringify(state.due));
    const report = await pilotReport({ dataDir: p.dataDir });
    assert.ok(report.every((l) => /accepts=0/.test(l)), report.join('\n'));
  } finally {
    p.cleanup();
  }
});

// ---- QR1B-3 ----

test('QR1B-3 a base range followed by its OTE, on-call or bonus range is still the base range', () => {
  const target = { target_range: '$130K - $150K' };
  for (const s of [
    'Base salary $100,000 - $120,000, OTE $150,000 - $180,000.',
    'Base salary: $100,000 - $120,000 | OTE: $150,000 - $180,000',
    'Base salary range: $100,000 - $120,000 (OTE $150,000 - $180,000).',
    'Base salary $100,000 - $120,000, on-call pay $5,000 - $8,000.',
    'Base salary $100,000 - $120,000, bonus $10,000 - $20,000.',
  ]) {
    assert.deepEqual(postedRange(s), { min: 100000, max: 120000, unit: 'year', hourly: false }, s);
    assert.equal(salaryAnswer(target, { label: 'Desired salary', type: 'text' }, { posted: postedRange(s) }), '$120,000', s);
  }
  // The extra-pay range alone, or labeled after its own figure, is still no base pay.
  for (const s of ['OTE $150,000 - $180,000.', 'Compensation: $10,000 - $20,000 sign-on bonus.', 'Pay: $10,000 - $20,000 (sign-on bonus, available to new graduates).']) assert.equal(postedRange(s), null, s);
});

// ---- QR1B-4 ----

const ev = (text) => replyEvent({ from: 'Riley Sample <riley.sample@example.com>', subject: 'Re: hello', text });

test('QR1B-4 a closure followed by a question in the same sentence still closes the posting', () => {
  for (const s of [
    'Thanks for reaching out. The position has been filled, but would you like to hear about other roles?',
    'Unfortunately the internship has been filled, so I cannot refer you, but want to chat anyway?',
    'We are no longer hiring for that team, are you open to other teams?',
    'Sadly the job was closed last week, does that make sense?',
  ]) assert.equal(ev(s), 'posting-closed', s);
  // A closure that is itself asked closes nothing.
  for (const s of ['The intern role has been filled? I thought it was open', 'Has the position been filled? I saw it on the board yesterday.', 'Wait, is the role closed? I thought it was open.']) assert.equal(ev(s), 'question', s);
});

// ---- QR1B-5 ----

const at = (local, domain) => [local, domain].join('@');
const relay = (subject, snippet) => indeedRelayed({ from: `Acme Corp <${at('a1b2c3', 'indeedemail.com')}>`, subject, snippet, jobs: [], links: [] });

test('QR1B-5 employer words relayed through Indeed are no alert copy; Indeed alert copy still is', () => {
  for (const [subject, snippet] of [
    ['Acme wants to schedule an instant interview with you', 'Pick a time that works for you for your Data Analyst application.'],
    ['Acme Corp - Data Analyst', 'Hi Casey, we reviewed your application and are hiring for this role now. When are you free to talk?'],
    ['Next steps for Data Analyst at Acme', 'Acme is hiring and moved you to the next step. Please complete the assessment.'],
    ['Acme Corp', 'Hi Casey, you were selected to move forward. Easily apply to our other roles too.'],
  ]) assert.equal(relay(subject, snippet), true, `${subject} | ${snippet}`);
  for (const [subject, snippet] of [
    ['Schedule an interview directly from Indeed', 'Acme is hiring a Data Analyst in Austin, TX. Book a call with the hiring team.'],
    ['Jobs for you', 'Contoso is hiring.'],
    ['Data Analyst at Acme', 'Recommended jobs based on your profile.'],
  ]) assert.equal(relay(subject, snippet), false, `${subject} | ${snippet}`);
});

// ---- QR1B-6 ----

const about = (q) => ruleCategoryOf(q, { company: 'Acme Corp', type: 'radio', options: ['Yes', 'No'] })?.about;

test('QR1B-6 a firm owned, hired, retained, engaged or contracted by us is another organization', () => {
  for (const q of [
    'Have you ever worked for a firm hired by us?',
    'Have you ever worked for a company owned by us?',
    'Have you ever worked for a firm retained by us?',
    'Have you ever worked for a company contracted by us?',
    'Have you ever worked for a firm engaged by us to provide audit services?',
  ]) assert.equal(about(q), 'other', q);
  for (const q of ['Have you ever worked for Acme Corp?', 'Have you ever worked for us?', 'Have you ever worked for Acme Corp, a company headquartered in Austin?']) assert.equal(about(q), 'this', q);
});

// ---- QR1B-7 ----

test('QR1B-7 resume asks in other frames are caught; a resume reviewed by a mentor and advice about my profile are not', () => {
  for (const s of [
    'Would it be possible to send my resume to the hiring team?',
    'Do you think you could share my profile with the recruiter?',
    'Would you be up for sharing my profile with your manager?',
    'I would love it if you could send my resume to the hiring manager.',
    'Would you mind taking a look at my resume and passing it on?',
    'Would you mind sharing my resume?',
    'Would you be comfortable forwarding my resume?',
  ]) assert.equal(hasFirstMessageAsk(s), true, s);
  for (const s of [
    'I would consider getting my resume reviewed by a mentor first.',
    'I noticed you mentor students; would you be open to sharing advice on my profile?',
    'Do you think you could share feedback on my resume sometime?',
    'Would you mind sharing what your team works on?',
  ]) assert.equal(hasFirstMessageAsk(s), false, s);
});

// ---- QR1B-8 ----

test("QR1B-8 the item's own SmartRecruiters one-click form and a Taleo login step are its form; another company is not", () => {
  const sr = 'https://jobs.smartrecruiters.com/Acme/743999912345678-data-intern';
  assert.equal(otherPostingForm([sr], 'https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/3f2c9a10-1b2c-4d5e-8f90-123456789abc?dcr_ci=Acme'), false);
  assert.equal(otherPostingForm([sr], 'https://jobs.smartrecruiters.com/oneclick-ui/company/Globex/publication/3f2c9a10-1b2c-4d5e-8f90-123456789abc?dcr_ci=Globex'), true);
  assert.equal(otherPostingForm([sr], 'https://jobs.smartrecruiters.com/Acme/743999900000001-sales-intern'), true);
  const taleo = 'https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=2400123&lang=en';
  assert.equal(otherPostingForm([taleo], 'https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&redirectionURI=https%3A%2F%2Facme.taleo.net%2Fcareersection%2Fex%2Fapplication.ftl&reqNo=456789'), false);
  assert.equal(otherPostingForm([taleo], 'https://globex.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&reqNo=456789'), true);
  assert.equal(otherPostingForm(['https://boards.greenhouse.io/exampleco/jobs/4001001'], 'https://boards.greenhouse.io/othercorp/jobs/5002002'), true);
});

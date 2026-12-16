// Eighth review, quality gate 2 fixes (2026-12-15). Each test names its finding and holds the reviewer's probe sentences
// in both directions. QR2-1: an initialism pair in a letter is grounded by cv.md and the answers only, never by a posting
// that names it as a client or partner. QR2-2: a range followed by "including ...", "OTE with ..." or the like is no
// clean base range. QR2-3: an initialism that ends a sentence before a common opener stays clean. QR2-4: a Taleo step on
// the same tenant that names another job is another posting's form. QR2-5 and QR2-7: "possible for you to" is an ask, a
// statement about the student's own action is not. QR2-6: a closure the contact asks about is a question. QR2-8: an
// appositive that describes the employer by someone else is still the employer. QR2-9: one job from two aggregators is one
// job when its place matches. QR2-10: an Indeed alert with jobs stays an alert when its snippet names an application or
// an assessment. Fake people and companies only; temp roots, no model, no network.
//
// Run:  node --test --test-concurrency=1 tests/scripts/review-fix-2026-12-15-qr2.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../../lib/fact-gate.mjs';
import { indeedRelayed } from '../../lib/shared/alert-parsers.mjs';
import { ruleCategoryOf } from '../../lib/shared/answer-rules.mjs';
import { postedRange, salaryAnswer } from '../../lib/shared/form-answers.mjs';
import { otherPostingForm } from '../../lib/shared/form-url.mjs';
import { hasFirstMessageAsk } from '../../lib/shared/outreach-text.mjs';
import { replyEvent } from '../../lib/shared/reply-watch.mjs';
import { line, makeRoot, pipelineText, sectionText } from '../helpers/script-harness.mjs';
import { mergePost } from '../../scripts/merge-post.mjs';

// ---- QR2-1 and QR2-3 ----

const CV = '# Casey Placeholder\n## Education\nB.S. Computer Science, State University, 2027. Authorized to work in the U.S.\n## Experience\n### Acme Labs \u2014 Austin\n**Data Intern**\n2025\n- Built Python dashboards in Excel and R for the operations team.\n- Wrote a weekly shipment report.\n## Skills\nPython, SQL, Excel, R\n';
const gate = (text, posting = 'Globex is hiring a Data Intern in the U.S. to build reports.', company = 'Globex', cv = CV) => check(text, { cv, company, role: 'Data Intern', posting });

test('QR2-1 a posting that names an initialism org as a client grounds no experience there', () => {
  const posting = 'Globex is hiring a Data Intern. Our clients include U.S. Express, Initech Logistics and Express.';
  assert.ok(gate('I interned at U.S. Express last summer.', posting).includes('U.S. Express'));
  assert.ok(gate('I interned at Initech Logistics last summer.', posting).includes('Initech Logistics'));
  // The CV still grounds the pair, and the posting's own company written with initials still passes in its frame.
  assert.deepEqual(gate('I answered customer questions at U.S. Express.', posting, 'Globex', `${CV}### U.S. Express\n- Answered customer questions at U.S. Express.\n`), []);
  assert.deepEqual(gate('I would love to join U.S. Express as a Data Intern.', 'U.S. Express is hiring a Data Intern.', 'U.S. Express'), []);
});

test('QR2-3 an initialism that ends a sentence before a common opener stays clean; an invented name is still flagged', () => {
  for (const s of [
    'I am authorized to work in the U.S. However, I would need a start date after May.',
    'I am authorized to work in the U.S. Additionally, I built Python dashboards.',
    'I am authorized to work in the U.S. Currently I build Python dashboards.',
    'I am authorized to work in the U.S. Overall, I enjoy reports.',
    'I am authorized to work in the U.S. Happy to share more.',
    'I am authorized to work in the U.S. Feel free to reach out.',
    'I am authorized to work in the U.S. Data work is what I enjoy.',
    'I am finishing my B.S. Finally, I wrote a weekly shipment report.',
    'I am finishing my B.S. Recently I built Python dashboards.',
    'I am finishing my B.S. Previously I wrote a weekly shipment report.',
  ]) assert.deepEqual(gate(s), [], s);
  for (const [s, name] of [
    ['I interned at U.S. Express last summer.', 'U.S. Express'],
    ['I won the U.S. Open last year.', 'U.S. Open'],
    ['My B.S. Award came from the dean.', 'B.S. Award'],
    ['I volunteered at U.S. Medical in Austin.', 'U.S. Medical'],
  ]) assert.ok(gate(s).includes(name), `${s}: ${JSON.stringify(gate(s))}`);
});

// ---- QR2-2 ----

test('QR2-2 a range followed by including, OTE with or of which is no clean base range; base before OTE still is', () => {
  const target = { target_range: '$130K - $150K' };
  const ask = (s) => salaryAnswer(target, { label: 'Desired salary', type: 'text' }, { posted: postedRange(s) });
  for (const s of [
    'The range is $100,000 - $120,000, OTE with a base of $70,000.',
    'Pay: $100,000 - $120,000, including a $20,000 signing bonus.',
    'Compensation: $100,000 - $120,000, including on-call pay of $5,000.',
  ]) {
    assert.equal(postedRange(s), null, s);
    assert.equal(ask(s), '$130K - $150K', s);
  }
  for (const s of ['Base salary $100,000 - $120,000, OTE $150,000 - $180,000.', 'Base salary $100,000 - $120,000, bonus $10,000 - $20,000.']) {
    assert.deepEqual(postedRange(s), { min: 100000, max: 120000, unit: 'year', hourly: false }, s);
    assert.equal(ask(s), '$120,000', s);
  }
});

// ---- QR2-4 ----

test('QR2-4 a Taleo login step on the same tenant that names another job is another posting form', () => {
  const posting = 'https://acme.taleo.net/careersection/2/jobdetail.ftl?job=456789&lang=en';
  const login = 'https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&redirectionURI=';
  assert.equal(otherPostingForm([posting], `${login}https%3A%2F%2Facme.taleo.net%2Fcareersection%2F2%2Fjobapply.ftl%3Fjob%3D999111`), true);
  assert.equal(otherPostingForm([posting], 'https://acme.taleo.net/careersection/2/jobapply.ftl?job=999111&lang=en'), true);
  assert.equal(otherPostingForm([posting], `${login}https%3A%2F%2Facme.taleo.net%2Fcareersection%2F2%2Fjobapply.ftl%3Fjob%3D456789`), false);
  assert.equal(otherPostingForm([posting], `${login}https%3A%2F%2Facme.taleo.net%2Fcareersection%2Fex%2Fapplication.ftl`), false);
  // SmartRecruiters: the one-click form of the same company with another numeric posting id is another posting.
  const sr = 'https://jobs.smartrecruiters.com/Acme/743999912345678-data-intern';
  assert.equal(otherPostingForm([sr], 'https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/3f2c9a10-1b2c-4d5e-8f90-123456789abc?dcr_ci=Acme'), false);
  assert.equal(otherPostingForm([sr], 'https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/3f2c9a10-1b2c-4d5e-8f90-123456789abc?dcr_ci=Acme&jobId=744000000000001'), true);
});

// ---- QR2-5 and QR2-7 ----

test('QR2-5 QR2-7 "possible for you to" is a resume ask; the student\u2019s own action is not', () => {
  for (const s of [
    'Would it be possible for you to share my resume with the team?',
    'Would it be possible to send my resume to the hiring team?',
    'Is it possible to get my profile in front of your recruiter?',
    'Would you mind taking a look at my resume and passing it on?',
  ]) assert.equal(hasFirstMessageAsk(s), true, s);
  for (const s of [
    'I was glad it was possible to submit my application before the deadline.',
    'I just updated my profile and will pass it on to my career advisor.',
  ]) assert.equal(hasFirstMessageAsk(s), false, s);
});

// ---- QR2-6 ----

const ev = (text) => replyEvent({ from: 'Riley Sample <riley.sample@example.com>', subject: 'Re: hello', text });

test('QR2-6 a closure the contact asks about is a question; a stated closure with a question after it still closes', () => {
  for (const s of [
    'Could you check whether the role is closed on your end before I reach out?',
    'Can you confirm the position was filled already? I can ask the recruiter.',
    'Not sure, the role was closed I think? Let me check with the recruiter and get back to you.',
  ]) assert.equal(ev(s), 'question', s);
  for (const s of [
    'Thanks for reaching out. The position has been filled, but would you like to hear about other roles?',
    'Sadly the job was closed last week, does that make sense?',
    'We are no longer hiring for that team, are you open to other teams?',
  ]) assert.equal(ev(s), 'posting-closed', s);
});

// ---- QR2-8 ----

const about = (q) => ruleCategoryOf(q, { company: 'Acme Corp', type: 'radio', options: ['Yes', 'No'] })?.about;

test('QR2-8 an appositive that describes the employer by someone else is still the employer', () => {
  for (const q of [
    'Have you ever worked for Acme Corp, a company founded by engineers?',
    'Have you ever worked for Acme Corp, a company backed by Sequoia?',
    'Have you previously been employed by Acme Corp, a company owned by Globex Holdings?',
  ]) assert.equal(about(q), 'this', q);
  for (const q of ['Have you ever worked for a firm hired by us?', 'Have you ever worked for a company owned by us?', 'Have you ever worked for a firm engaged by us to provide audit services?']) assert.equal(about(q), 'other', q);
});

// ---- QR2-9 ----

async function mergeTwice(first, second) {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({}));
    const stats = [];
    for (const [i, row] of [first, second].entries()) {
      r.write('data/pipeline.staging.md', `${row}\n`);
      stats.push((await mergePost({ dataDir: r.data, today: `2026-12-1${i}`, fetchFn: async () => { throw new Error('no network'); } })).stats);
    }
    // Round 6: a job-alert row with no employer posting waits in Pending (needs-url:<key>), no longer in Flagged.
    return { stats, flagged: sectionText(r.read('data/pipeline.md'), 'Pending').split('\n').filter((l) => l.includes('needs-url')).length };
  } finally {
    r.cleanup();
  }
}

test('QR2-9 one job from LinkedIn then Indeed is one job when the place matches; another place is another job', async () => {
  const row = (src, id, city) => line('needs-url', 'Meta', 'Software Engineer Intern', city, `src=${src}; extid=${id}; imported=2026-12-10`);
  const same = await mergeTwice(row('linkedin-alert', '4001234567', 'Menlo Park, CA'), row('indeed-alert', 'abc123def4567890', 'Menlo Park, CA'));
  assert.deepEqual([same.flagged, same.stats[1].dupCT], [1, 1]);
  const elsewhere = await mergeTwice(row('linkedin-alert', '4001234567', 'Menlo Park, CA'), row('indeed-alert', 'abc123def4567890', 'Seattle, WA'));
  assert.equal(elsewhere.flagged, 2);
  // The same aggregator with another id is still another job (QR1A-3).
  const sameSource = await mergeTwice(row('linkedin-alert', '4001', 'Menlo Park, CA'), row('linkedin-alert', '4003', 'Menlo Park, CA'));
  assert.equal(sameSource.flagged, 2);
});

// ---- QR2-10 ----

const at = (local, domain) => [local, domain].join('@');
const JOB = { title: 'Data Analyst', company: 'Globex', location: 'Austin, TX', job_id: 'abc123', site: 'indeed', link: 'https://www.indeed.com/viewjob?jk=abc123def4567890' };
const alert = (subject, snippet, jobs) => indeedRelayed({ from: `Indeed <${at('alert-x9', 'indeedemail.com')}>`, subject, snippet, jobs, links: jobs.map((j) => j.link) });

test('QR2-10 an Indeed alert with jobs whose snippet names a recent application or an assessment stays an alert', () => {
  for (const snippet of [
    'Because of your recent application to Data Analyst, Globex and 5 others are hiring.',
    'Stand out: complete an Excel assessment before you apply.',
    'Finish your Indeed application profile to apply faster.',
  ]) assert.equal(alert('Data Analyst at Globex', snippet, [JOB]), false, snippet);
  // A relayed employer message is still a relay.
  for (const snippet of ['Hi Casey, we reviewed your application and want to talk.', 'Please complete the assessment by Friday.']) assert.equal(alert('Acme Corp - Data Analyst', snippet, []), true, snippet);
});

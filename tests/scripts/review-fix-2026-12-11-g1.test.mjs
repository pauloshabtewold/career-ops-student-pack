// Fifth review fixes of 2026-12-11 (group g1). The closed-posting rule leaves "open until this position is filled"
// alone (TR-1); the scam-payment rule fires only when the student pays their own money, not on finance duties (TR-2);
// the title prefilter reads levels by the shared seniority rule, so teacher grades and nurse unit levels stay entry
// level (TR-3); years held by mentors or staff are not a requirement (TR-4); the fail audit matches its keywords on the
// reason, not on a URL inside it, and leaves duplicates out (TR-5); a WRONG audit verdict does not return a row the
// fixed rules still fail (PD-2). Invented companies and hosts; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLOSED, jdRule, requiredYears } from '../../lib/jd-rules.mjs';
import { riskRules } from '../../lib/posting-risk.mjs';
import { prefilter, titleLevel } from '../../scripts/prefilter.mjs';
import { reasonPredicate } from '../../scripts/fail-audit.mjs';
import { save as saveJd } from '../../lib/jd-store.mjs';
import { line, makeRoot, pipelineText, runScript, rowsOf, jobUrl } from '../helpers/script-harness.mjs';

test('TR-1 a posting open until the position is filled is not closed', () => {
  for (const s of [
    'Applications are accepted on a rolling basis until this position is filled.',
    'We will keep this posting open until this position has been filled.',
    'This position is filled on a rolling basis.',
    'Applications will be reviewed until the position has been filled.',
  ]) {
    assert.equal(CLOSED.test(s), false, s);
    assert.notEqual(jdRule({ text: s, location: '' }, {}), 'closed', s);
  }
});

test('TR-1 a posting that says it is closed still fails', () => {
  for (const s of ['This position has been filled.', 'This job is closed.', 'This posting is closed to new applicants.', 'We are no longer accepting applications.', 'The position has been filled. Thank you for your interest.', 'Applications are closed.']) {
    assert.equal(jdRule({ text: s, location: '' }, {}), 'closed', s);
  }
});

test('TR-2 finance, banking and procurement duties are not a payment ask', () => {
  for (const s of [
    'As a teller intern you will be required to deposit customer checks.',
    'Interns will need to send payment confirmations to clients.',
    'In this role you must pay vendor invoices on time.',
    'You will need to purchase orders in SAP for the plant.',
    'Interns are expected to buy into our mission.',
    'You will be required to wire funds between company accounts.',
  ]) assert.ok(!riskRules({ text: s, company: 'Acme Bank' }).includes('scam-payment'), s);
});

test('TR-2 the student paying their own money still fails as scam-payment', () => {
  for (const s of [
    'You must pay a $50 registration fee upfront.',
    'New hires must buy the software license before starting.',
    'You must purchase your equipment from our approved vendor before your first day.',
    'Candidates will need to purchase a laptop and training kit.',
    'Trainees are required to pay for the certification course.',
    'You will be required to send money for the starter kit.',
  ]) assert.ok(riskRules({ text: s, company: 'Acme Bank' }).includes('scam-payment'), s);
});

const CYCLE = { today: '2026-12-11', phase: 'student', terms: [], newgrad_years: [2027], internship_years: [2027], experience_ceiling_years: 1 };
const prefilterReason = (title) => prefilter({ pipelineText: pipelineText({ pending: [line(jobUrl(1), 'Example Org', title)] }), applicationsText: '', config: { dealbreakers: [] }, preset: {}, cycle: CYCLE }).join('\n');

test('TR-3 teacher grades, nurse unit levels and bare roman numerals are not seniority', () => {
  for (const t of ['Grade 4 Teacher', 'Teacher - Grade 5', 'Grade 3 Elementary Teacher', 'Nurse Resident - Level 3 NICU', 'Staff Nurse III', 'Grade 2 Teacher', 'Pharmacy Technician II', 'RN - Level II NICU']) {
    assert.doesNotMatch(prefilterReason(t), /level II|level III/, t);
  }
});

// QRF-6 (2026-12-15, owner decision): a level ladder is an unclear title level now. The prefilter writes no FAIL line
// for it; titleLevel still reads the level as the shared rule does, and triage sends that reading as a hint.
test('TR-3 engineer and analyst levels are still read as the shared rule reads them, and go to triage', () => {
  const level = (t) => titleLevel(t)?.reason ?? '';
  for (const t of ['Software Engineer III', 'Data Analyst IV', 'Level 4 Engineer']) {
    assert.match(level(t), /level III\+/, t);
    assert.equal(prefilterReason(t), '', t);
  }
  assert.match(level('Software Engineer II'), /level II without new-grad wording/);
  assert.equal(prefilterReason('Software Engineer II'), '');
  assert.doesNotMatch(level('Software Engineer I/II'), /level/);
  assert.doesNotMatch(prefilterReason('Software Engineer I/II'), /level/);
});

test('TR-4 years held by mentors or staff are not a requirement', () => {
  assert.equal(requiredYears('As an intern you will be mentored by engineers with 10+ years of experience.'), 0);
  assert.equal(requiredYears('Work alongside senior staff who have 8+ years of experience.'), 0);
  assert.equal(requiredYears('You have 3+ years of experience in Python.'), 3);
  assert.equal(requiredYears('We are looking for engineers with 5+ years of experience.'), 5);
  assert.equal(requiredYears('Candidates with 4+ years of experience in sales.'), 4);
});

test('TR-5 a keyword inside a URL does not make a reason a judgment call; duplicates stay out', () => {
  const judgment = reasonPredicate();
  assert.equal(judgment('rule duplicate of https://boards.greenhouse.io/acme/jobs/111?gh_src=paylink'), false);
  assert.equal(judgment('duplicate of https://boards.greenhouse.io/acme/jobs/111?gh_src=paylink'), false);
  assert.equal(judgment('rule duplicate: same company and title as https://www.startco.com/careers/1 on another board'), false);
  assert.equal(judgment('grad window 2025 to 2026'), true);
  assert.equal(judgment('location mismatch, see https://example.com/jobs/2'), true);
});

test('PD-2 apply keeps a WRONG row in Skipped while the fixed rules still fail it', () => {
  const r = makeRoot({ config: 'locations:\n  - New York, NY\n' });
  try {
    const seattle = jobUrl(301);
    const pay = jobUrl(302);
    const judged = jobUrl(303);
    saveJd(r.data, seattle, 'Data intern in our Seattle office. On-site only.');
    saveJd(r.data, judged, 'Data intern in New York. Graduating 2027.');
    r.write('data/pipeline.md', pipelineText({
      pending: [],
      skipped: [
        line(seattle, 'Example Robotics', 'Data Intern', 'Seattle, WA', 'triage=0.0; reason=rule location; triaged=2026-12-07'),
        line(pay, 'Example Robotics', 'Data Intern 2', 'New York, NY', 'triage=0.0; reason=rule pay: pays up to $10/hr, below your minimum $20/hr; triaged=2026-12-07'),
        line(judged, 'Example Robotics', 'Data Intern 3', 'New York, NY', 'triage=1.0; reason=grad window mismatch; triaged=2026-12-07'),
      ],
    }));
    const results = join(r.root, 'results.txt');
    writeFileSync(results, [seattle, pay, judged].map((u) => `AUDIT: WRONG | ${u} | 4.0/5 | fits`).join('\n'));
    const out = runScript('fail-audit', ['apply', results], r, { today: '2026-12-13' });
    assert.equal(out.code, 0, out.stderr);
    const text = r.read('data/pipeline.md');
    assert.deepEqual(rowsOf(text, 'Pending').map((x) => x.url), [judged]);
    const skipped = rowsOf(text, 'Skipped');
    assert.deepEqual(skipped.map((x) => x.url).sort(), [seattle, pay].sort());
    for (const row of skipped) assert.equal(row.notes.get('audited'), '2026-12-13');
    assert.equal(JSON.parse(out.stdout).returned, 1);
  } finally {
    r.cleanup();
  }
});

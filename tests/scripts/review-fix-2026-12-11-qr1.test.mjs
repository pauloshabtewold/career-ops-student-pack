// Quality review QR-1 of the fifth review's fix branches (2026-12-11). TR-2: a fee, deposit, amount, kit, uniform,
// training, equipment or "your own" ask is a payment ask even when a company, business, client, account or vendor word
// follows the verb. FD-2: an earlier-cycle row that is not applied is moved to Applied only when its URL is this posting's,
// and the moved row takes the submit date. AP-2: a combobox answer is read by the field's own key only. TR-1: "closed
// until ..." is still closed. TR-4: "<role> with N+ years" in a requirement stays a requirement. TR-3: roman levels after
// a tech role word, with a separator, are seniority. OU-2: valid contacts are kept (past-employer tags, "at scale",
// recruiters of interns and new grads, brand aliases). OU-3: a message needs a 1st-degree marker on the card. Invented
// companies and hosts; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CLOSED, jdRule, requiredYears } from '../../lib/jd-rules.mjs';
import { riskRules } from '../../lib/posting-risk.mjs';
import { prefilter, titleLevel } from '../../scripts/prefilter.mjs';
import { recordApplied } from '../../lib/shared/applied-row.mjs';
import { parseTracker, trackerIndex } from '../../lib/shared/job-filters.mjs';
import { checkSessionAnswer } from '../../lib/shared/session-answer.mjs';
import { authorizationYesNo } from '../../lib/ats-fields.mjs';
import { contactKind } from '../../lib/shared/outreach-plan.mjs';
import { profileProblem } from '../../lib/shared/linkedin-send.mjs';
import { line, pipelineText, jobUrl } from '../helpers/script-harness.mjs';

const PAY_ASKS = [
  'You must pay for the company-issued equipment.',
  'Candidates must pay the company training fee.',
  'You must purchase the company laptop through our store.',
  'You must pay the vendor for your onboarding kit.',
  'You must buy the business starter kit for $129.',
  'New hires are required to pay a one-time account activation fee of $60.',
  'Interns must purchase a company-branded uniform.',
  'Trainees must pay for company training materials.',
  'You must pay 49.99 to activate your account.',
];

test('TR-2 QR-1 a fee, kit, uniform, training, equipment or amount ask fails even after a company or vendor word', () => {
  for (const s of PAY_ASKS) assert.ok(riskRules({ text: s, company: 'Acme' }).includes('scam-payment'), s);
  for (const s of ['You must deposit customer checks daily.', 'You must pay vendor invoices on time.', 'Interns will purchase orders in SAP.', 'You will need to wire funds between company accounts.', 'Interns will need to send payment confirmations to clients.']) {
    assert.ok(!riskRules({ text: s, company: 'Acme' }).includes('scam-payment'), s);
  }
});

test('TR-1 QR-1 "closed until" is still closed; "open until selected or filled" is not', () => {
  for (const s of ['This position is closed until further notice.', 'Unfortunately this job is closed until spring.']) assert.equal(jdRule({ text: s, location: '' }, {}), 'closed', s);
  assert.equal(CLOSED.test('The position will remain open until a candidate is selected or this position has been filled.'), false);
  assert.equal(CLOSED.test('This position has been filled; when new roles open we will post them.'), true);
});

test('TR-4 QR-1 a role noun with N+ years in a requirement is still a requirement', () => {
  assert.equal(requiredYears('Qualifications: Software engineers with 4+ years of professional experience.'), 4);
  assert.equal(requiredYears('Applicants should be engineers with 5+ years of experience.'), 5);
  assert.equal(requiredYears('Ideal candidates are software engineers with 3+ years of experience.'), 3);
  assert.equal(requiredYears('Data scientists with 3+ years of industry experience are encouraged to apply.'), 3);
  assert.equal(requiredYears('As an intern you will be mentored by engineers with 10+ years of experience.'), 0);
  assert.equal(requiredYears('Senior staff who have 8+ years of experience will guide you.'), 0);
});

const CYCLE = { today: '2026-12-11', phase: 'student', terms: [], newgrad_years: [2027], internship_years: [2027], experience_ceiling_years: 1 };
const reason = (title) => prefilter({ pipelineText: pipelineText({ pending: [line(jobUrl(1), 'Example Org', title)] }), applicationsText: '', config: { dealbreakers: [] }, preset: {}, cycle: CYCLE }).join('\n');
// QRF-6 (2026-12-15, owner decision): a level ladder is an unclear title level, so the prefilter writes no FAIL line for
// it; level() is the reading triage sends as a hint, with no FAIL line beside it.
const level = (title) => (titleLevel(title)?.clear === false && reason(title) === '' ? titleLevel(title).reason : '');

test('TR-3 QR-1 roman levels after a tech role word, with separators, are seniority; teacher and nurse levels are not', () => {
  for (const t of ['SDE III', 'SWE III', 'Software Engineer, III', 'Software Engineer (III)', 'Member of Technical Staff III', 'Systems Administrator III']) assert.match(level(t), /level III\+/, t);
  for (const t of ['SDE II', 'Software Engineer - II']) assert.match(level(t), /level II without new-grad wording/, t);
  for (const t of ['Grade 4 Teacher', 'Staff Nurse III', 'Nurse Resident - Level 3 NICU', 'Software Engineer, 4 month co-op']) {
    assert.doesNotMatch(reason(t), /level II|level III/, t);
    assert.equal(titleLevel(t), null, t);
  }
  assert.doesNotMatch(reason('Software Engineer II (New Grad)'), /level/, 'level II with new-grad wording passes');
  assert.equal(titleLevel('Software Engineer II (New Grad)'), null);
});

test('FD-2 QR-1 an earlier-cycle row with no URL or another URL is refused; the same URL is moved and redated', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'qr1-applied-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  const tracker = join(root, 'data', 'applications.md');
  const nine = ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|',
    '| 5 | 2025-09-10 | Initech | Software Engineer Intern | 2.1/5 | Discarded | n | [5](reports/005-initech-2025-09-10.md) | low fit |'].join('\n');
  const submit = async (url) => {
    const calls = [];
    const run = async (script, args) => {
      calls.push([script, ...args].join(' '));
      if (script === 'reserve-report-num.mjs') return { code: 0, stdout: args.length ? '' : '011\n', stderr: '' };
      if (script === 'merge-tracker.mjs') return { code: 0, stdout: '🔄 Update: #5 Initech \u2014 Software Engineer Intern (', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };
    const res = await recordApplied({ dataRoot: root, plan: { company: 'Initech', role: 'Software Engineer Intern', url }, date: '2026-10-03', run, env: {}, cycleFrom: '2026-08-01' });
    return { res, calls };
  };
  writeFileSync(tracker, nine);
  const noUrl = await submit('https://job-boards.greenhouse.io/initech/jobs/9999');
  assert.equal(noUrl.res.state, 'failed');
  assert.equal(noUrl.res.earlierCycle, true);
  assert.ok(!noUrl.calls.some((c) => c.startsWith('set-status.mjs')), noUrl.calls.join('; '));

  const url = 'https://job-boards.greenhouse.io/initech/jobs/7005';
  writeFileSync(tracker, [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |', '|---|---|---|---|---|---|---|---|---|---|',
    `| 5 | 2025-09-10 | Initech | Software Engineer Intern | 2.1/5 | Discarded | n | - | | [greenhouse](${url}) |`,
  ].join('\n'));
  const other = await submit(`${url}1`);
  assert.equal(other.res.earlierCycle, true);
  const same = await submit(`${url}/?utm_source=x`);
  assert.deepEqual(same.res, { state: 'set', num: 5, status: 'Discarded' });
  const text = readFileSync(tracker, 'utf8');
  assert.match(text, /\| 5 \| 2026-10-03 \| Initech \|/, text);
  // After set-status the row reads Applied; with the submit date it blocks this cycle's company and title.
  const idx = trackerIndex(parseTracker(text.replace('Discarded', 'Applied')), { today: '2026-10-05', cycleFrom: '2026-08-01' });
  assert.ok(idx.applied.size > 0, 'the moved row counts as this cycle');
});

test('AP-2 QR-1 a combobox with no field key never reads a saved answer by the saved key', () => {
  const lookup = (saved) => ({ saved: (k) => ({ work_authorization: saved })[k] ?? null, means: authorizationYesNo });
  const check = (field, saved) => checkSessionAnswer({ field, value: 'Yes', source: 'saved:work_authorization', lookup: lookup(saved) });
  assert.equal(check({ label: 'Will you now or in the future require visa sponsorship?', kind: 'combobox' }, 'US citizen').ok, false);
  assert.equal(check({ label: 'Will you now or in the future require visa sponsorship?', kind: 'combobox', key: null }, 'US citizen').ok, false);
  assert.equal(check({ label: 'Are you a US citizen?', kind: 'combobox' }, 'permanent resident').ok, false);
  assert.equal(check({ label: 'Are you legally authorized to work in the US?', kind: 'combobox', key: 'work_authorization' }, 'US citizen').ok, true);
});

test('OU-2 QR-1 past-employer tags, a non-employer "at", recruiters of interns and new grads, and brand aliases keep their lane', () => {
  const kind = (headline, company = 'Acme') => contactKind({ name: 'Pat Example', company, headline });
  assert.equal(kind('Software Engineer at Acme | ex-Google'), 'early-career-engineer');
  assert.equal(kind('Software Engineer at Acme, formerly Meta'), 'early-career-engineer');
  assert.equal(kind('Building reliable systems at scale | SWE @ Acme'), 'early-career-engineer');
  assert.equal(kind('Software Engineer | Passionate about ML at the edge'), 'early-career-engineer');
  assert.equal(kind('University Recruiter for Intern and New Grad roles'), 'university-recruiter');
  assert.equal(kind('Campus Recruiter | Intern & Co-op Hiring'), 'university-recruiter');
  assert.equal(kind('Software Engineer at AWS', 'Amazon'), 'early-career-engineer');
  assert.equal(kind('Software Engineer at Facebook', 'Meta'), 'early-career-engineer');
  for (const h of ['Former SWE at Acme', 'Software Engineer at Beta Corp / ex-Acme', 'Technical Recruiting Intern at Acme', 'Software Engineer Intern at Acme', 'Software Engineer at Beta Corp', 'Former Google engineer']) {
    assert.equal(kind(h), null, h);
  }
});

test('OU-3 QR-1 a message needs a 1st-degree marker on the card; a 3rd-degree Open Profile card is refused', () => {
  const page = (card) => ({ text: `Home My Network Messaging Try Premium for $0\nContact Alpha\n${card}\nAbout\nPeople also viewed\nSam Other Connect` });
  assert.match(profileProblem('linkedin.message', page('· 3rd\nEngineer\nFollow Message More'), 'Contact Alpha'), /1st-degree/);
  assert.match(profileProblem('linkedin.message', page('Engineer\nMessage More'), 'Contact Alpha'), /1st-degree/);
  assert.equal(profileProblem('linkedin.message', page('· 1st\nEngineer\nMessage More'), 'Contact Alpha'), null);
});

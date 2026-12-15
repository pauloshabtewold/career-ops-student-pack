// Quality review QR-2 of the QR-1 fixes (2026-12-11). TR-2: an amount after an invoice, payment, check, refund or
// transaction word is the job's own work, not a payment ask. TR-4: "work(ing) with" counts as other people's years only
// when a people word follows. TR-3: V&V, IV&V and II-VI are not levels. OU-2: an "at" before a lowercase employer name
// (eBay, iRobot, bp) still names an employer. FD-2: a Date write that fails prints its real error, the remedy, and makes
// applied.mjs exit 1; a URL-less tracker's refusal says what to do when the old row is the same posting. OU-3: a message
// needs the "· 1st" badge or "1st degree connection"; a 2nd or 3rd badge refuses. Invented companies and hosts; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { requiredYears } from '../../lib/jd-rules.mjs';
import { riskRules } from '../../lib/posting-risk.mjs';
import { prefilter, titleLevel } from '../../scripts/prefilter.mjs';
import { main as appliedMain } from '../../scripts/applied.mjs';
import { appliedLine, recordApplied } from '../../lib/shared/applied-row.mjs';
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

test('TR-2 QR-2 an amount after an invoice, payment, check or refund word is work; the nine pay-to-work asks still fail', () => {
  for (const s of PAY_ASKS) assert.ok(riskRules({ text: s, company: 'Acme' }).includes('scam-payment'), s);
  for (const s of ['You must pay a $50 registration fee.', 'You must pay $150 to secure your spot.']) assert.ok(riskRules({ text: s, company: 'Acme' }).includes('scam-payment'), s);
  for (const s of [
    'You will need to pay vendor invoices of up to $10,000.',
    'You must deposit client payments of $5,000 or more within 24 hours.',
    'You will need to deposit customer checks and process refunds of $50 or less.',
  ]) assert.ok(!riskRules({ text: s, company: 'Acme' }).includes('scam-payment'), s);
});

test('TR-4 QR-2 "working with" a thing is a requirement; "work with" people who have N years is not', () => {
  assert.equal(requiredYears('Comfortable working with large datasets, having 5+ years of experience in Python.'), 5);
  assert.equal(requiredYears('Experience working with cross-functional teams with 5+ years of industry experience.'), 5);
  assert.equal(requiredYears('Strong background working with customers with 4+ years of experience in support.'), 4);
  assert.equal(requiredYears('You will work with senior engineers who have 10+ years of experience.'), 0);
  assert.equal(requiredYears('You will work alongside senior staff who have 8+ years of experience.'), 0);
  assert.equal(requiredYears('As an intern you will be mentored by engineers with 10+ years of experience.'), 0);
});

const CYCLE = { today: '2026-12-11', phase: 'student', terms: [], newgrad_years: [2027], internship_years: [2027], experience_ceiling_years: 1 };
const reason = (title) => prefilter({ pipelineText: pipelineText({ pending: [line(jobUrl(1), 'Example Org', title)] }), applicationsText: '', config: { dealbreakers: [] }, preset: {}, cycle: CYCLE }).join('\n');
// QRF-6 (2026-12-15, owner decision): a level ladder is an unclear title level, so the prefilter writes no FAIL line for
// it; level() is the reading triage sends as a hint, with no FAIL line beside it.
const level = (title) => (titleLevel(title)?.clear === false && reason(title) === '' ? titleLevel(title).reason : '');

test('TR-3 QR-2 V&V, IV&V and II-VI are not levels; SDE III and Software Engineer - II still are', () => {
  for (const t of ['Software Engineer - V&V', 'Test Engineer, V&V', 'Verification Engineer - IV&V', 'Engineer, II-VI Materials']) {
    assert.doesNotMatch(reason(t), /level II|level III/, t);
    assert.equal(titleLevel(t), null, t);
  }
  for (const t of ['SDE III', 'SWE III', 'Member of Technical Staff III', 'Software Engineer - IV']) assert.match(level(t), /level III\+/, t);
  for (const t of ['SDE II', 'Software Engineer - II']) assert.match(level(t), /level II without new-grad wording/, t);
});

test('OU-2 QR-2 a lowercase employer after "at" under another company gets no lane; "at scale" still does', () => {
  const kind = (headline, company = 'Acme') => contactKind({ name: 'Pat Example', company, headline });
  for (const h of ['Software Engineer at eBay', 'Software Engineer at iRobot', 'Software Engineer at bp']) assert.equal(kind(h), null, h);
  assert.equal(kind('Software Engineer at eBay', 'eBay'), 'early-career-engineer');
  assert.equal(kind('Building reliable systems at scale | SWE @ Acme'), 'early-career-engineer');
  assert.equal(kind('Software Engineer | Passionate about ML at the edge'), 'early-career-engineer');
});

test('OU-3 QR-2 a message needs the 1st badge; "1st" in the headline or a 2nd or 3rd badge refuses', () => {
  const page = (card) => ({ text: `Home My Network Messaging Try Premium for $0\nContact Alpha\n${card}\nAbout\nPeople also viewed\nSam Other Connect` });
  for (const card of ['· 3rd+\n1st-gen CS student | SWE Intern at Acme\nFollow Message More', '· 2nd\nSoftware Engineer at Acme | 1st place HackMIT\nFollow Message More', '· 3rd\n1st Lt, US Army Reserve | Engineer at Acme\nFollow Message More', '1st-gen CS student\nFollow Message More']) {
    assert.match(profileProblem('linkedin.message', page(card), 'Contact Alpha'), /1st-degree/, card);
  }
  assert.equal(profileProblem('linkedin.message', page('· 1st\nEngineer\nMessage More'), 'Contact Alpha'), null);
  assert.equal(profileProblem('linkedin.message', page('1st degree connection\nEngineer\nMessage More'), 'Contact Alpha'), null);
});

const HEADER = ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |', '|---|---|---|---|---|---|---|---|---|---|'];
const URL = 'https://job-boards.greenhouse.io/initech/jobs/7005';
const stubRun = (tracker) => async (script, args) => {
  if (script === 'reserve-report-num.mjs') return { code: 0, stdout: args.length ? '' : '011\n', stderr: '' };
  if (script === 'merge-tracker.mjs') return { code: 0, stdout: '🔄 Update: #5 Initech \u2014 Software Engineer Intern (', stderr: '' };
  if (script === 'set-status.mjs') writeFileSync(tracker, readFileSync(tracker, 'utf8').replace('| Discarded |', '| Applied |'));
  return { code: 0, stdout: '', stderr: '' };
};

test('FD-2 QR-2 a failed locked Date write prints its real error and the remedy, and applied.mjs exits 1', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'qr2-applied-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  const tracker = join(root, 'data', 'applications.md');
  writeFileSync(tracker, [...HEADER, `| 5 | 2025-09-10 | Initech | Software Engineer Intern | 2.1/5 | Discarded | n | - | | [greenhouse](${URL}) |`].join('\n'));
  // The upstream module the child imports: its lock times out.
  writeFileSync(join(root, 'tracker-utils.mjs'), "export async function openTrackerTransaction() { throw new Error('lock timeout after 60000ms'); }\n");
  const lines = [];
  const code = await appliedMain(['--root', root, '--company', 'Initech', '--role', 'Software Engineer Intern', '--url', URL], { say: (l) => lines.push(l), today: () => '2026-10-03', trackerRun: stubRun(tracker) });
  const out = lines.join('\n');
  assert.equal(code, 1, out);
  assert.match(out, /lock timeout after 60000ms/, out);
  assert.match(out, /set the Date of row #5 to 2026-10-03/, out);
  assert.doesNotMatch(out, /Node\.js v\d/, out);
});

test('FD-2 QR-2 N1 a refusal for a URL-less row says how to proceed when it is the same posting', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'qr2-n1-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  const tracker = join(root, 'data', 'applications.md');
  writeFileSync(tracker, ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|',
    '| 5 | 2025-09-10 | Initech | Software Engineer Intern | 2.1/5 | Evaluated | n | - | low fit |'].join('\n'));
  const res = await recordApplied({ dataRoot: root, plan: { company: 'Initech', role: 'Software Engineer Intern', url: URL }, date: '2026-10-03', run: stubRun(tracker), env: {}, cycleFrom: '2026-08-01' });
  assert.equal(res.earlierCycle, true);
  const msg = appliedLine(res, { company: 'Initech', role: 'Software Engineer Intern' });
  assert.match(msg, /if #5 is this same posting, run node set-status\.mjs --row 5 Applied and set the Date of row #5 to 2026-10-03/, msg);
});

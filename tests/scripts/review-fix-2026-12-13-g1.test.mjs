// Review 2026-12-13, group g1. The free triage rules stay strict on real closed notices, fee asks and years
// requirements, but no longer drop live postings on common "until such time as / in the event / or the position has
// been filled" wordings (TR-1, FX-5), on the team's own purchasing and teller or payments work (TR-2, FX-1, TR-3), on
// years other people hold (TR-7) while keeping years asked of the reader (FX-6), and on a dealbreaker the posting
// negates (TR-10). Invented companies; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anyDealbreaker, jdRule, requiredYears } from '../../lib/jd-rules.mjs';
import { riskRules } from '../../lib/posting-risk.mjs';

const live = [
  'This posting will remain open until such time as the position has been filled.',
  'Applications will be accepted until such time as the position has been filled.',
  'Applications will be reviewed as soon as this position is filled.',
  'This posting may close early if we receive a high volume of applications or the position has been filled.',
  'The posting may be removed once a candidate is selected or the position has been filled.',
  'Applications may close before the stated date when enough applications are received or the position has been filled.',
  'The University reserves the right to close this posting early in the event the position has been filled.',
  'In the event the position has been filled, your application will be kept on file.',
  'Accepting applications through March 1 or whenever the position has been filled.',
  'If the job posting has expired, please check our careers page.',
  'Applications have closed for our 2025 cohort; we are now hiring for Summer 2026.',
];
const closedNotices = [
  'This position has been filled.', 'This job is closed.', 'We are no longer accepting applications.',
  'After careful review, the position has been filled.', 'We regret that after careful consideration the position has been filled.',
  'Applications have closed for the 2026 Summer Internship.', 'If you are seeing this page, the job posting has expired.',
];

test('TR-1 and FX-5: "until such time as", "as soon as", "in the event", "whenever" and if/once/when chains are live wordings; closed notices still close', () => {
  for (const s of live) assert.notEqual(jdRule({ text: s, location: '' }, {}), 'closed', s);
  for (const s of closedNotices) assert.equal(jdRule({ text: s, location: '' }, {}), 'closed', s);
});

const scam = (s) => riskRules({ text: s, company: 'Acme Bank' }).includes('scam-payment');

test('TR-2 and FX-1: attention, reminders, teller cash, the team\'s own purchasing and work boots are not a payment ask', () => {
  for (const s of [
    'Interns must pay meticulous attention to detail when calibrating lab equipment.',
    'You must pay particular attention to detail when handling customer payments.',
    'Interns will need to send payment reminders to customers.',
    'You will be required to deposit cash and checks at the branch each afternoon.',
    'Interns will need to purchase materials and supplies for the lab within budget.',
    'You are expected to buy supplies for team events.',
    'You must purchase software licenses through our procurement system.',
    'You will need to purchase equipment for the new research lab.',
    'You are required to purchase your own steel-toed boots.',
    'Purchase lab equipment and consumables as needed',
    'Buy the materials for each job site and keep receipts',
    'You will need to purchase office supplies for the team.',
    'Interns will be required to purchase materials and supplies for job sites.',
    'You will need to buy software licenses for the department.',
    'You must purchase parts and tools for the maintenance crew.',
    'Interns will need to purchase training materials for new hires.',
  ]) assert.equal(scam(s), false, s);
});

test('TR-2: a fee, a kit, an amount, the seeker\'s own gear or the employer\'s vendor is still a payment ask', () => {
  for (const s of [
    'You must pay a $50 registration fee upfront.',
    'Candidates will need to purchase a laptop and training kit.',
    'You will be required to send money for the starter kit.',
    'Buy the starter kit for $99 before your first day.',
    'You must purchase equipment for your home office from our approved vendor.',
    'Interns will need to purchase the training kit for the team for $200.',
    'Interns will need to purchase equipment for the lab for $300.',
    'You are required to purchase your own laptop.',
    'You must purchase your own boots for a $40 fee.',
    'Pay a $60 registration fee.',
    'Purchase the equipment as needed from our approved vendor.',
  ]) assert.equal(scam(s), true, s);
});

test('TR-3: payments engineering, teller, cashier and survey-perk sentences naming wire transfers, gift cards or cashier\'s checks are not a scam', () => {
  for (const s of [
    'You will build APIs for wire transfer and ACH rails, and you must write clean, tested code.',
    'Our team owns gift card issuance; experience with Java is required.',
    'Work on the payments platform (ACH, wire transfer, card) and confirm settlement data is correct.',
    'Must be detail-oriented when reviewing wire transfer requests.',
    'Initiate wire transfer and ACH payment requests for approval.',
    "Must be able to process a cashier's check at the teller line.",
    'Cashiers must follow gift card procedures.',
    'Sell and activate gift cards at the register; cash handling experience required.',
    'Responsible for wire transfer reconciliation; must be detail oriented.',
    'Earn a $50 gift card for completing our candidate survey.',
    'Build secure wire transfer services for our bank clients.',
  ]) assert.equal(scam(s), false, s);
});

test('TR-3: paying, buying or sending by wire transfer, gift card or cashier\'s check is still a scam', () => {
  for (const s of [
    'Payment is accepted only in gift cards.',
    'Training costs $300; payment accepted only by wire transfer or Bitcoin.',
    'A wire transfer of $150 is required for the training kit.',
    'Gift cards are the only accepted form of payment for the starter kit.',
    'Get the gift cards from Walmart and email the card numbers.',
    'Reply with the gift card codes to confirm your position.',
    'Buy three gift cards and send us the codes to reserve your laptop.',
    'Send a wire transfer of $200 to our office.',
    'You must pay by wire transfer before your start date.',
    'Payment by wire transfer is required.',
    "You must send a cashier's check to our office.",
    'A wire transfer is required to secure your spot.',
    'Interns must purchase gift cards for onboarding.',
  ]) assert.equal(scam(s), true, s);
});

test('TR-7: years held by a senior engineer, attorneys, a director, account managers or underwriters are not the reader\'s', () => {
  for (const s of [
    'Each intern works with a senior engineer with 8+ years of experience.',
    'Interns shadow attorneys with 10+ years of litigation experience.',
    'Report to a Director with 12+ years of experience in finance.',
    'You will support account managers who have 5+ years of experience.',
    'Sit with underwriters averaging 6+ years in the industry.',
    'Collaborate with product managers (5+ years experience) to ship features.',
  ]) assert.equal(requiredYears(s), 0, s);
});

test('FX-6: years set off from the people by a comma, or asked of the reader, stay a requirement', () => {
  for (const [s, n] of [
    ['Comfortable working with engineers and product managers, with 3+ years of experience in data analysis.', 3],
    ['Experience working with software engineers, having 4+ years of professional experience.', 4],
    ['Qualifications: Software engineers with 4+ years of experience.', 4],
    ['Applicants should be engineers with 5+ years of experience.', 5],
    ['You should be one of those managers who have 5+ years of experience.', 5],
    ['Experience working with large datasets, having 5+ years of experience.', 5],
    ['You have 3+ years of experience in Python.', 3],
    ['We are looking for engineers with 5+ years of experience.', 5],
  ]) assert.equal(requiredYears(s), n, s);
});

test('TR-10 K: a dealbreaker in a sentence that negates it does not fail the posting; a plain one still does', () => {
  const student = { never: ['unpaid', 'commission[- ]only', 'clearance'] };
  for (const s of [
    'This is a paid internship; we do not offer unpaid positions.',
    'This role is not commission-only.',
    'Interns are paid hourly. Unpaid overtime is never expected.',
    'No security clearance required.',
    'Security clearance is not required.',
  ]) {
    assert.equal(jdRule({ text: s, location: '' }, student), null, s);
    assert.equal(anyDealbreaker(student.never, s), false, s);
  }
  for (const s of [
    'This is an unpaid internship.',
    'Compensation is commission only.',
    'Must obtain a security clearance.',
    'This internship is unpaid and does not include housing.',
    'Unpaid, no stipend.',
    'We do not offer housing. This role is unpaid.',
    'No relocation help; active clearance required.',
  ]) assert.equal(jdRule({ text: s, location: '' }, student), 'never keyword', s);
  assert.equal(anyDealbreaker(student.never, 'Unpaid Marketing Intern'), true);
});

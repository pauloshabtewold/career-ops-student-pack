// Quality review qr-2 of the 2026-12-13 fixes. The same free rules were patched three times, each pass fixing the
// sentences in front of it and breaking nearby ones. So each rule here has one table: every sentence the g1/g2/g3 tests,
// qr-1a, qr-1b and qr-2 used for it, with the answer it must give. A change to a rule must keep the whole table.
// QR2-1 and QR2-7: the scam-payment rule (posting-risk). QR2-2: closed notices. QR2-3: negated dealbreakers. QR2-4: the
// language rule. QR2-5: the agency rule. QR2-6: the posted base range behind the salary answer (owner rule: the
// posting max when it is below the target, the posting min when it is above it, never a bonus, stipend or relocation
// figure). Invented companies; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anyDealbreaker, jdRule } from '../../lib/jd-rules.mjs';
import { riskRules } from '../../lib/posting-risk.mjs';
import { missingLanguage, staffingAgency } from '../../lib/shared/job-filters.mjs';
import { postedRange, salaryAnswer } from '../../lib/shared/form-answers.mjs';

const check = (rows, f) => {
  const wrong = rows.filter(([input, want]) => JSON.stringify(f(input)) !== JSON.stringify(want)).map(([input, want]) => `${JSON.stringify(input)}: want ${JSON.stringify(want)}, got ${JSON.stringify(f(input))}`);
  assert.deepEqual(wrong, []);
};

const SCAM_TABLE = [
  // Asks for the seeker's money: must fire.
  ...[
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
    'Assistants must be able to purchase gift cards for our clients and be reimbursed the same day.',
    'Payments to the vendor are required via wire transfer.',
    "Confirm receipt of the cashier's check and send the balance to our vendor.",
    'Candidates must purchase equipment for their home office before training begins.',
    'Selected interns must purchase a laptop and software for the project.',
    'New hires must buy equipment for the remote team from our approved vendor.',
    'Candidates are required to purchase the training materials as needed.',
    'You must purchase scrubs from our vendor before your first day.',
    'Interns must purchase software for the department and will be reimbursed after the first paycheck.',
    'Your manager will ask you to purchase gift cards for our customers.',
    'Interns are required to buy gift cards for team events and send photos of the codes.',
    'Send us the code from the back of the gift card.',
    'Gift card payment is mandatory for onboarding.',
    'You must purchase a starter laptop for the team.',
    'New hires must purchase the onboarding equipment for the team within budget.',
    'Buy equipment for the project as needed and send receipts to HR.',
    'Purchase equipment for the team; reimbursement will follow after you start.',
    'Selected candidates must purchase equipment for the department before they start.',
    'New hires must purchase equipment for employees before they start.',
    'Selected applicants must purchase a laptop for the site.',
  ].map((s) => [s, true]),
  // The job's own purchasing, payments, teller, treasury or retail work: must pass.
  ...[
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
    'Interns must purchase supplies for patient care units.',
    'Interns will need to purchase supplies for the research group.',
    "You will need to purchase materials for the school's art program.",
    'You will be expected to buy equipment for the laboratory within the approved budget.',
    'Interns must pay careful attention to every customer request.',
    'You must pay close and careful attention to detail.',
    'You are required to wear your own steel-toed boots.',
    'You must purchase your own non-slip shoes.',
    'You must purchase a pair of scrubs in navy blue.',
    'You will need to deposit customer cash and checks daily.',
    'Must be comfortable processing wire transfer requests.',
    'Interns will need to purchase equipment for the client site.',
    'Confirm wire transfer details with the treasury team before release.',
    'Verify and confirm wire transfer requests from clients by phone to prevent fraud.',
    'Assist with gift card reconciliation and send the balance report to finance.',
    'Tellers process wire transfer requests and send the remainder of the cash drawer to the vault.',
  ].map((s) => [s, false]),
];

const CLOSED_TABLE = [
  ...[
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
    'Applications have closed for the 2026 Summer Internship; now open for 2027 applications.',
    'This posting may close early if we receive a high volume of applications, or the position has been filled.',
    'This vacancy may close early when sufficient applications are received, or the position has been filled.',
    'This posting will close when we receive 200 applications, or when the position has been filled.',
    'The posting may be removed early, once a candidate is selected or the position has been filled.',
    'Applications will be reviewed on a rolling basis until 5pm, March 1, or until the position has been filled.',
    'We may close this posting if we receive many qualified applicants, or if the position has been filled.',
    'Applications have closed for the spring round; we are now accepting applications for the next round.',
  ].map((s) => [s, false]),
  ...[
    'This position has been filled.',
    'This job is closed.',
    'We are no longer accepting applications.',
    'After careful review, the position has been filled.',
    'We regret that after careful consideration the position has been filled.',
    'Applications have closed for the 2026 Summer Internship.',
    'If you are seeing this page, the job posting has expired.',
    'Thank you for your interest. When we reviewed applications, we received many, and the position has been filled.',
    'When we reviewed applications, we received many, and the position has been filled.',
    'If you applied, thank you; the position has been filled.',
    'If you applied, thank you, and the position has been filled.',
    'Upon review, the position has been filled.',
    'We regret to say that once again the position has been filled.',
    'Applications have closed and we are not now accepting new submissions.',
    'Applications have closed. We are now hiring for 2027.',
    'This job posting has expired.',
    'The job posting has expired.',
    'Applications are closed; check back when we are now hiring again.',
    'Applications have closed for 2026; we are not hiring now, open roles will be posted later.',
    "Applications have closed for this role, and we're now hiring for other teams only in Europe.",
    'When the deadline passed, applications closed and this position has been filled.',
  ].map((s) => [s, true]),
];

// [dealbreaker, sentence, hits]
const NEVER_TABLE = [
  ['unpaid', 'This is a paid internship; we do not offer unpaid positions.', false],
  ['commission[- ]only', 'This role is not commission-only.', false],
  ['unpaid', 'Interns are paid hourly. Unpaid overtime is never expected.', false],
  ['clearance', 'No security clearance required.', false],
  ['clearance', 'Security clearance is not required.', false],
  ['unpaid', "We don't offer any unpaid internships.", false],
  ['clearance', 'This role does not require an active clearance.', false],
  ['clearance', 'No active security clearance required.', false],
  ['clearance', 'This role does not require an active security clearance.', false],
  ['clearance', 'No prior government clearance needed.', false],
  ['clearance', 'Candidates are not required to hold a clearance.', false],
  ['unpaid', 'This is an unpaid internship.', true],
  ['commission[- ]only', 'Compensation is commission only.', true],
  ['clearance', 'Must obtain a security clearance.', true],
  ['unpaid', 'This internship is unpaid and does not include housing.', true],
  ['unpaid', 'Unpaid, no stipend.', true],
  ['unpaid', 'We do not offer housing. This role is unpaid.', true],
  ['clearance', 'No relocation help; active clearance required.', true],
  ['clearance', 'Candidates without an active security clearance will not be considered.', true],
  ['clearance', 'Applicants who do not hold an active clearance cannot be considered.', true],
  ['clearance', 'No candidates will be considered without clearance.', true],
  ['unpaid', 'There is no compensation for this unpaid position.', true],
  ['unpaid', 'This internship offers no stipend and is unpaid.', true],
  ['clearance', 'Please do not apply without an active Secret clearance.', true],
  ['clearance', 'Not open to candidates without an active TS clearance.', true],
  ['clearance', 'Applicants without a current clearance need not apply.', true],
  ['clearance', 'You cannot start without an active clearance.', true],
];

// [sentence, language asked for the user does not speak (spoken: english), or null]
const LANGUAGE_TABLE = [
  ['Fluency in Spanish required.', 'spanish'],
  ['Must be bilingual in Spanish and English.', 'spanish'],
  ['Native-level German is required.', 'german'],
  ['Business-level Japanese proficiency is a must.', 'japanese'],
  ['Fluency in Spanish required, and all candidates are encouraged to apply.', 'spanish'],
  ['Must be fluent in Spanish, and we provide on-the-job training.', 'spanish'],
  ['Native-level Japanese required, we offer relocation and Japanese language classes to family members', 'japanese'],
  ['Spanish fluency required - an asset to our team.', 'spanish'],
  ['Bilingual Spanish required; welcome bonus.', 'spanish'],
  ['Bilingual Spanish required, welcome to apply.', 'spanish'],
  ['Fluent Spanish is required. Bilingual candidates encouraged.', 'spanish'],
  ['Bilingual Spanish speakers are encouraged to apply.', null],
  ['Bilingual (English/Spanish) candidates strongly encouraged to apply.', null],
  ['Bilingual in Spanish a strong plus.', null],
  ['Bilingual Spanish/English is an asset.', null],
  ['We offer free Spanish proficiency classes to all employees.', null],
  ['Fluency in Spanish, while not required, is a plus.', null],
  ['Spanish fluency is not required, but bilingual candidates are encouraged to apply.', null],
  ['Bilingual Spanish is a plus but not required.', null],
  ['Fluent Spanish preferred, not required.', null],
  ['Spanish not required; bilingual applicants welcome.', null],
  ['Bilingual Spanish speakers are encouraged to apply, though it is not a must.', null],
  ['Proficiency in Spanish is preferred; English required.', null],
  ['Must be fluent in English; Spanish is a plus.', null],
  ['Required: fluent English. Preferred: fluent Spanish.', null],
  ['Fluency in English required, Spanish a plus.', null],
  ['Fluent English is a must, Spanish welcome.', null],
  ['Must be fluent in English and Spanish is a plus.', null],
  ['Bilingual Spanish/English required for client-facing roles - a big plus for all others.', null],
  ['Must be fluent in English, Spanish, and Portuguese.', 'spanish'],
  ['Must be bilingual, English and Spanish.', 'spanish'],
  ['Proficient in reading, writing, and speaking Japanese.', 'japanese'],
  ['Must be fluent, both written and spoken, in Mandarin.', 'mandarin'],
  ['Must have fluency (written, verbal) in Korean.', 'korean'],
  ['Requirements: fluent, professional-level French.', 'french'],
];

// [[company, text], agency reason or null]
const NAME = (c) => `company name reads as an agency (${c})`;
const CLIENT = 'posted by an agency for an unnamed client';
const AGENCY_TABLE = [
  ...['Bright Staffing Group', 'Express Personnel', 'Acme Personnel Services, Inc.', 'Apex Placement Agency', 'Hays Recruitment', 'Tech Talent Solutions', 'Personnel Plus Inc', 'Personnel Solutions Group', 'Personnel Network LLC', 'Placement Pros'].map((c) => [[c, ''], NAME(c)]),
  ...['Office of Personnel Management', 'U.S. Office of Personnel Management', 'Navy Personnel Command', 'Personnel Board of Jefferson County', 'Placement Labs', 'Personnel Decisions Research Institutes', 'Personnel Data Systems'].map((c) => [[c, ''], null]),
  ...[
    'We are hiring on behalf of our client, a fintech.',
    'Our client, a leading bank, is seeking a summer analyst.',
    'We are recruiting on behalf of one of our clients.',
    'We are a staffing agency placing interns.',
    'Our client is a growing healthcare company located in Boston.',
    'This position is for one of our clients in the fintech industry.',
    'We are partnering with our client, a Fortune 500 company, to find a Data Analyst Intern.',
  ].map((t) => [['Fabrikam', t], CLIENT]),
  ...[
    ['Deloitte', 'As an intern you may be staffed on a project for one of our clients.'],
    ['Deloitte', 'Last summer our interns helped our client, a global retailer, redesign its supply chain.'],
    ['Deloitte', 'You will work on behalf of a client in the public sector.'],
    ['Deloitte', 'You will partner with a client to find new growth opportunities.'],
    ['Accenture', 'Interns partner with our client to find ways to cut costs in their supply chain.'],
    ['BCG', 'Our client is a Fortune 500 bank; interns build their data models.'],
    ['Bain', 'Our client, a top-10 insurer, relies on our analysts every week.'],
  ].map((ct) => [ct, null]),
];

// [posting text, posted range or null, salary answer for a $120K - $140K target ("Desired salary")]
const yr = (min, max) => ({ min, max, unit: 'year', hourly: false });
const hr = (min, max) => ({ min, max, unit: 'hour', hourly: true });
const TARGET = '$120K - $140K';
const SALARY_TABLE = [
  ['The base salary range for this role is $90,000 - $110,000 plus equity.', yr(90000, 110000), '$110,000'],
  ['Compensation: $120,000 - $150,000 + bonus + equity', yr(120000, 150000), TARGET],
  ['The hourly rate for this internship is $40 - $50 per hour, with a housing stipend', hr(40, 50), TARGET],
  ['The salary range is $85,000-$95,000/yr and eligible for relocation assistance', yr(85000, 95000), '$95,000'],
  ['Pay: $25 - $32 per hour plus a housing stipend', hr(25, 32), TARGET],
  ['Base salary: $90,000 - $110,000. Sign-on bonus (paid after 90 days): $10,000 - $20,000', yr(90000, 110000), '$110,000'],
  ['Base salary: $150,000 - $170,000, plus equity', yr(150000, 170000), '$150,000'],
  ['$1,000 - $2,000 signing bonus. Base salary: $120,000 - $150,000', yr(120000, 150000), TARGET],
  ['Salary range: $90,000 - $110,000 (excluding bonus and equity).', yr(90000, 110000), '$110,000'],
  ['Base salary: $90,000 - $110,000, bonus eligible.', yr(90000, 110000), '$110,000'],
  ['Annual base salary of $90,000 - $110,000, not including bonus.', yr(90000, 110000), '$110,000'],
  ['The base pay range is $90,000 - $110,000, plus equity and benefits.', yr(90000, 110000), '$110,000'],
  ['Base salary range $90,000 - $110,000 (base only; bonus and equity are separate).', yr(90000, 110000), '$110,000'],
  ...[
    'Sign-on bonus (paid after 90 days): $10,000 - $20,000',
    'Annual bonus, $10,000 - $20,000 depending on performance',
    'We offer a relocation package, $10,000 - $15,000, paid on your first day.',
    'Interns get $15,000 - $25,000 (relocation allowance)',
    'Signing bonus, $15,000 - $25,000',
    'Hiring bonus (one-time) $15,000 - $25,000',
    'Monthly housing allowance, $2,000 - $3,000 per month',
    'We offer $15,000 - $25,000, paid as a signing bonus.',
    'Signing bonus: $5,000 - $10,000',
    'A relocation stipend of $2,000 - $5,000 is offered',
    '$15,000 - $25,000 signing bonus, paid in the first month',
    'Equity grant: $50,000 - $100,000 in RSUs',
    'Salary plus a signing bonus of $10,000 - $20,000',
    'Stipend $8,000 - $10,000 per month',
    'Bonus: $10,000 - $20,000 and salary',
    'Relocation: $10,000 to $15,000 and a salary of competitive',
    'Signing bonus of $10,000 - $20,000 plus a base salary of $100,000.',
    'The target bonus is $10,000 - $20,000 and the base is competitive.',
    'Stipend: $5,000 - $8,000 with housing.',
  ].map((s) => [s, null, TARGET]),
];

test('QR2-1 QR2-7 scam-payment table: the seeker\'s money fires, the job\'s own purchasing, payments and teller work pass', () => {
  check(SCAM_TABLE, (s) => riskRules({ text: s, company: 'Acme Bank' }).includes('scam-payment'));
});

test('QR2-2 closed table: live boilerplate (", or the position has been filled" included) is not closed; real notices are', () => {
  check(CLOSED_TABLE, (s) => jdRule({ text: s, location: '' }, {}) === 'closed');
});

test('QR2-3 dealbreaker table: a negation with up to two modifiers negates; an exclusion or another noun\'s negation hits', () => {
  for (const [w, s, hit] of NEVER_TABLE) {
    assert.equal(anyDealbreaker([w], s), hit, s);
    assert.equal(jdRule({ text: s, location: '' }, { never: [w] }), hit ? 'never keyword' : null, s);
  }
});

test('QR2-4 language table: a requirement fires only for the language in its own clause', () => {
  check(LANGUAGE_TABLE, (s) => missingLanguage(s, ['english']));
});

test('QR2-5 agency table: staffing names and unnamed-client hiring fire; consulting client work and named employers pass', () => {
  check(AGENCY_TABLE, ([c, t]) => staffingAgency(c, t));
});

test('QR2-6 salary table: a base range with an exclusion or eligibility note is read; bonus, stipend and relocation ranges never are', () => {
  const field = { label: 'Desired salary', type: 'text' };
  check(SALARY_TABLE.map(([s, range]) => [s, range]), (s) => postedRange(s));
  check(SALARY_TABLE.map(([s, , answer]) => [s, answer]), (s) => salaryAnswer({ target_range: TARGET }, field, { posted: postedRange(s) }));
});

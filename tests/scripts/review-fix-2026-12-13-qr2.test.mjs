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
    // qr-3 (QR3-3, QR3-4) and fresh asks: a fee or deposit stated as a noun, a tablet or similar device, a sentence that
    // opens with a send verb on the money itself.
    'A refundable deposit of $250 is required to reserve your training seat.',
    'A $40 application processing fee is required.',
    'A refundable equipment deposit of $300 is due before your start date.',
    'New hires must purchase a tablet for the site.',
    'Selected applicants must purchase a tablet for the clinic before they begin.',
    'Interns must buy a MacBook for the office before they start.',
    'Selected candidates will be asked to purchase an iPad for training purposes.',
    'An onboarding fee of $75 is due before your first day.',
    'A training deposit is required to hold your seat in the cohort.',
    'A $150 equipment fee is payable before you start.',
    'Interns must buy a Chromebook for the office before starting.',
    'New hires are asked to purchase an iPad for the clinic.',
    'Send us a wire transfer for the starter kit.',
    'Send the payment by wire transfer to our vendor.',
    'Please send your gift card codes to our HR coordinator.',
    'Pay the processing fee with a gift card from any store.',
    'Wire the deposit to our account to confirm your spot.',
    'Confirm the position by sending a wire transfer of $100.',
    // qr-fu (FU-1, FU-2, FU-17) and fresh: a buy, scratch-off or code report on the money form, a purpose clause on the
    // seeker's account, a confirm sent to the employer, a sent cashier's check, and paying for the seeker's own things.
    'After your interview you will receive instructions to buy gift cards for the office.',
    'Scratch off the back of each gift card and report the numbers to your supervisor.',
    'Upon confirmation, buy $500 in gift cards and text photos of them to me.',
    'After purchasing the gift cards, send the confirmation to HR.',
    'Send the gift card details to the hiring team to activate your account.',
    'Please send your wire transfer confirmation to our payroll team to activate your account.',
    'Confirm the wire transfer to our onboarding team to finalize your start date.',
    "We will mail you a cashier's check. Once it clears, buy the equipment and send the remaining balance back via Zelle.",
    'Buy two $50 Apple gift cards and text the codes to the recruiter.',
    'Before your start date, purchase $300 in gift cards and send photos of the receipts to me.',
    'Scratch off the silver strip on each gift card and email the numbers to our office.',
    'After buying the gift cards, report the numbers to your onboarding manager.',
    'Please send your gift card confirmation to our HR team to finalize your onboarding.',
    'Confirm the wire transfer to us before your first shift.',
    'We will send you a certified check; after you deposit it, send the rest to our vendor.',
    "You will receive a cashier's check; once it clears, buy your equipment from our supplier.",
    'Gift cards will be used to pay for your training materials.',
    'No interview fee is required, but you must buy gift cards for your equipment.',
    'A gift card payment is needed to activate your account.',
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
    // qr-3 (QR3-1, QR3-2, QR3-3) and fresh duties: skills, monitoring, reports and retail programs on a money form,
    // confirming details or receipt, a send verb on a work document, and fees that are no hire's payment.
    'Experience with wire transfer and ACH is a plus.',
    'Knowledge of wire transfer regulations (Reg J, UCC 4A) is a plus.',
    'Monitor wire transfer activity for anomalies.',
    'Interns analyze wire transfer patterns to detect money laundering.',
    'Draft wire transfer instructions for review.',
    'Gift card sales experience preferred.',
    'Prepare monthly gift card liability reports.',
    'Create gift card promotions for the holiday season.',
    'Analyze gift card sales data and present findings to leadership.',
    'Confirm the wire transfer details with the treasury team before release.',
    'Confirm a wire transfer request with the client by phone before processing.',
    'Verify and confirm the wire transfer requests from clients by phone to prevent fraud.',
    'Help customers confirm the balance on their gift card.',
    'Confirm receipt of the incoming wire transfer and notify the client.',
    'Coordinate outgoing wire transfers and confirm the receipt of wire transfer confirmations from the bank.',
    'Send wire transfer confirmations to clients after approval.',
    'Send gift card orders to the fulfillment vendor each morning.',
    'Direct deposit is required for payroll.',
    'A security deposit is required for company housing.',
    'Membership fees are due monthly for gym access.',
    'A $25 parking permit fee is required.',
    'Exam fees are required for the CPA and are reimbursed by the firm.',
    'Familiarity with payment rails such as ACH, wire transfer, and RTP.',
    'Experience in gift card or stored-value programs.',
    'Confirm receipt of each wire transfer and update the cash ledger.',
    'Experience with gift card fraud prevention is a plus.',
    'Monitor daily wire transfer volumes and flag exceptions.',
    'Prepare gift card liability reconciliations for month-end close.',
    'Confirm the wire transfer cutoff times with the operations desk.',
    'Send wire transfer reports to the controller by noon.',
    "Knowledge of cashier's check processing is preferred.",
    'Track gift card promotions and report results to marketing.',
    'Interns are asked to purchase supplies for the lab within budget.',
    'Our team will provide a tablet for every field intern.',
    'Familiarity with wire transfer rails such as Fedwire is helpful.',
    // qr-fu (FU-3, FU-4) and fresh: a negated or employer-paid fee, and treasury, AP, retail and front-desk duties with
    // no act by the seeker.
    'No application fee is required.',
    'We never charge candidates: no application fee is required at any stage of our hiring process.',
    'No deposit is required to reserve your seat in the program.',
    'Training fees are payable by the company for all approved certifications.',
    'No fee or deposit is required before you start.',
    'Confirm the wire transfer amount against the invoice before release.',
    'Escalate wire transfer exceptions to the supervisor on duty.',
    'Track gift card inventory at the front desk.',
    'Verify wire transfer callbacks per bank policy.',
    'Send wire transfer notifications to the controller each morning.',
    'Pay vendor invoices by wire transfer in Oracle.',
    'Load gift cards for customers at the service desk.',
    'There is no application fee and no deposit is required.',
    'Equipment fees are payable by the employer, not the intern.',
    'Escalate gift card exceptions to the store manager.',
    'Reconcile wire transfer exceptions daily in the treasury system.',
    'Send wire transfer notifications to clients after each release.',
    'Audit gift card inventory at month end.',
    'Help customers purchase gift cards at the front register.',
    'Pay supplier invoices by wire transfer through the AP system.',
    'Load gift cards for guests at the concierge desk.',
    'Review wire transfer callbacks for compliance.',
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
    // qr-3 (QR3-5) and fresh: present-tense "is filled" that says how a job is filled, and live boilerplate with the
    // new nouns.
    'This position is filled on a temporary basis not to exceed one year.',
    'This position is filled at the GS-05 level with promotion potential to GS-07.',
    'This position is filled under Schedule A authority.',
    'This job is filled through a competitive process.',
    'This position is filled through the merit promotion process.',
    'This job is filled on a permanent basis.',
    'This role is filled by a rotating intern each semester.',
    'Applications are accepted until the role has been filled.',
    'We will keep this posting open until the internship has been filled.',
    'This vacancy is filled under the Pathways Program.',
    'This opening will close once the requisition has been filled.',
    'The position is filled at the GS-07 level.',
    // qr-fu (FU-7) and fresh: a closing rule stated before when, once, after, on or at is live.
    'The vacancy is closed when 50 applications have been received.',
    'The requisition is closed after 100 applicants apply.',
    'This posting is closed once the position is filled.',
    'This posting is closed at 5 p.m. on March 1.',
    'The position is closed on the date shown above.',
    'This opportunity is filled through a competitive process.',
    'This role is now filled on a rotating basis each term.',
    'Applications will be accepted until this opportunity has been filled.',
    // review 2026-12-14 TR-13: the fetch's closed line counts only as a whole line of its own, as fetch-jd writes it.
    'If the portal shows "Applications closed (canApply: false)", refresh the page.',
    'Applications closed (canApply: false) only for the 2025 cohort; the 2026 cohort is open.',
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
    // qr-3 (QR3-5, QR3-6) and fresh notices.
    'This position is filled.',
    'This position is filled, thank you for applying.',
    'This role has been filled.',
    'This internship has been filled.',
    'The job you are looking for is no longer available.',
    'This role has been closed.',
    'The internship has been filled.',
    'This opening has been filled. Thank you for your interest.',
    'This vacancy is closed.',
    'The requisition has been filled.',
    'Sorry, the job you are looking for is no longer available.',
    'This job is no longer available.',
    // qr-fu (FU-5, FU-6) and fresh: a dash after "filled", "now", the full noun list on every notice form, and the "you
    // are trying to apply for" page.
    'This position is filled - thank you to everyone who applied.',
    'This position is filled \u2014 thank you to everyone who applied.',
    'This position is now filled.',
    'This role is no longer available.',
    'This internship is no longer available.',
    'This opportunity has been filled.',
    'This job has expired.',
    'The job you are trying to apply for has been filled.',
    'This posting is now closed.',
    'This opportunity is no longer available.',
    'This vacancy has expired.',
    'The position you are trying to apply for is no longer open.',
    'This requisition is filled \u2013 thanks for your interest.',
    'This position is closed (filled internally).',
    'The role you are looking for has been filled.',
    'The requisition is closed until the hiring freeze ends.',
    'This posting is closed to new applicants.',
    // review 2026-12-14 TR-13: the closed line fetch-jd puts in a Workday, SmartRecruiters, Zoho or UltiPro posting's text.
    'Location: Austin, TX\nJob type: Full time\nApplications closed (canApply: false)\n\nBuild internal tools.',
    'Applications closed (active: false)\n\nJoin our intern class.',
    'Location: Remote\nApplications closed (OpportunityIsClosed: true)',
    'Applications closed (the career site shows the posting as filled)\n\nSoftware intern.',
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
  // qr-fu (FU-9) and fresh: more turn-away wording is a requirement; the job as the subject of "without" negates.
  ['clearance', 'We are unable to consider applicants without an active Secret clearance.', true],
  ['clearance', 'Applications without a current clearance will be rejected.', true],
  ['clearance', 'Candidates without an active clearance should not apply.', true],
  ['clearance', 'Do not submit an application without an active Secret clearance.', true],
  ['clearance', 'This role cannot be filled without an active TS clearance.', true],
  ['clearance', 'Not suitable for candidates without an active clearance.', true],
  ['clearance', 'Applicants without an active clearance will be screened out.', true],
  ['clearance', 'We are unable to hire candidates without a current clearance.', true],
  ['clearance', 'This internship is open to students without a clearance.', false],
  ['clearance', 'You will work without a security clearance.', false],
  ['clearance', 'You cannot start without an active clearance.', true],
  // qr-3 (QR3-8) and fresh: a form field that says not required (colon or one line break), an abbreviation in the
  // modifier slot; a field that requires it, and a "U.S." elsewhere, still hit.
  ['clearance', 'Security clearance: Not required', false],
  ['clearance', 'Security clearance\nNot Required', false],
  ['clearance', 'Clearance required: No', false],
  ['clearance', 'Security Clearance: None', false],
  ['clearance', 'No U.S. security clearance is required for this internship.', false],
  ['clearance', 'Clearance: not required', false],
  ['clearance', 'Security clearance required: No', false],
  ['clearance', 'Clearance needed: N/A', false],
  ['clearance', 'No U.S. government clearance is needed.', false],
  ['clearance', 'Security clearance: Not required for this internship.', false],
  ['unpaid', 'Unpaid: No', false],
  ['clearance', 'Security clearance: Required', true],
  ['clearance', 'Clearance required: Yes', true],
  ['clearance', 'Security clearance: Active Secret', true],
  ['clearance', 'Security clearance: no less than Secret', true],
  ['clearance', 'Clearance: None. Applicants must obtain a clearance after hire.', true],
  ['clearance', 'Must be a U.S. citizen with an active clearance.', true],
  ['clearance', 'No U.S. citizenship needed; active clearance required.', true],
  ['unpaid', 'Compensation: unpaid', true],
  // qr-fu (FU-8) and fresh: a field label with up to two more words, the values "none required", "no clearance
  // required" and "not expected", and a spaced dash as the separator.
  ['clearance', 'Security clearance: None required.', false],
  ['clearance', 'Clearance: No clearance required.', false],
  ['clearance', 'Security clearance requirements: None', false],
  ['clearance', 'Clearance Level Required: None', false],
  ['clearance', 'Security clearance \u2014 not required', false],
  ['weekend', 'Weekend work: Not expected', false],
  ['clearance', 'Clearance: None needed.', false],
  ['clearance', 'Security clearance level: N/A', false],
  ['clearance', 'Clearance - not applicable', false],
  ['weekend', 'Weekend shifts: None', false],
  ['clearance', 'Security clearance: No clearance needed', false],
  ['clearance', 'Clearance: Required', true],
  ['clearance', 'Security clearance required: Yes', true],
  ['clearance', 'Clearance level required: Top Secret', true],
  ['clearance', 'Security clearance requirements: Active Secret', true],
  ['weekend', 'Weekend work: Required', true],
  ['clearance', 'Clearance: None at hire; must obtain a clearance within 90 days.', true],
  ['clearance', 'Security clearance \u2014 required', true],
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
  // qr-3 (QR3-10) and fresh: the qualifier nearest after the language decides, a language the sentence calls not
  // required is not asked for, and "<lang>-speaking <people>" describes who is served.
  ['Fluent English required (Spanish preferred).', null],
  ['Fluent in English (required) and Spanish (preferred).', null],
  ['English proficiency required and Spanish proficiency is a plus.', null],
  ['We are a bilingual (English/French) workplace; French is not required.', null],
  ['Support our bilingual Spanish-speaking community programs.', null],
  ['Fluency in Spanish (required) and Portuguese (preferred).', 'spanish'],
  ['Fluent English required (French preferred).', null],
  ['Fluent in English (required) and German (a plus).', null],
  ['Strong English skills required and Mandarin proficiency is a bonus.', null],
  ['We serve bilingual Spanish-speaking families across the region.', null],
  ['Our bilingual Korean-speaking customer base is growing.', null],
  ['We are a bilingual (English/Spanish) office; Spanish is not required.', null],
  ['Fluency in English required (Japanese is an advantage).', null],
  ['Must be bilingual to serve our Spanish-speaking clients.', 'spanish'],
  ['Fluent Spanish required (written and spoken).', 'spanish'],
  ['Fluent German (required) and French (preferred).', 'german'],
  ['Japanese proficiency required, Korean a plus.', 'japanese'],
  ['Bilingual Spanish-speaking candidates required.', 'spanish'],
  ['Must be fluent in Spanish, which is a big advantage for our clients.', 'spanish'],
  // qr-fu (FU-10) and fresh: a parenthetical or clause that names another language does not soften the one before it.
  ['Must be fluent in Spanish (a plus if you also speak Portuguese).', 'spanish'],
  ['Spanish required, Portuguese not required.', 'spanish'],
  ['Fluent Spanish is required; Portuguese is not required.', 'spanish'],
  ['Spanish required (French not required).', 'spanish'],
  ['Fluent Spanish required; French not required.', 'spanish'],
  ['Fluency in Spanish is required (Portuguese not required).', 'spanish'],
  ['Spanish proficiency required, Portuguese not required.', 'spanish'],
  ['Portuguese not required, Spanish required.', 'spanish'],
  ['Fluent Spanish required (Portuguese a plus).', 'spanish'],
  ['Must be fluent in Spanish (Portuguese not required).', 'spanish'],
  ['Fluency in German (required); French is not required.', 'german'],
  ['English required, Spanish not required.', null],
  ['Spanish not required (English required).', null],
  ['Fluent in Spanish (preferred) and English (required).', null],
  ['Japanese not required (Korean preferred).', null],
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
    // qr-3 (QR3-11) and fresh: firms that hire their own staff to work for a client.
    ['Deloitte', 'We are seeking an intern to support our client, a large public utility, on a data migration project.'],
    ['Accenture', 'Accenture is hiring analysts to work on behalf of a client in the energy sector.'],
    ['Baker McKenzie', 'The firm is seeking a law clerk to assist in representing our client, a Fortune 500 company, in litigation.'],
    ['Edelman', 'Our client, a global consumer brand, is launching a new campaign and we are looking for a PR intern to support it.'],
    ['Ogilvy', 'We are hiring a social media intern to support our client, a national retailer.'],
    ['PwC', 'We are looking for an intern to serve our client, a regional hospital system, on an audit.'],
    ['KPMG', 'We are seeking associates to help our client, a global bank, modernize its controls.'],
    ['Weber Shandwick', 'Our client, a national nonprofit, is expanding its campaign, and we are hiring an intern to staff it.'],
    ['McKinsey', 'We are hiring a business analyst to work alongside our client, a Fortune 100 retailer.'],
    // qr-fu (FU-13) and fresh: any work verb in the infinitive after the hire keeps it the firm's own staff.
    ['Accenture', 'We are seeking a developer intern to build dashboards for our client, a healthcare network.'],
    ['Edelman', 'We are looking for an intern to manage social media for our client, a beverage brand.'],
    ['Booz Allen', 'We are hiring an engineer to embed with our client, a defense agency.'],
    ['IDEO', 'We are hiring a designer to collaborate with our client, a national museum.'],
    ['Slalom', 'We are seeking an analyst intern to partner with our client, a regional utility.'],
    ['PwC', 'We are looking for an intern to analyze data for our client, a global retailer.'],
    ['Deloitte', 'We are hiring interns to design and implement solutions for our client, a state agency.'],
    ['Ogilvy', 'We are hiring a copywriter intern to create content for our client, a car brand.'],
    ['Accenture', 'We are seeking an intern to develop software for our client, a major bank.'],
    ['Accenture', 'We are hiring a developer to modernize systems for our client, a state agency.'],
    ['Slalom', 'We are seeking an intern to research markets for our client, a global retailer.'],
    ['Edelman', 'We are hiring a PR intern to draft press releases for our client, a tech company.'],
    ['Deloitte', 'We are looking for analysts to build models for our client, a major insurer.'],
  ].map((ct) => [ct, null]),
  // qr-3 (QR3-12): military recruiting bodies hire for themselves; other staffing names with a place word stay agencies.
  ...['U.S. Army Recruiting Command', 'Navy Recruiting Command', 'Marine Corps Recruiting Command', 'Air Force Recruiting Service', 'Coast Guard Recruiting Command', 'Army National Guard Recruiting'].map((c) => [[c, ''], null]),
  ...['City Staffing Partners', 'State Street Recruiting Group'].map((c) => [[c, ''], NAME(c)]),
  // qr-fu (FU-12) and fresh: only a recruiting name with a military branch or "department/bureau of" is a public body;
  // a staffing name stays an agency whatever public word it carries.
  ...['Command Center Staffing', 'Government Staffing Group', 'Department Staffing Solutions', 'The Recruitment Bureau', 'Federal Staffing Group', 'Army Staffing Solutions', 'National Recruiting Bureau'].map((c) => [[c, ''], NAME(c)]),
  ...['Department of Veterans Affairs Recruitment', 'Bureau of Prisons Recruiting'].map((c) => [[c, ''], null]),
  // Fresh unnamed-client hiring that must still fire.
  ...[
    'We are hiring a Data Analyst Intern for our client, a fintech in Austin.',
    'Our client, a regional bank, is hiring two summer interns.',
    'We are seeking warehouse workers on behalf of our client, a logistics company.',
    'Our client, a fast-growing SaaS startup, has an immediate need for a QA Intern.',
    'We are looking for IT support specialists for our client, a hospital network.',
    'Our client is seeking a marketing intern for its Chicago office.',
    // qr-fu (FU-11) and fresh: a fronted "on behalf of our client" or "for our client", "we are" as the hiring subject,
    // "looking to hire", and the agency asked or retained to find someone.
    'On behalf of our client, we are looking for a bilingual customer service intern.',
    'On behalf of our client, a leading insurer, we are seeking a Claims Intern.',
    'Acting on behalf of our client, we are recruiting a Graduate Analyst.',
    'For our client, a global bank, we are seeking two summer interns.',
    'On behalf of one of our clients, we are hiring a Marketing Coordinator.',
    'Working on behalf of our client, a leading retailer, we are seeking Merchandising Interns.',
    'Our client, a Fortune 500 manufacturer, is looking to hire a Supply Chain Intern.',
    'We have been retained by our client, a national law firm, to recruit a Legal Intern.',
    'Our client, a Big Four accounting firm, has asked us to find an Audit Intern.',
    'On behalf of our client, a regional hospital, we are recruiting a Nursing Intern.',
    'For our client, a SaaS company, we are currently seeking a QA Intern.',
    'Our client, a consumer goods company, has retained us to find a Brand Intern.',
  ].map((t) => [['Fabrikam', t], CLIENT]),
];

// [posting text, posted range or null, salary answer for a $120K - $140K target ("Desired salary")]
const yr = (min, max) => ({ min, max, unit: 'year', hourly: false });
const hr = (min, max) => ({ min, max, unit: 'hour', hourly: true });
const TARGET = '$120K - $140K';
// A range starting above TARGET is answered with its midpoint (PD-011).
const SALARY_TABLE = [
  ['The base salary range for this role is $90,000 - $110,000 plus equity.', yr(90000, 110000), '$110,000'],
  ['Compensation: $120,000 - $150,000 + bonus + equity', yr(120000, 150000), TARGET],
  ['The hourly rate for this internship is $40 - $50 per hour, with a housing stipend', hr(40, 50), '$50/hr'], // r3: an hourly posting's box gets hours, never the annual target
  ['The salary range is $85,000-$95,000/yr and eligible for relocation assistance', yr(85000, 95000), '$95,000'],
  ['Pay: $25 - $32 per hour plus a housing stipend', hr(25, 32), '$32/hr'], // r3: an hourly posting's box gets hours, never the annual target
  ['Base salary: $90,000 - $110,000. Sign-on bonus (paid after 90 days): $10,000 - $20,000', yr(90000, 110000), '$110,000'],
  ['Base salary: $150,000 - $170,000, plus equity', yr(150000, 170000), '$160,000'],
  ['$1,000 - $2,000 signing bonus. Base salary: $120,000 - $150,000', yr(120000, 150000), TARGET],
  ['Salary range: $90,000 - $110,000 (excluding bonus and equity).', yr(90000, 110000), '$110,000'],
  ['Base salary: $90,000 - $110,000, bonus eligible.', yr(90000, 110000), '$110,000'],
  ['Annual base salary of $90,000 - $110,000, not including bonus.', yr(90000, 110000), '$110,000'],
  ['The base pay range is $90,000 - $110,000, plus equity and benefits.', yr(90000, 110000), '$110,000'],
  ['Base salary range $90,000 - $110,000 (base only; bonus and equity are separate).', yr(90000, 110000), '$110,000'],
  // qr-3 (QR3-13) and fresh: a pay-labelled range followed by an eligibility, availability or exclusion note is base pay.
  ['Salary range: $90,000 - $110,000, bonus-eligible.', yr(90000, 110000), '$110,000'],
  ['Base salary: $90,000 - $110,000, eligible for an annual bonus.', yr(90000, 110000), '$110,000'],
  ['Salary range: $90,000 - $110,000, eligible for bonus and equity.', yr(90000, 110000), '$110,000'],
  ['Salary: $90,000 - $110,000 (bonus not included)', yr(90000, 110000), '$110,000'],
  ['Base salary: $90,000 - $110,000 (relocation assistance available)', yr(90000, 110000), '$110,000'],
  ['Base pay: $95,000 - $115,000, eligible for annual bonus.', yr(95000, 115000), '$115,000'],
  ['Annual salary $90,000 - $105,000 (sign-on bonus available)', yr(90000, 105000), '$105,000'],
  ['Compensation: $150,000 - $165,000, bonus-eligible.', yr(150000, 165000), '$157,500'],
  ['Salary range: $85,000 - $100,000 (stipend not included)', yr(85000, 100000), '$100,000'],
  ['Base salary $100,000 - $118,000; eligible for equity.', yr(100000, 118000), '$118,000'],
  // qr-fu (FU-15) and fresh: a note that says offered, provided, target, potential or up to, or states its own
  // percentage, is base pay's note.
  ['Salary range: $90,000 - $110,000 (relocation provided)', yr(90000, 110000), '$110,000'],
  ['Base salary: $90,000 - $110,000, annual bonus of up to 10%', yr(90000, 110000), '$110,000'],
  ['Salary: $90,000 - $110,000, 10% annual bonus', yr(90000, 110000), '$110,000'],
  ['Base salary: $90,000 - $110,000 (bonus target 10%)', yr(90000, 110000), '$110,000'],
  ['Salary: $90,000 - $110,000 (bonus and equity offered)', yr(90000, 110000), '$110,000'],
  ['Salary range: $90,000 - $110,000, relocation offered', yr(90000, 110000), '$110,000'],
  ['Salary range: $95,000 - $105,000 (relocation offered)', yr(95000, 105000), '$105,000'],
  ['Base pay: $90,000 - $108,000, 15% target bonus', yr(90000, 108000), '$108,000'],
  ['Salary: $150,000 - $170,000, annual bonus of up to 20%', yr(150000, 170000), '$160,000'],
  ['Base salary: $90,000 - $110,000 (equity potential)', yr(90000, 110000), '$110,000'],
  ['Salary: $90,000 - $110,000 (bonus potential up to 10%)', yr(90000, 110000), '$110,000'],
  ['Base salary: $100,000 - $115,000 (relocation provided for out-of-state hires)', yr(100000, 115000), '$115,000'],
  // r7 (AP-1): a perk or extra-pay range (home office or learning budget, housing support or subsidy, tuition assistance,
  // commission, overtime) is never base pay, even when it says "per year" and comes before the real base range. A job
  // title with one of those words ("Budget Analyst", "Housing Coordinator") does not make a base range a perk.
  ['Perks: home office budget of $10,000 - $12,000 per year. Base salary: $90,000 - $110,000.', yr(90000, 110000), '$110,000'],
  ['Annual learning budget of $10,000 - $15,000 per year. Salary: $95,000 - $115,000.', yr(95000, 115000), '$115,000'],
  ['Tuition assistance of $10,000 - $20,000 per year. The base pay range is $90,000 - $110,000.', yr(90000, 110000), '$110,000'],
  ['On-target commission of $20,000 - $40,000 per year. Base salary: $90,000 - $110,000.', yr(90000, 110000), '$110,000'],
  ['Interns receive housing support of $2,000 - $3,000 per month. Pay: $40 - $50 per hour.', hr(40, 50), '$50/hr'], // r3: an hourly posting's box gets hours, never the annual target
  ['Overtime pay: $60 - $70 per hour. Base pay: $40 - $50 per hour.', hr(40, 50), '$50/hr'], // r3: an hourly posting's box gets hours, never the annual target
  ['Budget Analyst salary: $90,000 - $110,000.', yr(90000, 110000), '$110,000'],
  ['Housing Coordinator pay: $90,000 - $110,000 per year.', yr(90000, 110000), '$110,000'],
  ['Base salary: $90,000 - $110,000 plus commission.', yr(90000, 110000), '$110,000'],
  ['Commissioning Engineer salary: $90,000 - $110,000.', yr(90000, 110000), '$110,000'],
  // qr-1b (QR1B-3): a salary or hiring budget is the base pay itself, and overtime after a range is a note, not its label.
  ['The salary budget for this position is $90,000 - $110,000.', yr(90000, 110000), '$110,000'],
  ['Budget: $90,000 - $110,000 per year.', yr(90000, 110000), '$110,000'],
  ['Hiring budget for this role: $90,000 - $110,000.', yr(90000, 110000), '$110,000'],
  ['Compensation: $70,000 - $85,000 per year, non-exempt (overtime pay applies).', yr(70000, 85000), '$85,000'],
  // r8 (AP-1): on-call pay, a shift differential, a retention award, an incentive and OTE are never base pay, even ahead of
  // the base range; a clause naming the base salary after a comma is the range's label. Job titles with those words
  // ("On-call Technician", "Data Retention Specialist", "Incentive Compensation Analyst") keep their base range.
  ['Shift differential of $2 - $4 per hour applies to night shifts. Hourly pay: $25 - $30 per hour.', hr(25, 30), '$30/hr'], // r3: an hourly posting's box gets hours, never the annual target
  ['On-call pay of $50 - $80 per hour. Intern hourly rate: $30 - $40 per hour.', hr(30, 40), '$40/hr'], // r3: an hourly posting's box gets hours, never the annual target
  ['Retention award of $20,000 - $30,000 per year for two years. Salary range: $90,000 - $110,000.', yr(90000, 110000), '$110,000'],
  ['Year-end incentive of $10,000 - $25,000 per year. Base salary $100,000 - $115,000.', yr(100000, 115000), '$115,000'],
  ['OTE of $150,000 - $180,000 per year (50/50 split). Base salary $75,000 - $90,000.', yr(75000, 90000), '$90,000'],
  ['Annual car allowance aside, the base salary is $100,000 - $115,000.', yr(100000, 115000), '$115,000'],
  ['On-call Technician pay: $25 - $30 per hour.', hr(25, 30), '$30/hr'], // r3: an hourly posting's box gets hours, never the annual target
  ['Data Retention Specialist salary: $90,000 - $110,000.', yr(90000, 110000), '$110,000'],
  ['Incentive Compensation Analyst salary: $90,000 - $110,000.', yr(90000, 110000), '$110,000'],
  ['Base salary: $90,000 - $110,000, incentive eligible.', yr(90000, 110000), '$110,000'],
  ['Pay: $20 - $25 per hour plus shift differential.', hr(20, 25), '$25/hr'], // r3: an hourly posting's box gets hours, never the annual target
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
    // qr-3 fresh: a bonus, stipend or relocation label right after a pay-labelled range, or a note with no eligibility
    // word, still disqualifies it.
    'Pay: $10,000 - $20,000 sign-on bonus',
    'Compensation: $5,000 - $10,000 signing bonus at hire',
    'Salary plus $10,000 - $15,000 relocation',
    'Base salary: $100,000. Annual bonus: $10,000 - $20,000.',
    'Compensation: $10,000 - $20,000 (relocation allowance)',
    'Compensation: $10,000 - $20,000, paid as a signing bonus',
    'Pay: $2,000 - $3,000 (housing stipend)',
    // qr-fu (FU-14) and fresh: a note that opens with a bonus, stipend or relocation phrase and a comma or ")" is the
    // range's label, whatever pay word stands before the range.
    'Compensation: $10,000 - $20,000 (sign-on bonus, available to new graduates)',
    'Pay: $10,000 - $20,000 (relocation stipend, additional to salary)',
    'Compensation: $5,000 - $10,000 (signing bonus, paid after 90 days)',
    'Pay: $3,000 - $6,000 (relocation allowance, one-time)',
    'Salary: $10,000 - $15,000 (sign-on bonus)',
    'Compensation: $8,000 - $12,000 (relocation stipend, available on request)',
    // r7 (AP-1): perk and extra-pay ranges alone.
    'Perks: home office budget of $10,000 - $12,000 per year.',
    'Annual learning budget of $10,000 - $15,000 per year',
    'Tuition assistance of $10,000 - $20,000 per year',
    'On-target commission of $20,000 - $40,000 per year',
    'Interns receive housing support of $2,000 - $3,000 per month',
    '$1,500 - $2,500 monthly housing subsidy',
    'Overtime pay: $60 - $70 per hour',
    'Commission: $20,000 - $40,000 per year',
    // qr-1b (QR1B-3): a perk budget named either way, and an overtime range, are still never base pay.
    'Annual budget for conferences of $10,000 - $15,000 per year.',
    'We offer $10,000 - $15,000 per year as a wellness budget.',
    'Home office budget: $10,000 - $12,000 per year',
    'Overtime rate: $60 - $70 per hour',
    // r8 (AP-1): extra-pay ranges alone, and a bonus set off by a comma before a bare range or a base-pay look-alike.
    'Shift differential of $2 - $4 per hour',
    'Night differential of $2 - $3 per hour',
    'On-call pay of $50 - $80 per hour',
    'On-call rate: $50 - $80 per hour',
    'Retention award of $20,000 - $30,000 per year',
    'Retention bonus, $10,000 - $20,000',
    'Year-end incentive of $10,000 - $25,000 per year',
    'Annual incentive: $10,000 - $20,000',
    'OTE: $150,000 - $180,000',
    'On-target earnings of $150,000 - $180,000 per year',
    'Signing bonus, base salary-matched: $10,000 - $20,000',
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

// qr-fu (FU-16): posting text is untrusted, so no rule may slow down super-linearly on it. Each rule reads 200 KB built
// from unclosed brackets and long runs of its own words, with no sentence break; one such posting must not stall the
// daily triage run. Every text finishes in a few tens of milliseconds; the bound leaves room for a slow CI machine.
const ADVERSARIAL_SIZE = 200_000;
const fill = (unit) => unit.repeat(Math.ceil(ADVERSARIAL_SIZE / unit.length)).slice(0, ADVERSARIAL_SIZE);
const ADVERSARIAL = {
  scam: ['application fee deposit fee deposit is ', 'you must pay buy send wire purchase deposit ', 'Send wire transfer notifications gift card orders cashier check ', 'buy gift cards customers scratch send the codes pay for your ', 'no application fee is required by the company deposit ', 'send you a check deposit it buy from our vendor balance ', '(gift card (wire transfer ('],
  closed: ['this position is filled ', 'until the position the position has been filled or and ', 'this position is now filled this role is no longer the job you are looking for ', 'applications have closed now hiring ', '(this job is closed (', 'Applications closed (canApply: false Applications closed (active: false '],
  never: ['without no not clearance weekend ', 'security clearance: ', 'clearance level required: none clearance - not ', 'without clearance unable to consider will be rejected ', '(clearance (not required ('],
  language: ['(Spanish preferred (English required ', 'English proficiency required and Spanish proficiency ', 'fluent fluent Spanish Spanish required ', 'Spanish (Portuguese not required) (French ', 'Spanish not Portuguese not required, '],
  agency: ['We are hiring for our client, a bank, and seeking interns to support our client, a utility ', 'on behalf of our client, our client, hiring seeking looking for ', 'our client, a bank, we are looking to hire for our client to build ', 'seeking an intern to support our client, a utility ', 'Command Staffing Recruiting Bureau of ('],
  salary: ['Salary: $90,000 - $110,000, bonus eligible ', 'home office budget housing support subsidy tuition commission overtime $1 - ', 'budget for budget for learning budget Budget: $1 - $2 (overtime pay applies) ', '$1 - $2 ( ( ( sign-on bonus, ', 'Salary: $90,000 - $110,000 (sign-on bonus, ( ', 'Base pay $1 - $2 10% bonus target up to ', '$1 - ', 'on-call pay shift differential retention award year-end incentive OTE, the base salary is $1 - ', ', , , base salary is base salary of , '],
};
const RULES = {
  scam: (t) => riskRules({ text: t, company: 'Acme Bank' }),
  closed: (t) => jdRule({ text: t, location: '' }, {}),
  never: (t) => anyDealbreaker(['clearance', 'weekend', 'unpaid'], t),
  language: (t) => missingLanguage(t, ['english', 'spanish']),
  agency: (t) => staffingAgency('Fabrikam', t),
  salary: (t) => postedRange(t),
};

test('QR-FU-16 timing: every free rule reads a 200 KB adversarial text in well under a second', () => {
  const slow = [];
  for (const [rule, units] of Object.entries(ADVERSARIAL)) {
    for (const unit of units) {
      const text = fill(unit);
      const start = performance.now();
      RULES[rule](text);
      const ms = performance.now() - start;
      if (ms > 1000) slow.push(`${rule} on ${JSON.stringify(unit)}: ${Math.round(ms)} ms`);
    }
  }
  assert.deepEqual(slow, []);
});

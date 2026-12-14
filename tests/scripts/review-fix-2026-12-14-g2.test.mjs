// Review 2026-12-14 group g2: free triage rules that dropped real postings (TR-7 to TR-12). One table per rule, in the
// form of tests/scripts/review-fix-2026-12-13-qr2.test.mjs: every wording the seventh review found must pass, and the
// true positives beside it (remote-only cells, on-site postings, low pay, real degree asks, real scams, real agencies)
// must still fire. Invented companies; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jdRule } from '../../lib/jd-rules.mjs';
import { riskRules } from '../../lib/posting-risk.mjs';
import { filterRows, postingMode, ruleHit, staffingAgency } from '../../lib/shared/job-filters.mjs';

const check = (rows, f) => {
  const wrong = rows.filter(([input, want]) => JSON.stringify(f(input)) !== JSON.stringify(want)).map(([input, want]) => `${JSON.stringify(input)}: want ${JSON.stringify(want)}, got ${JSON.stringify(f(input))}`);
  assert.deepEqual(wrong, []);
};

// TR-7: [location cell, work mode the cell names]. A cell that lists an office beside remote, or calls remote an option
// of an office, offers both modes and names none; a remote cell with only a country or region qualifier stays remote.
const CELL_MODE_TABLE = [
  ['New York, NY or Remote', null],
  ['Remote; New York, NY', null],
  ['San Francisco, CA / Remote (US)', null],
  ['Chicago, IL (Remote-friendly)', null],
  ['Austin, TX | Remote', null],
  ['Boston, MA (remote eligible)', null],
  ['Remote', 'remote'],
  ['Remote - US', 'remote'],
  ['Remote (US)', 'remote'],
  ['Remote (US/Canada)', 'remote'],
  ['Remote, United States', 'remote'],
  ['Remote - Anywhere', 'remote'],
  ['New York, NY', null],
  ['Hybrid - Chicago, IL', 'hybrid'],
  ['On-site - Denver, CO', 'onsite'],
  // QR1A-5: a country, region or home-based part is no office.
  ['Remote / US', 'remote'],
  ['Remote | Anywhere', 'remote'],
  ['Remote; US Only', 'remote'],
  ['Remote/Home-based', 'remote'],
  ['US Remote / Work from home', 'remote'],
  ['Remote - United States / Canada', 'remote'],
  ['Remote / USA', 'remote'],
  ['Remote | United States', 'remote'],
  ['Remote / Toronto', null],
];
const ONSITE_HYBRID = { workModes: ['onsite', 'hybrid'] };
const WORK_MODE_DROP = 'remote posting; you want onsite or hybrid';
const CELL_DROP_TABLE = [
  ...['New York, NY or Remote', 'Remote; New York, NY', 'San Francisco, CA / Remote (US)', 'Chicago, IL (Remote-friendly)', 'Austin, TX | Remote'].map((l) => [l, null]),
  ...['Remote', 'Remote - US', 'Remote (US)', 'Remote (US/Canada)', 'Remote, United States'].map((l) => [l, WORK_MODE_DROP]),
  ...['Remote / US', 'Remote | Anywhere', 'Remote; US Only', 'Remote/Home-based', 'Remote - United States / Canada'].map((l) => [l, WORK_MODE_DROP]),
];

// TR-8: [job text, rule for a remote-only student]. One required on-site occasion (a first week, a presentation day,
// quarterly meetings) does not make a remote posting on-site; an on-site posting or a weekly on-site schedule does.
const REMOTE_ONLY_TABLE = [
  ['This role is fully remote. Interns must be on-site for the first week of orientation in Denver.', null],
  ['Remote internship. All interns must work on-site at our HQ for the final presentation day.', null],
  ['Fully remote. Must be onsite for quarterly team meetings.', null],
  ['Remote role. Interns must be on-site for a two-day kickoff in Austin.', null],
  ['Remote internship; you must be on-site during onboarding week.', null],
  ['Interns must work onsite at our Denver office.', 'work mode'],
  ['This role is on-site only.', 'work mode'],
  ['Hybrid role. Must be on-site three days a week.', 'work mode'],
  ['Interns must be on-site for three days a week.', 'work mode'],
  ['You must be on-site Monday through Friday.', 'work mode'],
  ['Fully on-site at our Chicago plant.', 'work mode'],
  ['On-site 5 days a week; no remote.', 'work mode'],
  // QR1A-6: the whole term, all weeks or day-to-day work on site is on-site work, not an occasion.
  ['Interns must be on-site for the duration of the 12-week program in Austin.', 'work mode'],
  ['Interns must work onsite for all 10 weeks of the internship.', 'work mode'],
  ['Must be onsite for training and day-to-day work in our Seattle office.', 'work mode'],
  ['Remote work is not available. Interns must be on-site for all 10 weeks of the program.', 'work mode'],
  // QR2-3: full, whole or entire next to a day or a week of orientation, onboarding or an event is a trip; the whole
  // term, a full number of weeks and all weeks are on-site work.
  ['This is a fully remote internship. Interns must be on-site for two full days of orientation in Chicago.', null],
  ['This is a remote internship. Interns must be on-site for the whole week of onboarding at our Denver office.', null],
  ['Remote internship. You must be onsite for a full day of final presentations at headquarters.', null],
  ['Remote role. Interns must be on-site for the entire day of the summer kickoff event.', null],
  ['Fully remote internship; interns must be on-site for the full 3 days of onboarding in Austin.', null],
  ['Interns must be on-site for the full 12 weeks in our Dallas office.', 'work mode'],
  ['Interns must be on-site for the whole internship, starting with a week of orientation.', 'work mode'],
  ['Interns must be on-site for the entire summer, including the kickoff event.', 'work mode'],
  // QR3-8: all, each or every week of training is the whole term, and so is the whole of the summer.
  ['Interns must be on-site for all 12 weeks of training, including the final presentation.', 'work mode'],
  ['Trainees must be on-site for every week of training, with a kickoff event in June.', 'work mode'],
  ['Interns must be on-site for the whole of the summer, starting with orientation in June.', 'work mode'],
];

// TR-9: [job text, pay rule result for a $25/hr minimum]. A lump sum for the internship, term or a stated number of
// weeks is no yearly salary; a yearly salary or an hourly rate below the minimum still drops.
const PAY_TABLE = [
  ['Summer pay: $28,000 for the full 12 weeks.', null],
  ['This 6-month co-op pays $36,000 for the term.', null],
  ['Interns are paid $24,000 for the summer.', null],
  ['Pay: $30,000 for the entire internship.', null],
  ['Stipend of $22,000 for a 10-week program.', null],
  ['The co-op pays $40,000 over the six months.', null],
  ['Salary: $40,000 per year.', 'pays up to $19.23/hr, below your minimum $25/hr'],
  ['Salary: $40,000.', 'pays up to $19.23/hr, below your minimum $25/hr'],
  ['Salary: $40,000 for the year.', 'pays up to $19.23/hr, below your minimum $25/hr'],
  ['Pay: $18/hr for the summer.', 'pays up to $18/hr, below your minimum $25/hr'],
  // QR1A-16: a sum for twelve months is a yearly figure.
  ['Salary: $45,000 for the 12-month fellowship.', 'pays up to $21.63/hr, below your minimum $25/hr'],
  ['Pay: $40,000 for a 12 month program.', 'pays up to $19.23/hr, below your minimum $25/hr'],
];

// TR-10: [job text, required degree]. A rule for one degree group (PhD candidates, MBA candidates, master's students,
// doctoral degree holders) is no degree requirement for everyone; a degree a posting requires still is.
const DEGREE_TABLE = [
  ['Open to undergraduate and graduate students. PhD candidates must have completed their qualifying exams.', null],
  ['MBA candidates must have one year remaining in their program.', null],
  ["Master's students required to be available for 12 weeks.", null],
  ['Doctoral degree holders must have obtained their degree within the last 3 years.', null],
  ['PhD students must have advisor approval before applying.', null],
  ['PhD required.', 'degree'],
  ["Master's degree required.", 'degree'],
  ['Must have a PhD in Chemistry.', 'degree'],
  ['PhD in Computer Science required.', 'degree'],
  ['PhD holders required.', 'degree'],
  ['MBA required for this role.', 'degree'],
];

// TR-11: [job text, scam-payment fires]. Lab and engineering buying from approved suppliers, a fee paid to the state
// or a testing service, a reimbursed screening and a bartender's own tools are no payment ask; buying a laptop or
// equipment from the employer's vendor, a fee to the employer and an unreimbursed background check still are.
const SCAM_TABLE = [
  ['Interns will order and buy components from approved suppliers for the prototype build.', false],
  ['Interns will buy electronic components from our approved vendors for each prototype.', false],
  ['Interns must buy reagents and consumables from approved suppliers for each experiment.', false],
  ['Pharmacy interns must pay the state board intern license fee before starting.', false],
  ['Teaching interns must pay the state certification exam fee directly to the testing vendor.', false],
  ['Nursing interns must pay the state licensing exam fee to the board of nursing.', false],
  ['Candidates must pay for their own drug screening, which is reimbursed on the first paycheck.', false],
  ['Bartending interns must purchase their own wine key and server book.', false],
  ['Nursing students must purchase their own stethoscope.', false],
  ['You must purchase equipment for your home office from our approved vendor.', true],
  ['Purchase the equipment as needed from our approved vendor.', true],
  ['After you purchase the laptop from our approved vendor, we will reimburse you.', true],
  ['You must purchase scrubs from our vendor before your first day.', true],
  ['You must pay a $50 registration fee upfront.', true],
  ['Interns must pay a $75 state license fee to our office before starting.', true],
  ['You must pay a $200 state certification training fee before you start.', true],
  ['Pay the state certification fee with a gift card.', true],
  ['You must pay for your own background check before your first day.', true],
  ['Candidates must pay for their own drug screening before the interview.', true],
  ['Bartending interns must purchase their own starter kit for $90.', true],
  // QR1A-3 and QR1A-4: a license fee paid to a person or through a payment app, and leftover money sent back, are the scam.
  ['Interns must pay the state board license fee of $150 via Venmo to the hiring manager before day one.', true],
  ['You must pay the licensing exam fee through CashApp to the program director before starting.', true],
  ['All new hires must pay the state certification fee to the hiring manager in Bitcoin before orientation.', true],
  ['Interns must buy components from our approved supplier, then send the remaining balance back to the office.', true],
  // QR2-1: a license fee paid by money order or PayPal to the board itself is a public fee; a private payee is not.
  ['Nursing interns must pay the $75 state board licensure fee by money order payable to the Board of Nursing.', false],
  ['Before starting, interns pay the state licensing exam fee to the state board; the board accepts PayPal or credit card.', false],
  ['Nursing interns must pay the state board licensure fee by money order.', false],
  ['Pharmacy interns pay the state board registration fee by money order or PayPal to the Board of Pharmacy.', false],
  ['Interns must pay the state license fee by PayPal to licensing.desk@example.com before your first day.', true],
  ['Interns must pay the state board license fee via Zelle before the first shift.', true],
  ['Interns must pay the board exam fee to your mentor in crypto prior to orientation.', true],
  // QR2-2: returning leftover materials or the employer paying a difference is procurement; leftover money sent back
  // is the fake-check ask.
  ['Lab interns buy reagents from our approved suppliers and return any leftover reagents to the stockroom.', false],
  ['Engineering interns purchase components from approved suppliers; return the remaining parts to the lab manager at the end of the build.', false],
  ['Interns will buy parts from our approved vendors, and the department will pay the difference above the course budget.', false],
  ['Interns buy parts from approved suppliers and return the remaining stock to inventory.', false],
  ['Buy the electronic components from our approved supplier and wire the excess funds to our accounting team.', true],
  ['Purchase components from our approved vendor, then forward the leftover cash to our finance office.', true],
  // QR3-2: PayPal or a money order to a company, a person, an address or Friends and Family is no public fee.
  ['Interns must pay the state certification exam fee via PayPal to Acme Talent Partners before orientation.', true],
  ['You must pay the state background registration fee by money order to Brightpath Staffing LLC within 48 hours.', true],
  ['Interns must pay the board licensure fee through PayPal Friends and Family before the start date.', true],
  ['Interns must pay the state licensing fee via PayPal to payments at acme-hr dot com.', true],
  // QR3-3: the rest sent, or a balance paid, back to us or our people is the fake-check ask. QR3-13: an unused amount
  // of a sample is lab stock, not money.
  ['Buy the components from our approved supplier with the check we mail you and send the rest to our office manager.', true],
  ['Purchase parts from our approved vendor, then pay the leftover balance back to our accountant.', true],
  ['Lab interns buy samples from approved suppliers and return the unused amount of each sample to the freezer.', false],
];

// TR-12: [[company, text], agency reason]. A public workforce board, a university's own talent office and a research
// lab are employers; a consulting firm's interns on "one of our clients' projects" do client work. Staffing firms and
// unnamed-client hiring still fire.
const NAME = (c) => `company name reads as an agency (${c})`;
const CLIENT = 'posted by an agency for an unnamed client';
const AGENCY_TABLE = [
  ...['Workforce Solutions Greater Dallas', 'Workforce Solutions for the Heart of Texas', 'Workforce Solutions Capital Area', 'Talent Acquisition Partners of Ohio State University', 'Recruiting Innovation Lab'].map((c) => [[c, ''], null]),
  ...['Adecco Workforce Solutions', 'Workforce Solutions', 'Workforce Solutions Group', 'Workforce Solutions, Inc.', 'Bright Talent Acquisition Partners', 'Hays Recruitment', 'The Recruiting Lab', 'State Street Recruiting Group'].map((c) => [[c, ''], NAME(c)]),
  [['Acme Consulting', 'We are seeking interns for one of our clients\u2019 projects in healthcare analytics.'], null],
  [['Acme Consulting', "We are seeking interns for one of our clients' projects in healthcare analytics."], null],
  [['Acme Consulting', "We are hiring analysts for one of our client's engagements in retail."], null],
  [['Fabrikam', 'We are seeking interns for one of our clients in healthcare analytics.'], CLIENT],
  [['Fabrikam', "We are hiring for one of our client's offices in Boston."], CLIENT],
  [['Fabrikam', 'This position is for one of our clients in the fintech industry.'], CLIENT],
  // QR1A-14: a staffing word, a country after Workforce Solutions and recruiting for a client's project stay an agency.
  ...['Workforce Solutions International', 'Workforce Solutions USA', 'Staffing Solutions of Texas Health System', 'Apex Staffing Research Institute', 'Nurse Staffing Innovation Lab'].map((c) => [[c, ''], NAME(c)]),
  [['Fabrikam', "We are recruiting for one of our clients' projects: a Fortune 500 bank seeks an intern."], CLIENT],
];

// Posting text is untrusted: the new wordings must keep every rule linear on a 200 KB adversarial text.
const ADVERSARIAL_SIZE = 200_000;
const fill = (unit) => unit.repeat(Math.ceil(ADVERSARIAL_SIZE / unit.length)).slice(0, ADVERSARIAL_SIZE);
const ADVERSARIAL = {
  workMode: ['must be on-site for the first week must be on-site ', 'fully remote must work onsite during during for for ', 'must be on-site for all 10 weeks for the duration of ', 'Remote / US | Anywhere; ', 'must be on-site for two full days of orientation the whole week of onboarding ', 'must be on-site for the entire 10 weeks of training the full ', 'must be on-site for the whole of the whole of the all 12 weeks of training '],
  pay: ['pay $28,000 for the full for the full 12 weeks ', 'salary $40,000 for the for the for the '],
  degree: ['PhD candidates must have PhD students required to ', "Master's holders required master's "],
  scam: ['must pay the state board license fee state board ', 'buy components from approved suppliers buy ', 'their own wine key their own drug screening reimbursed ', 'must pay the state board license fee via Venmo to the hiring manager ', 'buy components from our approved supplier send the remaining balance ', 'pay the state board licensure fee by money order payable to the Board PayPal ', 'buy reagents from our approved suppliers and return any leftover reagents send the remaining ', 'pay the state fee via PayPal to PayPal to Acme ', 'send the rest pay the leftover balance pay the unused amount of '],
  agency: ["for one of our clients' for one of our clients\u2019 projects ", 'Workforce Solutions of the University of ', 'Workforce Solutions for the ', 'recruiting for one of our clients\u2019 '],
};

const RULES = {
  workMode: (t) => jdRule({ text: t, location: '' }, { locations: ['Remote'] }),
  pay: (t) => ruleHit({ company: 'Acme', title: 'Intern', location: '', text: t }, { minHourly: 25 }),
  degree: (t) => jdRule({ text: t, location: '' }, { degree: 'bachelor', experienceYears: 99 }),
  scam: (t) => riskRules({ text: t, company: 'Acme Bank' }),
  agency: (t) => staffingAgency(t.slice(0, 200), t),
};

test('TR-7 work mode of a location cell: an office beside remote names no single mode', () => {
  check(CELL_MODE_TABLE, (l) => postingMode(l, ''));
  check(CELL_DROP_TABLE, (l) => filterRows([{ url: 'https://jobs.example.com/1', company: 'Acme', title: 'Data Intern', location: l }], { profile: ONSITE_HYBRID }).dropped.map((d) => d.reason)[0] ?? null);
});

test('TR-8 remote-only student: one on-site occasion keeps a remote posting; an on-site posting still fails', () => {
  check(REMOTE_ONLY_TABLE, RULES.workMode);
});

test('TR-9 pay: a lump sum for the term or weeks is no yearly salary; low yearly and hourly pay still drops', () => {
  check(PAY_TABLE, (t) => RULES.pay(t)?.reason ?? null);
});

test('TR-10 degree: a rule for one degree group is no requirement for everyone; a required degree still fails', () => {
  check(DEGREE_TABLE, RULES.degree);
});

test('TR-11 scam-payment: procurement, state fees, reimbursed screening and trade tools pass; real asks fire', () => {
  check(SCAM_TABLE, (t) => riskRules({ text: t, company: 'Acme Bank' }).includes('scam-payment'));
});

test('TR-12 agency: workforce boards, a university office, a lab and client projects pass; agencies fire', () => {
  check(AGENCY_TABLE, ([c, t]) => staffingAgency(c, t));
});

test('TR-7 to TR-12 timing: each changed rule reads a 200 KB adversarial text in well under a second', () => {
  const slow = [];
  for (const [rule, units] of Object.entries(ADVERSARIAL)) {
    for (const unit of units) {
      const text = fill(unit);
      const start = performance.now();
      RULES[rule](text);
      if (rule === 'workMode') postingMode(text, text);
      const ms = performance.now() - start;
      if (ms > 1000) slow.push(`${rule} on ${JSON.stringify(unit)}: ${Math.round(ms)} ms`);
    }
  }
  assert.deepEqual(slow, []);
});

test('QR1A-6 an on-site posting that mentions remote work still gets the location check', () => {
  const text = 'Remote work is not available. Interns must be on-site for all 10 weeks of the program.';
  assert.equal(jdRule({ text, location: 'Denver, CO' }, { locations: ['Boston, MA', 'Remote'] }), 'location');
});

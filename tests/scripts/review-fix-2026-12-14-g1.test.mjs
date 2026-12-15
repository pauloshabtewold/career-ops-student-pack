// Seventh review (2026-12-14) group g1: the free triage rules that still dropped a posting the student fits. One table
// per rule, in the shape of review-fix-2026-12-13-qr2.test.mjs: each probe sentence from the review with the answer it
// must give now, beside true-positive sentences that must still fire. TR-2: the graduation window (dash ranges, a
// program's cohort or alumni class year, a "not eligible" exclusion). TR-3: closed notices (a/each/any position, by mail,
// a named next term, past years, current employees, another city). TR-4: the language rule (English as one accepted
// option, a language adjective). TR-5: years another page or other people hold. TR-6: title words that name the
// student's school year, a fundraising program, an office or a team. Invented companies; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLOSED, jdRule, requiredYears } from '../../lib/jd-rules.mjs';
import { gradOutside, missingLanguage, seniorityAbove } from '../../lib/shared/job-filters.mjs';
import { prefilter, titleLevel } from '../../scripts/prefilter.mjs';

const check = (rows, f) => {
  const wrong = rows.filter(([input, want]) => JSON.stringify(f(input)) !== JSON.stringify(want)).map(([input, want]) => `${JSON.stringify(input)}: want ${JSON.stringify(want)}, got ${JSON.stringify(f(input))}`);
  assert.deepEqual(wrong, []);
};

const GRAD = '2027-05';
const GRAD_TABLE = [
  // A dash range, a program's cohort, an alumni line and an exclusion: the 2027 student fits.
  ['Expected graduation date in December 2026 - May 2027.', null],
  ['Students graduating in December 2026 – May 2027 are eligible.', null],
  ['Open to those graduating in Dec 2026-May 2027.', null],
  ['Candidates should be in the class of 2026-2027.', null],
  ['Join the class of 2026 Summer Analysts at our New York office.', null],
  ['Hear from members of our Class of 2025 intern cohort, who now work full time across the firm.', null],
  ['Our Class of 2024 analysts closed 30 deals last year.', null],
  ['Students who are graduating in 2026 are not eligible.', null],
  ['Students graduating in May 2026 or earlier are not eligible for this program.', null],
  ['This program is not open to students graduating in 2026.', null],
  // Still fire: a range, a class year or a date the student is outside, or an exclusion that names the student's year.
  ['Expected graduation date in December 2025 - May 2026.', 'graduation window 2025 to 2026'],
  ['Open to those graduating in Dec 2025-May 2026.', 'graduation window 2025 to 2026'],
  ['Candidates should be in the class of 2025-2026.', 'graduation window 2025 to 2026'],
  ['Must be in the class of 2026.', 'graduating class 2026'],
  ['Class of 2026 students only.', 'graduating class 2026'],
  ['Students graduating in 2027 are not eligible.', 'graduating 2027 not eligible'],
  ['This program is not open to students graduating in 2027.', 'graduating 2027 not eligible'],
  ['Must be graduating by December 2026.', 'graduating by 2026-12'],
  // QR1A-1: a later clause about other students, a major excluded and a narrower group name no exclusion of the year.
  ['Students graduating in 2027 are eligible, but former interns are not eligible.', null],
  ['Open to all majors except nursing, graduating in May 2027.', null],
  ['Class of 2027 students who already accepted a return offer are not eligible.', null],
  ['Candidates graduating in May 2027 with prior internships will not be considered for the junior track but are welcome here.', null],
  ['Not open to students graduating in May 2027.', 'graduating 2027 not eligible'],
  ['Open to all majors except students graduating in 2027.', 'graduating 2027 not eligible'],
  ['Students graduating in 2027 are not eligible, but 2026 graduates are welcome.', 'graduating 2027 not eligible'],
  // QR1A-2: a class year then the internship term is no backwards range; a forward range still is one.
  ['Eligibility: Class of 2027 - Summer 2026.', null],
  ['Who should apply: Class of 2027 \u2013 Summer 2026 start in New York.', null],
  ['Eligible students: graduating in May 2027 - June 2026 start date.', null],
  ['Eligibility: Class of 2026 - Summer 2025.', 'graduating class 2026'],
  ['Graduating in May 2026 - June 2025 start date.', 'graduating class 2026'],
  // QR2-5: a bare class year or date, then a later season, is a forward range that holds the student.
  ['Open to students graduating in 2026 - Fall 2027.', null],
  ['Eligible: Class of 2026 - Spring 2027 graduates.', null],
  ['Open to the Class of 2027 - Fall 2028.', null],
  ['Class of 2025 - Spring 2026 graduates only.', 'graduation window 2025 to 2026'],
  ['Eligibility: Class of 2028 - Summer 2027.', 'graduating class 2028'],
  // QR2-11: a month list in brackets and "for any program" keep the exclusion; a narrower group still does not.
  ['Students graduating in 2027 (May or December) are not eligible.', 'graduating 2027 not eligible'],
  ['Candidates graduating in 2027 for any program are not eligible for this cohort.', 'graduating 2027 not eligible'],
  ['Students graduating in May 2027 (Spring or Summer) are not eligible.', 'graduating 2027 not eligible'],
  ['Students graduating in 2027 (who hold a return offer) are not eligible.', null],
  ['Candidates graduating in 2027 for the junior track are not eligible; all others are welcome.', null],
  // QR3-7: a bracketed month list excludes only the graduates of those months; QR3-11: a season followed by "start"
  // after a dash is the start term, not the end of a range.
  ['Students graduating in 2027 (December) are not eligible; May 2027 graduates are welcome.', null],
  ['Students graduating in 2027 (Fall or Winter) are not eligible for this summer cohort.', null],
  ['Students graduating in 2027 (May, August & December) will not be considered.', 'graduating 2027 not eligible'],
  ['New Grad Software Engineer (Class of 2026 - Spring 2027 start).', 'graduating class 2026'],
  ['Class of 2026 - Winter 2027 start date for this new grad role.', 'graduating class 2026'],
];

const CLOSED_TABLE = [
  ...[
    'Applications are reviewed on a rolling basis, so apply early: once a position has been filled, the listing is removed.',
    'When a position has been filled, we will remove the listing from our site.',
    'We will notify every applicant when each position has been filled.',
    'If any position has been filled, we will let you know.',
    'We are no longer accepting applications by mail; please apply online.',
    'Note: we are no longer accepting applications via email. Apply through Workday.',
    'We are no longer accepting applications by fax or in person.',
    'The position has been filled for Summer 2026; we are now accepting applications for Summer 2027.',
    'This position has been filled internally in past years, so we encourage external applicants to apply early.',
    'Applications are closed to current employees.',
    'Please note: the role you are looking for is no longer available in Chicago, but is open in Denver.',
    // QR2-8: the same role open or available at, or for, another named place, and a filled notice for this summer
    // that opens next summer, are live.
    'This internship is no longer available in Boston, but it remains open at our Denver office.',
    'This position is no longer available for the Seattle site, but remains available for our Portland site.',
    'This position has been filled for this summer, and we are now accepting applications for next summer.',
    'This role is no longer available in Austin, but the same role is still open in Dallas.',
    'This internship is no longer available at the Tampa site, but it remains available at our Orlando campus.',
    // QR3-9: open or available at, or for, a named office, plant or site is live.
    'This role is no longer available in Austin, but the role remains open at our Houston plant.',
    'The internship is no longer available in Ohio, but the internship is still available for the Columbus site.',
  ].map((s) => [s, false]),
  ...[
    'This position has been filled.',
    'We are no longer accepting applications.',
    'We are no longer accepting applications for this role.',
    'The position has been filled for Summer 2026.',
    'The position has been filled for Summer 2026. We are now accepting applications for Summer 2027.',
    'This position has been filled internally.',
    'Applications are closed.',
    'Applications are closed to external candidates.',
    'The role you are looking for is no longer available.',
    'Sorry, the job you are looking for is no longer available in our system.',
    'After careful review, the position has been filled.',
    // QR1A-13: "available roles" elsewhere and an unnamed next opening leave the notice closed.
    'This position is no longer available, but available roles are listed on our careers page.',
    'The job you are looking for is no longer available, but open roles can be found on our careers site.',
    'This position has been filled; we are now recruiting for upcoming openings on our careers page.',
    'This internship has been filled, and we are now accepting applications for the next cohort through our talent community.',
    // QR2-8: no place after the verb, or no next term, leaves the notice closed.
    'This position is no longer available, but it remains available for viewing.',
    'This position has been filled for this summer.',
    // QR3-9: open for a group of people, for the public to view or at someone's discretion is no other place.
    'This position is no longer open, but the position is still open for the internal candidates already in our interview process.',
    'This internship is no longer available, but it remains available for the public to view as a reference.',
    'This role is no longer available, but the role is available at the hiring manager\u2019s discretion for referred candidates only.',
  ].map((s) => [s, true]),
];

const LANGUAGE_TABLE = [
  // [text, spoken], missing language or null.
  [['Must be fluent in English or Spanish.', ['english']], null],
  [['Fluent in either English or Spanish.', ['english', 'french']], null],
  [['Fluency in at least one of: Spanish, French, Portuguese, or Mandarin.', ['english', 'french']], null],
  [['Fluent communicator who partners with our French and Italian offices.', ['english']], null],
  [['Bilingual staff serve our Korean community members at the front desk.', ['english']], null],
  // Still fire: no spoken language among the options, an "and" list, a hard word that governs the served people.
  [['Fluency in at least one of: Spanish, French, Portuguese, or Mandarin.', ['english']], 'spanish'],
  [['Must be fluent in Spanish or Portuguese.', ['english']], 'spanish'],
  [['Must be fluent in English and Spanish.', ['english']], 'spanish'],
  [['Must be fluent in English, Spanish, and Portuguese.', ['english']], 'spanish'],
  [['Bilingual Spanish/English required.', ['english']], 'spanish'],
  [['Must be bilingual to serve our Korean community members.', ['english']], 'korean'],
  [['Fluent French required to support our French offices.', ['english']], 'french'],
  // QR1A-12: an "and" list with an "or" inside asks for the "and" part.
  [['Must be fluent in English and Spanish or Portuguese.', ['english']], 'spanish'],
  [['Fluent English and Spanish or Portuguese required.', ['english']], 'spanish'],
  [['Must be fluent in Spanish or Portuguese and English.', ['english']], 'spanish'],
  [['Must be fluent in English and Spanish, or English and French.', ['english']], 'spanish'],
  [['Must be fluent in English and Spanish, or English and French.', ['english', 'french']], null],
  [['Must be fluent in English and Spanish or Portuguese.', ['english', 'portuguese']], null],
  // QR1A-11: a language right after its fluency word is the ask, even before a client or customer noun.
  [['Business-level Japanese client communication is essential.', ['english']], 'japanese'],
  [['Native-level Mandarin customer support experience.', ['english']], 'mandarin'],
  [['Fluent Spanish patient communication skills.', ['english']], 'spanish'],
  [['Proficiency in German client meetings and reporting.', ['english']], 'german'],
];

const YEARS_TABLE = [
  ['If you have 3+ years of experience, please apply to our Software Engineer II opening instead.', 0],
  ['Professionals with 5+ years of experience should visit our experienced hire page.', 0],
  ['Candidates with 4+ years of experience will be considered for a more senior role.', 0],
  ['Experienced hires (3+ years of experience) should see our experienced careers page.', 0],
  ['Interns get 1:1 time with partners who average 20+ years of experience.', 0],
  ['You will learn from mentors bringing 10+ years of experience each.', 0],
  ['Work alongside engineers who average 8+ years of experience.', 0],
  // Still the reader's requirement.
  ['Minimum 4+ years of professional experience required.', 4],
  ['You have 3+ years of experience in data engineering.', 3],
  ['Candidates with 4+ years of experience in SQL are required.', 4],
  ['Applicants should have 5+ years of experience; see our benefits page for perks.', 5],
  // QR1A-7: a page link or an "instead" that does not send these readers elsewhere keeps the requirement.
  ['Senior Engineer: 7+ years of experience required (see the engineering page for team info).', 7],
  ['Candidates need 6+ years of experience managing teams - see the leadership page for the full profile.', 6],
  ['Applicants should have 5+ years of experience in Java, and you can explore our engineering site for more on the stack.', 5],
  ['Requires 6+ years of experience building native mobile apps instead of hybrid web apps.', 6],
  // QR2-4: the reader-address forms of a redirect send these readers elsewhere; a requirement or a link in another
  // clause does not.
  ['Those of you with 5+ years of experience should visit our careers page for senior roles.', 0],
  ['If you bring 5+ years of experience, please apply for our Software Engineer II role instead.', 0],
  ['Candidates who have 5+ years of experience should apply to our experienced hire openings instead.', 0],
  ["If you've got 4+ years of industry experience, see our experienced careers page.", 0],
  ['If you\u2019ve got 4+ years of industry experience, see our experienced careers page.', 0],
  ['Graduates with 3+ years of work experience should apply through our experienced professionals portal.', 0],
  ['Candidates who have 5+ years of experience in Python are required; see our benefits page for perks.', 5],
  ['Those of you with 4+ years of experience must also complete a coding test; visit our careers page for details.', 4],
  // QR3-4: a dash right after the years opens the redirect, and a must or required that governs the redirect verb, or
  // a word after the redirect, is no requirement. QR3-14: a page or portal to apply through, with no other role or
  // level, sends no one elsewhere.
  ['If you have 5+ years of experience, you must apply through our experienced hire portal instead.', 0],
  ['Candidates with 5+ years of experience are required to apply via our experienced hires page instead.', 0],
  ['Professionals with 5+ years of experience \u2013 please visit our experienced careers page.', 0],
  ['Experienced hires with 6+ years of experience - see our lateral hiring page.', 0],
  ['Applicants with 4+ years of experience should apply to our senior roles instead, since a degree is not necessary there.', 0],
  ['Candidates having 4+ years of experience in payroll should apply through our online portal.', 4],
  ['If you possess 5+ years of experience in tax, see our careers page to apply for this role.', 5],
];

const TITLE_TABLE = [
  ...[
    'Data Analyst Intern (rising senior)',
    'Senior Year Co-op',
    'Intern (Senior Undergraduate)',
    'Principal Gifts Intern',
    'Major and Principal Giving Intern',
    'Assistant to the Director Intern',
    'Executive Director Office Intern',
    'Summer Intern, Senior Product Analytics',
    'Engineering Intern - Team Lead Tools',
    'Senior Nursing Student Extern',
  ].map((t) => [t, null]),
  ['Senior Data Analyst', 'senior title'],
  ['Senior Intern Coordinator', 'senior title'],
  ['Principal Gifts Officer', 'senior title'],
  ['Team Lead, Intern Program', 'lead title'],
  ['Executive Director', 'senior title'],
  ['Senior Student Success Manager', 'senior title'],
  // QR1A-10: a level word that starts a role after the separator ranks the job.
  ['Early Careers & Internships - Senior Recruiter', 'senior title'],
  ['Co-op - Director of Engineering', 'senior title'],
  ['Fellowship - Senior Fellow', 'senior title'],
  ['Student Intern - Senior Software Engineer (Mentor)', 'senior title'],
];

test('TR-2 grad-window table: dash ranges, cohort and alumni class years and exclusions read right', () => {
  check(GRAD_TABLE, (s) => gradOutside(s, GRAD));
});

test('TR-3 closed table: conditional, by-mail, next-term, past-years, internal-only and other-city lines are live', () => {
  check(CLOSED_TABLE, (s) => CLOSED.test(s));
  check(CLOSED_TABLE, (s) => jdRule({ text: s, location: '' }, {}) === 'closed');
});

test('TR-4 language table: English as one accepted option and a language adjective ask for no language', () => {
  check(LANGUAGE_TABLE, ([s, spoken]) => missingLanguage(s, spoken));
});

test('TR-5 years table: a redirect to another opening and mentors\' years are not the reader\'s requirement', () => {
  check(YEARS_TABLE, (s) => requiredYears(s));
});

test('TR-6 title table: a student\'s school year, a fundraising program, an office and a team name rank no job', () => {
  check(TITLE_TABLE, (t) => seniorityAbove(t, 'entry'));
  const pipelineText = ['# Pipeline', '', '## Pending', ...TITLE_TABLE.map(([t], i) => `- [ ] https://jobs.example.com/${i} | Acme | ${t} | unknown`), ''].join('\n');
  const failed = new Set(prefilter({ pipelineText, preset: null, config: { locations: [] }, cycle: null }).map((l) => Number(/example\.com\/(\d+)/.exec(l)[1])));
  // QRF-6 (2026-12-15, owner decision): a lead title is an unclear title level now; the prefilter leaves it to triage
  // (it failed before), and titleLevel still reads a level wherever the shared rule does.
  check(TITLE_TABLE.map(([t, want], i) => [[t, i], want !== null && want !== 'lead title']), ([, i]) => failed.has(i));
  check(TITLE_TABLE.map(([t, want]) => [t, want !== null]), (t) => titleLevel(t) !== null);
});

// The new wordings scan untrusted job text, so the 200 KB adversarial bound of review-fix-2026-12-13-qr2 holds for them.
const ADVERSARIAL_SIZE = 200_000;
const fill = (unit) => unit.repeat(Math.ceil(ADVERSARIAL_SIZE / unit.length)).slice(0, ADVERSARIAL_SIZE);
const ADVERSARIAL = {
  grad: ['class of 2026 - class of 2027 interns ', 'graduating in 2026 - 2027 are not ', 'not open to students graduating in 2026 Dec 2026-May ', 'graduating in 2026, 2027, 2028 - ', 'Students graduating in 2027 are eligible, but former interns are not ', 'except nursing, graduating in May 2027 except students ', 'Class of 2027 - Summer 2026 - ', 'graduating in 2026 - Fall 2027 - Fall ', 'graduating in 2027 (May or December (May or ', 'graduating in 2027 for any for any program ', 'graduating in 2027 (maymaymaymaymaymaymaymaymaymaymaymaymaymay ', 'graduating in 2027 (May May May May May May May May May May May ', 'graduating in 2027 (December) (Fall or Winter ', 'Class of 2026 - Spring 2027 start start '],
  closed: ['once a position has been filled for Summer 2026 now accepting ', 'no longer accepting applications by ', 'applications are closed to current ', 'the role you are looking for is no longer available in but ', 'has been filled for Summer 2026; we are now recruiting for ', 'is no longer available, but available roles in ', 'is no longer available but it remains open at our but remains available for the ', 'has been filled for this summer now accepting for next ', 'is no longer open, but the position is still open for the internal for the ', 'but it remains available at our our our '],
  language: ['Fluent in English or Spanish, French or ', 'Spanish, French, Portuguese, or Mandarin, ', 'bilingual French and Italian offices French and ', 'fluent at least one of: Spanish or ', 'English and Spanish or Portuguese and ', 'English and Spanish, or English and French, or ', 'Business-level Japanese client '],
  years: ['If you have 3+ years instead ', 'partners who average 20+ years bringing 10+ years ', 'Experienced hires (3+ years of experience) should see our ', 'Candidates with 6+ years see the page instead ', 'Those of you with 5+ years instead ', "If you've got 4+ years see our page; ", 'Candidates who have 5+ years apply to our ', 'Professionals with 5+ years of experience - - ', 'If you have 5+ years, you must apply must apply through our experienced '],
};
const RULES = {
  grad: (t) => gradOutside(t, GRAD),
  closed: (t) => jdRule({ text: t, location: '' }, {}),
  language: (t) => missingLanguage(t, ['english', 'french']),
  years: (t) => requiredYears(t),
};

test('g1 timing: the new wordings read a 200 KB adversarial text in well under a second', () => {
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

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
import { prefilter } from '../../scripts/prefilter.mjs';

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
  check(TITLE_TABLE.map(([t, want], i) => [[t, i], want !== null]), ([, i]) => failed.has(i));
});

// The new wordings scan untrusted job text, so the 200 KB adversarial bound of review-fix-2026-12-13-qr2 holds for them.
const ADVERSARIAL_SIZE = 200_000;
const fill = (unit) => unit.repeat(Math.ceil(ADVERSARIAL_SIZE / unit.length)).slice(0, ADVERSARIAL_SIZE);
const ADVERSARIAL = {
  grad: ['class of 2026 - class of 2027 interns ', 'graduating in 2026 - 2027 are not ', 'not open to students graduating in 2026 Dec 2026-May ', 'graduating in 2026, 2027, 2028 - '],
  closed: ['once a position has been filled for Summer 2026 now accepting ', 'no longer accepting applications by ', 'applications are closed to current ', 'the role you are looking for is no longer available in but '],
  language: ['Fluent in English or Spanish, French or ', 'Spanish, French, Portuguese, or Mandarin, ', 'bilingual French and Italian offices French and ', 'fluent at least one of: Spanish or '],
  years: ['If you have 3+ years instead ', 'partners who average 20+ years bringing 10+ years ', 'Experienced hires (3+ years of experience) should see our '],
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

// lib/shared/job-filters.mjs: free filters with a kept reason per drop, holds for companies in process or recently
// rejected, the drop log records and the weekly filter report. Fake companies and people only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dropRecords, filterReport, filterRows, gradOutside, missingLanguage, normName, parsePay, parseTracker, refusesSponsorship, ruleHit, staffingAgency, trackerIndex } from '../../lib/shared/job-filters.mjs';

const TRACKER = [
  '| # | Date | Company | Role | Score | Status | Notes |',
  '|---|------|---------|------|-------|--------|-------|',
  '| 1 | 2026-11-20 | Acme Robotics | Software Engineer Intern | 4.1/5 | **Applied** | src=greenhouse |',
  '| 2 | 2026-10-01 | Globex | Data Analyst | 3.9/5 | Interview | |',
  '| 3 | 2026-11-01 | Initech | Backend Engineer | 3.0/5 | Rejected | |',
  '| 4 | 2026-05-01 | Umbrella Labs | QA Engineer | 3.0/5 | Rejected | |',
  '| 5 | 2026-11-25 | Hooli | Platform Engineer | 4.0/5 | Evaluated | |',
].join('\n');
const TODAY = '2026-12-03';
const row = (n, company, title, extra = {}) => ({ url: `https://jobs.example.com/${n}`, company, title, location: 'Remote', text: '', ...extra });

test('parseTracker reads rows by header label and strips bold from the status', () => {
  const rows = parseTracker(TRACKER);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows[0], { num: '1', date: '2026-11-20', company: 'Acme Robotics', role: 'Software Engineer Intern', status: 'Applied', notes: 'src=greenhouse', url: '' });
});

test('trackerIndex: applied by company and title, in process for active statuses and recent Applied, rejected within the cooldown only', () => {
  const idx = trackerIndex(parseTracker(TRACKER), { today: TODAY });
  assert.equal(idx.applied.get('acme robotics|software engineer intern'), '#1');
  assert.ok(!idx.applied.has('hooli|platform engineer'), 'Evaluated is not applied');
  assert.deepEqual([...idx.inProcess.keys()].sort(), ['acme robotics', 'globex']);
  assert.deepEqual([...idx.rejected.keys()], ['initech'], 'a rejection older than 90 days no longer holds');
  const exempt = trackerIndex(parseTracker(TRACKER), { today: TODAY, exempt: new Set(['globex']) });
  assert.ok(!exempt.inProcess.has('globex'));
});

test('filterRows: duplicates, applied on another board, holds, then rules; every drop keeps a rule and reason', () => {
  const idx = trackerIndex(parseTracker(TRACKER), { today: TODAY });
  const rows = [
    row(1, 'Fabrikam', 'Software Engineer'),
    row(1, 'Fabrikam', 'Software Engineer'),
    { ...row(2, 'Fabrikam', 'Software Engineer'), url: 'https://boards.example.org/fabrikam/2' },
    row(9, 'Fabrikam', 'Software Engineer'),
    { ...row(3, 'Acme Robotics', 'Software Engineer Intern'), url: 'https://www.linkedin.com/jobs/view/3' },
    row(4, 'Globex', 'Data Engineer'),
    row(5, 'Initech', 'Frontend Engineer'),
    row(6, 'Contoso', 'Staff Engineer'),
    row(7, 'Northwind', 'Engineer', { text: 'Must be fluent in German.' }),
    row(8, 'Tailspin', 'Engineer', { text: 'old text' }),
  ];
  const extra = (r) => (r.text === 'old text' ? { rule: 'closed', reason: 'rule closed' } : null);
  const res = filterRows(rows, { index: idx, profile: { maxSeniority: 'entry' }, extraRules: [extra] });
  // Row 9 has the same company and title as row 1 on the same board: a second opening, kept. Rows 6 (a title level) and 7
  // (a language) hit only unclear rules, so they are kept for the model, which reads them with the hint (follow-up
  // 2026-12-15); the extra rule's hit is clear by default and still drops row 8.
  assert.deepEqual(res.kept.map((r) => r.url), ['https://jobs.example.com/1', 'https://jobs.example.com/9', 'https://jobs.example.com/6', 'https://jobs.example.com/7']);
  assert.deepEqual(res.dropped.map((d) => d.rule), ['duplicate', 'duplicate', 'applied', 'closed']);
  assert.match(res.dropped[2].reason, /already applied \(#1\), possibly on another board/);
  assert.deepEqual(res.held.map((h) => h.rule), ['in-process', 'rejected-recently']);
  assert.match(res.held[1].reason, /held until 2027-01-30/);
  for (const d of [...res.dropped, ...res.held]) assert.ok(d.reason.length > 0);
});

test('parsePay reads hourly and yearly ranges, k amounts and skips a bare small amount', () => {
  assert.deepEqual(parsePay('Pay: $40 - $48/hr plus benefits'), { low: 40, high: 48, unit: 'hour', hourlyLow: 40, hourlyHigh: 48 });
  assert.equal(parsePay('$95,000 to $120,000 per year').hourlyHigh, 57.69);
  assert.equal(parsePay('Salary $120k-$140k').unit, 'year');
  assert.equal(parsePay('A $40 application fee'), null);
  assert.equal(parsePay('no pay here'), null);
});

test('rules: pay below minimum, agency, sponsorship, grad window, work mode and preferred language', () => {
  assert.deepEqual(ruleHit(row(1, 'Fabrikam', 'Intern', { text: 'Pay $18-$20 per hour.' }), { minHourly: 22 }), { rule: 'pay', reason: 'pays up to $20/hr, below your minimum $22/hr' });
  assert.equal(ruleHit(row(1, 'Fabrikam', 'Intern', { text: 'Pay $18-$25 per hour.' }), { minHourly: 22 }), null);
  assert.match(staffingAgency('Bright Staffing Group', ''), /agency/);
  assert.match(staffingAgency('Fabrikam', 'We are hiring on behalf of our client, a fintech.'), /unnamed client/);
  assert.equal(staffingAgency('Fabrikam', 'Our clients love our product.'), null);
  assert.ok(refusesSponsorship('We are unable to sponsor visas for this role.'));
  assert.ok(refusesSponsorship('Applicants must be authorized to work without sponsorship.'));
  assert.equal(ruleHit(row(1, 'Fabrikam', 'Intern', { text: 'We do not offer sponsorship.' }), { needsSponsorship: false }), null);
  assert.equal(ruleHit(row(1, 'Fabrikam', 'Intern', { text: 'We do not offer sponsorship.' }), { needsSponsorship: true }).rule, 'sponsorship');
  assert.match(gradOutside('Open to students graduating between December 2026 and June 2027.', '2027-12'), /window 2026 to 2027/);
  assert.equal(gradOutside('Open to students graduating between December 2026 and June 2027.', '2027-05'), null);
  assert.match(gradOutside('Class of 2026 only.', '2027-05'), /class 2026/);
  assert.equal(gradOutside('No dates here.', '2027-05'), null);
  assert.equal(ruleHit(row(1, 'Fabrikam', 'Intern', { location: 'Austin, TX (On-site)' }), { workModes: ['remote'] }).rule, 'work-mode');
  assert.equal(ruleHit(row(1, 'Fabrikam', 'Intern', { location: 'Remote or hybrid' }), { workModes: ['remote'] }), null, 'two modes named: left for the model');
  assert.equal(missingLanguage('Spanish is a plus.'), null);
  assert.equal(missingLanguage('Fluency in Spanish required.', ['english', 'spanish']), null);
});

test('filterReport: counts per rule worst first, held marked, a url counted once per rule, examples kept', () => {
  const recs = [
    ...dropRecords('2026-11-28', [{ row: row(1, 'Bright Staffing', 'Engineer'), rule: 'agency', reason: 'agency' }, { row: row(2, 'Fabrikam', 'Staff Engineer'), rule: 'seniority', reason: 'senior title' }]),
    ...dropRecords('2026-11-29', [{ row: row(3, 'Contoso', 'Lead Engineer'), rule: 'seniority', reason: 'lead title' }, { row: row(4, 'Globex', 'Data Engineer'), rule: 'in-process', reason: 'in process' }]),
    ...dropRecords('2026-11-30', [{ row: row(4, 'Globex', 'Data Engineer'), rule: 'in-process', reason: 'in process' }]),
    ...dropRecords('2026-11-01', [{ row: row(9, 'Old Co', 'Engineer'), rule: 'pay', reason: 'old' }]),
  ];
  const rep = filterReport(recs, { from: '2026-11-27', to: '2026-12-03' });
  assert.equal(rep.dropped, 3);
  assert.equal(rep.held, 1);
  assert.deepEqual(rep.groups.map((g) => [g.rule, g.count]), [['seniority', 2], ['agency', 1], ['in-process', 1]]);
  assert.equal(rep.lines[0], 'Filter report 2026-11-27 to 2026-12-03: 3 posting(s) dropped and 1 held by free filters, no model calls');
  assert.ok(rep.lines.includes('- in-process (held): 1'));
  assert.ok(rep.lines.includes('  - Fabrikam | Staff Engineer: senior title'));
});

// Review fixes (phase 2 NEEDS_CHANGES item 6 and NITs): conservative rules keep eligible postings.
test('seniority reads words in context: staff accountant, staff nurse, associate PM and a bare lead stay', () => {
  for (const t of ['Staff Accountant', 'Staff Nurse - New Grad RN', 'Associate Product Manager', 'Assistant Store Manager Trainee', 'Lead Generation Intern', 'Leadership Development Program']) assert.equal(ruleHit(row(1, 'Fabrikam', t), { maxSeniority: 'entry' }), null, t);
  for (const t of ['Staff Software Engineer', 'Senior Data Analyst', 'Engineering Manager', 'Tech Lead', 'Lead Engineer', 'Software Engineer III']) assert.equal(ruleHit(row(1, 'Fabrikam', t), { maxSeniority: 'entry' })?.rule, 'seniority', t);
});

test('agency text: a consultancy working on behalf of its clients is kept; a single unnamed client is not', () => {
  assert.equal(staffingAgency('Fabrikam Consulting', 'Our analysts deliver work on behalf of our clients across industries.'), null);
  assert.match(staffingAgency('Fabrikam', 'We are hiring on behalf of our client, a fintech.'), /unnamed client/);
});

test('grad window: "by June 2027" is an upper bound by month; a year-only class still matches by year', () => {
  assert.equal(gradOutside('Must be graduating by June 2027.', '2026-12'), null);
  assert.equal(gradOutside('Must be graduating by June 2027.', '2027-05'), null);
  assert.match(gradOutside('Must be graduating by June 2027.', '2027-12'), /by 2027-06/);
  assert.equal(gradOutside('Class of 2027.', '2027-05'), null);
});

test('parsePay needs a pay context and skips tuition, relocation and bonus amounts', () => {
  assert.equal(parsePay('We reimburse $5,250 per year tuition.'), null);
  assert.equal(parsePay('A $25,000 relocation package and a $10,000 signing bonus.'), null);
  assert.equal(parsePay('Benefits: $5,250 per year tuition. Pay: $30-$35/hr.').hourlyHigh, 35);
  assert.equal(parsePay('Base salary $95,000 - $110,000.').unit, 'year');
  assert.equal(ruleHit(row(1, 'Fabrikam', 'Intern', { text: 'We reimburse $5,250 per year tuition.' }), { minHourly: 20 }), null);
});

test('language and work mode: "native mobile apps for the Chinese market" and "eye for polish" ask for no language; "not remote" is not a remote posting', () => {
  assert.equal(missingLanguage('Build native mobile apps for the Chinese market.'), null);
  assert.equal(missingLanguage('Proficiency in Figma and an eye for polish.'), null);
  assert.equal(missingLanguage('Native-level German is required.'), 'german');
  assert.equal(ruleHit(row(1, 'Fabrikam', 'Intern', { location: 'Austin, TX', text: 'This role is not remote; you will work on-site.' }), { workModes: ['onsite'] }), null);
});

test('applied on another board uses the repo company key: "Acme Corp" matches a tracker "Acme"', () => {
  const keyOf = (s) => normName(s).replace(/\b(corp|inc|llc)\b/g, '').trim();
  const idx = trackerIndex(parseTracker(['| # | Date | Company | Role | Status |', '|---|---|---|---|---|', '| 1 | 2026-10-01 | Acme | Data Intern | Rejected |'].join('\n')), { today: TODAY, keyOf });
  const res = filterRows([row(1, 'Acme Corp', 'Data Intern')], { index: idx, keyOf });
  assert.equal(res.dropped[0]?.rule, 'applied');
});

// M-002-S16
test('M-002-S16 normal: work-auth drops a posting that requires a clearance or US citizenship the profile cannot meet; unset keeps it', () => {
  const row = (text) => ({ url: 'https://x.example/1', company: 'Fabrikam', title: 'Data Intern', location: 'Remote', text });
  const clearance = row('Requirements: an active Secret clearance. Python.');
  const citizen = row('Applicants must be U.S. citizens. SQL.');
  assert.deepEqual(ruleHit(clearance, { clearance: false }), { rule: 'work-auth', reason: 'requires a security clearance you cannot get' });
  assert.deepEqual(ruleHit(citizen, { citizen: false }), { rule: 'work-auth', reason: 'requires US citizenship' });
  assert.equal(ruleHit(clearance, {}), null, 'unset keeps the row');
  assert.equal(ruleHit(citizen, { citizen: true }), null, 'a citizen meets it');
  assert.equal(ruleHit(citizen, { clearance: false }), null, 'clearance false alone does not judge citizenship');
  assert.equal(ruleHit(row('Security clearance preferred. Python.'), { clearance: false }), null, 'a preferred clearance is no requirement');
});
test('M-002 fix 2: work-auth ignores a sentence that says the clearance or citizenship is not needed', () => {
  const row = (text) => ({ url: 'https://x.example/1', company: 'Fabrikam', title: 'Data Intern', location: 'Remote', text });
  const both = { clearance: false, citizen: false };
  for (const text of [
    'This role does not require a security clearance.',
    'This role doesn\'t require a security clearance.',
    'No security clearance needed.',
    'No security clearance is required for this internship.',
    'A security clearance is not necessary.',
    'You do not need to be a US citizen to apply.',
    'Applicants do not need to be U.S. citizens.',
    'We will not require U.S. citizenship.',
  ]) assert.equal(ruleHit(row(`${text} Python and SQL.`), both), null, text);
  assert.equal(ruleHit(row('No prior experience needed. Must be a U.S. citizen.'), both)?.rule, 'work-auth', 'a negation in another sentence does not hide the requirement');
  assert.equal(ruleHit(row('Requires an active Secret clearance. No relocation needed.'), both)?.rule, 'work-auth');
  // A negated clause in the same sentence does not hide the requirement beside it.
  for (const text of [
    'No visa sponsorship, US citizenship required.',
    'This role requires an active security clearance and does not require relocation.',
    'Must be a U.S. citizen, no prior experience needed.',
    'Applicants must be US citizens and will not require visa sponsorship.',
  ]) assert.equal(ruleHit(row(text), both)?.rule, 'work-auth', text);
});

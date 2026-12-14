// Review 2026-12-13, group g2 (shared job filters, title prefilter, cycle terms), pack side. Each rule false positive
// here drops a live, fitting posting for good, so every widened guard is paired with true positives that still fire.
// TR-4: a graduation window with "or later" or several class years. TR-5: a language that is welcomed, an asset or
// taught on the job. TR-6: consulting firms that serve clients and government personnel offices are not agencies.
// TR-8: senior, principal, director, chief of staff that name an office, a group or a client population. TR-9: the pay
// rule reads every pay figure. TR-11: "remote" in a product name is no work mode; "in-person" is on-site. FD-1: terms of
// this calendar year that have not started stay in cycle after the rollover month. Fake companies, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gradOutside, missingLanguage, parsePay, postingMode, ruleHit, seniorityAbove, staffingAgency } from '../../lib/shared/job-filters.mjs';
import { prefilter } from '../../scripts/prefilter.mjs';
import { computeCycle } from '../../scripts/cycle.mjs';
import { loadPreset } from '../../lib/presets.mjs';
import { line, pipelineText, jobUrl } from '../helpers/script-harness.mjs';

const row = (o = {}) => ({ url: 'https://example.test/jobs/1', company: 'Fabrikam', title: 'Intern', location: '', text: '', ...o });

test('TR-4 grad window: "or later", "or after", several class years and a "through" range keep a student inside them', () => {
  const grad = '2027-05';
  for (const t of [
    'Must have an expected graduation date of December 2026 or later.',
    'Candidates should have a graduation date in 2026 or later.',
    'Open to students graduating in December 2026 or May 2027.',
    'Open to students graduating in Fall 2026 through Spring 2027.',
    'Open to the Class of 2026 or 2027.',
    'Class of 2026, 2027 and 2028 students are eligible.',
    'expected graduation in 2026 or after',
  ]) {
    assert.equal(gradOutside(t, grad), null, t);
    assert.equal(ruleHit(row({ text: t }), { gradDate: grad }), null, t);
  }
});

test('TR-4 grad window: true positives still fire', () => {
  assert.match(gradOutside('Class of 2026 only.', '2027-05'), /class 2026/);
  assert.match(gradOutside('Open to the Class of 2026 or 2027.', '2028-05'), /class 2026 or 2027/);
  assert.ok(gradOutside('Must have an expected graduation date of December 2026 or later.', '2026-05'));
  assert.ok(gradOutside('Candidates should have a graduation date in 2028 or later.', '2027-05'));
  assert.ok(gradOutside('Open to students graduating in Fall 2026 through Spring 2027.', '2027-12'));
  assert.match(gradOutside('Must be graduating by June 2027.', '2027-12'), /by 2027-06/);
  assert.match(gradOutside('Open to students graduating between December 2026 and June 2027.', '2027-12'), /window 2026 to 2027/);
});

test('TR-5 language: a welcomed, preferred or taught language asks for nothing', () => {
  for (const t of [
    'Bilingual Spanish speakers are encouraged to apply.',
    'Bilingual (English/Spanish) candidates strongly encouraged to apply.',
    'Bilingual in Spanish a strong plus.',
    'Bilingual Spanish/English is an asset.',
    'We offer free Spanish proficiency classes to all employees.',
  ]) assert.equal(missingLanguage(t), null, t);
});

test('TR-5 language: a stated requirement still fires', () => {
  assert.equal(missingLanguage('Fluency in Spanish required.'), 'spanish');
  assert.equal(missingLanguage('Must be bilingual in Spanish and English.'), 'spanish');
  assert.equal(missingLanguage('Native-level German is required.'), 'german');
  assert.equal(missingLanguage('Business-level Japanese proficiency is a must.'), 'japanese');
});

test('TR-6 agency: consulting firms that staff client projects and government personnel offices are employers', () => {
  for (const t of ['As an intern you may be staffed on a project for one of our clients.', 'Last summer our interns helped our client, a global retailer, redesign its supply chain.', 'You will work on behalf of a client in the public sector.']) {
    assert.equal(staffingAgency('Deloitte', t), null, t);
  }
  for (const c of ['Office of Personnel Management', 'U.S. Office of Personnel Management', 'Navy Personnel Command', 'Personnel Board of Jefferson County', 'Placement Labs']) {
    assert.equal(staffingAgency(c, ''), null, c);
  }
});

test('TR-6 agency: staffing names and unnamed-client postings still fire', () => {
  for (const c of ['Bright Staffing Group', 'Express Personnel', 'Acme Personnel Services, Inc.', 'Apex Placement Agency', 'Hays Recruitment', 'Tech Talent Solutions']) assert.match(staffingAgency(c, ''), /agency/, c);
  for (const t of ['We are hiring on behalf of our client, a fintech.', 'Our client, a leading bank, is seeking a summer analyst.', 'We are recruiting on behalf of one of our clients.', 'We are a staffing agency placing interns.']) {
    assert.match(staffingAgency('Fabrikam', t), /unnamed client/, t);
  }
});

const ENTRY_TITLES = ['Principal Investing Summer Analyst', 'Investment Banking Analyst - Principal Finance Group', 'Policy Intern, Office of the Director', 'Intern, Senior Services', 'Senior Living Marketing Intern', 'Senior Care Aide', 'Data Science Intern - Senior Leadership Analytics', 'Director of Photography Intern', 'Chief of Staff Intern'];
const SENIOR_TITLES = ['Senior Software Engineer', 'Principal Engineer', 'Director of Engineering', 'Chief Technology Officer', 'Senior Analyst', 'Head of Data', 'Chief of Staff', 'Director of Photography'];
const CYCLE = { today: '2026-12-13', phase: 'student', terms: [], newgrad_years: [2027], internship_years: [2027], experience_ceiling_years: 1 };
const CONFIG = { dealbreakers: [], tracks: [{ kind: 'internship', graduation: '2027-05', resume_variant: 'a' }] };
const prefilterOf = (title) => prefilter({ pipelineText: pipelineText({ pending: [line(jobUrl(1), 'Example Org', title)] }), applicationsText: '', config: CONFIG, preset: {}, cycle: CYCLE }).join('\n');

test('TR-8 titles: words that name an office, a group or a client population are not the job level', () => {
  for (const t of ENTRY_TITLES) {
    assert.doesNotMatch(prefilterOf(t), /above entry level|senior title/, t);
    assert.equal(seniorityAbove(t, 'entry'), null, t);
  }
});

test('TR-8 titles: senior, principal, director, chief and head-of titles still fail', () => {
  for (const t of SENIOR_TITLES) assert.match(prefilterOf(t), /Title pre-filter: (above entry level|senior title) /, t);
  for (const t of ['Senior Software Engineer', 'Principal Engineer', 'Director of Engineering', 'Senior Analyst', 'Head of Data']) assert.equal(seniorityAbove(t, 'entry'), 'senior title', t);
});

test('TR-9 pay: the rule reads every pay figure, so a tier or a city that pays enough keeps the job', () => {
  for (const t of [
    'Pay range: $22.00-$28.00/hr in Ohio; $32.00-$40.00/hr in New York City.',
    'Undergraduate interns: $25/hr. Graduate interns: $40/hr.',
    'This employer complies with the NYC minimum wage of $16.50 per hour. Interns earn $35-$45/hr.',
    'Base pay starts at $18/hr for sophomores and goes up to $38/hr for seniors.',
    'Pay is $25 per hour (bachelor\'s) or $45 per hour (PhD).',
  ]) assert.equal(ruleHit(row({ text: t }), { minHourly: 30 }), null, t);
  // The first figure is still what parsePay reports for the listed-pay midpoint.
  assert.deepEqual(parsePay('Pay: $40 - $48/hr plus benefits'), { low: 40, high: 48, unit: 'hour', hourlyLow: 40, hourlyHigh: 48 });
});

test('TR-9 pay: every figure below the minimum still fires', () => {
  assert.equal(ruleHit(row({ text: 'Pay range: $18-$20/hr in Ohio; $22-$24/hr in New York City.' }), { minHourly: 30 }).rule, 'pay');
  assert.equal(ruleHit(row({ text: 'Pay $18-$20 per hour.' }), { minHourly: 22 }).reason, 'pays up to $20/hr, below your minimum $22/hr');
});

test('TR-11 work mode: "remote" in a product or company story is no work mode; "in-person" is on-site', () => {
  assert.equal(postingMode('New York, NY', 'You will build tools for remote patient monitoring devices.'), null);
  assert.equal(postingMode('Chicago, IL', 'Work on our remote sensing platform.'), null);
  assert.equal(postingMode('Seattle, WA', 'We were founded as a remote-first startup; this role is based in our Seattle hub.'), null);
  assert.equal(postingMode('Austin, TX', 'In-person collaboration three days a week; Fridays are work from home.'), null);
  assert.equal(postingMode('Austin, TX', 'This is an in-person role.'), 'onsite');
  for (const [loc, t] of [['New York, NY', 'remote patient monitoring devices'], ['Chicago, IL', 'remote sensing platform']]) {
    assert.equal(ruleHit(row({ location: loc, text: t }), { workModes: ['onsite', 'hybrid'] }), null, t);
  }
});

test('TR-11 work mode: a remote posting still reads as remote', () => {
  assert.equal(postingMode('Remote', ''), 'remote');
  assert.equal(postingMode('Remote - US', 'Build things.'), 'remote');
  assert.equal(postingMode('', 'This is a fully remote position.'), 'remote');
  assert.equal(postingMode('', 'This role is remote.'), 'remote');
  assert.equal(postingMode('', 'You can work remotely from anywhere in the US.'), 'remote');
  assert.equal(ruleHit(row({ location: 'Remote', text: '' }), { workModes: ['onsite'] }).rule, 'work-mode');
});

const label = (c) => c.terms.map((t) => `${t.name} ${t.year}`);
const TRACK = [{ kind: 'internship', graduation: '2029-05', resume_variant: 'a' }];

test('FD-1 cycle: a term of this calendar year that has not started stays in cycle after the rollover month', () => {
  const cal = (id) => loadPreset(id).recruiting_calendar;
  const at = (id, today) => label(computeCycle({ tracks: TRACK, calendar: cal(id), today }));
  // software-cs rolls over in July; its Fall term starts in August.
  assert.ok(at('software-cs', '2026-07-15').includes('Fall 2026'), at('software-cs', '2026-07-15').join(', '));
  // accounting and nursing: Fall starts in September, rollover in July.
  for (const id of ['accounting', 'nursing']) for (const d of ['2026-07-10', '2026-08-20']) assert.ok(at(id, d).includes('Fall 2026'), `${id} ${d}: ${at(id, d).join(', ')}`);
  // finance and statistics roll over in April: Summer and Fall of this year are still coming.
  for (const id of ['finance-economics', 'statistics-math-actuarial']) {
    const terms = at(id, '2026-04-10');
    assert.ok(terms.includes('Summer 2026') && terms.includes('Fall 2026'), `${id}: ${terms.join(', ')}`);
  }
  // consulting rolls over in January: in January and February it has terms.
  for (const d of ['2026-01-10', '2026-02-20']) assert.ok(at('consulting', d).length > 0, d);
  // Once the rollover month passes, every term of the cycle year counts: the year's postings are open.
  assert.ok(at('software-cs', '2026-07-15').includes('Fall 2027'), at('software-cs', '2026-07-15').join(', '));
});

test('FD-1 cycle: a term that has started, or that starts after the internship graduation, stays out', () => {
  const cal = loadPreset('software-cs').recruiting_calendar;
  const sept = label(computeCycle({ tracks: TRACK, calendar: cal, today: '2026-09-10' }));
  assert.ok(!sept.includes('Fall 2026') && !sept.includes('Summer 2026'), sept.join(', '));
  const early = label(computeCycle({ tracks: [{ kind: 'internship', graduation: '2027-05', resume_variant: 'a' }], calendar: cal, today: '2026-07-15' }));
  assert.ok(early.includes('Fall 2026') && !early.some((t) => /2027/.test(t) && !/^(Winter|Spring) 2027$/.test(t)), early.join(', '));
  // The prefilter keeps a Fall 2026 co-op in July and still drops a Fall 2025 one.
  const cycle = computeCycle({ tracks: TRACK, calendar: cal, today: '2026-07-15' });
  const pf = (title) => prefilter({ pipelineText: pipelineText({ pending: [line(jobUrl(1), 'Example Org', title)] }), applicationsText: '', config: CONFIG, preset: {}, cycle }).join('\n');
  assert.doesNotMatch(pf('Software Engineer Co-op - Fall 2026'), /term not in cycle/);
  assert.match(pf('Software Engineer Co-op - Fall 2025'), /term not in cycle/);
});

// lib/shared/answer-rules.mjs: the per-application questions (why-us, pay, start date and term, location preference,
// relatives, previous employment, referral, a referral how-did-you-hear answer), the save decision for each answer the
// user gives, and how the user wants each per-application kind handled. A fixed handling answer fills a field of that
// kind but never a yes/no question, salary handling never answers a posting with a pay range or a profile with a
// compensation target, and the company-tied kinds take only "ask". Each probe of the 2026-12-07 review 3 is a case.
// Pure functions; fake data only.
//
// Run:  node --test tests/shared/answer-rules-handling.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RuleError, handlingAnswer, handlingCategoryOf, perApplication, readHandling, saveDecision, validateHandling } from '../../lib/shared/answer-rules.mjs';

const AT = { company: 'Example Robotics' };

test('perApplication names the category of each question answered for each application', () => {
  for (const [label, category] of [
    ['Why do you want to work at Example Robotics?', 'why_us'],
    ['What are your salary expectations?', 'salary'],
    ['Desired compensation', 'salary'],
    ['When can you start?', 'start_date'],
    ['Earliest start date', 'start_date'],
    ['Are you available to start in June?', 'start_date'],
    ['Desired start term', 'start_date'],
    ['Which term are you applying for (Summer/Fall)?', 'start_date'],
    ['Availability', 'start_date'],
    ['Preferred office location', 'location_preference'],
    ['Desired work location', 'location_preference'],
    ['Desired location', 'location_preference'],
    ['Do you have relatives employed at Example Robotics?', 'relatives'],
    ['Have you ever worked for us?', 'previously_employed'],
    ['Were you referred by a current employee?', 'referral'],
  ]) assert.equal(perApplication(label, AT)?.category, category, label);
  assert.equal(perApplication('How did you hear about this job?', { value: 'Employee Referral' })?.category, 'how_heard', 'a referral answer is about this application only');
});

test('stable answers are not per-application: overtime or shift availability, pay structure, other organizations, a doctor', () => {
  for (const label of [
    'What is your availability to work overtime?',
    'Shift availability',
    'Do you have availability constraints we should know about?',
    'What compensation structure motivates you?',
    'Have you previously worked for any government agency?',
    'Have you worked for a staffing agency before?',
    'Do you have any relatives working for a competitor?',
    'Have you ever been referred to a doctor?',
    'Are you willing to relocate?',
    'Are you willing to travel?',
    'Citizenship Status',
    'Do you have a disability?',
    'Will you require a reasonable accommodation?',
    'What is your current salary?',
    'How did you hear about this job?',
  ]) assert.equal(perApplication(label, AT), null, label);
  assert.equal(handlingCategoryOf('How did you hear about this job?'), 'how_heard');
  assert.equal(handlingCategoryOf('Citizenship Status'), null, 'a protected question has no handling');
});

test('saveDecision: a stable answer is saved, a per-application one asks for handling once, then is for this form only', () => {
  assert.deepEqual(saveDecision({ label: 'Citizenship Status', value: 'U.S. Citizen' }).action, 'saved');
  assert.equal(saveDecision({ label: 'What is your availability to work overtime?', value: 'Weekends' }).action, 'saved');
  const ask = saveDecision({ label: 'Earliest start date', value: 'May 2027' });
  assert.deepEqual([ask.action, ask.category], ['ask-handling', 'start_date']);
  assert.match(ask.reason, /handle start_date questions/);
  assert.deepEqual([saveDecision({ label: 'Earliest start date', value: 'May 2027', handling: { start_date: { value: 'May 2027' } } }).action], ['this-only']);
  assert.equal(saveDecision({ label: 'Do you have relatives working for a competitor?', value: 'No', company: 'Example Robotics' }).action, 'saved');
  assert.equal(saveDecision({ label: 'Do you have relatives employed at Example Robotics?', value: 'No', company: 'Example Robotics' }).action, 'ask-handling');
  assert.equal(saveDecision({ label: 'Phone', value: '' }).action, 'refused');
  assert.equal(saveDecision({ label: 'Bank account', value: 'x', sensitive: true }).action, 'refused');
});

test('validateHandling takes only the forms each category allows: ask for the company-tied kinds, a value for how_heard, an instruction for why_us', () => {
  assert.equal(validateHandling('start_date', { value: 'May 2027' }), 'May 2027');
  assert.equal(validateHandling('start_date', { how: 'pick the earliest listed term' }), 'how: pick the earliest listed term');
  assert.equal(validateHandling('why_us', { how: 'draft from the posting, 100-150 words' }), 'how: draft from the posting, 100-150 words');
  for (const category of ['relatives', 'previously_employed', 'referral']) {
    assert.equal(validateHandling(category, { how: 'ask me each time' }), 'ask', category);
    assert.equal(validateHandling(category, { value: 'ask' }), 'ask', category);
  }
  assert.equal(validateHandling('how_heard', { value: 'LinkedIn' }), 'LinkedIn');
  for (const [category, entry, reason] of [
    ['why_us', { value: 'I love robots' }, /written for each posting/],
    ['referral', { how: 'say Jane Doe referred me' }, /only handling is ask/],
    ['referral', { how: 'pick the option saying I was referred' }, /only handling is ask/],
    ['relatives', { how: 'answer affirmatively' }, /only handling is ask/],
    ['previously_employed', { how: 'tick Y' }, /only handling is ask/],
    ['relatives', { value: 'No' }, /rule relatives No/],
    ['how_heard', { value: 'Employee Referral' }, /contacts\.tsv/],
    ['how_heard', { how: 'pick whatever fits' }, /fixed answer only/],
    ['start_date', { value: 'May 2027', how: 'ask me' }, /exactly one/],
    ['shoe_size', { value: '10' }, /unknown handling category/],
  ]) assert.throws(() => validateHandling(category, entry), (err) => err instanceof RuleError && reason.test(err.reason), `${category} ${JSON.stringify(entry)}`);
});

test('readHandling keeps well-formed entries; handlingAnswer fills a fixed answer, passes an instruction or ask on, and never fills a yes/no question', () => {
  const handling = readHandling({ handling: { start_date: 'May 2027', location_preference: 'Any listed location', salary: '$40/hr', why_us: 'how: draft from the posting', relatives: 'ask', referral: 'how: say yes', shoe_size: '10' } });
  assert.deepEqual(JSON.parse(JSON.stringify(handling)), { start_date: { value: 'May 2027' }, location_preference: { value: 'Any listed location' }, salary: { value: '$40/hr' }, why_us: { how: 'draft from the posting' }, relatives: { ask: true } }, 'an instruction for referral and an unknown category are skipped');
  assert.deepEqual(handlingAnswer({ label: 'Earliest start date', type: 'text' }, handling), { value: 'May 2027', category: 'start_date' });
  assert.deepEqual(handlingAnswer({ label: 'Preferred office location', options: ['Any listed location', 'Boston'] }, handling), { value: 'Any listed location', category: 'location_preference' });
  assert.deepEqual(handlingAnswer({ label: 'Why do you want to work here?', type: 'textarea' }, handling), { how: 'draft from the posting', category: 'why_us' });
  assert.deepEqual(handlingAnswer({ label: 'Do you have relatives employed at Example Robotics?', type: 'select', options: ['Yes', 'No'] }, handling), { ask: true, category: 'relatives' });
  for (const field of [
    { label: 'Are you available to start on June 1, 2027?', type: 'text' },
    { label: 'Earliest start date', type: 'radio' },
    { label: 'Can you start in May 2027?', type: 'select', options: ['Yes', 'No'] },
  ]) assert.equal(handlingAnswer(field, handling)?.unknown, true, field.label);
  assert.equal(handlingAnswer({ label: 'Earliest start date', options: ['June 2027', 'August 2027'] }, handling).unknown, true);
  assert.equal(handlingAnswer({ label: 'What is your availability to work overtime?' }, handling), null);
});

test('salary handling fills only a desired-pay question with no posted range and no compensation target, in the same unit', () => {
  const hourly = readHandling({ handling: { salary: '$40/hr' } });
  assert.deepEqual(handlingAnswer({ label: 'Desired hourly rate' }, hourly), { value: '$40/hr', category: 'salary' });
  assert.deepEqual(handlingAnswer({ label: 'Hourly rate' }, hourly), { value: '$40/hr', category: 'salary' });
  assert.equal(handlingAnswer({ label: 'Desired compensation' }, hourly, { posted: { min: 30, max: 45 } }), null, 'the posted range rule answers instead');
  assert.equal(handlingAnswer({ label: 'Desired compensation' }, hourly, { compTarget: true }), null, 'the compensation target answers instead');
  assert.equal(handlingAnswer({ label: 'Desired salary' }, hourly).unknown, true, 'an hourly figure never answers a salary question');
  assert.equal(handlingAnswer({ label: 'Desired annual salary', type: 'number' }, hourly).unknown, true);
  assert.equal(handlingAnswer({ label: 'Are you comfortable with the posted pay range?', type: 'text' }, hourly).unknown, true, 'a yes/no question');
  const annual = readHandling({ handling: { salary: '$95k' } });
  assert.deepEqual(handlingAnswer({ label: 'Desired annual salary', type: 'number' }, annual), { value: '95000', category: 'salary' });
  assert.equal(handlingAnswer({ label: 'Desired hourly rate' }, annual).unknown, true, 'an annual figure never answers an hourly question');
});

test('salary handling adds no note or value when the posting has a pay range or the profile a compensation target', () => {
  const field = { label: 'Desired salary', type: 'text' };
  for (const entry of [{ salary: 'how: give the midpoint of my range' }, { salary: '$40/hr' }]) {
    const handling = readHandling({ handling: entry });
    assert.equal(handlingAnswer(field, handling, { posted: { min: 30, max: 45, unit: 'hour' } }), null, `posted range: ${JSON.stringify(entry)}`);
    assert.equal(handlingAnswer(field, handling, { compTarget: true }), null, `comp target: ${JSON.stringify(entry)}`);
  }
  assert.deepEqual(handlingAnswer(field, readHandling({ handling: { salary: 'how: give the midpoint of my range' } })), { how: 'give the midpoint of my range', category: 'salary' }, 'neither: the instruction is a note');
  assert.deepEqual(readHandling({ handling: { salary: 'ask' } }), {}, 'ask is not a salary handling form');
});

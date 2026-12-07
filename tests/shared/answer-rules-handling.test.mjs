// lib/shared/answer-rules.mjs: the per-application questions (why-us, pay, start date, location preference, relatives,
// previous employment, referral, a referral how-did-you-hear answer) and how the user wants each kind handled. A fixed
// handling answer fills a field of that kind, an instruction never does, salary handling never answers a posting with a
// pay range, and an instruction for a company-tied category never says yes. Pure functions; fake data only.
//
// Run:  node --test tests/shared/answer-rules-handling.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RuleError, handlingAnswer, handlingCategoryOf, perApplication, readHandling, validateHandling } from '../../lib/shared/answer-rules.mjs';

test('perApplication names the category of each question answered for each application, and nothing else', () => {
  for (const [label, category] of [
    ['Why do you want to work at Example Robotics?', 'why_us'],
    ['What are your salary expectations?', 'salary'],
    ['Desired compensation', 'salary'],
    ['When can you start?', 'start_date'],
    ['Earliest start date', 'start_date'],
    ['Preferred office location', 'location_preference'],
    ['Do you have relatives employed at Example Robotics?', 'relatives'],
    ['Have you ever worked for us?', 'previously_employed'],
    ['Were you referred by a current employee?', 'referral'],
  ]) assert.equal(perApplication(label)?.category, category, label);
  for (const label of ['Citizenship Status', 'Do you have a disability?', 'Will you require a reasonable accommodation?', 'Which programming language do you like best?', 'What is your current salary?', 'How did you hear about this job?']) {
    assert.equal(perApplication(label), null, label);
  }
  assert.equal(perApplication('How did you hear about this job?', { value: 'Employee Referral' })?.category, 'how_heard', 'a referral answer is about this application only');
  assert.equal(handlingCategoryOf('How did you hear about this job?'), 'how_heard');
  assert.equal(handlingCategoryOf('Citizenship Status'), null, 'a protected question has no handling');
});

test('validateHandling stores a fixed answer or an instruction, and refuses a yes for company-tied categories and a referral source', () => {
  assert.equal(validateHandling('start_date', { value: 'May 2027' }), 'May 2027');
  assert.equal(validateHandling('why_us', { how: 'draft from the posting, 100-150 words' }), 'how: draft from the posting, 100-150 words');
  assert.equal(validateHandling('relatives', { how: 'answer No unless the form names a team I know' }), 'how: answer No unless the form names a team I know');
  for (const [category, entry, reason] of [
    ['why_us', { value: 'I love robots' }, /written for each posting/],
    ['referral', { how: 'always say yes' }, /never says yes/],
    ['relatives', { value: 'No' }, /is a rule/],
    ['how_heard', { how: 'say Employee Referral' }, /contacts\.tsv/],
    ['start_date', { value: 'May 2027', how: 'ask me' }, /exactly one/],
    ['shoe_size', { value: '10' }, /unknown handling category/],
  ]) assert.throws(() => validateHandling(category, entry), (err) => err instanceof RuleError && reason.test(err.reason), `${category} ${JSON.stringify(entry)}`);
});

test('readHandling keeps well-formed entries; handlingAnswer fills a fixed answer, passes an instruction on, and leaves salary to a posted range', () => {
  const handling = readHandling({ handling: { start_date: 'May 2027', location_preference: 'Any listed location', salary: '$40/hr', why_us: 'how: draft from the posting', referral: 'how: say yes', shoe_size: '10' } });
  assert.deepEqual({ ...handling }, { start_date: { value: 'May 2027' }, location_preference: { value: 'Any listed location' }, salary: { value: '$40/hr' }, why_us: { how: 'draft from the posting' } }, 'a yes instruction and an unknown category are skipped');
  assert.deepEqual(handlingAnswer({ label: 'Earliest start date', type: 'text' }, handling), { value: 'May 2027', category: 'start_date' });
  assert.deepEqual(handlingAnswer({ label: 'Preferred office location', options: ['Any listed location', 'Boston'] }, handling), { value: 'Any listed location', category: 'location_preference' });
  assert.deepEqual(handlingAnswer({ label: 'Why do you want to work here?', type: 'textarea' }, handling), { how: 'draft from the posting', category: 'why_us' });
  assert.deepEqual(handlingAnswer({ label: 'Desired compensation' }, handling), { value: '$40/hr', category: 'salary' });
  assert.equal(handlingAnswer({ label: 'Desired compensation' }, handling, { posted: { min: 30, max: 45 } }), null, 'the posted range rule answers instead');
  assert.equal(handlingAnswer({ label: 'Earliest start date', options: ['June 2027', 'August 2027'] }, handling).unknown, true);
  assert.equal(handlingAnswer({ label: 'Which programming language do you like best?' }, handling), null);
});

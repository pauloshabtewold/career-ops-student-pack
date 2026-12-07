// lib/shared/protected-answer.mjs: a protected question outside the EEO block fills only from an exact saved answer,
// and health, disability, identity and pregnancy questions never reuse one. Synthetic answers maps only.
//
// Run:  node --test tests/shared/protected-answer.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEVER_STORED_Q, PROTECTED_GENERAL_KEYS, canReuseProtected, protectedGeneralKey, savedProtectedAnswer } from '../../lib/shared/protected-answer.mjs';
import { ruleCategoryOf } from '../../lib/shared/answer-rules.mjs';

// M-001-S12
test('M-001-S12 normal: Citizenship Status fills from the exact saved question, else from the general keys in order, booleans as Yes or No', () => {
  assert.deepEqual(PROTECTED_GENERAL_KEYS.citizenship, ['citizenship_status', 'citizenship', 'us_citizen']);
  assert.deepEqual(savedProtectedAnswer('Citizenship Status', { questions: { 'citizenship status?': 'U.S. Citizen' }, citizenship_status: 'Other' }), { key: 'questions.citizenship status?', value: 'U.S. Citizen' });
  assert.deepEqual(savedProtectedAnswer('Citizenship Status', { citizenship: 'Permanent Resident', us_citizen: true }), { key: 'citizenship', value: 'Permanent Resident' });
  assert.deepEqual(savedProtectedAnswer('What is your citizenship status?', { us_citizen: true }), { key: 'us_citizen', value: 'Yes' });
  assert.deepEqual(savedProtectedAnswer('Your U.S. Citizenship Status', { us_citizen: false }), { key: 'us_citizen', value: 'No' });
  assert.deepEqual(savedProtectedAnswer('Citizenship Status', { general_answers: { citizenship_status: 'U.S. Citizen' } }), { key: 'general_answers.citizenship_status', value: 'U.S. Citizen' });
  assert.deepEqual(savedProtectedAnswer('Are you a protected veteran?', { questions: { 'Are you a protected veteran?': 'No' } }), { key: 'questions.Are you a protected veteran?', value: 'No' });
});

// M-001-S13
test('M-001-S13 edge: reworded citizenship labels, a label with an EEO key and a missing answer give null; the general key needs the whole label', () => {
  const answers = { citizenship_status: 'U.S. Citizen', questions: { 'Citizenship Status': 'U.S. Citizen' } };
  assert.equal(savedProtectedAnswer('What is your country of citizenship?', answers), null);
  assert.equal(savedProtectedAnswer('Do you hold dual citizenship status?', answers), null);
  assert.equal(savedProtectedAnswer('Citizenship Status', answers, { eeo: 'eeo.citizenship' }), null);
  assert.equal(savedProtectedAnswer('Citizenship Status', {}), null);
  assert.equal(savedProtectedAnswer('Citizenship Status', { citizenship_status: '  ' }), null);
  assert.equal(savedProtectedAnswer('Favorite color', { questions: { 'Favorite color': 'Blue' } }), null, 'not protected: not this module');
  assert.equal(protectedGeneralKey('Please select your citizenship status'), 'citizenship');
  assert.equal(protectedGeneralKey('Please indicate your U.S. citizenship status:'), 'citizenship');
  assert.equal(protectedGeneralKey('Citizenship status of your spouse'), null);
  assert.equal(protectedGeneralKey('Country of citizenship'), null);
});

// M-001-S14
test('M-001-S14 normal: health, medical, accommodation, disability and LGBTQ labels reuse only an exact saved answer, never on a reworded label; none becomes a rule', () => {
  for (const label of ['Do you have a health condition?', 'Medical history', 'Do you require an accommodation?', 'Do you have a disability?', 'Do you identify as LGBTQ+?', 'What is your sexual orientation?', 'Gender identity']) {
    assert.equal(canReuseProtected(label), true, label);
    assert.deepEqual(savedProtectedAnswer(label, { questions: { [label]: 'No' } }), { key: `questions.${label}`, value: 'No' }, label);
    assert.equal(savedProtectedAnswer(`${label} (please describe)`, { questions: { [label]: 'No' } }), null, `${label}: a reworded label`);
    assert.equal(ruleCategoryOf(label), null, label);
  }
  assert.ok(NEVER_STORED_Q.test('transgender'));
  assert.equal(canReuseProtected('Are you pregnant?'), false, 'not a protected label: its exact answer is an ordinary saved question');
  assert.equal(canReuseProtected('Citizenship Status'), true);
  assert.equal(ruleCategoryOf('Citizenship Status'), null);
});

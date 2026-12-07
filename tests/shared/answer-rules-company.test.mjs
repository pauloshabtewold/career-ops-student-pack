// lib/shared/answer-rules.mjs: the relatives, previously_employed and referral rules answer only a question about the
// posting's own company, and the demographic_consent rule never answers a label that also asks an EEO question. Each
// case is a probe from the 2026-12-07 review. Pure functions; fake data only.
//
// Run:  node --test tests/shared/answer-rules-company.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRules, ruleAnswer, ruleCategoryOf, ruleProblems } from '../../lib/shared/answer-rules.mjs';
import { eeoKey } from '../../lib/shared/form-answers.mjs';

const NO_RULES = { previously_employed: 'No', relatives: 'No', referral: 'No' };
const YES_NO = { type: 'select', options: ['Yes', 'No'] };
const AT = { company: 'Example Robotics, Inc.' };
const EEO = [['eeo.hispanic_latino', /\bhispanic|latin[oax]\b/], ['eeo.disability', /\bdisabilit(y|ies)\b/], ['eeo.veteran', /\bveteran\b/]];

test('a company-tied rule leaves a question about another organization, agency or technology unknown', () => {
  for (const label of [
    'Have you previously worked with Kubernetes?',
    'Have you ever worked remotely?',
    'Have you ever worked in a startup environment?',
    'Have you worked for a government agency in the past two years?',
    'Have you ever been employed by a federal contractor?',
    'Do you have any relatives who work for a government agency or are government officials?',
    'Do you have family members employed by any of our competitors or customers?',
    'Were you referred to this role by a recruiting agency?',
  ]) {
    const res = ruleAnswer({ label, ...YES_NO }, NO_RULES, AT);
    assert.equal(res?.unknown, true, label);
    assert.match(res.reason, /another organization/, label);
  }
});

test('a company-tied rule answers the company named, "us", "this company" or "here", and leaves an unclear question unknown', () => {
  assert.deepEqual(ruleAnswer({ label: 'Have you previously worked for Example Robotics?', ...YES_NO }, NO_RULES, AT), { value: 'No', category: 'previously_employed' });
  assert.deepEqual(ruleAnswer({ label: 'Have you ever worked with Example Robotics before?', ...YES_NO }, NO_RULES, AT), { value: 'No', category: 'previously_employed' }, 'the company name reads as this company');
  assert.deepEqual(ruleAnswer({ label: 'Do you have relatives working here?', ...YES_NO }, NO_RULES, AT), { value: 'No', category: 'relatives' });
  assert.deepEqual(ruleAnswer({ label: 'Do any of your family members work for this company?', ...YES_NO }, NO_RULES, AT), { value: 'No', category: 'relatives' });
  assert.deepEqual(ruleAnswer({ label: 'Were you referred by a current employee?', ...YES_NO }, NO_RULES, AT), { value: 'No', category: 'referral' });
  const unclear = ruleAnswer({ label: 'Have you ever been employed before?', ...YES_NO }, NO_RULES, AT);
  assert.deepEqual([unclear.unknown, unclear.category], [true, 'previously_employed']);
  assert.match(unclear.reason, /does not say it is about this company/);
  assert.equal(ruleCategoryOf('Do you have relatives employed at a government agency?', AT).about, 'other');
});

test('a general Yes for referral, relatives or previously_employed is never applied; a referral Yes comes from the contacts only', () => {
  const yes = { previously_employed: 'Yes', relatives: 'Yes', referral: 'Yes' };
  assert.deepEqual({ ...readRules({ rules: yes }) }, {}, 'a saved Yes is skipped');
  assert.deepEqual(ruleProblems({ rules: yes }), ['rules.previously_employed: yes depends on the company; only no is a general rule', 'rules.relatives: yes depends on the company; only no is a general rule', 'rules.referral: yes depends on the company; only no is a general rule']);
  assert.equal(ruleAnswer({ label: 'Were you referred by a current employee?', ...YES_NO }, yes, AT), null, 'a Yes rule passed in directly still answers nothing');
  assert.deepEqual(ruleAnswer({ label: 'Were you referred by a current employee?', ...YES_NO }, {}, { ...AT, referral: { name: 'Alex Sample' } }), { value: 'Yes', category: 'referral' });
});

test('demographic_consent never answers a label that also asks an EEO question', () => {
  const rules = { demographic_consent: 'accept' };
  for (const [label, field] of [
    ['I agree to the collection of my demographic data. Are you Hispanic or Latino?', YES_NO],
    ['I consent to the use of your demographic data: are you a person with a disability?', YES_NO],
    ['I consent to the processing of my demographic information and I identify as a protected veteran', { type: 'checkbox' }],
  ]) {
    const eeo = eeoKey(label, EEO, { type: field.type });
    assert.equal(ruleAnswer({ label, ...field }, rules, { eeo }), null, label);
    assert.equal(ruleAnswer({ label, ...field }, rules, { eeo: null }), null, `${label} (protected wording alone)`);
  }
  assert.deepEqual(ruleAnswer({ label: 'I consent to the processing of my demographic data', type: 'checkbox' }, rules), { value: 'Yes', category: 'demographic_consent' });
  assert.equal(ruleAnswer({ label: 'I consent to the processing of my demographic data', type: 'select', options: ['Yes', 'No', 'Hispanic or Latino'] }, rules), null, 'an option that is an EEO value is not a consent field');
});

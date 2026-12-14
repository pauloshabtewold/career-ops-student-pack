// lib/shared/answer-rules.mjs: the relatives, previously_employed and referral rules answer only a question about the
// posting's own company, and the demographic_consent rule never answers a label that also asks an EEO question. Each
// case is a probe from the 2026-12-07 reviews (US read as "us", a referral claimed through heard_about). Pure functions; fake data only.
//
// Run:  node --test tests/shared/answer-rules-company.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RuleError, readRules, ruleAnswer, ruleCategoryOf, ruleProblems, validateRule } from '../../lib/shared/answer-rules.mjs';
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

test('a question about the US or another country is never about this company: "US" is not "us"', () => {
  for (const label of [
    'Have you ever worked in the US?',
    'Have you ever worked for a US company?',
    'Do you have relatives who work in the US?',
    'Have you ever worked for Example Robotics in a country other than the US?',
    'Have you previously worked in the U.S.?',
    'Have you ever been employed in the United States?',
    'Have you previously worked in the USA?',
    'Have you ever worked abroad?',
  ]) {
    const res = ruleAnswer({ label, ...YES_NO }, NO_RULES, AT);
    assert.equal(res?.unknown, true, `${label}: ${JSON.stringify(res)}`);
    assert.match(res.reason, /another organization/, label);
  }
  assert.deepEqual(ruleAnswer({ label: 'Have you ever worked for us?', ...YES_NO }, NO_RULES, AT), { value: 'No', category: 'previously_employed' }, 'a lowercase "us" is still this company');
  assert.deepEqual(ruleAnswer({ label: 'Have you previously been employed by US Foods?', ...YES_NO }, NO_RULES, { company: 'US Foods' }), { value: 'No', category: 'previously_employed' }, 'the company\'s own name is not a country');
  assert.deepEqual(ruleAnswer({ label: 'Do you have relatives employed at Bank of America?', ...YES_NO }, NO_RULES, { company: 'Bank of America' }), { value: 'No', category: 'relatives' });
});

test('heard_about never claims a referral: a referral source is refused as a rule, skipped as a legacy answer and never picked', () => {
  for (const value of ['Employee Referral', 'Referral from a friend', 'Referred by Alex Sample']) {
    assert.throws(() => validateRule('heard_about', value), (err) => err instanceof RuleError && /contacts\.tsv/.test(err.reason), value);
    assert.equal(readRules({ rules: { heard_about: value } }).heard_about, undefined, value);
    assert.equal(readRules({ how_heard: value }).heard_about, undefined, `legacy how_heard ${value}`);
  }
  assert.deepEqual(ruleProblems({ rules: { heard_about: 'Employee Referral' } }), ['rules.heard_about: a referral answer comes only from a referred contact in data/contacts.tsv, never from a saved source']);
  const field = { label: 'How did you hear about this job?', type: 'select', options: ['LinkedIn', 'Employee Referral', 'Other'] };
  const passed = ruleAnswer(field, { heard_about: 'Employee Referral' }, AT);
  assert.deepEqual([passed?.unknown, passed?.category], [true, 'heard_about'], 'a referral value passed in directly is not picked');
  assert.equal(ruleAnswer({ label: 'How did you hear about this job?', type: 'text' }, { heard_about: 'LinkedIn' }, AT).value, 'LinkedIn');
  assert.equal(ruleAnswer({ label: 'How did you hear about this job?', type: 'text' }, { heard_about: 'Referred by Alex Sample' }, AT)?.unknown, true, 'a text box gets no referral claim from a saved source');
  assert.deepEqual(ruleAnswer(field, {}, { ...AT, referral: { name: 'Alex Sample' } }), { value: 'Employee Referral', category: 'heard_about' }, 'a referred contact still answers Employee Referral');
});

test('r7 AP-2: a saved previously_employed answer leaves a question about a competitor, an acquired or portfolio company unknown', () => {
  for (const label of [
    'Have you ever worked for a company that competes with us?',
    'Have you ever worked for a company acquired by us?',
    'Have you ever worked for Example Robotics or one of its portfolio companies?',
    'Have you ever been employed by a subsidiary or affiliate of Example Robotics?',
    'Have you ever worked for a competing firm?',
  ]) {
    const res = ruleAnswer({ label, ...YES_NO }, NO_RULES, AT);
    assert.equal(res?.unknown, true, label);
    assert.match(res.reason, /another organization/, label);
  }
  // A question about the employer itself still gets the saved answer.
  for (const label of ['Have you ever worked for Example Robotics?', 'Have you ever worked for us?', 'Are you a current or former employee of this company?']) {
    assert.equal(ruleAnswer({ label, ...YES_NO }, NO_RULES, AT)?.value, 'No', label);
  }
});

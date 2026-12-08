// lib/shared/answer-rules.mjs: which general-rule category a question belongs to, the answer a saved rule gives, and
// how a profile's rules map is read and validated. Pure functions; fake data only. EEO keys come from a small pattern
// list the way each repo's ats-fields.mjs passes them.
//
// Run:  node --test tests/shared/answer-rules.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RULE_CATEGORIES, RuleError, readRules, ruleAnswer, ruleCategoryOf, ruleProblems, validateRule } from '../../lib/shared/answer-rules.mjs';
import { eeoKey } from '../../lib/shared/form-answers.mjs';

const EEO = [
  ['eeo.gender', /^(gender|what is your gender|gender identity)$/],
  ['eeo.race', /\b(race|ethnicity)\b/],
  ['eeo.veteran', /\bveteran\b/],
  ['eeo.disability', /\bdisabilit(y|ies)\b/],
];
const cat = (label, opts = {}) => ruleCategoryOf(label, { eeo: eeoKey(label, EEO, { type: opts.type }), company: 'Acme', ...opts })?.category ?? null;
const RULES = { relatives: 'No', previously_employed: 'No', referral: 'No', privacy_ack: 'accept', heard_about: 'LinkedIn', demographic_consent: 'accept' };
// The posting's company: relatives, previously_employed and referral answer only questions about it.
const AT = { company: 'Acme' };

// M-001-S3
test('M-001-S3 normal: relatives, previously-employed, referral and privacy labels get their category; a who or name referral label has the name shape', () => {
  assert.equal(cat('Do you have any relatives currently employed by Acme?'), 'relatives');
  assert.equal(cat('Are you related to anyone working at Acme?'), 'relatives');
  assert.equal(cat('Have you ever worked for Acme?'), 'previously_employed');
  assert.equal(cat('Are you a current or former employee of Acme?'), 'previously_employed');
  assert.deepEqual(ruleCategoryOf('Were you referred by a current employee?'), { category: 'referral', shape: 'yes-no', about: 'this' });
  assert.deepEqual(ruleCategoryOf('Who referred you?'), { category: 'referral', shape: 'name', about: 'this' });
  assert.deepEqual(ruleCategoryOf('Referrer name'), { category: 'referral', shape: 'name', about: 'this' });
  assert.equal(cat('I acknowledge that I have read the Candidate Privacy Notice', { type: 'checkbox' }), 'privacy_ack');
  assert.equal(cat('I consent to the processing of my personal data (GDPR)'), 'privacy_ack');
  assert.equal(Object.isFrozen(RULE_CATEGORIES), true);
  assert.deepEqual(Object.keys(RULE_CATEGORIES).sort(), ['demographic_consent', 'heard_about', 'previously_employed', 'privacy_ack', 'referral', 'relatives']);
});

// M-001-S4
test('M-001-S4 normal: a saved rule answers its category, mapped to an option; a referral gives Yes or the name; privacy picks the affirmative option or Yes', () => {
  assert.deepEqual(ruleAnswer({ label: 'Do you have relatives employed at Acme?', options: ['Yes', 'No'] }, RULES, AT), { value: 'No', category: 'relatives' });
  assert.deepEqual(ruleAnswer({ label: 'Have you ever worked for Acme?', type: 'text' }, RULES, AT), { value: 'No', category: 'previously_employed' });
  assert.deepEqual(ruleAnswer({ label: 'Were you referred by an employee?', options: ['Yes', 'No'] }, RULES, { ...AT, referral: { name: 'Dana Lee' } }), { value: 'Yes', category: 'referral' });
  assert.deepEqual(ruleAnswer({ label: 'Were you referred by an employee?', options: ['Yes', 'No'] }, RULES, AT), { value: 'No', category: 'referral' });
  assert.deepEqual(ruleAnswer({ label: 'Who referred you?' }, RULES, { ...AT, referral: { name: 'Dana Lee' } }), { value: 'Dana Lee', category: 'referral' });
  assert.deepEqual(ruleAnswer({ label: 'I acknowledge the Candidate Privacy Notice', type: 'checkbox' }, RULES), { value: 'Yes', category: 'privacy_ack' });
  assert.deepEqual(ruleAnswer({ label: 'Candidate privacy notice', options: ['I acknowledge'] }, RULES), { value: 'I acknowledge', category: 'privacy_ack' });
  assert.deepEqual(ruleAnswer({ label: 'Data processing consent', options: ['Yes', 'No'] }, RULES), { value: 'Yes', category: 'privacy_ack' });
  assert.equal(ruleAnswer({ label: 'Do you have relatives employed at Acme?' }, {}, AT), null, 'no saved rule: no answer');
  assert.equal(ruleAnswer({ label: 'Favorite color?' }, RULES), null);
});

// M-001-S7
test('M-001-S7 edge: no referral leaves an optional name empty and a required one unknown; cv naming the company holds previously_employed; opt-ins never match', () => {
  assert.deepEqual(ruleAnswer({ label: 'Referrer name' }, RULES, { ...AT, referral: null }), { value: '', category: 'referral' });
  const req = ruleAnswer({ label: 'Referrer name', required: true }, RULES, { ...AT, referral: null });
  assert.equal(req.unknown, true);
  assert.equal(req.category, 'referral');
  const prev = ruleAnswer({ label: 'Have you ever worked for Acme?' }, RULES, { ...AT, cvNamesCompany: true });
  assert.equal(prev.unknown, true);
  assert.equal(prev.category, 'previously_employed');
  for (const label of ['I agree to the privacy policy and to receive marketing emails', 'Send me SMS text messages about my application and the privacy notice', 'Join our talent community (privacy policy applies)', 'Keep my data for future opportunities under the privacy notice', 'Sign me up for job alerts and the newsletter']) {
    assert.equal(cat(label, { type: 'checkbox' }), null, label);
    assert.equal(ruleAnswer({ label, type: 'checkbox' }, RULES), null, label);
  }
  const noOption = ruleAnswer({ label: 'Do you have relatives employed at Acme?', options: ['Prefer to discuss'] }, RULES, AT);
  assert.deepEqual(noOption, { unknown: true, category: 'relatives', reason: 'rule answer is not one of the options' });
});

// M-001-S9
test('M-001-S9 error: EEO, protected and trap labels get no category; validateRule throws RuleError for an unknown category or an empty or invalid answer', () => {
  for (const label of ['Citizenship Status', 'Gender', 'Are you a protected veteran?', 'Have you been convicted of a felony?', 'What is your current salary?', 'Reason for leaving your last job', 'Do you require an accommodation?']) {
    assert.equal(cat(label), null, label);
  }
  assert.equal(ruleCategoryOf('Race', { eeo: 'eeo.race' }), null);
  assert.equal(ruleCategoryOf(''), null);
  assert.equal(validateRule('relatives', 'no'), 'No');
  assert.equal(validateRule('referral', 'No'), 'No');
  assert.equal(validateRule('privacy_ack', 'Accept'), 'accept');
  for (const [category, value, reason] of [['salary', 'x', 'unknown category'], ['relatives', '  ', 'empty answer'], ['relatives', 'maybe', 'answer must be yes or no'], ['privacy_ack', 'yes', 'the only answer is accept']]) {
    assert.throws(() => validateRule(category, value), (e) => e instanceof RuleError && e.category === category && e.reason === reason && e.message.includes(category) && !e.message.includes(value.trim() || '\0'));
  }
});

// M-001-S15
test('M-001-S15 edge: readRules keeps catalog categories with non-empty scalar answers; ruleProblems names each skipped key without its value', () => {
  const answers = { rules: { relatives: 'No', previously_employed: false, heard_about: 7, referral: { default: 'secret-nested' }, salary: 'secret-unknown', privacy_ack: '  ', demographic_consent: ['secret-list'] } };
  const rules = readRules(answers);
  assert.deepEqual({ ...rules }, { relatives: 'No', previously_employed: 'false', heard_about: '7' });
  assert.equal(Object.isFrozen(rules), true);
  const problems = ruleProblems(answers);
  assert.deepEqual(problems, ['rules.referral: not a single answer', 'rules.salary: unknown category', 'rules.privacy_ack: empty', 'rules.demographic_consent: not a single answer']);
  for (const line of problems) assert.ok(!line.includes('secret'), line);
  assert.deepEqual(ruleProblems({ rules: 'No' }), ['rules: not a map']);
  assert.deepEqual(ruleProblems({ rules: ['No'] }), ['rules: not a map']);
  assert.deepEqual({ ...readRules({ rules: ['No'] }) }, {});
  assert.deepEqual(ruleProblems({}), []);
  assert.deepEqual({ ...readRules(undefined) }, {});
});

// M-001-S20
test('M-001-S20 normal: how-did-you-hear and Source labels are heard_about; consent to processing demographic data is demographic_consent', () => {
  assert.equal(cat('How did you hear about us?'), 'heard_about');
  assert.equal(cat('How did you hear about us? (referral, LinkedIn, job board)'), 'heard_about');
  assert.equal(cat('How did you learn about this job?'), 'heard_about');
  assert.equal(cat('Where did you find this job?'), 'heard_about');
  assert.equal(cat('Source'), 'heard_about');
  assert.equal(cat('Application source'), 'heard_about');
  assert.equal(cat('I consent to the processing of my demographic data for diversity reporting', { type: 'checkbox' }), 'demographic_consent');
  assert.equal(cat('I agree to the collection of my voluntary self-identification information', { options: ['I consent', 'I do not consent'] }), 'demographic_consent');
  // A consent label that names the protected traits it covers reads as protected, so it is asked, never ruled.
  assert.equal(cat('I agree to the collection of my voluntary self-identification information (gender, race, veteran status)', { options: ['I consent', 'I do not consent'] }), null);
});

// M-001-S21
test('M-001-S21 normal: heard_about picks Employee Referral with a referral even without LinkedIn, else the saved option; demographic_consent gives Yes or the affirmative option', () => {
  const heard = 'How did you hear about us?';
  assert.deepEqual(ruleAnswer({ label: heard, options: ['Indeed', 'Employee Referral', 'Other'] }, RULES, { referral: { name: 'Dana Lee' } }), { value: 'Employee Referral', category: 'heard_about' });
  assert.deepEqual(ruleAnswer({ label: heard, options: ['Indeed', 'Referral from a friend', 'Other'] }, RULES, { referral: { name: 'Dana Lee' } }), { value: 'Referral from a friend', category: 'heard_about' });
  assert.deepEqual(ruleAnswer({ label: heard, options: ['Indeed', 'LinkedIn', 'Employee Referral'] }, RULES), { value: 'LinkedIn', category: 'heard_about' });
  assert.deepEqual(ruleAnswer({ label: heard, type: 'text' }, RULES, { referral: { name: 'Dana Lee' } }), { value: 'Employee Referral', category: 'heard_about' });
  assert.deepEqual(ruleAnswer({ label: heard, type: 'text' }, RULES), { value: 'LinkedIn', category: 'heard_about' });
  const consent = 'I consent to the processing of my demographic data';
  assert.deepEqual(ruleAnswer({ label: consent, type: 'checkbox' }, RULES), { value: 'Yes', category: 'demographic_consent' });
  assert.deepEqual(ruleAnswer({ label: consent, options: ['I do not consent', 'I consent'] }, RULES), { value: 'I consent', category: 'demographic_consent' });
  assert.equal(validateRule('heard_about', ' LinkedIn '), 'LinkedIn');
  assert.equal(validateRule('demographic_consent', 'accept'), 'accept');
  assert.throws(() => validateRule('heard_about', 'a'.repeat(61)), RuleError);
  assert.throws(() => validateRule('heard_about', 'Linked\nIn'), RuleError);
  assert.throws(() => validateRule('demographic_consent', 'yes'), RuleError);
});

// M-001-S22
test('M-001-S22 edge: heard_about with no LinkedIn option is unknown; a referral with no referral option falls back to the saved option; attribute questions get no category', () => {
  const heard = 'How did you hear about us?';
  const unknownNoReferral = ruleAnswer({ label: heard, options: ['Indeed', 'Glassdoor'] }, RULES);
  assert.deepEqual(unknownNoReferral, { unknown: true, category: 'heard_about', reason: 'rule answer is not one of the options' });
  assert.deepEqual(ruleAnswer({ label: heard, options: ['Indeed', 'LinkedIn'] }, RULES, { referral: { name: 'Dana Lee' } }), { value: 'LinkedIn', category: 'heard_about' });
  assert.equal(ruleAnswer({ label: heard, options: ['Indeed', 'Glassdoor'] }, RULES, { referral: { name: 'Dana Lee' } }).unknown, true);
  for (const label of ['Gender', 'Race', 'Ethnicity', 'Veteran status', 'Disability status']) assert.equal(cat(label, { options: ['Yes', 'No', 'Decline'] }), null, label);
  assert.equal(cat('Please share your demographic data; we agree to process it securely', { options: ['Male', 'Female', 'Decline to self-identify'] }), null);
});

test('readRules reads the earlier saved keys how_heard and demographic_data_consent when the rules map does not set them', () => {
  assert.deepEqual({ ...readRules({ how_heard: 'LinkedIn', demographic_data_consent: 'Yes' }) }, { heard_about: 'LinkedIn', demographic_consent: 'accept' });
  assert.deepEqual({ ...readRules({ how_heard: 'LinkedIn', demographic_data_consent: true, rules: { heard_about: 'Indeed' } }) }, { heard_about: 'Indeed', demographic_consent: 'accept' });
  assert.deepEqual({ ...readRules({ how_heard: '  ', demographic_data_consent: 'No' }) }, {});
  assert.deepEqual({ ...readRules({ how_heard: { site: 'LinkedIn' }, demographic_data_consent: ['Yes'] }) }, {});
  assert.deepEqual(ruleProblems({ how_heard: 'LinkedIn' }), [], 'a legacy key is not a rules problem');
  const rules = readRules({ how_heard: 'LinkedIn' });
  assert.deepEqual(ruleAnswer({ label: 'How did you hear about us?', options: ['Indeed', 'LinkedIn'] }, rules), { value: 'LinkedIn', category: 'heard_about' });
  assert.deepEqual(ruleAnswer({ label: 'How did you hear about us?', options: ['Indeed', 'LinkedIn', 'Employee Referral'] }, rules, { referral: { name: 'Dana Lee' } }), { value: 'Employee Referral', category: 'heard_about' });
});

// Fix-all 2026-12-08 (M-002 review): a privacy box that also certifies a fact is an attestation, so no standing
// privacy_ack rule ticks it; a plain privacy box still gets the rule.
test('ruleCategoryOf: a privacy box that also certifies work eligibility or a true and complete application is no privacy_ack', () => {
  for (const label of ['I certify that I am eligible to work in the United States and have read the privacy notice', 'I confirm I have the right to work in the UK and agree to the data processing terms', 'I acknowledge the candidate privacy notice and certify that the information I provided is true and complete']) {
    assert.equal(ruleCategoryOf(label, { type: 'checkbox' }), null, label);
  }
  assert.equal(ruleCategoryOf('I acknowledge the candidate privacy notice', { type: 'checkbox' })?.category, 'privacy_ack');
});

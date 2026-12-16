// General answer rules inside fill-plan's resolveFields: the rule fallback after the saved answers, the referral read
// from data/contacts.tsv, the profile rule warnings, heard_about with and without a referral, and the demographic
// consent box beside EEO questions no rule answers. Fixture answers, rules and contacts only.
//
// Run:  node --test tests/scripts/fill-plan-rules.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { namesCompany, referralFor, resolveFields } from '../../scripts/fill-plan.mjs';
import { readRules, ruleProblems } from '../../lib/shared/answer-rules.mjs';

const URL = 'https://job-boards.greenhouse.io/examplerobotics/jobs/7001';
const CONTACTS_HEADER = 'name\tcompany\trole\tstage\tlinkedin\tnotes';
// The posting is Example Robotics', as planRow passes it from the row.
const resolve = (fields, { answers = {}, referral = null, cvNamesCompany = false, company = 'Example Robotics' } = {}) =>
  resolveFields({ url: URL, fields }, { answers, candidate: {}, comp: {}, rules: readRules(answers), referral, cvNamesCompany, company });
const byLabel = (res, label) => res.fields.find((f) => f.label === label);
const withDir = (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-fill-rules-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

// M-002-S3
test('M-002-S3 normal: a rule answers a reworded question no saved answer holds, with source rule <category>', () => {
  const answers = { rules: { relatives: 'No', previously_employed: 'No', privacy_ack: 'accept' } };
  const res = resolve([
    { id: 'q1', label: 'Are any of your family members currently employed by Example Robotics?', type: 'select', options: ['Yes', 'No'] },
    { id: 'q2', label: 'Have you ever worked for Example Robotics before?', type: 'select', options: ['Yes', 'No'] },
    { id: 'q3', label: 'I acknowledge the applicant privacy notice', type: 'checkbox' },
  ], { answers });
  assert.deepEqual(res.fields.map((f) => [f.value, f.source]), [['No', 'rule relatives'], ['No', 'rule previously_employed'], ['Yes', 'rule privacy_ack']]);
  assert.deepEqual(res.unknown, []);
});

// M-002-S9
test('M-002-S9 edge: an exact saved answer wins over the rule, and cv.md naming the company leaves previously-employed for the user', () => {
  const answers = { questions: { 'do you have relatives working at this company': 'Yes' }, rules: { relatives: 'No', previously_employed: 'No' } };
  const res = resolve([
    { id: 'q1', label: 'Do you have relatives working at this company?', type: 'select', options: ['Yes', 'No'] },
    { id: 'q2', label: 'Have you previously been employed by Example Robotics?', type: 'select', options: ['Yes', 'No'] },
  ], { answers, cvNamesCompany: namesCompany('Intern, Example Robotics, Summer 2025', 'Example Robotics') });
  assert.equal(byLabel(res, 'Do you have relatives working at this company?').value, 'Yes');
  assert.equal(byLabel(res, 'Do you have relatives working at this company?').source, undefined, 'a saved answer carries no rule source');
  assert.equal(byLabel(res, 'Have you previously been employed by Example Robotics?').value, undefined);
  assert.ok(res.notes.some((n) => n.includes('rule previously_employed') && n.includes('cv.md names this company')));
  assert.equal(namesCompany('Worked at Example Roboticsville', 'Example Robotics'), false, 'a whole word only');
});

// M-002-S15
test('M-002-S15 edge: a missing or empty contacts.tsv reads as no referral; a referred row at the company is the referral', () => {
  withDir((dir) => {
    assert.equal(referralFor(dir, 'Example Robotics'), null, 'missing file');
    writeFileSync(join(dir, 'contacts.tsv'), '');
    assert.equal(referralFor(dir, 'Example Robotics'), null, 'empty file');
    writeFileSync(join(dir, 'contacts.tsv'), `${CONTACTS_HEADER}\nAlex Sample\tExample Robotics\tEngineer\tcontacted\t\t\n`);
    assert.equal(referralFor(dir, 'Example Robotics'), null, 'a contact who has not referred');
    writeFileSync(join(dir, 'contacts.tsv'), `${CONTACTS_HEADER}\nAlex Sample\tExample Robotics\tEngineer\treferred\t\t\n`);
    assert.deepEqual(referralFor(dir, 'Example Robotics'), { name: 'Alex Sample' });
    assert.equal(referralFor(dir, 'Other Co'), null);
    const res = resolve([{ id: 'q1', label: 'Who referred you?', type: 'text', required: true }], { referral: referralFor(dir, 'Example Robotics') });
    assert.deepEqual([res.fields[0].value, res.fields[0].source], ['Alex Sample', 'rule referral']);
  });
});

// M-002-S16
test('M-002-S16 edge: malformed rules (a string, a list, an unknown category, a nested value) are skipped with lines that never hold the value', () => {
  const secret = 'Sample-Value-XYZ';
  assert.deepEqual(ruleProblems({ rules: secret }), ['rules: not a map']);
  assert.deepEqual(ruleProblems({ rules: [secret] }), ['rules: not a map']);
  const lines = ruleProblems({ rules: { favourite_colour: secret, heard_about: { nested: secret }, relatives: '  ', referral: 'No' } });
  assert.deepEqual(lines, ['rules.favourite_colour: unknown category', 'rules.heard_about: not a single answer', 'rules.relatives: empty']);
  for (const line of lines) assert.ok(!line.includes(secret), line);
  assert.deepEqual({ ...readRules({ rules: { favourite_colour: secret, heard_about: { nested: secret }, referral: 'No' } }) }, { referral: 'No' });
  const res = resolve([{ id: 'q1', label: 'How did you hear about us?', type: 'text' }], { answers: { rules: secret } });
  assert.equal(res.fields[0].value, undefined, 'nothing is filled from a malformed map');
  assert.deepEqual(res.unknown, ['How did you hear about us?']);
});

// M-002-S30
test('M-002-S30 normal: a rule answering a combobox takes only an option the form read offers', () => {
  const res = resolve([
    { id: 'question_1', label: 'Have you ever been employed by Example Robotics?', type: 'combobox', options: ['Yes, I have', 'No, I have not'] },
    { id: 'question_2', label: 'How did you hear about this job?', type: 'combobox', options: ['Indeed', 'Company website'] },
  ], { answers: { rules: { previously_employed: 'No', heard_about: 'LinkedIn' } } });
  assert.deepEqual([res.fields[0].value, res.fields[0].source], ['No, I have not', 'rule previously_employed']);
  assert.equal(res.fields[1].value, undefined);
  assert.ok(res.notes.some((n) => n.startsWith('rule heard_about did not answer "How did you hear about this job?"')));
  assert.ok(!res.notes.some((n) => n.includes('LinkedIn')), 'the note never holds the rule value');
});

// M-002-S31
test('M-002-S31 edge: legacy how_heard and demographic_data_consent answer without a rules map; an entry in rules wins', () => {
  const legacy = { how_heard: 'LinkedIn', demographic_data_consent: 'Yes' };
  const fields = [
    { id: 'q1', label: 'How did you hear about this job?', type: 'combobox', options: ['LinkedIn', 'Indeed'] },
    { id: 'q2', label: 'I consent to the collection and processing of my demographic data for diversity reporting', type: 'checkbox' },
  ];
  assert.deepEqual(resolve(fields, { answers: legacy }).fields.map((f) => [f.value, f.source]), [['LinkedIn', 'rule heard_about'], ['Yes', 'rule demographic_consent']]);
  assert.equal(resolve(fields, { answers: { ...legacy, rules: { heard_about: 'Indeed' } } }).fields[0].value, 'Indeed');
  assert.equal(resolve(fields, { answers: { demographic_data_consent: 'No' } }).fields[1].value, undefined);
});

// M-002-S36
test('M-002-S36 normal: heard_about with a referral picks Employee Referral over options without LinkedIn; without one it is left unknown', () => {
  const fields = [{ id: 'q1', label: 'How did you hear about this job?', type: 'combobox', options: ['Indeed', 'Employee Referral', 'Career Fair'] }];
  const answers = { rules: { heard_about: 'LinkedIn' } };
  const referred = resolve(fields, { answers, referral: { name: 'Alex Sample' } });
  assert.deepEqual([referred.fields[0].value, referred.fields[0].source], ['Employee Referral', 'rule heard_about']);
  const alone = resolve(fields, { answers });
  assert.equal(alone.fields[0].value, undefined);
  assert.deepEqual(alone.unknown, ['How did you hear about this job?']);
});

// M-002-S37
test('M-002-S37 edge: the demographic consent box is ticked by rule while gender, race, veteran and disability beside it get no rule value', () => {
  const res = resolve([
    { id: 'q1', label: 'I consent to the collection and processing of my demographic data for diversity reporting', type: 'checkbox' },
    { id: 'q2', label: 'Gender', type: 'select', options: ['Male', 'Female', 'Decline to self-identify'] },
    { id: 'q3', label: 'Race', type: 'select', options: ['Asian', 'White', 'Decline to self-identify'] },
    { id: 'q4', label: 'Are you a protected veteran?', type: 'select', options: ['Yes', 'No', 'I decline'] },
    { id: 'q5', label: 'Do you have a disability?', type: 'select', options: ['Yes', 'No', 'I decline'] },
  ], { answers: { rules: { demographic_consent: 'accept', relatives: 'No', referral: 'No', previously_employed: 'No', privacy_ack: 'accept' } } });
  assert.deepEqual([res.fields[0].value, res.fields[0].source], ['Yes', 'rule demographic_consent']);
  for (const f of res.fields.slice(1)) {
    assert.equal(f.value, undefined, f.label);
    assert.equal(f.source, undefined, f.label);
  }
  assert.deepEqual(res.unknown, ['Gender', 'Race', 'Are you a protected veteran?', 'Do you have a disability?']);
});

test('internOf: the plan track decides, and a plan with no track falls back to the role title', async () => {
  const { internOf } = await import('../../scripts/fill-plan.mjs');
  assert.equal(internOf('internship', 'Software Engineer'), true);
  assert.equal(internOf('new grad', 'Software Engineer Intern'), false);
  assert.equal(internOf(undefined, 'Software Engineering Intern, Summer 2027'), true);
  assert.equal(internOf(undefined, 'Software Engineer, New Grad'), false);
  assert.equal(internOf(undefined, 'Software Engineer I'), undefined, 'a title naming no track leaves it unknown');
  assert.equal(internOf(undefined, undefined), undefined);
});

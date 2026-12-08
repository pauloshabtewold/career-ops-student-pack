// scripts/session-fill.mjs: the guards the 2026-12-07 review asked for, each reproducing its probe. A Yes is never a
// general relatives, previously_employed or referral rule; cv grounds only a whole word or phrase of 4 or more
// characters, never a yes/no answer and never a trap question; change checks the answer against the field before it
// saves anything; --input FILE carries page text so it never goes into a shell argument; the rule check reads the
// referral with the student's contacts format; a saved EEO answer is a grounded source for its own question. From the
// second review: heard_about never saves a referral claim, and a demographic_consent rule saves from its consent box.
// Fake data.
//
// Run:  node --test tests/scripts/session-fill-review.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError } from '../../lib/args.mjs';
import { learnRule } from '../../lib/profile-answers.mjs';
import { BATCH, PLAN, PROFILE, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const ITEM = ['--batch-id', BATCH, '--item', '1'];
const profileOf = (r) => readFileSync(join(r.root, 'config', 'profile.yml'), 'utf8');
const withFields = (extra) => (dir) => ({ ...PLAN(dir), fields: [...PLAN(dir).fields, ...extra] });

test('rule refuses a general Yes for referral, relatives and previously_employed and writes nothing', async () => {
  const r = sessionRoot();
  try {
    const profile = profileOf(r);
    for (const category of ['referral', 'relatives', 'previously_employed']) {
      assert.equal(await r.run(['rule', category, 'Yes', '--yes']), 2, category);
    }
    assert.ok(r.lines.some((l) => /referral yes comes only from a referred contact/.test(l)), r.lines.join('\n'));
    assert.ok(r.lines.some((l) => /yes depends on the company; only no is a general rule/.test(l)), r.lines.join('\n'));
    assert.equal(profileOf(r), profile, 'the profile is unchanged');
    assert.equal(await r.run(['rule', 'previously_employed', 'No', '--yes']), 0, r.lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('cv grounds a whole word or phrase only: no yes/no answer, no substring, no trap question', async () => {
  const r = sessionRoot({ plan: withFields([{ selector: '#felony', label: 'Have you ever been convicted of a felony?', type: 'text' }]) });
  try {
    const before = r.text();
    // "No" sits inside "knowledge"-like words of any cv; it is a yes/no answer and never comes from cv.md.
    assert.equal(await r.run(['answer', ...ITEM, '--field', '#question_1', '--value', 'No', '--source', 'cv']), 3);
    assert.ok(r.lines.some((l) => /a yes\/no answer is never grounded in cv\.md/.test(l)), r.lines.join('\n'));
    assert.equal(await r.run(['answer', ...ITEM, '--field', '#school', '--value', 'Exam', '--source', 'cv']), 3, 'a substring of "Example" is not a word in cv.md');
    assert.equal(await r.run(['answer', ...ITEM, '--field', '#felony', '--value', 'Python', '--source', 'cv']), 3, 'a trap question never takes cv');
    assert.ok(r.lines.some((l) => /cv is never its source/.test(l)), r.lines.join('\n'));
    assert.equal(r.text(), before, 'nothing was written');
    assert.equal(await r.run(['answer', ...ITEM, '--field', '#school', '--value', 'Example State University', '--source', 'cv']), 0, r.lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('change checks the answer against the field first: an answer the field refuses saves nothing and changes nothing', async () => {
  const r = sessionRoot();
  try {
    const before = r.text();
    const profile = profileOf(r);
    const label = 'Do you have relatives employed at Example Robotics?';
    assert.equal(await r.run(['change', BATCH, '1', '--label', label, '--value', 'Maybe', '--save', 'exact']), 3);
    assert.ok(r.lines.some((l) => /not one of the options the field offers; nothing changed or saved/.test(l)), r.lines.join('\n'));
    assert.equal(profileOf(r), profile, 'the saved answers are unchanged');
    assert.equal(r.text(), before, 'the plan is unchanged');
  } finally {
    r.cleanup();
  }
});

test('--input FILE carries the label, question and value for answer, save, rule and change; page text stays data', async () => {
  const r = sessionRoot();
  try {
    const file = join(r.root, 'input.json');
    const tricky = 'Portfolio $(touch pwned) `id`';
    writeFileSync(file, JSON.stringify({ field: '#portfolio', label: tricky, value: 'Example State University' }));
    assert.equal(await r.run(['answer', ...ITEM, '--input', file, '--source', 'cv', '--kind', 'text']), 0, r.lines.join('\n'));
    const added = r.read().fields.find((f) => f.selector === '#portfolio');
    assert.deepEqual([added.label, added.value, added.source], [tricky, 'Example State University', 'cv']);
    assert.equal(existsSync(join(r.root, 'pwned')), false);

    writeFileSync(file, JSON.stringify({ question: 'Which team would you like to join?', value: 'Planning' }));
    assert.equal(await r.run(['save', '--input', file]), 0, r.lines.join('\n'));
    assert.match(profileOf(r), /which team would you like to join: Planning/);

    writeFileSync(file, JSON.stringify({ question: 'Have you ever worked for Example Robotics?', value: 'No' }));
    assert.equal(await r.run(['rule', 'previously_employed', '--input', file, '--yes']), 0, r.lines.join('\n'));
    assert.match(profileOf(r), /previously_employed: ["']?No/);

    writeFileSync(file, JSON.stringify({ label: 'Do you have relatives employed at Example Robotics?', value: 'No' }));
    assert.equal(await r.run(['change', BATCH, '1', '--input', file]), 0, r.lines.join('\n'));
    assert.equal(r.read().fields.find((f) => f.selector === '#question_2').value, 'No');

    await assert.rejects(r.run(['change', BATCH, '1', '--input', file, '--label', 'School']), UsageError, 'a key given both ways is refused');
    writeFileSync(file, '[1]');
    await assert.rejects(r.run(['save', '--input', file]), UsageError);
  } finally {
    r.cleanup();
  }
});

test('the rule check reads the referral with the student\'s contacts format, as fill-plan does', async () => {
  const heard = { selector: '#heard', label: 'How did you hear about this job?', type: 'select', options: ['LinkedIn', 'Employee Referral'] };
  const contacts = 'name\tcompany\trole\tnotes\nAlex Sample\tExample Robotics\tEngineer\tstatus:referred\n';
  const r = sessionRoot({ plan: withFields([heard]), contacts, profile: PROFILE.replace('    relatives: "No"', '    relatives: "No"\n    heard_about: "LinkedIn"') });
  try {
    writeFileSync(join(r.root, 'config', 'student.yml'), 'rank:\n  contacts_format: status-notes\n');
    assert.equal(await r.run(['answer', ...ITEM, '--field', '#heard', '--value', 'Employee Referral', '--source', 'rule:heard_about']), 0, r.lines.join('\n'));
    assert.equal(r.read().fields.find((f) => f.selector === '#heard').value, 'Employee Referral');
  } finally {
    r.cleanup();
  }
});

test('a saved EEO answer is a grounded source for its own question only', async () => {
  const gender = { selector: '#gender', label: 'Gender', type: 'select', options: ['Female', 'Male', 'Decline to self-identify'] };
  const r = sessionRoot({ plan: withFields([gender]), profile: PROFILE.replace('  rules:', '  eeo:\n    gender: "Decline to self-identify"\n    veteran: "No"\n  rules:') });
  try {
    assert.equal(await r.run(['answer', ...ITEM, '--field', '#gender', '--value', 'Female', '--source', 'saved:eeo.gender']), 3, 'it must match the saved answer');
    assert.equal(await r.run(['answer', ...ITEM, '--field', '#gender', '--value', 'Decline to self-identify', '--source', 'saved:eeo.veteran']), 3, 'another EEO item is not its source');
    assert.equal(await r.run(['answer', ...ITEM, '--field', '#gender', '--value', 'Decline to self-identify', '--source', 'saved:eeo.gender']), 0, r.lines.join('\n'));
    assert.deepEqual([r.read().fields.find((f) => f.selector === '#gender').source], ['saved:eeo.gender']);
  } finally {
    r.cleanup();
  }
});

test('rule heard_about refuses a referral claim: a referral answer comes only from data/contacts.tsv', async () => {
  const r = sessionRoot();
  try {
    const profile = profileOf(r);
    for (const value of ['Employee Referral', 'Referral from a friend']) assert.equal(await r.run(['rule', 'heard_about', value, '--yes']), 2, value);
    assert.ok(r.lines.some((l) => /a referral answer comes only from a referred contact in data\/contacts\.tsv/.test(l)), r.lines.join('\n'));
    assert.equal(profileOf(r), profile, 'the profile is unchanged');
  } finally {
    r.cleanup();
  }
});

test('a demographic_consent rule saves from its consent box: learnRule reads the field type, and change passes it', async () => {
  const question = 'I consent to the processing of my demographic data';
  assert.throws(() => learnRule('demographic_consent', 'accept', { question }), /reads as privacy_ack/, 'with no field, the label alone is a privacy notice');
  assert.deepEqual(learnRule('demographic_consent', 'accept', { question, type: 'checkbox' }), { rules: { demographic_consent: 'accept' } });
  assert.deepEqual(learnRule('demographic_consent', 'accept', { question, type: 'select', options: ['I consent', 'I do not consent'] }), { rules: { demographic_consent: 'accept' } });
  const r = sessionRoot({ plan: withFields([{ selector: '#demo_consent', label: question, type: 'checkbox' }]) });
  try {
    assert.equal(await r.run(['change', BATCH, '1', '--label', question, '--value', 'Yes', '--save', 'rule', '--category', 'demographic_consent', '--yes']), 0, r.lines.join('\n'));
    assert.match(profileOf(r), /demographic_consent: accept/);
    assert.equal(r.read().fields.find((f) => f.selector === '#demo_consent').value, 'Yes', 'the box keeps the answer the user gave');
  } finally {
    r.cleanup();
  }
});

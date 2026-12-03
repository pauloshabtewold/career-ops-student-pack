// lib/ats-fields.mjs phase 3 rules: an accommodation question never takes the EEO disability key, the salary expectation
// gets its own key (answered from the comp settings), and a learned field map (T3) applies on the ATS it was learned on
// and, when learned on a host with no ATS map, on every host; EEO labels are never learned. Fake data only.
//
// Run:  node --test tests/lib/ats-fields-p3.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ANY_ATS, SALARY_KEY, learnField, mapField, mapForm, readLearned } from '../../lib/ats-fields.mjs';
import { questionKind } from '../../lib/shared/form-answers.mjs';

test('P3-F1 an accommodation question is not the EEO disability question; a salary expectation has its own key', () => {
  assert.equal(mapField({ label: 'Do you have a disability?' }, { ats: 'greenhouse' }).key, 'eeo.disability');
  assert.notEqual(mapField({ label: 'Can you perform the essential functions of this job with or without reasonable accommodation?' }, { ats: 'greenhouse' }).key, 'eeo.disability');
  assert.equal(mapField({ label: 'What are your salary expectations?' }, { ats: 'lever' }).key, SALARY_KEY);
});

test('P3-F2 learned maps: saved per ATS or for any host, read only with T3 on, never for an EEO label', (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pack-ats-p3-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const label = 'Can you work in the US without a visa?';
  assert.equal(learnField(dataDir, { ats: null, label, key: 'questions.do you require sponsorship', learnedOn: true }), true);
  assert.equal(learnField(dataDir, { ats: 'greenhouse', label: 'What is your race?', key: 'eeo.race', learnedOn: true }), false);
  assert.equal(learnField(dataDir, { ats: 'lever', label: 'Gender', key: 'questions.gender', learnedOn: true }), false);
  assert.ok(readLearned(dataDir)[ANY_ATS]);
  const on = mapForm([{ label }], { url: 'https://boards.greenhouse.io/x/jobs/1', dataDir, learnedOn: true });
  assert.equal(on.fields[0].key, 'questions.do you require sponsorship');
  const off = mapForm([{ label }], { url: 'https://boards.greenhouse.io/x/jobs/1', dataDir, learnedOn: false });
  assert.equal(off.fields[0].key ?? null, null);
});

test('P3-F3 broadened EEO patterns: gender, sex, racial and ethnic background map to their EEO keys', () => {
  for (const label of ['Gender (optional)', 'How would you describe your gender identity?', 'What is your sex?']) assert.equal(mapField({ label }, { ats: 'greenhouse' }).key, 'eeo.gender', label);
  for (const label of ['Please describe your racial background', 'Ethnic background', 'Race/Ethnicity']) assert.equal(mapField({ label }, { ats: 'greenhouse' }).key, 'eeo.race_ethnicity', label);
  assert.equal(mapField({ label: 'Do you identify as transgender?' }, { ats: 'greenhouse' }).key, 'eeo.transgender');
});

test('P3-F4 a protected question (accommodation, health, demographic) is never learned as a field map', (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pack-ats-p3b-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  for (const label of ['Will you require a reasonable accommodation?', 'Ethnic background', 'Do you have any medical conditions?', 'Do you identify as LGBTQ+?', 'What is your age?']) {
    assert.equal(learnField(dataDir, { ats: 'greenhouse', label, key: 'questions.anything', learnedOn: true }), false, label);
  }
  assert.deepEqual(readLearned(dataDir), {});
});

test('P3-F5 an essay prompt that names a trait is not an EEO field; it falls to the trap', () => {
  const label = 'Describe a project where you addressed gender bias in a model';
  assert.equal(mapField({ label, type: 'textarea' }, { ats: 'greenhouse' }).key, null);
  assert.equal(questionKind({ label, type: 'textarea' }), 'trap');
  assert.equal(mapField({ label: 'Tell us about your work on racial equity in hiring tools', type: 'text' }, { ats: 'greenhouse' }).key, null);
  assert.equal(mapField({ label: 'Gender', type: 'select-one' }, { ats: 'greenhouse' }).key, 'eeo.gender');
  assert.equal(mapField({ label: 'Gender', type: 'text' }, { ats: 'greenhouse' }).key, 'eeo.gender');
  assert.equal(mapField({ label: 'Race/Ethnicity', type: 'radio' }, { ats: 'greenhouse' }).key, 'eeo.race_ethnicity');
});

// scripts/fill-plan.mjs resolveFields: a field that maps to a canonical key (sponsorship, how did you hear) but has no
// profile value under that key fills from the answer saved under the question's own wording, so an answer saved once
// through learn() is never asked again. EEO and salary fields never take that fallback (both tested). Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveFields } from '../../scripts/fill-plan.mjs';
import { learn, matchQuestionHit } from '../../lib/profile-answers.mjs';

const URL = 'https://boards.greenhouse.io/examplerobotics/jobs/1001';
const SPONSOR_Q = 'Will you now or in the future require visa sponsorship to work in the United States?';
const HEARD_Q = 'How did you hear about us?';
const FIELDS = [
  { label: SPONSOR_Q, name: 'q1', type: 'select', required: true, options: ['Yes', 'No'] },
  { label: HEARD_Q, name: 'q2', type: 'text', required: true },
];

test('a keyed field with no profile value fills from the answer saved under its wording', () => {
  const answers = { questions: { ...learn(SPONSOR_Q, 'No').questions, ...learn(HEARD_Q, 'LinkedIn').questions } };
  const res = resolveFields({ url: URL, fields: FIELDS }, { answers, candidate: {}, comp: {} });
  const byName = Object.fromEntries(res.fields.map((f) => [f.name, f]));
  assert.ok(byName.q1.key, 'the sponsorship field maps to a canonical key');
  assert.ok(byName.q2.key, 'the how-did-you-hear field maps to a canonical key');
  assert.equal(byName.q1.value, 'No');
  assert.equal(byName.q2.value, 'LinkedIn');
  assert.deepEqual(res.unknown.map((u) => (typeof u === 'string' ? u : u.label)), []);
});

test('a profile value under the key still wins over a saved question', () => {
  const answers = { how_did_you_hear: 'Career fair', questions: learn(HEARD_Q, 'LinkedIn').questions };
  const res = resolveFields({ url: URL, fields: [FIELDS[1]] }, { answers, candidate: {}, comp: {} });
  assert.equal(res.fields[0].value, 'Career fair');
});

test('a salary field never takes a saved question by its wording', () => {
  const label = 'What are your salary expectations?';
  const res = resolveFields({ url: URL, fields: [{ label, name: 'q3', type: 'text', required: true }] }, { answers: { questions: { 'what are your salary expectations': '90000' } }, candidate: {}, comp: { target_range: '', minimum: '' } });
  assert.notEqual(res.fields[0].value, '90000');
});

test('an EEO-keyed field never takes a saved question by its wording', () => {
  const label = 'Gender';
  const field = { label, name: 'q4', type: 'select', required: false, options: ['Male', 'Female', 'Decline to self-identify'] };
  // learn() never saves an EEO label, so the saved question is written directly; matchQuestionHit would return it.
  const answers = { questions: { gender: 'Female' } };
  assert.equal(matchQuestionHit(answers, label, field)?.value, 'Female');
  const res = resolveFields({ url: URL, fields: [field] }, { answers, candidate: {}, comp: {} });
  assert.match(String(res.fields[0].key), /^eeo\./);
  assert.equal(res.fields[0].value, undefined);
});

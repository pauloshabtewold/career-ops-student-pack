// Rule writes in lib/profile-answers.mjs (learnRule and the rules merge) and through scripts/session-fill.mjs rule and
// save: a confirmed rule keeps every other profile line, and each refusal writes nothing and exits 2 naming the
// question or category and the reason. Fake profile data only.
//
// Run:  node --test tests/lib/profile-answers-rules.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { learnRule, mergeProfileAnswers, ProfileAnswerError } from '../../lib/profile-answers.mjs';
import { sessionRoot } from '../helpers/session-fill-fixture.mjs';

const profileOf = (r) => readFileSync(join(r.root, 'config', 'profile.yml'), 'utf8');

// M-002-S6
test('M-002-S6 normal: a confirmed rule is merged into application_answers.rules and every other line is kept', async () => {
  const r = sessionRoot();
  try {
    const before = profileOf(r);
    assert.equal(await r.run(['rule', 'heard_about', 'LinkedIn', '--yes', '--question', 'How did you hear about this job?']), 0);
    const after = profileOf(r);
    assert.match(after, /heard_about: ['"]?LinkedIn['"]?/);
    assert.match(after, /relatives: ['"]?No['"]?/, 'the earlier rule stays');
    for (const re of [/full_name: ['"]?Jordan Testwell/, /email: ['"]?jordan\.testwell@example\.com/, /work_authorization: ['"]?Yes/, /what is your favorite programming language['"]?: ['"]?Python/]) {
      assert.match(before, re);
      assert.match(after, re);
    }
    // DIF-067: saving a rule prints only its name (as personal session-fill does); the value is in the file, not the line.
    assert.equal(r.lines.at(-1), 'session-fill: saved rule heard_about');
    assert.doesNotMatch(r.lines.join('\n'), /saved rule heard_about: LinkedIn/);
    assert.deepEqual(learnRule('relatives', 'no'), { rules: { relatives: 'No' } });
    assert.deepEqual(learnRule('privacy_ack', 'Accept'), { rules: { privacy_ack: 'accept' } });
    const merged = mergeProfileAnswers(before, learnRule('referral', 'No'));
    assert.match(merged, /relatives: ['"]?No['"]?/);
    assert.match(merged, /referral: ['"]?No['"]?/);
  } finally {
    r.cleanup();
  }
});

// M-002-S12
test('M-002-S12 error: a rule with no --yes, an unknown category, an invalid value, a protected or a trap question writes nothing and exits 2 with the reason', async () => {
  const cases = [
    [['rule', 'relatives', 'No'], 'ask the user to confirm this rule first, then pass --yes'],
    [['rule', 'favourite_colour', 'Blue', '--yes'], 'rule favourite_colour: unknown category'],
    [['rule', 'relatives', 'Maybe', '--yes'], 'rule relatives:'],
    [['rule', 'heard_about', 'x'.repeat(61), '--yes'], 'answer must be one line of 1-60 characters'],
    [['rule', 'relatives', 'No', '--yes', '--question', 'What is your gender?'], '"what is your gender" is an EEO, demographic, health, accommodation or other protected question'],
    [['rule', 'relatives', 'No', '--yes', '--question', 'Do you require a disability accommodation?'], 'never becomes a rule'],
    [['rule', 'relatives', 'No', '--yes', '--question', 'Have you ever been convicted of a felony?'], 'never becomes a rule'],
    [['rule', 'relatives', 'No', '--yes', '--question', 'How did you hear about this job?'], 'is not a relatives question (it reads as heard_about)'],
  ];
  for (const [argv, reason] of cases) {
    const r = sessionRoot();
    try {
      const before = profileOf(r);
      assert.equal(await r.run(argv), 2, argv.join(' '));
      assert.equal(profileOf(r), before, `${argv.join(' ')} wrote the profile`);
      assert.ok(r.lines.some((l) => l.includes(reason)), `${argv.join(' ')}: ${r.lines.join(' | ')}`);
    } finally {
      r.cleanup();
    }
  }
  assert.throws(() => learnRule('relatives', 'No', { question: 'What is your race or ethnicity?' }), ProfileAnswerError);
});

// M-002-S17
test('M-002-S17 normal: Citizenship Status is saved as its exact answer and reused for that label only; it never becomes a rule', async () => {
  const { savedProtectedAnswer } = await import('../../lib/shared/protected-answer.mjs');
  const r = sessionRoot();
  try {
    assert.equal(await r.run(['save', '--question', 'Citizenship Status', '--value', 'U.S. Citizen']), 0, r.lines.join(' | '));
    const answers = yaml.load(profileOf(r)).application_answers;
    assert.equal(answers.questions['citizenship status'], 'U.S. Citizen');
    assert.deepEqual(savedProtectedAnswer('Citizenship Status', answers), { key: 'questions.citizenship status', value: 'U.S. Citizen' });
    assert.equal(savedProtectedAnswer('Country of citizenship', answers), null, 'a reworded label never reuses it');
    const before = profileOf(r);
    assert.equal(await r.run(['rule', 'relatives', 'No', '--yes', '--question', 'Citizenship Status']), 2);
    assert.equal(profileOf(r), before);
  } finally {
    r.cleanup();
  }
});

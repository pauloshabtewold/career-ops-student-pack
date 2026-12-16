// Part C's optional pay target: written as compensation.target_range in config/profile.yml (new file, or appended to an
// existing one that has no compensation block), one part per track, and read back per track by salaryAnswer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as yaml from 'js-yaml';
import { compensationTarget } from '../../interview/apply-answers.mjs';
import { salaryAnswer } from '../../lib/shared/form-answers.mjs';
import { apply, finalAnswers, scratch } from '../helpers/profile-harness.mjs';

test('compensationTarget writes one part per track and null when the student gave none', () => {
  assert.equal(compensationTarget({ compensation: { intern_hourly: 45, newgrad_annual: 130000 } }), '$45/hr (internship); $130,000 base (new grad)');
  assert.equal(compensationTarget({ compensation: { intern_hourly: 40 } }), '$40/hr (internship)');
  assert.equal(compensationTarget({}), null);
  const range = compensationTarget({ compensation: { intern_hourly: 45, newgrad_annual: 130000 } });
  assert.equal(salaryAnswer({ target_range: range }, { label: 'Desired hourly rate', type: 'number' }, { intern: true }), '45');
  assert.equal(salaryAnswer({ target_range: range }, { label: 'Desired annual salary', type: 'number' }, { intern: false }), '130000');
});

test('a new profile.yml carries compensation.target_range; without an answer no compensation key is written', () => {
  for (const [over, want] of [[{ compensation: { intern_hourly: 42 } }, '$42/hr (internship)'], [{}, undefined]]) {
    const r = scratch();
    try {
      const res = apply(r, finalAnswers(over));
      assert.equal(res.code, 0, res.text);
      const doc = yaml.load(r.read('config/profile.yml'));
      assert.equal(doc.compensation?.target_range, want);
    } finally {
      r.cleanup();
    }
  }
});

test('an existing profile.yml gets the compensation block appended only when it has none', () => {
  const r = scratch();
  try {
    const before = 'candidate:\n  full_name: "Pat Existing"\n';
    r.write('config/profile.yml', before);
    let res = apply(r, finalAnswers({ compensation: { newgrad_annual: 120000 } }));
    assert.equal(res.code, 0, res.text);
    let text = r.read('config/profile.yml');
    assert.ok(text.startsWith(before));
    assert.equal(yaml.load(text).compensation.target_range, '$120,000 base (new grad)');
    r.write('config/profile.yml', 'compensation:\n  target_range: "$99/hr"\n');
    res = apply(r, finalAnswers({ compensation: { newgrad_annual: 120000 } }));
    assert.equal(res.code, 0, res.text);
    text = r.read('config/profile.yml');
    assert.equal(yaml.load(text).compensation.target_range, '$99/hr', 'the student\'s own block stays');
    assert.match(res.stdout, /already has a compensation block/);
  } finally {
    r.cleanup();
  }
});

test('the answers schema refuses an unknown compensation key', () => {
  const r = scratch();
  try {
    const res = apply(r, finalAnswers({ compensation: { weekly: 5 } }));
    assert.notEqual(res.code, 0);
    assert.match(res.text, /compensation\.weekly: unknown key/);
  } finally {
    r.cleanup();
  }
});

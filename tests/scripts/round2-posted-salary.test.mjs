// With no compensation target, a salary expectation is answered from the posting's own range (source posted) and the
// apply summary names it; a target on file still wins, and hourly and annual never cross.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noCompTarget, postedSalaryAnswer } from '../../lib/shared/form-answers.mjs';
import { resolveFields } from '../../scripts/fill-plan.mjs';
import { summaryLines } from '../../scripts/apply-gate.mjs';

const ANNUAL = { min: 100000, max: 140000, unit: 'year' };
const HOURLY = { min: 30, max: 45, unit: 'hour' };

test('postedSalaryAnswer answers in the posting unit and never crosses hourly and annual', () => {
  assert.equal(postedSalaryAnswer({ label: 'Desired salary', type: 'number' }, ANNUAL), '100000');
  assert.equal(postedSalaryAnswer({ label: 'Desired salary', type: 'text' }, ANNUAL), '$100,000 - $140,000');
  assert.equal(postedSalaryAnswer({ label: 'Desired hourly rate', type: 'text' }, HOURLY), '$30 - $45/hr');
  assert.equal(postedSalaryAnswer({ label: 'Desired hourly rate', type: 'text' }, ANNUAL), null);
  assert.equal(postedSalaryAnswer({ label: 'Desired annual salary', type: 'text' }, HOURLY), null);
  assert.equal(postedSalaryAnswer({ label: 'Desired salary', type: 'select', options: ['$50k-$99k', '$100k-$150k'] }, ANNUAL), '$100k-$150k');
  assert.equal(postedSalaryAnswer({ label: 'Desired salary' }, null), null);
  assert.equal(noCompTarget({}), true);
  assert.equal(noCompTarget({ target_range: '$40/hr' }), false);
});

test('resolveFields fills a salary expectation from the posted range only when no target is on file, and the summary names it', () => {
  const form = { url: 'https://boards.greenhouse.io/example/jobs/1', fields: [{ id: 'sal', label: 'Desired salary', type: 'text', key: 'salary_expectation' }] };
  const res = resolveFields(form, { answers: {}, candidate: {}, comp: {}, posted: ANNUAL });
  const f = res.fields[0];
  assert.equal(f.value, '$100,000 - $140,000');
  assert.equal(f.source, 'posted');
  const lines = summaryLines({ plan: { company: 'Example', role: 'Engineer', fields: res.fields }, read: { fields: [] } });
  assert.ok(lines.some((l) => /salary taken from the posted range \(no compensation target on file\)/.test(l)), lines.join('\n'));
  const withTarget = resolveFields(form, { answers: {}, candidate: {}, comp: { target_range: '$120,000' }, posted: ANNUAL }).fields[0];
  assert.notEqual(withTarget.source, 'posted');
  const none = resolveFields(form, { answers: {}, candidate: {}, comp: {}, posted: null }).fields[0];
  assert.equal(none.value, undefined);
});

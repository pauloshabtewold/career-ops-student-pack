// lib/dialog-steps.mjs: one step of an application dialog merged into the plan. The dialog numbers its fields with a
// counter, so a reopened dialog gives a field another id; a question is known by its step, label and kind, keeps its
// answer where it stands now, and never lends its box to another question. Fake data only.
//
// Run:  node --test tests/lib/dialog-steps.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fillableNow, isDialogPlan, isResumePick, isSameField, mergeDialogStep, questionOf, withoutResumePicks } from '../../lib/dialog-steps.mjs';

const RESUME = 'robin-sample-harbor.pdf';
const field = (selector, label, over = {}) => ({ selector, label, type: 'text', ...over });
const user = (selector, label, value, over = {}) => field(selector, label, { value, source: 'user', ...over });
const merge = (plan, fields, uploads = []) => mergeDialogStep({ via: 'easy-apply', resume: `/x/work/${RESUME}`, ...plan }, { fields, uploads });
const boxes = (plan) => plan.fields.map((f) => [f.selector, f.label, f.value]);

test('dialog step: a reopened dialog whose ids moved by one keeps each answer with its question', () => {
  const first = merge({ fields: [] }, [field('#c7', 'Given name*'), field('#c8', 'Family name*'), field('#c9', 'Nickname')]);
  assert.equal(first.added.length, 3);
  const answered = { ...first.plan, fields: first.plan.fields.map((f, i) => ({ ...f, ...(i < 2 ? { value: ['Robin', 'Sample'][i], source: 'user' } : {}) })) };
  const again = merge(answered, [field('#c6', 'Given name*'), field('#c7', 'Family name*'), field('#c8', 'Nickname')]);
  assert.deepEqual(boxes(again.plan), [['#c6', 'Given name*', 'Robin'], ['#c7', 'Family name*', 'Sample'], ['#c8', 'Nickname', undefined]]);
  assert.deepEqual([again.added.length, again.moved], [0, 3]);
  assert.deepEqual(again.plan.fields.map((f) => f.source), ['user', 'user', undefined]);
});

test('dialog step: ids that are all new add no question twice; the same read again changes nothing', () => {
  const one = merge({ fields: [] }, [field('#a1', 'Given name*'), field('#a2', 'Family name*')]).plan;
  const two = merge(one, [field('#z1', 'Given name *'), field('#z2', 'Family name:')]);
  assert.deepEqual(two.plan.fields.map((f) => f.selector), ['#z1', '#z2']);
  assert.equal(two.added.length, 0);
  const same = merge(two.plan, [field('#z1', 'Given name *'), field('#z2', 'Family name:')]);
  assert.deepEqual([same.plan.fields, same.added.length, same.moved], [two.plan.fields, 0, 0]);
});

test('dialog step: the same label on another step is another question, and a selector another step held is taken off it', () => {
  const one = merge({ fields: [] }, [field('#a1', 'Employer'), field('#a2', 'Years')]).plan;
  one.fields[1] = { ...one.fields[1], value: '3', source: 'user' };
  const two = merge(one, [field('#a2', 'School'), field('#a3', 'Years')]);
  assert.deepEqual(boxes(two.plan), [['#a1', 'Employer', undefined], [null, 'Years', '3'], ['#a2', 'School', undefined], ['#a3', 'Years', undefined]]);
  const back = merge(two.plan, [field('#a1', 'Employer'), field('#a2', 'Years')]);
  assert.deepEqual(boxes(back.plan), [['#a1', 'Employer', undefined], ['#a2', 'Years', '3'], [null, 'School', undefined], ['#a3', 'Years', undefined]]);
});

test('dialog step: a new first question on a step whose other fields stay where they are adds only that question', () => {
  const one = merge({ fields: [] }, [field('#a1', 'Employer'), field('#a2', 'Years')]).plan;
  one.fields[0] = { ...one.fields[0], value: 'Northwind', source: 'user' };
  const two = merge(one, [field('#a9', 'Are you employed now?'), field('#a1', 'Employer'), field('#a2', 'Years')]);
  assert.deepEqual(two.added.map((f) => f.label), ['Are you employed now?']);
  assert.deepEqual(boxes(two.plan).slice(0, 2), [['#a1', 'Employer', 'Northwind'], ['#a2', 'Years', undefined]]);
});

test('dialog step: several fields of one label pair in order; another count is asked again, never guessed', () => {
  const held = { fields: [user('#a7', 'Employer', 'Northwind'), user('#a8', 'Employer', 'Southwind')] };
  assert.deepEqual(boxes(merge(held, [field('#a8', 'Employer'), field('#a9', 'Employer')]).plan), [['#a8', 'Employer', 'Northwind'], ['#a9', 'Employer', 'Southwind']]);
  for (const shown of [[field('#a8', 'Employer')], [field('#a7', 'Employer'), field('#a8', 'Employer'), field('#a9', 'Employer')]]) {
    const res = merge(held, shown);
    assert.ok(res.plan.fields.every((f) => f.value === undefined), JSON.stringify(boxes(res.plan)));
    assert.equal(res.plan.fields.length, shown.length);
  }
});

test('dialog step: an upload follows its file field, and a field the read answers by code is added with that answer', () => {
  const up = (selector) => ({ selector, path: `/x/work/${RESUME}` });
  const file = (selector) => field(selector, 'Cover letter', { type: 'file', slot: 'cover' });
  const one = merge({ fields: [] }, [field('#a1', 'Given name', { value: 'Robin', source: 'profile' }), file('#a2')], [up('#a2')]).plan;
  assert.equal(one.fields[0].value, 'Robin');
  const two = merge(one, [field('#a2', 'Given name', { value: 'Robin', source: 'profile' }), file('#a3')], [up('#a3')]).plan;
  assert.deepEqual([two.uploads, two.fields.length], [[up('#a3')], 2]);
});

test('dialog step: the stored resumes are no question, and reading a step drops the student\'s earlier confirmation', () => {
  const confirmed = [
    field('#r1', RESUME, { type: 'radio', value: RESUME, source: 'user' }),
    field('input[type=file][data-co-parked]', 'Resume upload', { type: 'file', value: RESUME, source: 'user' }),
    field('resume-as-shown', 'Resume', { type: 'file', value: RESUME, source: 'user' }),
  ];
  const other = user('#q', 'Shift?', 'Day', { type: 'radio', options: ['Day', 'Night'] });
  const plan = { via: 'easy-apply', resume: `/x/work/${RESUME}`, fields: [...confirmed, other] };
  assert.deepEqual(withoutResumePicks(plan).fields, [other]);
  const clean = { ...plan, fields: [other] };
  assert.equal(withoutResumePicks(clean), clean, 'nothing to drop gives the plan itself');
  const res = merge(plan, [field('#r5', RESUME, { type: 'radio', options: [RESUME, 'old.pdf'] })]);
  assert.deepEqual([res.plan.fields, res.added], [[other], []]);
});

test('dialog step: what counts as a dialog plan, a resume pick and the same question', () => {
  assert.deepEqual([{ via: 'easy-apply' }, { via: 'linkedin' }, {}, null].map(isDialogPlan), [true, false, false, false]);
  const plan = { resume: `/x/work/${RESUME}` };
  assert.equal(isResumePick(plan, { type: 'radio', value: RESUME }), true);
  assert.equal(isResumePick(plan, { type: 'radio', value: 'Yes' }), false);
  assert.equal(isResumePick(plan, { type: 'text', value: RESUME }), false);
  assert.equal(isResumePick({}, { type: 'radio', value: '' }), false);
  assert.equal(questionOf(' Given  name * '), questionOf('given name:'));
});

test('dialog step: a question this step no longer asks leaves the plan; one of another step stays', () => {
  const one = merge({ fields: [] }, [field('#a1', 'Port?'), field('#a2', 'Which dock?')]).plan;
  const two = merge(one, [field('#b1', 'School')]).plan;
  const again = merge(two, [field('#c1', 'Port?')]);
  assert.deepEqual([again.plan.fields.map((f) => f.label), again.gone.map((f) => f.label)], [['Port?', 'School'], ['Which dock?']]);
  const noStep = merge({ fields: [user('#x', 'Badge name', 'Robin')] }, [field('#c1', 'Port?')]);
  assert.deepEqual([noStep.gone, noStep.plan.fields.length], [[], 2], 'a field no step read yet is kept');
});

test('dialog step: a field the page names nowhere is the same field after a reopen', () => {
  const one = merge({ fields: [] }, [field('#a1', '#a1'), field('#a2', 'Nickname')]).plan;
  one.fields[0] = { ...one.fields[0], value: 'Robin', source: 'user' };
  assert.deepEqual(boxes(merge(one, [field('#b1', '#b1'), field('#b2', 'Nickname')]).plan), [['#b1', '#b1', 'Robin'], ['#b2', 'Nickname', undefined]]);
});

test('dialog step: only the fields of the step read last may be filled', () => {
  const one = merge({ fields: [] }, [field('#a1', 'Port?')]).plan;
  const two = merge(one, [field('#b1', 'School')]).plan;
  assert.deepEqual(two.fields.map((f) => fillableNow(two, f)), [false, true]);
  const bare = merge(two, []).plan;
  assert.deepEqual(bare.fields.map((f) => fillableNow(bare, f)), [false, false], 'a step with no question');
  assert.equal(fillableNow({ via: 'easy-apply' }, field('#a', 'A')), true, 'no step read yet');
  assert.equal(fillableNow({ ...two, via: 'linkedin' }, two.fields[0]), true, 'any other plan fills every field');
});

test('a planned field and a shown one are the same by selector and question; a file by its selector', () => {
  const long = `${'We ask every applicant about sailing. '.repeat(20)}`;
  assert.equal(isSameField(field('#a', 'Port*'), field('#a', 'port')), true);
  assert.equal(isSameField(field('#a', 'Port'), field('#a', 'Dock')), false);
  assert.equal(isSameField(field(null, 'Port'), field(null, 'Port')), false, 'no selector');
  assert.equal(isSameField(field('#a', long.trim().slice(0, 500)), field('#a', long)), true, 'the plan cuts a long label');
  assert.deepEqual([isSameField(field('#a', '#a'), field('#a', '')), isSameField(field('#a', '#a'), field('#a', 'Dock'))], [true, false]);
  assert.deepEqual([isSameField({ selector: '#a', label: 'upload x.pdf', kind: 'file' }, field('#a', 'Resume*', { type: 'file' })), isSameField({ selector: '#a', label: 'upload x.pdf', kind: 'file' }, field('#a', 'Resume*'))], [true, false]);
});

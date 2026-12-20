// lib/dialog-steps.mjs: one step of an application dialog merged into the plan. The dialog numbers its fields with a
// counter, so a reopened dialog gives a field another id; a question is known by its step, label and kind, keeps its
// answer where it stands now, and never lends its box to another question. Fake data only.
//
// Run:  node --test tests/lib/dialog-steps.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fillableNow, isAskedAgain, isDialogPlan, isResumePick, isSameField, mergeDialogStep, questionOf, withoutResumePicks } from '../../lib/dialog-steps.mjs';

const RESUME = 'robin-sample-harbor.pdf';
const field = (selector, label, over = {}) => ({ selector, label, type: 'text', ...over });
const user = (selector, label, value, over = {}) => field(selector, label, { value, source: 'user', ...over });
const merge = (plan, fields, page = 1, uploads = [], how = { again: true }) => mergeDialogStep({ via: 'easy-apply', resume: `/x/work/${RESUME}`, ...plan }, { fields, uploads }, page, how);
const boxes = (plan) => plan.fields.map((f) => [f.selector, f.label, f.value]);

test('dialog step: a reopened dialog whose ids moved by one keeps each answer with its question', () => {
  const first = merge({ fields: [] }, [field('#c7', 'Given name*'), field('#c8', 'Family name*'), field('#c9', 'Nickname')]);
  assert.equal(first.added.length, 3);
  const answered = { ...first.plan, fields: first.plan.fields.map((f, i) => ({ ...f, ...(i < 2 ? { value: ['Robin', 'Sample'][i], source: 'user' } : {}) })) };
  const again = merge(answered, [field('#c6', 'Given name*'), field('#c7', 'Family name*'), field('#c8', 'Nickname')]);
  assert.deepEqual(boxes(again.plan), [['#c6', 'Given name*', 'Robin'], ['#c7', 'Family name*', 'Sample'], ['#c8', 'Nickname', undefined]]);
  assert.deepEqual([again.added.length, again.moved.length], [0, 2]);
  assert.deepEqual(again.plan.fields.map((f) => f.source), ['user', 'user', undefined]);
});

test('dialog step: ids that are all new add no question twice; the same read again changes nothing', () => {
  const one = merge({ fields: [] }, [field('#a1', 'Given name*'), field('#a2', 'Family name*')]).plan;
  const two = merge(one, [field('#z1', 'Given name *'), field('#z2', 'Family name:')]);
  assert.deepEqual(two.plan.fields.map((f) => f.selector), ['#z1', '#z2']);
  assert.equal(two.added.length, 0);
  const same = merge(two.plan, [field('#z1', 'Given name *'), field('#z2', 'Family name:')]);
  assert.deepEqual([same.plan.fields, same.added.length, same.moved], [two.plan.fields, 0, []]);
});

test('dialog step: the same label on another step is another question, and a selector another step held is taken off it', () => {
  const one = merge({ fields: [] }, [field('#a1', 'Employer'), field('#a2', 'Years')]).plan;
  one.fields[1] = { ...one.fields[1], value: '3', source: 'user' };
  const two = merge(one, [field('#a2', 'School'), field('#a3', 'Years')], 2);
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
    assert.deepEqual([res.ask.length, res.plan.away.map((f) => [f.value, f.earlier])], [shown.length, [['Northwind', true], ['Southwind', true]]], 'every one is asked, and the answers stay named');
    const saved = merge(res.plan, shown.map((f) => ({ ...f, value: 'Southwind', source: 'saved questions.Employer' })));
    assert.ok(saved.plan.fields.every((f) => f.value === undefined), 'a saved answer never settles them later');
  }
});

test('dialog step: an upload follows its file field, and a field the read answers by code is added with that answer', () => {
  const up = (selector) => ({ selector, path: `/x/work/${RESUME}` });
  const file = (selector) => field(selector, 'Cover letter', { type: 'file', slot: 'cover' });
  const one = merge({ fields: [] }, [field('#a1', 'Given name', { value: 'Robin', source: 'profile' }), file('#a2')], 1, [up('#a2')]).plan;
  assert.equal(one.fields[0].value, 'Robin');
  const two = merge(one, [field('#a2', 'Given name', { value: 'Robin', source: 'profile' }), file('#a3')], 1, [up('#a3')]).plan;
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

test('dialog step: an answer this step does not show is set aside and comes back with its question; a blank question leaves', () => {
  const one = merge({ fields: [] }, [field('#a1', 'Port?'), field('#a2', 'Which dock?'), field('#a3', 'Nickname')]).plan;
  one.fields[1] = { ...one.fields[1], value: 'Dock 4', source: 'user' };
  const two = merge(one, [field('#b1', 'School')], 2).plan;
  const again = merge(two, [field('#c1', 'Port?')]);
  assert.deepEqual([again.plan.fields.map((f) => f.label), again.away.map((f) => f.label)], [['Port?', 'School'], ['Which dock?']]);
  assert.deepEqual(again.plan.away.map((f) => [f.selector, f.value, f.step]), [[null, 'Dock 4', 1]]);
  const other = merge(again.plan, [field('#b1', 'School'), field('#b2', 'Which dock?')], 2).plan;
  assert.deepEqual([other.fields.at(-1).value, other.away.length], [undefined, 1], 'the same question of another step takes no answer');
  const back = merge(again.plan, [field('#c1', 'Port?'), field('#c2', 'Which dock?')]);
  assert.deepEqual([boxes(back.plan).at(-1), back.plan.fields.at(-1).source, back.plan.away, back.added], [['#c2', 'Which dock?', 'Dock 4'], 'user', undefined, []]);
  const noStep = merge({ fields: [user('#x', 'Badge name', 'Robin')] }, [field('#c1', 'Port?')]);
  assert.deepEqual([noStep.away, noStep.plan.fields.length], [[], 2], 'a field no step read yet is kept');
  assert.deepEqual(merge(one, []).plan.away.map((f) => f.label), ['Which dock?'], 'a step that shows no field sets its answers aside too');
});

test('dialog step: the same questions on two steps are two sets of fields, also after a reopen with a new first question', () => {
  const form = (n) => [field(`#c${n}`, 'Employer'), field(`#c${n + 1}`, 'Years')];
  const one = merge({ fields: [] }, form(1), 1).plan;
  one.fields = one.fields.map((f, i) => ({ ...f, value: ['Northwind', '3'][i], source: 'user' }));
  const two = merge(one, form(5), 2);
  assert.deepEqual([two.added.length, two.plan.fields.slice(2).map((f) => f.value)], [2, [undefined, undefined]]);
  const again = merge(two.plan, [field('#d1', 'Employed now?'), ...form(8)], 1);
  assert.deepEqual([again.added.map((f) => f.label), boxes(again.plan).slice(0, 2)], [['Employed now?'], [['#c8', 'Employer', 'Northwind'], ['#c9', 'Years', '3']]]);
});

test('dialog step: a saved answer never fills a question another step asked already', () => {
  const saved = (selector, label) => field(selector, label, { value: 'Northwind', source: 'saved questions.Employer', reusedFrom: 'Employer' });
  const one = merge({ fields: [] }, [saved('#a1', 'Employer')]).plan;
  assert.equal(one.fields[0].value, 'Northwind');
  const two = merge(one, [saved('#b1', 'Employer'), saved('#b2', 'Company')], 2);
  assert.deepEqual([two.ask.map((f) => f.label), boxes(two.plan).slice(1), two.plan.fields[1].source], [['Employer'], [['#b1', 'Employer', undefined], ['#b2', 'Company', 'Northwind']], undefined]);
});

test('dialog step: a question left for the student stays theirs when the step is read again, also beside an answer set aside', () => {
  const saved = (selector) => [field(selector, 'Employer', { value: 'Northwind', source: 'saved questions.Employer' })];
  const one = merge({ fields: [] }, saved('#a1')).plan;
  const two = merge(one, saved('#b1'), 2).plan;
  for (const [selector, how] of [['#b1', {}], ['#b1', { again: true }], ['#z1', { again: true }], ['#z1', {}]]) {
    const res = merge(two, saved(selector), 2, [], how);
    assert.deepEqual([res.plan.fields.map((f) => f.value), res.ask.length], [['Northwind', undefined], 1], `${selector} ${JSON.stringify(how)}`);
  }
  const hidden = merge(one, [field('#c1', 'Port?')]).plan;
  assert.equal(merge(hidden, saved('#b1'), 2).plan.fields.at(-1).value, undefined);
});

test('dialog step: a further entry of the form on one step is asked; only the same form takes its answers back', () => {
  const job = (n, more = []) => [field(`#c${n}`, 'Employer'), field(`#c${n + 1}`, 'Still there?'), ...more];
  const answered = (plan, values) => ({ ...plan, fields: plan.fields.map((f, i) => ({ ...f, value: values[i], source: 'user' })) });
  const why = (selector) => field(selector, 'Why did you leave?');
  const first = answered(merge({ fields: [] }, job(1, [why('#c3')])).plan, ['Northwind', 'No', 'Moved']);
  for (const start of [first, merge(first, [], 1, [], {}).plan]) {
    const next = merge(start, job(11), 1, [], {});
    assert.deepEqual([next.ask.map((f) => f.label), boxes(next.plan)], [['Employer', 'Still there?'], [['#c11', 'Employer', undefined], ['#c12', 'Still there?', undefined]]]);
    assert.ok(next.plan.away.every((f) => f.earlier), 'the first entry is kept by name only');
    const second = merge(answered(next.plan, ['Southwind', 'No']), job(11, [why('#c13')]));
    assert.deepEqual([boxes(second.plan).at(-1), second.ask.map((f) => f.label)], [['#c13', 'Why did you leave?', undefined], ['Why did you leave?']], 'the first entry is not typed into the second');
    const same = merge(next.plan, job(11, [why('#c13')]));
    assert.deepEqual([same.plan.fields.map((f) => f.value), same.plan.away], [['Northwind', 'No', 'Moved'], undefined], 'told that it is the same form, every answer is back');
  }
});

test('dialog step: a further entry is asked beside another answered field of the step, and in a form that keeps its ids', () => {
  const nick = field('#n', 'Nickname');
  const why = (selector) => field(selector, 'Why did you leave?');
  const answered = (plan, values) => ({ ...plan, fields: plan.fields.map((f, i) => ({ ...f, value: f.value ?? values[i], source: 'user' })) });
  const one = answered(merge({ fields: [] }, [nick, field('#c1', 'Employer'), why('#c2')]).plan, ['Rob', 'Northwind', 'Moved']);
  for (const id of ['#c1', '#c11']) {
    const next = merge(one, [nick, field(id, 'Employer')], 1, [], {});
    assert.deepEqual([next.plan.fields.map((f) => f.value), next.ask.map((f) => f.label)], [[undefined, undefined], ['Nickname', 'Employer']], id);
    const later = merge(answered(next.plan, ['Rob', 'Southwind']), [nick, field(id, 'Employer'), why(`${id}b`)]);
    assert.deepEqual([later.plan.fields.map((f) => f.value), later.ask.map((f) => f.label)], [['Rob', 'Southwind', undefined], ['Why did you leave?']], id);
    const moved = merge(answered(next.plan, ['Rob', 'Southwind']), [field('#z1', 'Nickname'), field('#z2', 'Employer'), why('#z3')]);
    assert.deepEqual(moved.plan.fields.map((f) => f.value), ['Rob', 'Southwind', undefined], 'an answered entry wins over an earlier one when the dialog is opened again');
  }
});

test('dialog step: a saved answer settles neither of two fields that ask the same, nor the question in another kind of field', () => {
  const saved = (selector, type = 'text') => field(selector, 'Employer', { type, value: 'Northwind', source: 'saved questions.Employer' });
  const two = merge({ fields: [] }, [saved('#a1'), saved('#a2')]);
  assert.deepEqual([two.plan.fields.map((f) => f.value), two.ask.length], [[undefined, undefined], 2]);
  const other = merge(merge({ fields: [] }, [saved('#a1')]).plan, [saved('#b1', 'textarea')], 2);
  assert.deepEqual([other.plan.fields.map((f) => f.value), other.ask.length], [['Northwind', undefined], 1]);
});

test('dialog step: the step that holds Submit application sets the answers of later steps aside', () => {
  const plan = { fields: [user('#a', 'Port?', 'Yes', { step: 1 }), user('#b', 'School', 'Harbor', { step: 2 }), field('#c', 'Nickname', { step: 2 })] };
  assert.equal(merge(plan, [field('#a', 'Port?')]).plan.fields.length, 3);
  const { plan: last } = merge(plan, [field('#a', 'Port?')], 1, [], { again: true, last: true });
  assert.deepEqual([last.fields.map((f) => f.label), last.away.map((f) => [f.label, f.step])], [['Port?'], [['School', 2]]]);
});

test('dialog step: an upload is set aside with its file when its input is gone or its selector names another field', () => {
  const letter = { selector: '#a2', path: '/x/work/letter.pdf' };
  const one = merge({ fields: [] }, [field('#a1', 'Port?'), field('#a2', 'Cover letter', { type: 'file', slot: 'cover' })], 1, [letter]).plan;
  for (const [fields, page] of [[[field('#a1', 'Port?')], 1], [[field('#a2', 'School')], 2]]) {
    const { plan } = merge(one, fields, page);
    assert.deepEqual([plan.uploads, plan.away.map((f) => [f.label, f.path])], [[], [['Cover letter', letter.path]]]);
    const back = merge(plan, [field('#z1', 'Port?'), field('#z2', 'Cover letter', { type: 'file', slot: 'cover' })]).plan;
    assert.deepEqual([back.uploads, back.away], [[{ ...letter, selector: '#z2' }], undefined]);
    assert.ok(!('path' in back.fields.find((f) => f.type === 'file')));
  }
});

test('a question set aside is asked again under its label whatever its kind; one with no label only by its kind', () => {
  assert.equal(isAskedAgain(user(null, 'Port?', 'Yes', { type: 'radio' }), field('#s', 'port? *', { type: 'select' })), true);
  assert.equal(isAskedAgain(user(null, 'Port?', 'x'), field('#s', 'Dock?')), false);
  assert.deepEqual([field('#s', ''), field('#s', '', { type: 'select' }), field('#s', 'Dock?')].map((f) => isAskedAgain(user(null, '', 'x'), f)), [true, false, false]);
});

test('dialog step: a field the page names nowhere is the same field after a reopen', () => {
  const one = merge({ fields: [] }, [field('#a1', '#a1'), field('#a2', 'Nickname')]).plan;
  one.fields[0] = { ...one.fields[0], value: 'Robin', source: 'user' };
  assert.deepEqual(boxes(merge(one, [field('#b1', '#b1'), field('#b2', 'Nickname')]).plan), [['#b1', '#b1', 'Robin'], ['#b2', 'Nickname', undefined]]);
});

test('dialog step: only the fields of the step read last may be filled', () => {
  const one = merge({ fields: [] }, [field('#a1', 'Port?')]).plan;
  const two = merge(one, [field('#b1', 'School')], 2).plan;
  assert.deepEqual(two.fields.map((f) => fillableNow(two, f)), [false, true]);
  const bare = merge(two, [], 3).plan;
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

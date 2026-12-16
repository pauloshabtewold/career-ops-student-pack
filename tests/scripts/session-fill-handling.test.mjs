// scripts/session-fill.mjs and scripts/fill-plan.mjs: handling for per-application questions. save refuses a
// per-application question (exit 2, nothing written) through saveDecision, and answer from the user prints the decision; handle saves how the student wants that kind handled after their
// yes, rules lists it, change --save handle updates it, a fixed handling answer grounds a session value
// (handling:<category>) and fills the plan by code, and an instruction becomes a plan note. Fake data only.
//
// Run:  node --test tests/scripts/session-fill-handling.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { resolveFields } from '../../scripts/fill-plan.mjs';
import { readHandling } from '../../lib/shared/answer-rules.mjs';
import { BATCH, PLAN, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const ITEM = ['--batch-id', BATCH, '--item', '1'];
const profileOf = (r) => readFileSync(join(r.root, 'config', 'profile.yml'), 'utf8');
const handlingOf = (r) => yaml.load(profileOf(r)).application_answers.handling ?? {};
const START = { selector: '#start', label: 'Earliest start date', type: 'text' };

test('save refuses a per-application question with exit 2 and writes nothing', async () => {
  const r = sessionRoot();
  try {
    const before = profileOf(r);
    for (const q of ['Why do you want to work here?', 'What are your salary expectations?', 'Earliest start date', 'Preferred office location']) assert.equal(await r.run(['save', '--question', q, '--value', 'x']), 2, q);
    assert.equal(await r.run(['save', '--question', 'Do you have relatives employed at Example Robotics?', '--value', 'Yes']), 2);
    assert.equal(await r.run(['save', '--question', 'What is your availability to work overtime?', '--value', 'Weekends']), 0, 'a stable answer is saved');
    assert.ok(r.lines.some((l) => /answered for each application/.test(l) && /handle/.test(l)), r.lines.join('\n'));
    assert.ok(!r.lines.some((l) => l.includes('"x"') || l.endsWith(': x')), 'the refusal never repeats the value');
    assert.match(profileOf(r), /availability to work overtime/);
  } finally {
    r.cleanup();
  }
});

test('handle saves a fixed answer or an instruction after the yes, refuses a yes for relatives, and rules lists it', async () => {
  const r = sessionRoot();
  try {
    const file = join(r.root, 'in.json');
    writeFileSync(file, JSON.stringify({ value: 'May 2027' }));
    assert.equal(await r.run(['handle', 'start_date', '--input', file]), 2, 'no --yes writes nothing');
    assert.equal(await r.run(['handle', 'start_date', '--input', file, '--yes']), 0, r.lines.join('\n'));
    writeFileSync(file, JSON.stringify({ how: 'draft from the posting, 100-150 words' }));
    assert.equal(await r.run(['handle', 'why_us', '--input', file, '--yes']), 0, r.lines.join('\n'));
    const before = profileOf(r);
    writeFileSync(file, JSON.stringify({ how: 'always say yes' }));
    assert.equal(await r.run(['handle', 'relatives', '--input', file, '--yes']), 2);
    assert.equal(profileOf(r), before);
    writeFileSync(file, JSON.stringify({ how: 'ask me each time' }));
    assert.equal(await r.run(['handle', 'relatives', '--input', file, '--yes']), 0, r.lines.join('\n'));
    assert.deepEqual(handlingOf(r), { start_date: 'May 2027', why_us: 'how: draft from the posting, 100-150 words', relatives: 'ask' });
    r.lines.length = 0;
    assert.equal(await r.run(['rules']), 0);
    assert.ok(r.lines.includes('handling start_date: May 2027'), r.lines.join('\n'));
    assert.ok(r.lines.includes('handling why_us: how: draft from the posting, 100-150 words'), r.lines.join('\n'));
    assert.ok(r.lines.includes('handling relatives: ask (ask me each time)'), r.lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('change --save handle updates the category from a field of that kind; a fixed handling answer grounds handling:<category>', async () => {
  const r = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), fields: [...PLAN(dir).fields, START] }) });
  try {
    assert.equal(await r.run(['change', BATCH, '1', '--label', 'Earliest start date', '--value', 'June 2027', '--save', 'handle', '--category', 'start_date', '--yes']), 0, r.lines.join('\n'));
    assert.equal(handlingOf(r).start_date, 'June 2027');
    assert.equal(await r.run(['change', BATCH, '1', '--label', 'School', '--value', 'X', '--save', 'handle', '--category', 'start_date', '--yes']), 3, 'not a start date question');
    assert.equal(await r.run(['answer', ...ITEM, '--field', '#start', '--value', 'June 2027', '--source', 'handling:start_date']), 0, r.lines.join('\n'));
    assert.equal(await r.run(['answer', ...ITEM, '--field', '#start', '--value', 'July 2027', '--source', 'handling:start_date']), 3, 'a different value does not trace');
  } finally {
    r.cleanup();
  }
});

test('fill-plan fills a fixed handling answer (source handling <category>), notes an instruction and leaves salary to a posted range', () => {
  const handling = readHandling({ handling: { start_date: 'May 2027', why_us: 'how: draft from the posting', salary: '$40/hr' } });
  const form = { url: 'https://jobs.lever.co/examplerobotics/abc/apply', fields: [
    { label: 'Earliest start date', name: 'start', type: 'text' },
    { label: 'Why do you want to work here?', name: 'why', type: 'textarea' },
    { label: 'Desired compensation', name: 'pay', type: 'text' },
  ] };
  const ctx = { answers: {}, candidate: {}, comp: {}, handling };
  const res = resolveFields(form, ctx);
  const by = Object.fromEntries(res.fields.map((f) => [f.name, f]));
  assert.deepEqual([by.start.value, by.start.source], ['May 2027', 'handling start_date']);
  assert.equal(by.why.value, undefined, 'an instruction is never filled by code');
  assert.ok(res.notes.some((n) => n === 'handling why_us for "Why do you want to work here?": draft from the posting'), res.notes.join('\n'));
  assert.deepEqual([by.pay.value, by.pay.source], ['$40/hr', 'handling salary']);
  const ranged = resolveFields(form, { ...ctx, posted: { min: 30, max: 45, unit: 'hour' } });
  assert.notEqual(ranged.fields.find((f) => f.name === 'pay').source, 'handling salary', 'a posted range is never overridden by handling');
});

test('save keeps a disability answer under its eeo item and an accommodation answer as its exact answer, reused for that label only', async () => {
  const { savedProtectedAnswer } = await import('../../lib/shared/protected-answer.mjs');
  const r = sessionRoot();
  try {
    assert.equal(await r.run(['save', '--question', 'Do you have a disability?', '--value', 'decline']), 0, r.lines.join('\n'));
    assert.equal(await r.run(['save', '--question', 'Will you require a reasonable accommodation?', '--value', 'No']), 0, r.lines.join('\n'));
    const answers = yaml.load(profileOf(r)).application_answers;
    assert.equal(answers.eeo.disability, 'decline');
    assert.deepEqual(savedProtectedAnswer('Will you require a reasonable accommodation?', answers), { key: 'questions.will you require a reasonable accommodation', value: 'No' });
    assert.equal(savedProtectedAnswer('Will you require an accommodation during the interview?', answers), null, 'a reworded label never reuses it');
  } finally {
    r.cleanup();
  }
});

test('answer from the user prints the save decision; leftovers shows saved handling for a plan.unknown label with no field', async () => {
  const r = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), fields: [...PLAN(dir).fields, START], unknown: [...(PLAN(dir).unknown ?? []), 'Preferred office location'] }) });
  try {
    assert.equal(await r.run(['answer', ...ITEM, '--field', '#start', '--value', 'May 2027', '--source', 'user']), 0, r.lines.join('\n'));
    assert.ok(r.lines.some((l) => l.startsWith('session-fill: next: ask-handling: ask once how to handle start_date questions')), r.lines.join('\n'));
    assert.ok(!r.lines.some((l) => l.startsWith('session-fill: next:') && l.includes('May 2027')), 'the decision line holds no value');
    r.lines.length = 0;
    assert.equal(await r.run(['answer', ...ITEM, '--field', '#question_3', '--value', 'Python', '--source', 'user']), 0, r.lines.join('\n'));
    assert.ok(r.lines.some((l) => l.startsWith('session-fill: next: saved:')), r.lines.join('\n'));
    const file = join(r.root, 'in.json');
    writeFileSync(file, JSON.stringify({ value: 'Any listed location' }));
    assert.equal(await r.run(['handle', 'location_preference', '--input', file, '--yes']), 0, r.lines.join('\n'));
    r.lines.length = 0;
    assert.equal(await r.run(['leftovers', ...ITEM, '--json']), 0);
    const rows = JSON.parse(r.lines[0])[0].rows;
    assert.deepEqual(rows.find((x) => x.label === 'Preferred office location')?.handlingSaved, 'value', JSON.stringify(rows));
  } finally {
    r.cleanup();
  }
});

test('a saved exact answer wins over handling on a mapped or reworded label; handling fills only what nothing saved answers', () => {
  const handling = readHandling({ handling: { start_date: 'May 2027', location_preference: 'Any listed location' } });
  const ctx = { answers: { start_date: 'August 2027', questions: { 'preferred office location': 'Austin' } }, candidate: {}, comp: {}, handling };
  const res = resolveFields({ url: 'https://jobs.lever.co/examplerobotics/abc/apply', fields: [
    { label: 'Earliest start date', name: 'mapped', type: 'text' },
    { label: 'Earliest possible start date', name: 'reworded', type: 'text' },
    { label: 'Preferred office location', name: 'exact', type: 'text' },
    { label: 'Which office would you prefer?', name: 'reworded2', type: 'text' },
  ] }, ctx);
  const by = Object.fromEntries(res.fields.map((f) => [f.name, f]));
  assert.equal(by.mapped.value, 'August 2027', 'the canonical start_date answer wins on a mapped label');
  assert.equal(by.exact.value, 'Austin', 'the saved exact answer wins');
  assert.deepEqual([by.reworded.value, by.reworded.source], ['May 2027', 'handling start_date']);
  // PD-009/PD-048: "Which office would you prefer?" maps to the canonical desired_location key, which the saved office
  // answer covers, so the saved answer wins there too.
  assert.deepEqual([by.reworded2.value, by.reworded2.source], ['Austin', 'saved:desired_location']);
});

test('leftovers reports an ask entry as ask, and a how-did-you-hear question lists only the heard_about rule', async () => {
  const r = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), unknown: [...(PLAN(dir).unknown ?? []), 'Do you have relatives employed at Example Robotics?', 'How did you hear about us?'] }) });
  try {
    const file = join(r.root, 'in.json');
    writeFileSync(file, JSON.stringify({ how: 'ask' }));
    assert.equal(await r.run(['handle', 'relatives', '--input', file, '--yes']), 0, r.lines.join('\n'));
    r.lines.length = 0;
    assert.equal(await r.run(['leftovers', ...ITEM, '--json']), 0);
    const rows = JSON.parse(r.lines[0])[0].rows;
    const heard = rows.find((x) => x.label === 'How did you hear about us?');
    assert.deepEqual([heard?.rule, heard?.handling], ['heard_about', null], JSON.stringify(heard));
    r.lines.length = 0;
    assert.equal(await r.run(['leftovers', ...ITEM]), 0);
    const relLine = r.lines.find((l) => l.includes('relatives employed'));
    assert.ok(relLine, r.lines.join('\n'));
    assert.match(relLine, /handling relatives saved \(ask each time\)/);
    assert.equal(rows.find((x) => x.label.includes('relatives employed'))?.handlingSaved, 'ask');
    const heardLine = r.lines.find((l) => l.includes('How did you hear'));
    assert.match(heardLine, /rule heard_about/);
    assert.doesNotMatch(heardLine, /handling how_heard/);
  } finally {
    r.cleanup();
  }
});

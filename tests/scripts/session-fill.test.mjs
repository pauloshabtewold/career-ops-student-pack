// scripts/session-fill.mjs leftovers, answer, save, rule and rules in a temp root (tests/helpers/session-fill-fixture.mjs):
// the grounding check on each recorded answer, the one-time .bak-session copy, no-op writes, refusals that write
// nothing, and an absent field added with --label. Fake data only.
//
// Run:  node --test tests/scripts/session-fill.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as answerRules from '../../lib/shared/answer-rules.mjs';
import { BATCH, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const answer = (field, value, source, extra = []) => ['answer', '--batch-id', BATCH, '--item', '1', '--field', field, '--value', value, '--source', source, ...extra];

// M-002-S4
test('M-002-S4 normal: leftovers lists the empty required fields with kind, options, protected flag and rule category, never a value', async () => {
  const r = sessionRoot();
  try {
    assert.equal(await r.run(['leftovers', '--batch-id', BATCH, '--json']), 0);
    const [item] = JSON.parse(r.lines.at(-1));
    const byLabel = Object.fromEntries(item.rows.map((x) => [x.label, x]));
    // M-004: only blank required fields are asked; optional ones (the language question, School) stay blank.
    assert.deepEqual(Object.keys(byLabel), ['Are you authorized to work in the US?', 'Do you have relatives employed at Example Robotics?', 'Citizenship Status']);
    assert.equal(byLabel['Are you authorized to work in the US?'].optionCount, 2);
    assert.equal(byLabel['Citizenship Status'].flag, 'protected: answer on this form');
    assert.equal(byLabel['Do you have relatives employed at Example Robotics?'].rule, 'relatives');
    assert.equal(byLabel['Do you have relatives employed at Example Robotics?'].ruleSaved, true);
    assert.ok(!r.lines.at(-1).includes('Jordan'), 'no value in the listing');
    r.lines.length = 0;
    assert.equal(await r.run(['leftovers', '--batch-id', BATCH]), 0);
    assert.ok(r.lines.some((l) => l.includes('"Citizenship Status"') && l.includes('3 option(s): "U.S. Citizen"')), r.lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

// M-002-S5
test('M-002-S5 normal: grounded answers are recorded with their source, leave unknown and mark plan.session; a saved question under another wording waits for confirmation', async () => {
  const r = sessionRoot();
  try {
    assert.equal(await r.run(answer('#question_1', 'yes', 'saved:work_authorization')), 0);
    assert.equal(await r.run(answer('#question_2', 'No', 'rule:relatives')), 0);
    assert.equal(await r.run(answer('#school', 'Example State University', 'cv')), 0);
    assert.equal(await r.run(answer('#question_3', 'Python', 'saved:questions.what is your favorite programming language')), 0);
    const plan = r.read();
    const by = Object.fromEntries(plan.fields.map((f) => [f.selector, f]));
    assert.equal(by['#question_1'].value, 'Yes');
    assert.equal(by['#question_1'].source, 'saved:work_authorization');
    assert.equal(by['#question_2'].value, 'No');
    assert.equal(by['#school'].source, 'cv');
    assert.deepEqual(plan.unknown, ['Citizenship Status']);
    assert.deepEqual(plan.session.fields, ['First Name', 'Are you authorized to work in the US?', 'Do you have relatives employed at Example Robotics?', 'School', 'Which programming language do you like best?']);
    assert.equal(plan.session.changed, true);
    assert.equal('commit' in plan.session, false);
    assert.ok(r.lines.some((l) => /profile-answers\.mjs confirm m[0-9a-f]{6}/.test(l)), r.lines.join('\n'));
    assert.ok(existsSync(r.planFile.replace(/\.json$/, '-fields.md')));
    assert.ok(!readFileSync(r.planFile.replace(/\.json$/, '-fields.md'), 'utf8').includes('Example State University'), 'the field table holds no value');
  } finally {
    r.cleanup();
  }
});

// M-002-S8
test('M-002-S8 error: an ungrounded answer, a protected field from a saved source and an unknown source exit 3 and leave the plan byte-identical', async () => {
  const r = sessionRoot();
  try {
    const before = r.text();
    assert.equal(await r.run(answer('#question_3', 'Rust', 'saved:questions.what is your favorite programming language')), 3);
    assert.equal(await r.run(answer('#question_4', 'U.S. Citizen', 'saved:work_authorization')), 3);
    assert.equal(await r.run(answer('#school', 'MIT', 'cv')), 3);
    assert.equal(await r.run(answer('#school', 'MIT', 'memory')), 3);
    assert.equal(r.text(), before);
    assert.equal(existsSync(`${r.planFile}.bak-session`), false);
    assert.ok(r.lines.every((l) => l.startsWith('session-fill: item 1 (Example Robotics): "')), r.lines.join('\n'));
    assert.ok(!r.lines.some((l) => l.includes('Rust') || l.includes('MIT')), 'reasons carry no value');
    assert.equal(await r.run(answer('#question_4', 'U.S. Citizen', 'user')), 0, 'the student\'s own answer on this form is taken');
  } finally {
    r.cleanup();
  }
});

// M-002-S11
test('M-002-S11 edge: save keeps an exact answer (protected ones too, an EEO one under its eeo item); a sensitive or per-application question exits 2, writing nothing; rules lists the saved rules', async () => {
  const r = sessionRoot();
  try {
    const profile = join(r.root, 'config', 'profile.yml');
    assert.equal(await r.run(['save', '--question', 'Are you open to hybrid work?', '--value', 'Yes']), 0);
    assert.match(readFileSync(profile, 'utf8'), /are you open to hybrid work: ['"]Yes['"]/);
    assert.equal(await r.run(['save', '--question', 'Citizenship Status', '--value', 'U.S. Citizen']), 0, r.lines.join('\n'));
    assert.equal(await r.run(['save', '--question', 'What is your gender?', '--value', 'decline']), 0, r.lines.join('\n'));
    assert.match(readFileSync(profile, 'utf8'), /gender: ['"]?decline/);
    const before = readFileSync(profile, 'utf8');
    assert.equal(await r.run(['save', '--question', 'Social Security Number', '--value', 'x']), 2);
    for (const q of ['Why do you want to work here?', 'Desired salary', 'Earliest start date']) assert.equal(await r.run(['save', '--question', q, '--value', 'x']), 2, q);
    assert.equal(readFileSync(profile, 'utf8'), before);
    r.lines.length = 0;
    assert.equal(await r.run(['rules']), 0);
    assert.ok(r.lines.includes('relatives: No'), r.lines.join('\n'));
    assert.ok(r.lines.includes('heard_about: (not set)'));
  } finally {
    r.cleanup();
  }
});

// M-002-S24
test('M-002-S24 edge: .bak-session is written once and never replaced; an identical second answer is a no-op', async () => {
  const r = sessionRoot();
  try {
    const original = r.text();
    assert.equal(await r.run(answer('#question_1', 'Yes', 'saved:work_authorization')), 0);
    const backup = `${r.planFile}.bak-session`;
    assert.equal(readFileSync(backup, 'utf8'), original);
    const afterFirst = r.text();
    assert.equal(await r.run(answer('#question_1', 'Yes', 'saved:work_authorization')), 0);
    assert.equal(r.text(), afterFirst, 'same value and source: nothing written, plan.session untouched');
    assert.equal(await r.run(answer('#school', 'Example State University', 'cv')), 0);
    assert.equal(readFileSync(backup, 'utf8'), original, 'the backup keeps the plan as approved');
  } finally {
    r.cleanup();
  }
});

// M-002-S38
test('M-002-S38 edge: answer adds a field the code read missed with --label and --kind; without --label it exits 2 and writes nothing', async () => {
  const r = sessionRoot();
  try {
    const before = r.text();
    assert.equal(await r.run(answer('#question_9', 'Python', 'cv')), 2);
    assert.equal(r.text(), before);
    assert.ok(r.lines.includes('session-fill: #question_9 is not in the plan; pass --label'));
    assert.equal(await r.run(answer('#question_9', 'Python', 'cv', ['--label', 'Primary language', '--kind', 'combobox'])), 0);
    const added = r.read().fields.at(-1);
    assert.deepEqual(added, { selector: '#question_9', label: 'Primary language', type: 'combobox', value: 'Python', source: 'cv' });
    assert.ok(r.read().session.fields.includes('Primary language'));
  } finally {
    r.cleanup();
  }
});

// M-004-S8
test('M-004-S8 leftovers lists each required blank field with its flags and no value, and offers a save from saveDecision only for questions neither protected nor never-stored', async () => {
  assert.equal(typeof answerRules.saveDecision, 'function', 'the shared module exports saveDecision');
  const r = sessionRoot();
  try {
    assert.equal(await r.run(['leftovers', '--batch-id', BATCH, '--json']), 0);
    const [item] = JSON.parse(r.lines.at(-1));
    const by = Object.fromEntries(item.rows.map((x) => [x.label, x]));
    assert.ok(item.rows.every((x) => x.required), 'only required fields');
    assert.equal(by['Are you authorized to work in the US?'].offer, 'saved');
    assert.deepEqual([by['Do you have relatives employed at Example Robotics?'].offer, by['Do you have relatives employed at Example Robotics?'].offerCategory], ['ask-handling', 'relatives']);
    assert.equal(by['Citizenship Status'].offer, 'form-only', 'a protected question is never offered a save');
    assert.ok(!r.lines.at(-1).includes('Jordan'), 'no value');
    r.lines.length = 0;
    assert.equal(await r.run(['leftovers', '--batch-id', BATCH]), 0);
    const text = r.lines.join('\n');
    assert.match(text, /in one message/);
    assert.match(text, /"Citizenship Status"[^\n]*answer: this form only; not saved automatically \(a protected answer is saved only if you ask\)/);
    assert.match(text, /"Are you authorized to work in the US\?"[^\n]*answer: saved when you answer/);
    assert.doesNotMatch(text, /saveDecision not exported/);
  } finally {
    r.cleanup();
  }
});

// M-004-S17
test('M-004-S17 a stable answer from the student is saved on its own, and a job-varying one asks once for a handling policy, which handle then saves', async () => {
  const r = sessionRoot();
  try {
    assert.equal(await r.run(answer('#question_3', 'Python', 'user')), 0, r.lines.join('\n'));
    assert.ok(r.lines.some((l) => l.startsWith('session-fill: next: saved:')), r.lines.join('\n'));
    assert.match(readFileSync(join(r.root, 'config', 'profile.yml'), 'utf8'), /which programming language do you like best\??["']?: ["']?Python/i);
    r.lines.length = 0;
    assert.equal(await r.run(answer('#start', 'May 2027', 'user', ['--label', 'Earliest start date'])), 0, r.lines.join('\n'));
    assert.equal(r.lines.filter((l) => l.startsWith('session-fill: next: ask-handling: ask once how to handle start_date questions')).length, 1, r.lines.join('\n'));
    assert.doesNotMatch(readFileSync(join(r.root, 'config', 'profile.yml'), 'utf8'), /May 2027/, 'a job-varying answer is not saved as an exact answer');
    r.lines.length = 0;
    assert.equal(await r.run(answer('#start2', 'June 2027', 'user', ['--label', 'When can you start?'])), 0, r.lines.join('\n'));
    assert.ok(!r.lines.some((l) => l.includes('next: ask-handling')), `asked once per plan: ${r.lines.join('\n')}`);
    const file = join(r.root, 'policy.json');
    writeFileSync(file, JSON.stringify({ value: 'May 2027' }));
    assert.equal(await r.run(['handle', 'start_date', '--input', file, '--yes']), 0, r.lines.join('\n'));
    assert.match(readFileSync(join(r.root, 'config', 'profile.yml'), 'utf8'), /start_date[^\n]*\n?[^\n]*May 2027/);
    r.lines.length = 0;
    assert.equal(await r.run(answer('#question_4', 'U.S. Citizen', 'user')), 0, r.lines.join('\n'));
    assert.ok(r.lines.some((l) => l === 'session-fill: next: form only: a protected or sensitive answer is not saved automatically; save a protected one only if the student asks'), r.lines.join('\n'));
    assert.doesNotMatch(readFileSync(join(r.root, 'config', 'profile.yml'), 'utf8'), /U\.S\. Citizen/, 'a protected answer is not saved automatically');
  } finally {
    r.cleanup();
  }
});

// M-004-S21
test('M-004-S21 with an answer-rules stub that exports no saveDecision, leftovers and answer give the one notice line, offer save, rule or change, and never offer a protected question', async () => {
  const { saveDecision, ...stub } = answerRules;
  assert.equal(typeof saveDecision, 'function');
  const r = sessionRoot();
  try {
    const deps = { answerRules: stub };
    assert.equal(await r.run(['leftovers', '--batch-id', BATCH], deps), 0);
    const notice = 'session-fill: saveDecision not exported by lib/shared/answer-rules.mjs: use session-fill save, rule or change';
    assert.equal(r.lines.filter((l) => l === notice).length, 1, r.lines.join('\n'));
    assert.match(r.lines.join('\n'), /"Are you authorized to work in the US\?"[^\n]*answer: offer session-fill save, rule or change/);
    assert.match(r.lines.join('\n'), /"Citizenship Status"[^\n]*answer: this form only; not saved automatically \(a protected answer is saved only if you ask\)/);
    r.lines.length = 0;
    assert.equal(await r.run(['leftovers', '--batch-id', BATCH, '--json'], deps), 0);
    const json = JSON.parse(r.lines.at(-1));
    assert.equal(json.notice, 'saveDecision not exported by lib/shared/answer-rules.mjs: use session-fill save, rule or change');
    const rows = json.items[0].rows;
    assert.equal(rows.find((x) => x.label === 'Citizenship Status').offer, 'form-only');
    assert.ok(rows.filter((x) => x.label !== 'Citizenship Status').every((x) => x.offer === 'save-rule-change'), JSON.stringify(rows));
    r.lines.length = 0;
    const before = readFileSync(join(r.root, 'config', 'profile.yml'), 'utf8');
    assert.equal(await r.run(answer('#question_3', 'Python', 'user'), deps), 0, r.lines.join('\n'));
    assert.ok(r.lines.includes(notice), r.lines.join('\n'));
    assert.equal(readFileSync(join(r.root, 'config', 'profile.yml'), 'utf8'), before, 'nothing saved without saveDecision');
    r.lines.length = 0;
    assert.equal(await r.run(answer('#question_4', 'U.S. Citizen', 'user'), deps), 0, r.lines.join('\n'));
    assert.ok(!r.lines.includes(notice), 'a protected answer gets no save offer, not even the fallback');
    assert.ok(r.lines.some((l) => l.includes('form only')), r.lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

// scripts/session-fill.mjs draft: the unanswered why-us and open boxes of an approved plan are drafted through fill-plan
// sessionDraft (formNeeds, answerShape sizing, the writing call and checkAnswer with one repair call) with a stubbed
// headless runner; a passing answer is recorded with source drafted, a failed one or a cap hold stays in plan.unknown
// with no draft text, exit 4. Fake data only.
//
// Run:  node --test tests/scripts/session-fill-draft.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { save as saveJd } from '../../lib/jd-store.mjs';
import { wordCount } from '../../lib/shared/application-writing.mjs';
import { BATCH, PLAN, URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const COMPANY = 'Example Robotics';
const FACT = 'route planning software used by delivery fleets';
const POSTING = `${COMPANY} builds ${FACT} across the Midwest. Interns write Python services and SQL reports with the dispatch team.`;
const TIE = 'I grew up helping at my family delivery business on weekends';
const CV = '# Jordan Testwell\n\n## Education\n\nB.S. Computer Science, Example State University, May 2027\n\n## Experience\n\n- Software Intern, Example Robotics, Jun 2025 - Aug 2025: built a Python scheduling tool used by 3 teams\n\n## Skills\n\nPython, SQL\n';
const PROFILE = (ties) => `candidate:\n  full_name: "Jordan Testwell"\n${ties ? `personal_ties:\n  - "${TIE}"\n` : ''}application_answers:\n  work_authorization: "Yes"\n`;
const FILL = ['and', 'the', 'work', 'team', 'with', 'every', 'day', 'so', 'that', 'it', 'helps', 'people', 'plan', 'better', 'routes', 'for', 'each', 'week'];
const words = (n) => Array.from({ length: n }, (_, i) => FILL[i % FILL.length]).join(' ');
const answer = (n) => `${COMPANY} builds ${FACT}, and that matters to me because ${TIE.toLowerCase()}. I would bring the Python scheduling tool work I did for 3 teams to your dispatch team. ${words(n)}.`;
const WHY = `Why do you want to work at ${COMPANY}?`;
const planWith = (field) => (dir) => {
  // Only the box under test is open, so the stub's one answer (q1) is its answer.
  const p = PLAN(dir);
  return { ...p, fields: [...p.fields.filter((f) => f.slot || f.value !== undefined), field], unknown: [field.label] };
};
const runner = (texts, calls) => async (opts) => {
  calls.push(opts.step);
  // PD-033: the fresh-context reviewer reads each session draft; the stub finds nothing.
  if (opts.step === 'review') return { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' };
  const text = texts.shift() ?? '';
  return { text: JSON.stringify({ answers: [{ id: 'q1', text, company_fact: FACT, tie: TIE }] }), usage: null, model: 'sonnet' };
};
const cap = (used) => async () => ({ calls: used, stop: false, cap: { callsPerDay: 10 } });
const draft = ['draft', '--batch-id', BATCH, '--item', '1', '--today', '2026-12-07'];
const setup = (field, ties = true) => {
  const r = sessionRoot({ plan: planWith(field), profile: PROFILE(ties), cv: CV });
  saveJd(r.dataDir, URL, POSTING);
  return r;
};

// M-002-S39
test('M-002-S39 normal: a why-us box is drafted at 100-150 words with no limit and inside a 600-character limit, recorded as drafted, and plan.session is marked', async () => {
  const r = setup({ selector: '#why', label: WHY, type: 'textarea' });
  try {
    const calls = [];
    assert.equal(await r.run(draft, { headless: runner([answer(75)], calls), usageCapStatus: cap(0) }), 0);
    const field = r.read().fields.find((f) => f.selector === '#why');
    assert.equal(field.source, 'drafted');
    const n = wordCount(field.value);
    assert.ok(n >= 100 && n <= 150, `${n} words`);
    assert.ok(!r.read().unknown.includes(WHY));
    assert.ok(r.read().session.fields.includes(WHY));
    assert.deepEqual(calls, ['write', 'review']);
  } finally {
    r.cleanup();
  }
  const boxed = setup({ selector: '#why', label: WHY, type: 'textarea', maxlength: 600 });
  try {
    const text = answer(58);
    assert.ok(text.length >= 540 && text.length <= 600, `${text.length} chars`);
    assert.equal(await boxed.run(draft, { headless: runner([text], []), usageCapStatus: cap(0) }), 0);
    const value = boxed.read().fields.find((f) => f.selector === '#why').value;
    assert.ok(value.length <= 600, `${value.length} chars`);
  } finally {
    boxed.cleanup();
  }
});

// M-002-S40
// The personal tie is optional (checkAnswer): a student with none on file still gets a why-us draft, built from the
// company fact and a resume contribution, and nothing about a tie is invented.
test('M-002-S40 a why-us with no personal tie on file is drafted without one', async () => {
  const noTie = setup({ selector: '#why', label: WHY, type: 'textarea' }, false);
  try {
    const calls = [];
    const text = `${COMPANY} builds ${FACT}. I would bring the Python scheduling tool work I did for 3 teams to your dispatch team. ${words(80)}.`;
    const tieless = async (opts) => {
      calls.push(opts.step);
      if (opts.step === 'review') return { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' };
      return { text: JSON.stringify({ answers: [{ id: 'q1', text, company_fact: FACT, tie: '' }] }), usage: null, model: 'sonnet' };
    };
    assert.equal(await noTie.run(draft, { headless: tieless, usageCapStatus: cap(0) }), 0, noTie.lines.join('\n'));
    const field = noTie.read().fields.find((f) => f.selector === '#why');
    assert.equal(field.source, 'drafted');
    assert.ok(!noTie.read().unknown.includes(WHY));
    assert.deepEqual(calls, ['write', 'review']);
  } finally {
    noTie.cleanup();
  }
});

test('M-002-S40 error: a flagged draft and a cap with 1 call left each exit 4 with no draft text in the plan', async () => {
  const flagged = setup({ selector: '#why', label: WHY, type: 'textarea' });
  try {
    assert.equal(await flagged.run(draft, { headless: runner(['Too short.', 'Still short.'], []), usageCapStatus: cap(0) }), 4);
    assert.ok(!flagged.text().includes('Too short') && !flagged.text().includes('Still short'));
    assert.ok(flagged.read().unknown.includes(WHY));
    assert.ok(flagged.read().notes.some((n) => n.includes('the draft did not pass the checks')));
  } finally {
    flagged.cleanup();
  }
  const capped = setup({ selector: '#why', label: WHY, type: 'textarea' });
  try {
    const calls = [];
    assert.equal(await capped.run(draft, { headless: runner([answer(75)], calls), usageCapStatus: cap(9) }), 4);
    assert.deepEqual(calls, []);
    assert.ok(capped.read().notes.some((n) => n.includes('usage cap: 1 call(s) left today')));
    assert.ok(capped.lines.at(-1).startsWith('session-fill: held: item 1'));
  } finally {
    capped.cleanup();
  }
});

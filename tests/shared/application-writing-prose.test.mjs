// lib/shared/application-writing.mjs factProblems on ordinary prose and on names that hold a number (review 2026-12-10,
// RS-1 and RS-2). The letter and answer check reads the same words as lib/fact-gate.mjs: "one" with no unit after it,
// the ordinal phrases that say nothing about the candidate ("for the first time"), "double-check" and a month or day
// name are not facts; the company, role and signature named verbatim lend none of their digits or number words. Any
// other number still has to come from a source. Pure functions; fake data only.
//
// Run:  node --test tests/shared/application-writing-prose.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAnswer, checkLetter, factProblems, letterShape } from '../../lib/shared/application-writing.mjs';

const CV = '# Alex Sample\n## Experience\n### Acme Widgets | Jun 2025 - Aug 2025\n- Built a weekly shipment report in Python for 3 teams\n## Skills\nPython, SQL\n';
const ctx = (names = []) => ({ sources: [CV], names: [...names, 'Alex Sample'], vocabulary: ['Python', 'SQL'] });
const numberProblems = (text, c = ctx()) => factProblems(text, c).filter((p) => /^number|^name/.test(p));

test('number words used as words pass: one of, one thing, a sentence-start One', () => {
  assert.deepEqual(numberProblems('It is one of the reasons I applied.'), []);
  assert.deepEqual(numberProblems('One thing I would bring is a careful eye for data.'), []);
  assert.deepEqual(numberProblems('That report is the one I am proudest of.'), []);
});

test('the ordinal and multiplier phrases lib/fact-gate.mjs does not count pass', () => {
  assert.deepEqual(numberProblems('For the first time, I owned a report end to end. At first it was slow.'), []);
  assert.deepEqual(numberProblems('First, I would learn how your team ships.'), []);
  assert.deepEqual(numberProblems('I double-check every query before it runs.'), []);
});

test('a full month or day name passes when cv.md abbreviates it', () => {
  assert.deepEqual(numberProblems('From June to August 2025, I built a weekly shipment report.'), []);
  assert.deepEqual(numberProblems('Every Monday, I sent the report to 3 teams.'), []);
});

test('invented quantities are still caught', () => {
  const flagged = (text) => factProblems(text, ctx()).some((p) => /^number /.test(p));
  assert.ok(flagged('I built the report for one year.'), 'one before a unit is a count');
  assert.ok(flagged('I built two services in Python.'));
  assert.ok(flagged('I cut the report time in half.'));
  assert.ok(flagged('I doubled the report coverage.'));
  assert.ok(flagged('I was the first intern to ship a report.'));
  assert.ok(flagged('I built the report for 12 teams.'));
  assert.ok(factProblems('I worked with Initech on it.', ctx()).some((p) => /name Initech/.test(p)), 'a real name is still a name');
});

const para = (n) => Array.from({ length: n }, () => 'work').join(' ');

for (const [company, role] of [['Two Sigma', 'Software Engineer Intern'], ['3M', 'Data Analyst Intern'], ['23andMe', 'Software Engineer Intern'], ['1Password', 'Software Engineer Intern'], ['Globex', 'Software Engineer Intern, Summer 2027']]) {
  test(`a letter for ${role} at ${company} passes the number check in its mandated opening sentence`, () => {
    const c = { ...ctx([company, role]), company, role };
    const res = checkLetter([`I am applying for the ${role} role at ${company}. ${para(60)}`, `I built a weekly shipment report in Python for 3 teams. ${para(60)}`, para(60)], letterShape({}), c);
    assert.deepEqual(res.hard, []);
  });
}

test('a name with a number lends it to no other sentence', () => {
  const c = ctx(['Two Sigma', 'Software Engineer Intern, Summer 2027']);
  assert.ok(factProblems('I am applying to Two Sigma. I spent two years on reports.', c).some((p) => /number 2 /.test(p)));
  assert.ok(factProblems('I want the Software Engineer Intern, Summer 2027 role. I shipped it in 2027.', c).some((p) => /number 2027/.test(p)));
});

test('an open answer that names the company verbatim passes the number check', () => {
  const need = { id: 'q1', label: 'Anything else?', kind: 'open', shape: { minWords: null, maxWords: 200, minChars: null, maxChars: null } };
  const res = checkAnswer({ text: 'I would bring my Python report work to 1Password and keep learning.' }, need, ctx(['1Password', 'Software Engineer Intern']));
  assert.deepEqual(res.hard, []);
});

// Review probes for lib/shared/locked-facts.mjs checkBullet (number words, multipliers, fractions, ordinals, scope
// words as hyphen-aware phrases, Unicode names) and for the skill-line label lib/shared/bullet-bank.mjs strips before
// it reads skill items (cvVocabulary, and softChecks through its own copy).
//
// Run:  node --test tests/shared/locked-facts-probes.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cvVocabulary } from '../../lib/shared/bullet-bank.mjs';
import { checkBullet } from '../../lib/shared/locked-facts.mjs';
import { softChecks } from '../../lib/shared/resume-checks.mjs';

const VOCAB = ['Python', 'PostgreSQL'];
const problems = (source, rewrite) => checkBullet(source, rewrite, { vocabulary: VOCAB, id: 'b1' }).problems.map((p) => `${p.kind}:${p.value}`);

const CAUGHT = [
  ['a multiplier verb', 'Grew report usage for the support team', 'Doubled report usage for the support team', 'number-added:2x'],
  ['a scale word', 'Answered questions from customers each week', 'Answered questions from hundreds of customers each week', 'number-added:hundred'],
  ['a tens number word', 'Mentored a team of interns', 'Mentored a team of thirty interns', 'number-added:30'],
  ['a fraction', 'Cut report time with a Python pipeline', 'Cut report time in half with a Python pipeline', 'number-added:1/2'],
  ['an ordinal', 'Built an invoice parser in Python', 'Built the first invoice parser in Python', 'number-added:1st'],
  ['co-led raised to led', 'Co-led a migration to PostgreSQL', 'Led a migration to PostgreSQL', 'scope-added:led'],
  ['helped lead raised to lead', 'Helped lead a migration to PostgreSQL', 'Lead a migration to PostgreSQL', 'scope-added:lead'],
  ['a name with a non-ASCII letter', 'Built a wind data dashboard in Python', 'Built a wind data dashboard in Python for Ørsted', 'name-added:Ørsted'],
  ['thirty percent turned into fifty', 'Cut costs by thirty percent', 'Cut costs by fifty percent', 'number-changed:30 -> 50'],
  ['hundreds turned into thousands', 'Served hundreds of users', 'Served thousands of users', 'number-changed:hundred -> thousand'],
  ['a multiplier inside a hyphenated word', 'Checked every report before release', 'Double-checked every report before release', 'number-added:2x'],
];

for (const [what, source, rewrite, expected] of CAUGHT) {
  test(`locked facts catch ${what}`, () => {
    assert.deepEqual(problems(source, rewrite), [expected]);
  });
}

const PASSES = [
  ['led lowered to co-led', 'Led a migration to PostgreSQL', 'Co-led a migration to PostgreSQL'],
  ['the same numbers spelled another way', 'Processed 1,200 rows for three teams', 'Processed 1200 rows for 3 teams'],
];

for (const [what, source, rewrite] of PASSES) {
  test(`locked facts pass ${what}`, () => {
    assert.deepEqual(problems(source, rewrite), []);
  });
}

const CV = (skills) => `# Sam Example\n\nsam@example.com\n\n## Experience\n\n### Example Co\n\n- Built a Python tool\n\n## Skills\n\n${skills}\n`;

for (const [form, line] of [
  ['**Label:**', '- **Languages:** Python, Go'],
  ['**Label**:', '- **Languages**: Python, Go'],
  ['a plain Label:', '- Languages: Python, Go'],
]) {
  test(`a skill line labelled ${form} yields its items without the label`, () => {
    assert.deepEqual(cvVocabulary(CV(line)).sort(), ['Go', 'Python']);
    const note = softChecks(CV(line), '', {}).find((n) => n.startsWith('skills without a bullet'));
    assert.equal(note, 'skills without a bullet: Go');
  });
}

test('a plain line with a colon past the label length keeps its text', () => {
  const long = '- Coursework in distributed systems and compilers and databases: Python';
  assert.ok(cvVocabulary(CV(long)).some((v) => v.startsWith('Coursework')));
});

// Any dash or hyphen code point joins words like '-', and digits are read after NFKC, so the spelling of a hyphen or a
// digit never hides or invents a locked fact.
const DASHED = [
  ['a non-breaking hyphen (U+2011)', 'Co‑led a migration to PostgreSQL'],
  ['an en dash (U+2013)', 'Co–led a migration to PostgreSQL'],
];

for (const [what, rewrite] of DASHED) {
  test(`led lowered to co-led spelled with ${what} passes`, () => {
    assert.deepEqual(problems('Led a migration to PostgreSQL', rewrite), []);
  });
  test(`co-led spelled with ${what} raised to led is caught`, () => {
    assert.deepEqual(problems(rewrite, 'Led a migration to PostgreSQL'), ['scope-added:led']);
  });
}

test('fullwidth digits are the same number as ASCII digits', () => {
  assert.deepEqual(problems('Cut costs by 30% for 4 teams', 'Cut costs by ３０% for ４ teams'), []);
});

test('a fullwidth number that differs from the source is a changed number', () => {
  assert.deepEqual(problems('Cut costs by 30% for 4 teams', 'Cut costs by ４０% for 4 teams'), ['number-changed:30% -> 40%']);
});

// A compound number word reads as one number whatever hyphen joins it.
for (const [what, dash] of [['a hyphen', '-'], ['a non-breaking hyphen (U+2011)', '‑'], ['an en dash (U+2013)', '–']]) {
  test(`thirty${dash}five turned into forty${dash}five is a changed number (${what})`, () => {
    assert.deepEqual(problems(`Mentored thirty${dash}five interns`, `Mentored forty${dash}five interns`), ['number-changed:35 -> 45']);
  });
  test(`thirty${dash}five written as 35 passes (${what})`, () => {
    assert.deepEqual(problems(`Mentored thirty${dash}five interns`, 'Mentored 35 interns'), []);
  });
}

test('adding a compound number word is an added number', () => {
  assert.deepEqual(problems('Mentored interns', 'Mentored twenty-one interns'), ['number-added:21']);
});

// A number word inside a hyphenated word is still a number; a tens-unit compound (twenty-first too) is one number.
const HYPHENATED = [
  ['Led a five-person team', 'Led a six-person team', ['number-changed:5 -> 6']],
  ['Ran a three-week sprint', 'Ran a four-week sprint', ['number-changed:3 -> 4']],
  ['Built one-click deploys', 'Built two-click deploys', ['number-changed:1 -> 2']],
  ['Won first-place at a hackathon', 'Won second-place at a hackathon', ['number-changed:1st -> 2nd']],
  ['Shipped on the twenty-first day', 'Shipped on the thirty-first day', ['number-changed:21st -> 31st']],
  ['Led a five-person team', 'Led a team', ['number-dropped:5']],
];

for (const [source, rewrite, expected] of HYPHENATED) {
  test(`hyphenated number word: "${source}" -> "${rewrite}" is caught`, () => {
    assert.deepEqual(problems(source, rewrite), expected);
  });
}

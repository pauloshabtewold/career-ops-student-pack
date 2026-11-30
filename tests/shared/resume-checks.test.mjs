// lib/shared/resume-checks.mjs: soft notes on a tailored resume (never flags), page fill from a PDF layout and
// SYNTHETIC FIXTURE: invented person, school and employer. Test data only.
// one-or-two-word wrap lines. Inline synthetic cv, posting, layouts and HTML; pure functions only. Fake data only.
// Shape rulings: softChecks returns note strings; each note names the offending item (term, verb, skill, host) or the
// check (number, GPA, Summary, tense). pageFill returns a 0..1 number (or { fill }); shortWrapLines returns the
// listed PDF lines.
//
// Run:  node --test --test-concurrency=1 tests/shared/resume-checks.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FILL_MIN, pageFill, shortWrapLines, softChecks } from '../../lib/shared/resume-checks.mjs';

const SETTINGS = { verb_repeat_max: 2, gpa_min: 3.0, links: ['github.com'] };
const VOCAB = ['Python', 'SQL', 'Flask', 'Kubernetes', 'Rust'];
const POSTING = 'Initrode Labs hires a Software Engineering Intern to build Python and SQL services with Flask.';

// Every check passes: numbers in every bullet, distinct verbs, past tense in the ended role, each skill used in a
// bullet, GPA at the floor, no Summary, the expected link host in the contact line, every posting term present.
const CLEAN = `# Alex Sample
alex.sample@example.com | github.com/alex-sample-example

## Education

### Example State University \u2014 Springfield
**B.S. Computer Science**
Aug 2022 - May 2026
GPA: 3.6

## Experience

### Acme Widgets \u2014 Springfield
**Software Engineering Intern**
Jun 2025 - Aug 2025
- Built a Flask service that served catalog data to 3 internal teams
- Wrote 40 SQL queries for the weekly sales report
- Automated 12 Python jobs that refreshed the catalog nightly

## Skills
Python, SQL, Flask
`;

const notesFor = (cv, posting = POSTING, settings = SETTINGS) => softChecks(cv, posting, settings, { vocabulary: VOCAB });
const has = (notes, re) => notes.some((n) => re.test(String(n)));

test('softChecks gives no note on a clean resume', () => {
  assert.deepEqual(notesFor(CLEAN), []);
});

test('keyword coverage: a vocabulary term the posting names and the resume lacks is noted', () => {
  const notes = notesFor(CLEAN, `${POSTING} Kubernetes experience is a plus.`);
  assert.ok(has(notes, /Kubernetes/), JSON.stringify(notes));
});

test('verb repetition above verb_repeat_max is noted naming the verb', () => {
  const cv = CLEAN.replace('- Wrote 40 SQL queries', '- Built 40 SQL queries').replace('- Automated 12 Python jobs', '- Built 12 Python jobs');
  const notes = notesFor(cv);
  assert.ok(has(notes, /\bBuilt\b/), JSON.stringify(notes));
});

test('tense: an ended role bullet that starts with an -ing verb is noted', () => {
  const cv = CLEAN.replace('- Wrote 40 SQL queries', '- Writing 40 SQL queries');
  const notes = notesFor(cv);
  assert.ok(has(notes, /tense|Writing/i), JSON.stringify(notes));
  assert.deepEqual(notesFor(CLEAN), [], 'past tense gives no note');
});

test('a skill item no bullet mentions is noted', () => {
  const notes = notesFor(CLEAN.replace('Python, SQL, Flask\n', 'Python, SQL, Flask, Rust\n'));
  assert.ok(has(notes, /\bRust\b/), JSON.stringify(notes));
});

test('a bullet with no number is noted', () => {
  const notes = notesFor(CLEAN.replace('- Wrote 40 SQL queries for the weekly sales report', '- Wrote SQL queries for the weekly sales report'));
  assert.ok(has(notes, /number/i), JSON.stringify(notes));
});

test('a GPA shown below gpa_min is noted and one at the floor is not', () => {
  assert.ok(has(notesFor(CLEAN.replace('GPA: 3.6', 'GPA: 2.8')), /GPA/), 'GPA 2.8 noted');
  assert.ok(!has(notesFor(CLEAN.replace('GPA: 3.6', 'GPA: 3.0')), /GPA/), 'GPA 3.0 not noted');
});

test('a Summary section is noted', () => {
  const cv = CLEAN.replace('## Education', '## Summary\nMotivated engineer who likes catalog data.\n\n## Education');
  assert.ok(has(notesFor(cv), /Summary/), JSON.stringify(notesFor(cv)));
});

test('an expected link host missing from the contact lines is noted naming the host', () => {
  const cv = CLEAN.replace('alex.sample@example.com | github.com/alex-sample-example', 'alex.sample@example.com');
  assert.ok(has(notesFor(cv), /github\.com/), JSON.stringify(notesFor(cv)));
});

// Letter-size page (612 x 792 pt), y measured from the bottom, the first line at the top of the text box.
const layout = (bottomFraction) => {
  const height = 792;
  const top = height - 12;
  const bottom = height * (1 - bottomFraction);
  const items = Array.from({ length: 20 }, (_, i) => ({ str: `Line ${i + 1} of the synthetic resume`, x: 54, y: top - ((top - bottom) * i) / 19, h: 12 }));
  return { pages: [{ width: 612, height, items }] };
};
const fillOf = (r) => (typeof r === 'number' ? r : r?.fill);

test('pageFill reads about 0.95 on a full page and about 0.70 on a short one, against FILL_MIN 0.90', () => {
  assert.equal(FILL_MIN, 0.9);
  const full = fillOf(pageFill(layout(0.95)));
  const short = fillOf(pageFill(layout(0.70)));
  assert.equal(typeof full, 'number');
  assert.ok(Math.abs(full - 0.95) <= 0.05 && full >= FILL_MIN, `full page fill ${full}`);
  assert.ok(Math.abs(short - 0.70) <= 0.05 && short < FILL_MIN, `short page fill ${short}`);
});

test('shortWrapLines lists a one-word line that continues a source block and ignores a real one-word bullet', () => {
  const html = '<html><body><ul><li>Built a Flask service that served catalog data to 3 internal teams</li><li>Python</li></ul></body></html>';
  const wrapped = 'Built a Flask service that served catalog data to 3 internal\nteams\nPython\n';
  const found = shortWrapLines(wrapped, html);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.ok(JSON.stringify(found).includes('teams'), JSON.stringify(found));
  assert.deepEqual([...shortWrapLines('Built a Flask service that served catalog data to 3 internal teams\nPython\n', html)], []);
});

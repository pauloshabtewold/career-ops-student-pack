// SYNTHETIC FIXTURE data only: invented people, schools and employers.
// lib/shared/fill-check.mjs: the bullet bank fill check. A short page yields targeted questions (facts the user is asked
// for, never invented), a near-empty bank yields the guided intake, and user-named courses can fill the gap.
//
// Run:  node --test --test-concurrency=1 tests/shared/fill-check.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bankFromCv } from '../../lib/shared/bullet-bank.mjs';
import { FILL_TARGET, INTAKE_MIN_BULLETS, addCoursework, fillCheck, fillQuestions, insertCoursework, intakeQuestions, missingBullets, userCoursework } from '../../lib/shared/fill-check.mjs';

const TODAY = '2026-12-03';
const CV = [
  '# Riley Sample',
  '',
  'riley.sample@example.edu',
  '',
  '## Education',
  '',
  '### Example State University',
  '**B.S. Computer Science**',
  'Sep 2024 - May 2028',
  '',
  '## Skills',
  '- **Languages:** Python, SQL, Docker',
  '',
  '## Experience',
  '',
  '### Example Labs',
  '**Software Intern**',
  'Jun 2025 - Aug 2025',
  '- Built a Python service that cut load time by 30%.',
  '- Wrote SQL reports for the support team.',
  '',
  '## Projects',
  '',
  '### Trail App',
  '- Built a map app for 40 hikers.',
  '- Wrote the setup guide.',
  '',
].join('\n');

test('missingBullets: 0 at or above the target, at least 1 below it, more for a shorter page', () => {
  assert.equal(missingBullets(FILL_TARGET), 0);
  assert.equal(missingBullets(null), 0);
  assert.ok(missingBullets(0.89) >= 1);
  assert.ok(missingBullets(0.5) > missingBullets(0.8));
});

test('fillCheck: a full page is ok and asks nothing; no reading is unmeasured', () => {
  const bank = bankFromCv(CV);
  assert.deepEqual(fillCheck({ fill: 0.95, pages: 1, cvText: CV, bank }).questions, []);
  assert.equal(fillCheck({ fill: 0.95, pages: 1, cvText: CV, bank }).status, 'ok');
  assert.equal(fillCheck({ fill: null, cvText: CV, bank }).status, 'unmeasured');
});

test('fillCheck: a short page asks targeted questions about thin entries, numberless bullets and unused skills', () => {
  const bank = bankFromCv(CV);
  const r = fillCheck({ fill: 0.62, pages: 1, cvText: CV, bank });
  assert.equal(r.status, 'short');
  assert.ok(r.missing >= 3, String(r.missing));
  assert.ok(r.questions.length >= 3 && r.questions.length <= 8, JSON.stringify(r.questions));
  assert.ok(r.questions.some((q) => q.startsWith('Example Labs: 2 bullets')), JSON.stringify(r.questions));
  assert.ok(r.questions.some((q) => q.includes('"Wrote SQL reports for the support team." has no number')));
  assert.ok(r.questions.some((q) => q.startsWith('Skills lists Docker')));
  assert.ok(r.questions.some((q) => q.includes('coursework')), 'no coursework line and none named: ask for it');
  for (const q of r.questions) assert.match(q, /\?/, `every item is a question: ${q}`);
});

test('fillCheck: a near-empty bank gets the guided intake, one question per resume step', () => {
  const thin = ['# Sam Example', '', '## Education', '', 'Example College, B.A. Economics, May 2027', '', '## Experience', '', '- Example Cafe, barista: served customers.', ''].join('\n');
  const bank = bankFromCv(thin);
  assert.ok(bank.bullets.length < INTAKE_MIN_BULLETS);
  const r = fillCheck({ fill: 0.4, pages: 1, cvText: thin, bank });
  assert.equal(r.status, 'intake');
  assert.deepEqual(r.questions, intakeQuestions(thin));
  assert.match(r.questions[0], /^Education: which 4-6 courses/);
  assert.ok(r.questions.some((q) => q.startsWith('Projects: 1-3 class')), JSON.stringify(r.questions));
});

test('coursework: only courses the user named fill the gap, as one Relevant Coursework line under Education', () => {
  const bank0 = bankFromCv(CV);
  assert.equal(fillCheck({ fill: 0.7, pages: 1, cvText: CV, bank: bank0 }).coursework, null, 'no named course: nothing is added');
  const { bank, added } = addCoursework(bank0, 'Data Structures, Databases; data structures', { today: TODAY });
  assert.deepEqual(added, ['Data Structures', 'Databases']);
  assert.deepEqual(userCoursework(bank), ['Data Structures', 'Databases']);
  assert.deepEqual(bank.coursework[0].source, { kind: 'user', date: TODAY });
  const r = fillCheck({ fill: 0.7, pages: 1, cvText: CV, bank });
  assert.deepEqual(r.coursework.courses, ['Data Structures', 'Databases']);
  const lines = r.coursework.text.split('\n');
  assert.equal(lines[lines.indexOf('Sep 2024 - May 2028') + 1], '- Relevant Coursework: Data Structures, Databases');
  assert.ok(!r.questions.some((q) => q.includes('coursework')), 'named courses: no coursework question');
  assert.equal(insertCoursework(r.coursework.text, ['Other']), r.coursework.text, 'a second line is never added');
  assert.equal(insertCoursework('# X\n\n## Skills\n- A\n', ['Algebra']), '# X\n\n## Skills\n- A\n', 'no Education section: unchanged');
});

test('fillQuestions: capped at n and never repeats a question', () => {
  const qs = fillQuestions(CV, bankFromCv(CV), 2);
  assert.equal(qs.length, 2);
  assert.equal(new Set(fillQuestions(CV, bankFromCv(CV))).size, fillQuestions(CV, bankFromCv(CV)).length);
});

test('fillQuestions: bullets the user added to the bank count, so an entry and a skill they cover are not asked about again', () => {
  const bank = bankFromCv(CV);
  const cvBullet = bank.bullets.find((b) => b.text.startsWith('Wrote SQL reports'));
  const before = fillQuestions(CV, bank);
  assert.ok(before.some((q) => q.startsWith(`${cvBullet.entry}: 2 bullets`)), before.join('\n'));
  assert.ok(before.some((q) => q.startsWith('Skills lists Docker')), before.join('\n'));
  const user = (id, text) => ({ id, text, entry: cvBullet.entry, section: cvBullet.section, status: 'active', source: { kind: 'user', date: TODAY } });
  bank.bullets.push(user('u1', 'Packaged the service in Docker for the team.'), user('u2', 'Paired with support on 12 bug reports.'));
  const after = fillQuestions(CV, bank);
  assert.ok(!after.some((q) => q.startsWith(`${cvBullet.entry}:`) && q.includes('What else did you do')), after.join('\n'));
  assert.ok(!after.some((q) => q.startsWith('Skills lists Docker')), after.join('\n'));
});

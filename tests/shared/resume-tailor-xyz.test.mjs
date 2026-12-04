// XYZ wording rules in tailorPrompt and the per-posting skill order from orderSkills.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderSkills, tailorPrompt } from '../../lib/shared/resume-tailor.mjs';

const BULLETS = [{ id: 'b1', entry: 'Acme | Intern', text: 'Cut build time 30% by caching Docker layers' }];
const CV = [
  '# Alex Doe',
  '## Experience',
  '### Acme | Intern | 2024',
  '- Cut build time 30% by caching Docker layers',
  '## Technical Skills',
  '- **Languages:** JavaScript, C++, Python, Java',
  '- **Tools:** Git, Docker, Bash/Shell, CI/CD',
  'Frameworks: React, Flask, Node.js',
  '## Projects',
  '### Widget | React, Flask',
  '- Built a widget',
].join('\n');

const skillLines = (cv) => cv.split('\n').slice(5, 8);

test('tailorPrompt asks for X-Y-Z bullets with only the bullet\'s own numbers and the posting\'s words for shown skills', () => {
  const p = tailorPrompt({ bullets: BULLETS, posting: 'We want automated testing.', settings: { max_drops: 2 } });
  assert.match(p, /X-Y-Z/);
  assert.match(p, /number already in that bullet/);
  assert.match(p, /never with an invented or estimated number/);
  assert.match(p, /posting's own words/);
  assert.match(p, /Never add a skill, tool or practice the bullet does not show/);
  assert.match(p, /Leave out at most 2 bullets/);
});

test('tailorPrompt with max_drops 0 asks to keep every bullet', () => {
  const p = tailorPrompt({ bullets: BULLETS, posting: 'x', settings: { max_drops: 0 } });
  assert.match(p, /Keep every bullet: return every id\./);
  assert.doesNotMatch(p, /Leave out at most/);
});

test('orderSkills moves the items each posting names to the front, so two postings give two orders (ties keep cv order)', () => {
  const backend = orderSkills(CV, 'Backend role: Python and Java services, Flask APIs, Docker, CI/CD pipelines.');
  const frontend = orderSkills(CV, 'Frontend role: JavaScript, React and Node.js, version control with Git.');
  assert.deepEqual(skillLines(backend), [
    '- **Languages:** Python, Java, JavaScript, C++',
    '- **Tools:** Docker, CI/CD, Git, Bash/Shell',
    'Frameworks: Flask, React, Node.js',
  ]);
  assert.deepEqual(skillLines(frontend), [
    'Frameworks: React, Node.js, Flask',
    '- **Languages:** JavaScript, C++, Python, Java',
    '- **Tools:** Git, Docker, Bash/Shell, CI/CD',
  ]);
  assert.notDeepEqual(skillLines(backend), skillLines(frontend));
});

test('orderSkills only reorders: same items, other sections untouched, no posting means no change', () => {
  const out = orderSkills(CV, 'Shell scripting and Java.');
  const sorted = (cv) => skillLines(cv).flatMap((l) => l.replace(/^.*?:\**\s*/, '').split(/,\s*/)).sort();
  assert.deepEqual(sorted(out), sorted(CV));
  assert.equal(out.split('\n').filter((l, i) => i < 5 || i > 7).join('\n'), CV.split('\n').filter((l, i) => i < 5 || i > 7).join('\n'));
  assert.match(out, /Tools:\*\* Bash\/Shell, Git/, 'a slash item counts when one part is named');
  assert.match(out, /Languages:\*\* Java, JavaScript/, 'Java never matches inside JavaScript');
  assert.equal(orderSkills(CV, ''), CV);
  assert.equal(orderSkills(CV, undefined), CV);
});

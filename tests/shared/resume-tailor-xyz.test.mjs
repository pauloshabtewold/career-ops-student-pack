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
  const p = tailorPrompt({ bullets: BULLETS, posting: 'We want automated testing.', settings: {} });
  assert.match(p, /X-Y-Z/);
  assert.match(p, /number already in that bullet/);
  assert.match(p, /never with an invented or estimated number/);
  assert.match(p, /posting's own words/);
  assert.match(p, /Never add a skill, tool or practice the bullet does not show/);
  assert.match(p, /Rank every bullet by how much it helps for this posting, most important first, and return every id/);
});

test('tailorPrompt never asks the model to leave bullets out, whatever max_drops says', () => {
  for (const max_drops of [0, 2, 6]) {
    const p = tailorPrompt({ bullets: BULLETS, posting: 'x', settings: { max_drops } });
    assert.match(p, /return every id/);
    assert.doesNotMatch(p, /Leave out|leave out|Keep every bullet/);
  }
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

test('orderSkills keeps CRLF line endings and any label before the first colon in place', () => {
  const crlf = CV.replace(/\n/g, '\r\n');
  const out = orderSkills(crlf, 'Docker and Python.');
  assert.ok(out.split('\n').slice(0, -1).every((l) => l.endsWith('\r')), 'every line keeps its CR');
  assert.ok(out.includes('- **Languages:** Python, JavaScript, C++, Java\r'));
  const odd = ['## Skills', 'Front-end: React, Vue', 'Cloud (AWS): S3, EC2', 'languages: Ruby, Go', '**Web3 Tools**: Hardhat, Foundry'].join('\n');
  assert.equal(orderSkills(odd, 'Vue, EC2, Go and Foundry.'), ['## Skills', 'Front-end: Vue, React', 'Cloud (AWS): EC2, S3', 'languages: Go, Ruby', '**Web3 Tools**: Foundry, Hardhat'].join('\n'));
});

test('orderSkills keeps a bracketed list as one item, leaves a non-list line alone and matches short terms by case', () => {
  const cv = ['## Skills', 'Cloud (AWS, GCP, Azure), Python', 'Notes (draft, Linux', 'Go, Rust, C, Java'].join('\n');
  const out = orderSkills(cv, 'Python on GCP; Linux; let us go to the C-suite with Java.').split('\n');
  assert.ok(out.includes('Java, Go, Rust, C'), 'lowercase "go" and "C-suite" do not name Go or C');
  assert.ok(out.includes('Python, Cloud (AWS, GCP, Azure)'), 'the bracketed item moves whole, never split at its commas');
  assert.ok(out.includes('Notes (draft, Linux'), 'unbalanced brackets: left as written');
});

test('orderSkills does not move an indented sub-line above its parent', () => {
  const cv = ['## Skills', '- Languages: Java, Python', '  - Testing: pytest, Jenkins, Docker'].join('\n');
  const out = orderSkills(cv, 'pytest, Jenkins and Docker.').split('\n');
  assert.equal(out[1], '- Languages: Java, Python');
  assert.equal(out[2], '  - Testing: pytest, Jenkins, Docker');
});

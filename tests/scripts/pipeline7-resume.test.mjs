// Pipeline 7 pack resume: the letter PDF header from the student profile, the letter's own call and repair call, the
// project reorder, Skills second for the software preset, the keyword gap note and a failing letter left unattached.
// The PDF step is a stub runner (no browser); model calls are a stub headless. SYNTHETIC FIXTURE: invented person.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_ORDER, SKILLS_SECOND_ORDER, buildResume, letterHeader, renderLetter, resumeOrder } from '../../scripts/build-resume.mjs';
import { writeCover } from '../../scripts/cover.mjs';
import { requirementTerms } from '../../lib/fact-gate.mjs';
import { bankFromCv } from '../../lib/shared/bullet-bank.mjs';
import { orderAndDrop } from '../../lib/shared/resume-tailor.mjs';
import { softChecks } from '../../lib/shared/resume-checks.mjs';

const CV = `# Jordan Testwell

jordan.testwell@example.com | 555-0100

## Education

B.S. Computer Science, Example State University, May 2027

## Experience

### Example Robotics \u2014 Springfield
**Software Engineering Intern**
Jun 2025 - Aug 2025
- Built a Python scheduling tool used by 3 teams

## Projects

- **Widget Tracker** (React)
  - Built a React dashboard that tracks inventory across 4 warehouses

- **Route Planner** (Python)
  - Wrote a Python route planner for campus deliveries

## Skills

Python, SQL, React
`;

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'p7-resume-'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\npresets:\n  - software-cs\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n  phone: "555-0100"\n  github: "github.com/jordan-testwell-example"\n');
  writeFileSync(join(root, 'cv.md'), CV);
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('M-008-AC1 build-resume --letter renders the profile header, date, greeting and sign-off around the body', () => {
  const s = scratch();
  try {
    const letter = join(s.root, 'letter.txt');
    writeFileSync(letter, 'First paragraph of the letter.\n\nSecond paragraph of the letter.\n');
    const header = letterHeader(s.root, { config: { timezone: 'America/Chicago' }, today: '2026-12-15' });
    assert.deepEqual(header, { name: 'Jordan Testwell', email: 'jordan.testwell@example.com', phone: '555-0100', links: ['github.com/jordan-testwell-example'], date: 'December 15, 2026' });
    const pdf = join(s.root, 'out', 'cover_letter.pdf');
    const runner = (cmd, args) => (writeFileSync(args[2], '%PDF-1.4\n%%EOF\n'), { code: 0, stdout: '', stderr: '' });
    const res = renderLetter({ root: s.root, letter, pdf, runner, header, env: {} });
    assert.equal(res.code, 0, res.error);
    const html = readFileSync(pdf.replace(/\.pdf$/, '.html'), 'utf8');
    const order = ['>Jordan Testwell<', 'jordan.testwell@example.com | 555-0100 | github.com/jordan-testwell-example', 'December 15, 2026', 'Dear Hiring Team,', 'First paragraph of the letter.', 'Sincerely,'];
    for (let i = 1; i < order.length; i += 1) assert.ok(html.indexOf(order[i - 1]) < html.indexOf(order[i]), `${order[i - 1]} before ${order[i]}`);
    // Without a passed header the profile is read from config/profile.yml.
    renderLetter({ root: s.root, letter, pdf, runner, config: { timezone: 'America/Chicago' }, env: {} });
    assert.match(readFileSync(pdf.replace(/\.pdf$/, '.html'), 'utf8'), /<p class="name">Jordan Testwell<\/p>/);
  } finally {
    s.cleanup();
  }
});

// A body-only letter of 3 paragraphs and about 200 words naming the company once and stating only cv facts.
const FILL = ['and', 'the', 'work', 'team', 'with', 'every', 'day', 'so', 'that', 'it', 'helps', 'people', 'plan', 'better', 'routes', 'for', 'each', 'week'];
const words = (n) => Array.from({ length: n }, (_, i) => FILL[i % FILL.length]).join(' ');
const GOOD = [
  `I am applying for the Software Engineering Intern role at Globex Logistics. Your team writes Python services for real dispatch work, and I want to help. ${words(47)}.`,
  `In my internship I built a Python scheduling tool used by 3 teams. ${words(55)}.`,
  `I would bring that same care to your dispatch team and to each report it needs. ${words(54)}.`,
];
const POSTING = 'Globex Logistics builds route planning software used by delivery fleets. Interns write Python services.';
const reply = (paragraphs) => JSON.stringify({ letter: paragraphs });

test('M-008-AC2 the pack letter is written in its own call with its own repair call', async () => {
  const s = scratch();
  try {
    const prompts = [];
    const replies = [reply(['Too short.']), reply(GOOD)];
    const headless = async (o) => (prompts.push(o), { text: replies.shift() });
    const res = await writeCover({ cv: CV, posting: POSTING, answers: {}, company: 'Globex Logistics', role: 'Software Engineering Intern', dataDir: join(s.root, 'data'), date: '2026-12-15', headless });
    assert.equal(res.calls, 2, 'one letter call and one repair call');
    assert.ok(prompts.every((p) => p.step === 'cover'), 'both calls are the letter step');
    assert.match(prompts[0].prompt, /\{"letter": \[/);
    assert.doesNotMatch(prompts[0].prompt, /"answers"/, 'the first call is letter-only');
    assert.equal(res.ok, true, JSON.stringify(res.flags));
  } finally {
    s.cleanup();
  }
});

test('M-008-AC6 a letter that fails its gate after the repair is not attached', async () => {
  const s = scratch();
  try {
    const headless = async () => ({ text: reply(['Too short.']) });
    const dataDir = join(s.root, 'data');
    const res = await writeCover({ cv: CV, posting: POSTING, answers: {}, company: 'Globex Logistics', role: 'Software Engineering Intern', dataDir, date: '2026-12-15', headless });
    assert.equal(res.ok, false);
    assert.equal(res.path, null);
    assert.equal(res.calls, 2);
    assert.ok(res.flags.length > 0);
    assert.equal(existsSync(join(dataDir, 'packages')), false, 'no letter file written');
  } finally {
    s.cleanup();
  }
});

const bank = () => bankFromCv(CV).bullets;
const idOf = (text) => bank().find((b) => b.text === text).id;
const entryOrder = (text) => text.split('\n').filter((l) => /^- \*\*/.test(l)).map((l) => l.replace(/^- \*\*([^*]+)\*\*.*/, '$1'));

test('M-008-AC3 pack tailoring moves the most relevant project first', () => {
  const ranked = [idOf('Wrote a Python route planner for campus deliveries'), idOf('Built a Python scheduling tool used by 3 teams')];
  assert.deepEqual(entryOrder(orderAndDrop(CV, ranked, { moveProjects: true })), ['Route Planner', 'Widget Tracker']);
  const fillPlan = readFileSync(new URL('../../scripts/fill-plan.mjs', import.meta.url), 'utf8');
  assert.match(fillPlan, /orderAndDrop\(.*moveProjects: true/, 'the pack tailoring passes moveProjects');
});

test('M-008-AC7 a resume with one project entry or no Projects section keeps its section and entry order', () => {
  const one = CV.replace(/\n- \*\*Route Planner\*\* \(Python\)\n {2}- Wrote a Python route planner for campus deliveries\n/, '');
  const ids = bankFromCv(one).bullets.map((b) => b.id).reverse();
  assert.equal(orderAndDrop(one, ids, { moveProjects: true }), orderAndDrop(one, ids));
  const none = one.replace(/## Projects[\s\S]*?(?=## Skills)/, '');
  const noneIds = bankFromCv(none).bullets.map((b) => b.id);
  assert.equal(orderAndDrop(none, noneIds, { moveProjects: true }), orderAndDrop(none, noneIds));
});

const sectionsOf = (html) => [...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1].trim());

test('M-008-AC4 the software preset renders Skills second after Education; another preset keeps its order', () => {
  const s = scratch();
  try {
    assert.deepEqual(resumeOrder({ presets: ['software-cs'] }), SKILLS_SECOND_ORDER);
    assert.deepEqual(resumeOrder({ presets: ['accounting'] }), DEFAULT_ORDER);
    const sw = buildResume({ root: s.root, cvFile: join(s.root, 'cv.md'), outDir: join(s.root, 'sw'), htmlOnly: true, config: { presets: ['software-cs'] } });
    const acc = buildResume({ root: s.root, cvFile: join(s.root, 'cv.md'), outDir: join(s.root, 'acc'), htmlOnly: true, config: { presets: ['accounting'] } });
    const swOrder = sectionsOf(readFileSync(sw.html, 'utf8')).map((h) => h.toLowerCase());
    const accOrder = sectionsOf(readFileSync(acc.html, 'utf8')).map((h) => h.toLowerCase());
    assert.deepEqual(swOrder.slice(0, 2), ['education', 'skills'], swOrder.join(','));
    assert.deepEqual(accOrder, ['education', 'experience', 'projects', 'skills'], accOrder.join(','));
  } finally {
    s.cleanup();
  }
});

test('M-008-AC5 the keyword gap note (softChecks with requirementTerms, as fill-plan calls it) lists posting terms missing from cv.md as "add to cv.md if true"', () => {
  const posting = 'Requirements:\n- Experience with Go and Kafka\n- Familiarity with AWS\n- Python';
  const terms = requirementTerms(posting);
  assert.ok(terms.some((t) => /kafka/i.test(t)), terms.join(', '));
  const gap = (job) => softChecks(CV, job, {}, { postingTerms: requirementTerms(job) }).filter((n) => n.startsWith('posting asks for '));
  const notes = gap(posting);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^posting asks for .*Kafka.*; add to cv\.md if true$/);
  assert.doesNotMatch(notes[0], /Python/);
  assert.deepEqual(gap('Requirements:\n- Python and SQL'), []);
});

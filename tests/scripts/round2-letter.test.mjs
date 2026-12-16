// Round 2 (cover letter): the letter's proof is the job's top 3 ranked tailored bullets, paragraph 1 may carry the one
// checked why-us company fact (and no other paragraph may), and a letter that fails for an optional cover slot leaves
// the slot empty with a note instead of flagging the job. Fakes only: no agent or browser runs. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkLetter, letterShape, writingSection } from '../../lib/shared/application-writing.mjs';
import { letterFact, withoutLetterFact } from '../../scripts/cover.mjs';
import { fillPlans, formNeeds, topFacts, whyUsFact } from '../../scripts/fill-plan.mjs';
import { readBatch, listBatches } from '../../lib/batch-file.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';
import { echoReply, fakeLetterPdf } from '../helpers/tailor-stubs.mjs';

const FACT = 'builds scheduling software for 40 regional hospitals';
const P1 = `I am applying for the Software Engineering Intern role at Example Robotics. Your team ${FACT}, and that work interests me.`;
const P2 = 'I built a Python scheduling tool during my internship.';
const P3 = 'I would welcome the chance to talk.';
const ctx = { sources: ['- built a Python scheduling tool'], names: ['Example Robotics', 'Software Engineering Intern'], company: 'Example Robotics', role: 'Software Engineering Intern', vocabulary: ['Python'] };
const shape = { ...letterShape(), minWords: null, maxWords: null };

test('checkLetter accepts the checked company fact in paragraph 1 only', () => {
  assert.deepEqual(checkLetter([P1, P2, P3], shape, { ...ctx, companyFact: FACT }).hard, []);
  assert.ok(checkLetter([P1, P2, P3], shape, ctx).hard.some((p) => /number 40 is in no source/.test(p)), 'without the fact the number is unbacked');
  const moved = checkLetter([`I am applying for the Software Engineering Intern role at Example Robotics.`, `${P2} Your team ${FACT}.`, P3], shape, { ...ctx, companyFact: FACT });
  assert.ok(moved.hard.some((p) => /number 40 is in no source/.test(p)), moved.hard.join('\n'));
});

test('the letter prompt names the company fact for paragraph 1; a fact naming the company is left out', () => {
  const { extra } = writingSection({ letter: letterShape(), company: 'Example Robotics', role: 'Intern', companyFact: FACT });
  assert.ok(extra.some((l) => l.includes(JSON.stringify(FACT)) && /paragraph 1/.test(l)));
  assert.ok(!writingSection({ letter: letterShape(), company: 'Example Robotics', role: 'Intern' }).extra.some((l) => /copied from the posting:/.test(l)));
  assert.equal(letterFact(FACT, 'Example Robotics'), FACT);
  assert.equal(letterFact('Example Robotics builds tools for hospitals', 'Example Robotics'), '');
  assert.equal(withoutLetterFact(`Your team ${FACT}.`, FACT).includes('40'), false);
});

test('topFacts and whyUsFact pick the top 3 ranked tailored bullets and the first checked why-us fact', () => {
  const bank = new Map([['a', { text: 'A src' }], ['b', { text: 'B src' }], ['c', { text: 'C src' }], ['d', { text: 'D src' }]]);
  assert.deepEqual(topFacts(['d', 'a', 'b', 'c'], new Map([['a', 'A new']]), bank, ['b']), ['D src', 'A new', 'C src']);
  assert.equal(whyUsFact(new Map([['q1', { company_fact: FACT, tie: '' }]])), FACT);
  assert.equal(whyUsFact(new Map()), '');
});

test('formNeeds marks the cover slot required only when a cover field is', () => {
  const opt = formNeeds([{ label: 'Cover Letter', slot: 'cover' }]);
  assert.equal(opt.coverRequired, false);
  assert.equal(formNeeds([{ label: 'Cover Letter', slot: 'cover', required: true }]).coverRequired, true);
});

const CV = '# Jordan Testwell\n\njordan.testwell@example.com | 555-0100\n\n## Education\nB.S. Computer Science, Example State University, May 2027\n\n## Experience\n- Software Intern, Example Robotics, Jun 2025 - Aug 2025: built a Python scheduling tool\n\n## Projects\n- Fake budgeting app in SQL\n\n## Skills\nPython, SQL\n';
const fields = (coverRequired) => [
  { label: 'First Name', name: 'first_name', type: 'text', required: true },
  { label: 'Email', name: 'email', type: 'email', required: true },
  { label: 'Resume/CV', name: 'resume', type: 'file', required: true },
  { label: 'Cover Letter', name: 'cover_letter', type: 'file', required: coverRequired },
];

async function runOne(coverRequired) {
  const root = mkdtempSync(join(tmpdir(), 'pack-r2-letter-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  writeFileSync(join(root, 'cv.md'), CV);
  const covers = [];
  const deps = {
    fieldsFor: () => fields(coverRequired),
    headless: async (opts) => (opts.step === 'tailor-resume' ? { text: echoReply(opts.prompt), usage: null, model: 'sonnet' } : opts.step === 'review' ? { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' } : { text: '', usage: null, model: 'sonnet' }),
    writeCover: async (opts) => {
      covers.push(opts);
      return { path: null, flags: ['letter: 3 paragraphs, not 2'] };
    },
    buildResume: async (opts) => {
      mkdirSync(opts.outDir, { recursive: true });
      const html = join(opts.outDir, 'resume.html');
      const pdf = join(opts.outDir, 'resume.pdf');
      writeFileSync(html, '<html><body><h1>Jordan Testwell</h1></body></html>');
      writeFileSync(pdf, '%PDF-1.4\n%%EOF\n');
      return { code: 0, html, pdf };
    },
    atsCheck: async () => ({ ok: true, problems: [] }),
    renderLetter: fakeLetterPdf,
  };
  const row = { url: 'https://boards.greenhouse.io/examplerobotics/jobs/7001', company: 'Example Robotics', role: 'Software Engineering Intern', score: 3.6, track: 'swe-intern', jobText: 'Example Robotics is hiring a Software Engineering Intern. You will build Python tools and write SQL.' };
  const res = await fillPlans({ paths: { root, dataDir, packRoot: PACK_ROOT }, rows: [row], today: '2026-11-03', deps, say: () => {} });
  return { root, dataDir, res, covers };
}

test('a letter that fails for an optional cover slot is a note and the job stays batch-ready; a required one flags it', async () => {
  const opt = await runOne(false);
  try {
    assert.equal(opt.res.ids.length, 1, 'the job is batched');
    const plan = JSON.parse(readFileSync(readBatch(opt.dataDir, opt.res.ids[0]).items[0].plan, 'utf8'));
    assert.ok((plan.notes ?? []).some((n) => /cover letter left out \(the cover slot is optional\)/.test(n)), JSON.stringify(plan.notes));
    assert.equal(plan.cover ?? null, null);
    assert.ok(Array.isArray(opt.covers[0].facts) && opt.covers[0].facts.length >= 1 && opt.covers[0].facts.length <= 3, JSON.stringify(opt.covers[0].facts));
  } finally {
    rmSync(opt.root, { recursive: true, force: true });
  }
  const req = await runOne(true);
  try {
    const ids = listBatches(req.dataDir);
    assert.ok(ids.every((id) => (readBatch(req.dataDir, id).items ?? []).length === 0), 'a required slot keeps the job out of the ready items');
    assert.ok(ids.some((id) => JSON.stringify(readBatch(req.dataDir, id)).includes('3 paragraphs, not 2')), 'the letter fault is listed');
  } finally {
    rmSync(req.root, { recursive: true, force: true });
  }
});

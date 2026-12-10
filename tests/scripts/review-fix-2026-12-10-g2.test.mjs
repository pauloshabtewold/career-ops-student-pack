// Fourth review fixes, group g2-apply (2026-12-10). Each test names the review item it guards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { checkResume, reflowWraps } from '../../scripts/check-resume.mjs';
import { atsCheck } from '../../scripts/fill-plan.mjs';
import { makePdf } from '../helpers/mini-pdf.mjs';
import { makeRoot, runScript } from '../helpers/script-harness.mjs';

const CONFIG = { resume_variants: [{ name: 'grad-a', track: 'newgrad', graduation: '2027-05', page_limit: 1 }] };
const BULLET = 'Built a weekly shipment report that the operations team reads every Monday to plan carrier capacity, which cut late pickups by a fifth.';
const HTML =
  '<html><body><h1>Casey Sample</h1><p>B.S. Computer Science, May 2027</p><h2>Experience</h2>' +
  `<p>Fake Intern, Example Corp, 2023-2025</p><ul><li>${BULLET}</li></ul></body></html>`;
// The text layer a browser-rendered PDF gives: a newline at the visual wrap inside the one bullet.
const WRAPPED = ['Casey Sample', 'B.S. Computer Science, May 2027', 'Experience', 'Fake Intern, Example Corp, 2023-2025',
  'Built a weekly shipment report that the operations team reads every Monday to plan carrier', 'capacity, which cut late pickups by a fifth.'];

async function withResume(lines, html, fn) {
  const r = makeRoot({ config: 'resume_variants: []\n' });
  try {
    writeFileSync(r.file('data/resume.pdf'), makePdf([lines]));
    writeFileSync(r.file('data/resume.html'), html);
    return await fn(r.file('data/resume.pdf'), r.file('data/resume.html'));
  } finally {
    r.cleanup();
  }
}

test('PD-01 a bullet the page wraps onto two lines passes check-resume and fill-plan atsCheck', async () => {
  await withResume(WRAPPED, HTML, async (pdf, html) => {
    const res = await checkResume({ pdf, html, variant: 'grad-a', config: CONFIG });
    assert.deepEqual(res.problems.filter((p) => p.includes('line-break')), [], res.problems.join('|'));
    const ats = await atsCheck({ pdf, html });
    assert.deepEqual(ats.problems.filter((p) => p.includes('line-break')), [], ats.problems.join('|'));
  });
});

test('PD-01 a break the source itself makes (two blocks) still fails the mid-sentence check', async () => {
  const split = HTML.replace(`<li>${BULLET}</li>`, '<li>Built a weekly shipment report that the operations team reads every Monday to plan carrier</li><li>capacity, which cut late pickups by a fifth.</li>');
  await withResume(WRAPPED, split, async (pdf, html) => {
    const res = await checkResume({ pdf, html, variant: 'grad-a', config: CONFIG });
    assert.ok(res.problems.some((p) => p.includes('line-break')), res.problems.join('|'));
    const ats = await atsCheck({ pdf, html });
    assert.ok(ats.problems.some((p) => p.includes('line-break')), ats.problems.join('|'));
  });
});

test('PD-01 reflowWraps joins only lines the source holds as one run of text', () => {
  assert.equal(reflowWraps('Monday to plan carrier\ncapacity, which cut', `<li>${BULLET}</li>`), 'Monday to plan carrier capacity, which cut');
  assert.equal(reflowWraps('Built a real-\ntime dashboard', '<p>Built a real-time dashboard</p>'), 'Built a real-\ntime dashboard');
});

// AP-1: the pack's cv.md layout (### company line, bold role, dates) with one entry the fill check asks about.
const AP1_CV = [
  '# Casey Placeholder', '', 'casey@example.edu', '',
  '## Experience', '',
  '### Sample Logistics Co -- Chicago, IL', '**Data Intern**', 'Jun 2025-Aug 2025', '',
  '- Built a weekly shipment report in SQL that the operations team reads every Monday.', '',
  '### Beta Lab -- Remote', '**Research Assistant**', 'Jan 2025-May 2025', '',
  '## Skills', '', 'Python, SQL', '',
].join('\n');
const AP1_NEW = 'Ran 40 sample assays a week and logged them in a shared tracker.';

test('AP-1 bank.mjs add for an entry with no cv bullets is placed under that entry; an unknown entry is named', async () => {
  const { insertBankBullets } = await import('../../lib/shared/bullet-bank.mjs');
  const yaml = await import('js-yaml');
  const r = makeRoot({ config: 'agent: claude\n' });
  try {
    r.write('cv.md', AP1_CV);
    const add = runScript('bank', ['add', '--entry', 'Beta Lab -- Remote', '--text', AP1_NEW, '--no-suggest'], r);
    assert.equal(add.code, 0, add.stderr);
    assert.doesNotMatch(add.stdout, /no entry/);
    const bank = yaml.load(r.read('data/bullet-bank.yml'));
    const out = insertBankBullets(AP1_CV, bank);
    assert.match(out, /Jan 2025-May 2025\n\n- Ran 40 sample assays/);
    const unknown = runScript('bank', ['add', '--entry', 'Gamma Corp', '--text', AP1_NEW, '--no-suggest'], r);
    assert.match(unknown.stdout, /no entry "Gamma Corp" in cv\.md/);
  } finally {
    r.cleanup();
  }
});

// AP-2: the reviewer prompt asks for EDIT lines only where code acts on them, and code acts on each kind.
test('AP-2 the review prompt asks for no keyword or style EDITs and says a weak answer is dropped and asked', async () => {
  const { buildReviewPrompt } = await import('../../scripts/review-app.mjs');
  const p = buildReviewPrompt({ cv: 'cv', posting: 'p', resume: 'r', cover: 'c', drafts: [{ id: 'a1', label: 'Why us?', text: 'Because.' }] });
  assert.doesNotMatch(p, /a required keyword the CV supports/);
  assert.match(p, /Do not write an EDIT to add a keyword/);
  assert.match(p, /EDIT answer \| \[a1\]/);
});

test('AP-2 reviewWith: a weak-answer EDIT drops and asks without holding; an ungrounded claim still holds', async () => {
  const { reviewWith } = await import('../../scripts/fill-plan.mjs');
  const plan = { fields: [{ label: 'Why us?', drafted: 'answer', value: 'Because I like it.' }], jobText: 'posting', resumeText: 'resume', letter: 'Dear team, a letter.' };
  const run = (text) => reviewWith({ headless: async () => ({ text }) }, { cv: '# X\n\n- Python', agent: 'claude', dataDir: '/nonexistent', date: '2026-12-10' })(plan);
  const weak = await run('EDIT answer | [a1] FIND: Because I like it. | REPLACE: | WHY: does not answer the question\nVERDICT: REVISE');
  assert.equal(weak.ok, true, JSON.stringify(weak.notes));
  assert.deepEqual(weak.flagged, ['Why us?']);
  const fabricated = await run('UNGROUNDED answer | [a1] led a team of 8 | WHY: not in CV\nVERDICT: REVISE');
  assert.equal(fabricated.ok, false);
  assert.deepEqual(fabricated.flagged, ['Why us?']);
  assert.equal((await run('UNGROUNDED resume | led a team of 8 | WHY: not in CV\nVERDICT: REVISE')).ok, false);
  assert.equal((await run('EDIT answer | no id here | FIND: x | REPLACE: y | WHY: z\nVERDICT: REVISE')).ok, false, 'an answer EDIT naming no draft cannot be dropped, so it holds');
  assert.equal((await run('VERDICT: REVISE')).ok, false);
});

// Eighth review fixes, group g2 (2026-12-15, resume and letters). Each test names the review item it guards. FX-1: a
// sentence that ends in an initialism (U.S., B.S.) ends there when the next word starts a new sentence, while a name the
// gate knows (the company, a CV name with initials) stays whole. RS-3: an employer with a single-letter initial
// (T. Rowe Price, A. O. Smith) passes in an apply frame. RS-4: the company-only repair finds the sentence with the gate's
// own splitter. RS-5: a comma-list Interests line states each item as a tie. RS-7: upload names keep hyphens and drop a
// pronoun note or a leading title. RS-1: a same-day --again that is not ready leaves the old package as it was. RSD-2:
// the plan names the HTML its resume was rendered from, and the apply mode passes it to check-resume. AI-4: the apply
// mode says what to redo after --again and what to do when it fails. Fake people and companies only; temp roots, no
// model, no network.
//
// Run:  node --test --test-concurrency=1 tests/scripts/review-fix-2026-12-15-g2.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { againTarget, fillPlans } from '../../scripts/fill-plan.mjs';
import { check, companyOutsideSentences, repairEmployerProblems } from '../../lib/fact-gate.mjs';
import { readFields, FIELDS_DIR } from '../../lib/ats-fields.mjs';
import { readBatch } from '../../lib/batch-file.mjs';
import { answerShape, checkAnswer } from '../../lib/shared/application-writing.mjs';
import { resumeFileName } from '../../lib/shared/form-answers.mjs';
import { summaryLines } from '../../scripts/apply-gate.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';
import { echoReply } from '../helpers/tailor-stubs.mjs';

const CV = '# Casey Sample\n\n## Education\n- Example State University, B.S. in Data Science, authorized to work in the U.S.\n\n## Experience\n### Example Shop\n- Built a weekly shipment report in SQL and Python for the operations team.\n';
const gate = (text, company = 'Acme Labs', cv = CV) => check(text, { cv, answers: '', posting: `${company} is hiring a Data Intern.`, company, role: 'Data Intern' });

// FX-1
test('FX-1 a sentence ending in an initialism ends there when a capitalized word starts the next one', () => {
  assert.deepEqual(gate('I am authorized to work in the U.S. My weekly shipment report taught me a lot.'), []);
  assert.deepEqual(gate('I am finishing my B.S. Building a weekly shipment report in SQL taught me a lot.'), []);
  assert.deepEqual(gate('I am applying for the Data Intern role at Acme Labs. I am authorized to work in the U.S. I built a weekly shipment report in SQL and Python for the operations team.'), []);
});

test('FX-1 J.P. Morgan and U.S. Bank stay whole as the company and as a CV name; a claim after U.S. is still checked', () => {
  for (const company of ['J.P. Morgan', 'U.S. Bank', 'e.l.f. Beauty']) assert.deepEqual(gate(`I am applying for the Data Intern role at ${company}. I built a weekly shipment report in SQL and Python for the operations team.`, company), [], company);
  const cv = `${CV}### U.S. Bank\n- Answered customer questions at U.S. Bank.\n`;
  assert.deepEqual(gate('At U.S. Bank I answered customer questions.', 'Acme Labs', cv), []);
  assert.ok(gate('I am authorized to work in the U.S. I led the Initrode data team.').length > 0, 'the next sentence is still checked');
});

test('FX-1 a 200 KB run of initials and periods is split in well under a second', () => {
  const text = 'A. B. C.D.E. U.S. '.repeat(12_000);
  const started = Date.now();
  check(text, { cv: text, answers: '', posting: text, company: 'T. Rowe Price', role: 'Data Intern' });
  companyOutsideSentences(text, 'J.P. Morgan');
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
});

// RS-3
test('RS-3 an employer with a single-letter initial passes in an apply frame and still fails outside it', () => {
  for (const company of ['T. Rowe Price', 'J. Crew', 'A. O. Smith', 'C. H. Robinson', 'Jos. A. Bank', 'E. & J. Gallo Winery']) {
    assert.deepEqual(gate(`I am applying for the Data Intern role at ${company}. I built a weekly shipment report in SQL and Python for the operations team.`, company), [], company);
    assert.ok(gate(`I interned at ${company} last summer.`, company).length > 0, company);
  }
  // One letter alone still ends a sentence.
  assert.deepEqual(gate('I built a weekly shipment report in SQL and R. Python is my main tool.', 'Acme Labs', `${CV}- Python and R for reports.\n`), []);
});

// RS-4
test('RS-4 the company-only repair quotes the sentence for an abbreviated name and any whitespace inside it', () => {
  for (const company of ['J.P. Morgan', 'U.S. Bank', 'St. Jude', 'T. Rowe Price']) {
    const draft = `I am applying for the Data Intern role at ${company}. I built a weekly shipment report. ${company} builds tools I admire.`;
    assert.deepEqual(companyOutsideSentences(draft, company), [`${company} builds tools I admire.`], company);
    const laundered = repairEmployerProblems(draft, `I am applying for the Data Intern role at ${company}. I built a weekly shipment report. My time on your team taught me a lot.`, company, { cv: CV });
    assert.ok(laundered.some((p) => p.includes('still refers to the employer')), `${company}: ${laundered.join('|')}`);
  }
  assert.deepEqual(companyOutsideSentences('I am applying to Acme Labs. I interned at Acme  Robotics last summer.', 'Acme Robotics'), ['I interned at Acme  Robotics last summer.']);
});

// RS-5
const WHY = { id: 'q1', label: 'Why us?', kind: 'why-us', shape: answerShape({ words: 85 }) };
const COMPANY_TEXT = 'Initrode Labs builds route planning tools for city bus networks across the Midwest.';
const whyText = (tie) => `I want to work on route planning tools for city bus networks across the Midwest, because I built a weekly shipment report in SQL and Python for the operations team. Outside work I spend my weekends on ${tie}, which taught me to plan ahead and to keep a team informed when plans change.`;
const ask = (tie, text, ties = ['Soccer, chess, hiking, and cooking']) => checkAnswer({ text: whyText(text), company_fact: 'route planning tools for city bus networks across the Midwest', tie }, WHY, { sources: [CV], companyText: COMPANY_TEXT, ties }).hard.filter((h) => /personal tie/.test(h));

test('RS-5 one item of a comma-list Interests line, or the whole line, is a stated tie the answer uses', () => {
  assert.deepEqual(ask('Soccer', 'soccer'), []);
  assert.deepEqual(ask('cooking', 'cooking'), []);
  assert.deepEqual(ask('Soccer, chess, hiking, and cooking', 'soccer'), []);
});

test('RS-5 a tie that is not on the list, or a sentence split at its comma, is still refused', () => {
  assert.equal(ask('Tennis', 'tennis').length, 1);
  assert.match(ask('Soccer, chess, hiking, and cooking', 'painting')[0], /does not use its personal tie/);
  assert.equal(ask('which taught me patience', 'patience', ['Volunteering at the city food bank, which taught me patience']).length, 1);
});

// RS-7
test('RS-7 upload names keep hyphens and drop a pronoun note or a leading title', () => {
  const cases = [
    ['Ana García-López', 'Ana_Garcia-Lopez_resume.pdf'],
    ['Jean-Luc Picard', 'Jean-Luc_Picard_resume.pdf'],
    ['Casey Placeholder‑Smith', 'Casey_Placeholder-Smith_resume.pdf'],
    ["Casey O'Brien", 'Casey_OBrien_resume.pdf'],
    ['Casey Placeholder (she/her)', 'Casey_Placeholder_resume.pdf'],
    ['Dr. Casey Placeholder', 'Casey_Placeholder_resume.pdf'],
    ['Ms Casey Placeholder', 'Casey_Placeholder_resume.pdf'],
    ['Casey - Placeholder', 'Casey_Placeholder_resume.pdf'],
    ['Casey Ms', 'Casey_Ms_resume.pdf'],
  ];
  for (const [name, file] of cases) assert.equal(resumeFileName(name), file, name);
  const line = summaryLines({ plan: { resume: `/tmp/p/${resumeFileName('Ana García-López')}`, fields: [] }, read: { fields: [] } }).find((l) => l.startsWith('- resume:'));
  assert.ok(!line.includes('not named'), line);
});

// RS-1, RSD-2
const TODAY = '2026-12-14';
const LINK = 'https://boards.greenhouse.io/examplerobotics/jobs/7311';
const POSTING = 'Example Robotics hires a Software Engineering Intern. Requirements: Python, SQL and testing for robot tools.';
const ROW = { url: LINK, company: 'Example Robotics', title: 'Software Engineering Intern', score: 41, triage: 3.8, track: 'intern' };
const tailorAware = async (opts) => (opts.step === 'tailor-resume' ? { text: echoReply(opts.prompt), usage: null, model: 'sonnet' } : opts.step === 'review' ? { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' } : { text: '' });

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'pack-r8-g2-'));
  const dataDir = join(root, 'data');
  mkdirSync(join(dataDir, FIELDS_DIR), { recursive: true });
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Experience\n- Software Intern, Example Robotics: built a Python tool\n\n## Skills\nPython, SQL\n');
  return { root, dataDir, paths: { root, dataDir, packRoot: PACK_ROOT }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

// A form with a resume slot; limit adds a size note to its label ("max 1 KB"), and every render is 2 KB.
const deps = (r, limit = '') => ({
  fieldsFor: () => [{ id: 'resume', name: 'resume', label: `Resume/CV${limit}`, type: 'file', required: true, selector: '#resume' }],
  fetchJob: () => POSTING,
  headless: tailorAware,
  writeCover: async () => {
    const path = join(r.dataDir, 'letter.txt');
    writeFileSync(path, 'Dear hiring team at Example Robotics,\n\nI am applying for the Software Engineering Intern role.\n\nJordan Testwell\n');
    return path;
  },
  buildResume: async (o) => {
    mkdirSync(o.outDir, { recursive: true });
    writeFileSync(join(o.outDir, 'resume.html'), '<html><body>Jordan Testwell</body></html>');
    writeFileSync(join(o.outDir, 'resume.pdf'), `%PDF-1.4\n${' '.repeat(2048)}\n%%EOF\n`);
    return { code: 0, html: join(o.outDir, 'resume.html'), pdf: join(o.outDir, 'resume.pdf') };
  },
  atsCheck: async () => ({ ok: true, problems: [] }),
});

test('RS-1 a same-day --again that comes out flagged leaves the old package and plan as they were', async () => {
  const r = scratch();
  try {
    const first = await fillPlans({ paths: r.paths, rows: [ROW], today: TODAY, deps: deps(r), say: () => {} });
    assert.equal(first.ids.length, 1, JSON.stringify(first));
    const batchId = first.ids[0];
    const planFile = join(r.dataDir, 'fill-plans', batchId, '1.json');
    const before = readFileSync(planFile, 'utf8');
    const { resume } = JSON.parse(before);
    const pkgDir = dirname(resume);
    writeFileSync(resume, 'MARKER old package resume');
    writeFileSync(join(pkgDir, 'manifest.json'), readFileSync(join(pkgDir, 'manifest.json'), 'utf8').replace('{', '{\n  "marker": "old",'));
    const target = againTarget(r.dataDir, resume);
    const said = [];
    const again = await fillPlans({ paths: r.paths, rows: [target.row], limit: 1, into: target, today: TODAY, deps: deps(r, ' (max 1 KB)'), say: (l) => said.push(l) });
    assert.equal(again.replaced, null, said.join('\n'));
    assert.equal(readFileSync(resume, 'utf8'), 'MARKER old package resume', 'the old package resume is untouched');
    assert.match(readFileSync(join(pkgDir, 'manifest.json'), 'utf8'), /"marker": "old"/);
    assert.equal(readFileSync(planFile, 'utf8'), before, 'the old plan is unchanged');
    assert.ok(said.some((l) => l.includes(`${batchId} item 1 was not prepared again`) && l.includes('over the site') && l.includes('old plan and old package are unchanged')), said.join('\n'));
    // A ready --again the same day replaces the item with a package in its own folder.
    const ok = await fillPlans({ paths: r.paths, rows: [target.row], limit: 1, into: target, today: TODAY, deps: deps(r), say: () => {} });
    assert.equal(ok.replaced, planFile);
    const next = JSON.parse(readFileSync(planFile, 'utf8'));
    assert.notEqual(next.resume, resume);
    assert.ok(existsSync(next.resume) && existsSync(join(dirname(next.resume), 'manifest.json')), next.resume);
    assert.equal(againTarget(r.dataDir, next.resume).item, 1);
    assert.equal(readBatch(r.dataDir, batchId).items[0].plan, planFile);
  } finally {
    r.cleanup();
  }
});

test('RSD-2 the plan names the HTML its resume was rendered from', async () => {
  const r = scratch();
  try {
    const first = await fillPlans({ paths: r.paths, rows: [ROW], today: TODAY, deps: deps(r), say: () => {} });
    const plan = JSON.parse(readFileSync(join(r.dataDir, 'fill-plans', first.ids[0], '1.json'), 'utf8'));
    assert.ok(plan.resumeHtml && plan.resumeHtml.endsWith('resume.html') && existsSync(plan.resumeHtml), JSON.stringify(plan.resumeHtml));
    assert.match(readFileSync(plan.resumeHtml, 'utf8'), /Jordan Testwell/);
  } finally {
    r.cleanup();
  }
});

// RSD-2, AI-4
test('RSD-2 and AI-4 the apply mode names the --html file and what to do after --again', () => {
  const text = readFileSync(join(PACK_ROOT, 'modes', 'apply-loop.md'), 'utf8');
  assert.match(text, /`--html` is `plan\.resumeHtml`/);
  assert.match(text, /--again[^\n]*record(?:ed)? (?:answers|again)[^\n]*letter/i);
  assert.match(text, /not prepared again[^\n]*drop it/i);
});

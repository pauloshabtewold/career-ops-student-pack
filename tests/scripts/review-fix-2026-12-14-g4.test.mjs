// Seventh review fixes, group g4 (2026-12-14, resume and letters). Each test names the review item it guards. RS-1: a
// company name with an abbreviation period (J.P. Morgan, U.S. Bank, St. Jude) stays in one sentence, so the letter and
// why-us fact gate finds it. RS-2 (with FX-1): the shared atsChars drops markdown italic and bold marks as generate-pdf
// does, so a wrap near a _Title_ passes the line-break check. RS-3: a one- or two-word tie copied exactly is accepted.
// RS-4: upload names keep the marks of a Cyrillic or Greek letter and never capitalize a Georgian one. RS-5: upload names
// keep surname particles and drop a credential after the name. RS-6: a bold-opening bullet under a "### Project" header
// stays in its project at page fit. RS-8 (with FX-3): a stale package resume names `fill-plan.mjs --again <file>`,
// which prepares that one batch item again in place. FX-2: gateBank also asks the render's voice check. Fake people and
// companies only; temp roots, no model, no network.
//
// Run:  node --test --test-concurrency=1 tests/scripts/review-fix-2026-12-14-g4.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkResume, reflowWraps } from '../../scripts/check-resume.mjs';
import { againTarget, fillPlans, fitExtras, gateBank } from '../../scripts/fill-plan.mjs';
import { check } from '../../lib/fact-gate.mjs';
import { readFields, FIELDS_DIR } from '../../lib/ats-fields.mjs';
import { listBatches, readBatch } from '../../lib/batch-file.mjs';
import { atsChars } from '../../lib/shared/resume-checks.mjs';
import { cvBullets } from '../../lib/shared/bullet-bank.mjs';
import { resumeFileName } from '../../lib/shared/form-answers.mjs';
import { answerShape, checkAnswer } from '../../lib/shared/application-writing.mjs';
import { makePdf } from '../helpers/mini-pdf.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';
import { echoReply } from '../helpers/tailor-stubs.mjs';

// RS-1
const CV1 = '# Casey Sample\n\n## Experience\n### Example Shop\n- Built a weekly shipment report in SQL and Python for the operations team.\n';
const ABBREVIATED = ['J.P. Morgan', 'U.S. Bank', 'S.C. Johnson', "St. Jude Children's Research Hospital", "Dr. Reddy's", 'e.l.f. Beauty'];

test('RS-1 a company name with an abbreviation period passes the letter fact gate in an apply frame', () => {
  for (const company of ABBREVIATED) {
    const text = `I am applying for the Data Intern role at ${company}. I built a weekly shipment report in SQL and Python for the operations team.`;
    assert.deepEqual(check(text, { cv: CV1, answers: '', posting: `${company} is hiring a Data Intern.`, company, role: 'Data Intern' }), [], company);
  }
});

test('RS-1 the same names still fail outside an allowed frame, and a two-sentence claim is still split', () => {
  for (const company of ['J.P. Morgan', 'U.S. Bank']) {
    const found = check(`I interned at ${company} last summer.`, { cv: CV1, answers: '', posting: `${company} is hiring a Data Intern.`, company, role: 'Data Intern' });
    assert.ok(found.length > 0, company);
  }
  assert.ok(check('I am applying for the Data Intern role at J.P. Morgan. I led the Initrode data team.', { cv: CV1, answers: '', posting: 'J.P. Morgan is hiring a Data Intern.', company: 'J.P. Morgan', role: 'Data Intern' }).length > 0);
});

// RS-2: the strings generate-pdf prints (root generate-pdf.mjs sanitizeText); personal's case file
// review-fix-r7-g4.p20.mjs compares the same shared atsChars with generate-pdf itself.
test('RS-2 atsChars drops markdown italic and bold marks as generate-pdf does, and keeps snake_case and paths', () => {
  assert.equal(atsChars('published as the _Monday Freight Brief_ that'), 'published as the Monday Freight Brief that');
  assert.equal(atsChars('**Python** and SQL'), 'Python and SQL');
  assert.equal(atsChars('kept snake_case_names and docs/_draft_/cv.md'), 'kept snake_case_names and docs/_draft_/cv.md');
});

test('RS-2 check-resume passes a wrap next to a markdown italic title', async () => {
  const bullet = 'Wrote the weekly freight summary, published as the _Monday Freight Brief_ that the operations team reads every week.';
  const pdf = ['Wrote the weekly freight summary, published as the Monday Freight Brief that the operations', 'team reads every week.'];
  assert.equal(reflowWraps(pdf.join('\n'), `<li>${bullet}</li>`), pdf.join(' '));
  const r = makeRoot({ config: 'resume_variants: []\n' });
  try {
    const html = '<html><body><h1>Casey Sample</h1><p>B.S. Computer Science, May 2027</p><h2>Experience</h2>' +
      `<p>Fake Intern, Example Corp, 2023-2025</p><ul><li>${bullet}</li></ul></body></html>`;
    writeFileSync(r.file('data/resume.pdf'), makePdf([['Casey Sample', 'B.S. Computer Science, May 2027', 'Experience', 'Fake Intern, Example Corp, 2023-2025', ...pdf]]));
    writeFileSync(r.file('data/resume.html'), html);
    const res = await checkResume({ pdf: r.file('data/resume.pdf'), html: r.file('data/resume.html'), variant: 'grad-a', config: { resume_variants: [{ name: 'grad-a', track: 'newgrad', graduation: '2027-05', page_limit: 1 }] } });
    assert.deepEqual(res.problems.filter((p) => p.includes('line-break')), [], res.problems.join('|'));
  } finally {
    r.cleanup();
  }
});

// RS-3
const WHY = { id: 'q1', label: 'Why us?', kind: 'why-us', shape: answerShape({ words: 85 }) };
const COMPANY_TEXT = 'Initrode Labs builds route planning tools for city bus networks across the Midwest.';
const whyText = (tie) => `I want to work on route planning tools for city bus networks across the Midwest, because I built a weekly shipment report in SQL and Python for the operations team. Outside work I spend my weekends on ${tie}, which taught me to plan ahead and to keep a team informed when plans change.`;

test('RS-3 a one- or two-word tie copied exactly from the stated ties is accepted', () => {
  for (const tie of ['Soccer', 'Chess club', 'Art']) {
    const res = checkAnswer({ text: whyText(tie.toLowerCase()), company_fact: 'route planning tools for city bus networks across the Midwest', tie }, WHY, { sources: [CV1], companyText: COMPANY_TEXT, ties: ['Soccer', 'Chess club', 'Art', 'Volunteering at the city food bank'] });
    assert.ok(!res.hard.some((h) => /personal tie/.test(h)), `${tie}: ${res.hard.join('|')}`);
  }
});

test('RS-3 a short tie that is not stated, or a letter, is still refused', () => {
  for (const tie of ['Tennis', 'x', '-']) {
    const res = checkAnswer({ text: whyText('tennis'), company_fact: 'route planning tools for city bus networks across the Midwest', tie }, WHY, { sources: [CV1], companyText: COMPANY_TEXT, ties: ['Soccer'] });
    assert.ok(res.hard.some((h) => /the personal tie is not one the candidate stated/.test(h)), `${tie}: ${res.hard.join('|')}`);
  }
});

// RS-4, RS-5
test('RS-4 upload names keep Cyrillic and Greek marks and leave a Georgian first letter as written', () => {
  const cases = [
    ['Андрей Ковалёв', 'Андрей_Ковалёв_resume.pdf'],
    ['Сергій Їжак', 'Сергій_Їжак_resume.pdf'],
    ['Николай Йорданов', 'Николай_Йорданов_resume.pdf'],
    ['Ελένη Παπαδοπούλου', 'Ελένη_Παπαδοπούλου_resume.pdf'],
    ['ქეთევან ბერიძე', 'ქეთევან_ბერიძე_resume.pdf'],
    ['José García', 'Jose_Garcia_resume.pdf'],
  ];
  for (const [name, file] of cases) assert.equal(resumeFileName(name), file, name);
});

test('RS-5 upload names keep surname particles and drop a credential after the name', () => {
  const cases = [
    ['Juan de la Cruz', 'Juan_de_la_Cruz_resume.pdf'],
    ['Pieter van der Berg', 'Pieter_van_der_Berg_resume.pdf'],
    ['Casey St. James', 'Casey_St_James_resume.pdf'],
    ['Casey Placeholder, RN', 'Casey_Placeholder_resume.pdf'],
    ['Casey Placeholder RN, BSN', 'Casey_Placeholder_resume.pdf'],
    ['Casey Placeholder, CPA', 'Casey_Placeholder_resume.pdf'],
    ['Casey Placeholder, MBA', 'Casey_Placeholder_resume.pdf'],
    ['Casey Placeholder, PhD', 'Casey_Placeholder_resume.pdf'],
    ['Smith, John', 'Smith_John_resume.pdf'],
    ['Wei Ma', 'Wei_Ma_resume.pdf'],
    ['Takashi Ii', 'Takashi_Ii_resume.pdf'],
  ];
  for (const [name, file] of cases) assert.equal(resumeFileName(name), file, name);
});

// RS-6
test('RS-6 a bold-opening bullet under a "### Project" header stays in its project at page fit', () => {
  const cv = '# A\n\na@example.edu\n\n## Experience\n\n### Intern, Acme | Jun 2025-Aug 2025\n- Built a report\n\n## Projects\n\n### Course Planner | 2025\n- Built a course planner for students.\n- **Won** first place at the campus hackathon with it.\n\n### Robot Arm | 2024\n- Built a robot arm controller.\n';
  const ranked = cvBullets(cv).map((b) => b.id).slice(0, 1);
  const res = fitExtras(cv, ranked, 'We build software in Python.');
  assert.deepEqual(res.dropped, ['project: Robot Arm']);
  assert.ok(res.text.includes('### Course Planner') && res.text.includes('- **Won** first place'), res.text);
  // A section with no "### " headers still reads "- **Name**" lines as projects.
  const list = '# A\n\n## Experience\n\n### Intern, Acme | Jun 2025-Aug 2025\n- Built a report\n\n## Projects\n\n- **Planner** | 2025\n  - Built a planner app\n- **Tracker** | 2024\n  - Built a habit tracker\n';
  assert.deepEqual(fitExtras(list, cvBullets(list).map((b) => b.id).slice(0, 1), 'We build software.').dropped, ['project: Tracker']);
});

// FX-2: a stand-in cv-voice.mjs with the upstream exports (the pack tests run without upstream); the real module's run
// is in docs/proof/review-fix-2026-12-14/g4.md.
test('FX-2 a bank bullet the render voice check refuses is left out before render; a clean one stays', () => {
  const r = makeRoot();
  try {
    r.write('cv.md', '# Casey Sample\n\n## Experience\n- Wrote the weekly shipment report for the operations team.\n');
    r.write('cv-voice.mjs', [
      "export const candidateOwnWords = () => '';",
      'export function voiceIssues(generated, source) {',
      "  return /pivotal/i.test(generated) && !/pivotal/i.test(source) ? [{ kind: 'banned-phrase', value: 'pivotal' }] : [];",
      '}',
      '',
    ].join('\n'));
    const entry = 'Data Intern, Example Shop';
    const bank = { bullets: [
      { id: 'u1', status: 'active', source: { kind: 'user' }, section: 'Experience', entry, text: 'Wrote the weekly shipment report for the operations team, a pivotal weekly task.' },
      { id: 'u2', status: 'active', source: { kind: 'ai-approved' }, section: 'Experience', entry, text: 'Wrote the weekly shipment report for the operations team.' },
    ] };
    const { bank: kept, leftOut } = gateBank(bank, { root: r.root, run: () => assert.fail('no fact gate script here') });
    assert.deepEqual(kept.bullets.map((b) => b.id), ['u2']);
    assert.deepEqual(leftOut, [{ id: 'u1', text: 'Wrote the weekly shipment report for the operations team, a pivotal weekly task.', gate: 'voice', missing: ['pivotal'] }]);
  } finally {
    r.cleanup();
  }
});

// RS-8
const TODAY = '2026-12-14';
const LINK = 'https://boards.greenhouse.io/examplerobotics/jobs/7311';
const POSTING = 'Example Robotics hires a Software Engineering Intern. Requirements: Python, SQL and testing for robot tools.';
const ROW = { url: LINK, company: 'Example Robotics', title: 'Software Engineering Intern', score: 41, triage: 3.8, track: 'intern' };
const tailorAware = async (opts) => (opts.step === 'tailor-resume' ? { text: echoReply(opts.prompt), usage: null, model: 'sonnet' } : opts.step === 'review' ? { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' } : { text: '' });

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'pack-g4-again-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Experience\n- Software Intern, Example Robotics: built a Python tool\n\n## Skills\nPython, SQL\n');
  return { root, dataDir, paths: { root, dataDir, packRoot: PACK_ROOT }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const deps = (r) => ({
  fieldsFor: (row) => readFields(join(r.dataDir, FIELDS_DIR), row.url),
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
    writeFileSync(join(o.outDir, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
    return { code: 0, html: join(o.outDir, 'resume.html'), pdf: join(o.outDir, 'resume.pdf') };
  },
  atsCheck: async () => ({ ok: true, problems: [] }),
});

test('RS-8 fill-plan --again prepares the one batch item of a stale package resume again, in place', async () => {
  const r = scratch();
  try {
    const first = await fillPlans({ paths: r.paths, rows: [ROW], today: TODAY, deps: deps(r), say: () => {} });
    assert.equal(first.ids.length, 1, JSON.stringify(first));
    const batchId = first.ids[0];
    const planFile = join(r.dataDir, 'fill-plans', batchId, '1.json');
    const plan = JSON.parse(readFileSync(planFile, 'utf8'));
    assert.ok(existsSync(join(plan.resume, '..', 'manifest.json')), plan.resume);
    // The stale message names the exact command for this file.
    const old = new Date(Date.now() - 60_000);
    utimesSync(plan.resume, old, old);
    writeFileSync(join(r.dataDir, 'resume.html'), '<p>x</p>');
    const res = await checkResume({ pdf: plan.resume, html: join(r.dataDir, 'resume.html'), variant: 'grad-a', config: { resume_variants: [{ name: 'grad-a', track: 'newgrad', graduation: '2027-05', page_limit: 1 }] }, root: r.root });
    const stale = res.problems.filter((p) => p.startsWith('stale'));
    assert.equal(stale.length, 1, res.problems.join('|'));
    assert.ok(stale[0].includes(`node student/scripts/fill-plan.mjs --again "${plan.resume}"`), stale[0]);
    // --again finds that batch item from the resume's manifest and rebuilds it under the same batch and item number.
    const target = againTarget(r.dataDir, plan.resume);
    assert.deepEqual({ batchId: target.batchId, item: target.item, url: target.row.url }, { batchId, item: 1, url: LINK });
    writeFileSync(planFile, '{"marker": "old plan"}\n');
    const said = [];
    const again = await fillPlans({ paths: r.paths, rows: [target.row], limit: 1, into: target, today: '2026-12-15', deps: deps(r), say: (l) => said.push(l) });
    assert.equal(again.replaced, planFile, said.join('\n'));
    assert.deepEqual(listBatches(r.dataDir), [batchId], 'no new batch');
    const next = JSON.parse(readFileSync(planFile, 'utf8'));
    assert.equal(next.batchId, batchId);
    assert.equal(next.item, 1);
    assert.ok(existsSync(next.resume), next.resume);
    assert.equal(readBatch(r.dataDir, batchId).items.length, 1);
    assert.equal(readBatch(r.dataDir, batchId).items[0].plan, planFile);
    assert.ok(said.some((l) => l.includes(`${batchId} item 1 prepared again`)), said.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('RS-8 --again names what is missing for a file that is not a package resume or has no batch item', () => {
  const r = scratch();
  try {
    assert.throws(() => againTarget(r.dataDir, join(r.root, 'loose.pdf')), /not a package resume/);
    const dir = join(r.dataDir, 'packages', '2026-12-14-abc');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ url: LINK }));
    assert.throws(() => againTarget(r.dataDir, join(dir, 'Jordan_Testwell_resume.pdf')), /no apply batch item links/);
  } finally {
    r.cleanup();
  }
});

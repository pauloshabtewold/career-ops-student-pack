// Review fixes 2026-12-08, group g6 (resume and cover letter): clean-text keeps sentences and ranges whole (RES-02,
// RES-09), drafted answers get the clean-text pass (RES-03), bank bullets cv.md cannot back are left out with a note
// (RES-01), the bullet fact gate reads the posting (RES-05), a build renders to a draft that replaces resume.pdf only
// after its read passes (RES-06), the upstream cv.md layout renders like the personal resume (RD-01), protected saved
// answers never ground a letter (RD-03) and the first page-fit drop also frees a passed-over project and an unnamed
// Interests section (RD-05). Invented people and companies only.
//
// Run:  node --test --test-concurrency=1 tests/scripts/review-fix-g6.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clean, stockPhrases } from '../../lib/clean-text.mjs';
import { backedBank, draftAnswers, factGate, fitExtras } from '../../scripts/fill-plan.mjs';
import { buildResume, discardResume, parseCv, promoteResume, renderHtml } from '../../scripts/build-resume.mjs';
import { letterAnswers } from '../../scripts/cover.mjs';
import { answerShape } from '../../lib/shared/application-writing.mjs';
import { cvBullets } from '../../lib/shared/bullet-bank.mjs';

const ch = (code) => String.fromCodePoint(code);
const [EM, EN, LD, RD] = [0x2014, 0x2013, 0x201c, 0x201d].map(ch);
const CV = '# Casey Placeholder\n\ncasey.placeholder@example.edu | 415-555-0177\n\n## Experience\n\n### QA Intern, Example Shop | Jun 2025-Aug 2025\n- Wrote end-to-end tests for the checkout page of the store\n- Ran the regression suite every night and fixed flaky tests\n';
const POSTING = 'QA Engineer at Initrode\n\nRequirements:\n- Experience with Playwright, Cypress and Selenium WebDriver\n- Strong testing habits';

test('RES-02 clean-text rewrites a stock phrase inside a sentence instead of cutting it', () => {
  assert.equal(clean('I am passionate about distributed systems.'), 'I am interested in distributed systems.');
  assert.equal(clean('I thrive in a fast-paced environment where tests matter.'), 'I thrive in a fast-moving team where tests matter.');
  assert.equal(clean('I am excited to apply for the QA Engineer role at Acme because I test.'), 'I am applying for the QA Engineer role at Acme because I test.');
  const kept = clean('I look forward to hearing from you about the role.');
  assert.equal(kept, 'I look forward to hearing from you about the role.');
  assert.deepEqual(stockPhrases(kept), ['I look forward to hearing from you']);
});

test('RES-09 clean-text keeps a dash range a range when an end is not a bare digit', () => {
  assert.equal(clean(`Raised $5M ${EN} $10M.`), 'Raised $5M-$10M.');
  assert.equal(clean(`Worked 2019 ${EN} present.`), 'Worked 2019-present.');
  assert.equal(clean(`I built a tool ${EM} it shipped.`), 'I built a tool, it shipped.');
  // A dash after a number before a word that merely starts like a month or "now" is a clause break, not a range.
  assert.equal(clean(`I started testing in 2021 ${EM} now I run the nightly suite.`), 'I started testing in 2021, now I run the nightly suite.');
  assert.equal(clean(`I shipped it in 2023 ${EM} decided to rewrite it.`), 'I shipped it in 2023, decided to rewrite it.');
  assert.equal(clean(`In 2023 ${EM} maybe later.`), 'In 2023, maybe later.');
});

test('RES-03 a drafted open answer is cleaned before its checks and filled cleaned', async () => {
  const q = { id: 'q1', label: 'Anything else?', kind: 'open', shape: answerShape({ words: 80 }) };
  const text = `I am passionate about testing ${EM} I wrote end-to-end tests for the checkout page of the store and ran the regression suite every night. I fixed flaky tests so the team could trust the results, and I like ${LD}boring${RD} releases where nothing breaks. That work taught me to read failures closely and to keep a suite fast enough that people run it before every merge.`;
  const ctx = { cv: CV, ties: [], candidate: { full_name: 'Casey Placeholder' } };
  const res = await draftAnswers(ctx, { needs: { questions: [q] }, draft: { answers: new Map([['q1', { text }]]) }, counter: { calls: 2, answerRepairs: 1 }, jobText: POSTING, row: { company: 'Initrode' }, role: 'QA Engineer', facts: [] });
  const filled = res.answers.get('q1');
  assert.ok(filled, JSON.stringify(res.notes));
  assert.ok(!new RegExp(`[${EM}${EN}${LD}${RD}]`).test(filled), filled);
  assert.match(filled, /I am interested in testing, I wrote end-to-end tests/);
});

test('RES-01 a bank bullet whose number cv.md lacks is left out with what is missing; a backed one stays', () => {
  const entry = 'QA Intern, Example Shop | Jun 2025-Aug 2025';
  const bank = { bullets: [
    { id: 'u1', status: 'active', source: { kind: 'user' }, section: 'Experience', entry, text: 'Mentored 4 new interns, cutting onboarding time 30%' },
    { id: 'u2', status: 'active', source: { kind: 'ai-approved' }, section: 'Experience', entry, text: 'Mentored new interns on test reviews' },
  ] };
  const { bank: kept, leftOut } = backedBank(bank, CV);
  assert.deepEqual(kept.bullets.map((b) => b.id), ['u2']);
  assert.deepEqual(leftOut, [{ id: 'u1', text: 'Mentored 4 new interns, cutting onboarding time 30%', missing: ['4', '30%'] }]);
});

test('RES-05 a lower-case tool the posting names and cv.md lacks fails the bullet fact gate', () => {
  const source = 'Wrote end-to-end tests for the checkout page of the store';
  const byId = new Map([['b1', { text: source }]]);
  const job = { posting: POSTING, company: 'Initrode', role: 'QA Engineer' };
  const gated = factGate(new Map([['b1', `${source} with playwright and cypress`]]), byId, CV, job);
  assert.deepEqual(gated.failed[0].problems, ['fact-gate: "playwright" is not in cv.md', 'fact-gate: "cypress" is not in cv.md']);
  assert.equal(factGate(new Map([['b1', source]]), byId, CV, job).passed.size, 1);
});

test('RES-06 a build renders to a draft; a failed read leaves the previous resume.pdf and its date, a passed one replaces it', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-g6-draft-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'cv.md'), CV);
  const outDir = join(dir, 'out');
  const runner = (_node, args) => {
    if (String(args[0]).endsWith('generate-pdf.mjs')) writeFileSync(args[2], 'new render');
    return { code: 0, stdout: '', stderr: '' };
  };
  const first = buildResume({ root: dir, cvFile: join(dir, 'cv.md'), outDir, runner, env: {} });
  assert.equal(first.code, 0);
  assert.equal(first.pdf, join(outDir, 'resume.draft.pdf'));
  assert.ok(!existsSync(join(outDir, 'resume.pdf')), 'nothing replaces resume.pdf before the read');
  writeFileSync(join(outDir, 'resume.pdf'), 'old good');
  const old = new Date('2026-01-01T00:00:00Z');
  utimesSync(join(outDir, 'resume.pdf'), old, old);
  discardResume(first);
  assert.ok(!existsSync(first.pdf));
  assert.equal(readFileSync(join(outDir, 'resume.pdf'), 'utf8'), 'old good');
  assert.equal(statSync(join(outDir, 'resume.pdf')).mtimeMs, old.getTime(), 'the failed build left no fresh-looking file');
  const again = buildResume({ root: dir, cvFile: join(dir, 'cv.md'), outDir, runner, env: {} });
  assert.equal(promoteResume(again).pdf, join(outDir, 'resume.pdf'));
  assert.equal(readFileSync(join(outDir, 'resume.pdf'), 'utf8'), 'new render');
  const failed = buildResume({ root: dir, cvFile: join(dir, 'cv.md'), outDir, runner: () => ({ code: 1, stdout: '', stderr: 'too long' }), env: {} });
  assert.equal(failed.code, 1);
  assert.ok(!existsSync(failed.pdf), 'a failed render leaves no draft');
});

test('RD-01 the upstream cv.md layout renders italic titles, dates and locations on the right and project links on the right', () => {
  const cv = parseCv(`# CV -- Casey Placeholder\n\n**Email:** casey.placeholder@example.edu\n**LinkedIn:** linkedin.com/in/casey-placeholder-example\n\n## Education\n\n### Example State University -- Springfield, IL\n\n**Bachelor of Science, Information Systems** (GPA 3.4)\nAug 2023 - May 2027\n\n## Experience\n\n### Sample Logistics Co ${EM} Chicago, IL\n\n**Data Intern**\nJun 2025 - Aug 2025\n\n- Built a weekly shipment report in SQL\n\n## Projects\n\n- **Course Planner** (JavaScript, SQL) -- github.com/casey-placeholder-example/course-planner\n  - Built a web app that suggests a course plan\n`);
  const html = renderHtml(cv);
  const body = html.slice(html.indexOf('<body>'));
  assert.ok(body.includes('<h1>Casey Placeholder</h1>'), 'the CV prefix is cut');
  assert.ok(body.includes('<a href="mailto:casey.placeholder@example.edu">casey.placeholder@example.edu</a> | <a href="https://linkedin.com/in/casey-placeholder-example">'), body);
  assert.ok(body.includes('<div class="row org"><span><b>Example State University</b></span><span class="r">Springfield, IL</span></div>'), 'location right');
  assert.ok(body.includes('<span>Bachelor of Science, Information Systems, GPA 3.4</span><span class="r"><span class="nowrap">Aug 2023 - May 2027</span></span>'), 'degree plain, dates right');
  assert.ok(body.includes('<div class="row org"><span><b>Sample Logistics Co</b></span><span class="r">Chicago, IL</span></div>'), 'an em dash separates the location too');
  assert.ok(body.includes('<div class="row"><span><i>Data Intern</i></span><span class="r"><span class="nowrap">Jun 2025 - Aug 2025</span></span></div>'), 'italic title, dates right');
  assert.ok(body.includes('<span><b>Course Planner</b> | JavaScript, SQL</span><span class="r"><a href="https://github.com/casey-placeholder-example/course-planner">'), 'project link right');
  assert.ok(body.includes('<li>&bull; Built a web app that suggests a course plan</li>'));
  assert.match(html, /font-size: 10pt/);
  assert.match(html, /h1 \{ font-size: 18pt/);
  assert.match(html, /border-bottom: 0\.75pt solid #000/);
  // The short form keeps working, and a link as its last part goes right.
  const short = renderHtml(parseCv('# A\n\na@example.edu\n\n## Projects\n\n### Planner | github.com/a/planner\n- Built it\n'));
  assert.ok(short.includes('<span><b>Planner</b></span><span class="r"><a href="https://github.com/a/planner">github.com/a/planner</a></span>'), short);
  // A short-form heading whose dates use a spaced dash is still one entry, not an "Org -- Location" line.
  for (const dash of [EN, EM, '--']) {
    const dated = renderHtml(parseCv(`# A\n\na@example.edu\n\n## Experience\n\n### Software Intern, Sample Co | Jun 2025 ${dash} Aug 2025\n- Built it\n`));
    assert.ok(dated.includes(`<div class="row"><span><b>Software Intern, Sample Co</b></span><span class="r">Jun 2025 ${dash} Aug 2025</span></div>`), dated);
    assert.ok(!dated.includes('row org'), dated);
  }
  const present = parseCv('# A\n\n## Experience\n\n### Software Intern | Jun 2025 -- Present\n');
  assert.deepEqual(present.sections[0].items, [{ kind: 'entry', text: 'Software Intern | Jun 2025 -- Present' }]);
});

test('RD-03 EEO and protected saved questions never ground a letter', () => {
  const allowed = letterAnswers({ eeo: { gender: 'decline' }, work_authorization: 'Yes', questions: { 'Do you have a disability?': 'No', 'Are you a protected veteran?': 'No', 'Favorite testing tool?': 'pytest' } });
  assert.equal(allowed.eeo, undefined);
  assert.equal(allowed.work_authorization, 'Yes');
  assert.deepEqual(allowed.questions, { 'Favorite testing tool?': 'pytest' });
});

test('RD-05 the first fit drop frees a passed-over one-bullet project and an Interests section the posting never names', () => {
  const cv = '# A\n\na@example.edu\n\n## Experience\n\n### Intern, Acme | Jun 2025-Aug 2025\n- Built a report\n- Wrote tests\n\n## Projects\n\n### Planner\n- Built a planner app\n\n### Tracker\n- Built a habit tracker\n\n### Board\n- Built a board game\n- Added online play\n\n## Interests\n\nChess, trail running\n\n## Skills\n\nPython';
  const ids = cvBullets(cv).map((b) => b.id);
  const ranked = ids.slice(0, 3);
  const res = fitExtras(cv, ranked, 'We test software in Python.');
  assert.deepEqual(res.dropped, ['project: Tracker', 'section: Interests']);
  assert.ok(!res.text.includes('Tracker') && !res.text.includes('Interests') && res.text.includes('### Board') && res.text.includes('### Planner'));
  assert.deepEqual(fitExtras(cv, ranked, 'We like chess.').dropped, ['project: Tracker'], 'a named interest keeps its section');
  assert.deepEqual(fitExtras(cv, ids, '').dropped, [], 'every project ranked and no posting text: nothing goes');
});

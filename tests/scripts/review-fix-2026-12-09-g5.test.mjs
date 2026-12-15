// Review fixes 2026-12-09, group g5 (resume and cover letter): the X-Y-Z keyword rule asks only for words the resume
// already has (R-01); a real cv's sections render in resume order (R-02); drafted answers go through lib/fact-gate.mjs
// (R-03); the prompt names the words the render's voice gate rejects (R-04); clean-text keeps month and word ranges
// (R-05); the letter is about 200 words (R-07); the apply loop says which check-resume variant to pass (R-11). Invented
// people and companies only.
//
// Run:  node --test --test-concurrency=1 tests/scripts/review-fix-2026-12-09-g5.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACK_ROOT } from '../helpers/script-harness.mjs';
import { clean } from '../../lib/clean-text.mjs';
import { draftAnswers, factGate } from '../../scripts/fill-plan.mjs';
import { parseCv, rankSections, renderHtml } from '../../scripts/build-resume.mjs';
import { htmlSections } from '../../lib/ats-text.mjs';
import { LETTER_WORDS, answerShape, letterShape } from '../../lib/shared/application-writing.mjs';
import { VOICE_BANNED, tailorPrompt } from '../../lib/shared/resume-tailor.mjs';

const EN = '–';
const SOURCE = 'Cut bugs 30% by writing pytest tests for the billing service';
const REWRITE = 'Cut bugs 30% by building automated testing with pytest';
const POSTING = 'Platform Intern at Initrode\n\nRequirements:\n- Experience with automated testing\n- Kubernetes and Terraform are a plus';
const CV = `# Casey Placeholder\n\ncasey.placeholder@example.edu | 415-555-0177\n\n## Experience\n\n### QA Intern, Example Shop | Jun 2025-Aug 2025\n- ${SOURCE}\n- Wrote deploy scripts in Python\n`;
const TIE = 'I grew up fixing computers at my family shop';
// PD-052: a why-us answer names a contribution drawn from a resume bullet; this sentence restates the cv.md bullet.
const CONTRIB = 'I wrote deploy scripts in Python';

test('R-01 the keyword rule asks only for posting words the resume already has, which is what the fact gate passes', () => {
  const prompt = tailorPrompt({ bullets: [{ id: 'b1', entry: 'Example Shop', text: SOURCE }], posting: POSTING });
  assert.match(prompt, /only words that already appear somewhere in the resume bullets below/);
  const byId = new Map([['b1', { text: SOURCE }]]);
  const job = { posting: POSTING, company: 'Initrode', role: 'Platform Intern' };
  assert.deepEqual(factGate(new Map([['b1', REWRITE]]), byId, CV, job).failed[0].problems, ['fact-gate: "automated" is not in cv.md']);
  const withWord = CV.replace('Wrote deploy scripts', 'Wrote automated deploy scripts');
  assert.equal(factGate(new Map([['b1', REWRITE]]), byId, withWord, job).failed.length, 0, 'the prompt example passes once a bullet has the word');
});

test('R-02 Summary leads and Work Experience and Technical Skills rank as Experience and Skills', () => {
  const titles = (list) => rankSections(list.map((title) => ({ title, items: [] }))).map((s) => s.title);
  assert.deepEqual(titles(['Summary', 'Education', 'Work Experience', 'Projects', 'Technical Skills']), ['Summary', 'Education', 'Work Experience', 'Projects', 'Technical Skills']);
  assert.deepEqual(titles(['Professional Summary', 'Work Experience', 'Projects', 'Education', 'Skills']), ['Professional Summary', 'Education', 'Work Experience', 'Projects', 'Skills']);
  assert.deepEqual(titles(['Relevant Coursework', 'Skills', 'Experience', 'Education']), ['Education', 'Experience', 'Skills', 'Relevant Coursework'], 'an unmatched section still goes last');
  const cv = parseCv('# A\n\na@example.edu\n\n## Technical Skills\n\nPython\n\n## Work Experience\n\n### Intern | 2025\n- Built it\n\n## Summary\n\nStudent.\n\n## Education\n\nB.S., Example State University\n');
  assert.deepEqual(htmlSections(renderHtml(cv)), ['Summary', 'Education', 'Work Experience', 'Technical Skills']);
});

const draft = (answers) => draftAnswers({ cv: CV, ties: [TIE], candidate: { full_name: 'Casey Placeholder' } }, { needs: { questions: answers.map((a) => a.q) }, draft: { answers: new Map(answers.map((a) => [a.q.id, a.a])) }, counter: { calls: 2, answerRepairs: 1 }, jobText: POSTING, row: { company: 'Initrode' }, role: 'Platform Intern', facts: [] });
const filler = 'Every week I learn from careful testing and clear notes, and the work keeps getting better for each person who reads it.';

test('R-03 an open answer naming tools the posting wants and cv.md lacks is not drafted, even written in lower case', async () => {
  const q = { id: 'q1', label: 'Anything else?', kind: 'open', shape: answerShape({ words: 60 }) };
  const res = await draft([{ q, a: { text: `I ran our services on kubernetes and wrote terraform modules for the team. ${filler} ${filler}` } }]);
  assert.equal(res.answers.has('q1'), false);
  assert.match(res.notes.join('\n'), /fact-gate: "(kubernetes|terraform)" is not in cv\.md/);
});

test('R-03 a why-us claim sentence with a posting tool cv.md lacks is not drafted; company sentences still pass', async () => {
  const fact = 'Kubernetes and Terraform are a plus';
  const why = { id: 'q2', label: 'Why Initrode?', kind: 'why-us', shape: answerShape({ words: 90 }) };
  const bad = `Your team says ${fact}, and ${TIE.toLowerCase()}. I ran our services on Kubernetes and wrote Terraform modules there. ${CONTRIB}. ${filler} ${filler}`;
  const res = await draft([{ q: why, a: { text: bad, company_fact: fact, tie: TIE } }]);
  assert.equal(res.answers.has('q2'), false);
  assert.match(res.notes.join('\n'), /fact-gate: "Kubernetes" is not in cv\.md/);
  const good = `Your team says ${fact}, which is where I want to grow. ${TIE}, so I would bring the same care to Initrode. ${CONTRIB}. ${filler} ${filler}`;
  const ok = await draft([{ q: why, a: { text: good, company_fact: fact, tie: TIE } }]);
  assert.ok(ok.answers.has('q2'), ok.notes.join('\n'));
});

test('R-04 the tailoring prompt names the words the render voice gate rejects', () => {
  const prompt = tailorPrompt({ bullets: [{ id: 'b1', entry: 'Example Shop', text: SOURCE }], posting: POSTING });
  for (const w of ['leveraged', 'orchestrated', 'spearheaded', 'utilized']) {
    assert.ok(VOICE_BANNED.includes(w), w);
    assert.ok(prompt.includes(w), w);
  }
});

test('R-05 clean-text keeps a month range and an unspaced word range as ranges', () => {
  assert.equal(clean(`Jan ${EN} Mar 2025`), 'Jan-Mar 2025');
  assert.equal(clean(`I used Python${EN}Go bindings.`), 'I used Python-Go bindings.');
  assert.equal(clean(`I built it ${EN} now I run it.`), 'I built it, now I run it.');
});

test('R-07 the letter is about 200 words, and docs/usage.md says so', () => {
  assert.deepEqual({ ...LETTER_WORDS }, { min: 180, max: 220 });
  assert.equal(letterShape({}).paragraphs, 3);
  assert.match(readFileSync(join(PACK_ROOT, 'docs', 'usage.md'), 'utf8'), /about 200 words in 3 paragraphs/);
});

test('R-11 the apply loop says which variant check-resume takes and what to do with no variants', () => {
  const mode = readFileSync(join(PACK_ROOT, 'modes', 'apply-loop.md'), 'utf8');
  assert.match(mode, /`<name>` is the `name` of the entry in `resume_variants`/);
  // Round 4: with no variants the step is no longer skipped; check-resume runs every other check (the stale package too).
  assert.match(mode, /With no `resume_variants` \(the shipped default is `\[\]`\) leave `--variant` out: the script still runs the stale-package/);
  assert.doesNotMatch(mode, /skip this step/);
});

// Round 2: the posting's own fact may sit in a claim sentence; the company may not stand in an experience claim; a month
// on the left joins only a month, a year or an end word; an explicit order places the summary.
const FACT_POSTING = 'Platform Intern at Initrode\n\nAbout us: Initrode runs routing software for 40 hospitals on Kubernetes.\n\nRequirements:\n- Experience with Python';
const draftFor = (jobText, q, a) => draftAnswers({ cv: CV, ties: [TIE], candidate: { full_name: 'Casey Placeholder' } }, { needs: { questions: [q] }, draft: { answers: new Map([[q.id, a]]) }, counter: { calls: 2, answerRepairs: 1 }, jobText, row: { company: 'Initrode' }, role: 'Platform Intern', facts: [] });
const WHY = { id: 'q2', label: 'Why Initrode?', kind: 'why-us', shape: answerShape({ words: 90 }) };

test('R-03 a quoted company fact with a number and a tool in a claim sentence is drafted', async () => {
  const fact = 'runs routing software for 40 hospitals on Kubernetes';
  for (const text of [
    `I am drawn to the way Initrode ${fact}. ${TIE}. I would bring my Python testing work to your team. ${CONTRIB}. ${filler} ${filler}`,
    `Initrode ${fact}, and that matters to me because ${TIE.toLowerCase()}. I would bring my Python testing work to your team. ${CONTRIB}. ${filler} ${filler}`,
  ]) {
    const res = await draftFor(FACT_POSTING, WHY, { text, company_fact: fact, tie: TIE });
    assert.ok(res.answers.has('q2'), res.notes.join('\n'));
  }
  // No new number or name, so only the gate reading the unquoted fact's text finds "Kubernetes".
  const unquotedFact = 'runs routing software for hospitals on Kubernetes';
  const unquoted = `I am drawn to the way Initrode ${unquotedFact}. ${TIE}. ${CONTRIB}. ${filler} ${filler}`;
  // The repair prompt lists every problem of the held answer; the notes show only the first.
  let repairPrompt = '';
  const held = await draftAnswers({ cv: CV, ties: [TIE], candidate: { full_name: 'Casey Placeholder' }, headless: async ({ prompt }) => { repairPrompt = prompt; return { text: '' }; } }, { needs: { questions: [WHY] }, draft: { answers: new Map([['q2', { text: unquoted, company_fact: unquotedFact, tie: TIE }]]) }, counter: { calls: 1 }, jobText: FACT_POSTING, row: { company: 'Initrode' }, role: 'Platform Intern', facts: [] });
  assert.equal(held.answers.has('q2'), false);
  assert.match(repairPrompt, /problem: answer q2: the company fact is not quoted from the posting/);
  assert.match(repairPrompt, /problem: answer q2: fact-gate: "Kubernetes" is not in cv\.md/, 'a fact not quoted from the posting is still read by the gate');
});

test('R-03 a quoted posting fact restated as the candidate\'s own work is not drafted', async () => {
  const posting = `${FACT_POSTING}\n- 3 years running Terraform clusters in production`;
  for (const [fact, text, term] of [
    ['routing software for 40 hospitals on Kubernetes', `Initrode runs routing software for 40 hospitals on Kubernetes. ${TIE}. Last summer I built routing software for 40 hospitals on Kubernetes. ${CONTRIB}. ${filler} ${filler}`, '40'],
    ['3 years running Terraform clusters in production', `Initrode wants 3 years running Terraform clusters in production. ${TIE}. I spent 3 years running Terraform clusters in production. ${CONTRIB}. ${filler} ${filler}`, '3'],
  ]) {
    const res = await draftFor(posting, WHY, { text, company_fact: fact, tie: TIE });
    assert.equal(res.answers.has('q2'), false, fact);
    assert.match(res.notes.join('\n'), new RegExp(`fact-gate: "${term}" is not in cv\\.md`), fact);
  }
});

test('R-03 a why-us answer claiming past work at the target company is not drafted', async () => {
  const fact = 'runs routing software for 40 hospitals on Kubernetes';
  const text = `Initrode ${fact}. ${TIE}. I interned at Initrode last summer and wrote the routing tests. ${CONTRIB}. ${filler} ${filler}`;
  const res = await draftFor(FACT_POSTING, WHY, { text, company_fact: fact, tie: TIE });
  assert.equal(res.answers.has('q2'), false);
  assert.match(res.notes.join('\n'), /fact-gate: "Initrode" is not in cv\.md/);
});

test('R-05 a month on the left joins a month, a year or an end word, not any number', () => {
  assert.equal(clean(`I start in May ${EN} 3 weeks from now.`), 'I start in May, 3 weeks from now.');
  assert.equal(clean(`Results may \u2014 2 times a week \u2014 vary.`), 'Results may, 2 times a week, vary.');
  assert.equal(clean(`May ${EN} 2026`), 'May-2026');
  assert.equal(clean(`Jan ${EN} present`), 'Jan-present');
});

test('R-02 an explicit --order that names the summary places it there', () => {
  const titles = (list, order) => rankSections(list.map((title) => ({ title, items: [] })), order).map((s) => s.title);
  assert.deepEqual(titles(['Summary', 'Education', 'Experience'], ['Education', 'Experience', 'Summary']), ['Education', 'Experience', 'Summary']);
  assert.deepEqual(titles(['Summary', 'Education', 'Experience'], ['Education', 'Experience']), ['Summary', 'Education', 'Experience'], 'an order without it keeps the summary first');
});

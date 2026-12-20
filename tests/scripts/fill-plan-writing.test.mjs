// scripts/fill-plan.mjs phase 3 writing and filling: the tailoring call also writes the why-us answer and the talk notes
// the form needs, and the cover letter has its own call; a failing answer gets the one shared repair call; a why-us with no personal
// tie and a trap question are never answered; a reworded question waits for one confirmation; the exact package is saved
// (Firstname_Lastname_resume.pdf, the letter, the answers, the ids line) and is what the plan uploads; the first
// applications are shown in full; account sites are listed for one sitting. Model, render and ATS steps are fakes
// (tests/helpers/tailor-stubs.mjs); the real cover.mjs writeCover checks the letter. Fake data only.
//
// Run:  node --test --test-concurrency=1 tests/scripts/fill-plan-writing.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fillPlans, formNeeds, planRow } from '../../scripts/fill-plan.mjs';
import { writeCover } from '../../scripts/cover.mjs';
import { readBatch } from '../../lib/batch-file.mjs';
import { readMatches } from '../../lib/shared/form-answers.mjs';
import { IDS_FILE } from '../../lib/shared/app-package.mjs';
import { wordCount } from '../../lib/shared/application-writing.mjs';
import { bulletLines, tailorStubs } from '../helpers/tailor-stubs.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-03';
const TOOL = 'Software Intern, Example Robotics, Jun 2025 - Aug 2025: built a Python scheduling tool used by 3 teams';
const SQL = 'Wrote 40 SQL queries for the weekly robot fleet report';
const CV = `# Jordan Testwell\n\njordan.testwell@example.com | 555-0100\n\n## Education\n\nB.S. Computer Science, Example State University, May 2027\n\n## Experience\n\n- ${TOOL}\n- ${SQL}\n\n## Skills\n\nPython, SQL\n`;
const CANDIDATE = { full_name: 'Jordan Testwell', email: 'jordan.testwell@example.com' };
const COMPANY = 'Globex Logistics';
const ROLE = 'Software Engineering Intern';
const FACT = 'route planning software used by delivery fleets';
const POSTING = `${COMPANY} builds ${FACT} across the Midwest. Interns write Python services and SQL reports with the dispatch team.`;
const TIE = 'I grew up helping at my family delivery business on weekends';
const WHY = `Why do you want to work at ${COMPANY}? (100 words max)`;
const TRAP = 'What is your current salary?';
const FIELDS = [
  { label: 'First Name', name: 'first_name', type: 'text', required: true },
  { label: 'Email', name: 'email', type: 'email', required: true },
  { label: 'Resume/CV', name: 'resume', type: 'file', required: true },
  { label: 'Cover Letter (optional)', name: 'cover', type: 'file' },
  { label: 'How did you hear about us?', name: 'source', type: 'select', options: ['Select one', 'Job board (LinkedIn, Indeed)', 'Career fair', 'Referral'] },
  { label: WHY, name: 'why', type: 'textarea' },
  { label: TRAP, name: 'salary_now', type: 'text' },
];
const row = (n = 1, url = `https://boards.greenhouse.io/globex/jobs/${9000 + n}`) => ({ url, company: COMPANY, role: ROLE, score: 4.1, track: 'swe-intern', jobText: POSTING });

// Plain filler words in a cycle, never the same word twice in a row (the letter cleaner folds a repeated word).
const FILL = ['and', 'the', 'work', 'team', 'with', 'every', 'day', 'so', 'that', 'it', 'helps', 'people', 'plan', 'better', 'routes', 'for', 'each', 'week'];
const words = (n) => Array.from({ length: n }, (_, i) => FILL[i % FILL.length]).join(' ');
// A body-only letter of 3 paragraphs and about 200 words that names the company and the role and states only cv facts.
const LETTER = [
  // DIF-053: the company is named only in the honest opening frame; the rest says "your team".
  `I am applying for the ${ROLE} role at ${COMPANY}. Your team writes Python services for real dispatch work, and I want to help. ${words(47)}.`,
  `In my internship I built a Python scheduling tool used by 3 teams, and I wrote 40 SQL queries for the weekly robot fleet report. ${words(45)}.`,
  `I would bring that same care to your dispatch team and to each report it needs. ${words(54)}.`,
];
const answer = (fact = FACT) => `${COMPANY} builds ${fact}, and that matters to me because ${TIE.toLowerCase()}. I would bring the Python scheduling tool work I did for 3 teams to your dispatch team. ${words(52)}.`;

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'pack-fill-writing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\npresets: [software-cs]\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), `candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\npersonal_ties:\n  - "${TIE}"\n`);
  writeFileSync(join(root, 'cv.md'), CV);
  return { root, dataDir, paths: { root, dataDir, packRoot: PACK_ROOT } };
}

// A tailor reply echoing the bullets with a talk note each, plus the given letter, answers and matches.
const reply = (prompt, { letter = LETTER, answers = [{ id: 'q1', text: answer(), company_fact: FACT, tie: TIE }], matches } = {}) =>
  JSON.stringify({ bullets: bulletLines(prompt).map((b) => ({ ...b, talk: 'Walk through the Python scheduling tool and who used it.' })), letter, answers, ...(matches ? { matches } : {}) });

function stubs({ replies }) {
  const s = tailorStubs({ text: '' });
  const headless = async (opts) => {
    s.calls.push(opts);
    if (opts.step === 'review') return { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' };
    // PD-052: the cover letter has its own writing call; it gets the letter, and replies count the other calls only.
    if (opts.step === 'cover') return { text: JSON.stringify({ letter: LETTER }), usage: null, model: 'sonnet' };
    const n = s.calls.filter((c) => c.step !== 'review' && c.step !== 'cover').length;
    return { text: replies[Math.min(n, replies.length) - 1](opts), usage: null, model: 'sonnet' };
  };
  return { calls: s.calls, deps: { headless, buildResume: s.buildResume, atsCheck: s.atsCheck, renderLetter: s.renderLetter } };
}

const ctxFor = (r, deps, extra = {}) => ({
  ...deps, root: r.root, dataDir: r.dataDir, today: TODAY, batchId: `${TODAY}-apply-1`, item: 1, answers: { how_did_you_hear: 'LinkedIn' }, candidate: CANDIDATE, cv: CV,
  presets: ['software-cs'], config: { reviewer: 'on' }, ties: [TIE], comp: {}, outDir: join(r.dataDir, 'work', '1'), form: { url: row().url, fields: FIELDS }, ...extra,
});
const writes = (calls) => calls.filter((c) => c.step !== 'review' && c.step !== 'cover');
const covers = (calls) => calls.filter((c) => c.step === 'cover');

test('P3-W1 the tailoring call writes the why-us answer within its limit and the talk notes, the letter call the letter; the package is what is uploaded', async (t) => {
  const r = scratch(t);
  const s = stubs({ replies: [(o) => reply(o.prompt)] });
  const plan = await planRow(row(), ctxFor(r, s.deps));
  assert.equal(writes(s.calls).length, 1, 'one writing call besides the letter: the tailoring call');
  assert.equal(covers(s.calls).length, 1, 'the letter has its own call');
  assert.match(covers(s.calls)[0].prompt, /exactly 3 paragraphs, 180 to 220 words/);
  assert.match(writes(s.calls)[0].prompt, /\[q1\] \(why-us, 90 to 100 words\)/);
  for (const c of [...writes(s.calls), ...covers(s.calls)]) assert.doesNotMatch(c.prompt, /current salary/, 'a trap question never reaches a call');
  assert.equal(plan.inBatch, true, JSON.stringify(plan.flags));
  const why = plan.fields.find((f) => f.label === WHY);
  assert.ok(wordCount(why.value) >= 90 && wordCount(why.value) <= 100, `why-us is ${wordCount(why.value)} words`);
  assert.equal(plan.fields.find((f) => f.name === 'source').value, 'Job board (LinkedIn, Indeed)', 'the dropdown takes the form option holding the saved answer');
  assert.ok(!plan.unknown.includes(WHY), 'a drafted answer is not asked');
  assert.ok(plan.unknown.includes(TRAP) && plan.traps.includes(TRAP), 'the trap is flagged and left to the student');
  // plan.cover is the uploaded letter PDF; plan.letter is the text it was rendered from.
  assert.equal(basename(plan.cover), 'Jordan_Testwell_cover_letter.pdf');
  assert.match(readFileSync(plan.cover, 'utf8'), /^%PDF-/);
  const letter = plan.letter.trim();
  assert.equal(letter.split('\n\n').length, 3);
  assert.ok(wordCount(letter) >= 200 && wordCount(letter) <= 250);
  assert.equal(basename(plan.resume), 'Jordan_Testwell_resume.pdf');
  assert.deepEqual(plan.uploads.map((u) => basename(u.path)).sort(), ['Jordan_Testwell_cover_letter.pdf', 'Jordan_Testwell_resume.pdf']);
  assert.ok(Object.keys(plan.talk).length >= 1, 'a talk note per bullet');
  const manifest = JSON.parse(readFileSync(plan.package, 'utf8'));
  assert.match(manifest.letterId, /^l[0-9a-f]{10}$/);
  assert.equal(manifest.answerIds[0].label, WHY);
  const ids = readFileSync(join(r.dataDir, IDS_FILE), 'utf8').trim().split('\n');
  assert.equal(ids.length, 2, 'the ids header and one line for this application');
  assert.ok(plan.full && existsSync(plan.full), 'a first application is shown in full');
  assert.match(readFileSync(plan.full, 'utf8'), /## Drafted answers/);
  assert.ok(plan.baseLetter?.text.includes('[Company]'), 'the base letter is shown the first time');
});

test('P3-W2 a why-us answer with a company fact not in the posting gets the one shared repair call; the review is the third call', async (t) => {
  const r = scratch(t);
  const s = stubs({ replies: [
    (o) => reply(o.prompt, { answers: [{ id: 'q1', text: answer('an award-winning culture'), company_fact: 'Globex Logistics won an award in 2025', tie: TIE }] }),
    () => JSON.stringify({ answers: [{ id: 'q1', text: answer(), company_fact: FACT, tie: TIE }] }),
  ] });
  const plan = await planRow(row(), ctxFor(r, s.deps));
  assert.equal(writes(s.calls).length, 2, 'write plus one repair');
  assert.match(writes(s.calls)[1].prompt, /problem: answer q1: the company fact is not quoted from the posting/);
  assert.equal(s.calls.filter((c) => c.step === 'review').length, 1);
  assert.equal(plan.fields.find((f) => f.label === WHY).value.includes(FACT), true);
  assert.equal(plan.writingCalls, 3, 'the tailoring call, its one repair and the letter call');
});

// The personal tie is optional (checkAnswer): a why-us with no tie on file goes to the writing call like any other, and
// no note asks for a tie.
test('P3-W3 a why-us with no personal tie on file is still sent to the writing call; an answer still failing after repair is asked', async (t) => {
  const r = scratch(t);
  const s = stubs({ replies: [(o) => reply(o.prompt, { answers: [] })] });
  const plan = await planRow(row(), ctxFor(r, s.deps, { ties: [] }));
  assert.match(writes(s.calls)[0].prompt, /why-us/);
  assert.ok(!plan.notes.some((n) => /needs a personal tie/.test(n)), JSON.stringify(plan.notes));
  const r2 = scratch(t);
  const bad = () => reply('', { answers: [{ id: 'q1', text: answer(), company_fact: 'nothing like this', tie: TIE }] });
  const s2 = stubs({ replies: [(o) => reply(o.prompt, { answers: [{ id: 'q1', text: answer(), company_fact: 'nothing like this', tie: TIE }] }), bad] });
  const plan2 = await planRow(row(), ctxFor(r2, s2.deps));
  assert.equal(writes(s2.calls).length, 2);
  assert.ok(plan2.unknown.includes(WHY), 'still failing: the student answers it');
  assert.ok(plan2.notes.some((n) => /not drafted/.test(n)));
});

test('P3-W4 a reworded question the call matched to a saved answer waits for one confirmation', async (t) => {
  const r = scratch(t);
  const fields = [...FIELDS.slice(0, 4), { label: 'Can you start work in the US without a visa?', name: 'visa', type: 'text' }];
  const answers = { questions: { 'are you able to work in the us without sponsorship': 'Yes' } };
  const needs = formNeeds([fields[4]], { ties: [TIE], answers });
  assert.equal(needs.matches.unknown.length, 1);
  const s = stubs({ replies: [(o) => reply(o.prompt, { answers: [], matches: [{ id: 'u1', saved: 's1' }] })] });
  const plan = await planRow(row(), ctxFor(r, s.deps, { answers, form: { url: row().url, fields }, learnedOn: false }));
  assert.match(writes(s.calls)[0].prompt, /MATCHES/);
  const pending = Object.values(readMatches(r.dataDir).pending);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].key, 'questions.are you able to work in the us without sponsorship');
  assert.ok(plan.unknown.includes('Can you start work in the US without a visa?'), 'not filled until confirmed');
  // APPLY-18: with T3 off the note never asks for a confirmation it cannot save.
  const note = plan.notes.find((n) => /reworded question/.test(n));
  assert.match(note, /learned maps \(T3\) are off, so they wait in profile-answers\.mjs matches and a confirmation is saved only once T3 is on/);
  assert.doesNotMatch(note, /confirm once/);
  const r2 = scratch(t);
  const s2 = stubs({ replies: [(o) => reply(o.prompt, { answers: [], matches: [{ id: 'u1', saved: 's1' }] })] });
  const plan2 = await planRow(row(), ctxFor(r2, s2.deps, { answers, form: { url: row().url, fields }, learnedOn: true }));
  assert.ok(plan2.notes.some((n) => /reworded question\(s\) match a saved answer; confirm once with profile-answers\.mjs matches$/.test(n)), JSON.stringify(plan2.notes));
});

test('P3-W5 fillPlans lists account sites for one sitting and the batch page points the first applications to their full view', async (t) => {
  const r = scratch(t);
  const s = stubs({ replies: [(o) => reply(o.prompt)] });
  const url = 'https://globex.wd5.myworkdayjobs.com/en-US/careers/job/Intern_1';
  const said = [];
  const res = await fillPlans({ paths: r.paths, rows: [row(1, url)], today: TODAY, deps: { ...s.deps, fieldsFor: () => FIELDS, runId: 'w5' }, say: (l) => said.push(l) });
  assert.equal(res.ready, 1, said.join('\n'));
  assert.ok(existsSync(join(r.dataDir, 'account-sitting.md')));
  assert.match(readFileSync(join(r.dataDir, 'account-sitting.md'), 'utf8'), /myworkdayjobs/);
  const md = readFileSync(join(r.dataDir, 'batches', `${res.ids[0]}.md`), 'utf8');
  assert.match(md, /read in full before you say submit: .*full\.md/);
  assert.ok(readBatch(r.dataDir, res.ids[0]).items[0].account);
  assert.ok(said.some((l) => /your base letter \(shown once/.test(l)));
});

test('DIF-050 a fill-plan run puts the modes/_custom.md Writing Rules into the writing prompt and passes them to writeCover', async (t) => {
  const r = scratch(t);
  mkdirSync(join(r.root, 'modes'), { recursive: true });
  writeFileSync(join(r.root, 'modes', '_custom.md'), '# House rules\n\n## Writing Rules\n\n- Never use the word passionate.\n\n## Other\n\n- Not a writing rule.\n');
  const s = stubs({ replies: [(o) => reply(o.prompt)] });
  const covers = [];
  const spy = async (opts) => {
    covers.push(opts);
    return writeCover(opts);
  };
  const said = [];
  const res = await fillPlans({ paths: r.paths, rows: [row()], today: TODAY, deps: { ...s.deps, writeCover: spy, fieldsFor: () => FIELDS, runId: 'w50' }, say: (l) => said.push(l) });
  assert.equal(res.ready, 1, said.join('\n'));
  const prompt = writes(s.calls)[0].prompt;
  assert.match(prompt, /## Writing Rules\n\n- Never use the word passionate\./);
  assert.doesNotMatch(prompt, /Not a writing rule/);
  assert.equal(covers.length, 1, 'the form has a cover slot, so writeCover runs once');
  assert.equal(covers[0].rules, '## Writing Rules\n\n- Never use the word passionate.');
});

test('P3-W6 EEO, health and accommodation questions never reach the writing call or the reworded matches; negated saved answers pick No', async (t) => {
  const r = scratch(t);
  const protectedFields = [
    { label: 'How would you describe your gender identity?', name: 'gid', type: 'textarea' },
    { label: 'Please describe your racial background', name: 'race', type: 'textarea' },
    { label: 'Will you require a reasonable accommodation during the interview process? If so, please describe.', name: 'acc', type: 'textarea' },
    { label: 'Tell us about any health conditions that may affect your work', name: 'health', type: 'textarea' },
    { label: 'Do you identify as LGBTQ+?', name: 'lgbt', type: 'select', options: ['Select', 'Yes', 'No', 'Prefer not to say'] },
    { label: 'Are you a protected veteran?', name: 'vet', type: 'select', options: ['Select...', 'Yes', 'No', 'Prefer not to say'] },
    { label: 'Will you now or in the future require visa sponsorship?', name: 'spons', type: 'select', options: ['Yes', 'No'] },
  ];
  const fields = [...FIELDS.slice(0, 4), ...protectedFields];
  const answers = { how_did_you_hear: 'LinkedIn', requires_sponsorship: 'I do not require sponsorship', eeo: { veteran: 'I am not a protected veteran' }, questions: { 'when can you start': 'June 2027', 'do you have a disability': 'No' } };
  const needs = formNeeds(protectedFields.map((f) => ({ ...f, key: null })), { ties: [TIE], answers });
  assert.deepEqual(needs.questions, [], 'nothing protected is drafted');
  assert.ok(!needs.matches || needs.matches.saved.every((sv) => !/disability/.test(sv.label)), 'a protected saved question is never a match target');
  assert.ok(!needs.matches || needs.matches.unknown.every((u) => !/gender|racial|LGBTQ|accommodation|health/i.test(u.label)), 'a protected question is never offered for matching');
  const s = stubs({ replies: [(o) => reply(o.prompt, { answers: [] })] });
  // US only, since the sponsorship question names no country.
  const plan = await planRow({ ...row(), location: 'Austin, TX' }, ctxFor(r, s.deps, { answers, form: { url: row().url, fields } }));
  for (const c of writes(s.calls)) assert.doesNotMatch(c.prompt, /gender|racial|LGBTQ|accommodation|health conditions|veteran/i);
  assert.equal(plan.fields.find((f) => f.name === 'vet').value, 'No', 'a negated veteran answer picks No');
  assert.equal(plan.fields.find((f) => f.name === 'spons').value, 'No', 'a negated sponsorship answer picks No');
  for (const name of ['gid', 'race', 'acc', 'health', 'lgbt']) assert.equal(plan.fields.find((f) => f.name === name).value, undefined, name);
  assert.ok(plan.unknown.includes(protectedFields[2].label), 'the accommodation question is left for the student');
});

test('P3-W7 the one review call also reviews every drafted answer; an answer it marks ungrounded is dropped and asked', async (t) => {
  const r = scratch(t);
  const s = stubs({ replies: [(o) => reply(o.prompt)] });
  const review = [];
  const headless = async (opts) => {
    if (opts.step === 'review') {
      review.push(opts.prompt);
      return { text: 'UNGROUNDED answer | [a1] grew up helping | WHY: not in CV\nVERDICT: REVISE', usage: null, model: 'sonnet' };
    }
    return s.deps.headless(opts);
  };
  const plan = await planRow(row(), ctxFor(r, { ...s.deps, headless }));
  assert.equal(review.length, 1, 'still one review call');
  assert.match(review[0], /<<<DRAFT ANSWERS [0-9a-f]{16}>>>[\s\S]*\[a1\] Why do you want to work at Globex Logistics\?/);
  assert.match(review[0], /EDIT <resume\|cover\|answer>/);
  assert.equal(plan.fields.find((f) => f.label === WHY).value, undefined, 'the flagged answer is not filled');
  assert.ok(plan.unknown.includes(WHY));
  assert.ok(plan.notes.some((n) => /reviewer could not ground the answer/.test(n)));
  assert.ok(!plan.drafted.some((d) => d.label === WHY));
});

test('P3-W7b a review line with a list prefix ("- UNGROUNDED answer") still drops that answer', async (t) => {
  const r = scratch(t);
  const s = stubs({ replies: [(o) => reply(o.prompt)] });
  const headless = async (opts) => (opts.step === 'review' ? { text: '- UNGROUNDED answer | [a1] grew up helping | WHY: not in CV\n* EDIT answer | [a1] FIND: x | REPLACE: | WHY: y\nVERDICT: REVISE', usage: null, model: 'sonnet' } : s.deps.headless(opts));
  const plan = await planRow(row(), ctxFor(r, { ...s.deps, headless }));
  assert.equal(plan.fields.find((f) => f.label === WHY).value, undefined);
  assert.ok(plan.unknown.includes(WHY));
  assert.equal(plan.selfCheck.ok, false);
});

test('AP-2 a weak answer the reviewer EDITs (no ungrounded claim) is dropped and asked, and the plan still enters the batch', async (t) => {
  const r = scratch(t);
  const s = stubs({ replies: [(o) => reply(o.prompt)] });
  const headless = async (opts) => (opts.step === 'review' ? { text: 'GROUNDED answer | [a1] Python scheduling tool | SOURCE: CV | QUOTE: built a Python scheduling tool\nEDIT answer | [a1] FIND: that matters to me | REPLACE: | WHY: does not say why this company\nVERDICT: REVISE', usage: null, model: 'sonnet' } : s.deps.headless(opts));
  const plan = await planRow(row(), ctxFor(r, { ...s.deps, headless }));
  assert.equal(plan.fields.find((f) => f.label === WHY).value, undefined, 'the weak answer is not filled');
  assert.ok(plan.unknown.includes(WHY), 'it is asked');
  assert.equal(plan.selfCheck.ok, true, JSON.stringify(plan.selfCheck.flags));
  assert.equal(plan.inBatch, true);
});

test('P3-W8 only a cover-letter slot gets the letter; a recommendation or reference upload is left for the student', async (t) => {
  const r = scratch(t);
  const fields = [...FIELDS.slice(0, 4), { label: 'Letter of recommendation', name: 'rec', type: 'file' }, { label: 'Reference letter (optional)', name: 'ref', type: 'file' }];
  const s = stubs({ replies: [(o) => reply(o.prompt, { answers: [] })] });
  const plan = await planRow(row(), ctxFor(r, s.deps, { form: { url: row().url, fields } }));
  const recField = plan.fields.find((f) => f.name === 'rec');
  assert.equal(recField.slot ?? null, null);
  assert.equal(plan.uploads.length, 2, 'resume and cover letter only');
  assert.ok(plan.unknown.includes('Letter of recommendation'));
});

test('P3-W9 the package keeps each why-us answer with its posting fact, the posting link and the tie', async (t) => {
  const r = scratch(t);
  const s = stubs({ replies: [(o) => reply(o.prompt)] });
  const plan = await planRow(row(), ctxFor(r, s.deps));
  const saved = JSON.parse(readFileSync(join(plan.package, '..', 'answers.json'), 'utf8'));
  const why = saved.drafted.find((d) => d.label === WHY);
  assert.equal(why.company_fact, FACT);
  assert.equal(why.tie, TIE);
  assert.equal(why.source, row().url);
});

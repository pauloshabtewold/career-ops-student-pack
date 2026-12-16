// Round-3 writing: the drafted answers have their own repair call, so a why-us that fails after the resume repair used
// the job's repair slot is still repaired (and a usage cap on that call leaves the answer to the student instead of
// holding the job); a letter written with no why-us fact quotes its own company fact from the posting, checked as
// quoted before paragraph 1 may carry it. Model, render and ATS steps are fakes. Fake data only.
//
// Run:  node --test --test-concurrency=1 tests/scripts/r3-writing.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planRow } from '../../scripts/fill-plan.mjs';
import { writeCover } from '../../scripts/cover.mjs';
import { UsageCapError } from '../../lib/shared/usage-cap.mjs';
import { openerFor } from '../../lib/shared/application-writing.mjs';
import { bulletLines, tailorStubs } from '../helpers/tailor-stubs.mjs';

const TODAY = '2026-12-03';
const TOOL = 'Software Intern, Example Robotics, Jun 2025 - Aug 2025: built a Python scheduling tool used by 3 teams';
const SQL = 'Wrote 40 SQL queries for the weekly robot fleet report';
const CV = `# Jordan Testwell\n\njordan.testwell@example.com | 555-0100\n\n## Education\n\nB.S. Computer Science, Example State University, May 2027\n\n## Experience\n\n- ${TOOL}\n- ${SQL}\n\n## Skills\n\nPython, SQL\n`;
const COMPANY = 'Globex Logistics';
const ROLE = 'Software Engineering Intern';
const FACT = 'route planning software used by delivery fleets';
const POSTING = `${COMPANY} builds ${FACT} across the Midwest. Interns write Python services and SQL reports with the dispatch team.`;
const TIE = 'I grew up helping at my family delivery business on weekends';
const WHY = `Why do you want to work at ${COMPANY}? (100 words max)`;
const FIELDS = [
  { label: 'First Name', name: 'first_name', type: 'text', required: true },
  { label: 'Resume/CV', name: 'resume', type: 'file', required: true },
  { label: WHY, name: 'why', type: 'textarea' },
];
const FILL = ['and', 'the', 'work', 'team', 'with', 'every', 'day', 'so', 'that', 'it', 'helps', 'people', 'plan', 'better', 'routes', 'for', 'each', 'week'];
const words = (n) => Array.from({ length: n }, (_, i) => FILL[i % FILL.length]).join(' ');
const answer = (fact = FACT) => `${COMPANY} builds ${fact}, and that matters to me because ${TIE.toLowerCase()}. I would bring the Python scheduling tool work I did for 3 teams to your dispatch team. ${words(52)}.`;
const row = { url: 'https://boards.greenhouse.io/globex/jobs/9101', company: COMPANY, role: ROLE, score: 4.1, track: 'swe-intern', jobText: POSTING };

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'pack-r3-writing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\npresets: [software-cs]\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), `candidate:\n  full_name: "Jordan Testwell"\npersonal_ties:\n  - "${TIE}"\n`);
  writeFileSync(join(root, 'cv.md'), CV);
  return { root, dataDir };
}

// replies[n] answers the n-th writing call (tailoring, resume repair, answer repair); review is CLEAN.
function stubs(replies) {
  const s = tailorStubs({ text: '' });
  const headless = async (opts) => {
    s.calls.push(opts);
    if (opts.step === 'review') return { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' };
    const n = s.calls.filter((c) => c.step !== 'review' && c.step !== 'cover').length;
    const r = replies[Math.min(n, replies.length) - 1];
    return { text: typeof r === 'function' ? r(opts) : r, usage: null, model: 'sonnet' };
  };
  return { calls: s.calls, deps: { headless, buildResume: s.buildResume, atsCheck: s.atsCheck, renderLetter: s.renderLetter } };
}
const ctxFor = (r, deps) => ({
  ...deps, root: r.root, dataDir: r.dataDir, today: TODAY, batchId: `${TODAY}-apply-1`, item: 1, answers: {}, candidate: { full_name: 'Jordan Testwell' }, cv: CV,
  presets: ['software-cs'], config: { reviewer: 'on' }, ties: [TIE], comp: {}, outDir: join(r.dataDir, 'work', '1'), form: { url: row.url, fields: FIELDS },
});
const writes = (calls) => calls.filter((c) => c.step !== 'review' && c.step !== 'cover');
// The tailoring reply: every bullet gains a number the source lacks (a locked-fact failure, so the resume repair runs),
// and the why-us answer carries a company fact the posting does not hold.
const badTailor = (o) => JSON.stringify({
  bullets: bulletLines(o.prompt).map((b) => ({ ...b, text: `${b.text}, serving 900 users` })),
  answers: [{ id: 'q1', text: answer('an award-winning culture'), company_fact: 'Globex Logistics won an award in 2025', tie: TIE }],
});
const resumeRepair = (o) => JSON.stringify({ bullets: bulletLines(o.prompt).filter((b) => !/rejected|problem/.test(b.text)) });
const goodAnswer = () => JSON.stringify({ answers: [{ id: 'q1', text: answer(), company_fact: FACT, tie: TIE }] });

test('r3 the why-us answer gets its own repair call after the resume repair used the job repair slot', async (t) => {
  const r = scratch(t);
  const s = stubs([badTailor, resumeRepair, goodAnswer]);
  const plan = await planRow(row, ctxFor(r, s.deps));
  const w = writes(s.calls);
  assert.equal(w.length, 3, `tailoring, resume repair, answer repair: ${w.map((c) => c.step).join(',')}`);
  assert.match(w[1].prompt, /reworded resume bullets failed a check/);
  assert.match(w[2].prompt, /problem: answer q1: the company fact is not quoted from the posting/);
  assert.ok(plan.fields.find((f) => f.label === WHY).value.includes(FACT), JSON.stringify(plan.notes));
  assert.ok(!plan.unknown.includes(WHY));
});

test('r3 a usage cap on the answer repair leaves the answer to the student and does not hold the job', async (t) => {
  const r = scratch(t);
  const s = stubs([badTailor, resumeRepair]);
  const inner = s.deps.headless;
  const headless = async (opts) => {
    if (opts.step === 'write-repair') throw new UsageCapError('calls 180/180');
    return inner(opts);
  };
  const plan = await planRow(row, ctxFor(r, { ...s.deps, headless }));
  assert.notEqual(plan.held, true, plan.reason);
  assert.ok(plan.unknown.includes(WHY));
  assert.ok(plan.notes.some((n) => /answer repair skipped: usage cap reached/.test(n)), JSON.stringify(plan.notes));
});

// A 3-paragraph letter body of about 200 words whose opener is built on fact.
const letterWith = (opener) => [
  `${opener} ${words(55)}.`,
  `In my internship I built a Python scheduling tool used by 3 teams, and I wrote 40 SQL queries for the weekly robot fleet report. ${words(45)}.`,
  `I would bring that same care to your dispatch team and to each report it needs. ${words(54)}.`,
];
const OPENER = `Because I want to help build ${FACT}, I am applying for the ${ROLE} role at ${COMPANY}.`;
const cover = (t, replies) => {
  const r = scratch(t);
  const calls = [];
  const headless = async (opts) => {
    calls.push(opts);
    return { text: replies[Math.min(calls.length, replies.length) - 1] };
  };
  return { calls, run: () => writeCover({ cv: CV, posting: POSTING, answers: {}, company: COMPANY, role: ROLE, signature: 'Jordan Testwell', dataDir: r.dataDir, date: TODAY, headless, root: r.root, baseLetter: 'base', url: row.url }) };
};

test('r3 a letter with no why-us fact asks for its own company fact and carries it once quoted from the posting', async (t) => {
  const c = cover(t, [JSON.stringify({ letter: letterWith(OPENER), letter_fact: FACT })]);
  const res = await c.run();
  assert.equal(res.ok, true, JSON.stringify(res.flags));
  assert.equal(c.calls.length, 1);
  assert.match(c.calls[0].prompt, /"letter_fact"/);
  // Round 4: the opener shape rotates by company (openerFor); the prompt asks for this company's shape in full.
  assert.ok(c.calls[0].prompt.includes(openerFor(COMPANY).text(ROLE, COMPANY)));
  assert.ok(res.text.startsWith(OPENER));
});

test('r3 a letter fact not quoted from the posting is a hard problem the repair call fixes', async (t) => {
  const invented = 'award-winning culture loved by every driver';
  const c = cover(t, [JSON.stringify({ letter: letterWith(`Because I admire your ${invented}, I am applying for the ${ROLE} role at ${COMPANY}.`), letter_fact: invented }), JSON.stringify({ letter: letterWith(OPENER), letter_fact: FACT })]);
  const res = await c.run();
  assert.equal(c.calls.length, 2);
  assert.match(c.calls[1].prompt, /problem: letter: the company fact is not quoted from the posting/);
  assert.match(c.calls[1].prompt, /"letter_fact"/);
  assert.equal(res.ok, true, JSON.stringify(res.flags));
});

test('r3 a letter under the minimum length is repaired, and still short after it is never written', async (t) => {
  const short = JSON.stringify({ letter: [OPENER, 'I built a Python scheduling tool used by 3 teams.', 'Thank you.'], letter_fact: FACT });
  const c = cover(t, [short, short]);
  const res = await c.run();
  assert.equal(c.calls.length, 2, 'the repair call ran');
  assert.match(c.calls[1].prompt, /problem: letter: \d+ words, under 180/);
  assert.equal(res.ok, false);
  assert.ok(res.flags.some((f) => /under 180/.test(f)), JSON.stringify(res.flags));
});

// scripts/fill-plan.mjs per-job reworded tailoring (M-003): one tailor-resume call for every row with job text, a
// per-bullet locked-facts check with one repair call and restores, a held job instead of an untailored resume, the
// daily-cap admission check, soft resume notes that never flag, no T4 reuse index, and the review on the tailored
// resume for every planned row. Model, render and ATS steps are injected fakes (tests/helpers/tailor-stubs.mjs);
// no agent, browser or network runs. Fake data only.
// Shape rulings: the cv text a build renders is read from opts.cvFile inside the fake buildResume; the review prompt's
// RESUME fence is scripts/review-app.mjs buildReviewPrompt's '<<<RESUME <nonce>>>' ... '<<<END RESUME <nonce>>>'; the
// repair call is the second model call of a row that is not step 'review'; a held planRow result is { held: true,
// reason, inBatch: false }.
//
// Run:  node --test --test-concurrency=1 tests/scripts/fill-plan-rework.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fillPlans, planRow } from '../../scripts/fill-plan.mjs';
import { EXIT_WAIT } from '../../scripts/build-resume.mjs';
import { listBatches, readBatch } from '../../lib/batch-file.mjs';
import { HeadlessError } from '../../lib/headless.mjs';
import { append, ledgerRow } from '../../lib/usage-ledger.mjs';
import { bulletLines, echoReply, tailorStubs } from '../helpers/tailor-stubs.mjs';
import { loadOrSync, saveBank } from '../../lib/bank-store.mjs';
import { addCoursework } from '../../lib/shared/fill-check.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const TODAY = new Date().toISOString().slice(0, 10);
const SQL = 'Wrote 40 SQL queries for the weekly robot fleet report';
const SQL_NEW = 'Authored 40 SQL queries for the weekly robot fleet report';
const TOOL = 'Software Intern, Example Robotics, Jun 2025 - Aug 2025: built a Python scheduling tool used by 3 teams';
const APP = 'Built a budgeting app in SQL for 12 classmates';
const CV = `# Jordan Testwell\n\njordan.testwell@example.com | 555-0100 | github.com/jordan-testwell-example\n\n## Education\n\nB.S. Computer Science, Example State University, May 2027\n\n## Experience\n\n- ${TOOL}\n- ${SQL}\n\n## Projects\n\n- ${APP}\n\n## Skills\n\nPython, SQL\n`;
const CANDIDATE = { full_name: 'Jordan Testwell', email: 'jordan.testwell@example.com', phone: '555-0100' };
const posting = (company) => `${company} is hiring a Software Engineering Intern. You will build Python tools and write SQL reports for robot fleets.`;
const FIELDS = [
  { label: 'First Name', name: 'first_name', type: 'text', required: true },
  { label: 'Email', name: 'email', type: 'email', required: true },
  { label: 'Resume/CV', name: 'resume', type: 'file', required: true },
];
const COVER_FIELDS = [...FIELDS, { label: 'Cover Letter', name: 'cover_letter', type: 'file' }];
const row = (n, { company = 'Example Robotics', score = 3.6 } = {}) => ({ url: `https://boards.greenhouse.io/examplerobotics/jobs/${7000 + n}`, company, role: 'Software Engineering Intern', score, track: 'swe-intern', jobText: posting(company) });

function scratch(t, { config = '', levers = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pack-fill-rework-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), `timezone: America/Chicago\nonboarding:\n  complete: true\n${config}`);
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  if (levers) writeFileSync(join(root, 'config', 'levers.yml'), levers);
  writeFileSync(join(root, 'cv.md'), CV);
  return { root, dataDir, paths: { root, dataDir, packRoot: PACK_ROOT } };
}

// tailorStubs plus a record of every build (the cv text it rendered) and every letter.
function stubs(dataDir, { reply = null, failCheck = null, build = null } = {}) {
  const s = tailorStubs({ text: 'Dear hiring team,\n\nFake paragraph.\n\nJordan Testwell\n' });
  const builds = [];
  const covers = [];
  const headless = reply
    ? async (opts) => {
      s.calls.push(opts);
      if (opts.step === 'review') return { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' };
      const text = await reply(opts, s.calls.filter((c) => c.step !== 'review').length);
      return { text, usage: null, model: 'sonnet' };
    }
    : s.headless;
  return {
    calls: s.calls,
    builds,
    covers,
    deps: {
      fieldsFor: () => FIELDS,
      headless,
      writeCover: async (opts) => {
        covers.push(opts);
        const dir = join(dataDir, 'letters');
        mkdirSync(dir, { recursive: true });
        const path = join(dir, `letter-${covers.length}.txt`);
        writeFileSync(path, `Dear hiring team at ${opts.company},\n\nI am applying for the Software Engineering Intern role.\n\nJordan Testwell\n`);
        return path;
      },
      buildResume: async (opts) => {
        builds.push({ ...opts, cv: opts.cvFile && existsSync(opts.cvFile) ? readFileSync(opts.cvFile, 'utf8') : null });
        return build ? build(opts) : s.buildResume(opts);
      },
      atsCheck: failCheck ? async () => ({ ok: false, problems: [failCheck] }) : s.atsCheck,
      renderLetter: s.renderLetter,
    },
  };
}

const ctxFor = (r, deps, extra = {}) => ({ ...deps, root: r.root, dataDir: r.dataDir, today: TODAY, batchId: `${TODAY}-apply-1`, item: 1, answers: {}, candidate: CANDIDATE, cv: CV, presets: [], config: { reviewer: 'on' }, outDir: join(r.dataDir, 'work', String(extra.item ?? 1)), ...extra });
const modelCalls = (calls) => calls.filter((c) => c.step !== 'review');
const reviewCalls = (calls) => calls.filter((c) => c.step === 'review');
const resumeFence = (prompt) => {
  const m = /<<<RESUME ([0-9a-f]+)>>>\n([\s\S]*?)\n<<<END RESUME \1>>>/.exec(String(prompt));
  assert.ok(m, 'the review prompt has a RESUME fence');
  return m[2];
};
const idOfLine = (prompt, text) => {
  const hit = bulletLines(prompt).find((b) => b.text === text);
  assert.ok(hit, `the tailor prompt lists [<id>] ${text}`);
  return hit.id;
};
// A tailor reply that echoes the prompt's bullets, with the one whose text is `from` replaced by `to`.
const replyWith = (prompt, from, to) => JSON.stringify({ bullets: bulletLines(prompt).map((b) => (b.text === from ? { id: b.id, text: to } : b)) });
const filesUnder = (dir) => (existsSync(dir) ? readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? filesUnder(join(dir, n)) : [join(dir, n)])) : []);
const runLog = (dataDir) => (existsSync(join(dataDir, 'run-log.md')) ? readFileSync(join(dataDir, 'run-log.md'), 'utf8') : '');

// M-003-S1-vuak
test('M-003-S1-vuak normal: a 3.6-score row with job text gets one tailor-resume call, an uploaded resume with the reworded bullet, and a review prompt whose RESUME fence holds the tailored text, not cv.md', async (t) => {
  const r = scratch(t);
  const s = stubs(r.dataDir, { reply: (opts) => replyWith(opts.prompt, SQL, SQL_NEW) });
  const plan = await planRow(row(1), ctxFor(r, s.deps, { form: { url: row(1).url, fields: FIELDS } }));
  const tailor = s.calls.filter((c) => c.step === 'tailor-resume');
  assert.equal(tailor.length, 1, 'one tailor-resume call');
  assert.equal(modelCalls(s.calls).length, 1, 'no repair call when every bullet passes');
  assert.ok(s.builds.length >= 1, 'a resume was rendered');
  const rendered = s.builds.at(-1).cv;
  assert.ok(rendered.includes(SQL_NEW), 'the rendered cv carries the reworded bullet');
  assert.ok(!rendered.includes(SQL), 'the source wording is replaced');
  assert.ok(rendered.includes(TOOL), 'a bullet the reply kept unchanged stays');
  assert.equal(plan.inBatch, true, JSON.stringify(plan.flags));
  assert.ok(plan.resume && existsSync(plan.resume), `the uploaded resume exists: ${plan.resume}`);
  assert.ok(plan.uploads.some((u) => u.path === plan.resume), 'the tailored resume is the upload');
  assert.ok(String(plan.resumeText).includes(SQL_NEW) && !String(plan.resumeText).includes(SQL), 'plan.resumeText is the tailored text');
  assert.equal(plan.tailoring?.status, 'tailored');
  const review = reviewCalls(s.calls);
  assert.equal(review.length, 1, 'one review call');
  const fenced = resumeFence(review[0].prompt);
  assert.ok(fenced.includes(SQL_NEW), 'the RESUME fence holds the reworded bullet');
  assert.ok(!fenced.includes(SQL), 'the RESUME fence does not hold the cv.md wording');
});

// M-003-S2-vuak
test('M-003-S2-vuak normal: soft checks list their notes in plan.resumeChecks while plan.flags stays empty and the plan stays ready', async (t) => {
  const r = scratch(t);
  const cv = CV
    .replace('jordan.testwell@example.com | 555-0100 | github.com/jordan-testwell-example', 'jordan.testwell@example.com | 555-0100')
    .replace('## Education\n\n', '## Summary\n\nMotivated student who likes robots.\n\n## Education\n\nGPA: 2.8\n\n')
    .replace(`- ${APP}`, '- Built a budgeting app in SQL for classmates');
  writeFileSync(join(r.root, 'cv.md'), cv);
  const s = stubs(r.dataDir);
  const plan = await planRow(row(2), ctxFor(r, s.deps, { cv, form: { url: row(2).url, fields: FIELDS }, config: { reviewer: 'on', resume: { gpa_min: 3.0, links: ['github.com'], verb_repeat_max: 2 } } }));
  const notes = plan.resumeChecks?.notes ?? [];
  const has = (re) => notes.some((n) => re.test(String(n)));
  assert.ok(has(/Summary/), `summary note: ${JSON.stringify(notes)}`);
  assert.ok(has(/GPA/), `GPA note: ${JSON.stringify(notes)}`);
  assert.ok(has(/github\.com/), `missing link note: ${JSON.stringify(notes)}`);
  assert.ok(has(/number/i), `numberless bullet note: ${JSON.stringify(notes)}`);
  assert.ok(has(/fill not measured/), `an empty PDF gives a fill not measured note: ${JSON.stringify(notes)}`);
  assert.deepEqual(plan.flags, [], 'soft notes never become flags');
  assert.equal(plan.inBatch, true);
});

// M-003-S3-vuak
test('M-003-S3-vuak error: a reply that adds a number to one bullet gets exactly one repair call for that id, and a bullet still failing is restored to its source text with the plan ready', async (t) => {
  const r = scratch(t);
  let sqlId = null;
  const s = stubs(r.dataDir, {
    reply: (opts, n) => {
      if (n === 1) {
        sqlId = idOfLine(opts.prompt, SQL);
        return replyWith(opts.prompt, SQL, 'Wrote 45 SQL queries for the weekly robot fleet report');
      }
      return JSON.stringify({ bullets: [{ id: sqlId, text: 'Wrote 50 SQL queries for the weekly robot fleet report' }] });
    },
  });
  const plan = await planRow(row(3), ctxFor(r, s.deps, { form: { url: row(3).url, fields: FIELDS } }));
  const calls = modelCalls(s.calls);
  assert.equal(calls.length, 2, 'the writing call plus exactly one repair call');
  const repair = String(calls[1].prompt);
  assert.ok(repair.includes(sqlId), 'the repair prompt names the failing id');
  const others = bulletLines(calls[0].prompt).filter((b) => b.id !== sqlId).map((b) => b.id);
  assert.ok(others.length >= 2 && others.every((id) => !repair.includes(id)), 'the repair prompt asks only for the failing id');
  assert.deepEqual(plan.tailoring?.restored, [sqlId]);
  assert.equal(plan.held, undefined);
  assert.equal(plan.inBatch, true, JSON.stringify(plan.flags));
  const text = String(plan.resumeText);
  assert.ok(text.includes(SQL), 'the restored bullet is the source text');
  assert.ok(!text.includes('Wrote 45') && !text.includes('Wrote 50'), 'no changed number reaches the resume');
  assert.ok(s.builds.at(-1).cv.includes(SQL), 'the rendered cv carries the source text');
});

// M-003-S4-vuak
test('M-003-S4-vuak error: an unparsable reply twice holds the job with a held: line in fill-plan output and run-log, the next ranked row fills its slot and no resume is built for it', async (t) => {
  const r = scratch(t);
  const s = stubs(r.dataDir, { reply: (opts) => (opts.prompt.includes('Initech') ? 'Sorry, I would lead with the robot work.' : echoReply(opts.prompt)) });
  const rows = [row(41, { company: 'Initech' }), row(42, { company: 'Globex' }), row(43, { company: 'Hooli' })];
  // Which row each build belongs to: the company of the latest non-review model call before it.
  let current = null;
  const builtFor = [];
  const { headless, buildResume } = s.deps;
  s.deps.headless = async (opts) => {
    if (opts.step !== 'review') current = rows.map((x) => x.company).find((c) => String(opts.prompt).includes(c)) ?? current;
    return headless(opts);
  };
  s.deps.buildResume = async (opts) => {
    builtFor.push(current);
    return buildResume(opts);
  };
  const said = [];
  const res = await fillPlans({ paths: r.paths, rows, today: TODAY, limit: 2, deps: s.deps, say: (l) => said.push(String(l)) });
  assert.equal(res.ready, 2, said.join('\n'));
  const links = res.ids.flatMap((id) => readBatch(r.dataDir, id).items.map((it) => it.link));
  assert.deepEqual(links.sort(), [rows[1].url, rows[2].url].sort(), 'the next ranked rows fill the slots');
  const held = (l) => l.includes('held:') && l.includes('Initech') && l.includes('Software Engineering Intern');
  assert.ok(said.some(held), `a held: line in the output: ${said.join('\n')}`);
  assert.ok(runLog(r.dataDir).split('\n').some(held), `a held: line in run-log: ${runLog(r.dataDir)}`);
  assert.ok(said.some((l) => /\b1 held\b/.test(l)), `the summary counts the held row: ${said.join('\n')}`);
  assert.equal(s.builds.length, 2, 'no resume rendered for the held row');
  assert.deepEqual(builtFor, ['Globex', 'Hooli'], 'the held Initech row has no build at all: neither a tailored resume nor the untailored cv.md');
});

test('M-003-S4-vuak error: an ATS problem that survives the repair call and the no-call restore holds the row naming the problem and renders no untailored cv', async (t) => {
  const r = scratch(t);
  const s = stubs(r.dataDir, { reply: (opts) => replyWith(opts.prompt, SQL, SQL_NEW), failCheck: 'single-column: the source uses a grid of two tracks' });
  const plan = await planRow(row(44), ctxFor(r, s.deps, { form: { url: row(44).url, fields: FIELDS } }));
  assert.equal(plan.held, true, JSON.stringify(plan));
  assert.match(String(plan.reason), /single-column/);
  assert.equal(plan.inBatch, false);
  assert.equal(modelCalls(s.calls).length, 2, 'the writing call plus one repair call');
  assert.ok(s.builds.length >= 2, 'the repaired resume and the restore were rendered');
  assert.ok(s.builds.every((b) => !b.cv.includes(SQL)), 'no build renders the untailored bullet');
});

// M-003-S5-vuak
test('M-003-S5-vuak edge: with 178 calls in today\'s ledger the job is held before any model call and its Pending row in data/pipeline.md is unchanged', async (t) => {
  const r = scratch(t);
  await append(r.dataDir, Array.from({ length: 178 }, () => ledgerRow({ date: TODAY, step: 'cover', feature: 'M8', agent: 'claude', model: 'sonnet', rows: 1, usage: { input: 10, cache_read: 0, cache_write: 0, output: 0 } })));
  const one = row(5);
  const pipeline = `## Pending\n- [ ] ${one.url} | Example Robotics | Software Engineering Intern | triage=3.6\n`;
  writeFileSync(join(r.dataDir, 'pipeline.md'), pipeline);
  const s = stubs(r.dataDir);
  const said = [];
  const res = await fillPlans({ paths: r.paths, rows: [one], today: TODAY, deps: { ...s.deps, fieldsFor: () => COVER_FIELDS }, say: (l) => said.push(String(l)) });
  assert.equal(s.calls.length, 0, 'no model call');
  assert.equal(s.covers.length, 0, 'no letter');
  assert.equal(s.builds.length, 0, 'no render');
  assert.equal(res.ready, 0);
  assert.ok(said.some((l) => l.includes('held:') && l.includes('Example Robotics')), said.join('\n'));
  assert.equal(readFileSync(join(r.dataDir, 'pipeline.md'), 'utf8'), pipeline, 'the Pending row is unchanged');
});

// M-003-S6-vuak
test('M-003-S6-vuak edge: a writing call that throws a HeadlessError is retried once, and a second failure holds the job', async (t) => {
  const r = scratch(t);
  const twice = stubs(r.dataDir, { reply: () => { throw new HeadlessError('claude reported an error: overloaded'); } });
  const held = await planRow(row(61), ctxFor(r, twice.deps, { form: { url: row(61).url, fields: FIELDS } }));
  assert.equal(modelCalls(twice.calls).length, 2, 'the writing call and one retry');
  assert.equal(held.held, true, JSON.stringify(held));
  assert.equal(held.inBatch, false);
  assert.equal(twice.builds.length, 0, 'no resume rendered for a held job');

  const once = stubs(r.dataDir, { reply: (opts, n) => { if (n === 1) throw new HeadlessError('claude reported an error: overloaded'); return echoReply(opts.prompt); } });
  const ok = await planRow(row(62), ctxFor(r, once.deps, { item: 2, form: { url: row(62).url, fields: FIELDS } }));
  assert.equal(modelCalls(once.calls).length, 2, 'the failed call and the retry');
  assert.notEqual(ok.held, true);
  assert.equal(ok.inBatch, true, JSON.stringify(ok.flags));
});

// M-003-S7-vuak
test('M-003-S7-vuak keep: a form with a cover slot gets a letter and one without gets none, and a refused browser slot keeps the run waiting with no batch', async (t) => {
  const r = scratch(t);
  const withSlot = stubs(r.dataDir);
  const plan = await planRow(row(71), ctxFor(r, withSlot.deps, { form: { url: row(71).url, fields: COVER_FIELDS } }));
  assert.equal(withSlot.covers.length, 1, 'one letter for the cover slot');
  assert.ok(plan.cover && existsSync(plan.cover));
  const noSlot = stubs(r.dataDir);
  const plain = await planRow(row(72), ctxFor(r, noSlot.deps, { item: 2, form: { url: row(72).url, fields: FIELDS } }));
  assert.equal(noSlot.covers.length, 0, 'no letter without a cover slot');
  assert.ok(!plain.cover);

  const waiting = stubs(r.dataDir, { build: (opts) => ({ code: EXIT_WAIT, html: join(opts.outDir, 'resume.html'), pdf: null, error: 'waiting for a browser slot (hook exit 1)' }) });
  const said = [];
  const res = await fillPlans({ paths: r.paths, rows: [row(73), row(74)], today: TODAY, deps: { ...waiting.deps, fieldsFor: () => COVER_FIELDS }, say: (l) => said.push(String(l)) });
  assert.equal(res.code, EXIT_WAIT);
  assert.equal(waiting.builds.length, 1, 'the run stops at the first refusal');
  assert.equal(waiting.covers.length, 0, 'no letter after a refused slot');
  assert.deepEqual(listBatches(r.dataDir), []);
  assert.ok(said.some((l) => /waiting for a browser slot/.test(l)), said.join('\n'));
});

// M-003-S8-vuak
test('M-003-S8-vuak normal: with lever T4 on every row is tailored with its own call and no tailored-index.json is read or written', async (t) => {
  const r = scratch(t, { levers: 'T4: on\n' });
  // A reuse index whose entry matches both rows' job text exactly: reading it would skip their tailoring calls.
  const indexDir = join(r.dataDir, 'fill-plans');
  mkdirSync(indexDir, { recursive: true });
  const oldPdf = join(indexDir, 'old-resume.pdf');
  writeFileSync(oldPdf, '%PDF-1.4\n% old tailored build\n%%EOF\n');
  const index = `${JSON.stringify([{ jobText: posting('Example Robotics'), pdf: oldPdf }])}\n`;
  writeFileSync(join(indexDir, 'tailored-index.json'), index);
  const s = stubs(r.dataDir);
  const res = await fillPlans({ paths: r.paths, rows: [row(81), row(82)], today: TODAY, deps: s.deps, say: () => {} });
  assert.equal(res.ready, 2);
  assert.equal(s.calls.filter((c) => c.step === 'tailor-resume').length, 2, 'one tailor-resume call per row');
  for (const id of res.ids) for (const it of readBatch(r.dataDir, id).items) assert.notEqual(JSON.parse(readFileSync(it.plan, 'utf8')).resume, oldPdf, 'no plan reuses the indexed resume');
  assert.equal(readFileSync(join(indexDir, 'tailored-index.json'), 'utf8'), index, 'the index file is not written');
  assert.deepEqual(filesUnder(r.root).filter((f) => f.endsWith('tailored-index.json')), [join(indexDir, 'tailored-index.json')], 'no other index file is created');
});

// M-003-S10-vuak
test('M-003-S10-vuak normal: with the shipped config defaults the reviewer runs once for every planned row with job text', async (t) => {
  const r = scratch(t);
  const s = stubs(r.dataDir);
  const res = await fillPlans({ paths: r.paths, rows: [row(101), row(102, { score: 4.5 })], today: TODAY, deps: s.deps, say: () => {} });
  assert.equal(res.ready, 2);
  const reviews = reviewCalls(s.calls);
  assert.equal(reviews.length, 2, 'one review per planned row');
  for (const c of reviews) assert.ok(String(c.prompt).includes('robot fleets'), 'each review carries its posting');
});

// P1X-B1: a short page first takes the student's own courses as a Relevant Coursework line, then asks questions.
const fillByText = (fill) => async (built) => {
  const text = readFileSync(join(dirname(built.pdf), 'cv.md'), 'utf8');
  return { ok: true, problems: [], fill: { fill: fill(text), pages: 1 }, wraps: [] };
};

test('P1X-B1 a short page with no named courses keeps its text and lists targeted questions in resumeChecks.fillQuestions', async (t) => {
  const r = scratch(t);
  const s = stubs(r.dataDir);
  s.deps.atsCheck = fillByText(() => 0.6);
  const plan = await planRow(row(31), ctxFor(r, s.deps, { form: { url: row(31).url, fields: FIELDS } }));
  assert.equal(plan.inBatch, true, JSON.stringify(plan.flags));
  assert.ok(plan.resumeChecks.fillQuestions.length >= 3, JSON.stringify(plan.resumeChecks));
  assert.ok(plan.resumeChecks.notes.some((n) => /page fill 0\.60 \(under 0\.9\)/.test(n)));
  assert.ok(plan.resumeChecks.notes.some((n) => /question\(s\) for you in resumeChecks\.fillQuestions/.test(n)));
  assert.ok(!plan.resumeText.includes('Relevant Coursework'), 'no course was named: nothing is added');
});

test('P1X-B1 a short page with named courses renders once more with the Relevant Coursework line and keeps it', async (t) => {
  const r = scratch(t);
  const { bank } = loadOrSync({ dataDir: r.dataDir, cvText: CV });
  saveBank(r.dataDir, addCoursework(bank, 'Data Structures, Databases', { today: TODAY }).bank);
  const s = stubs(r.dataDir);
  s.deps.atsCheck = fillByText((text) => (text.includes('Relevant Coursework') ? 0.93 : 0.85));
  const plan = await planRow(row(32), ctxFor(r, s.deps, { form: { url: row(32).url, fields: FIELDS } }));
  assert.ok(plan.resumeText.includes('- Relevant Coursework: Data Structures, Databases'), plan.resumeText);
  assert.ok(s.builds.at(-1).cv.includes('Relevant Coursework'), 'the file on disk is the coursework version');
  assert.equal(plan.resumeChecks.fill, 0.93);
  assert.equal(plan.resumeChecks.fillQuestions, undefined, 'the page is full: no questions');
  assert.ok(plan.resumeChecks.notes.some((n) => /added Relevant Coursework from your own courses/.test(n)));
});

test('P1X-B1 a browser slot that turns busy after the first passing render keeps that resume (no hold, cv.md put back)', async (t) => {
  const r = scratch(t);
  const { bank } = loadOrSync({ dataDir: r.dataDir, cvText: CV });
  saveBank(r.dataDir, addCoursework(bank, 'Data Structures, Databases', { today: TODAY }).bank);
  const base = tailorStubs({ text: 'x' }).buildResume;
  let n = 0;
  const s = stubs(r.dataDir, { build: (opts) => (++n === 1 ? base(opts) : { code: 4, error: 'slot busy' }) });
  s.deps.atsCheck = fillByText(() => 0.85);
  const ctx = ctxFor(r, s.deps, { form: { url: row(33).url, fields: FIELDS } });
  const plan = await planRow(row(33), ctx);
  assert.equal(plan.inBatch, true, JSON.stringify(plan.flags));
  assert.ok(!plan.resumeText.includes('Relevant Coursework'), 'the first passing text is kept');
  assert.equal(readFileSync(join(ctx.outDir, 'cv.md'), 'utf8'), plan.resumeText, 'cv.md matches the kept resume');
  assert.ok(plan.resumeChecks.notes.some((n2) => /page fill 0\.85/.test(n2)));
});

// Moved from tests/scripts/m007-fix8-pack.test.mjs (deleted with chrome.mjs); its subject, the null-submit read kept out
// of the batch (fill-plan.mjs formRead, lib/kept-out.mjs planFinishReason), stays. Literal reads, no browser.
test('M-007-fix8-N7-2-plan fill-plan keeps a null-submit read out of the batch and names it on finish these yourself with a true, guided reason', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pack-m007-fix8-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Experience\n- Software Intern, Example Robotics: built a Python tool\n\n## Skills\nPython, SQL\n');
  const GH = 'https://boards.greenhouse.io/examplerobotics/jobs/7801';
  const GH2 = 'https://boards.greenhouse.io/examplerobotics/jobs/7802';
  const READ_FIELDS = [{ selector: '#email', id: 'email', name: 'email', type: 'email', label: 'Email' }];
  const UPLOAD_REASON = 'the resume upload sits outside the form; attach your resume and cover letter and submit it yourself';
  const NO_SUBMIT_REASON = 'no safe submit button found in the form read';
  const guided = (line) => ['Next:', 'Type:', 'Why:'].every((w) => line.includes(w));
  const jobText = `Example Robotics hires a Software Engineering Intern. Requirements: Python, SQL, testing. ${Array.from({ length: 90 }, (_, i) => `robotics${i}`).join(' ')}`;
  try {
    const calls = [];
    const lines = [];
    const reads = {
      [GH]: { fields: READ_FIELDS, form: '#application_form', submit: null, uploadOutside: true },
      [GH2]: { fields: READ_FIELDS, form: '#app', submit: null },
    };
    const deps = {
      headless: async (opts) => (opts.step === 'tailor-resume' ? { text: echoReply(opts.prompt), usage: null, model: 'sonnet' } : opts.step === 'review' ? { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' } : { text: '' }),
      writeCover: async () => {
        calls.push('writeCover');
        return join(dataDir, 'letter.txt');
      },
      buildResume: async () => {
        calls.push('buildResume');
        return { code: 1 };
      },
      atsCheck: async () => ({ ok: true, problems: [] }),
      fieldsFor: (r) => reads[r.url],
    };
    const rows = [GH, GH2].map((url) => ({ url, company: 'Example Robotics', title: 'Software Engineering Intern', score: 41, triage: 3.8, jobText }));
    const made = await fillPlans({ paths: { root, dataDir, packRoot: PACK_ROOT }, rows, today: '2026-11-23', deps, say: (l) => lines.push(l) });
    const text = lines.join('\n');
    assert.equal(made.ready, 0, text);
    assert.deepEqual(made.ids, [], 'no batch: the student is never asked to approve an item that cannot be submitted');
    const upload = lines.find((l) => l.includes(GH) && l.includes('finish these yourself'));
    assert.ok(upload && upload.includes(UPLOAD_REASON), text);
    assert.ok(guided(upload), `guided next step on the line: ${upload}`);
    const other = lines.find((l) => l.includes(GH2) && l.includes('finish these yourself'));
    assert.ok(other && other.includes(NO_SUBMIT_REASON), text);
    assert.ok(guided(other), other);
    assert.deepEqual(calls, [], 'no resume render or letter for an item that is never submitted');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

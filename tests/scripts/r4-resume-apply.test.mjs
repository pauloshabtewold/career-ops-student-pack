// Round 4 resume and apply fixes: the tailoring call reads the posting requirements first (postingExcerpt), the page fit keeps the
// last bullet naming a required posting term until nothing else can drop, and the keyword gap is asked against cv.md
// (with a separate note for terms the page fit left out) and shown on the batch line and in the "Submit?" summary.
// Model, render and ATS steps are injected fakes. Fake data only.
//
// Run:  node --test --test-concurrency=1 tests/scripts/r4-resume-apply.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { rm as rmAsync } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PAGE_READ_FORM_SCRIPT, pageFillScript } from '../../lib/shared/page-read-form.mjs';
import { evaluate, findChrome, launchArgs, openPage, waitForDevtools, withBrowser } from '../helpers/headless-chrome.mjs';
import { basename, dirname, join } from 'node:path';
import { fillPlans, planRow, resolveFields, resumeGapOf } from '../../scripts/fill-plan.mjs';
import { readRules } from '../../lib/shared/answer-rules.mjs';
import { readBatch, writeBatches } from '../../lib/batch-file.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';
import { main as gateMain, multiStep, summaryLines } from '../../scripts/apply-gate.mjs';
import { renderBatch } from '../../lib/batch-file.mjs';
import { POSTING_CHARS, dropIds, orderAndDrop, tailorPrompt } from '../../lib/shared/resume-tailor.mjs';
import { keywordReport, requiredCarrier } from '../../lib/shared/resume-checks.mjs';
import { OPENER_SHAPES, commonPhrases, letterShape, openerFor, openerStems, writingSection } from '../../lib/shared/application-writing.mjs';
import { check as gateCheck, postingTermGroups } from '../../lib/fact-gate.mjs';
import { cvBullets } from '../../lib/shared/bullet-bank.mjs';
import { bulletLines, tailorStubs } from '../helpers/tailor-stubs.mjs';

const TODAY = new Date().toISOString().slice(0, 10);
const A1 = 'Built a Python scheduling tool used by 3 teams';
const A2 = 'Wrote 40 SQL queries for the weekly robot fleet report';
const A3 = 'Set up a nightly test run for the scheduling tool';
const A4 = 'Cleaned the fleet sensor logs with Pandas for the data team';
const B1 = 'Graded 60 lab reports each week for an intro programming course';
const B2 = 'Held office hours for students learning Python';
const P1 = 'Built a route planner that picks the shortest robot path';
const CV = `# Jordan Testwell\n\njordan.testwell@example.com | 555-0100\n\n## Education\n\n### Example State University | May 2027\n- B.S. Computer Science\n\n## Experience\n\n### Software Intern, Example Robotics | Jun 2025 - Aug 2025\n- ${A1}\n- ${A2}\n- ${A3}\n- ${A4}\n\n### Lab Assistant, Example State University | Jan 2025 - May 2025\n- ${B1}\n- ${B2}\n\n## Projects\n\n### Fleet Planner | Python\n- ${P1}\n\n## Skills\n\nPython, SQL\n`;
// Worst first: A4 (the only bullet naming Pandas), A3, B2, A2.
const RANK = [A1, B1, P1, A2, B2, A3, A4];
const POSTING = 'Example Robotics is hiring a Software Engineering Intern.\n\nRequirements:\n- Experience with Pandas and Kubernetes\n- Python and SQL\n';
const CANDIDATE = { full_name: 'Jordan Testwell', email: 'jordan.testwell@example.com', phone: '555-0100' };
const FIELDS = [
  { label: 'First Name', name: 'first_name', type: 'text', required: true },
  { label: 'Resume/CV', name: 'resume', type: 'file', required: true },
];
const OVER = '❌ PDF generation failed: CV is 2 pages; the allowed maximum is 1 page. Trim lower-priority bullets, older roles, secondary projects, or the competencies strip, then regenerate. (strict page budget: --strict-pages or cv.strict_pages)';
const row = () => ({ url: 'https://boards.greenhouse.io/examplerobotics/jobs/8101', company: 'Example Robotics', role: 'Software Engineering Intern', score: 3.8, track: 'swe-intern', jobText: POSTING });

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'pack-r4-keywords-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'cv.md'), CV);
  return { root, dataDir };
}

// The first `over` builds run over one page; every build's cv text is recorded.
function stubs(over) {
  const s = tailorStubs();
  const builds = [];
  const headless = async (opts) => {
    s.calls.push(opts);
    if (opts.step === 'review') return { text: 'VERDICT: CLEAN' };
    const ranked = [...bulletLines(opts.prompt)].sort((x, y) => RANK.indexOf(x.text) - RANK.indexOf(y.text)).map((b) => ({ id: b.id, text: b.text }));
    return { text: JSON.stringify({ bullets: ranked }) };
  };
  const buildResume = async (opts) => {
    builds.push(readFileSync(opts.cvFile, 'utf8'));
    const built = await s.buildResume(opts);
    return builds.length <= over ? { ...built, code: 1, error: OVER } : built;
  };
  return { builds, deps: { fieldsFor: () => FIELDS, headless, buildResume, atsCheck: s.atsCheck } };
}
const ctxFor = (r, deps) => ({ ...deps, root: r.root, dataDir: r.dataDir, today: TODAY, batchId: `${TODAY}-apply-1`, item: 1, answers: {}, candidate: CANDIDATE, cv: CV, presets: [], config: { reviewer: 'on', resume: { max_drops: 6 } }, outDir: join(r.dataDir, 'work', '1'), form: { url: row().url, fields: FIELDS } });

test('the tailoring prompt reads the requirement sections ahead of a long blurb, so they survive the 6,000-character cut', () => {
  const blurb = `About us\n${'Example Robotics builds widgets for fleets. '.repeat(200)}`;
  const posting = `${blurb}\nRequirements\n- Pandas and Kubernetes REQ-MARKER\nBenefits:\n- dental`;
  assert.ok(posting.indexOf('REQ-MARKER') > POSTING_CHARS, 'the requirements sit past the raw cut');
  const prompt = tailorPrompt({ bullets: [{ id: 'b1', entry: 'X', text: A1 }], posting, settings: {} });
  assert.ok(prompt.includes('REQ-MARKER'), 'the tailoring prompt carries the requirements');
  assert.ok(prompt.indexOf('Requirements\n- Pandas and Kubernetes REQ-MARKER') < prompt.indexOf('Example Robotics builds widgets'), 'requirements come first');
  // A posting with no requirement heading is its first 6,000 characters, as before.
  const plain = `${'x'.repeat(POSTING_CHARS)}TAIL-PAST-CUT`;
  assert.ok(!tailorPrompt({ bullets: [{ id: 'b1', entry: 'X', text: A1 }], posting: plain, settings: {} }).includes('TAIL-PAST-CUT'));
});

test('the page fit drops a covered bullet before the only bullet naming a required term, and that one only when nothing else can go', () => {
  const carries = requiredCarrier(postingTermGroups(POSTING));
  assert.deepEqual(carries(A4), ['pandas']);
  assert.deepEqual(carries(A3), []);
  const idOf = new Map(cvBullets(CV).map((b) => [b.text, b.id]));
  const ranked = RANK.map((t) => idOf.get(t));
  const textOf = new Map([...idOf].map(([t, id]) => [id, t]));
  // Without the protect reader the lowest-ranked bullet goes first, even though it is the only one naming Pandas.
  assert.deepEqual(dropIds(CV, ranked, 1).map((id) => textOf.get(id)), [A4]);
  assert.deepEqual(dropIds(CV, ranked, 1, { carries }).map((id) => textOf.get(id)), [A3]);
  assert.deepEqual(dropIds(CV, ranked, 2, { carries }).map((id) => textOf.get(id)), [A3, B2]);
  // A third drop: the bullets left that can drop (A4 for Pandas, A2 for SQL) each carry a required term alone, so the
  // rank decides again; a fourth takes the other.
  assert.deepEqual(dropIds(CV, ranked, 3, { carries }).map((id) => textOf.get(id)), [A3, B2, A4]);
  assert.deepEqual(dropIds(CV, ranked, 4, { carries }).map((id) => textOf.get(id)), [A3, B2, A4, A2]);
  const kept = orderAndDrop(CV, ranked, { drops: 1, carries });
  assert.ok(kept.includes(`- ${A4}`) && !kept.includes(`- ${A3}`));
});

test('keywordReport asks only about terms cv.md lacks; a term the page fit cut is a separate note, never a question', () => {
  const terms = postingTermGroups(POSTING);
  const tailored = CV.replace(`- ${A4}\n`, '');
  const r = keywordReport(CV, tailored, terms);
  assert.deepEqual(r.missing, ['Kubernetes']);
  assert.equal(r.questions.length, 1);
  assert.match(r.questions[0], /requires Kubernetes\. Have you used it/);
  assert.ok(!r.questions.some((q) => /Pandas/.test(q)), 'Pandas is in cv.md: never asked');
  assert.deepEqual(r.leftOut, ['Pandas']);
});

test('planRow keeps the Pandas bullet through a one-drop page fit and asks only about Kubernetes', async (t) => {
  const r = scratch(t);
  const s = stubs(1);
  const plan = await planRow(row(), ctxFor(r, s.deps));
  assert.equal(plan.inBatch, true, JSON.stringify(plan.flags ?? plan.reason));
  assert.ok(plan.resumeText.includes(A4), 'the only bullet naming a required term stays');
  assert.ok(!plan.resumeText.includes(A3), 'a covered bullet went instead');
  assert.deepEqual(plan.resumeChecks.keywordMissing, ['Kubernetes']);
  assert.ok(!plan.resumeChecks.keywordLeftOut);
  assert.deepEqual(resumeGapOf(plan), { resumeMissing: ['Kubernetes'] });
});

test('planRow: when the Pandas bullet must go, Pandas is a "left out by the page fit" note, not a "have you used it?" question', async (t) => {
  const r = scratch(t);
  const s = stubs(4);
  const plan = await planRow(row(), ctxFor(r, s.deps));
  assert.equal(plan.inBatch, true, JSON.stringify(plan.flags ?? plan.reason));
  assert.ok(!plan.resumeText.includes(A4));
  assert.ok(!plan.resumeChecks.keywordQuestions.some((q) => /Pandas/.test(q)), plan.resumeChecks.keywordQuestions.join('\n'));
  assert.deepEqual(plan.resumeChecks.keywordLeftOut, ['Pandas']);
  assert.ok(plan.resumeChecks.notes.some((n) => /in cv\.md but left out of this resume by the page fit: Pandas/.test(n)));
});

test('the batch line and the "Submit?" summary show the resume keyword gap', () => {
  const plan = { company: 'Example Robotics', role: 'Software Engineering Intern', fields: [], resumeChecks: { keywordQuestions: ['The posting requires Kubernetes. Have you used it (a class, project, job or club)? If true, add a line naming it to cv.md (bank.mjs add for a bullet); if not, leave it off.'], keywordMissing: ['Kubernetes'], keywordLeftOut: ['Pandas'] } };
  const lines = summaryLines({ plan, read: { fields: [] } });
  const at = (x) => lines.findIndex((l) => l.includes(x));
  assert.ok(at('- missing from cv.md (resume): Kubernetes') > 0 && at('- missing from cv.md (resume)') < lines.indexOf('Submit?'), lines.join('\n'));
  assert.ok(at('The posting requires Kubernetes. Have you used it') > at('- missing from cv.md (resume)'));
  assert.ok(at('- in cv.md, left out of this resume by the page fit: Pandas') > 0);
  const page = renderBatch({ id: 'b1', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Software Engineering Intern', score: 3.8, preview: 'x', link: row().url, ...resumeGapOf(plan) }] });
  assert.match(page, /missing \(resume\): Kubernetes \(have you used it\? add to cv\.md only if true\)/);
  assert.match(page, /in cv\.md, left out by the page fit: Pandas/);
  // No gap, no lines.
  assert.ok(!summaryLines({ plan: { fields: [] }, read: { fields: [] } }).some((l) => /cv\.md \(resume\)|page fit/.test(l)));
});

// Cover letter: the opener shape rotates by company, each shape and the closing bring frame pass the fact gate, and a
// frame earlier letters repeat goes on the avoid list (never the one this letter is asked to use).
test('letter openers rotate by company, each shape passes the fact gate, and the close may name the company once', () => {
  const role = 'Software Engineering Intern';
  const cv = '# Jordan Testwell\n\n## Experience\n\n- Built a Python scheduling tool used by 3 teams\n';
  const seen = new Set();
  for (let i = 0; i < 40; i += 1) seen.add(openerFor(`Example Co ${i}`).stem);
  assert.equal(seen.size, OPENER_SHAPES.length, 'every shape is used across companies');
  assert.equal(openerFor('Globex Logistics'), openerFor(' globex logistics '), 'the same company always gets the same shape');
  const fills = ['I want to help build route planning software used by delivery fleets', 'Building route planning software used by delivery fleets is the work I want to do', 'The route planning software used by delivery fleets matters to me because it helps drivers', 'I like to build tools like the route planning software used by delivery fleets'];
  for (const [i, o] of OPENER_SHAPES.entries()) {
    const company = 'Globex Logistics';
    const first = o.text(role, company).replace(/<[^>]+>/, fills[i]);
    const text = `${first} I built a Python scheduling tool used by 3 teams.\n\nI would like to bring that same care to ${company}.`;
    assert.deepEqual(gateCheck(text, { cv, posting: `${company} builds route planning software used by delivery fleets.`, company, role }), [], `shape ${i}: ${first}`);
    const ask = writingSection({ letter: letterShape(), company: `Co ${i}`, role });
    assert.ok(ask.extra.some((l) => l.includes(openerFor(`Co ${i}`).text(role, `Co ${i}`))));
  }
  // The gate still refuses the company outside an honest frame.
  assert.notDeepEqual(gateCheck('I built a Python scheduling tool used by 3 teams. Globex Logistics is great.', { cv, posting: 'Globex Logistics builds route planning software.', company: 'Globex Logistics', role }), []);
});

test('an opener frame two earlier letters share goes on the avoid list, except the one this letter is asked to use', () => {
  const words = (n) => Array.from({ length: n }, (_, i) => ['alpha', 'beta', 'gamma', 'delta', 'omega'][i % 5] + i).join(' ');
  const prev = [`Because I like maps, I am applying for the Intern role at A Co. ${words(20)}`, `Because I like trucks, I am applying for the Analyst role at B Co. ${words(20)}`.replace('alpha', 'zeta')];
  const avoid = commonPhrases(prev);
  assert.ok(avoid.includes('i am applying for the'), avoid.join(' | '));
  const other = [...Array(40).keys()].map((i) => `Firm ${i}`).find((c) => openerFor(c).stem !== 'i am applying for the');
  const same = [...Array(40).keys()].map((i) => `Firm ${i}`).find((c) => openerFor(c).stem === 'i am applying for the');
  assert.ok(writingSection({ letter: letterShape(), company: other, role: 'Intern', avoid }).extra.some((l) => /Do not reuse these phrases.*"i am applying for the"/.test(l)));
  assert.ok(!writingSection({ letter: letterShape(), company: same, role: 'Intern', avoid }).extra.some((l) => /Do not reuse these phrases.*"i am applying for the"/.test(l)), 'never forbids its own opener');
  assert.deepEqual(openerStems('I like maps. That is why I am applying for the Intern role at A Co.'), ['that is why i am applying for the']);
});

// ATS coverage: a Handshake row still goes to "finish these yourself" and takes no fill slot, but its tailored package is
// built and its files go on the entry; with no package the fresh base resume goes there (ensureFresh runs first).
test('a Handshake row gets its tailored package files on its finish-yourself entry; with none, the checked base resume', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pack-r4-handshake-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  writeFileSync(join(root, 'cv.md'), CV);
  const HS = 'https://app.joinhandshake.com/stu/jobs/9100001';
  const HS2 = 'https://app.joinhandshake.com/stu/jobs/9100002';
  const GH = 'https://boards.greenhouse.io/examplerobotics/jobs/7301';
  const s = tailorStubs();
  const baseCalls = [];
  const basePdf = join(dataDir, 'resume', 'resume.pdf');
  mkdirSync(dirname(basePdf), { recursive: true });
  writeFileSync(basePdf, '%PDF-1.4\n%%EOF\n');
  const deps = { fieldsFor: () => null, headless: s.headless, buildResume: s.buildResume, atsCheck: s.atsCheck, renderLetter: s.renderLetter, freshBase: async (o) => { baseCalls.push(o); return { path: basePdf, rebuilt: true, reason: 'older than cv.md' }; } };
  const rows = [
    { url: HS, company: 'Example Logistics', title: 'Data Analyst Intern', score: 44, triage: 4, track: 'intern', jobText: POSTING },
    // No job text: the package cannot be built, so the base resume goes on the entry.
    { url: HS2, company: 'Example Freight', title: 'Data Intern', score: 43, triage: 4, track: 'intern', jobText: '' },
    { url: GH, company: 'Example Robotics', title: 'Software Engineering Intern', score: 41, triage: 3.8, track: 'intern', jobText: POSTING },
  ];
  try {
    const said = [];
    const res = await fillPlans({ paths: { root, dataDir, packRoot: PACK_ROOT }, rows, today: '2026-11-03', limit: 1, deps: { ...deps, fetchJob: async () => '' }, say: (l) => said.push(l) });
    const batch = readBatch(dataDir, res.ids[0]);
    assert.deepEqual(batch.items.map((i) => i.link), [GH], 'the Handshake rows took no fill slot');
    const [hs, hs2] = batch.finishYourself;
    assert.equal(hs.link, HS);
    assert.ok(hs.files?.resume && existsSync(hs.files.resume), JSON.stringify(hs));
    assert.match(basename(hs.files.resume), /^Jordan_Testwell_resume\.pdf$/);
    assert.ok(!hs.files.base);
    assert.equal(hs2.link, HS2);
    assert.deepEqual(hs2.files, { resume: basePdf, base: true }, 'one package a run (limit 1), then the base resume');
    assert.equal(baseCalls.length, 1, 'ensureFresh runs once a run, before the base resume is named');
    assert.ok(said.some((l) => /base resume rebuilt before use \(was older than cv\.md\)/.test(l)));
    const page = readFileSync(join(dataDir, 'batches', `${res.ids[0]}.md`), 'utf8');
    assert.ok(page.includes(`${HS} (Handshake: apply on Handshake yourself) | upload: ${hs.files.resume}`), page);
    assert.ok(page.includes(`| upload: ${basePdf} (your base resume; no tailored package)`), page);
    // Review r4: one of the first applications, so the Handshake package gets the same read-in-full pointer as a batch item.
    assert.ok(hs.full && existsSync(hs.full), JSON.stringify(hs));
    assert.ok(said.some((l) => l.includes(`Example Logistics | Data Analyst Intern: one of your first`) && l.includes(`read it in full before you upload it on Handshake: ${hs.full}`)), said.join('\n'));
    assert.ok(page.includes(`   read in full before you upload it: ${hs.full}`), page);
    assert.ok(!hs2.full, 'the base resume entry has no package to read');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ATS coverage: an Ashby-style yes/no question (pressed-state buttons) is filled by code when one button's text equals
// the plan value; a button that would submit the form, no equal button, or a click that does not take is left to the
// session, and nothing else is clicked.
const CHROME = findChrome();
async function inChrome(fixture, fn) {
  const profile = mkdtempSync(join(tmpdir(), 'pack-r4-yesno-'));
  const sandbox = typeof process.getuid === 'function' && process.getuid() === 0 ? ['--no-sandbox'] : [];
  const child = spawn(CHROME, [...launchArgs(profile, { headless: true }), ...sandbox, 'about:blank'], { stdio: 'ignore', detached: process.platform !== 'win32' });
  const exited = new Promise((res) => child.once('exit', res));
  const kill = (signal) => { try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, signal); } catch (err) { if (err.code !== 'ESRCH' && err.code !== 'EPERM') throw err; } };
  try {
    const { port, ready } = await waitForDevtools(profile, child.pid);
    assert.ok(ready, 'the test Chrome answered on its debugging port');
    return await withBrowser(port, async (client) => {
      const { sessionId } = await openPage(client, pathToFileURL(fixture).href);
      return fn((expression) => evaluate(client, sessionId, expression));
    });
  } finally {
    kill('SIGTERM');
    await exited;
    kill('SIGKILL');
    await rmAsync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

test('page fill clicks the Ashby-style yes/no button whose text equals the plan value, and nothing else', { skip: !CHROME && 'no Chrome binary found' }, async () => {
  const fixture = fileURLToPath(new URL('../fixtures/page-read/widgets-yesno.html', import.meta.url));
  const { read, fill, state, clicks, submitted } = await inChrome(fixture, async (run) => {
    const r = await run(PAGE_READ_FORM_SCRIPT);
    const sel = (id) => r.fields.find((f) => f.id === id)?.selector;
    const f = await run(pageFillScript([
      { label: 'Will you require visa sponsorship?', selector: sel('sp_yes'), kind: 'radio', value: 'No' },
      { label: 'Are you open to relocation?', selector: sel('rl_yes'), kind: 'radio', value: 'Maybe' },
      { label: 'Can you work weekends?', selector: sel('wk_yes'), kind: 'radio', value: 'Yes' },
      { label: "Do you have a driver's license?", selector: sel('li_yes'), kind: 'radio', value: 'Yes' },
    ]));
    return { read: r, fill: f, state: await run("[...document.querySelectorAll('button[aria-pressed]')].map((b) => b.id + '=' + b.getAttribute('aria-pressed'))"), clicks: await run('window.__clicks'), submitted: await run('window.__submitted') };
  });
  assert.ok(read.fields.some((f) => f.id === 'sp_yes' && f.type === 'radio'), JSON.stringify(read.fields));
  assert.deepEqual(fill.filled, ['Will you require visa sponsorship?']);
  const why = Object.fromEntries(fill.skipped.map((x) => [x.label, x.reason]));
  assert.equal(why['Are you open to relocation?'], 'no choice matches the plan value');
  assert.match(why['Can you work weekends?'], /widget: click it with the browser tool/, 'a button with no type="button" would submit: never clicked');
  assert.match(why["Do you have a driver's license?"], /did not take the click/);
  assert.ok(state.includes('sp_no=true') && state.includes('sp_yes=false'), state.join(' '));
  assert.deepEqual(clicks, ['sp_no', 'li_yes'], 'only the equal type=button buttons were clicked');
  assert.equal(submitted, false, 'nothing submitted the form');
});

// ATS coverage: a Workday form of several steps goes through the normal Submit gate page by page. A one-read record on
// it says to record each step with --page; the step holding Submit prints the summary, and the go-ahead is checked there.
test('a Workday multi-step form is recorded page by page and goes through the normal Submit gate', async () => {
  const r = makeRoot();
  const POSTING = 'https://exampleco.wd5.myworkdayjobs.com/en-US/External/job/Remote/Software-Intern_R-1001';
  const STEP = `${POSTING}/apply/applyManually`;
  try {
    const [id] = writeBatches(r.data, { date: '2026-12-07', kind: 'apply', items: [{ company: 'Example Co', role: 'Software Intern', score: 4.1, preview: 'Fake.', link: POSTING }] });
    mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
    writeFileSync(join(r.data, 'fill-plans', id, '1.json'), JSON.stringify({ batchId: id, item: 1, url: POSTING, link: POSTING, company: 'Example Co', role: 'Software Intern', tab: { url: POSTING }, fields: [
      { selector: '#name', label: 'Full name', kind: 'text', value: 'Jordan Testwell', source: 'profile:candidate.full_name' },
      { selector: '#email', label: 'Email', kind: 'email', value: 'jordan.testwell@example.com', source: 'profile:candidate.email' },
    ] }));
    const page1 = { url: STEP, fields: [{ selector: '#name', label: 'Full name', type: 'text', value: 'Jordan Testwell' }] };
    const page2 = { url: STEP, form: '#form', submit: '#submit', submitText: 'Submit', fields: [{ selector: '#email', label: 'Email', type: 'email', value: 'jordan.testwell@example.com' }] };
    const file = join(r.root, 'read.json');
    const record = async (read, extra = []) => {
      writeFileSync(file, JSON.stringify(read));
      const lines = [];
      const code = await gateMain(['record', '--batch-id', id, '--item', '1', '--read', file, ...extra, '--root', r.root, '--data-dir', r.data], { say: (l) => lines.push(String(l)), env: { CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '' } });
      return { code, text: lines.join('\n') };
    };
    const once = await record(page2);
    assert.equal(once.code, 3, once.text);
    assert.match(once.text, /a form of several steps \(exampleco\.wd5\.myworkdayjobs\.com\).*record --page 1, then --page 2/);
    assert.equal((await record(page1, ['--page', '1'])).code, 0);
    const last = await record(page2, ['--page', '2']);
    assert.equal(last.code, 0, last.text);
    assert.match(last.text, /Submit\?$/);
    const go = await record(page2, ['--page', '2', '--submit', '--words', 'submit it', '--go']);
    assert.equal(go.code, 0, go.text);
    assert.match(go.text, /click Submit now on item 1/);
    assert.equal(multiStep('https://boards.greenhouse.io/exampleco/jobs/1', ['https://boards.greenhouse.io/exampleco/jobs/1']), false);
  } finally {
    r.cleanup();
  }
});

// Fill plan: a required privacy acknowledgement box is listed for the session to tick only when the student saved a
// privacy_ack rule; with none it stays a question, asked once with an offer to save the rule. An attestation box is
// never ticked by the rule.
test('a required privacy box is ticked only under a saved privacy_ack rule; otherwise it is asked once with an offer to save the rule', async (t) => {
  const PRIVACY = 'I acknowledge the candidate privacy notice';
  const ATTEST = 'I certify that I am legally authorized to work and acknowledge the privacy notice';
  const fields = [
    { label: PRIVACY, name: 'privacy', type: 'checkbox', required: true },
    { label: ATTEST, name: 'attest', type: 'checkbox', required: true },
  ];
  const none = resolveFields({ url: row().url, fields }, { answers: {}, candidate: CANDIDATE, rules: readRules({}), company: 'Example Robotics' });
  assert.ok(none.unknown.includes(PRIVACY));
  assert.ok(none.notes.some((n) => n.includes(`"${PRIVACY}" is a privacy acknowledgement box: ask the student once`) && /session-fill\.mjs rule privacy_ack --input <file> --yes/.test(n)), none.notes.join('\n'));
  const saved = resolveFields({ url: row().url, fields }, { answers: {}, candidate: CANDIDATE, rules: readRules({ rules: { privacy_ack: 'accept' } }), company: 'Example Robotics' });
  const box = saved.fields.find((f) => f.label === PRIVACY);
  assert.deepEqual([box.value, box.source], ['Yes', 'rule privacy_ack']);
  assert.ok(saved.unknown.includes(ATTEST), 'an attestation is never ticked by the rule');
  assert.ok(!saved.notes.some((n) => n.includes('is a privacy acknowledgement box')));
  // planRow lists the rule-ticked box in plan.consents, which the batch line shows as a box the session ticks.
  const r = scratch(t);
  writeFileSync(join(r.root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\napplication_answers:\n  rules:\n    privacy_ack: accept\n');
  const s = stubs(0);
  const plan = await planRow(row(), { ...ctxFor(r, s.deps), answers: { rules: { privacy_ack: 'accept' } }, form: { url: row().url, fields: [...FIELDS, { label: PRIVACY, name: 'privacy', type: 'checkbox', required: true }] } });
  assert.deepEqual(plan.consents.map((c) => c.label), [PRIVACY], JSON.stringify(plan.flags));
  const page = renderBatch({ id: 'b1', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Intern', score: 4, preview: 'x', link: row().url, ticks: plan.consents.map((c) => c.label) }] });
  assert.match(page, /boxes the session ticks and shows in the summary: I acknowledge the candidate privacy notice/);
});

// Item 8: the per-company cap and employer policies match the company by companyKey, not by exact lowercase spelling.
test('R4-8 per-company cap and employer policy count "Example Robotics, Inc." and "example robotics" as one employer', async () => {
  const { evaluate } = await import('../../scripts/budget.mjs');
  const { baseConfig } = await import('../helpers/budget-harness.mjs');
  const { createClock } = await import('../../lib/clock.mjs');
  const now = new Date();
  const dateOf = (ms) => createClock({ timezone: baseConfig().timezone }).localTime(new Date(ms)).date;
  const row = (company, minsAgo) => ({ action: 'apply.submit', company, date: dateOf(now.getTime() - minsAgo * 60_000), ts: new Date(now.getTime() - minsAgo * 60_000).toISOString(), ms: now.getTime() - minsAgo * 60_000, session: 's0', detail: 'track=intern' });
  const decide = (history, config, company = 'example robotics') =>
    evaluate({ action: 'apply.submit', args: { company, score: 4.2, batch: 1, batchId: 'b1', item: 1 }, history, config, session: 's1', now });
  const capped = decide([row('Example Robotics, Inc.', 1)], baseConfig({ limits: { per_company_per_day: 1 } }));
  assert.equal(capped.status, 'refused', JSON.stringify(capped));
  assert.match(capped.reason, /submits to example robotics today: 1 of 1/);
  // A different employer still has its own slot.
  assert.equal(decide([row('Other Robotics LLC', 1)], baseConfig({ limits: { per_company_per_day: 1 } })).status, 'ok');
  const policy = baseConfig({ employer_policies: [{ company: 'EXAMPLE ROBOTICS CORP', max: 1, period_days: 30 }] });
  const old = row('Example Robotics, Inc.', 3 * 24 * 60);
  const byPolicy = decide([old], policy);
  assert.equal(byPolicy.status, 'refused', JSON.stringify(byPolicy));
  assert.match(byPolicy.reason, /employer policy allows 1 per 30 days/);
});

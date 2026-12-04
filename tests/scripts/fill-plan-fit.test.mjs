// scripts/fill-plan.mjs page fit: every bullet starts on the resume in the writing call's rank; a render that fails only
// on page overflow drops the lowest-ranked bullet and renders again, up to resume.max_drops, never emptying an entry.
// Also the overflow reader (lib/page-overflow.mjs) and build-resume's failure line. Model, render and ATS steps are
// injected fakes; the fake build reports overflow with generate-pdf's strict page-budget text. Fake data only.
//
// Run:  node --test --test-concurrency=1 tests/scripts/fill-plan-fit.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planRow } from '../../scripts/fill-plan.mjs';
import { failureLine } from '../../scripts/build-resume.mjs';
import { pageOverflow } from '../../lib/page-overflow.mjs';
import { bulletLines, tailorStubs } from '../helpers/tailor-stubs.mjs';

const TODAY = new Date().toISOString().slice(0, 10);
const A1 = 'Built a Python scheduling tool used by 3 teams';
const A2 = 'Wrote 40 SQL queries for the weekly robot fleet report';
const A3 = 'Set up a nightly test run for the scheduling tool';
const A4 = 'Cleaned the fleet sensor logs for the data team';
const B1 = 'Graded 60 lab reports each week for an intro programming course';
const B2 = 'Held office hours for students learning Python';
const P1 = 'Built a route planner that picks the shortest robot path';
const CV = `# Jordan Testwell\n\njordan.testwell@example.com | 555-0100\n\n## Education\n\n### Example State University | May 2027\n- B.S. Computer Science\n\n## Experience\n\n### Software Intern, Example Robotics | Jun 2025 - Aug 2025\n- ${A1}\n- ${A2}\n- ${A3}\n- ${A4}\n\n### Lab Assistant, Example State University | Jan 2025 - May 2025\n- ${B1}\n- ${B2}\n\n## Projects\n\n### Fleet Planner | Python\n- ${P1}\n\n## Skills\n\nPython, SQL\n`;
// The writing call's rank, best first. Worst first that is A4, A3, B2, A2; B1, A1 and P1 are each the last bullet of
// their entry once the others are gone, so at most four bullets can drop.
const RANK = [A1, B1, P1, A2, B2, A3, A4];
const CANDIDATE = { full_name: 'Jordan Testwell', email: 'jordan.testwell@example.com', phone: '555-0100' };
const FIELDS = [
  { label: 'First Name', name: 'first_name', type: 'text', required: true },
  { label: 'Email', name: 'email', type: 'email', required: true },
  { label: 'Resume/CV', name: 'resume', type: 'file', required: true },
];
const OVER = '❌ PDF generation failed: CV is 2 pages; the allowed maximum is 1 page. Trim lower-priority bullets, older roles, secondary projects, or the competencies strip, then regenerate. (strict page budget: --strict-pages or cv.strict_pages)';
const row = (n) => ({ url: `https://boards.greenhouse.io/examplerobotics/jobs/${8000 + n}`, company: 'Example Robotics', role: 'Software Engineering Intern', score: 3.8, track: 'swe-intern', jobText: 'Example Robotics is hiring a Software Engineering Intern to build Python tools and SQL reports.' });

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'pack-fill-fit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'cv.md'), CV);
  return { root, dataDir };
}

// overflowFor(n, text) says whether build n (1-based) of that cv text runs over one page; every build's cv text is
// recorded. rewrites maps a source bullet to the text every tailoring reply (writing and repair) gives it.
function stubs(overflowFor, rewrites = {}) {
  const s = tailorStubs();
  const builds = [];
  const headless = async (opts) => {
    s.calls.push(opts);
    if (opts.step === 'review') return { text: 'VERDICT: CLEAN' };
    const lines = bulletLines(opts.prompt);
    const ranked = [...lines].sort((x, y) => RANK.indexOf(x.text) - RANK.indexOf(y.text)).map((b) => ({ id: b.id, text: rewrites[b.text] ?? b.text }));
    return { text: JSON.stringify({ bullets: ranked }) };
  };
  const buildResume = async (opts) => {
    const text = readFileSync(opts.cvFile, 'utf8');
    builds.push(text);
    const built = await s.buildResume(opts);
    return overflowFor(builds.length, text) ? { ...built, code: 1, error: OVER } : built;
  };
  return { builds, calls: s.calls, deps: { fieldsFor: () => FIELDS, headless, buildResume, atsCheck: s.atsCheck } };
}

const ctxFor = (r, deps, resume = {}) => ({ ...deps, root: r.root, dataDir: r.dataDir, today: TODAY, batchId: `${TODAY}-apply-1`, item: 1, answers: {}, candidate: CANDIDATE, cv: CV, presets: [], config: { reviewer: 'on', resume }, outDir: join(r.dataDir, 'work', '1'), form: { url: row(1).url, fields: FIELDS } });
const bulletsIn = (text) => [A1, A2, A3, A4, B1, B2, P1].filter((b) => text.includes(`- ${b}`));

test('pageOverflow reads generate-pdf\'s strict page-budget failure and nothing else', () => {
  assert.deepEqual(pageOverflow(OVER), { pages: 2, max: 1 });
  assert.deepEqual(pageOverflow(['render: x', 'CV is 3 pages; the allowed maximum is 2 pages.']), { pages: 3, max: 2 });
  assert.equal(pageOverflow('render: Refusing to write the PDF outside the tracker workspace'), null);
  assert.equal(pageOverflow('single-column: the source uses a grid of two tracks'), null);
  assert.equal(pageOverflow(undefined), null);
});

test('build-resume names the cross-marked failure line, not a warning printed before it', () => {
  const stderr = `⚠️  Fact check did not run: no cv.md at /x/cv.md \u2014 this CV was not checked against your sources.\n${OVER}`;
  assert.equal(failureLine(stderr), OVER);
  assert.equal(failureLine('plain error\nmore'), 'plain error');
});

test('a resume that already fits keeps every bullet, renders once and drops nothing', async (t) => {
  const r = scratch(t);
  const s = stubs(() => false);
  const plan = await planRow(row(1), ctxFor(r, s.deps));
  assert.equal(plan.inBatch, true, JSON.stringify(plan.flags ?? plan.reason));
  assert.equal(s.builds.length, 1);
  assert.equal(bulletsIn(plan.resumeText).length, 7);
  assert.deepEqual(plan.tailoring.dropped, []);
  assert.ok(!plan.resumeChecks.notes.some((n) => /page fit/.test(n)));
});

for (const [k, gone] of [[1, [A4]], [2, [A4, A3]], [3, [A4, A3, B2]]]) {
  test(`overflow on the first ${k} render(s) drops exactly the ${k} lowest-ranked bullet(s), never emptying an entry`, async (t) => {
    const r = scratch(t);
    const s = stubs((n) => n <= k);
    const plan = await planRow(row(1), ctxFor(r, s.deps));
    assert.equal(plan.inBatch, true, JSON.stringify(plan.flags ?? plan.reason));
    assert.equal(s.builds.length, k + 1, 'one render per drop plus the one that fits');
    assert.equal(s.calls.filter((c) => c.step !== 'review').length, 1, 'an overflow costs no repair call');
    for (let i = 0; i <= k; i += 1) assert.equal(bulletsIn(s.builds[i]).length, 7 - i, `render ${i + 1} leaves out ${i}`);
    assert.deepEqual(bulletsIn(plan.resumeText).sort(), [A1, A2, A3, A4, B1, B2, P1].filter((b) => !gone.includes(b)).sort());
    for (const keep of [A1, B1, P1]) assert.ok(plan.resumeText.includes(keep), 'every entry keeps a bullet');
    assert.deepEqual(plan.tailoring.dropped, gone);
    assert.ok(plan.resumeChecks.notes.some((n) => n.startsWith(`page fit: left out ${k} lowest-ranked bullet(s)`) && gone.every((g) => n.includes(g))), JSON.stringify(plan.resumeChecks.notes));
  });
}

test('still over one page at resume.max_drops holds the job naming the cap', async (t) => {
  const r = scratch(t);
  const s = stubs(() => true);
  const plan = await planRow(row(1), ctxFor(r, s.deps, { max_drops: 2 }));
  assert.equal(plan.held, true, JSON.stringify(plan));
  assert.match(String(plan.reason), /left out 2 bullet\(s\) \(resume\.max_drops 2\)/);
  assert.ok(s.builds.every((b) => bulletsIn(b).length >= 5), 'never more than the cap left out');
  assert.equal(bulletsIn(s.builds.at(-1)).length, 5, 'the later renders keep the fitted drop count');
});

test('the fit stops when every entry is down to its last bullet, under the default cap of 6', async (t) => {
  const r = scratch(t);
  const s = stubs(() => true);
  const plan = await planRow(row(1), ctxFor(r, s.deps));
  assert.equal(plan.held, true);
  assert.match(String(plan.reason), /left out 4 bullet\(s\) \(resume\.max_drops 6\)/);
  assert.deepEqual(bulletsIn(s.builds.at(-1)).sort(), [A1, B1, P1].sort());
});

test('a non-overflow render problem keeps the repair path and drops no bullet', async (t) => {
  const r = scratch(t);
  const s = stubs(() => false);
  s.deps.atsCheck = async () => ({ ok: false, problems: ['single-column: the source uses a grid of two tracks'] });
  const plan = await planRow(row(1), ctxFor(r, s.deps));
  assert.equal(plan.held, true);
  assert.match(String(plan.reason), /single-column/);
  assert.ok(s.builds.every((b) => bulletsIn(b).length === 7), 'no bullet dropped for a non-overflow problem');
  assert.equal(s.calls.filter((c) => c.step !== 'review').length, 2, 'the writing call plus one repair call');
});

test('a restore that shortens the text refits from zero drops, so a page that now fits keeps every bullet', async (t) => {
  const r = scratch(t);
  // A rewrite more than 10% longer than its source, with no new fact, that alone pushes the page over.
  const LONG = `${A1} across the whole robot fleet floor every single week`;
  const s = stubs((n, text) => bulletsIn(text).length + (text.includes(LONG) ? 3 : 0) > 7, { [A1]: LONG });
  const plan = await planRow(row(1), ctxFor(r, s.deps, { max_drops: 1 }));
  assert.equal(plan.inBatch, true, JSON.stringify(plan.flags ?? plan.reason));
  assert.ok(s.builds.some((b) => b.includes(LONG) && bulletsIn(b).length === 6), 'the fit dropped a bullet while the long rewrite was in');
  assert.ok(!plan.resumeText.includes(LONG), 'the long rewrite went back to its source wording');
  assert.equal(bulletsIn(plan.resumeText).length, 7, 'every bullet is back once the page fits');
  assert.deepEqual(plan.tailoring.dropped, []);
});

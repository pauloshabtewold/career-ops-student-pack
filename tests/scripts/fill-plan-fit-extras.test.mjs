// scripts/fill-plan.mjs page fit when every entry is down to one bullet (review 2026-12-10, RS-3 / RSD-3): no bullet can
// drop, but an unranked one-bullet project and an Interests section the posting never names still can (fitExtras), so
// the fit takes that step before it holds the job, as personal fill-plan renderFitting does. Model, render and ATS steps
// are injected fakes; the fake build reports overflow with generate-pdf's strict page-budget text. Fake data only.
//
// Run:  node --test --test-concurrency=1 tests/scripts/fill-plan-fit-extras.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planRow } from '../../scripts/fill-plan.mjs';
import { bulletLines, tailorStubs } from '../helpers/tailor-stubs.mjs';

const TODAY = new Date().toISOString().slice(0, 10);
const A1 = 'Built a Python scheduling tool used by 3 teams';
const B1 = 'Graded 60 lab reports each week for an intro programming course';
const P1 = 'Built a route planner that picks the shortest robot path';
const P2 = 'Built a habit tracker for a class project';
const CV = `# Jordan Testwell\n\njordan.testwell@example.com | 555-0100\n\n## Education\n\n### Example State University | May 2027\n- B.S. Computer Science\n\n## Experience\n\n### Software Intern, Example Robotics | Jun 2025 - Aug 2025\n- ${A1}\n\n### Lab Assistant, Example State University | Jan 2025 - May 2025\n- ${B1}\n\n## Projects\n\n### Fleet Planner | Python\n- ${P1}\n\n### Habit Tracker | Python\n- ${P2}\n\n## Interests\n\nChess, trail running\n\n## Skills\n\nPython, SQL\n`;
const CANDIDATE = { full_name: 'Jordan Testwell', email: 'jordan.testwell@example.com', phone: '555-0100' };
const FIELDS = [
  { label: 'First Name', name: 'first_name', type: 'text', required: true },
  { label: 'Email', name: 'email', type: 'email', required: true },
  { label: 'Resume/CV', name: 'resume', type: 'file', required: true },
];
const OVER = '❌ PDF generation failed: CV is 2 pages; the allowed maximum is 1 page. Trim lower-priority bullets, older roles, secondary projects, or the competencies strip, then regenerate. (strict page budget: --strict-pages or cv.strict_pages)';
const ROW = { url: 'https://boards.greenhouse.io/examplerobotics/jobs/8101', company: 'Example Robotics', role: 'Software Engineering Intern', score: 3.8, track: 'swe-intern', jobText: 'Example Robotics is hiring a Software Engineering Intern to build Python tools and SQL reports.' };

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'pack-fill-fit-extras-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'cv.md'), CV);
  return { root, dataDir };
}

// The writing call ranks every bullet but the Habit Tracker one; a render overflows while overflowFor(text) says so.
function stubs(overflowFor) {
  const s = tailorStubs();
  const builds = [];
  const headless = async (opts) => {
    s.calls.push(opts);
    if (opts.step === 'review') return { text: 'VERDICT: CLEAN' };
    return { text: JSON.stringify({ bullets: bulletLines(opts.prompt).filter((b) => b.text !== P2) }) };
  };
  const buildResume = async (opts) => {
    const text = readFileSync(opts.cvFile, 'utf8');
    builds.push(text);
    const built = await s.buildResume(opts);
    return overflowFor(text) ? { ...built, code: 1, error: OVER } : built;
  };
  return { builds, deps: { fieldsFor: () => FIELDS, headless, buildResume, atsCheck: s.atsCheck } };
}

const ctxFor = (r, deps) => ({ ...deps, root: r.root, dataDir: r.dataDir, today: TODAY, batchId: `${TODAY}-apply-1`, item: 1, answers: {}, candidate: CANDIDATE, cv: CV, presets: [], config: { reviewer: 'on', resume: {} }, outDir: join(r.dataDir, 'work', '1'), form: { url: ROW.url, fields: FIELDS } });

test('with no bullet left to drop, the fit drops the unranked one-bullet project and Interests and fits the page', async (t) => {
  const r = scratch(t);
  const s = stubs((text) => text.includes('## Interests'));
  const plan = await planRow(ROW, ctxFor(r, s.deps));
  assert.equal(plan.inBatch, true, JSON.stringify(plan.reason ?? plan.flags));
  assert.equal(s.builds.length, 2, 'the full page, then the page without the extras');
  assert.ok(!plan.resumeText.includes('## Interests') && !plan.resumeText.includes(P2), plan.resumeText);
  for (const keep of [A1, B1, P1]) assert.ok(plan.resumeText.includes(keep), 'no ranked bullet is cut');
  assert.deepEqual(plan.tailoring.dropped, ['project: Habit Tracker', 'section: Interests']);
});

test('a page still over after the extras go is held, naming 0 bullets left out', async (t) => {
  const r = scratch(t);
  const s = stubs(() => true);
  const plan = await planRow(ROW, ctxFor(r, s.deps));
  assert.equal(plan.held, true, JSON.stringify(plan));
  assert.ok(s.builds.some((b) => !b.includes('## Interests') && !b.includes(P2)), 'the page without the extras was tried');
  assert.match(String(plan.reason), /left out 0 bullet\(s\) \(resume\.max_drops 6\)/);
});

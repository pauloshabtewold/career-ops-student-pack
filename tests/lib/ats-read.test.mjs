// tests/lib/ats-read.test.mjs: the line-structure ATS read (lib/shared/resume-read.mjs, lib/ats-read.mjs) and the
// stale-resume gate (check-resume, setup-flow). Owner brief 2026-12-07 (personal repo, ported here): a resume read with
// (a) its Education dates moved to the page end, (b) a heading glued to the contact line, (c) two skill lines merged and
// (d) a first bullet joined to its role line passed every word-level check, and a resume 4 days older than cv.md was
// sent. The misreads are real PDFs built with tests/helpers/mini-pdf.mjs whose text layer carries them, read by pdf.js;
// the clean lines are the pdf.js read of build-resume's render of templates/resume/sample-cv.md. Fake person only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { htmlStructure, lineProblems } from '../../lib/shared/resume-read.mjs';
import { PDFKIT_NOTE, RESUME_CODE, readResume } from '../../lib/ats-read.mjs';
import { parseCv, renderHtml, reportRead } from '../../scripts/build-resume.mjs';
import { checkResume } from '../../scripts/check-resume.mjs';
import { makePdf } from '../helpers/mini-pdf.mjs';

const PACK = fileURLToPath(new URL('../..', import.meta.url));
// Skill labels on, so the merged-skill-line case has two labeled lines to merge.
const CV = readFileSync(join(PACK, 'templates', 'resume', 'sample-cv.md'), 'utf8').replace(/^Python, SQL, Excel, Tableau, Git$/m, '**Languages:** Python, SQL\n**Tools:** Excel, Tableau, Git');
const HTML = renderHtml(parseCv(CV));
const CLEAN = [
  'Casey Placeholder',
  'casey.placeholder@example.edu | 415-555-0177 | linkedin.com/in/casey-placeholder-example',
  'EDUCATION',
  'Example State University Springfield, IL',
  'B.S. Information Systems, minor in Statistics Aug 2023-May 2027',
  'Coursework: databases, data structures, business analytics',
  'EXPERIENCE',
  'Sample Logistics Co Chicago, IL',
  'Data Intern Jun 2025-Aug 2025',
  '• Built a weekly shipment report in SQL and Python that the operations team reads every Monday.',
  '• Cleaned 2,000 supplier records and wrote the checks that keep new records consistent.',
  'PROJECTS',
  'Course Planner',
  '• Built a full-stack web app that suggests a four-year course plan from a degree audit.',
  'SKILLS',
  'Languages: Python, SQL',
  'Tools: Excel, Tableau, Git',
];

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pack-ats-read-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// A real PDF whose pdf.js text layer is exactly these lines (mini-pdf writes one line per T*), with the builder HTML.
function files(t, lines) {
  const dir = tmp(t);
  writeFileSync(join(dir, 'resume.pdf'), makePdf([lines.map((l) => l.replace('•', '-'))]));
  writeFileSync(join(dir, 'resume.html'), HTML);
  return { dir, pdf: join(dir, 'resume.pdf'), html: join(dir, 'resume.html') };
}
const noMac = async () => ({ ran: false, note: PDFKIT_NOTE });
const pdfjsProblems = async (t, lines) => {
  const { pdf } = files(t, lines);
  return (await readResume({ pdf, html: HTML, readers: { pdfkit: noMac } })).pdfjs.problems;
};
const edit = (lines, fn) => fn([...lines]);

test('the clean read of the sample resume passes, read for real by pdf.js from a PDF', async (t) => {
  assert.deepEqual(lineProblems(CLEAN, htmlStructure(HTML)), { problems: [], warnings: [] });
  assert.deepEqual(await pdfjsProblems(t, CLEAN), []);
});

test('(a) Education dates at the end of the page fail date-attached', async (t) => {
  const lines = edit(CLEAN, (l) => {
    l[4] = 'B.S. Information Systems, minor in Statistics';
    return [...l, 'Aug 2023-May 2027'];
  });
  const problems = await pdfjsProblems(t, lines);
  assert.deepEqual(problems, ['date-attached: "Aug 2023-May 2027" is not on the line of "B.S. Information Systems, minor in St..." (read after the SKILLS heading)']);
});

test('(b) the EDUCATION heading on the contact line fails heading-own-line', async (t) => {
  // mini-pdf does not wrap, and pdf.js drops glyphs past the page edge, so the glued line is kept short.
  const lines = edit(CLEAN, (l) => (l.splice(1, 2, `${l[1].split(" | ")[0]} EDUCATION`), l));
  const problems = await pdfjsProblems(t, lines);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0], /^heading-own-line: heading "Education" does not start its own line/);
});

test('(c) two skill lines merged fail block-not-merged', async (t) => {
  const lines = edit(CLEAN, (l) => (l.splice(15, 2, 'Languages: Python, SQL Tools: Excel, Tableau, Git'), l));
  const problems = await pdfjsProblems(t, lines);
  assert.deepEqual(problems.map((p) => p.split(';')[0]), ['block-not-merged: skill line "Tools:" is joined to the line before it']);
});

test('(d) a first bullet on its role line fails block-not-merged', async (t) => {
  const lines = edit(CLEAN, (l) => (l.splice(8, 2, `${l[8]} ${l[9].slice(2)}`), l));
  const problems = await pdfjsProblems(t, lines);
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /^block-not-merged: first bullet "Built a weekly shipment report/);
});

test('build-resume reportRead exits 1 on a pdf.js problem and 0 on a clean read, printing both readers', async (t) => {
  const bad = files(t, edit(CLEAN, (l) => (l.splice(1, 2, `${l[1].split(" | ")[0]} EDUCATION`), l)));
  const said = [];
  assert.equal(await reportRead({ ...bad, say: (l) => said.push(l), read: (o) => readResume({ ...o, readers: { pdfkit: noMac } }) }), 1);
  assert.ok(said.some((l) => l.startsWith('build-resume: ATS read failed (pdf.js content order): heading-own-line')), said.join('\n'));
  const good = files(t, CLEAN);
  said.length = 0;
  assert.equal(await reportRead({ ...good, say: (l) => said.push(l), read: (o) => readResume({ ...o, readers: { pdfkit: noMac } }) }), 0);
  assert.deepEqual(said, ['build-resume: ATS read (pdf.js): OK', `build-resume: ATS read (PDFKit): ${PDFKIT_NOTE}`]);
});

// Built after the render code (checked out earlier) but before the cv: stale only because of the cv.
const CODE_AT = Math.max(...RESUME_CODE.map((f) => statSync(f).mtimeMs)) / 1000;
const at = (file, seconds) => utimesSync(file, CODE_AT + seconds, CODE_AT + seconds);
const CONFIG = { resume_variants: [{ name: 'grad-a', track: 'newgrad', graduation: '2027-05', page_limit: 1 }] };

test('check-resume refuses a PDF older than its cv and names the newer file; a fresh one passes', async (t) => {
  const { dir, pdf, html } = files(t, CLEAN);
  const cv = join(dir, 'cv.md');
  writeFileSync(cv, CV);
  at(pdf, 5);
  at(cv, 60);
  const stale = await checkResume({ pdf, html, variant: 'grad-a', config: CONFIG, root: dir, readers: { pdfkit: noMac } });
  assert.equal(stale.code, 1);
  assert.deepEqual(stale.problems, ['stale: PDF is older than cv.md; rebuild it with build-resume.mjs before use']);
  at(cv, 2);
  const fresh = await checkResume({ pdf, html, variant: 'grad-a', config: CONFIG, root: dir, readers: { pdfkit: noMac } });
  assert.deepEqual(fresh.problems, []);
  assert.equal(fresh.pdfkit, `PDFKit read: ${PDFKIT_NOTE}`);
});

test('setup-flow rebuilds a resume older than cv.md instead of keeping it', async (t) => {
  const { setupFlow } = await import('../../scripts/setup-flow.mjs');
  const root = tmp(t);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\npresets:\n  - software-cs\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Casey Placeholder"\n  email: "casey.placeholder@example.edu"\n');
  writeFileSync(join(root, 'cv.md'), CV);
  const dataDir = join(root, 'data');
  const builds = [];
  const lines = [];
  const deps = {
    buildResume: async () => {
      builds.push(1);
      const out = join(dataDir, 'resume');
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'resume.html'), HTML);
      writeFileSync(join(out, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
      return { html: join(out, 'resume.html'), pdf: join(out, 'resume.pdf') };
    },
    atsCheck: async () => ({ ok: true, problems: [] }),
    chrome: async () => ({ code: 0 }),
    schedule: async () => ({ code: 0 }),
    say: (...a) => lines.push(a.join(' ')),
  };
  const paths = { root, dataDir, configDir: join(root, 'config'), modesDir: join(root, 'modes') };
  await setupFlow({ paths, flags: {}, today: '2026-12-08', deps });
  assert.equal(builds.length, 1);
  await setupFlow({ paths, flags: {}, today: '2026-12-08', deps });
  assert.equal(builds.length, 1, 'a fresh resume is kept');
  at(join(dataDir, 'resume', 'resume.pdf'), 5);
  at(join(root, 'cv.md'), 60);
  await setupFlow({ paths, flags: {}, today: '2026-12-08', deps });
  assert.equal(builds.length, 2, 'the stale resume was rebuilt');
  assert.ok(lines.some((l) => l.includes('setup: your resume is older than cv.md; rebuilding it')), lines.join('\n'));
});

// Review 2026-12-08: shapes a real Chrome render gave that the first version flagged on a clean read.
test('a wrapped "Title | Place" entry with its date after both lines, and a short row name used in an earlier bullet, read clean', () => {
  const html = renderHtml(parseCv('# Casey Placeholder\ncasey.placeholder@example.edu\n\n## Experience\n### Data Intern | Google | Jun 2024 - Aug 2024\n- Built a Google Sheets report\n### Undergraduate Research Assistant | Human-Computer Interaction Lab, Example State University, Department of Computing | Jan 2025 - Present\n- Ran user studies\n### Google | Jun 2023 - Aug 2023\n- Wrote tests\n'));
  const lines = [
    'Casey Placeholder', 'casey.placeholder@example.edu', 'EXPERIENCE',
    'Data Intern | Google Jun 2024 - Aug 2024', '• Built a Google Sheets report',
    'Undergraduate Research Assistant | Human-Computer Interaction Lab, Example State University,', 'Department of Computing', 'Jan 2025 - Present', '• Ran user studies',
    'Google Jun 2023 - Aug 2023', '• Wrote tests',
  ];
  assert.deepEqual(lineProblems(lines, htmlStructure(html)), { problems: [], warnings: [] });
});

test('a heading the PDF writer rewrote is unchecked (a warning), never a blocking problem', () => {
  const html = '<h2>Dean\u2019s List</h2><p>Fall 2025</p>';
  assert.deepEqual(lineProblems(["DEAN'S LIST", 'Fall 2025'], htmlStructure(html)), { problems: [], warnings: ['unchecked: 1 row(s) or line(s) not found in the text, so their placement was not checked'] });
});

test('a bullet that opens with a later row\'s name ("Google\'s ...") is not taken for that row\'s line', () => {
  const html = renderHtml(parseCv('# Casey Placeholder\ncasey.placeholder@example.edu\n\n## Experience\n### Data Intern | Example Co | Jan 2025 - May 2025\n- Google\'s Cloud team adopted the report\n- Wrote tests\n### Google | Jun 2024 - Aug 2024\n- Built a dashboard\n'));
  const lines = [
    'Casey Placeholder', 'casey.placeholder@example.edu', 'EXPERIENCE',
    'Data Intern | Example Co Jan 2025 - May 2025', "• Google's Cloud team adopted the report", '• Wrote tests',
    'Google Jun 2024 - Aug 2024', '• Built a dashboard',
  ];
  assert.deepEqual(lineProblems(lines, htmlStructure(html)), { problems: [], warnings: [] });
  // Nor a bullet that opens with the name and a space ("Google Cloud ...").
  const spaced = lines.map((l) => l.replace("Google's Cloud", 'Google Cloud'));
  const spacedHtml = renderHtml(parseCv('# Casey Placeholder\ncasey.placeholder@example.edu\n\n## Experience\n### Data Intern | Example Co | Jan 2025 - May 2025\n- Google Cloud team adopted the report\n- Wrote tests\n### Google | Jun 2024 - Aug 2024\n- Built a dashboard\n'));
  assert.deepEqual(lineProblems(spaced, htmlStructure(spacedHtml)), { problems: [], warnings: [] });
  // The same row with its dates moved away still fails.
  const moved = [...lines.slice(0, 6), 'Google', '• Built a dashboard', 'Jun 2024 - Aug 2024'];
  assert.match(lineProblems(moved, htmlStructure(html)).problems.join('\n'), /^date-attached: "Jun 2024 - Aug 2024" is not on the line of "Google"/);
});

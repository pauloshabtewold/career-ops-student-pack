// A plan built before its form was read has no fields, so the batch page says "form not read yet" (UNREAD_PREVIEW) and
// never "no cover letter slot"; modes/apply-loop.md keys on that text. Moved from the deleted
// m007-fix2-replan.test.mjs (case N2-2a), which does not depend on --replan. Resume, letter and model steps are injected
// fakes. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIELDS_DIR, readFields } from '../../lib/ats-fields.mjs';
import { readBatch } from '../../lib/batch-file.mjs';
import { UNREAD_PREVIEW, fillPlans } from '../../scripts/fill-plan.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';
import { echoReply } from '../helpers/tailor-stubs.mjs';

// Every row with job text is tailored and reviewed: the tailoring call gets the identity echo, the review a clean
// verdict, and every other step an empty reply.
const tailorAware = async (opts) => (opts.step === 'tailor-resume' ? { text: echoReply(opts.prompt), usage: null, model: 'sonnet' } : opts.step === 'review' ? { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' } : { text: '' });

const TODAY = '2026-11-03';
const LINK = 'https://boards.greenhouse.io/examplerobotics/jobs/7301';
const POSTING = 'Example Robotics hires a Software Engineering Intern. Requirements: Python, SQL and testing for robot tools.';
const ROW = { url: LINK, company: 'Example Robotics', title: 'Software Engineering Intern', score: 41, triage: 3.8, track: 'intern', jobText: POSTING };

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'pack-fill-plan-unread-'));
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

// M-007-fix2-N2-2a
test('M-007-fix2-N2-2a a plan built before its form was read shows "form not read yet" on the batch page, never "no cover letter slot"', async () => {
  const r = scratch();
  try {
    const res = await fillPlans({ paths: r.paths, rows: [ROW], today: TODAY, deps: deps(r), say: () => {} });
    const id = res.ids[0];
    const item = readBatch(r.dataDir, id).items[0];
    assert.equal(item.preview, UNREAD_PREVIEW);
    assert.equal(UNREAD_PREVIEW, 'form not read yet (fields and cover letter are added before submit)');
    assert.ok(!readFileSync(join(r.dataDir, 'batches', `${id}.md`), 'utf8').includes('no cover letter slot'));
  } finally {
    r.cleanup();
  }
});

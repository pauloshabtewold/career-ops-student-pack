// session-fill import-read: a page read (the JSON the read script returns in the student's Chrome) is saved as the
// posting's form read with its form, submit and submitText and none of the page's values, and the next fill-plan run
// builds the plan's fields from it with no browser; a plan already in a batch is filled in the session from the page.
// A file that is not a page read saves nothing. Fake data only.
//
// Run:  node --test tests/scripts/session-fill-import-read.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIELDS_DIR, formFieldsFile, readFields, readFormDoc } from '../../lib/ats-fields.mjs';
import { fillPlans } from '../../scripts/fill-plan.mjs';
import { main as sessionMain } from '../../scripts/session-fill.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';
import { echoReply } from '../helpers/tailor-stubs.mjs';

const TODAY = '2026-12-07';
const LINK = 'https://example-robotics.example/apply/7301';
const FINAL = 'https://boards.greenhouse.io/examplerobotics/jobs/7301';
const POSTING = 'Example Robotics hires a Software Engineering Intern. Requirements: Python, SQL and testing for robot tools.';
const FORM = [
  { selector: '#first_name', id: 'first_name', name: 'first_name', type: 'text', label: 'First Name', required: true },
  { selector: '#email', id: 'email', name: 'email', type: 'email', label: 'Email', required: true },
  { selector: '#resume', id: 'resume', name: 'resume', type: 'file', label: 'Resume/CV', required: true },
];
const tailorAware = async (opts) => (opts.step === 'tailor-resume' ? { text: echoReply(opts.prompt), usage: null, model: 'sonnet' } : opts.step === 'review' ? { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' } : { text: '' });

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'pack-import-read-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Experience\n- Software Intern, Example Robotics: built a Python tool\n\n## Skills\nPython, SQL\n');
  return { root, dataDir, paths: { root, dataDir, packRoot: PACK_ROOT }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const deps = (r, extra = {}) => ({
  fieldsFor: (row) => readFields(join(r.dataDir, FIELDS_DIR), row.url),
  fetchJob: async () => POSTING,
  headless: tailorAware,
  buildResume: async (o) => {
    mkdirSync(o.outDir, { recursive: true });
    writeFileSync(join(o.outDir, 'resume.html'), '<html><body>Jordan Testwell</body></html>');
    writeFileSync(join(o.outDir, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
    return { code: 0, html: join(o.outDir, 'resume.html'), pdf: join(o.outDir, 'resume.pdf') };
  },
  atsCheck: async () => ({ ok: true, problems: [] }),
  ...extra,
});
const ROW = { url: LINK, company: 'Example Robotics', title: 'Software Engineering Intern', score: 41, triage: 3.8, track: 'intern', jobText: POSTING };
const PAGE_READ = {
  url: LINK, submitText: 'Submit application', form: '#application-form', submit: '#application-form > div:nth-of-type(4) > button',
  fields: [
    { selector: '#first_name', label: 'First Name*', name: 'first_name', id: 'first_name', type: 'text', required: true, value: 'Jordan', text: '' },
    { selector: '#email', label: 'Email*', name: 'email', id: 'email', type: 'email', required: true, value: '', text: '' },
    { selector: '#resume', label: 'Resume/CV*', name: 'resume', id: 'resume', type: 'file', required: true, value: '', text: '', files: ['Jordan_Testwell_resume.pdf'] },
    { selector: '#question_2', label: 'How did you hear about this job?', name: '', id: 'question_2', type: 'combobox', required: false, value: '', text: '', options: ['LinkedIn', 'Indeed'] },
  ],
};
const run = (r, argv, lines) => sessionMain([...argv, '--root', r.root, '--data-dir', r.dataDir], { say: (l) => lines.push(l) });

test('import-read saves a page read as the form read, names the session read, and the next fill-plan builds the fields from it', async () => {
  const r = scratch();
  try {
    const file = join(r.root, 'page-read.json');
    writeFileSync(file, JSON.stringify(PAGE_READ));
    const lines = [];
    assert.equal(await run(r, ['import-read', '--read', file, '--url', LINK], lines), 0, lines.join('\n'));
    const dir = join(r.dataDir, FIELDS_DIR);
    const raw = readFileSync(formFieldsFile(dir, LINK), 'utf8');
    assert.equal(raw.includes('Jordan_Testwell_resume.pdf'), false, 'nothing the page held is saved');
    const doc = readFormDoc(dir, LINK);
    assert.deepEqual([doc.form, doc.submit, doc.submitText, doc.fields.length], [PAGE_READ.form, PAGE_READ.submit, 'Submit application', 4]);
    assert.ok(lines.some((l) => l.includes('a plan already in a batch is filled in the session from the page (session-fill.mjs answer)')), lines.join('\n'));
    assert.ok(!lines.some((l) => /--replan|refresh-fields/.test(l)), lines.join('\n'));
    const res = await fillPlans({ paths: r.paths, rows: [ROW], today: TODAY, deps: deps(r, { fieldsFor: (row) => readFormDoc(dir, row.url) }), say: () => {} });
    const plan = JSON.parse(readFileSync(join(r.dataDir, 'fill-plans', res.ids[0], '1.json'), 'utf8'));
    assert.ok(plan.fields.some((f) => f.selector === '#question_2'), JSON.stringify(plan.fields.map((f) => f.selector)));
    assert.equal(plan.submitText, 'Submit application');
  } finally {
    r.cleanup();
  }
});

test('import-read refuses a file that is not a page read and saves nothing', async () => {
  const r = scratch();
  try {
    const file = join(r.root, 'page-read.json');
    writeFileSync(file, JSON.stringify({ fields: [{ label: 'No selector' }] }));
    const lines = [];
    assert.equal(await run(r, ['import-read', '--read', file, '--url', LINK], lines), 2);
    assert.ok(lines.some((l) => l.includes('not a page read')), lines.join('\n'));
    assert.equal(existsSync(formFieldsFile(join(r.dataDir, FIELDS_DIR), LINK)), false);
    writeFileSync(file, '{ not json');
    assert.equal(await run(r, ['import-read', '--read', file, '--url', LINK], lines), 2);
  } finally {
    r.cleanup();
  }
});

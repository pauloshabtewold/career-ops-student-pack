// M-002 review fixes outside the browser: fill-plan keeps one work folder per run, stops with exit 4 and no batch on a
// refused browser slot, and uploads the letter the self-check fixed; setup-flow reads the student's lever off switch;
// a second batch approval adds items. Every resume, letter and approval step is an injected fake (the CLI case uses a
// slot command that cannot start, so nothing renders); no agent or browser runs. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fillPlans, planRow, runMain as fillPlanMain } from '../../scripts/fill-plan.mjs';
import { EXIT_WAIT } from '../../scripts/build-resume.mjs';
import { CACHE_FILE, setupFlow } from '../../scripts/setup-flow.mjs';
import { main as batchMain } from '../../scripts/batch.mjs';
import { listBatches, readBatch, writeBatches } from '../../lib/batch-file.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';
import { echoReply, fakeLetterPdf } from '../helpers/tailor-stubs.mjs';
import { fakeAgentBin, fakeAgentPath } from '../helpers/fake-agent-bin.mjs';

// Every row with job text is tailored and reviewed: the tailoring call gets the identity echo, the review a clean
// verdict, and every other step goes to the test's own stub.
const tailorAware = (base = async () => ({ text: '' })) => async (opts) => (opts.step === 'tailor-resume' ? { text: echoReply(opts.prompt), usage: null, model: 'sonnet' } : opts.step === 'review' ? { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' } : base(opts));

const TODAY = '2026-11-03';
const CV = '# Jordan Testwell\n\njordan.testwell@example.com | 555-0100\n\n## Education\nB.S. Computer Science, Example State University, May 2027\n\n## Experience\n- Software Intern, Example Robotics, Jun 2025 - Aug 2025: built a Python scheduling tool\n\n## Projects\n- Fake budgeting app in SQL\n\n## Skills\nPython, SQL\n';
const JOB_TEXT = 'Example Robotics is hiring a Software Engineering Intern. You will build Python tools and write SQL.';
const FIELDS = [
  { label: 'First Name', name: 'first_name', type: 'text', required: true },
  { label: 'Email', name: 'email', type: 'email', required: true },
  { label: 'Resume/CV', name: 'resume', type: 'file', required: true },
  { label: 'Cover Letter', name: 'cover_letter', type: 'file' },
];
const row = (n) => ({ url: `https://boards.greenhouse.io/examplerobotics/jobs/${5000 + n}`, company: 'Example Robotics', role: 'Software Engineering Intern', score: 3.6, track: 'swe-intern', jobText: JOB_TEXT });

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'pack-apply-fixes-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  writeFileSync(join(root, 'cv.md'), CV);
  return { root, dataDir, paths: { root, dataDir, packRoot: PACK_ROOT }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

// Recording fakes. buildResume writes resume.pdf into outDir, the fixed name the real build-resume uses, tagged with
// the build number; letter(n) is the letter text for the n-th cover call.
function fakes(dataDir, { letter = () => 'Dear hiring team at Example Robotics,\n\nI am applying for the Software Engineering Intern role.\n\nJordan Testwell\n', build = null } = {}) {
  const rec = { build: [], cover: [] };
  return {
    rec,
    deps: {
      fieldsFor: () => FIELDS,
      headless: tailorAware(async () => ({ text: '', usage: null, model: 'sonnet' })),
      writeCover: async (opts) => {
        rec.cover.push(opts);
        const dir = join(dataDir, 'letters');
        mkdirSync(dir, { recursive: true });
        const path = join(dir, `letter-${rec.cover.length}.txt`);
        writeFileSync(path, letter(rec.cover.length));
        return path;
      },
      buildResume: async (opts) => {
        rec.build.push(opts);
        if (build) return build(opts);
        mkdirSync(opts.outDir, { recursive: true });
        const html = join(opts.outDir, 'resume.html');
        const pdf = join(opts.outDir, 'resume.pdf');
        writeFileSync(html, '<html><body><h1>Jordan Testwell</h1></body></html>');
        writeFileSync(pdf, `%PDF-1.4\n% fake build ${rec.build.length}\n%%EOF\n`);
        return { code: 0, html, pdf };
      },
      atsCheck: async () => ({ ok: true, problems: [] }),
      renderLetter: fakeLetterPdf,
    },
  };
}

const planOf = (dataDir, id) => JSON.parse(readFileSync(readBatch(dataDir, id).items[0].plan, 'utf8'));

test('S3 a second fill-plan run on the same day never overwrites the resume an earlier batch uploads', async () => {
  const r = scratch();
  try {
    const first = await fillPlans({ paths: r.paths, rows: [row(1)], today: TODAY, deps: fakes(r.dataDir).deps, say: () => {} });
    assert.equal(first.ids.length, 1, 'first run batched its item');
    const resume1 = planOf(r.dataDir, first.ids[0]).resume;
    const before = readFileSync(resume1, 'utf8');
    const second = await fillPlans({ paths: r.paths, rows: [row(2)], today: TODAY, deps: fakes(r.dataDir).deps, say: () => {} });
    assert.equal(second.ids.length, 1, 'second run batched its item');
    const resume2 = planOf(r.dataDir, second.ids[0]).resume;
    assert.notEqual(resume2, resume1, 'each run renders into its own folder');
    assert.equal(readFileSync(resume1, 'utf8'), before, 'the first batch still uploads its own resume');
  } finally {
    r.cleanup();
  }
});

test('S4 a refused browser slot stops fill-plan with exit 4 at the first row, before any letter, and writes no batch', async () => {
  const r = scratch();
  try {
    const { rec, deps } = fakes(r.dataDir, { build: (opts) => ({ code: EXIT_WAIT, html: join(opts.outDir, 'resume.html'), pdf: null, error: 'waiting for a browser slot (hook exit 1)' }) });
    const lines = [];
    const res = await fillPlans({ paths: r.paths, rows: [row(1), row(2)], today: TODAY, deps, say: (l) => lines.push(l) });
    assert.equal(EXIT_WAIT, 4);
    assert.equal(res.code, 4);
    assert.equal(rec.build.length, 1, 'the run stops at the first refusal');
    assert.equal(rec.cover.length, 0, 'no letter model call');
    assert.deepEqual(listBatches(r.dataDir), [], 'no batch written');
    assert.ok(lines.some((l) => /waiting for a browser slot/.test(l)), lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('S4 fill-plan.mjs exits 4 and writes no batch when the browser slot command refuses', () => {
  const r = scratch();
  try {
    const rows = join(r.root, 'rows.json');
    writeFileSync(rows, JSON.stringify([row(1)]));
    // A slot command that cannot start counts as a refusal, so the real build-resume renders nothing. The tailoring call
    // before the render goes to a fake agent, never a real model.
    const env = { ...process.env, PATH: fakeAgentPath(fakeAgentBin(r.root, 'ok')), BROWSER_SLOT_CMD: 'career-ops-test-no-such-slot-command' };
    const out = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'fill-plan.mjs'), '--rows', rows, '--root', r.root, '--data-dir', r.dataDir, '--today', TODAY], { cwd: PACK_ROOT, encoding: 'utf8', env, timeout: 60000 });
    assert.equal(out.status, 4, out.stdout + out.stderr);
    assert.deepEqual(listBatches(r.dataDir), []);
  } finally {
    r.cleanup();
  }
});

test('S7 the letter file a plan uploads is the one the self-check fixed', async () => {
  const r = scratch();
  try {
    const sloppy = 'Dear hiring team at  Example Robotics,\n\nI am am applying for the Software Engineering Intern role.\n\nJordan Testwell\n';
    const { deps } = fakes(r.dataDir, { letter: () => sloppy });
    const plan = await planRow(row(1), { ...deps, root: r.root, dataDir: r.dataDir, today: TODAY, answers: {}, candidate: { full_name: 'Jordan Testwell' }, cv: CV, presets: [], form: { url: row(1).url, fields: FIELDS }, outDir: join(r.dataDir, 'work', '1') });
    assert.ok(plan.selfCheck.fixed.length > 0, 'the self-check reports a fix');
    const uploaded = readFileSync(plan.cover, 'utf8');
    assert.notEqual(uploaded, sloppy);
    assert.doesNotMatch(uploaded, / {2}|\bam am\b/);
  } finally {
    r.cleanup();
  }
});

test('S5 setup-flow reads config/levers.yml: T15 off writes no profile cache, on by default writes one', async () => {
  const run = async (levers) => {
    const r = scratch();
    try {
      if (levers) writeFileSync(join(r.root, 'config', 'levers.yml'), levers);
      const deps = {
        ...fakes(r.dataDir).deps,
        chrome: async () => ({ code: 0 }),
        schedule: async () => ({ code: 0 }),
        say: () => {},
      };
      await setupFlow({ paths: r.paths, flags: { slotCmd: '' }, today: TODAY, deps });
      return existsSync(join(r.dataDir, CACHE_FILE));
    } finally {
      r.cleanup();
    }
  };
  assert.equal(await run(null), true, 'T15 is a plumbing lever, on by default');
  assert.equal(await run('T15: off\n'), false, 'the student turned T15 off');
});

test('N4 batch approve on an apply batch exits 3 with the one line and logs nothing', async () => {
  const r = scratch();
  try {
    const [id] = writeBatches(r.dataDir, { date: TODAY, kind: 'apply', items: [1, 2, 3].map((n) => ({ company: `Example Co ${n}`, role: 'Data Intern', score: 4.1, preview: 'Fake.', link: row(n).url })) });
    const logged = [];
    const said = [];
    const runner = (_node, args) => (logged.push(args), { code: 0, stdout: '', stderr: '' });
    const argv = (words) => ['approve', id, words, '--root', r.root, '--data-dir', r.dataDir, '--today', TODAY];
    assert.equal(await batchMain(argv('submit 1'), { runner, say: (l) => said.push(l) }), 3);
    assert.deepEqual(logged, [], 'nothing logged');
    assert.equal(said.length, 1, said.join('\n'));
    assert.match(said[0], /applications need no batch approval/);
    assert.equal(readBatch(r.dataDir, id).approved, null);
  } finally {
    r.cleanup();
  }
});

test('NIT apply.pending rechecks the daily submit cap under the lock: the pending row past the last daily slot is refused', () => {
  const r = scratch();
  try {
    const budget = (args) => spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'budget.mjs'), ...args, '--root', r.root, '--data-dir', r.dataDir], { cwd: PACK_ROOT, encoding: 'utf8' });
    // Ten approved items on one page and an eleventh on a second page, each at its own company.
    const items = Array.from({ length: 10 }, (_, i) => i + 1);
    assert.equal(budget(['log', 'batch.approve', '--batch-id', 'b-caps-1', '--items', items.join(','), '--approval', 'approve all']).status, 0);
    assert.equal(budget(['log', 'batch.approve', '--batch-id', 'b-caps-2', '--items', '1', '--approval', 'approve all']).status, 0);
    const pending = (id, n, co) => budget(['log', 'apply.pending', '--batch-id', id, '--item', String(n), '--company', `Example Co ${co}`, '--target', `https://example.com/jobs/${co}`, '--approval', 'submit it', '--go']);
    for (const n of items) assert.equal(pending('b-caps-1', n, n).status, 0, `item ${n}`);
    const last = pending('b-caps-2', 1, 11);
    assert.equal(last.status, 3, last.stdout + last.stderr);
    assert.match(last.stdout, /submits today: 10 of 10/);
    const log = readFileSync(join(r.dataDir, 'action-log.tsv'), 'utf8');
    assert.equal(log.split('\n').filter((l) => l.includes('\tapply.pending\t')).length, 10, 'no eleventh pending row');
  } finally {
    r.cleanup();
  }
});

test('NIT updateBatch waits for the batch lock, so a change made while another process holds it is not lost', async () => {
  const r = scratch();
  try {
    const { updateBatch } = await import('../../lib/batch-file.mjs');
    const [id] = writeBatches(r.dataDir, { date: TODAY, kind: 'apply', items: [{ company: 'Example Co', role: 'Data Intern', score: 4.1, preview: 'Fake.', link: 'https://example.com/jobs/1' }] });
    const file = join(r.dataDir, 'batches', `${id}.json`);
    const holder = `import { withLock } from ${JSON.stringify(pathToFileURL(join(PACK_ROOT, 'lib', 'dir-lock.mjs')).href)};
      import { readFileSync, writeFileSync } from 'node:fs';
      const file = process.argv[1];
      await withLock(file, async () => { const b = JSON.parse(readFileSync(file, 'utf8')); console.log('held');
        await new Promise((ok) => setTimeout(ok, 600)); writeFileSync(file, JSON.stringify({ ...b, other: true })); });`;
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, ['--input-type=module', '-e', holder, file], { stdio: ['ignore', 'pipe', 'inherit'] });
    // ESM import() needs a file:// URL on Windows; a holder that dies before printing fails the test instead of hanging it.
    const done = new Promise((ok) => child.once('exit', ok));
    const held = await Promise.race([new Promise((ok) => child.stdout.once('data', () => ok(true))), done.then(() => false)]);
    assert.ok(held, 'the lock holder started');
    updateBatch(r.dataDir, id, (b) => ({ ...b, approved: { items: [1], words: 'approve all' } }));
    await done;
    const b = readBatch(r.dataDir, id);
    assert.equal(b.other, true, 'the holder change kept');
    assert.deepEqual(b.approved?.items, [1], 'the approval kept');
  } finally {
    r.cleanup();
  }
});

test('NIT setup-flow with a broken config/profile.yml ends with a guided message instead of a crash', async () => {
  const r = scratch();
  try {
    writeFileSync(join(r.root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\napplication_answers:\n  - : [broken\n');
    const lines = [];
    const deps = { ...fakes(r.dataDir).deps, chrome: async () => ({ code: 0 }), schedule: async () => ({ code: 0 }), say: (l) => lines.push(l) };
    const res = await setupFlow({ paths: r.paths, flags: { slotCmd: '' }, today: TODAY, deps });
    assert.ok(res.next, 'a next step is still given');
    assert.ok(lines.some((l) => /profile\.yml could not be read/.test(l)), lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

// Rework phase 2 re-review: fill-plan's own default cap. Handed 5 rows with no --n, it prepares daily_target (2), not
// submit_per_day (10) and not one per row. Every resume, letter and live check is an injected fake.
test('P2 fill-plan main with daily_target 2 and submit_per_day 10 plans 2 of 5 rows', async () => {
  const r = scratch();
  try {
    writeFileSync(join(r.root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\ndaily_target: 2\nlimits:\n  submit_per_day: 10\n');
    const rows = join(r.root, 'rows.json');
    writeFileSync(rows, JSON.stringify([1, 2, 3, 4, 5].map(row)));
    const { deps } = fakes(r.dataDir);
    const code = await fillPlanMain(['--rows', rows, '--root', r.root, '--data-dir', r.dataDir, '--today', TODAY], { ...deps, fetchJob: async () => JOB_TEXT, isLive: async () => 'live', closeRow: async () => {}, say: () => {} });
    assert.equal(code, 0);
    const planned = listBatches(r.dataDir).flatMap((id) => readBatch(r.dataDir, id).items);
    assert.equal(planned.length, 2, `planned ${planned.length}`);
  } finally {
    r.cleanup();
  }
});

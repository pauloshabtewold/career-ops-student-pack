// scripts/setup-flow.mjs on a fresh fixture install: every step it can do itself runs, and once the student said the
// browser extension is ready (--browser-ready) it stops only at the sign-in step with a Next/Type/Why block. Resume build,
// ATS check and schedule are injected fakes, so no browser and no agent runs. Fake person only.
// deps used here (ruling): { buildResume, atsCheck, schedule, say }.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as yaml from 'js-yaml';

const CV = '# Jordan Testwell\n\njordan.testwell@example.com | 555-0100\n\n## Education\nB.S. Computer Science, Example State University, May 2027\n\n## Experience\n- Software Intern, Example Robotics, Jun 2025 - Aug 2025\n\n## Skills\nPython, SQL\n';

function freshInstall() {
  const root = mkdtempSync(join(tmpdir(), 'pack-setup-flow-'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\npresets:\n  - software-cs\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  writeFileSync(join(root, 'cv.md'), CV);
  const dataDir = join(root, 'data');
  return { root, dataDir, paths: { root, dataDir, configDir: join(root, 'config'), modesDir: join(root, 'modes') }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function fakeDeps(r) {
  const rec = { build: [], schedule: [], lines: [] };
  return {
    rec,
    deps: {
      buildResume: async (opts) => {
        rec.build.push(opts);
        const out = join(r.dataDir, 'resume');
        mkdirSync(out, { recursive: true });
        writeFileSync(join(out, 'resume.html'), '<html><body><h1>Jordan Testwell</h1></body></html>');
        writeFileSync(join(out, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
        return { html: join(out, 'resume.html'), pdf: join(out, 'resume.pdf') };
      },
      atsCheck: async () => ({ ok: true, problems: [] }),
      schedule: async (...args) => (rec.schedule.push(args), { code: 0 }),
      say: (...a) => rec.lines.push(a.join(' ')),
    },
  };
}

// M-002-S1-osdr
test('M-002-S1-osdr setup-flow on a fresh fixture install builds the resume and writes defaults itself and stops only at the sign-in step with a Next/Type/Why block', async () => {
  const { setupFlow, readSetupState } = await import('../../scripts/setup-flow.mjs');
  const r = freshInstall();
  try {
    const { rec, deps } = fakeDeps(r);
    await setupFlow({ paths: r.paths, flags: { browserReady: true }, today: '2026-11-03', deps });
    assert.equal(rec.build.length, 1, 'the resume is built by the flow itself');
    assert.ok(existsSync(join(r.dataDir, 'setup-state.json')), 'setup state written');
    const state = readSetupState(r.dataDir);
    assert.ok(state.resume, JSON.stringify(state));
    for (const site of ['LinkedIn', 'Gmail', 'Handshake']) assert.ok(!state.signins?.[site], `${site} sign-in is left to the student`);
    // Round 7: the schedule step no longer waits on sign-ins; it is checked once install and interview are done.
    assert.equal(rec.schedule.length, 1, 'the schedule step runs although the sign-ins are not done');

    const lines = rec.lines.flatMap((l) => l.split('\n')).filter((l) => l.trim());
    const next = lines.filter((l) => l.startsWith('Next:'));
    assert.equal(next.length, 1, lines.join('\n'));
    assert.match(next[0], /sign in/i);
    assert.equal(lines.filter((l) => l.startsWith('Type:')).length, 1, lines.join('\n'));
    assert.equal(lines.filter((l) => l.startsWith('Why:')).length, 1, lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

// M-002-S33-osdr
test('M-002-S33-osdr setup-flow run with BROWSER_SLOT_CMD set writes that command to config browser.slot_cmd', async () => {
  const { setupFlow } = await import('../../scripts/setup-flow.mjs');
  const r = freshInstall();
  const saved = process.env.BROWSER_SLOT_CMD;
  process.env.BROWSER_SLOT_CMD = 'sh /fake/slot-check.sh';
  try {
    const { deps } = fakeDeps(r);
    await setupFlow({ paths: r.paths, flags: {}, today: '2026-11-03', deps });
    const config = yaml.load(readFileSync(join(r.root, 'config', 'student.yml'), 'utf8'));
    assert.equal(config.browser?.slot_cmd, 'sh /fake/slot-check.sh');
    assert.equal(config.timezone, 'America/Chicago', 'other keys kept');
  } finally {
    if (saved === undefined) delete process.env.BROWSER_SLOT_CMD;
    else process.env.BROWSER_SLOT_CMD = saved;
    r.cleanup();
  }
});

// P1X-B1: a near-empty bullet bank gets the guided intake offer after the resume step; setup goes on.
test('P1X-B1 setup-flow offers the guided intake when the resume has few bullets, without stopping setup', async () => {
  const { setupFlow, readSetupState } = await import('../../scripts/setup-flow.mjs');
  const r = freshInstall();
  try {
    const { rec, deps } = fakeDeps(r);
    await setupFlow({ paths: r.paths, flags: {}, today: '2026-11-03', deps });
    assert.ok(rec.lines.some((l) => /few bullets yet, so a guided intake of \d+ questions .*bank\.mjs fill/.test(l)), rec.lines.join('\n'));
    assert.ok(readSetupState(r.dataDir).resume, 'the resume step still counts as done');
  } finally {
    r.cleanup();
  }
});

// Moved from tests/scripts/chrome-submit.test.mjs (deleted with chrome.mjs); their subjects, pipelineState and
// readSetupState, stay. The batch has plan files written the way fill-plan.mjs writes them.
test('N6 pipelineState counts unknown questions of waiting batches and drops ones the answer bank now covers', async () => {
  const { pipelineState } = await import('../../scripts/setup-flow.mjs');
  const { readBatch, updateBatch, writeBatches } = await import('../../lib/batch-file.mjs');
  const d = mkdtempSync(join(tmpdir(), 'setup-flow-n6-'));
  try {
    const link = (n) => `https://boards.greenhouse.io/examplerobotics/jobs/${4000 + n}`;
    const [id] = writeBatches(d, { date: '2026-11-03', kind: 'apply', items: [1, 2].map((n) => ({ company: `Example Co ${n}`, role: 'Data Intern', score: 4.1, preview: 'Fake.', link: link(n) })) });
    updateBatch(d, id, (b) => ({
      ...b,
      items: b.items.map((it, k) => {
        const file = join(d, 'fill-plans', id, `${k + 1}.json`);
        mkdirSync(join(d, 'fill-plans', id), { recursive: true });
        writeFileSync(file, JSON.stringify({ batchId: id, item: k + 1, url: it.link, link: it.link, company: it.company, role: it.role, score: 4.1, fields: [] }));
        return { ...it, plan: file };
      }),
    }));
    const b = readBatch(d, id);
    writeFileSync(b.items[0].plan, JSON.stringify({ ...JSON.parse(readFileSync(b.items[0].plan, 'utf8')), unknown: ['Favorite board game?', 'Why us?'] }));
    writeFileSync(b.items[1].plan, JSON.stringify({ ...JSON.parse(readFileSync(b.items[1].plan, 'utf8')), unknown: ['Why us?'] }));
    assert.equal(pipelineState(d).unknownQuestions, 2);
    assert.equal(pipelineState(d, { answers: { questions: { 'why us': 'Fake answer.' } } }).unknownQuestions, 1);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('N7 a corrupt setup-state.json reads as nothing done instead of throwing', async () => {
  const { readSetupState } = await import('../../scripts/setup-flow.mjs');
  const d = mkdtempSync(join(tmpdir(), 'setup-flow-n7-'));
  try {
    writeFileSync(join(d, 'setup-state.json'), '{not json');
    assert.deepEqual(readSetupState(d), { signins: {} });
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

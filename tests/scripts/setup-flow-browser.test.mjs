// setup-flow's browser step (M-003-S8): it is done only after --browser-ready (kept in setup state), it never opens a
// browser or runs a probe, its report and guided lines name Claude in Chrome in the student's own Chrome, and an unset
// chrome_in_schedule becomes no once the schedule is installed. Resume build, ATS check and schedule are injected fakes.
// Fake person only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { readSetupState, setupFlow } from '../../scripts/setup-flow.mjs';

function install() {
  const root = mkdtempSync(join(tmpdir(), 'pack-setup-browser-'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n');
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Skills\nPython\n');
  const dataDir = join(root, 'data');
  return { root, dataDir, paths: { root, dataDir }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function deps(r) {
  const lines = [];
  const schedules = [];
  return {
    lines,
    schedules,
    deps: {
      buildResume: async () => {
        const out = join(r.dataDir, 'resume');
        mkdirSync(out, { recursive: true });
        writeFileSync(join(out, 'resume.html'), '<html><body><h1>Jordan Testwell</h1></body></html>');
        writeFileSync(join(out, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
        return { html: join(out, 'resume.html'), pdf: join(out, 'resume.pdf') };
      },
      atsCheck: async () => ({ ok: true, problems: [] }),
      chrome: async () => assert.fail('setup-flow never opens a browser'),
      runProbe: async () => assert.fail('setup-flow runs no probe'),
      schedule: async () => (schedules.push(1), { code: 0 }),
      say: (l) => lines.push(String(l)),
    },
  };
}

// M-003-S8
test('M-003-S8 without --browser-ready the flow stops at the browser step with guided lines for Claude in Chrome', async () => {
  const r = install();
  try {
    const d = deps(r);
    const res = await setupFlow({ paths: r.paths, flags: { slotCmd: '' }, today: '2026-12-07', deps: d.deps });
    assert.ok(!res.state.chrome && !readSetupState(r.dataDir).chrome, 'the browser step is not done');
    const text = d.lines.join('\n');
    assert.match(text, /setup browser extension: not yet/);
    assert.match(text, /^Next: set up Claude in Chrome \(or the Codex Chrome plugin\) in your own Chrome$/m);
    assert.match(text, /^Type: I set up the browser extension$/m);
    assert.doesNotMatch(text, /automation Chrome|open my automation Chrome|schedule-probe/);
    // Round 7: the schedule step no longer waits on the browser step.
    assert.equal(d.schedules.length, 1, 'the schedule step runs although the browser step is not done');
  } finally {
    r.cleanup();
  }
});

// M-003-S8
test('M-003-S8 --browser-ready marks the browser step done, sign-ins name your own Chrome, and the schedule records chrome_in_schedule no', async () => {
  const r = install();
  try {
    const d = deps(r);
    await setupFlow({ paths: r.paths, flags: { slotCmd: '', browserReady: true }, today: '2026-12-07', deps: d.deps });
    assert.ok(readSetupState(r.dataDir).chrome, 'the browser step is done and kept');
    const text = d.lines.join('\n');
    assert.match(text, /setup browser extension: done/);
    assert.match(text, /setup sign-in LinkedIn in your own Chrome/);
    const again = deps(r);
    await setupFlow({ paths: r.paths, flags: { slotCmd: '', signedIn: 'LinkedIn,Gmail,Handshake' }, today: '2026-12-07', deps: again.deps });
    assert.match(again.lines.join('\n'), /setup browser extension: done/, 'kept without the flag on the next run');
    assert.equal(again.schedules.length, 1);
    assert.equal(yaml.load(readFileSync(join(r.root, 'config', 'student.yml'), 'utf8')).chrome_in_schedule, 'no');
  } finally {
    r.cleanup();
  }
});

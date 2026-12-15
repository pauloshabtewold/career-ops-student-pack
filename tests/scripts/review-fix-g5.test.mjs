// Review fix 2026-12-08, group g5 (pack side): S-05 SD-02 an hourly outage is a failed fresh row, S-07 setup completes
// for automation: manual, S-08 SD-06 one raise rule, S-09 SD-05 the fail-audit pick, S-14 a config that does not load
// is not routed into the interview. Temp roots and stub children only: no network, no scheduler, no model call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolvePaths } from '../../lib/paths.mjs';
import { readRuns } from '../../lib/run-ledger.mjs';
import { HOURLY_STOPPED_LINE } from '../../scripts/autopilot.mjs';
import { FRESH_ALL_FAILED_LINE, FRESH_STOPPED_LINE, allBoardsFailed, freshScan } from '../../scripts/fresh-scan.mjs';
import { freshRun } from '../../scripts/scheduled.mjs';
import { readSetupState, setupComplete, setupFlow } from '../../scripts/setup-flow.mjs';
import { sessionStart } from '../../scripts/session-start.mjs';
import { PACK_ROOT, makeRoot, pipelineText } from '../helpers/script-harness.mjs';
import { checkJson, makePack, put } from '../install/_pack-repo.mjs';

async function hourly(outputs) {
  const r = makeRoot();
  try {
    const runner = (cmd, args) => {
      const out = outputs[String(args[0]).split(/[\\/]/).pop()];
      if (out instanceof Error) throw out;
      return out ?? '';
    };
    await freshRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], dataDir: r.data, runner, out: () => {}, sweep: () => null });
    return (await readRuns(r.data)).map((row) => [row.kind, row.status]);
  } finally {
    r.cleanup();
  }
}

test('S-05 SD-02 a fresh scan whose every board failed is a failed hourly row, though both children exit 0', async () => {
  assert.deepEqual(await hourly({ 'fresh-scan.mjs': `fresh-scan: 0 new row(s)\n${FRESH_ALL_FAILED_LINE} (3 of 3) and no LinkedIn page was read\n`, 'autopilot.mjs': '' }), [['fresh', 'failed']]);
});

test('S-05 SD-02 a stopped scan, a stopped hourly read or one child that throws each fail the row; a normal hour stays ok', async () => {
  assert.deepEqual(await hourly({ 'fresh-scan.mjs': `${FRESH_STOPPED_LINE} (boom)\n` }), [['fresh', 'failed']]);
  assert.deepEqual(await hourly({ 'fresh-scan.mjs': 'fresh-scan: 2 new row(s)\n', 'autopilot.mjs': `${HOURLY_STOPPED_LINE} (boom)\n` }), [['fresh', 'failed']]);
  assert.deepEqual(await hourly({ 'fresh-scan.mjs': new Error('killed'), 'autopilot.mjs': '' }), [['fresh', 'failed']]);
  assert.deepEqual(await hourly({ 'fresh-scan.mjs': 'fresh-scan: 2 new row(s)\nfresh scan: Initech board failed (503); the other boards still scanned\n', 'autopilot.mjs': 'autopilot: hourly 0 line(s)\n' }), [['fresh', 'ok']]);
});

test('S-05 freshScan returns its board count, so allBoardsFailed sees an outage of every board', async () => {
  const r = makeRoot({ config: 'presets: []\n' });
  try {
    r.write('portals.yml', 'tracked_companies:\n  - name: Initech Labs\n    careers_url: https://job-boards.greenhouse.io/initechlabs\n  - name: Globex Works\n    careers_url: https://jobs.lever.co/globexworks\n');
    r.write('data/pipeline.md', pipelineText());
    const res = await freshScan({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: '2026-12-08', deps: { runner: () => '', probe: null, sleep: async () => {}, fetchFn: async () => { throw new Error('no fetch'); } } });
    assert.equal(res.boards, 2);
    assert.equal(res.boardFailures, 2);
    assert.equal(allBoardsFailed(res), true);
    assert.equal(allBoardsFailed({ ...res, boardFailures: 1 }), false);
    assert.equal(allBoardsFailed({ boards: 0, boardFailures: 0 }), false, 'a scan with no boards is not an outage');
  } finally {
    r.cleanup();
  }
});

test('S-07 setup completes for automation: manual when no schedule job is installed', async () => {
  const r = makeRoot({ config: 'automation: manual\nonboarding:\n  complete: true\npresets:\n  - software-cs\n' });
  try {
    r.write('cv.md', '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Experience\n- Intern, Example Robotics, 2025\n');
    // PD-018: manual stays manual only when the interview recorded it; an unanswered default becomes scheduled-discovery.
    r.write('data/interview-answers.json', JSON.stringify({ automation: 'manual' }));
    const lines = [];
    let scheduleCalls = 0;
    const deps = {
      buildResume: async () => {
        const dir = join(r.data, 'resume');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
        writeFileSync(join(dir, 'resume.html'), '<html></html>');
        return { pdf: join(dir, 'resume.pdf'), html: join(dir, 'resume.html') };
      },
      atsCheck: async () => ({ ok: true, problems: [] }),
      schedule: async () => (scheduleCalls++, { code: 1 }),
      permissions: async () => {},
      say: (l) => lines.push(l),
    };
    await setupFlow({ paths: { root: r.root, dataDir: r.data }, flags: { browserReady: true, signedIn: 'LinkedIn,Gmail,Handshake' }, today: '2026-12-08', deps });
    const state = readSetupState(r.data);
    assert.equal(scheduleCalls, 1, 'the job check still runs, so a manual student who installed one is recorded as before');
    assert.equal(state.schedule, true, JSON.stringify(state));
    assert.equal(setupComplete(state), true);
    assert.ok(lines.some((l) => /automation is manual, so no schedule is installed/.test(l)), lines.join('\n'));
    assert.ok(lines.includes('setup schedule: done'), lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('S-07 a scheduled student without an installed job still stops at the schedule step', async () => {
  const r = makeRoot({ config: 'automation: scheduled-discovery\nonboarding:\n  complete: true\n' });
  try {
    r.write('data/setup-state.json', JSON.stringify({ installed: true, interview: true, resume: true, chrome: true, signins: { LinkedIn: true, Gmail: true, Handshake: true } }));
    r.write('cv.md', '# Jordan Testwell\n');
    const deps = { buildResume: async () => ({}), atsCheck: async () => ({ ok: true }), schedule: async () => ({ code: 1 }), permissions: async () => {}, say: () => {} };
    await setupFlow({ paths: { root: r.root, dataDir: r.data }, flags: {}, today: '2026-12-08', deps });
    assert.equal(readSetupState(r.data).schedule, false);
  } finally {
    r.cleanup();
  }
});

test('S-08 SD-06 AGENTS.student.md and modes/settings.md give one raise rule: the user edits, the agent never does', () => {
  const agents = readFileSync(join(PACK_ROOT, 'AGENTS.student.md'), 'utf8');
  const settings = readFileSync(join(PACK_ROOT, 'modes', 'settings.md'), 'utf8');
  assert.doesNotMatch(agents, /I'll set it to N, approve\?/);
  assert.match(agents, /raise a limit in config\/student\.yml up to its `budget\.mjs` ceiling only by editing it themselves; never edit it for them/);
  assert.match(settings, /raising one is a deliberate edit the user makes in config\/student\.yml themselves, so do not edit it for them/);
});

test('S-09 SD-05 the weekly fail audit names fail-audit.mjs pick before apply', () => {
  const doc = readFileSync(join(PACK_ROOT, 'modes', 'daily-run.md'), 'utf8');
  const step = doc.split('\n').find((l) => l.startsWith('3. Weekly fail audit'));
  assert.ok(step, doc);
  assert.ok(step.indexOf('node student/scripts/fail-audit.mjs pick') >= 0 && step.indexOf('pick') < step.indexOf('fail-audit.mjs apply'), step);
  assert.doesNotMatch(step, /re-read 20 rows that triage failed/);
});

test('S-14 a config/student.yml that does not parse gives a CONFIG line, not the interview trigger', async () => {
  const p = makePack();
  p.up.setOutput('update-system', checkJson('up-to-date', { remote: '1.38.0' }));
  try {
    put(p.root, 'config/student.yml', 'timezone: [unclosed\nonboarding:\n  complete: true\n');
    const out = await sessionStart({ root: p.root, packRoot: p.pack, update: async () => ({ lines: [], code: 0 }), refresh: () => ({ line: '' }) });
    assert.ok(out.some((l) => l.startsWith('config problem: ')), out.join('\n'));
    assert.match(out.at(-1), /^CONFIG: config\/student\.yml does not load/);
    assert.ok(!out.some((l) => l.startsWith('INTERVIEW:')), out.join('\n'));
    assert.ok(out.length <= 6, out.join('\n'));
  } finally {
    p.cleanup();
  }
});

// Review fix 2026-12-11, group g5 (schedule), pack side: SC-1 / SC-D1 / PD-1 a crashed inbox pass, triage or autopilot
// writes a failed-step line to the digest and the run log, and the health line counts it; LR-5 the Health line stored in
// the digest and the run log is rewritten once the later steps are done; SC-3 a config/student.yml that does not load
// stops setup with the config problem instead of sending the student to the interview again; SC-4 schedule.mjs remove
// leaves a job another folder owns. Stand-in runners, a temp HOME and a fake launchctl only; no agent CLI or network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { readTsv } from '../../lib/tsv.mjs';
import { launchAgentPath } from '../../lib/schedule-check.mjs';
import { digestFile, healthFor } from '../../scripts/health-line.mjs';
import { buildPlist } from '../../scripts/schedule.mjs';
import { scheduledRun } from '../../scripts/scheduled.mjs';
import { setupFlow } from '../../scripts/setup-flow.mjs';
import { makeRoot, PACK_ROOT } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-11';
const CONFIG = 'automation: scheduled-discovery-plus-triage\nmailbox:\n  schedule: "on"\nonboarding:\n  complete: true\n';
const DIGEST = `# Student daily run ${TODAY}\n\n## Today\n- applied: 0\n- replies to answer: 0\n\n## Failures\n- none\n`;
const storedLine = (r) => /\n## Health\n(.*)\n/.exec(readFileSync(digestFile(r.data, TODAY), 'utf8'))?.[1] ?? null;
const runLog = (r) => (r.exists('data/run-log.md') ? r.read('data/run-log.md') : '').split('\n').filter(Boolean);

// What daily.mjs leaves behind before scheduled.mjs starts the later steps: the digest, its Health line and the run-log line.
async function dailyDigest(r) {
  writeFileSync(digestFile(r.data, TODAY), DIGEST);
  const line = await healthFor({ root: r.root, dataDir: r.data, date: TODAY });
  writeFileSync(digestFile(r.data, TODAY), `${DIGEST}\n## Health\n${line}\n`);
  writeFileSync(join(r.data, 'run-log.md'), `- 2026-12-11T11:00:00.000Z ${line}\n`);
  return line;
}

async function scheduled(r, outputs) {
  mkdirSync(join(r.data, 'digest'), { recursive: true });
  const before = await dailyDigest(r);
  const runner = (cmd, args) => {
    const out = outputs[basename(args[0])];
    if (out instanceof Error) throw out;
    return out ?? '';
  };
  await scheduledRun({ root: r.root, packRoot: PACK_ROOT, passThrough: ['--today', TODAY], claude: '/opt/sample/bin/claude', dataDir: r.data, today: TODAY, runner, out: () => {} });
  return before;
}

test('SC-1 a crashed inbox pass, a stopped triage and a stopped autopilot each leave a failed-step line, and the health line fails', async () => {
  const r = makeRoot({ config: CONFIG });
  try {
    const before = await scheduled(r, {
      'inbox-pass.mjs': Object.assign(new Error('Command failed: inbox-pass.mjs'), { status: 1 }),
      'daily-triage.mjs': 'daily-triage: stopped (claude exited 1)\n',
      'autopilot.mjs': 'autopilot: stopped (TypeError: boom)\n',
    });
    assert.doesNotMatch(before, /: FAIL \|/, 'daily.mjs stored a line without failures');
    const digest = readFileSync(digestFile(r.data, TODAY), 'utf8');
    for (const step of ['inbox-pass', 'daily-triage', 'autopilot']) assert.match(digest, new RegExp(`^- daily step ${step} failed \\(.+\\); the run went on$`, 'm'), digest);
    assert.match(digest, /daily step autopilot failed \(autopilot: stopped \(TypeError: boom\)\)/, digest);
    const line = await healthFor({ root: r.root, dataDir: r.data, date: TODAY });
    assert.match(line, new RegExp(`^health ${TODAY}: FAIL \\|.*failed steps 3 `), line);
    assert.ok(runLog(r).some((l) => /scheduled: daily step autopilot failed/.test(l)), runLog(r).join('\n'));
    // The run still did the day's work, as personal records it: ok, with the failed steps named in the digest and run log.
    assert.equal((await readTsv(join(r.data, 'student-runs.tsv'))).rows.at(-1).status, 'ok');
  } finally {
    r.cleanup();
  }
});

test('SC-D3 the health line counts a failure written after the Health section, and adds it to the Failures section', async () => {
  const r = makeRoot({ config: CONFIG });
  try {
    mkdirSync(join(r.data, 'digest'), { recursive: true });
    const text = `# Student daily run ${TODAY}\n\n## Today\n- applied: 0\n- replies to answer: 0\n\n## Failures\n- feeds: timed out\n\n## Health\nhealth ${TODAY}: FAIL | failed steps 1\n\n## Scheduled run\n- daily step autopilot failed (autopilot: stopped (boom)); the run went on\n`;
    writeFileSync(digestFile(r.data, TODAY), text);
    const line = await healthFor({ root: r.root, dataDir: r.data, date: TODAY });
    assert.match(line, /failed steps 2 /, line);
  } finally {
    r.cleanup();
  }
});

test('LR-5 the Health line stored in the digest and the run log is rewritten after a later step failed', async () => {
  const r = makeRoot({ config: CONFIG });
  try {
    await scheduled(r, { 'autopilot.mjs': 'autopilot: stopped (TypeError: boom)\n' });
    assert.match(storedLine(r) ?? '', new RegExp(`^health ${TODAY}: FAIL \\|.*failed steps 1 `));
    assert.equal((readFileSync(digestFile(r.data, TODAY), 'utf8').match(/^## Health$/gm) ?? []).length, 1, 'rewritten in place');
    const health = runLog(r).filter((l) => l.includes(` health ${TODAY}: `));
    assert.match(health.at(-1), /: FAIL \|.*failed steps 1 /, health.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('LR-5 a clean run keeps the stored line and adds no second health line to the run log', async () => {
  const r = makeRoot({ config: CONFIG });
  try {
    const before = await scheduled(r, {});
    assert.equal(storedLine(r), before);
    assert.equal(runLog(r).filter((l) => l.includes(` health ${TODAY}: `)).length, 1, runLog(r).join('\n'));
    assert.doesNotMatch(readFileSync(digestFile(r.data, TODAY), 'utf8'), /daily step/);
  } finally {
    r.cleanup();
  }
});

test('SC-3 a config/student.yml that does not load stops setup with the config problem, not the setup interview', async () => {
  const r = makeRoot({ config: 'automation: every-minute\nonboarding:\n  complete: true\n' });
  try {
    const lines = [];
    const res = await setupFlow({ paths: { root: r.root, dataDir: r.data }, flags: {}, today: TODAY, deps: { say: (l) => lines.push(l), permissions: async () => {} } });
    const text = lines.join('\n');
    assert.match(text, /^config problem: /m, text);
    assert.match(text, /fix .*config\/student\.yml/i, text);
    assert.doesNotMatch(text, /start my setup interview/, text);
    assert.doesNotMatch(text, /setup interview: not yet/, text);
    assert.equal(res.next?.prompt === 'start my setup interview', false);
    assert.equal(r.exists('data/setup-state.json'), false, 'no setup step result written over a broken config');
  } finally {
    r.cleanup();
  }
});

test('SC-3 a missing config/student.yml still goes to the setup interview', async () => {
  const r = makeRoot();
  try {
    rmSync(r.file('config/student.yml'));
    const lines = [];
    await setupFlow({ paths: { root: r.root, dataDir: r.data }, flags: {}, today: TODAY, deps: { say: (l) => lines.push(l), permissions: async () => {} } });
    assert.ok(lines.includes('Type: start my setup interview'), lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

// A temp HOME with a LaunchAgents plist owned by `owner`, a fake launchctl that logs its calls, and a root whose student/
// folder links this pack.
function macRemove(owner) {
  const tmp = mkdtempSync(join(tmpdir(), 'sched-remove-'));
  const home = join(tmp, 'home');
  const bin = join(tmp, 'bin');
  const root = join(tmp, 'career-ops');
  const log = join(tmp, 'launchctl.log');
  for (const d of [bin, join(root, 'config'), join(home, 'Library', 'LaunchAgents')]) mkdirSync(d, { recursive: true });
  symlinkSync(PACK_ROOT, join(root, 'student'), 'dir');
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\n');
  writeFileSync(join(bin, 'launchctl'), `#!/bin/sh\necho "$@" >> ${JSON.stringify(log)}\nexit 0\n`);
  chmodSync(join(bin, 'launchctl'), 0o755);
  const plist = launchAgentPath(home);
  writeFileSync(plist, buildPlist({ nodePath: process.execPath, root: owner === 'self' ? root : owner, time: '06:00' }));
  const remove = (...flags) => spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'schedule.mjs'), 'remove', '--root', root, ...flags], {
    cwd: PACK_ROOT, encoding: 'utf8', timeout: 60000,
    env: { ...process.env, HOME: home, USERPROFILE: home, PATH: `${bin}${delimiter}${process.env.PATH}` },
  });
  return { plist, log, remove, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}
const OTHER = join(tmpdir(), 'other-ops');
const posix = process.platform === 'win32' ? { skip: 'reads the launchd plist; Windows reads Task Scheduler' } : {};
const mac = process.platform === 'darwin' ? {} : { skip: 'a real remove drives launchctl, macOS only' };

test('SC-4 remove --dry-run refuses a job another folder owns and names that folder', posix, () => {
  const s = macRemove(OTHER);
  try {
    const out = s.remove('--dry-run');
    assert.equal(out.status, 1, out.stdout + out.stderr);
    assert.match(out.stdout, /schedule owned by .*other-ops; run schedule\.mjs remove there/, out.stdout);
    assert.doesNotMatch(out.stdout, /would run launchctl bootout/);
  } finally {
    s.cleanup();
  }
});

test('SC-4 remove --dry-run still previews removing this folder\'s own job', posix, () => {
  const s = macRemove('self');
  try {
    const out = s.remove('--dry-run');
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.match(out.stdout, /would run launchctl bootout/);
  } finally {
    s.cleanup();
  }
});

test('SC-4 remove leaves another folder\'s job and never calls launchctl', mac, () => {
  const s = macRemove(OTHER);
  try {
    const out = s.remove();
    assert.equal(out.status, 1, out.stdout + out.stderr);
    assert.ok(existsSync(s.plist), 'the other folder\'s plist is still there');
    assert.equal(existsSync(s.log), false, 'launchctl was never called');
  } finally {
    s.cleanup();
  }
});

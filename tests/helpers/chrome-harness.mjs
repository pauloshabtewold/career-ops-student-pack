// Starts and stops the automation Chrome for the e2e tests. A test asks gate() first: no slot command outside CI, a slot
// hook that answers non-zero, or no Chrome binary each mean skip with the reason. openChrome() goes through chrome.mjs
// open, which runs the slot hook again before its launch; stopAll() stops only PIDs this harness recorded.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { loadStudentConfig } from '../../lib/config.mjs';
import { findChrome, readState, resolveSlotCommand } from '../../scripts/chrome.mjs';
import { PACK_ROOT } from './script-harness.mjs';

export const CHROME_CLI = join(PACK_ROOT, 'scripts', 'chrome.mjs');
// Points the harness at a career-ops root whose config/student.yml it reads; unset means the pack's default root.
export const ROOT_ENV = 'CHROME_E2E_ROOT';
export const NO_SLOT_REASON = 'no browser slot command configured';
const CLI_TIMEOUT_MS = 60000;

const recorded = new Set();

export function runChromeCli(args, { root, dataDir, env = process.env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CHROME_CLI, ...args, '--root', root, '--data-dir', dataDir], { cwd: PACK_ROOT, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill(), CLI_TIMEOUT_MS);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

// Returns the skip reason, or null when a Chrome e2e test may run.
export async function gate({ env = process.env } = {}) {
  const config = await loadStudentConfig(env[ROOT_ENV] ? { root: env[ROOT_ENV] } : {});
  if (!resolveSlotCommand({ env, config }) && !env.CI) return NO_SLOT_REASON;
  if (!findChrome({ env })) return 'no Chrome binary found';
  return null;
}

// Opens the automation Chrome for one test root. A slot hook that answers non-zero becomes { skip } with its exit code.
export async function openChrome({ root, dataDir, env = process.env }) {
  if (recorded.size > 0) throw new Error('chrome-harness: one automation Chrome per test file');
  // Headless: no test needs a window, and a visible Chrome on a locked or busy desktop can stall its first navigation.
  const out = await runChromeCli(['open', '--headless'], { root, dataDir, env });
  const wait = out.stdout.match(/waiting for a browser slot \(hook exit (\d+)\)/);
  if (out.code === 4) return { ...out, skip: `browser slot hook exit ${wait ? wait[1] : 'non-zero'}` };
  const state = out.code === 0 ? readState(dataDir) : null;
  if (state?.pid) recorded.add(state.pid);
  return { ...out, state, skip: null };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Teardown: chrome.mjs close first; any PID this harness recorded that is still alive is stopped directly. On Windows it
// also runs with nothing recorded, because a step after the recorded Chrome closed (a scheduled run) can start another.
export async function stopAll({ root, dataDir, env = process.env }) {
  try {
    if (recorded.size > 0) await stopAllRecorded({ root, dataDir, env });
  } finally {
    if (process.platform === 'win32') await stopProfileChildren(join(dataDir, 'chrome-automation'));
  }
}

// Windows: a Chrome helper whose browser PID already exited is no longer in that PID's tree, so taskkill /T misses it and
// it keeps files such as "Affiliation Database" open, failing the test's temp-dir removal with EBUSY (seen on main CI
// runs ab2490b and 1fcbe82). Stop every chrome.exe whose command line names this test's own temp profile, which only
// this harness's Chrome uses, then wait (bounded) until a rename of the profile succeeds, the sign that no file in it is
// still open.
async function stopProfileChildren(profile) {
  const literal = profile.replace(/'/g, "''");
  const script = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${literal}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'ignore', windowsHide: true, timeout: 30000 });
  if (!existsSync(profile)) return;
  const probe = `${profile}.closing`;
  for (let i = 0; i < 50; i++) {
    try {
      renameSync(profile, probe);
      renameSync(probe, profile);
      return;
    } catch {
      await new Promise((res) => setTimeout(res, 200));
    }
  }
}

async function stopAllRecorded({ root, dataDir, env }) {
  // On Windows a closed Chrome's helper processes can outlive the browser PID and keep its profile files locked, so the
  // test's temp-dir removal fails with EBUSY. Stop the recorded browser with its whole process tree there, and wait
  // until it is gone before the caller removes the profile.
  if (process.platform === 'win32') {
    for (const pid of recorded) if (alive(pid)) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    await runChromeCli(['close'], { root, dataDir, env });
    for (const pid of recorded) if (alive(pid)) process.kill(pid);
  }
  for (let i = 0; i < 50 && [...recorded].some(alive); i++) await new Promise((res) => setTimeout(res, 200));
  recorded.clear();
}

export { alive };

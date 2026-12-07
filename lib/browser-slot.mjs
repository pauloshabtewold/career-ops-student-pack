// The browser slot: an optional command (browser.slot_cmd in config/student.yml, or BROWSER_SLOT_CMD) that must exit 0
// before a headless Playwright render starts, so a machine that limits browsers can hold one back.
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SLOT_TIMEOUT_MS = 60 * 1000;

// Splits a command string into argv without a shell: double or single quotes group words, and a leading ~ is HOME.
export function splitCommand(text, home = homedir()) {
  const words = [...String(text).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  return words.map((w, i) => (i === 0 && (w === '~' || w.startsWith('~/')) ? join(home, w.slice(1)) : w));
}

// The environment wins so one shell can override; config is the fallback that launchd, Task Scheduler and Codex shells
// can read, since none of them carries the student's shell variables.
export function resolveSlotCommand({ env = process.env, config = null } = {}) {
  const fromEnv = String(env.BROWSER_SLOT_CMD ?? '').trim();
  if (fromEnv) return fromEnv;
  const fromConfig = String(config?.browser?.slot_cmd ?? '').trim();
  return fromConfig || null;
}

// Runs the configured browser-slot command without a shell and returns its exit status, or the spawn error code (such
// as ENOENT) when it cannot start, so a misconfigured command is told apart from a busy slot.
export function runSlotCommand(command, { run = spawnSync, home = homedir() } = {}) {
  const [cmd, ...args] = splitCommand(command, home);
  const res = run(cmd, args, { stdio: 'ignore', timeout: SLOT_TIMEOUT_MS, windowsHide: true });
  if (res.error) return res.error.code ?? 1;
  return typeof res.status === 'number' ? res.status : 1;
}

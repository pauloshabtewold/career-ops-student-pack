#!/usr/bin/env node
// Weekly full ATS sweep: upstream scan-ats-full.mjs reads every public board it can list (Greenhouse, Lever, Ashby,
// Workday and the rest) for fresh postings that match the portals.yml title and location filters, which takes hours.
// It runs as a dry run with --json, so it writes nothing to the pipeline; this script turns its matches into board
// proposals (lib/shared/board-proposals.mjs: boards not in portals.yml, most matches first), audits them with upstream
// audit-portals.mjs --file on a proposals-only portals file, and writes data/board-proposals.md. Nothing is added to
// portals.yml: the student says which boards to add. Zero model calls.
// The hourly entry starts it as its own detached process once 7 days have passed since the last start
// (startSweepIfDue), so the hourly scan never waits on it; a lock keeps two sweeps from running at once.
// Usage: ats-sweep.mjs [--since N] [--ats LIST] [--limit N] [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0 after a report (also when the sweep failed: the report says so), 2 usage, 3 another sweep holds the lock.
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { isPidAlive } from '../lib/dir-lock.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runResult } from '../lib/run.mjs';
import { auditFileText, proposalsMarkdown, proposeBoards, withAudit } from '../lib/shared/board-proposals.mjs';
import { append as appendLedger, zeroRow } from '../lib/usage-ledger.mjs';

export const SWEEP_EVERY_MS = 7 * 86400000;
export const SWEEP_TIMEOUT_MS = 8 * 3600000;
const AUDIT_TIMEOUT_MS = 30 * 60000;
export const STATE_FILE = 'ats-sweep.json';
const LOCK_FILE = '.ats-sweep.lock';
export const REPORT_FILE = 'board-proposals.md';
const AUDIT_FILE = 'board-proposals.portals.yml';

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

// The JSON scan-ats-full prints last on stdout in --json mode; null when there is none.
export function sweepResult(stdout) {
  const line = String(stdout ?? '').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{')).pop();
  try {
    return line ? JSON.parse(line) : null;
  } catch {
    return null;
  }
}

// Enabled and disabled tracked_companies both count as tracked: a board the student switched off is not new to them.
export function trackedCompanies(portalsText) {
  const doc = String(portalsText ?? '').trim() ? yaml.load(portalsText) : {};
  return (Array.isArray(doc?.tracked_companies) ? doc.tracked_companies : []).filter((c) => c && typeof c.name === 'string');
}

// One lock file holding the sweep's pid; a lock whose pid is gone is stale and taken over.
function takeLock(dataDir, pid = process.pid) {
  const file = join(dataDir, LOCK_FILE);
  const held = readJson(file);
  if (held?.pid && held.pid !== pid && isPidAlive(held.pid)) return false;
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, `${JSON.stringify({ pid, started: new Date().toISOString() })}\n`);
  return true;
}

/**
 * One sweep. runner(cmd, args, opts) returns { code, stdout, stderr } (lib/run.mjs runResult). Writes the report and the
 * state file and returns { proposals, sweep, ok }.
 */
export async function runSweep({ paths, today, runner = runResult, since = 7, ats = '', limit = 0, say = (l) => console.log(l) }) {
  if (!takeLock(paths.dataDir)) {
    say('ats-sweep: another sweep is running; this one stops');
    return { proposals: [], sweep: null, ok: false, locked: true };
  }
  try {
    writeFileSync(join(paths.dataDir, STATE_FILE), `${JSON.stringify({ ...(readJson(join(paths.dataDir, STATE_FILE)) ?? {}), lastStart: new Date().toISOString() })}\n`);
    const args = [join(paths.root, 'scan-ats-full.mjs'), '--json', '--dry-run', '--since', String(since), ...(ats ? ['--ats', ats] : []), ...(limit ? ['--limit', String(limit)] : [])];
    const res = await runner(process.execPath, args, { cwd: paths.root, timeout: SWEEP_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024 });
    const sweep = sweepResult(res.stdout);
    const portalsText = existsSync(paths.portalsFile) ? readFileSync(paths.portalsFile, 'utf8') : '';
    let proposals = sweep ? proposeBoards({ offers: sweep.offers ?? [], tracked: trackedCompanies(portalsText) }) : [];
    let auditNote = '';
    if (proposals.length) {
      const auditFile = join(paths.dataDir, AUDIT_FILE);
      writeFileSync(auditFile, auditFileText(proposals));
      const audit = await runner(process.execPath, [join(paths.root, 'audit-portals.mjs'), '--file', auditFile, '--json'], { cwd: paths.root, timeout: AUDIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
      let parsed = null;
      try {
        parsed = JSON.parse(audit.stdout);
      } catch {
        auditNote = `audit-portals gave no JSON (exit ${audit.code})`;
      }
      proposals = withAudit(proposals, parsed);
    }
    const head = sweep ? '' : `The sweep did not finish (exit ${res.code}${res.error?.killed ? ', stopped at the time limit' : ''}); no proposals this week.\n\n`;
    const report = proposalsMarkdown({ date: today, proposals, sweep: sweep ?? {} });
    writeFileSync(join(paths.dataDir, REPORT_FILE), `${head}${report}${auditNote ? `\n${auditNote}\n` : ''}`);
    writeFileSync(join(paths.dataDir, STATE_FILE), `${JSON.stringify({ ...(readJson(join(paths.dataDir, STATE_FILE)) ?? {}), lastEnd: new Date().toISOString(), lastDate: today, ok: Boolean(sweep), proposals: proposals.length })}\n`);
    await appendLedger(paths.dataDir, zeroRow({ date: today, step: 'ats-sweep', feature: 'U1', rows: proposals.length }));
    say(sweep ? `ats-sweep: ${sweep.companiesScanned ?? '?'} boards read, ${sweep.postingsKept ?? 0} matching postings, ${proposals.length} board proposal(s) in data/${REPORT_FILE}` : `ats-sweep: scan-ats-full did not finish (exit ${res.code}); see data/${REPORT_FILE}`);
    return { proposals, sweep, ok: Boolean(sweep) };
  } finally {
    rmSync(join(paths.dataDir, LOCK_FILE), { force: true });
  }
}

// Due when no sweep ever started, or the last start is SWEEP_EVERY_MS old, and no live sweep holds the lock.
export function sweepDue(dataDir, nowMs = Date.now()) {
  const held = readJson(join(dataDir, LOCK_FILE));
  if (held?.pid && isPidAlive(held.pid)) return false;
  const last = Date.parse(readJson(join(dataDir, STATE_FILE))?.lastStart ?? '');
  return !Number.isFinite(last) || nowMs - last >= SWEEP_EVERY_MS;
}

/**
 * Called by the hourly entry: when a sweep is due, starts this script as a detached process with its output in
 * data/logs/ats-sweep.log and returns its pid; otherwise null. spawnFn replaces child_process.spawn in tests.
 */
export function startSweepIfDue({ root, packRoot, dataDir, nowMs = Date.now(), spawnFn = spawn }) {
  // A root without the upstream sweep (a test root) has nothing to start.
  if (!existsSync(join(root, 'scan-ats-full.mjs')) || !sweepDue(dataDir, nowMs)) return null;
  mkdirSync(join(dataDir, 'logs'), { recursive: true });
  const fd = openSync(join(dataDir, 'logs', 'ats-sweep.log'), 'a');
  try {
    const child = spawnFn(process.execPath, [join(packRoot, 'scripts', 'ats-sweep.mjs'), '--root', root, '--data-dir', dataDir], { cwd: root, detached: true, stdio: ['ignore', fd, fd], windowsHide: true });
    child.unref?.();
    writeFileSync(join(dataDir, STATE_FILE), `${JSON.stringify({ ...(readJson(join(dataDir, STATE_FILE)) ?? {}), lastStart: new Date(nowMs).toISOString(), pid: child.pid ?? null })}\n`);
    return child.pid ?? null;
  } finally {
    closeSync(fd);
  }
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: { since: 'int', ats: 'string', limit: 'int' } });
  for (const [name, v] of [['--since', flags.since], ['--limit', flags.limit]]) if (v !== undefined && !(Number.isInteger(v) && v > 0)) throw new UsageError(`${name} expects a positive whole number`);
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
  const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
  const res = await runSweep({ paths, today, runner: deps.runner ?? runResult, since: flags.since ?? 7, ats: flags.ats ?? '', limit: flags.limit ?? 0, say: deps.say ?? ((l) => console.log(l)) });
  return res.locked ? 3 : 0;
}

if (isMain(import.meta.url)) await runCli(() => main());

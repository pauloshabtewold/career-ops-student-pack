#!/usr/bin/env node
// Weekly full ATS sweep: upstream scan-ats-full.mjs reads every public board it can list (Greenhouse, Lever, Ashby,
// Workday and the rest) for fresh postings that match the portals.yml title and location filters, which takes hours.
// It runs as a dry run with --json; this script stages its matching postings (src=ats-sweep) in
// data/pipeline.staging.md, where merge-post dedupes, blacklists and admits them like any feed's rows, and turns the
// matches into board
// proposals (lib/shared/board-proposals.mjs: boards not in portals.yml, most matches first), audits them with upstream
// audit-portals.mjs --file on a proposals-only portals file, and writes data/board-proposals.md. With config
// ats_sweep.auto_add (default true) the boards that pass the audit with 2 or more matches go into portals.yml on their
// own, inside the marked sweep_companies block, at most 25 in any 7 days (AUTO_ADD_WEEKLY_CAP); data/sweep-added.tsv
// remembers every board added, so one the student deletes is never added again. The student says which of the rest to
// add. Companies in data/blacklist.md (company rows by name, domain rows by host) are never proposed or added, and a
// board is added on its own only when its API host's robots.txt allows the read within the 5 s Crawl-delay cap, as
// research-sources checks; a disallowed board gets one line in the digest. Zero model calls.
// The hourly entry starts it as its own detached process once 7 days have passed since the last start
// (startSweepIfDue), so the hourly scan never waits on it; a lock keeps two sweeps from running at once.
// The dry run keeps no scan-ats-full checkpoint, so a sweep the time limit cuts short cannot resume: its partial result
// is reported as partial, and the board families start at a different one each week (weekly rotation of --ats) so a
// cut-short sweep does not skip the same boards every week.
// Usage: ats-sweep.mjs [--since N] [--ats LIST] [--limit N] [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0 after a report (also when the sweep failed: the report says so), 2 usage, 3 another sweep holds the lock.
import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { effectiveTitleRules, loadMerged } from '../lib/presets.mjs';
import { isPidAlive } from '../lib/dir-lock.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runResult } from '../lib/run.mjs';
import { portalsTextProblem } from '../lib/portals-check.mjs';
import { createRobotsChecker } from '../lib/robots.mjs';
import { SENIOR_TITLE, addSweepBoards, auditFileText, blacklistDomains, blacklistNames, proposalsMarkdown, proposeBoards, withAudit } from '../lib/shared/board-proposals.mjs';
import * as portalsBlock from '../lib/shared/portals-block.mjs';
import { append as appendLedger, zeroRow } from '../lib/usage-ledger.mjs';
import { boardFromUrl } from './research-sources.mjs';

export const SWEEP_EVERY_MS = 7 * 86400000;
export const SWEEP_TIMEOUT_MS = 8 * 3600000;
const AUDIT_TIMEOUT_MS = 30 * 60000;
export const STATE_FILE = 'ats-sweep.json';
const LOCK_FILE = '.ats-sweep.lock';
export const REPORT_FILE = 'board-proposals.md';
const AUDIT_FILE = 'board-proposals.portals.yml';
export const ADDED_LEDGER = 'sweep-added.tsv';
const readIf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');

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
const cell = (v) => String(v ?? '').replace(/[|\n\r]+/g, ' ').trim();

/**
 * The sweep's matching postings as staging rows: scan-ats-full already applied the portals.yml title, location and age
 * filters; titleOk (the senior-title check the proposals use) drops the rest. Zero matches leave the file unchanged.
 * Returns the lines appended.
 */
export function stageMatches({ dataDir, offers = [], today, titleOk = null }) {
  const rows = offers
    .filter((o) => /^https:\/\//.test(String(o?.url ?? '')) && o.company && o.title && (!titleOk || titleOk(String(o.title))))
    .map((o) => `- [ ] ${o.url} | ${cell(o.company)} | ${cell(o.title)} | ${cell(o.location) || 'unknown'} | note: src=ats-sweep; imported=${today}`);
  if (!rows.length) return [];
  mkdirSync(dataDir, { recursive: true });
  appendFileSync(join(dataDir, 'pipeline.staging.md'), `${rows.join('\n')}\n`);
  return rows;
}

// Look-alike suggestions on a supported board (data/lookalike-boards.txt from lookalike.mjs) as audit-only proposals:
// no matches, so they are reported with their audit and never auto-added.
export function lookalikeProposals(dataDir, tracked = []) {
  const have = new Set(tracked.map((c) => c.name.toLowerCase()));
  return readIf(join(dataDir, 'lookalike-boards.txt')).split('\n').map((l) => l.split('\t')).filter(([company, url]) => company && /^https:\/\//.test(url ?? '') && !have.has(company.toLowerCase())).map(([company, careers_url]) => ({ company, careers_url, matches: 0, samples: [], source: 'lookalike' }));
}

export function trackedCompanies(portalsText) {
  const doc = String(portalsText ?? '').trim() ? yaml.load(portalsText) : {};
  return (Array.isArray(doc?.tracked_companies) ? doc.tracked_companies : []).filter((c) => c && typeof c.name === 'string');
}

// A lock is stale when its pid is gone, or when it is older than the time limit plus an hour: after a reboot the pid can
// belong to an unrelated process, and no sweep outlives SWEEP_TIMEOUT_MS.
const LOCK_MAX_AGE_MS = SWEEP_TIMEOUT_MS + 3600000;
function lockLive(held, nowMs = Date.now()) {
  if (!held?.pid || !isPidAlive(held.pid)) return false;
  const started = Date.parse(held.started ?? '');
  return !Number.isFinite(started) || nowMs - started < LOCK_MAX_AGE_MS;
}

// One lock file holding the sweep's pid, created exclusively ('wx'), so two sweeps, even in one process, cannot both
// hold it; a stale one is removed and the create tried once more.
function takeLock(dataDir, pid = process.pid) {
  const file = join(dataDir, LOCK_FILE);
  mkdirSync(dataDir, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx');
      writeFileSync(fd, `${JSON.stringify({ pid, started: new Date().toISOString() })}\n`);
      closeSync(fd);
      return true;
    } catch (err) {
      if (err?.code !== 'EEXIST' || lockLive(readJson(file))) return false;
      rmSync(file, { force: true });
    }
  }
  return false;
}

// The board families in a different order each week (the week number since 1970 picks the first), or null when the
// family list is unknown; scan-ats-full reads families in the order given.
export function rotatedAts(sources, today) {
  if (!Array.isArray(sources) || !sources.length) return null;
  const week = Math.floor(Date.parse(`${today}T00:00:00Z`) / (7 * 86400000));
  const k = ((Number.isFinite(week) ? week : 0) % sources.length + sources.length) % sources.length;
  return [...sources.slice(k), ...sources.slice(0, k)];
}

// The board families upstream scan-ats-full reads from a public directory (its SOURCES, as of compat.json's range): the
// fallback when the upstream checkout has no readable copy. docs/maintenance.md says to update it when upstream adds a
// family.
export const SWEEP_FAMILIES = Object.freeze(['greenhouse', 'lever', 'ashby', 'workday', 'icims', 'bamboohr', 'paylocity', 'join', 'workable']);

// Upstream scan-ats-full's own directory families at root, read from the text of its `export const SOURCES = {` block
// (each two-space-indented key), else SWEEP_FAMILIES. The pack runs upstream only as a child process and never imports
// it, so the file is read, not loaded; a family upstream adds is then swept without a pack change (the personal sweep
// reads the same SOURCES).
export function upstreamFamilies(root) {
  const file = join(root, 'scan-ats-full.mjs');
  if (!existsSync(file)) return [...SWEEP_FAMILIES];
  const text = readFileSync(file, 'utf8');
  const start = text.search(/^export const SOURCES = \{\s*$/m);
  if (start === -1) return [...SWEEP_FAMILIES];
  const body = text.slice(start).split('\n').slice(1);
  const end = body.findIndex((l) => /^\};?\s*$/.test(l));
  const keys = (end === -1 ? [] : body.slice(0, end)).map((l) => /^ {2}([A-Za-z][\w-]*)\s*:/.exec(l)?.[1]).filter(Boolean);
  return keys.length ? keys : [...SWEEP_FAMILIES];
}

/**
 * Adds the eligible proposals to the student-pack sweep_companies block of portals.yml and data/sweep-added.tsv
 * (lib/shared/board-proposals.mjs addSweepBoards, the code the personal sweep runs). The new portals.yml text must parse
 * and hold the old entries plus the added ones (lib/portals-check.mjs), or nothing is written. Returns { added, line }.
 */
export function autoAddBoards({ paths, proposals, blocked, blockedDomains = [], today }) {
  return addSweepBoards({ ledgerFile: join(paths.dataDir, ADDED_LEDGER), portalsFile: paths.portalsFile, proposals, blocked, blockedDomains, today, tag: 'student-pack', portalsBlock, validate: portalsTextProblem });
}

// The URL whose robots.txt decides whether the scan may read a board: the board's API, as research-sources checks it,
// or its careers page for a board family research-sources has no API for.
const robotsUrl = (p) => boardFromUrl(p.careers_url)?.apiUrl ?? p.careers_url;
const autoAddable = (p) => ['ok', 'small'].includes(p?.audit?.verdict) && p.matches >= 2;

/**
 * The robots.txt and Crawl-delay cap check research-sources applies before it adds a board (lib/robots.mjs), run on
 * every proposal that could be added on its own. Returns { proposals, lines }: the disallowed ones are dropped from the
 * proposals (so neither added nor offered for pasting) and each gets one line. checker is a lib/robots.mjs checker.
 */
export async function robotsVetted(proposals, checker) {
  const kept = [];
  const lines = [];
  for (const p of proposals) {
    if (!autoAddable(p)) {
      kept.push(p);
      continue;
    }
    let verdict;
    try {
      verdict = await checker.check(robotsUrl(p));
    } catch (err) {
      // An unread robots.txt is not a yes: the board stays out of portals.yml and the next boards are still checked.
      verdict = { allowed: false, reason: `robots.txt not read (${String(err?.message ?? err).split('\n')[0]})` };
    }
    if (verdict?.allowed) kept.push(p);
    else lines.push(`ats-sweep: ${p.company} (${p.careers_url}) not added: ${verdict.reason}`);
  }
  return { proposals: kept, lines };
}

/**
 * One sweep. runner(cmd, args, opts) returns { code, stdout, stderr } (lib/run.mjs runResult); sources is the board
 * family list to rotate (default SWEEP_FAMILIES; an explicit ats is used as given). autoAdd is main's reading of config
 * ats_sweep.auto_add (on unless false); left out, the sweep only proposes. robots is the
 * lib/robots.mjs checker for the auto-add robots.txt check; under node --test none is made unless a test passes one,
 * so a test sweep reads no robots.txt. Writes the report and the state file and returns { proposals, sweep, ok, partial,
 * added }.
 */
export async function runSweep({ paths, today, runner = runResult, since = 7, ats = '', limit = 0, sources, autoAdd = false, titleOk = null, say = (l) => console.log(l), robots = process.env.NODE_TEST_CONTEXT ? null : createRobotsChecker() }) {
  if (!takeLock(paths.dataDir)) {
    say('ats-sweep: another sweep is running; this one stops');
    return { proposals: [], sweep: null, ok: false, locked: true };
  }
  try {
    writeFileSync(join(paths.dataDir, STATE_FILE), `${JSON.stringify({ ...(readJson(join(paths.dataDir, STATE_FILE)) ?? {}), lastStart: new Date().toISOString() })}\n`);
    const order = ats ? null : rotatedAts(sources ?? upstreamFamilies(paths.root), today);
    const atsArg = ats || (order ? order.join(',') : '');
    const args = [join(paths.root, 'scan-ats-full.mjs'), '--json', '--dry-run', '--since', String(since), ...(atsArg ? ['--ats', atsArg] : []), ...(limit ? ['--limit', String(limit)] : [])];
    const res = await runner(process.execPath, args, { cwd: paths.root, timeout: SWEEP_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024 });
    const sweep = sweepResult(res.stdout);
    const partial = Boolean(sweep && (sweep.stoppedEarly || sweep.stoppedByOutage));
    const portalsText = existsSync(paths.portalsFile) ? readFileSync(paths.portalsFile, 'utf8') : '';
    const blacklistText = readIf(join(paths.dataDir, 'blacklist.md'));
    const blocked = blacklistNames(blacklistText);
    const blockedDomains = blacklistDomains(blacklistText);
    let proposals = sweep ? proposeBoards({ offers: sweep.offers ?? [], tracked: trackedCompanies(portalsText), blocked, blockedDomains, titleOk }) : [];
    const known = new Set(proposals.map((p) => p.company.toLowerCase()));
    proposals.push(...lookalikeProposals(paths.dataDir, trackedCompanies(portalsText)).filter((p) => !known.has(p.company.toLowerCase()) && !blocked.some((b) => b.toLowerCase() === p.company.toLowerCase())));
    const staged = sweep ? stageMatches({ dataDir: paths.dataDir, offers: sweep.offers ?? [], today, titleOk }) : [];
    if (staged.length) say(`ats-sweep: ${staged.length} matching posting(s) staged for merge-post (src=ats-sweep)`);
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
    let added = [];
    let robotsLines = [];
    if (autoAdd && proposals.length && robots) {
      const vetted = await robotsVetted(proposals, robots);
      proposals = vetted.proposals;
      robotsLines = vetted.lines;
      for (const l of robotsLines) say(l);
    }
    if (autoAdd && proposals.length) {
      const res = autoAddBoards({ paths, proposals, blocked, blockedDomains, today });
      added = res.added;
      say(res.line);
    }
    const head = sweep ? '' : `The sweep did not finish (exit ${res.code}${res.error?.killed ? ', stopped at the time limit' : ''}); no proposals this week.\n\n`;
    const report = proposalsMarkdown({ date: today, proposals, sweep: sweep ?? {}, autoAdd, added });
    const robotsNote = robotsLines.length ? `\n${robotsLines.map((l) => `- ${l.replace(/^ats-sweep: /, '')}`).join('\n')}\n` : '';
    // scan-ats-full counts a board it could not fetch as scanned, so an all-unreachable week reads like a healthy empty
    // one unless the unreachable count is listed.
    const unreachable = Number(sweep?.unreachableBoards ?? 0);
    const unreachableNote = unreachable > 0 ? `\n${unreachable} of the boards read were unreachable (their postings were not read).\n` : '';
    writeFileSync(join(paths.dataDir, REPORT_FILE), `${head}${report}${unreachableNote}${auditNote ? `\n${auditNote}\n` : ''}${robotsNote}`);
    writeFileSync(join(paths.dataDir, STATE_FILE), `${JSON.stringify({ ...(readJson(join(paths.dataDir, STATE_FILE)) ?? {}), lastEnd: new Date().toISOString(), lastDate: today, ok: Boolean(sweep), partial, companiesScanned: sweep?.companiesScanned ?? null, companiesAvailable: sweep?.companiesAvailable ?? null, unreachableBoards: sweep ? unreachable : null, ats: atsArg || null, proposals: proposals.length, ...(added.length ? { added: added.map((p) => p.company), addedCount: added.length, addedAt: today } : {}), ...(robotsLines.length ? { robotsSkipped: robotsLines.map((l) => l.replace(/^ats-sweep: /, '')), robotsSkippedAt: today } : {}) })}\n`);
    await appendLedger(paths.dataDir, zeroRow({ date: today, step: 'ats-sweep', feature: 'U1', rows: proposals.length }));
    say(sweep ? `ats-sweep: ${sweep.companiesScanned ?? '?'}${partial ? ` of ${sweep.companiesAvailable ?? '?'}` : ''} boards read${partial ? ' (partial: stopped early)' : ''}${unreachable > 0 ? ` (${unreachable} unreachable)` : ''}, ${sweep.postingsKept ?? 0} matching postings, ${proposals.length} board proposal(s) in data/${REPORT_FILE}` : `ats-sweep: scan-ats-full did not finish (exit ${res.code}); see data/${REPORT_FILE}`);
    return { proposals, sweep, ok: Boolean(sweep), partial, added };
  } finally {
    rmSync(join(paths.dataDir, LOCK_FILE), { force: true });
  }
}

// Due when no sweep ever started, or the last start is SWEEP_EVERY_MS old, and no live sweep holds the lock.
export function sweepDue(dataDir, nowMs = Date.now()) {
  if (lockLive(readJson(join(dataDir, LOCK_FILE)), nowMs)) return false;
  const last = Date.parse(readJson(join(dataDir, STATE_FILE))?.lastStart ?? '');
  return !Number.isFinite(last) || nowMs - last >= SWEEP_EVERY_MS;
}

/**
 * Called by the hourly entry: when a sweep is due, starts this script as a detached process with its output in
 * data/logs/ats-sweep.log and returns its pid; otherwise null. spawnFn replaces child_process.spawn in tests.
 */
export function startSweepIfDue({ root, packRoot, dataDir, nowMs = Date.now(), spawnFn = spawn }) {
  if (!sweepDue(dataDir, nowMs)) return null;
  return startSweep({ root, packRoot, dataDir, nowMs, spawnFn });
}

// Starts a sweep now without the 7-day wait (scripts/backfill.mjs); a live sweep's lock still stops it.
export function startSweep({ root, packRoot, dataDir, nowMs = Date.now(), spawnFn = spawn }) {
  // A root without the upstream sweep (a test root) has nothing to start.
  if (!existsSync(join(root, 'scan-ats-full.mjs')) || lockLive(readJson(join(dataDir, LOCK_FILE)), nowMs)) return null;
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

// Postings above entry level do not count toward a board, nor postings the student's preset title rules leave out
// (include/exclude, as the bigtech feed reads them), so a board full of senior roles that only matched portals.yml
// title_filter's field words is never added. Unlevelled entry titles ("Associate Analyst") still count.
export function sweepTitleOk(config, merged = loadMerged(config?.presets ?? []) ?? {}) {
  const rules = effectiveTitleRules(merged, config ?? {});
  const any = (patterns, title) => patterns.some((p) => new RegExp(p, 'i').test(title));
  return (title) => !SENIOR_TITLE.test(title) && (!rules.include.length || any(rules.include, title)) && !any(rules.exclude, title);
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: { since: 'int', ats: 'string', limit: 'int' } });
  for (const [name, v] of [['--since', flags.since], ['--limit', flags.limit]]) if (v !== undefined && !(Number.isInteger(v) && v > 0)) throw new UsageError(`${name} expects a positive whole number`);
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
  const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
  const say = deps.say ?? ((l) => console.log(l));
  // A config.yml that fails to load cannot say whether the student turned auto_add off, so the sweep only proposes.
  // loadStudentConfig types auto_add as a boolean, so a text yes, no or a typo stops the load naming the key.
  const autoAdd = config ? config.ats_sweep?.auto_add !== false : false;
  if (!config) say('ats-sweep: config/student.yml not read; boards are only proposed this week');
  const res = await runSweep({ paths, today, runner: deps.runner ?? runResult, since: flags.since ?? 7, ats: flags.ats ?? '', limit: flags.limit ?? 0, autoAdd, titleOk: sweepTitleOk(config), say });
  return res.locked ? 3 : 0;
}

if (isMain(import.meta.url)) await runCli(() => main());

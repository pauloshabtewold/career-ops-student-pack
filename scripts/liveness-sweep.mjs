#!/usr/bin/env node
// Weekly liveness sweep of Pending rows, API-only: check-liveness runs with --no-fallback so no browser opens.
// Only EXPIRED results change the pipeline (moved to Skipped); 'uncertain' is never treated as closed and never recorded
// as checked, so it is asked again next week. --skip-days N leaves out URLs this sweep checked in the last N days
// (data/liveness-checked.tsv), the same rule as the personal sweep.
// --top N runs the daily top check instead (dailyTop): the N best-scored Pending rows through the ATS API only.
// Usage: liveness-sweep.mjs [--root R] [--data-dir D] [--skip-days N] [--limit N] [--top N] [--today YYYY-MM-DD] [--dry-run]
// Prints one summary line last. Exit 0, 1 when the pipeline lock is held or a check-liveness batch failed (the line
// starts 'liveness sweep: FAILED'), 2 usage.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { LockTimeoutError } from '../lib/dir-lock.mjs';
import { parsePipeline, sectionRows } from '../lib/pipeline-md.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runResult } from '../lib/run.mjs';
import { appendTsv, readTsv } from '../lib/tsv.mjs';
import { withTempDir } from '../lib/temp-dir.mjs';
import { applyTriageFile } from './apply-triage.mjs';
import { effectiveLimits } from './budget.mjs';

// check-liveness's verdict line ('<icon> <status> [(api)] [label]  <url>'), anchored at the line start: its indented
// reason line under a non-active verdict starts with spaces, so a reason naming a status word and a URL is never read
// as a verdict.
const RESULT_RE = /^(?:\S+[ \t]+)?(active|expired|uncertain)\b.*?(https?:\/\/[^\s|)\]>]+)\s*$/i;
export const CHECKED_FILE = 'liveness-checked.tsv';
const CHECKED_HEADER = ['url', 'date', 'status'];
const DAY_MS = 86400000;

// argv is everything after node; check-liveness may exit non-zero after printing results, so stdout is kept.
export const defaultRunner = async (argv, { cwd }) => runResult(process.execPath, argv, { cwd });

// check-liveness exits 1 both when a posting is expired or uncertain and when it crashed, so the exit code alone says
// nothing: a batch failed when it exited non-zero with fewer verdict lines than URLs sent, or printed no verdict at all.
// Its first stderr line, else the runner's error (a timeout or a spawn failure leaves stderr empty), or the exit code
// alone is the reason, so a crash never reads as "0 expired".
export function batchFailure(res, sent, found) {
  const code = res?.code ?? 0;
  if (found >= sent || (found > 0 && code === 0)) return null;
  const why = String(res?.stderr || res?.error?.message || '').split('\n').map((l) => l.trim()).find(Boolean);
  return `exit ${code}${why ? `: ${why.slice(0, 200)}` : ''}`;
}

// Every triaged Pending row is checked: with no score floor any of them can reach the daily top 10. With skipDays > 0 a
// row this sweep checked within that many days of today (checked: url -> latest date) is left out.
export function selectRows(doc, { checked = new Map(), today, skipDays = 0 } = {}) {
  const since = Date.parse(`${today}T00:00:00Z`) - skipDays * DAY_MS;
  return sectionRows(doc, 'Pending')
    .map(({ row }) => row)
    .filter((row) => Number.isFinite(Number(row.notes.get('triage'))))
    .filter((row) => /^https?:\/\//i.test(row.url) && !/(^|\.)linkedin\.com$/i.test(new URL(row.url).hostname))
    .filter((row) => !(skipDays > 0 && Date.parse(`${checked.get(row.url) ?? '1970-01-01'}T00:00:00Z`) > since));
}

// url -> latest date a definite (active or expired) result was recorded.
async function readChecked(file) {
  const out = new Map();
  if (!existsSync(file)) return out;
  for (const r of (await readTsv(file)).rows) if (r.url && /^\d{4}-\d{2}-\d{2}$/.test(r.date ?? '') && (out.get(r.url) ?? '') < r.date) out.set(r.url, r.date);
  return out;
}

export function parseLiveness(stdout) {
  const out = [];
  for (const line of stdout.split('\n')) {
    const m = RESULT_RE.exec(line);
    if (m) out.push({ status: m[1].toLowerCase(), url: m[2] });
  }
  return out;
}

export async function sweep({ root, dataDir, config, limit, dryRun, today = '', skipDays = 0, runner = defaultRunner }) {
  const { values } = effectiveLimits(config);
  const batchSize = values.liveness_batch;
  const pipelineFile = join(dataDir, 'pipeline.md');
  const checkedFile = join(dataDir, CHECKED_FILE);
  let rows = selectRows(parsePipeline(readFileSync(pipelineFile, 'utf8')), { checked: skipDays > 0 ? await readChecked(checkedFile) : new Map(), today, skipDays });
  if (limit) rows = rows.slice(0, limit);
  const expired = [];
  const definite = [];
  let uncertain = 0;
  const failed = [];
  await withTempDir('liveness-', async (tmp) => {
    for (let i = 0; i < rows.length; i += batchSize) {
      const file = join(tmp, `batch-${i}.txt`);
      const urls = rows.slice(i, i + batchSize).map((r) => r.url);
      writeFileSync(file, `${urls.join('\n')}\n`);
      const res = await runner(['check-liveness.mjs', '--no-fallback', '--no-record', '--file', file], { cwd: root });
      const found = parseLiveness(String(res?.stdout ?? ''));
      const why = batchFailure(res, urls.length, found.length);
      if (why) failed.push({ urls: urls.length, why });
      for (const r of found) {
        if (r.status === 'expired') expired.push(r.url);
        if (r.status === 'uncertain') uncertain++;
        else definite.push({ url: r.url, date: today, status: r.status });
      }
    }
  });
  const verdicts = new Map(expired.map((url) => [url, { verdict: 'EXPIRED', score: '0.0', reason: 'liveness sweep: posting closed' }]));
  const counts = expired.length ? await applyTriageFile({ pipelineFile, verdicts, dryRun }) : null;
  if (!dryRun && today && definite.length) await appendTsv(checkedFile, CHECKED_HEADER, definite);
  return { checked: rows.length, expired: expired.length, uncertain, counts, failed };
}


// ---- Daily top check. A posting a new grad wants often closes within days, so besides the weekly sweep the daily run
// asks the ATS API alone (upstream liveness-api.mjs checkLivenessViaApi, no browser and no headless page) about the
// DAILY_TOP best-scored Pending rows, so a closed posting drops out before it reaches an apply batch. Only an expired
// answer moves a row; a host with no API, or no answer, leaves the row as it is.
export const DAILY_TOP = 25;
// One child for all URLs, run from the career-ops root, where liveness-api.mjs lives; it prints one { url, result } line
// per URL ('expired', 'active' or null).
export const API_LIVENESS = "const { checkLivenessViaApi } = await import(new URL('liveness-api.mjs', 'file://' + process.cwd() + '/').href); for (const url of process.argv.slice(1)) { let r = null; try { r = await checkLivenessViaApi(url); } catch {} console.log(JSON.stringify({ url, result: r?.result ?? null })); }";
const AGGREGATOR_HOST = /(^|\.)(linkedin|indeed|glassdoor|ziprecruiter|monster|simplify|jobright|zapply)\.(com|jobs|ai)$/i;

// True for a URL that parses and is not on an aggregator host; a malformed URL (https://[x) is not eligible.
const employerHost = (url) => {
  try {
    return !AGGREGATOR_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

// The top Pending rows by triage score (higher first; a tie keeps file order) with an employer web URL: a LinkedIn or
// other aggregator page has no ATS API answer.
export function topRows(doc, top = DAILY_TOP) {
  return sectionRows(doc, 'Pending')
    .map(({ row }) => row)
    .filter((row) => Number.isFinite(Number(row.notes.get('triage'))) && /^https?:\/\//i.test(row.url) && employerHost(row.url))
    .map((row, i) => ({ row, i }))
    .sort((a, b) => Number(b.row.notes.get('triage')) - Number(a.row.notes.get('triage')) || a.i - b.i)
    .slice(0, top)
    .map((x) => x.row);
}

// The API child's lines as [{ url, result }]; a line that is not that JSON is skipped.
export function parseApiLines(stdout) {
  const out = [];
  for (const line of String(stdout ?? '').split('\n')) {
    try {
      const v = JSON.parse(line);
      if (v && typeof v.url === 'string') out.push({ url: v.url, result: v.result ?? null });
    } catch {
      // Not a result line.
    }
  }
  return out;
}

export const defaultApiRunner = (root, urls) => runResult(process.execPath, ['--input-type=module', '-e', API_LIVENESS, ...urls], { cwd: root, timeout: 5 * 60 * 1000 });

export async function dailyTop({ root, dataDir, today = '', top = DAILY_TOP, dryRun = false, api = defaultApiRunner }) {
  const pipelineFile = join(dataDir, 'pipeline.md');
  if (!existsSync(pipelineFile)) return { checked: 0, expired: 0, unknown: 0, counts: null };
  const rows = topRows(parsePipeline(readFileSync(pipelineFile, 'utf8')), top);
  const results = rows.length ? parseApiLines(api(root, rows.map((r) => r.url)).stdout) : [];
  const expired = results.filter((r) => r.result === 'expired').map((r) => r.url);
  const verdicts = new Map(expired.map((url) => [url, { verdict: 'EXPIRED', score: '0.0', reason: `liveness daily check ${today}: posting closed (ATS API)` }]));
  const counts = expired.length ? await applyTriageFile({ pipelineFile, verdicts, dryRun }) : null;
  return { checked: rows.length, expired: expired.length, unknown: rows.length - results.filter((r) => r.result).length, counts };
}

// The JSON result first (callers parse it), then one summary line last.
export async function main(argv = process.argv.slice(2), { say = console.log, runner, api } = {}) {
  const { flags } = parseArgs(argv, { flags: { limit: 'int', 'skip-days': 'int', top: 'int' } });
  if (flags.skipDays !== undefined && flags.skipDays < 0) throw new UsageError('--skip-days expects 0 or more');
  if (flags.top !== undefined && !(flags.top > 0)) throw new UsageError('--top expects 1 or more');
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root });
  if (!config) throw new Error('config/student.yml is missing: start the personalization interview first');
  const today = flags.today ?? createClock({ timezone: config.timezone }).today();
  try {
    if (flags.top !== undefined) {
      const res = await dailyTop({ root: paths.root, dataDir: paths.dataDir, today, top: flags.top, dryRun: flags.dryRun, ...(api ? { api } : {}) });
      say(JSON.stringify(res));
      say(`liveness daily check: top ${res.checked} Pending rows asked through the ATS API, ${res.expired} expired moved to Skipped, ${res.unknown} with no API answer left in Pending${flags.dryRun ? ' (dry run)' : ''}`);
      return 0;
    }
    const res = await sweep({ root: paths.root, dataDir: paths.dataDir, config, limit: flags.limit, dryRun: flags.dryRun, today, skipDays: flags.skipDays ?? 0, ...(runner ? { runner } : {}) });
    say(JSON.stringify(res));
    // A failed check is the last line and exit 1, so the daily run lists the step as failed and sweeps again next run.
    if (res.failed.length) {
      const missed = res.failed.reduce((n, f) => n + f.urls, 0);
      say(`liveness sweep: FAILED: check-liveness failed on ${res.failed.length} batch(es), ${missed} of ${res.checked} URL(s) not checked (${res.failed[0].why}); ${res.expired} expired moved to Skipped from the batches that ran${flags.dryRun ? ' (dry run)' : ''}`);
      return 1;
    }
    say(`liveness sweep: ${res.checked} checked, ${res.expired} expired moved to Skipped, ${res.uncertain} uncertain left in Pending${flags.dryRun ? ' (dry run)' : ''}`);
    return 0;
  } catch (err) {
    if (err instanceof LockTimeoutError) {
      say('liveness sweep: data/pipeline.md is locked by another process; nothing moved');
      return 1;
    }
    throw err;
  }
}

if (isMain(import.meta.url)) await runCli(() => main());

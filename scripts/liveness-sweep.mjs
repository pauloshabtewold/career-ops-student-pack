#!/usr/bin/env node
// Weekly liveness sweep of Pending rows, API-only: check-liveness runs with --no-fallback so no browser opens.
// Only EXPIRED results change the pipeline (moved to Skipped); 'uncertain' is never treated as closed and never recorded
// as checked, so it is asked again next week. --skip-days N leaves out URLs this sweep checked in the last N days
// (data/liveness-checked.tsv), the same rule as the personal sweep.
// Usage: liveness-sweep.mjs [--root R] [--data-dir D] [--skip-days N] [--limit N] [--today YYYY-MM-DD] [--dry-run]
// Prints one summary line last. Exit 0, 1 when the pipeline lock is held, 2 usage.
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
  await withTempDir('liveness-', async (tmp) => {
    for (let i = 0; i < rows.length; i += batchSize) {
      const file = join(tmp, `batch-${i}.txt`);
      writeFileSync(file, `${rows.slice(i, i + batchSize).map((r) => r.url).join('\n')}\n`);
      const res = await runner(['check-liveness.mjs', '--no-fallback', '--no-record', '--file', file], { cwd: root });
      for (const r of parseLiveness(res.stdout)) {
        if (r.status === 'expired') expired.push(r.url);
        if (r.status === 'uncertain') uncertain++;
        else definite.push({ url: r.url, date: today, status: r.status });
      }
    }
  });
  const verdicts = new Map(expired.map((url) => [url, { verdict: 'EXPIRED', score: '0.0', reason: 'liveness sweep: posting closed' }]));
  const counts = expired.length ? await applyTriageFile({ pipelineFile, verdicts, dryRun }) : null;
  if (!dryRun && today && definite.length) await appendTsv(checkedFile, CHECKED_HEADER, definite);
  return { checked: rows.length, expired: expired.length, uncertain, counts };
}

// The JSON result first (callers parse it), then one summary line last.
export async function main(argv = process.argv.slice(2), { say = console.log, runner } = {}) {
  const { flags } = parseArgs(argv, { flags: { limit: 'int', 'skip-days': 'int' } });
  if (flags.skipDays !== undefined && flags.skipDays < 0) throw new UsageError('--skip-days expects 0 or more');
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root });
  if (!config) throw new Error('config/student.yml is missing: start the personalization interview first');
  const today = flags.today ?? createClock({ timezone: config.timezone }).today();
  try {
    const res = await sweep({ root: paths.root, dataDir: paths.dataDir, config, limit: flags.limit, dryRun: flags.dryRun, today, skipDays: flags.skipDays ?? 0, ...(runner ? { runner } : {}) });
    say(JSON.stringify(res));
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

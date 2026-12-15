#!/usr/bin/env node
// The weekly filter report: what the free filters dropped or held, and why, from data/filter-drops.tsv (lib/job-prefs.mjs).
// Every drop the daily triage makes before a model call is logged there with its rule and reason; this groups the last
// 7 days by rule, worst first, with a few examples each, so the student can see whether a preference cuts too much.
// No model call. daily.mjs adds the same lines to Sunday's digest, with the week's picks line (picksReport).
// Usage: filter-report.mjs [--root R] [--data-dir D] [--today YYYY-MM-DD] [--days N] [--json]
import { join } from 'node:path';
import { readActionLog, detailValue } from '../lib/action-log.mjs';
import { parseArgs, runCli, isMain } from '../lib/args.mjs';
import { listBatches, readBatch } from '../lib/batch-file.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { readDrops } from '../lib/job-prefs.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { filterReport } from '../lib/shared/job-filters.mjs';

const shift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// The report for the `days` days ending today (inclusive).
export async function weeklyFilterReport({ dataDir, today, days = 7 }) {
  return filterReport(await readDrops(dataDir), { from: shift(today, -(days - 1)), to: today });
}

// Fit-score buckets of the picks line, highest first; an item with no score counts under "no score".
const PICK_BUCKETS = Object.freeze([['4.0+', 4, Infinity], ['3.5-3.9', 3.5, 4], ['3.0-3.4', 3, 3.5], ['under 3.0', -Infinity, 3]]);
const bucketOf = (score) => (typeof score === 'number' && Number.isFinite(score) ? PICK_BUCKETS.find(([, lo, hi]) => score >= lo && score < hi)[0] : 'no score');

/**
 * picksReport({ dataDir, today, days }) -> { buckets, lines }: the application batch items picked in the `days` days ending
 * today (data/batches/<date>-apply-<n>), grouped by fit score, with how many the student applied to (an apply.submit or
 * apply.easy_apply row in data/action-log.tsv) and how many were dropped (apply.dropped). No model call; no line when
 * nothing was picked.
 */
export async function picksReport({ dataDir, today, days = 7 }) {
  const from = shift(today, -(days - 1));
  const ids = listBatches(dataDir).filter((id) => /^\d{4}-\d{2}-\d{2}-apply-\d+$/.test(id) && id.slice(0, 10) >= from && id.slice(0, 10) <= today);
  const rows = ids.length ? await readActionLog(join(dataDir, 'action-log.tsv')).catch(() => []) : [];
  const outcome = new Map();
  for (const r of rows) {
    const key = `${detailValue(r.detail, 'batch')}#${detailValue(r.detail, 'item')}`;
    if (r.action === 'apply.submit' || r.action === 'apply.easy_apply') outcome.set(key, 'applied');
    else if (r.action === 'apply.dropped' && outcome.get(key) !== 'applied') outcome.set(key, 'dropped');
  }
  const buckets = new Map([...PICK_BUCKETS.map(([b]) => b), 'no score'].map((b) => [b, { picked: 0, applied: 0, dropped: 0 }]));
  for (const id of ids) {
    const batch = readBatch(dataDir, id);
    (batch?.items ?? []).forEach((it, i) => {
      const b = buckets.get(bucketOf(it.score));
      b.picked += 1;
      const done = outcome.get(`${id}#${i + 1}`);
      if (done) b[done] += 1;
    });
  }
  const used = [...buckets].filter(([, b]) => b.picked);
  const lines = used.length ? [`picks this week by fit: ${used.map(([name, b]) => `${name} ${b.picked} picked, ${b.applied} applied, ${b.dropped} dropped`).join('; ')}`] : [];
  return { buckets: Object.fromEntries(used), lines };
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: { days: 'int', json: 'boolean' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root });
  const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
  const res = await weeklyFilterReport({ dataDir: paths.dataDir, today, days: flags.days ?? 7 });
  console.log(flags.json ? JSON.stringify(res, null, 2) : res.lines.join('\n'));
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);

#!/usr/bin/env node
// The weekly filter report: what the free filters dropped or held, and why, from data/filter-drops.tsv (lib/job-prefs.mjs).
// Every drop the daily triage makes before a model call is logged there with its rule and reason; this groups the last
// 7 days by rule, worst first, with a few examples each, so the student can see whether a preference cuts too much.
// No model call. daily.mjs adds the same lines to Sunday's digest.
// Usage: filter-report.mjs [--root R] [--data-dir D] [--today YYYY-MM-DD] [--days N] [--json]
import { parseArgs, runCli, isMain } from '../lib/args.mjs';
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

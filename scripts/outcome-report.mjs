#!/usr/bin/env node
// The outcome report, run when the student asks for it: which applications led to an interview, read from the tracker
// (data/applications.md) and the status ledger (data/status-log.tsv). It prints the interview rate by source, by fit band (the tracker score), by
// days from posting to applying and by resume variant, each with its count, so a small group reads as small. Rows carry
// their source, posting date and variant in the notes (src=, posted=, variant=); a row without one counts as unknown.
// At 40 or more applications with an outcome it adds the verdict 'your scores predict interviews: yes|no' (higher fit
// bands get the higher interview rate); below that it prints 'not enough outcomes'. --refit fits a logistic model of
// interview on fit score and posting age once 60 or more applications have an outcome and prints the proposed weights
// only: nothing here changes a weight, a score or a file.
// The counting, the verdict and the refit are lib/shared/outcome-stats.mjs, shared with the personal report.
// Usage: outcome-report.mjs [--refit] [--json] [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0 always (an empty tracker gives an empty report), 2 usage.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { trackerRows } from './after-apply.mjs';
import { outcomeRows, rateBy, refit, reportLines, verdict } from '../lib/shared/outcome-stats.mjs';

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: { refit: 'boolean' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const say = deps.say ?? ((l) => console.log(l));
  const today = flags.today ?? createClock({}).today();
  const logFile = join(paths.dataDir, 'status-log.tsv');
  const rows = outcomeRows(trackerRows(paths.dataDir), existsSync(logFile) ? readFileSync(logFile, 'utf8') : '', today);
  const refitResult = flags.refit ? refit(rows) : undefined;
  if (flags.json) say(JSON.stringify({ rows: rows.length, bySource: rateBy(rows, 'source'), byBand: rateBy(rows, 'band'), byAge: rateBy(rows, 'age'), byVariant: rateBy(rows, 'variant'), verdict: verdict(rows), ...(flags.refit ? { refit: refitResult } : {}) }));
  else for (const l of reportLines(rows, { refitResult, verdictLine: true })) say(l);
  return 0;
}

if (isMain(import.meta.url)) await runCli(() => main());

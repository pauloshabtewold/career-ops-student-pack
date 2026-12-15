#!/usr/bin/env node
// The outcome report, run when the student asks for it: which applications led to an interview, read from the tracker
// (data/applications.md) and the status ledger (data/status-log.tsv). It prints the interview rate by source, by fit band (the tracker score), by
// days from posting to applying and by resume variant, each with its count, so a small group reads as small. Rows carry
// their source, posting date and variant in the notes (src=, posted=, variant=); a row without one counts as unknown.
// At 40 or more applications with an outcome it adds the verdict 'your scores predict interviews: yes|no' (higher fit
// bands get the higher interview rate); below that it prints 'not enough outcomes'. --refit fits a logistic model of
// interview on fit score and posting age once 60 or more applications have an outcome and prints the proposed weights
// only: nothing here changes a weight, a score or a file. Without --refit the report shows the refit's progress ('N of 60
// outcomes'), then the command to print the proposal; the Sunday digest carries the full report (outcomeReportLines).
// The counting, the verdict and the refit are lib/shared/outcome-stats.mjs, shared with the personal report.
// Usage: outcome-report.mjs [--refit] [--json] [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0 always (an empty tracker gives an empty report), 2 usage.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { trackerRows } from './after-apply.mjs';
import { MIN_GROUP } from '../lib/reply-rates.mjs';
import { VERDICT_MIN, outcomeRows, rateBy, refit, reportLines, verdict } from '../lib/shared/outcome-stats.mjs';

// The command a report without --refit names once 60 outcomes exist (before that it shows 'N of 60 outcomes').
export const REFIT_COMMAND = 'node student/scripts/outcome-report.mjs --refit';

const readRows = (dataDir, today) => {
  const logFile = join(dataDir, 'status-log.tsv');
  return outcomeRows(trackerRows(dataDir), existsSync(logFile) ? readFileSync(logFile, 'utf8') : '', today);
};

/**
 * outcomeSummary({ dataDir, today }) -> a one-line summary of the report: applied and interviewed counts, the source
 * with the best interview rate among sources with MIN_GROUP or more applications, and the verdict (or how many outcomes
 * it still needs). Empty string when no row has been applied.
 */
export function outcomeSummary({ dataDir, today }) {
  const rows = readRows(dataDir, today);
  if (!rows.length) return '';
  const interviewed = rows.filter((r) => r.interviewed).length;
  const pct = (x) => `${Math.round(x * 100)}%`;
  const best = rateBy(rows, 'source').filter((g) => g.value !== 'unknown' && g.applied >= MIN_GROUP).sort((a, b) => b.rate - a.rate)[0];
  const v = verdict(rows);
  return [
    `outcome report: ${rows.length} applied, ${interviewed} interviewed (${pct(interviewed / rows.length)})`,
    best ? `best source ${best.value} (${best.interviewed} of ${best.applied})` : '',
    v.predicts === null ? `scores vs interviews: not enough outcomes (${v.n} of ${VERDICT_MIN})` : `your scores predict interviews: ${v.predicts ? 'yes' : 'no'}`,
    'say "outcome report" for the full table',
  ].filter(Boolean).join('; ');
}

/**
 * outcomeReportLines({ dataDir, today }) -> the full report lines for the Sunday digest (the same lines the report
 * prints: rates by source, fit band, posting age and resume variant, the refit progress and the verdict); [] when no row
 * has been applied.
 */
export function outcomeReportLines({ dataDir, today }) {
  const rows = readRows(dataDir, today);
  return rows.length ? reportLines(rows, { verdictLine: true, refitCommand: REFIT_COMMAND }) : [];
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: { refit: 'boolean' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const say = deps.say ?? ((l) => console.log(l));
  const today = flags.today ?? createClock({}).today();
  const rows = readRows(paths.dataDir, today);
  const refitResult = flags.refit ? refit(rows) : undefined;
  if (flags.json) say(JSON.stringify({ rows: rows.length, bySource: rateBy(rows, 'source'), byBand: rateBy(rows, 'band'), byAge: rateBy(rows, 'age'), byVariant: rateBy(rows, 'variant'), verdict: verdict(rows), ...(flags.refit ? { refit: refitResult } : {}) }));
  else for (const l of reportLines(rows, { refitResult, verdictLine: true, refitCommand: REFIT_COMMAND })) say(l);
  return 0;
}

if (isMain(import.meta.url)) await runCli(() => main());

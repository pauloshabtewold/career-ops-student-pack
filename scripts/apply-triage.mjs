#!/usr/bin/env node
// Applies triage verdicts to data/pipeline.md.
// Input lines: TRIAGE: PASS|MARGINAL|FAIL|SKIP|EXPIRED|BROWSER | url | X.X[/5] | reason   (extra columns tolerated)
// PASS and MARGINAL stay in Pending with triage= and reason=, and a trailing 'missing: a / b / c' in the reason becomes a
// missing= note. FAIL, SKIP and EXPIRED go to Skipped. BROWSER moves
// the row to Flagged because the JD must be read in the browser. EXPIRED and BROWSER also act on Flagged rows;
// dead is dead wherever the row sits.
// Usage: apply-triage.mjs <results.txt> [--data-dir D] [--dry-run]    prints JSON counts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { LockTimeoutError, withLock } from '../lib/dir-lock.mjs';
import { appendLines, ensureSections, formatRow, getSection, parsePipeline, parseRow, serializePipeline } from '../lib/pipeline-md.mjs';
import { createClock } from '../lib/clock.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { VERDICT_RE } from '../lib/triage-verdict.mjs';
import { writeAtomic } from '../lib/tsv.mjs';

const clean = (s) => s.replace(/[|;\n]/g, ',').trim();
// The trailing ' missing: a / b / c' segment daily triage appends (the top 3 requirements the bullet bank does not back).
// The last one is the code's: a 'missing:' inside the model's own reason stays in the reason.
const MISSING_SEGMENT = /(?:^|\s+)missing:\s*((?:(?!missing:).)*)$/;

// One verdict line's reason, split into the reason proper and the missing requirements (joined by ' / ', or '').
export function splitMissing(reason) {
  const m = MISSING_SEGMENT.exec(reason);
  if (!m) return { reason, missing: '' };
  const missing = m[1].split(/\s+\/\s+/).map((t) => t.trim()).filter(Boolean).join(' / ');
  return { reason: reason.slice(0, m.index).trim(), missing };
}

export function parseResults(text) {
  const verdicts = new Map();
  for (const line of text.split('\n')) {
    const m = VERDICT_RE.exec(line);
    if (m) verdicts.set(m[2], { verdict: m[1], score: Number(m[3]).toFixed(1), ...splitMissing(clean(m[4])) });
  }
  return verdicts;
}

const moved = (row, notes) => {
  const next = { ...row, checkbox: null, notes: new Map([...row.notes, ...notes]) };
  return formatRow(next);
};
// A row entering Flagged carries flagged=<day>: scripts/flagged.mjs expires rows 14 days after that day, not after the
// day the row was imported.
const intoFlagged = (row, notes, today) => moved(row, [...notes, ...(row.notes.has('flagged') ? [] : [['flagged', today]])]);

function browserRow(row, v, inFlagged, acc) {
  if (Number(v.score) > 0) row.notes.set('triage', v.score);
  row.notes.set('reason', v.reason);
  if (inFlagged) {
    row.notes.set('flag', 'browser-jd');
    return [formatRow(row)];
  }
  acc.toFlagged.push(intoFlagged(row, [['flag', 'browser-jd']], acc.today));
  return [];
}

// A missing= note carries the requirements the bank does not back, as check= is pulled out of the reason; a verdict
// without a missing: segment clears an older one.
function judgedRow(row, v, verdict, acc) {
  row.notes.delete('triage');
  row.notes.delete('missing');
  if (verdict === 'PASS' || verdict === 'MARGINAL') {
    row.notes.set('triage', v.score);
    row.notes.set('reason', v.reason);
    if (v.missing) row.notes.set('missing', v.missing);
    for (const c of v.reason.matchAll(/check=([a-z-]+)/g)) if (!row.notes.has('check')) row.notes.set('check', c[1]);
    return [formatRow(row)];
  }
  if (verdict === 'ANOMALY') acc.toFlagged.push(intoFlagged(row, [['flag', 'review'], ['triage', v.score], ['reason', v.reason]], acc.today));
  else acc.toSkipped.push(moved(row, [['triage', v.score], ['reason', v.reason]]));
  return [];
}

function triageLine(line, name, verdicts, acc) {
  const row = parseRow(line);
  const v = row && verdicts.get(row.url);
  if (!v) return [line];
  const inFlagged = name === 'Flagged';
  let { verdict } = v;
  if (inFlagged && verdict !== 'EXPIRED' && verdict !== 'BROWSER') return [line];
  // A JD that addresses the AI is never auto-queued: a person reads it first.
  if (['PASS', 'MARGINAL', 'FAIL'].includes(verdict) && /^ANOMALY/i.test(v.reason)) verdict = 'ANOMALY';
  acc.found.add(row.url);
  acc.counts[verdict === 'ANOMALY' ? 'MARGINAL' : verdict]++;
  if (verdict === 'EXPIRED') {
    acc.toSkipped.push(moved(row, [['triage', v.score], ['expired', v.reason]]));
    return [];
  }
  if (verdict === 'BROWSER') return browserRow(row, v, inFlagged, acc);
  return judgedRow(row, v, verdict, acc);
}

// Mutates doc; returns counts. A row only moves once, and notes keep their order so diffs stay small. today stamps the
// flagged= note of rows moved to Flagged.
export function applyVerdicts(doc, verdicts, { today = createClock().today() } = {}) {
  ensureSections(doc);
  const counts = { PASS: 0, MARGINAL: 0, FAIL: 0, SKIP: 0, EXPIRED: 0, BROWSER: 0, notFound: 0 };
  const acc = { counts, found: new Set(), toFlagged: [], toSkipped: [], today };
  for (const name of ['Pending', 'Flagged']) {
    const sec = getSection(doc, name);
    sec.lines = sec.lines.flatMap((line) => triageLine(line, name, verdicts, acc));
  }
  appendLines(doc, 'Flagged', acc.toFlagged);
  appendLines(doc, 'Skipped', acc.toSkipped);
  counts.notFound = [...verdicts.keys()].filter((u) => !acc.found.has(u)).length;
  return counts;
}

export async function applyTriageFile({ pipelineFile, verdicts, dryRun = false, lockOptions, today = createClock().today() }) {
  return withLock(
    pipelineFile,
    () => {
      const doc = parsePipeline(readFileSync(pipelineFile, 'utf8'));
      const counts = applyVerdicts(doc, verdicts, { today });
      if (!dryRun) writeAtomic(pipelineFile, serializePipeline(doc));
      return counts;
    },
    lockOptions,
  );
}

async function main() {
  const { command, positionals: rest, flags } = parseArgs(process.argv.slice(2), { flags: {} });
  const positionals = command === null ? rest : [command, ...rest];
  if (positionals.length !== 1) throw new UsageError('usage: apply-triage.mjs <results.txt>');
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const verdicts = parseResults(readFileSync(positionals[0], 'utf8'));
  try {
    const counts = await applyTriageFile({ pipelineFile: join(paths.dataDir, 'pipeline.md'), verdicts, dryRun: flags.dryRun, today: flags.today });
    console.log(JSON.stringify(counts));
    return 0;
  } catch (err) {
    if (err instanceof LockTimeoutError) {
      console.error(`apply-triage: ${err.lockDir} is held by another process; pipeline.md left unchanged`);
      return 1;
    }
    throw err;
  }
}

if (isMain(import.meta.url)) await runCli(main);

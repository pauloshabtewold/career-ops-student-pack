#!/usr/bin/env node
// Applies triage verdicts to data/pipeline.md.
// Input lines: TRIAGE: PASS|MARGINAL|FAIL|SKIP|EXPIRED|BROWSER | url | X.X[/5] | reason   (extra columns tolerated)
// PASS and MARGINAL stay in Pending with triage= and reason=, and a trailing 'missing: a / b / c' in the reason becomes a
// missing= note. FAIL, SKIP and EXPIRED go to Skipped. BROWSER moves
// the row to Flagged because the JD must be read in the browser (its score, when above 0, becomes triage= and a trailing
// missing: segment missing=, as for PASS). EXPIRED and BROWSER also act on Flagged rows;
// dead is dead wherever the row sits.
// When one verdict key names two or more open rows (Pending and Flagged) the verdict cannot say which row it scored, so
// it is refused, every row it names stays as it is and the refusal line names them (port of the personal rule, DIF-061).
// Usage: apply-triage.mjs <results.txt> [--data-dir D] [--dry-run]    prints JSON counts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hidesPlaces } from '../lib/ats-boards.mjs';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { LockTimeoutError, withLock } from '../lib/dir-lock.mjs';
import { appendLines, ensureSections, formatRow, getSection, parsePipeline, parseRow, sectionRows, serializePipeline } from '../lib/pipeline-md.mjs';
import { createClock } from '../lib/clock.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { VERDICT_RE } from '../lib/triage-verdict.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import { urlKey } from '../lib/url-key.mjs';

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
  row.notes.set('reason', v.reason);
  // A scored Easy Apply card carries its unbacked requirements to the batch page, as a PASS row does. A line with no score
  // (0.0) judged nothing, so the row keeps the score and the list it has.
  if (Number(v.score) > 0) {
    row.notes.set('triage', v.score);
    if (v.missing) row.notes.set('missing', v.missing);
    else row.notes.delete('missing');
  }
  if (inFlagged) {
    row.notes.set('flag', 'browser-jd');
    return [formatRow(row)];
  }
  acc.toFlagged.push(intoFlagged(row, [['flag', 'browser-jd']], acc.today));
  return [];
}

const DEADLINE_IN_REASON = /\bdeadline=(\d{4}-\d{2}-\d{2})\b/;

// The notes a PASS or MARGINAL verdict { score, reason, missing } gives a row: triage=, reason=, missing= (the
// requirements the bank does not back), check= pulled out of the reason, and deadline=. fail-audit applyAudit gives a
// WRONG row the weekly judge returns the same notes (a session's WRONG row returns untriaged). Mirror: personal local/v2/scripts/apply-triage.mjs passNotes.
export function passNotes(row, v) {
  row.notes.set('triage', v.score);
  row.notes.set('reason', v.reason);
  if (v.missing) row.notes.set('missing', v.missing);
  for (const c of v.reason.matchAll(/check=([a-z-]+)/g)) if (!row.notes.has('check')) row.notes.set('check', c[1]);
  // Triage writes a stated application deadline into the reason; rank-queue reads it only as its own deadline= note.
  const deadline = DEADLINE_IN_REASON.exec(v.reason)?.[1];
  if (deadline) row.notes.set('deadline', deadline);
}

// A missing= note carries the requirements the bank does not back, as check= is pulled out of the reason; a verdict
// without a missing: segment clears an older one.
function judgedRow(row, v, verdict, acc) {
  row.notes.delete('triage');
  row.notes.delete('missing');
  if (verdict === 'PASS' || verdict === 'MARGINAL') {
    passNotes(row, v);
    return [formatRow(row)];
  }
  if (verdict === 'ANOMALY') acc.toFlagged.push(intoFlagged(row, [['flag', 'review'], ['triage', v.score], ['reason', v.reason]], acc.today));
  else acc.toSkipped.push(moved(row, [['triage', v.score], ['reason', v.reason]]));
  return [];
}

function triageLine(line, name, verdicts, acc) {
  const row = parseRow(line);
  const v = row && verdicts.get(row.url);
  if (!v || acc.refused.has(row.url)) return [line];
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

// Verdict keys that name two or more open rows (Pending and Flagged), with those rows, for the refusal lines.
export function ambiguousKeys(doc, verdicts) {
  const byKey = new Map();
  for (const name of ['Pending', 'Flagged']) {
    for (const { row } of sectionRows(doc, name)) {
      if (!verdicts.has(row.url)) continue;
      byKey.set(row.url, [...(byKey.get(row.url) ?? []), row]);
    }
  }
  return new Map([...byKey].filter(([, rows]) => rows.length > 1));
}

// A row failed as the duplicate of another one ("duplicate of <url> (same posting)", "rule duplicate: same company and title
// as <url> on another board") may name places the row that stays leaves out: that row is marked places=partial.
const DUPLICATE_OF = /^(?:title pre-filter:\s*)?(?:rule\s+)?duplicate\b.*?(https?:\/\/\S+)/i;
function keepPlaces(doc, verdicts) {
  const open = ['Pending', 'Flagged'].flatMap((name) => sectionRows(doc, name).map(({ index, row }) => ({ name, index, row })));
  for (const { row } of open) {
    const v = verdicts.get(row.url);
    const twin = v?.verdict === 'FAIL' ? DUPLICATE_OF.exec(v.reason)?.[1] : null;
    if (!twin) continue;
    for (const kept of open) {
      if (kept.row === row || urlKey(kept.row.url) !== urlKey(twin) || kept.row.notes.has('places') || !hidesPlaces(row, kept.row.location)) continue;
      kept.row.notes.set('places', 'partial');
      getSection(doc, kept.name).lines[kept.index] = formatRow(kept.row);
    }
  }
}

// Mutates doc; returns counts. A row only moves once, and notes keep their order so diffs stay small. today stamps the
// flagged= note of rows moved to Flagged; say receives one line per refused key.
export function applyVerdicts(doc, verdicts, { today = createClock().today(), say = () => {} } = {}) {
  ensureSections(doc);
  keepPlaces(doc, verdicts);
  const counts = { PASS: 0, MARGINAL: 0, FAIL: 0, SKIP: 0, EXPIRED: 0, BROWSER: 0, notFound: 0, refused: 0 };
  const ambiguous = ambiguousKeys(doc, verdicts);
  for (const [key, rows] of ambiguous) {
    say(`apply-triage: refused ${key}: it names ${rows.length} open rows (${rows.map((r) => `${r.company} / ${r.title}`).join('; ')}); both left unchanged`);
  }
  counts.refused = ambiguous.size;
  const acc = { counts, found: new Set(ambiguous.keys()), refused: new Set(ambiguous.keys()), toFlagged: [], toSkipped: [], today };
  for (const name of ['Pending', 'Flagged']) {
    const sec = getSection(doc, name);
    sec.lines = sec.lines.flatMap((line) => triageLine(line, name, verdicts, acc));
  }
  appendLines(doc, 'Flagged', acc.toFlagged);
  appendLines(doc, 'Skipped', acc.toSkipped);
  counts.notFound = [...verdicts.keys()].filter((u) => !acc.found.has(u)).length;
  return counts;
}

export async function applyTriageFile({ pipelineFile, verdicts, dryRun = false, lockOptions, today = createClock().today(), say = (l) => console.error(l) }) {
  return withLock(
    pipelineFile,
    () => {
      const doc = parsePipeline(readFileSync(pipelineFile, 'utf8'));
      const counts = applyVerdicts(doc, verdicts, { today, say });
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

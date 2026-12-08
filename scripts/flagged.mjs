#!/usr/bin/env node
// The way back for rows in the pipeline's Flagged section: a needs-url row (an alert or an aggregator listing with no
// employer posting) or a BROWSER row (a job text only a browser can read). Nothing else reads Flagged rows, so without
// this they would sit there for good.
//   list                                  prints the Flagged rows, oldest first
//   resolve URL --employer-url U          moves the row to Pending with U as its URL and orig=URL in its note; an
//                                         aggregator, short-link or non-https U is refused and the row stays. A row
//                                         that expired to Skipped ('flagged, not resolved') can still be resolved.
//   drop URL --reason TEXT                moves the row to Skipped with that reason
//   expire                                moves rows flagged more than 14 days ago to Skipped with reason
//                                         'flagged, not resolved', so a row ends kept in Skipped, not deleted
// A row's flagged day is its flagged= note, else its imported= note; a row with neither gets flagged=<today> the first
// time this runs, so its 14 days start then. Every write runs under the pipeline lock, as scripts/apply-triage.mjs
// writes. The browser queue (scripts/browser-queue.mjs) lists up to 5 Flagged rows per session for an employer
// careers-page lookup or one page read through the read gate.
// Usage: flagged.mjs list | resolve URL --employer-url U | drop URL --reason TEXT | expire [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0 ok, 2 usage, 3 refused (row not found, or the employer URL refused).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { LockTimeoutError, withLock } from '../lib/dir-lock.mjs';
import { appendLines, ensureSections, formatRow, getSection, parsePipeline, parseRow, serializePipeline } from '../lib/pipeline-md.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { isShortLink } from '../lib/shared/short-links.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import { urlKey } from '../lib/url-key.mjs';
import { isAggregatorUrl } from './merge-post.mjs';

export const EXIT = Object.freeze({ ok: 0, usage: 2, refused: 3 });
export const EXPIRE_DAYS = 14;
export const EXPIRED_REASON = 'flagged, not resolved';
const DAY_MS = 86400000;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

// parseRow reads only http(s) first cells; a needs-url placeholder row is read with a stand-in URL put back after.
export function parseFlaggedRow(line) {
  const m = /^((?:- )?(?:\[[ xX]\] )?)(needs-url[^|]*?)( \| .*)$/.exec(line);
  if (!m) return parseRow(line);
  const row = parseRow(`${m[1]}https://placeholder.invalid${m[3]}`);
  if (row) row.url = m[2].trim();
  return row;
}

// Flagged rows as { index, row }, so a caller can rewrite or remove a line in place.
export function flaggedRows(doc) {
  const sec = getSection(doc, 'Flagged');
  if (!sec) return [];
  return sec.lines.map((line, index) => ({ index, row: parseFlaggedRow(line) })).filter((x) => x.row);
}

// How many rows wait in the Flagged section of pipeline.md text; the daily digest prints it.
export const flaggedCount = (pipelineText) => flaggedRows(parsePipeline(String(pipelineText ?? ''))).length;

const flaggedDay = (row) => [row.notes.get('flagged'), row.notes.get('imported')].find((d) => ISO.test(d ?? '')) ?? '';
const ageDays = (day, today) => Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY_MS);
const sameRow = (row, url) => row.url === url || (/^https?:\/\//.test(url) && urlKey(row.url) === urlKey(url));

// Why an employer URL cannot replace a flagged row's URL, or null when it can.
export function employerUrlRefusal(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return 'not a URL';
  }
  if (u.protocol !== 'https:') return 'not an https URL';
  if (isShortLink(url)) return 'a short link, not the employer posting';
  if (isAggregatorUrl(url)) return `${u.hostname} is a job aggregator, not the employer`;
  return null;
}

// Pipeline URL keys outside the row being moved, so a resolve never adds a posting already queued.
const otherKeys = (doc, except) => new Set(doc.blocks.filter((b) => b.kind === 'section').flatMap((b) => b.lines.map((l, i) => ({ row: parseFlaggedRow(l), b, i }))).filter((x) => x.row && !(x.b === except.block && x.i === except.index) && /^https?:\/\//.test(x.row.url)).map((x) => urlKey(x.row.url)));

// Moves one row: returns { line } of the outcome or { refused }.
export function resolveRow(doc, url, employerUrl) {
  ensureSections(doc);
  const why = employerUrlRefusal(employerUrl);
  if (why) return { refused: `employer URL refused (${why}); the row stays in Flagged` };
  const flagged = getSection(doc, 'Flagged');
  let hit = flaggedRows(doc).find((x) => sameRow(x.row, url));
  let block = flagged;
  if (!hit) {
    const skipped = getSection(doc, 'Skipped');
    const fromSkipped = skipped.lines.map((line, index) => ({ index, row: parseFlaggedRow(line) })).find((x) => x.row && sameRow(x.row, url) && x.row.notes.get('reason') === EXPIRED_REASON);
    if (fromSkipped) {
      hit = fromSkipped;
      block = skipped;
    }
  }
  if (!hit) return { refused: `${url} is not a Flagged row (or a Skipped row with reason '${EXPIRED_REASON}')` };
  if (otherKeys(doc, { block, index: hit.index }).has(urlKey(employerUrl))) return { refused: `${employerUrl} is already in the pipeline; drop the flagged row instead` };
  const { row } = hit;
  for (const key of ['flag', 'flagged', 'reason', 'triage']) row.notes.delete(key);
  row.notes.set('orig', row.url);
  const moved = { ...row, bullet: true, checkbox: ' ', url: employerUrl };
  block.lines.splice(hit.index, 1);
  appendLines(doc, 'Pending', [formatRow(moved)]);
  return { line: `flagged: ${url} moved to Pending as ${employerUrl}` };
}

export function dropRow(doc, url, reason) {
  ensureSections(doc);
  const hit = flaggedRows(doc).find((x) => sameRow(x.row, url));
  if (!hit) return { refused: `${url} is not a Flagged row` };
  getSection(doc, 'Flagged').lines.splice(hit.index, 1);
  hit.row.notes.set('reason', String(reason).replace(/[|;\n]/g, ',').trim());
  appendLines(doc, 'Skipped', [formatRow({ ...hit.row, checkbox: null })]);
  return { line: `flagged: ${url} moved to Skipped` };
}

// Rows flagged more than EXPIRE_DAYS days before today go to Skipped; a row with no day of its own gets today's.
export function expireRows(doc, today) {
  ensureSections(doc);
  const sec = getSection(doc, 'Flagged');
  const expired = [];
  let stamped = 0;
  const keep = [];
  sec.lines.forEach((line) => {
    const row = parseFlaggedRow(line);
    if (!row) return keep.push(line);
    const day = flaggedDay(row);
    if (!day) {
      row.notes.set('flagged', today);
      stamped++;
      return keep.push(formatRow(row));
    }
    if (ageDays(day, today) <= EXPIRE_DAYS) return keep.push(line);
    row.notes.set('reason', EXPIRED_REASON);
    expired.push(formatRow({ ...row, checkbox: null }));
    return undefined;
  });
  sec.lines = keep;
  appendLines(doc, 'Skipped', expired);
  return { expired: expired.length, stamped };
}

async function withPipeline(dataDir, fn) {
  const file = join(dataDir, 'pipeline.md');
  return withLock(file, () => {
    const doc = parsePipeline(existsSync(file) ? readFileSync(file, 'utf8') : '# Pipeline\n');
    const out = fn(doc);
    if (out.write !== false) writeAtomic(file, serializePipeline(doc));
    return out;
  });
}

const rowText = (row, today) => {
  const day = flaggedDay(row);
  return `- ${row.url} | ${row.company} | ${row.title} | ${row.notes.get('flag') ?? 'flagged'}${day ? ` | flagged ${day} (${ageDays(day, today)} days)` : ''}`;
};

export async function main(argv = process.argv.slice(2), deps = {}) {
  const say = deps.out ?? ((l) => console.log(l));
  const { command, positionals, flags } = parseArgs(argv, { flags: { 'employer-url': 'string', reason: 'string' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = (await loadStudentConfig({ root: paths.root }).catch(() => null)) ?? {};
  const today = flags.today ?? createClock({ timezone: config.timezone }).today();
  const run = async (fn) => {
    try {
      return await withPipeline(paths.dataDir, fn);
    } catch (err) {
      if (!(err instanceof LockTimeoutError)) throw err;
      return { refused: `${err.lockDir} is held by another process; nothing changed`, write: false };
    }
  };
  let out;
  if (command === 'list' && !positionals.length) {
    out = await run((doc) => {
      const rows = flaggedRows(doc).map((x) => x.row).sort((a, b) => flaggedDay(a).localeCompare(flaggedDay(b)));
      rows.forEach((r) => say(rowText(r, today)));
      return { line: `flagged: ${rows.length} row(s) waiting`, write: false };
    });
  } else if (command === 'resolve' && positionals.length === 1 && flags.employerUrl) {
    out = await run((doc) => {
      const res = resolveRow(doc, positionals[0], flags.employerUrl);
      return res.refused ? { ...res, write: false } : res;
    });
  } else if (command === 'drop' && positionals.length === 1 && flags.reason?.trim()) {
    out = await run((doc) => {
      const res = dropRow(doc, positionals[0], flags.reason);
      return res.refused ? { ...res, write: false } : res;
    });
  } else if (command === 'expire' && !positionals.length) {
    out = await run((doc) => {
      const res = expireRows(doc, today);
      return { line: `flagged: ${res.expired} row(s) moved to Skipped ('${EXPIRED_REASON}')`, write: res.expired + res.stamped > 0 };
    });
  } else {
    throw new UsageError('usage: flagged.mjs list | resolve URL --employer-url U | drop URL --reason TEXT | expire');
  }
  if (out.refused) {
    say(`flagged: refused (${out.refused})`);
    return EXIT.refused;
  }
  say(out.line);
  return EXIT.ok;
}

if (isMain(import.meta.url)) await runCli(() => main());

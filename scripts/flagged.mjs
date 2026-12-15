#!/usr/bin/env node
// The way back for rows in the pipeline's Flagged section: a needs-url row (an alert or an aggregator listing with no
// employer posting) or a BROWSER row (a job text only a browser can read). Nothing else reads Flagged rows, so without
// this they would sit there for good.
//   list                                  prints the Flagged rows, newest first, each with its row id
//   auto-resolve                          for each aggregator, alert or LinkedIn row (not a flag=review row) looks the
//                                         role up at the employer with no model (lib/employer-lookup.mjs) and moves
//                                         each hit to Pending as resolve does; every row left is named with its reason;
//                                         a row in its last 3 days before expiry that misses is looked up again on a
//                                         relaxed title (no year, season or level words)
//   resolve --id ID --employer-url U      moves the row to Pending with U as its URL and orig=<its old URL> in its note;
//                                         an aggregator, short-link or non-https U is refused and the row stays. A row
//                                         that expired to Skipped ('flagged, not resolved') can still be resolved. A
//                                         row the posting guard held (flag=review) also gets guard=cleared, so the
//                                         next triage scores it instead of holding it again.
//   drop --id ID --reason TEXT            moves the row to Skipped with that reason
// A row is addressed by its id (rowId: a hash of its URL cell, company, title, location and imported= note), because
// every needs-url row has the same URL cell and a row URL comes from alert mail or an aggregator, so it never belongs
// in a command line. A URL in place of --id is still accepted when exactly one row has that http(s) URL.
//   expire                                moves rows flagged more than 14 days ago to Skipped with reason
//                                         'flagged, not resolved', so a row ends kept in Skipped, not deleted; each
//                                         expired row's src goes to flagged-expired.tsv for the Sunday digest
// A row's flagged day is its flagged= note, which merge-post and apply-triage write when they move a row to Flagged; a
// row without one (flagged by an older version) gets flagged=<today> the first time this runs, so its 14 days start
// then and never from the day it was imported. Every write runs under the pipeline lock, as scripts/apply-triage.mjs
// writes. The browser queue (scripts/browser-queue.mjs) lists up to 10 Flagged rows per session, newest first, for an employer
// careers-page lookup or one page read through the read gate.
// Usage: flagged.mjs list | auto-resolve | resolve --id ID --employer-url U | drop --id ID --reason TEXT | expire [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0 ok, 2 usage, 3 refused (row not found, or the employer URL refused).
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { findEmployerPosting } from '../lib/employer-lookup.mjs';
import { politeFetch } from '../lib/robots.mjs';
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

const flaggedDay = (row) => (ISO.test(row.notes.get('flagged') ?? '') ? row.notes.get('flagged') : '');
const ageDays = (day, today) => Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY_MS);
// A row's id stays the same while its notes change (flagged= stamps, reasons), so a listed id still names the row later.
export const rowId = (row) => createHash('sha256').update([row.url, row.company, row.title, row.location, row.notes.get('imported') ?? ''].join('\u0000')).digest('hex').slice(0, 12);
const ROW_ID = /^[0-9a-f]{12}$/;
const sameUrl = (row, url) => /^https?:\/\//.test(url) && /^https?:\/\//.test(row.url) && urlKey(row.url) === urlKey(url);

// The one { index, row } among candidates that `ref` names: a row id, or an http(s) URL exactly one row carries.
// Returns { hit } or { refused }.
function pick(candidates, ref) {
  const byId = ROW_ID.test(ref) ? candidates.filter((x) => rowId(x.row) === ref) : [];
  const hits = byId.length ? byId : candidates.filter((x) => sameUrl(x.row, ref));
  if (hits.length === 1) return { hit: hits[0] };
  if (hits.length > 1) return { refused: `${hits.length} rows match ${ref}; use the row id from flagged.mjs list` };
  return { refused: null };
}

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
  let found = pick(flaggedRows(doc), url);
  let block = flagged;
  if (!found.hit && !found.refused) {
    const skipped = getSection(doc, 'Skipped');
    found = pick(skipped.lines.map((line, index) => ({ index, row: parseFlaggedRow(line) })).filter((x) => x.row && x.row.notes.get('reason') === EXPIRED_REASON), url);
    block = skipped;
  }
  if (found.refused) return { refused: found.refused };
  const hit = found.hit;
  if (!hit) return { refused: `${url} names no Flagged row (or Skipped row with reason '${EXPIRED_REASON}')` };
  if (otherKeys(doc, { block, index: hit.index }).has(urlKey(employerUrl))) return { refused: `${employerUrl} is already in the pipeline; drop the flagged row instead` };
  const { row } = hit;
  const guardHeld = row.notes.get('flag') === 'review';
  for (const key of ['flag', 'flagged', 'reason', 'triage']) row.notes.delete(key);
  if (/^https?:\/\//.test(row.url)) row.notes.set('orig', row.url);
  // A flag=review row is one the posting guard held and the student read: guard=cleared keeps any guard flag from
  // holding it again when daily-triage fetches it next, which would loop it back here and expire it to Skipped.
  if (guardHeld) row.notes.set('guard', 'cleared');
  const moved = { ...row, bullet: true, checkbox: ' ', url: employerUrl };
  block.lines.splice(hit.index, 1);
  appendLines(doc, 'Pending', [formatRow(moved)]);
  return { line: `flagged: ${row.company} | ${row.title} moved to Pending as ${employerUrl}` };
}

export function dropRow(doc, url, reason) {
  ensureSections(doc);
  const found = pick(flaggedRows(doc), url);
  if (!found.hit) return { refused: found.refused ?? `${url} names no Flagged row` };
  const { hit } = found;
  getSection(doc, 'Flagged').lines.splice(hit.index, 1);
  hit.row.notes.set('reason', String(reason).replace(/[|;\n]/g, ',').trim());
  appendLines(doc, 'Skipped', [formatRow({ ...hit.row, checkbox: null })]);
  return { line: `flagged: ${hit.row.company} | ${hit.row.title} moved to Skipped` };
}

// Rows flagged more than EXPIRE_DAYS days before today go to Skipped; a row with no day of its own gets today's.
export function expireRows(doc, today) {
  ensureSections(doc);
  const sec = getSection(doc, 'Flagged');
  const expired = [];
  const sources = [];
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
    sources.push(row.notes.get('src') || 'unknown');
    expired.push(formatRow({ ...row, checkbox: null }));
    return undefined;
  });
  sec.lines = keep;
  appendLines(doc, 'Skipped', expired);
  return { expired: expired.length, stamped, sources };
}

export const FLAGGED_EXPIRED_TSV = 'flagged-expired.tsv';

// One 'date<TAB>src' line per expired row, for the Sunday digest's count by source.
export function recordExpired(dataDir, today, sources) {
  if (!sources?.length) return;
  mkdirSync(dataDir, { recursive: true });
  appendFileSync(join(dataDir, FLAGGED_EXPIRED_TSV), sources.map((src) => `${today}\t${String(src).replace(/\s+/g, ' ')}\n`).join(''));
}

// src -> rows expired from Flagged in the 7 days ending today.
export function expiredBySource(dataDir, today) {
  const file = join(dataDir, FLAGGED_EXPIRED_TSV);
  const counts = new Map();
  if (!existsSync(file)) return counts;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const [day, src] = line.split('\t');
    if (!ISO.test(day ?? '') || !src || day > today || ageDays(day, today) >= 7) continue;
    counts.set(src, (counts.get(src) ?? 0) + 1);
  }
  return counts;
}

// A Flagged row a zero-model lookup may fix: an employer check, an aggregator or alert row, or a LinkedIn job page. A
// flag=review row is the posting guard's hold, which needs a person, so it is never auto-resolved.
export function lookupCandidate(row) {
  if (row.notes.get('flag') === 'review') return false;
  return row.notes.get('check') === 'employer-url' || /^needs-url/.test(row.url) || isAggregatorUrl(row.url) || /alert/i.test(row.notes.get('src') ?? '') || /linkedin\.com\/jobs\/view\//i.test(row.url);
}

// The lookups run outside the pipeline lock (they make network reads); the moves then run under it through resolveRow,
// which checks each row again, so a row another process moved meanwhile is refused, not duplicated.
// A Flagged row this close to expiry gets a second employer lookup on a relaxed title (relaxTitle) when the first misses.
export const LAST_CHANCE_DAYS = 3;
export const lastChance = (row, today) => {
  const day = flaggedDay(row);
  return Boolean(day) && ageDays(day, today) >= EXPIRE_DAYS - LAST_CHANCE_DAYS;
};
const SEASON = /\b(?:summer|fall|autumn|winter|spring)\b/gi;
/**
 * relaxTitle(title) -> the title without the words an alert or aggregator copy often words differently from the
 * employer's own board: years ("2027"), seasons ("Summer"), parentheticals and stray separators; null when nothing
 * changed or under two words are left. Level words ("II", "L3", "Level 2", "Senior") stay: titlesMatch keeps
 * requisitions of different levels apart by them.
 */
export function relaxTitle(title) {
  const t = String(title ?? '');
  const out = t.replace(/\([^()]*\)/g, ' ').replace(/\b20\d\d\b/g, ' ').replace(SEASON, ' ').replace(/[-\u2013\u2014|,/:]+/g, ' ').replace(/\s+/g, ' ').trim();
  return out && out !== t.replace(/\s+/g, ' ').trim() && out.split(' ').length >= 2 ? out : null;
}

// The employer lookup for one row, and on a row's last days before expiry a second one on its relaxed title.
async function lookupWithRetry(lookup, row, opts, today) {
  const ask = (title) => lookup({ company: row.company, title, location: row.location, url: row.url }, opts);
  const res = await ask(row.title);
  const loose = !res.url && lastChance(row, today) ? relaxTitle(row.title) : null;
  if (!loose) return res;
  const again = await ask(loose);
  return again.url ? { url: again.url, how: `${again.how}; relaxed title "${loose}", before expiry` } : { url: null, how: `${res.how}; relaxed title "${loose}" before expiry: ${again.how}` };
}

export async function autoResolve({ dataDir, portalsFile, fetch: fetchFn = politeFetch(), lookup = findEmployerPosting, deadline = Date.now() + 10 * 60000, say = console.log, today = new Date().toISOString().slice(0, 10) }) {
  const file = join(dataDir, 'pipeline.md');
  if (!existsSync(file)) return { moved: 0, left: 0 };
  const portals = existsSync(portalsFile) ? yaml.load(readFileSync(portalsFile, 'utf8'), { schema: yaml.JSON_SCHEMA }) ?? {} : {};
  const rows = flaggedRows(parsePipeline(readFileSync(file, 'utf8'))).map((x) => x.row).filter(lookupCandidate);
  const hits = [];
  let left = 0;
  for (const row of rows) {
    const res = await lookupWithRetry(lookup, row, { portals, fetch: fetchFn, deadline }, today);
    if (res.url) hits.push({ id: rowId(row), url: res.url, how: res.how });
    else {
      left++;
      say(`flagged: ${rowId(row)} (${row.company} | ${row.title}) left in Flagged: ${res.how}`);
    }
  }
  if (!hits.length) return { moved: 0, left };
  const moved = await withPipeline(dataDir, (doc) => {
    let n = 0;
    for (const h of hits) {
      const res = resolveRow(doc, h.id, h.url);
      if (res.refused) {
        left++;
        say(`flagged: ${h.id} left in Flagged: ${res.refused}`);
      } else {
        n++;
        say(`${res.line} (${h.how})`);
      }
    }
    return { n, write: n > 0 };
  });
  return { moved: moved.n, left };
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
  return `- id ${rowId(row)} | ${row.url} | ${row.company} | ${row.title} | ${row.notes.get('flag') ?? 'flagged'}${day ? ` | flagged ${day} (${ageDays(day, today)} days)` : ''}`;
};

export async function main(argv = process.argv.slice(2), deps = {}) {
  const say = deps.out ?? ((l) => console.log(l));
  const { command, positionals, flags } = parseArgs(argv, { flags: { id: 'string', 'employer-url': 'string', reason: 'string' } });
  // The row: --id, or a lone positional (an id or a URL) kept for a row whose http(s) URL is unique.
  const ref = flags.id ?? (positionals.length === 1 ? positionals[0] : null);
  const oneRef = Boolean(ref) && positionals.length === (flags.id ? 0 : 1);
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
      const rows = flaggedRows(doc).map((x) => x.row).sort((a, b) => flaggedDay(b).localeCompare(flaggedDay(a)));
      rows.forEach((r) => say(rowText(r, today)));
      return { line: `flagged: ${rows.length} row(s) waiting`, write: false };
    });
  } else if (command === 'auto-resolve' && !positionals.length) {
    try {
      const res = await autoResolve({ dataDir: paths.dataDir, portalsFile: paths.portalsFile, say, today });
      out = { line: `flagged: auto-resolve moved ${res.moved} row(s) to Pending, ${res.left} left in Flagged` };
    } catch (err) {
      if (!(err instanceof LockTimeoutError)) throw err;
      out = { refused: `${err.lockDir} is held by another process; nothing changed` };
    }
  } else if (command === 'resolve' && oneRef && flags.employerUrl) {
    out = await run((doc) => {
      const res = resolveRow(doc, ref, flags.employerUrl);
      return res.refused ? { ...res, write: false } : res;
    });
  } else if (command === 'drop' && oneRef && flags.reason?.trim()) {
    out = await run((doc) => {
      const res = dropRow(doc, ref, flags.reason);
      return res.refused ? { ...res, write: false } : res;
    });
  } else if (command === 'expire' && !positionals.length) {
    out = await run((doc) => {
      const res = expireRows(doc, today);
      recordExpired(paths.dataDir, today, res.sources);
      return { line: `flagged: ${res.expired} row(s) moved to Skipped ('${EXPIRED_REASON}')`, write: res.expired + res.stamped > 0 };
    });
  } else {
    throw new UsageError('usage: flagged.mjs list | auto-resolve | resolve --id ID --employer-url U | drop --id ID --reason TEXT | expire');
  }
  if (out.refused) {
    say(`flagged: refused (${out.refused})`);
    return EXIT.refused;
  }
  say(out.line);
  return EXIT.ok;
}

if (isMain(import.meta.url)) await runCli(() => main());

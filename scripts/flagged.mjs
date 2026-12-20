#!/usr/bin/env node
// The way back for rows in the pipeline's Flagged section: a needs-url row (an alert or an aggregator listing with no
// employer posting) or a BROWSER row (a job text only a browser can read). Nothing else reads Flagged rows, so without
// this they would sit there for good.
//   list                                  prints the Flagged rows, newest first, each with its row id
//   auto-resolve                          for each aggregator, alert or LinkedIn row (not a flag=review row) looks the
//                                         role up at the employer with no model (lib/employer-lookup.mjs) and moves
//                                         each hit to Pending as resolve does; a Pending alert row waiting for its
//                                         employer posting (needs-url:<key>, check=employer-url) is looked up too and
//                                         gets the hit as its URL in place; every row left is named with its reason;
//                                         a row in its last 3 days before expiry that misses is looked up again on a
//                                         relaxed title (no year, season or level words). Pending alert rows go
//                                         least recently tried first, and each one looked up and missed gets
//                                         tried=<today>, so the time budget cuts different rows each day
//   resolve needs-url:<key> --employer-url U   gives that Pending alert row U as its URL in place (fill-plan names the key)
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
//                                         expired row's src goes to flagged-expired.tsv for the Sunday digest; a
//                                         Pending alert row waiting for its employer posting more than 14 days (its
//                                         flagged= day, stamped by merge-post) goes to Skipped with reason
//                                         'alert, employer posting not found', and resolve still takes it there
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
// The reason a Pending job-alert row still waiting for its employer posting (pendingLookupRows) gets when it expires.
export const ALERT_EXPIRED_REASON = 'alert, employer posting not found';
const EXPIRED_REASONS = new Set([EXPIRED_REASON, ALERT_EXPIRED_REASON]);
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
  const byKey = /^needs-url:\S/.test(ref) ? candidates.filter((x) => x.row.url === ref) : [];
  const hits = byId.length ? byId : byKey.length ? byKey : candidates.filter((x) => sameUrl(x.row, ref));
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

// Moves one row: returns { line } of the outcome or { refused }. places ('partial') is what the lookup that found
// employerUrl read about the posting's places (lib/employer-lookup.mjs); the row keeps it as its places= note.
export function resolveRow(doc, url, employerUrl, { places } = {}) {
  ensureSections(doc);
  // A ref naming a Pending alert row still waiting (pendingLookupRows) gets its URL in place, as resolvePendingRow does.
  if (pick(pendingLookupRows(doc), url).hit) return resolvePendingRow(doc, url, employerUrl, { places });
  const why = employerUrlRefusal(employerUrl);
  if (why) return { refused: `employer URL refused (${why}); the row stays in Flagged` };
  const flagged = getSection(doc, 'Flagged');
  let found = pick(flaggedRows(doc), url);
  let block = flagged;
  if (!found.hit && !found.refused) {
    const skipped = getSection(doc, 'Skipped');
    found = pick(skipped.lines.map((line, index) => ({ index, row: parseFlaggedRow(line) })).filter((x) => x.row && EXPIRED_REASONS.has(x.row.notes.get('reason'))), url);
    block = skipped;
  }
  if (found.refused) return { refused: found.refused };
  const hit = found.hit;
  if (!hit) return { refused: `${url} names no Flagged row (or Skipped row with reason '${EXPIRED_REASON}' or '${ALERT_EXPIRED_REASON}')` };
  if (otherKeys(doc, { block, index: hit.index }).has(urlKey(employerUrl))) return { refused: `${employerUrl} is already in the pipeline; drop the flagged row instead` };
  const { row } = hit;
  const guardHeld = row.notes.get('flag') === 'review';
  for (const key of ['flag', 'flagged', 'reason', 'triage', 'tried']) row.notes.delete(key);
  if (row.notes.get('check') === 'employer-url') row.notes.delete('check');
  if (/^https?:\/\//.test(row.url)) row.notes.set('orig', row.url);
  if (places) row.notes.set('places', places);
  // A flag=review row is one the posting guard held and the student read: guard=cleared keeps any guard flag from
  // holding it again when daily-triage fetches it next, which would loop it back here and expire it to Skipped.
  if (guardHeld) row.notes.set('guard', 'cleared');
  const moved = { ...row, bullet: true, checkbox: ' ', url: employerUrl };
  block.lines.splice(hit.index, 1);
  appendLines(doc, 'Pending', [formatRow(moved)]);
  return { line: `flagged: ${row.company} | ${row.title} moved to Pending as ${employerUrl}` };
}

// Pending job-alert rows still waiting for their employer posting: merge-post parks an alert row with no employer
// posting in Pending under a needs-url:<key> placeholder with check=employer-url, so the daily auto-resolve looks it up
// too (mirror: personal local/v2/scripts/flagged.mjs pendingLookupRows).
export const pendingLookupRows = (doc) => (getSection(doc, 'Pending')?.lines ?? [])
  .map((line, index) => ({ index, row: parseFlaggedRow(line) }))
  .filter(({ row }) => row && !/^[xX]$/.test(row.checkbox ?? '') && row.notes.get('check') === 'employer-url' && /^needs-url/.test(row.url));

/**
 * resolvePendingRow(doc, ref, employerUrl, { places }) -> { line } or { refused }. Gives one Pending alert row (pendingLookupRows)
 * its employer posting in place: the URL cell becomes employerUrl, and check= and any triage verdict notes are dropped,
 * so the next daily triage scores the row on the employer's job text instead of its title. Same refusals and places as
 * resolveRow.
 */
export function resolvePendingRow(doc, ref, employerUrl, { places } = {}) {
  ensureSections(doc);
  const why = employerUrlRefusal(employerUrl);
  if (why) return { refused: `employer URL refused (${why}); the row stays in Pending` };
  const found = pick(pendingLookupRows(doc), ref);
  if (found.refused) return { refused: found.refused };
  // Not waiting in Pending: an alert row that expired to Skipped can still be resolved, as resolveRow does.
  if (!found.hit) return resolveRow(doc, ref, employerUrl, { places });
  const block = getSection(doc, 'Pending');
  const { hit } = found;
  if (otherKeys(doc, { block, index: hit.index }).has(urlKey(employerUrl))) return { refused: `${employerUrl} is already in the pipeline; the alert row stays in Pending` };
  const { row } = hit;
  for (const key of ['check', 'triage', 'reason', 'missing', 'flagged', 'tried']) row.notes.delete(key);
  if (places) row.notes.set('places', places);
  block.lines[hit.index] = formatRow({ ...row, url: employerUrl });
  return { line: `pending: ${row.company} | ${row.title} now points at its employer posting ${employerUrl}` };
}

export function dropRow(doc, url, reason) {
  ensureSections(doc);
  let found = pick(flaggedRows(doc), url);
  let from = 'Flagged';
  // A Pending alert row still waiting for its employer posting can be dropped the same way.
  if (!found.hit && !found.refused) {
    found = pick(pendingLookupRows(doc), url);
    from = 'Pending';
  }
  if (!found.hit) return { refused: found.refused ?? `${url} names no Flagged row (or Pending row waiting for its employer posting)` };
  const { hit } = found;
  getSection(doc, from).lines.splice(hit.index, 1);
  hit.row.notes.set('reason', String(reason).replace(/[|;\n]/g, ',').trim());
  appendLines(doc, 'Skipped', [formatRow({ ...hit.row, checkbox: null })]);
  return { line: `flagged: ${hit.row.company} | ${hit.row.title} moved to Skipped` };
}

// Rows flagged more than EXPIRE_DAYS days before today go to Skipped; a row with no day of its own gets today's. The
// Pending alert rows still waiting for their employer posting (pendingLookupRows) expire the same way from their
// flagged= day (merge-post stamps it when it parks the row), with reason ALERT_EXPIRED_REASON; resolve still takes them.
export function expireRows(doc, today) {
  ensureSections(doc);
  const out = expireSection(doc, 'Flagged', today, EXPIRED_REASON, () => true);
  const waiting = new Set(pendingLookupRows(doc).map((x) => x.index));
  const alerts = expireSection(doc, 'Pending', today, ALERT_EXPIRED_REASON, (row, index) => waiting.has(index));
  return { expired: out.expired + alerts.expired, stamped: out.stamped + alerts.stamped, sources: [...out.sources, ...alerts.sources], alerts: alerts.expired };
}

function expireSection(doc, name, today, reason, applies) {
  const sec = getSection(doc, name);
  const expired = [];
  const sources = [];
  let stamped = 0;
  const keep = [];
  sec.lines.forEach((line, index) => {
    const row = parseFlaggedRow(line);
    if (!row || !applies(row, index)) return keep.push(line);
    const day = flaggedDay(row);
    if (!day) {
      row.notes.set('flagged', today);
      stamped++;
      return keep.push(formatRow(row));
    }
    if (ageDays(day, today) <= EXPIRE_DAYS) return keep.push(line);
    row.notes.set('reason', reason);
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
  return again.url ? { ...again, how: `${again.how}; relaxed title "${loose}", before expiry` } : { url: null, how: `${res.how}; relaxed title "${loose}" before expiry: ${again.how}` };
}

export async function autoResolve({ dataDir, portalsFile, fetch: fetchFn = politeFetch(), lookup = findEmployerPosting, deadline = Date.now() + 10 * 60000, say = console.log, today = new Date().toISOString().slice(0, 10) }) {
  const file = join(dataDir, 'pipeline.md');
  if (!existsSync(file)) return { moved: 0, left: 0 };
  const portals = existsSync(portalsFile) ? yaml.load(readFileSync(portalsFile, 'utf8'), { schema: yaml.JSON_SCHEMA }) ?? {} : {};
  const doc = parsePipeline(readFileSync(file, 'utf8'));
  // Flagged rows, then the Pending alert rows waiting for their employer posting (pendingLookupRows): both get the same
  // zero-model lookup; a Pending hit gets its URL in place, a miss stays in Pending.
  const rows = [...flaggedRows(doc).map((x) => ({ row: x.row })).filter((x) => lookupCandidate(x.row)), ...byLastTry(pendingLookupRows(doc)).map((x) => ({ row: x.row, pending: true }))];
  const hits = [];
  const tried = [];
  let left = 0;
  for (const { row, pending } of rows) {
    const res = await lookupWithRetry(lookup, row, { portals, fetch: fetchFn, deadline }, today);
    if (res.url) hits.push({ id: pending ? row.url : rowId(row), url: res.url, places: res.places, how: res.how, pending });
    else {
      left++;
      if (pending && !DEFERRED.test(res.how)) tried.push(row.url);
      say(`flagged: ${pending ? row.url : rowId(row)} (${row.company} | ${row.title}) left in ${pending ? 'Pending' : 'Flagged'}: ${res.how}`);
    }
  }
  if (!hits.length && !tried.length) return { moved: 0, left };
  const moved = await withPipeline(dataDir, (doc) => {
    let n = 0;
    const stamped = markTried(doc, tried, today);
    for (const h of hits) {
      const res = h.pending ? resolvePendingRow(doc, h.id, h.url, h) : resolveRow(doc, h.id, h.url, h);
      if (res.refused) {
        left++;
        say(`flagged: ${h.id} left in ${h.pending ? 'Pending' : 'Flagged'}: ${res.refused}`);
      } else {
        n++;
        say(`${res.line} (${h.how})`);
      }
    }
    return { n, write: n + stamped > 0 };
  });
  return { moved: moved.n, left };
}

// A lookup the time budget cut before any request was sent (findEmployerPosting) is no try.
const DEFERRED = /^deferred: time budget reached/;
/**
 * byLastTry(rows) -> the Pending alert rows least recently looked up first: no tried= note first, then the oldest
 * tried= day, file order within a day. The lookups share one time budget, so the rows it cuts change from day to day
 * instead of the same tail of the list being cut every day.
 */
export const byLastTry = (rows) => rows.map((x, i) => ({ x, i, day: ISO.test(x.row.notes.get('tried') ?? '') ? x.row.notes.get('tried') : '' }))
  .sort((a, b) => a.day.localeCompare(b.day) || a.i - b.i)
  .map(({ x }) => x);

// tried=<today> on each Pending alert row whose lookup ran and missed (keys: its needs-url placeholder); the count set.
function markTried(doc, keys, today) {
  if (!keys.length) return 0;
  const want = new Set(keys);
  const sec = getSection(doc, 'Pending');
  let n = 0;
  for (const { index, row } of pendingLookupRows(doc)) {
    if (!want.has(row.url) || row.notes.get('tried') === today) continue;
    row.notes.set('tried', today);
    sec.lines[index] = formatRow(row);
    n++;
  }
  return n;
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
      // A needs-url:<key> placeholder names a Pending alert row waiting for its employer posting (pendingLookupRows).
      const res = /^needs-url:/.test(ref) ? resolvePendingRow(doc, ref, flags.employerUrl) : resolveRow(doc, ref, flags.employerUrl);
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
      const alerts = res.alerts ? `; ${res.alerts} waiting alert row(s) moved to Skipped ('${ALERT_EXPIRED_REASON}')` : '';
      return { line: `flagged: ${res.expired - res.alerts} row(s) moved to Skipped ('${EXPIRED_REASON}')${alerts}`, write: res.expired + res.stamped > 0 };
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

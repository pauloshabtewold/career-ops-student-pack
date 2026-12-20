#!/usr/bin/env node
// Post-ingest step, run after `node plugins.mjs run github-lists` and the inbox and Handshake steps.
// 1. moves data/pipeline.staging.md rows into Pending after dedup against pipeline.md, applications.md and
//    data/blacklist.md, recording them in data/scan-history.tsv with that file's own column order
// 2. joins sidecar tokens (src, imported, extid) into Pending notes where missing, because upstream's ingest
//    keeps only title, url, company, location and salary
// 3. skips staged rows whose company+title was applied to in applications.md in the current recruiting cycle, or sits
//    on another employer board in Pending or earlier in the staging file; rows already in Pending are never removed. A
//    Handshake search placeholder in Pending (check=url) names no posting, so it blocks nothing: the employer posting of
//    the same company and title takes its line (counted as replaced), as it does a job-alert row waiting in Pending (step 5)
// 4. skips Workday reposts of a requisition already known
// 5. moves needs-url and aggregator-host rows to Flagged, except job-alert rows (src=linkedin-, indeed-, glassdoor- or
//    handshake-alert) with no employer posting: those go to Pending under a needs-url:<key> placeholder (alertKey) with
//    check=employer-url, as in the personal merge, so triage scores them (fit unknown, no model call), the daily
//    flagged.mjs auto-resolve keeps looking them up, fill-plan keeps them out until they have a link, and a missed lookup
//    is no longer lost to the 14-day Flagged expiry
// 6. stores a short link (lib/shared/short-links.mjs, go.vansh.nyc) as the employer posting it points to, with the
//    short link kept as orig=; a short link that cannot be expanded, or points at an aggregator, stays as it is with
//    check=url (and tried=<day> when a request was sent). Staged rows and the github-lists plugin's rows (which the
//    upstream host appends straight to Pending) are both expanded, within a time budget and a stop after a run of failed
//    requests. A short link the budget left over got no request and no tried= note: the next merge expands it in Pending
//    first, and daily-triage holds it until then. Expanding here keeps url-key dedupe,
//    liveness and triage on the employer address, and the expansion is done once, not on every fill-plan run.
// Everything runs under the pipeline lock; the short links are expanded before it is taken, so a slow short-link host
// never holds the lock. Usage: merge-post.mjs [--data-dir D] [--today D] [--cycle-start MM-DD] [--expand-budget-ms N] [--dry-run]
// --expand-budget-ms lowers the short-link expansion budget (EXPAND_BUDGET_MS) for a caller with a shorter kill timeout.
// --cycle-start overrides config recruiting_cycle_start (unset, the primary preset's rollover month), which is read even with --today: the daily run, first-run and the
// inbox pass pass only --today, and a cycle start they ignored would drop a title the student's setting reopens.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { LockTimeoutError, withLock } from '../lib/dir-lock.mjs';
import { HANDSHAKE_SEARCH_URL, awaitsHandshakeLink } from '../lib/handshake-links.mjs';
import { appendLines, ensureSections, formatRow, getSection, parsePipeline, parseRow, serializePipeline } from '../lib/pipeline-md.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { recruitingCycleStart } from '../lib/presets.mjs';
import { ROBOTS_REFUSAL_HEADER, ROBOTS_UNREACHABLE, politeFetch } from '../lib/robots.mjs';
import { blacklistDomains } from '../lib/shared/board-proposals.mjs';
import { CYCLE_START_RE, DEFAULT_CYCLE_START, companyTitleKey, cycleStart as cycleFromDay, parseTracker, trackerIndex } from '../lib/shared/job-filters.mjs';
import { isShortLink, resolveShortLink } from '../lib/shared/short-links.mjs';
import { postingId } from '../lib/shared/url-key.mjs';
import { hidesPlaces, isLinkPlace } from '../lib/ats-boards.mjs';
import { usOnlyLocation } from '../lib/jd-rules.mjs';
import { loadSidecar, lookup } from '../lib/sidecar.mjs';
import { escapeCell } from '../lib/tsv.mjs';
import { urlKey } from '../lib/url-key.mjs';
import { writeAtomic } from '../lib/tsv.mjs';

const AGGREGATORS = ['zapply.jobs', 'simplify.jobs', 'jobright.ai', 'linkedin.com', 'indeed.com', 'ziprecruiter.com', 'glassdoor.com', 'monster.com'];
const DEFAULT_HISTORY_COLUMNS = ['url', 'first_seen', 'portal', 'title', 'company', 'status', 'location'];
const SKELETON = '# Pipeline\n\n## Pending\n\n## Flagged\n\n## Skipped\n\n## Processed\n';

const compact = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const hostOf = (u) => {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return '';
  }
};
const isAggregator = (host) => AGGREGATORS.some((a) => host === a || host.endsWith(`.${a}`));
// True for a URL on an aggregator host (flagged.mjs refuses one as an employer URL).
export const isAggregatorUrl = (url) => isAggregator(hostOf(url));
const ctKey = (company, title) => `${compact(company)}|${compact(title)}`;
// The employer board a row's URL is on, or '' for a needs-url placeholder, an aggregator URL, a Handshake search
// placeholder (scripts/inbox.mjs, for an alert job whose id was lost) or a list short link not expanded yet: those name
// no employer posting, so they can neither prove two rows are one opening nor that they are two. A short link hides its
// board, so counting go.vansh.nyc as one dropped every employer posting of the same title (FD-4).
const boardOf = (url) => {
  const host = /^https?:\/\//i.test(url) && !String(url).startsWith(HANDSHAKE_SEARCH_URL) && !isShortLink(url) ? hostOf(url).replace(/^www\./, '') : '';
  return host && !isAggregator(host) ? host : '';
};
// Whether a row repeats one of the known rows for the same company+title, the shared rule
// (lib/shared/job-filters.mjs filterRows): the same title on another employer board is one opening listed twice, but on
// the same board it is two openings (two requisitions, one title in two cities), and a twin with no employer board (a
// Flagged row, a needs-url placeholder, a short link) never knocks out an employer row. A same-board twin with the same
// posting id is one posting under two URL spellings ('/uuid' and '/uuid/apply'). A row with no employer board of its
// own repeats a twin that has one. Two rows with no board are one job only when their posting ids match, or, when either
// has none, their locations do: alerts list one title in several cities, and a later alert repeating the same job id
// is the same job (FD-3). Ids are compared only when both rows come from the same aggregator (the src= alert kind, or
// the URL's site): a LinkedIn id and an Indeed id of one job never match, so they are unknown and the location decides
// (QR2-9). Two unexpanded short links are never one job: each hides its own posting, and a list names
// one title once per city or requisition (a robots.txt refusal keeps every link on that host short). twins are rows.
const PLACEHOLDER_EXTID = /^(none|null|n-?a|unknown|undefined|-+)?$/i;
const boardlessId = (row) => {
  const ext = String(row.notes?.get('extid') ?? '');
  return postingId(row.url) ?? postingId(row.notes?.get('url') ?? '') ?? (PLACEHOLDER_EXTID.test(ext) ? null : `extid:${ext.toLowerCase()}`);
};
const twinSource = (row) => {
  const src = String(row.notes?.get('src') ?? '').toLowerCase().replace(/-alerts?$/, '');
  if (src) return src;
  return /^https?:\/\//i.test(row.url) ? (hostOf(row.url).replace(/^www\./, '').split('.').at(-2) ?? '') : '';
};
const sameBoardless = (a, b) => {
  if (isShortLink(a.url) && isShortLink(b.url)) return false;
  const [x, y] = [boardlessId(a), boardlessId(b)];
  return x && y && twinSource(a) === twinSource(b) ? x === y : compact(a.location) === compact(b.location);
};
const repeatsTwin = (row, twins) => {
  const board = boardOf(row.url);
  if (!board) return twins.some((t) => boardOf(t.url) || sameBoardless(row, t));
  const id = postingId(row.url);
  return twins.some((t) => boardOf(t.url) && (boardOf(t.url) !== board || (id !== null && postingId(t.url) === id)));
};
const readIf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');

// Workday appends -1 or -2 when one requisition is posted to several career sites of the same tenant.
export function workdayReq(url) {
  const host = hostOf(url);
  if (!host.endsWith('myworkdayjobs.com')) return '';
  const m = /_([A-Za-z]*-?\d[\w]*?)(?:-\d{1,2})?\/?$/.exec(new URL(url).pathname);
  return m ? `${host}#${m[1].toLowerCase()}` : '';
}

function tableFirstCells(text) {
  return text
    .split('\n')
    .filter((l) => l.trim().startsWith('|'))
    .map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()))
    .filter((c) => !c.every((x) => /^:?-+:?$/.test(x)));
}

// Every URL in applications.md, and the company+title pairs applied to in the current recruiting cycle, the statuses the
// shared trackerIndex counts: a SKIP, Discarded or Evaluated row is no application, and an annual internship comes back
// under the same title each cycle (F-03), so a row from an earlier cycle blocks only its URL.
function applicationsKeys(text, cycleFrom) {
  const urls = new Set([...text.matchAll(/https?:\/\/[^\s|)\]>]+/g)].map((m) => urlKey(m[0])).filter(Boolean));
  return { urls, applied: trackerIndex(parseTracker(text), { cycleFrom }).applied };
}

export function blacklistMatcher(text) {
  const names = tableFirstCells(text).slice(1).map((c) => c[0]).filter(Boolean);
  const tokens = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const entries = names.map((n) => ({ tok: tokens(n), cmp: compact(n) }));
  // Exact name or whole-word prefix ("Big Co Securities" hits "Big Co"); never a bare substring.
  return (company) => entries.some((b) => b.cmp === compact(company) || tokens(company).startsWith(`${b.tok} `));
}

// url -> true when its host is, or is under, a domain-scope row of data/blacklist.md (lib/shared/board-proposals.mjs
// blacklistDomains), so a company blacklisted by board domain is matched whatever name a posting gives it.
export function blacklistDomainMatcher(text) {
  const domains = blacklistDomains(text);
  return (url) => {
    const host = hostOf(url).replace(/\.$/, '');
    return Boolean(host) && domains.some((d) => host === d || host.endsWith(`.${d}`));
  };
}

// parseRow only accepts http(s) first fields; a needs-url placeholder row is read by swapping in a stand-in url.
function parseLoose(line) {
  const m = /^((?:- )?(?:\[[ xX]\] )?)(needs-url[^|]*?)( \| .*)$/.exec(line);
  if (!m) return parseRow(line);
  const row = parseRow(`${m[1]}https://placeholder.invalid${m[3]}`);
  if (row) row.url = m[2].trim();
  return row;
}

const isPlaceholder = (url) => url.startsWith('needs-url');
const needsEmployer = (row) => isPlaceholder(row.url) || isAggregator(hostOf(row.url));

// Job-alert sources whose rows wait in Pending for their employer posting instead of going to Flagged.
const ALERT_SRC = /^(?:linkedin|indeed|glassdoor|handshake)-alerts?$/i;
/**
 * alertKey(src, row) -> the needs-url:<src>-<id> placeholder that stands for a job-alert row's URL in Pending (mirror:
 * personal local/v2/lib/alert-key.mjs). Triage and the row tools key on the first cell, so it is unique per job: the
 * alert's job id (extid=) when it has one, else a readable slug plus a hash of src, company, title and location, which
 * stays the same across re-imports.
 */
export function alertKey(src, { company, title, location, notes }) {
  const ext = String(notes?.get?.('extid') ?? '');
  if (/^[\w-]+$/.test(ext) && !PLACEHOLDER_EXTID.test(ext)) return `needs-url:${src}-${ext}`;
  const slug = `${compact(company)}-${compact(title)}`.slice(0, 40).replace(/-+$/, '');
  const h = createHash('sha1').update([src, company, title, location].map((v) => String(v ?? '').trim().toLowerCase()).join('|')).digest('hex').slice(0, 8);
  return `needs-url:${src}-${slug}-${h}`;
}
// A job-alert row with no employer posting yet (a needs-url placeholder or an aggregator page), which goes to Pending
// with check=employer-url; an aggregator URL is kept as url= at the end of the note (postingId reads it).
const alertWaits = (row) => ALERT_SRC.test(row.notes.get('src') ?? '') && needsEmployer(row);
// A Pending row already parked that way: it stays in Pending.
const waitingInPending = (row) => /^needs-url:/.test(row.url) && row.notes.get('check') === 'employer-url';

function parseStaging(text) {
  const rows = [];
  for (const raw of text.split('\n')) {
    if (!raw.startsWith('- [ ] ')) continue;
    const row = parseLoose(raw);
    if (row) rows.push(row);
  }
  return rows;
}

// Existing Pending rows: join sidecar tokens and flag rows that cannot be applied to. A row is never removed: a row the
// student queued, or one fresh-scan kept as a separate opening, would vanish with no trace (F-04); triage judges
// duplicates and logs them. today stamps flagged=<day> on a row moved to Flagged (scripts/flagged.mjs expires it 14 days
// later).
function reviewPending(doc, sidecar, known, stats, changes, today, expansions = new Map(), tried = new Set(), robots = new Set()) {
  const pending = getSection(doc, 'Pending');
  const flagged = [];
  const dropped = [];
  const existing = pendingKeys(pending.lines, sidecar, known);
  pending.lines = pending.lines.flatMap((line) => {
    const row = parseLoose(line);
    if (!row || row.checkbox === null) return [line];
    const fresh = freshListRow(row, sidecar);
    // Both run: every github-lists row has a sidecar entry, so a short-circuit left its short link unexpanded.
    const joined = joinSidecar(row, sidecar, stats);
    const expanded = expandPending(row, expansions, stats, tried, today, robots);
    // The github-lists plugin appends straight to Pending, so its rows never pass skipReason. On the merge that first
    // joins one, a row repeating a Pending or tracker row by normalized posting key (url key, posting id, Workday
    // requisition, applied company+title or a twin on another board) is dropped instead of kept as a second row.
    if (fresh && listRepeat(row, known, existing)) {
      stats.listDup++;
      dropped.push(row);
      changes.push(`list-dup ${row.url}`);
      return [];
    }
    const changed = joined || expanded;
    if (needsEmployer(row) && !waitingInPending(row)) {
      row.checkbox = null;
      row.notes.set('flag', 'needs-url');
      if (today && !row.notes.has('flagged')) row.notes.set('flagged', today);
      flagged.push(formatRow(row));
      stats.flagged++;
      changes.push(`flag ${row.url}`);
      return [];
    }
    known.remember(row);
    return [changed ? formatRow(row) : line];
  });
  for (const row of dropped) keepPlacesMark(row, [pending.lines, flagged, getSection(doc, 'Flagged').lines]);
  // Flagged rows count for company+title too, as in the personal merge: a needs-url alert row has no url key, so without
  // this every later alert repeating the job added it to Flagged again (FD-3). A Flagged row has no employer board, so it
  // never knocks out an employer posting of the same title (repeatsTwin).
  for (const line of flagged) known.remember(parseLoose(line));
  for (const block of doc.blocks.filter((b) => b.name !== 'Pending')) {
    for (const line of block.lines) {
      const row = parseLoose(line);
      if (row && block.name === 'Flagged' && row.url) {
        known.remember(row);
        continue;
      }
      const key = row && row.url && !isPlaceholder(row.url) ? urlKey(row.url) : null;
      if (key) known.urls.add(key);
    }
  }
  return flagged;
}

// A Pending row the github-lists plugin added since the last merge: its sidecar entry is a github: source and the row
// has no src= yet (joinSidecar writes it on the first merge).
const freshListRow = (row, sidecar) => !row.notes.has('src') && /^github:/.test(sidecar.lookup(row.url)?.src ?? '');

// The posting keys of the Pending rows that are not fresh list rows, plus the posting ids of the tracker URLs.
function pendingKeys(lines, sidecar, known) {
  const keys = { urls: new Set(), ids: new Set([...known.urls].map((k) => postingId(k)).filter(Boolean)), ct: new Map(), req: new Set() };
  for (const line of lines) {
    const row = parseLoose(line);
    if (!row || row.checkbox === null || freshListRow(row, sidecar)) continue;
    const key = isPlaceholder(row.url) ? null : urlKey(row.url);
    if (key) keys.urls.add(key);
    const id = key ? postingId(row.url) : null;
    if (id) keys.ids.add(id);
    const ct = ctKey(row.company, row.title);
    keys.ct.set(ct, [...(keys.ct.get(ct) ?? []), row]);
    const req = workdayReq(row.url);
    if (req) keys.req.add(req);
  }
  return keys;
}

function listRepeat(row, known, existing) {
  const key = isPlaceholder(row.url) ? null : urlKey(row.url);
  const id = key ? postingId(row.url) : null;
  if (key && (known.urls.has(key) || existing.urls.has(key))) return true;
  if (id && (known.ids.has(id) || existing.ids.has(id))) return true;
  if (known.applied.has(companyTitleKey(row.company, row.title))) return true;
  const ct = ctKey(row.company, row.title);
  if (repeatsTwin(row, [...(known.ct.get(ct) ?? []), ...(existing.ct.get(ct) ?? [])])) return true;
  const req = workdayReq(row.url);
  return Boolean(req) && (known.req.has(req) || existing.req.has(req));
}

function joinSidecar(row, sidecar, stats) {
  const hit = sidecar.lookup(row.url);
  let changed = false;
  if (!hit) return changed;
  // Upstream rebuilds the company from the job-site address (Pnc, Bocusa); the list's own company cell, kept in the
  // sidecar, is the better name. The capture runs to the next key=value token, so a ';' inside a company name stays.
  const listCompany = /^github:/.test(hit.src ?? '') ? /(?:^|;\s*)company=(.*?)(?=;\s*\w+=|$)/.exec(hit.notes ?? '')?.[1]?.trim() : '';
  if (listCompany && listCompany !== row.company) {
    row.company = listCompany;
    changed = true;
  }
  // Every place the employer's board lists for the posting, from the list plugin: the row holds only the list's own.
  const boardPlaces = /(?:^|;\s*)board_places=(.*?)(?=;\s*\w+=|$)/.exec(hit.notes ?? '')?.[1];
  if (boardPlaces && !row.notes.has('places') && hidesPlaces({ url: row.url, location: boardPlaces }, row.location)) {
    row.notes.set('places', 'partial');
    changed = true;
  }
  for (const col of ['src', 'imported', 'extid']) {
    if (hit[col] && !row.notes.has(col)) {
      row.notes.set(col, hit[col]);
      changed = true;
      stats.joined++;
    }
  }
  return changed;
}

// Why a staged row is skipped, as the stats counter to bump; null when the row is new.
function skipReason(row, known, blacklisted) {
  if (!/^https?:\/\//i.test(row.url) && !isPlaceholder(row.url)) return 'malformed';
  const key = isPlaceholder(row.url) ? null : urlKey(row.url);
  if (key && known.urls.has(key)) return 'dupUrl';
  if (key && known.blacklistedUrls.has(key)) return 'blacklisted';
  const twins = known.ct.get(ctKey(row.company, row.title)) ?? [];
  if (known.applied.has(companyTitleKey(row.company, row.title)) || repeatsTwin(row, twins)) return workdayReq(row.url) ? 'workdayRepost' : 'dupCT';
  if (blacklisted(row.company)) return 'blacklisted';
  const req = workdayReq(row.url);
  if (req && known.req.has(req)) return 'workdayRepost';
  return null;
}

// True when a kept row is the posting a skipped one repeats, by the keys skipReason skips on.
function repeats(row, kept) {
  if (!isPlaceholder(row.url) && !isPlaceholder(kept.url) && urlKey(row.url) === urlKey(kept.url)) return true;
  const id = postingId(row.url);
  if (id !== null && id === postingId(kept.url)) return true;
  const req = workdayReq(row.url);
  return (req !== '' && req === workdayReq(kept.url)) || (ctKey(row.company, row.title) === ctKey(kept.company, kept.title) && repeatsTwin(row, [kept]));
}

// A skipped row marked places=partial, or whose own cell names a place the kept row's leaves out, says what the kept row
// cannot show, so the kept row takes the mark.
function keepPlacesMark(row, lists) {
  for (const lines of lists) {
    lines.forEach((line, i) => {
      const kept = parseLoose(line);
      if (!kept?.url || kept.notes.has('places') || !repeats(row, kept) || !hidesPlaces(row, kept.location)) return;
      kept.notes.set('places', 'partial');
      lines[i] = formatRow(kept);
    });
  }
}

// A Pending short link this merge tried (pendingShortLinks) becomes its posting the same way as a staged one, so the
// url-key dedupe below and daily-triage's T13 duplicate check see the employer address. One the budget left over again
// stays as it is. True when the row changed.
function expandPending(row, expansions, stats, tried, today, robots = new Set()) {
  if (!awaitsExpansion(row) || !(expansions.get(row.url) || tried.has(row.url) || robots.has(row.url))) return false;
  expandRow(row, expansions, tried, today, robots);
  if (!isShortLink(row.url)) stats.expanded++;
  return true;
}

// A staged short link becomes the posting it expands to (orig= keeps the short link, and an earlier check=url goes); one
// with no expansion keeps its short link and is marked check=url, plus tried=<day> when a request was sent for it, or
// robots=<day> when the short-link host's robots.txt refuses it (no request was sent, and none will be while it does).
function expandRow(row, expansions, tried = new Set(), today = '', robots = new Set()) {
  if (!isShortLink(row.url)) return row;
  const target = expansions.get(row.url);
  if (!target) {
    row.notes.set('check', 'url');
    if (tried.has(row.url) && today) row.notes.set('tried', today);
    else if (robots.has(row.url) && today) row.notes.set('robots', today);
    return row;
  }
  if (row.notes.get('check') === 'url') row.notes.delete('check');
  row.notes.set('orig', row.url);
  row.url = target;
  return row;
}

// A Pending row whose list short link no request has been sent for yet: an earlier merge ran out of its time budget
// first (FD-1). A row with tried= got its answer, one with robots= is refused by the host's robots.txt, and one with
// orig= was queued by the student with its short link; fill-plan expands those. daily-triage holds a waiting row, so it
// is judged on its posting and url dedupe sees the ATS address.
export const awaitsExpansion = (row) => isShortLink(row.url) && !row.notes.has('tried') && !row.notes.has('robots') && !row.notes.has('orig');

// How long one merge may spend on short links, and how many expansions in a row may fail before the rest are left
// unexpanded: the same bound as the personal github-feed (DEFAULT_BUDGET_S, EXPAND_FAILURES_MAX), so a short-link host
// that is down never holds the merge (each request may wait out the polite gap and its timeout). A target the host
// answered with but this code refuses (an aggregator, another short link) is no failure: it says nothing about the host,
// and counting it stopped every later link after three LinkedIn targets in a row (FD-3).
export const EXPAND_BUDGET_MS = 120_000;
export const EXPAND_FAILURES_MAX = 3;

// The employer address of each short link in urls (null when it could not be expanded or was left over the bound).
export async function expandLinks(urls, fetchFn, opts = {}) {
  return (await expandWithin(urls, fetchFn, opts)).out;
}

// expandLinks, plus tried: the short links a request was sent for that gave no usable target (failed or refused). A link
// left over the budget or after the run of failures got no request, so it is not in tried and a later merge asks again.
// robots maps each link politeFetch refused locally under robots.txt to the reason (ROBOTS_REFUSAL_HEADER): no request
// was sent, so it is neither tried nor a failure, and the checker answers every later link of that host from its cache
// without a request, so the loop goes on. Counting it as a failure marked three links tried= per merge with no request
// and left the rest held from triage for days (FD-2).
export async function expandWithin(urls, fetchFn, { budgetMs = EXPAND_BUDGET_MS, maxFailures = EXPAND_FAILURES_MAX, now = Date.now } = {}) {
  const deadline = now() + budgetMs;
  const out = new Map();
  const tried = new Set();
  const robots = new Map();
  let refusal = '';
  const watched = async (url, init) => {
    const res = await fetchFn(url, init);
    refusal = res?.headers?.get?.(ROBOTS_REFUSAL_HEADER) ?? '';
    return res;
  };
  let failures = 0;
  for (const url of new Set(urls)) {
    if (!isShortLink(url)) continue;
    if (now() >= deadline || failures >= maxFailures) {
      out.set(url, null);
      continue;
    }
    refusal = '';
    const { url: target, refused } = await resolveShortLink(url, { fetchFn: watched });
    out.set(url, target);
    if (refusal) {
      robots.set(url, refusal);
      continue;
    }
    failures = target || refused ? 0 : failures + 1;
    if (!target) tried.add(url);
  }
  return { out, tried, robots };
}

// The short links robots.txt refuses for good (a disallow or a crawl delay over the cap) get robots=<day> and go to
// triage; an unreadable robots.txt may read by the next merge, so those links are left to wait for it.
const robotsMarked = (robots) => new Set([...robots].filter(([, reason]) => reason !== ROBOTS_UNREACHABLE).map(([url]) => url));

// One line per kind of robots refusal in this merge, so the student sees why short links stayed unexpanded.
function robotsNotices(robots) {
  const hosts = (urls) => [...new Set(urls.map((u) => hostOf(u)))].join(', ');
  const marked = [...robots].filter(([, reason]) => reason !== ROBOTS_UNREACHABLE);
  const waiting = [...robots].filter(([, reason]) => reason === ROBOTS_UNREACHABLE).map(([url]) => url);
  const lines = [];
  if (marked.length) lines.push(`merge-post: robots.txt on ${hosts(marked.map(([u]) => u))} refuses ${marked.length} short link(s) (${marked[0][1]}); no request was sent, so they go to triage on their title, noted robots=`);
  if (waiting.length) lines.push(`merge-post: robots.txt on ${hosts(waiting)} could not be read, so ${waiting.length} short link(s) were not expanded; no request was sent and they wait for the next merge`);
  return lines;
}

// The short links to expand in this merge: every one in Pending no request was sent for yet (awaitsExpansion), then
// every staged one. The github-lists plugin runs through the upstream plugin host, which appends its rows straight to
// Pending, so a list's go.vansh.nyc link never passes through the staging file (FD-2), and a link an earlier merge's
// budget left over waits there too (FD-1); Pending goes first so each day's new rows never push that backlog back. A
// Pending short link a request was sent for (tried=), or one the student queued with an orig=, is left to fill-plan.
function pendingShortLinks(pipelineText) {
  if (!pipelineText) return [];
  return getSection(ensureSections(parsePipeline(pipelineText)), 'Pending')
    .lines.map(parseRow)
    .filter((row) => row && row.checkbox !== null && awaitsExpansion(row))
    .map((row) => row.url);
}

// { out, tried } as expandWithin gives them.
export async function expandStaged(stagingText, fetchFn, opts = {}, pipelineText = '') {
  return expandWithin([...pendingShortLinks(pipelineText), ...parseStaging(stagingText).map((r) => r.url)], fetchFn, opts);
}

export function plan({ doc, stagingText, applicationsText, blacklistText, sidecar, expansions = new Map(), tried = new Set(), robots = new Set(), today = '', cycleStart = DEFAULT_CYCLE_START }) {
  const stats = { staged: 0, dupUrl: 0, dupCT: 0, workdayRepost: 0, blacklisted: 0, malformed: 0, joined: 0, flagged: 0, added: 0, replaced: 0, expanded: 0, listDup: 0 };
  const apps = applicationsKeys(applicationsText, cycleFromDay(today, cycleStart));
  const blacklisted = blacklistMatcher(blacklistText);
  const blacklistedUrls = new Set([...blacklistText.matchAll(/https?:\/\/[^\s|)\]>]+/g)].map((m) => urlKey(m[0])).filter(Boolean));
  const known = { urls: new Set(apps.urls), ids: new Set(), applied: apps.applied, ct: new Map(), req: new Set(), blacklistedUrls };
  known.remember = (row) => {
    const key = isPlaceholder(row.url) ? null : urlKey(row.url);
    if (key) known.urls.add(key);
    const id = key ? postingId(row.url) : null;
    if (id) known.ids.add(id);
    const ct = ctKey(row.company, row.title);
    known.ct.set(ct, [...(known.ct.get(ct) ?? []), row]);
    const req = workdayReq(row.url);
    if (req) known.req.add(req);
  };
  const changes = [];
  const flagged = reviewPending(doc, sidecar, known, stats, changes, today, expansions, tried, robots);
  // Pending Handshake search placeholders by company+title: the employer's own posting of the same company and title
  // takes the placeholder's line, so the row the student was asked to fix by hand gets its posting link and no second
  // row appears.
  const pendingLines = getSection(doc, 'Pending').lines;
  const placeholders = new Map();
  // A job-alert row waiting in Pending for its employer posting (needs-url:<key>, check=employer-url) is replaced the
  // same way, and loses its title-only triage verdict so the employer's job text is scored.
  pendingLines.forEach((line, i) => {
    const row = parseRow(line);
    if (row && (awaitsHandshakeLink(row) || waitingInPending(row))) placeholders.set(ctKey(row.company, row.title), i);
  });

  const added = [];
  const history = [];
  const staged = parseStaging(stagingText).map((row) => expandRow(row, expansions, tried, today, robots));
  stats.staged = staged.length;
  for (const row of staged) {
    const skip = skipReason(row, known, blacklisted);
    if (skip) {
      stats[skip]++;
      keepPlacesMark(row, [pendingLines, added, flagged, getSection(doc, 'Flagged').lines]);
      continue;
    }
    known.remember(row);
    const at = needsEmployer(row) || awaitsHandshakeLink(row) ? undefined : placeholders.get(ctKey(row.company, row.title));
    if (at !== undefined) {
      placeholders.delete(ctKey(row.company, row.title));
      const held = parseRow(pendingLines[at]);
      const alertRow = waitingInPending(held);
      held.url = row.url;
      held.notes.delete('check');
      if (alertRow) for (const k of ['triage', 'reason', 'missing', 'url', 'flagged', 'tried']) held.notes.delete(k);
      for (const [k, v] of row.notes) if (!held.notes.has(k)) held.notes.set(k, v);
      // The held row keeps its own location cell, so a posting that names a place outside the US is marked on it.
      if (!usOnlyLocation(row.location) || isLinkPlace(row)) held.notes.set('places', 'partial');
      pendingLines[at] = formatRow(held);
      stats.replaced++;
      history.push(row);
      changes.push(`replace the ${alertRow ? 'job-alert row' : 'Handshake search'} for ${row.company} | ${row.title} with ${row.url}`);
      continue;
    }
    if (alertWaits(row)) {
      const src = String(row.notes.get('src')).toLowerCase().replace(/-alerts$/, '-alert');
      const board = isPlaceholder(row.url) ? [] : [['url', row.url]];
      // flagged=<today> starts the 14 days scripts/flagged.mjs expire gives a waiting alert row before it goes to Skipped.
      const day = today && !row.notes.has('flagged') ? [['flagged', today]] : [];
      added.push(formatRow({ ...row, url: alertKey(src, row), notes: new Map([...[...row.notes].filter(([k]) => k !== 'url'), ['check', 'employer-url'], ...day, ...board]) }));
      stats.added++;
    } else if (needsEmployer(row)) {
      const flaggedRow = { ...row, checkbox: null, notes: new Map([['flag', 'needs-url'], ...row.notes, ...(today && !row.notes.has('flagged') ? [['flagged', today]] : [])]) };
      flagged.push(formatRow(flaggedRow));
      stats.flagged++;
    } else {
      added.push(formatRow(row));
      stats.added++;
    }
    history.push(row);
    changes.push(`add ${row.company} | ${row.title}`);
  }
  appendLines(doc, 'Pending', added);
  appendLines(doc, 'Flagged', flagged);
  return { stats, history, changes };
}

function historyLine(row, columns, today) {
  const cells = Object.fromEntries(columns.map((c) => [c, '']));
  Object.assign(cells, { url: row.url, first_seen: today, portal: row.notes.get('src') ?? 'staging', title: row.title, company: row.company, status: 'added', location: row.location });
  return columns.map((c) => escapeCell(cells[c])).join('\t');
}

// fetchFn: fetch-shaped, for the short-link expansion only; politeFetch keeps robots.txt and the request gap.
export async function mergePost({ dataDir, today, dryRun = false, lockOptions, fetchFn = null, cycleStart = DEFAULT_CYCLE_START, expandOptions = {} }) {
  const pipelineFile = join(dataDir, 'pipeline.md');
  const stagingFile = join(dataDir, 'pipeline.staging.md');
  const historyFile = join(dataDir, 'scan-history.tsv');
  mkdirSync(dataDir, { recursive: true });
  const early = readIf(stagingFile);
  const earlyPipeline = readIf(pipelineFile);
  // A dry run sends nothing: its staged short links show as check=url rows and Pending ones stay as they are.
  const wanted = parseStaging(early).some((r) => isShortLink(r.url)) || pendingShortLinks(earlyPipeline).length > 0;
  const { out: expansions, tried, robots } = !dryRun && wanted ? await expandStaged(early, fetchFn ?? politeFetch(), expandOptions, earlyPipeline) : { out: new Map(), tried: new Set(), robots: new Map() };
  const notices = robotsNotices(robots);
  return withLock(
    pipelineFile,
    async () => {
      const doc = ensureSections(parsePipeline(readIf(pipelineFile) || SKELETON));
      const stagingText = readIf(stagingFile);
      const sidecarData = await loadSidecar(join(dataDir, 'student-rows.tsv'));
      const result = plan({
        doc,
        stagingText,
        applicationsText: readIf(join(dataDir, 'applications.md')),
        blacklistText: readIf(join(dataDir, 'blacklist.md')),
        sidecar: { lookup: (url) => lookup(sidecarData, url) },
        expansions,
        tried,
        robots: robotsMarked(robots),
        today,
        cycleStart,
      });
      if (dryRun) return { ...result, notices, changes: result.changes.slice(0, 10) };
      writeAtomic(pipelineFile, serializePipeline(doc));
      if (result.history.length) {
        const current = readIf(historyFile);
        const columns = current ? current.split('\n')[0].split('\t') : DEFAULT_HISTORY_COLUMNS;
        const prefix = !current ? `${columns.join('\t')}\n` : current.endsWith('\n') ? '' : '\n';
        appendFileSync(historyFile, `${prefix}${result.history.map((r) => historyLine(r, columns, today)).join('\n')}\n`);
      }
      // Only the part read above is removed; anything a feed appended meanwhile stays for the next run.
      const after = readIf(stagingFile);
      if (stagingText && after.startsWith(stagingText)) writeFileSync(stagingFile, after.slice(stagingText.length));
      return { ...result, notices };
    },
    lockOptions,
  );
}

async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: { 'cycle-start': 'string', 'expand-budget-ms': 'int' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  // Missing config or empty timezone uses the host zone. Without --today a malformed config stops the run, as the day
  // depends on its timezone; with --today only the cycle start is read, and losing the merge (the only path from the
  // feeds to Pending) over an unrelated bad key costs more than one day on the default cycle start, which triage
  // re-checks against the fixed config.
  let config = null;
  try {
    config = await loadStudentConfig({ root: paths.root });
  } catch (err) {
    if (!flags.today) throw err;
    console.error(`merge-post: config not read (${err.message}); using recruiting_cycle_start ${DEFAULT_CYCLE_START}`);
  }
  const today = flags.today ?? createClock({ timezone: config?.timezone, nowFn: deps.now }).today();
  // Without --cycle-start: config recruiting_cycle_start, else the primary preset's rollover month. A preset that cannot
  // be read costs the merge nothing, for the same reason as a bad config key above.
  let cycleStart = flags.cycleStart;
  if (!cycleStart) {
    try {
      cycleStart = recruitingCycleStart(config);
    } catch (err) {
      console.error(`merge-post: preset not read (${err.message}); using recruiting_cycle_start ${DEFAULT_CYCLE_START}`);
      cycleStart = DEFAULT_CYCLE_START;
    }
  }
  if (!CYCLE_START_RE.test(cycleStart)) throw new UsageError(`--cycle-start expects MM-DD, not ${cycleStart}`);
  let res;
  try {
    if (flags.expandBudgetMs !== undefined && !(flags.expandBudgetMs >= 0)) throw new UsageError(`--expand-budget-ms expects 0 or more, not ${flags.expandBudgetMs}`);
    res = await mergePost({ dataDir: paths.dataDir, today, dryRun: flags.dryRun, cycleStart, expandOptions: flags.expandBudgetMs === undefined ? {} : { budgetMs: Math.min(flags.expandBudgetMs, EXPAND_BUDGET_MS) } });
  } catch (err) {
    if (!(err instanceof LockTimeoutError)) throw err;
    console.error(`merge-post: ${err.lockDir} is held by another process; nothing changed`);
    return 1;
  }
  console.log(JSON.stringify(res.stats));
  for (const notice of res.notices) console.log(notice);
  if (flags.dryRun) for (const c of res.changes) console.log(`  ${c}`);
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);

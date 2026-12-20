#!/usr/bin/env node
// Hourly fresh-jobs scan with zero model calls. It reads the public Greenhouse, Lever, Ashby, Workday, SmartRecruiters,
// Workable and Recruitee boards of the companies in portals.yml (lib/ats-boards.mjs), keeps only postings not seen before
// (data/fresh-seen.tsv), drops rows already in the queue by url key or by company plus title on the same board host on
// an open Pending row, drops titles the free title
// rules reject (prefilter.mjs's rules with the merged preset title_rules, plus the portals title_filter read by upstream's
// own buildTitleFilter, so short terms are word-anchored and word:, stem: and " + " terms work) and rows outside
// the portals location_filter or older than max_posting_age_days, then merges the rest into Pending under the pipeline
// lock and runs the free prefilter rules on them. Every drop is logged in data/filter-drops.tsv (rules fresh-title,
// fresh-location, fresh-age), so the weekly filter report counts them. The location and age filters are upstream scan.mjs's own buildLocationFilter and
// buildPostingAgeFilter, loaded in a child process so the hourly and the daily scan filter alike; an upstream without
// one of them stages rows without that filter and says so in one digest note. Workday and SmartRecruiters boards answer
// page by page, so at most fresh_multi_page_boards (default MULTI_PAGE_CAP, 15) of them are read per run, in turn (data/fresh-board-rotation.json). A board
// row that names a closing day gets a closes= note. While the
// read gate is open (lib/shared/read-runner-core.mjs readGateOpen: chrome_in_schedule yes and a pass read probe), it also
// reads one LinkedIn saved-search page (the search whose turn it is, looking back to that search's last read) through the
// read runner (lib/read-runner.mjs readPage, Claude in Chrome in the student's own Chrome), after budget.mjs allows
// linkedin.fresh_search and logs it (before the read, so a failed read still counts), and hands the page to
// lib/linkedin-read.mjs finishFresh: the guard, then the same seen-file and pipeline dedupe as the boards, then Pending,
// then a digest line naming the new LinkedIn rows. A skipped read (gate closed, preflight, timeout, sign-in) is a note and
// a recorded skip the browser queue lists; a sign-in skip also pauses the LinkedIn guard. A failed board, and a LinkedIn read
// the budget did not allow, is named in the digest and on stdout and the scan goes on. A model sees a row only later, in
// the daily triage or the fresh-jobs mode, and only if it is new.
// The scan writes its own digest, data/digest/fresh-<today>.md, which the daily run never overwrites; a run that found
// nothing writes one line. data/fresh-seen.tsv records each posting's first-seen date, its company plus title and its
// board, so a repost of one title under a new id on a later scan date is counted (reposts= note, one per scan date) and
// the title's earliest scan date is kept (title_since= note) beside the posting's own date (posted= note); daily-triage
// passes the count and the title's age to the ghost rule. A repost dropped by the company-plus-title dedupe is still
// recorded in the seen file and refreshes those notes on its title's Pending row. The first scan of a board adds only
// the newest fresh_first_scan (default 25) open postings that pass the filters and marks the rest seen. A filtered-out
// posting is never marked seen: it is read again on the next scan, so a widened filter brings it back.
// Usage: fresh-scan.mjs [--linkedin] [--fast-lane] [--first-scan N] [--linkedin-window hour|day|week --search TEXT] [--root R] [--data-dir D] [--today YYYY-MM-DD] [--log-file F]
// --first-scan N replaces fresh_first_scan for this run (scripts/backfill.mjs passes backfill.first_scan).
// --linkedin-window with --search reads one LinkedIn page for that search text, looking back an hour or a week, in place
// of the hourly rotation's read, at any hour: the same read gate, LinkedIn guard, acknowledgement and budget.mjs check and
// log, and the rotation is left as it was; with the gate closed it prints 'skipped: scheduled reads off; run my browser
// queue' and reads nothing. scripts/backfill.mjs passes week once per saved search.
// --linkedin reads nothing: LinkedIn reads in a session go through browser-queue.mjs begin and done.
// --fast-lane runs only the LinkedIn last-24-hours catch-up (fastLaneCatchUp): no board is read. A LinkedIn card's age,
// Easy Apply and Reposted lines become posted_at=, easy_apply=1 and li_reposted=1 notes on its Pending row, never a
// posted= note: posted= feeds the normal ranking's freshness, so LinkedIn rows keep the score they had without an age.
// The hourly run asks budget.mjs only inside the LinkedIn window (08:00 to 22:00 local): a window refusal is logged and
// would stop the student's LinkedIn work for the whole day. It waits a random 0 to 10 minutes first, so the read does
// not land on the same minute every hour; the wait never crosses into the next clock hour, and the window is asked
// again after it.
// Exit 0 always, so the hourly schedule never retries.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as yaml from 'js-yaml';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { MULTI_PAGE_KINDS, boardOf, hidesPlaces, readBoard } from '../lib/ats-boards.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { readCycle } from '../lib/cycle-file.mjs';
import { withLock } from '../lib/dir-lock.mjs';
import { appendDrops, readDrops } from '../lib/job-prefs.mjs';
import { isOn } from '../lib/levers.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { appendLines, ensureSections, formatRow, getSection, parsePipeline, sectionRows, serializePipeline } from '../lib/pipeline-md.mjs';
import { loadMerged } from '../lib/presets.mjs';
import { politeFetch } from '../lib/robots.mjs';
import { readPage, readProbeRecord, recordSkip } from '../lib/read-runner.mjs';
import { LINKEDIN_JOBS_CAPTURE_SCRIPT } from '../lib/shared/page-capture.mjs';
import { blacklistDomainMatcher, blacklistMatcher } from './merge-post.mjs';
import { runText } from '../lib/run.mjs';
import { withTempDir } from '../lib/temp-dir.mjs';
import { readGateOpen } from '../lib/shared/read-runner-core.mjs';
import { ackGiven } from '../lib/shared/linkedin-guard.mjs';
import { appendTsv, readTsv, writeAtomic } from '../lib/tsv.mjs';
import { urlKey } from '../lib/url-key.mjs';
import { append as appendLedger, zeroRow } from '../lib/usage-ledger.mjs';
import { HOUR_S, linkedinSearchUrl, normalizeSearches, overflowPick, pageOverflowed } from '../lib/shared/search-rotation.mjs';
import { cardSignals, catchUpDue, catchUpWaitMs, fastLaneSettings, postedAtIso } from '../lib/shared/fast-lane.mjs';
import { readArchetypes, savedSearches } from './alert-plan.mjs';
import { applyTriageFile, parseResults } from './apply-triage.mjs';
import { CEILINGS, effectiveLimits } from './budget.mjs';
import { currentMode, guardSkip } from './linkedin-guard.mjs';
import { prefilter } from './prefilter.mjs';

export const SEEN_FILE = 'fresh-seen.tsv';
// Which saved search each hourly LinkedIn read used last; lib/shared/search-rotation.mjs picks the next one from it.
export const ROTATION_FILE = 'linkedin-rotation.json';
// A rotation read whose every card was new ({ url, windowS, at }): the next hourly read takes that search's next page.
export const OVERFLOW_FILE = 'linkedin-overflow.json';
const readOverflow = (dataDir) => {
  try {
    return JSON.parse(readFileSync(join(dataDir, OVERFLOW_FILE), 'utf8'));
  } catch {
    return null;
  }
};
const SEEN_HEADER = ['url_key', 'first_seen', 'title_key', 'board'];
const LINKEDIN_BOARD = 'linkedin';
const JITTER_MS = 10 * 60 * 1000;
// Look-back of --linkedin-window; linkedinSearchUrl caps its window at a day, so a week is written into f_TPR here.
export const LINKEDIN_WINDOWS = Object.freeze({ hour: HOUR_S, day: 24 * HOUR_S, week: 7 * 24 * HOUR_S });
const SKELETON = '# Pipeline\n\n## Pending\n\n## Flagged\n\n## Skipped\n\n## Processed\n';
const SECTIONS = ['Pending', 'Flagged', 'Skipped', 'Processed'];

// Multi-page boards read per run; a Workday board costs one POST per page, and an hourly run must end well inside its
// 0 to 10 minute jitter window even with dozens of hospital boards tracked.
export const MULTI_PAGE_CAP = 15;
// The catch-up sleeps out at most this many budget waits in a row before one read: the fast-lane gap, then the hourly
// read's LinkedIn gap.
export const CATCH_UP_MAX_WAITS = 2;
// One board request's time limit. Workday and SmartRecruiters pages can take well over the 8 s robots.txt limit, and a
// timed-out board is skipped for the whole run.
const BOARD_TIMEOUT_MS = 30 * 1000;
// config fresh_multi_page_boards (0 or more) when set, else MULTI_PAGE_CAP: the multi-page boards one run reads.
export const multiPageCap = (config) => (Number.isInteger(config?.fresh_multi_page_boards) && config.fresh_multi_page_boards >= 0 ? config.fresh_multi_page_boards : MULTI_PAGE_CAP);
// The multi-page board the next run starts at, so every tracked board is read in turn.
export const BOARD_ROTATION_FILE = 'fresh-board-rotation.json';

// The enabled tracked_companies entries of portals.yml text, split into boards the hourly scan reads and the names of
// entries whose careers URL is on no supported board host.
export function boardScan(portalsText) {
  const doc = portalsText.trim() ? yaml.load(portalsText) : {};
  const companies = Array.isArray(doc?.tracked_companies) ? doc.tracked_companies : [];
  const boards = [];
  const unsupported = [];
  for (const c of companies.filter((x) => x && x.enabled !== false && typeof x.name === 'string')) {
    const board = boardOf(c.careers_url ?? '');
    // An explicit provider names how upstream reads the board; a board kind the hourly scan does not have is its own.
    if (board && (c.provider === undefined || c.provider === board.kind)) boards.push({ company: c.name, ...board });
    else unsupported.push(c.name);
  }
  return { boards, unsupported };
}

// Boards for the tracked_companies entries in portals.yml text.
export const boardsFrom = (portalsText) => boardScan(portalsText).boards;

// The boards this run reads: every single-request board, and at most `cap` multi-page boards starting at the one the
// last run stopped before. Returns { boards, multi (count tracked), read (multi-page boards read), next (the key the
// next run starts at, or null) }.
export function pickBoards(boards, { next = null, cap = MULTI_PAGE_CAP } = {}) {
  const multi = boards.filter((b) => MULTI_PAGE_KINDS.includes(b.kind));
  const single = boards.filter((b) => !MULTI_PAGE_KINDS.includes(b.kind));
  if (multi.length <= cap) return { boards, multi: multi.length, read: multi.length, next: null };
  const start = Math.max(0, multi.findIndex((b) => boardKey(b) === next));
  const taken = Array.from({ length: cap }, (_, i) => multi[(start + i) % multi.length]);
  return { boards: [...single, ...taken], multi: multi.length, read: cap, next: boardKey(multi[(start + cap) % multi.length]) };
}

function readJsonFile(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '');
const knownCompany = (c) => Boolean(String(c ?? '').trim()) && !/^unknown$/i.test(String(c).trim());
// Company plus title, or null when the company is unknown (a LinkedIn card whose company neither a company link nor the
// page text named): those rows dedupe on their job id alone, so two different postings with one common title both stay.
export const titleKey = (r) => (knownCompany(r.company) ? `${String(r.company).toLowerCase().trim()}|${String(r.title).toLowerCase().trim()}` : null);
const hostKey = (url) => {
  try {
    return new URL(String(url)).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
};
// A location as a key part: '' when the board named none, so an unnamed place only matches another unnamed one.
const placeKey = (loc) => {
  const k = String(loc ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  return k === 'unknown' ? '' : k;
};
// LinkedIn is the exception: an employer posts one requisition there as one card per city, and a repost's location text
// drifts ('New York, NY', 'New York City Metropolitan Area'), so the place stays out of a linkedin.com key.
const placeOf = (r) => (/(^|\.)linkedin\.com$/.test(hostKey(r.url)) ? '' : placeKey(r.location));
// titleKey on one board host and in one place: one title on two sites can be two different openings, so the queue
// dedupe keys on the host too, and one title in two cities on one board is two openings, not a repeat (F-01): a repeat is
// marked seen and never queued, so a second city keyed as one would be lost once the first row leaves Pending. The seen
// file keeps titleKey, so the repost history still counts a title across hosts.
export const siteTitleKey = (r) => {
  const tk = titleKey(r);
  return tk && hostKey(r.url) ? `${hostKey(r.url)}|${tk}|${placeOf(r)}` : null;
};

// Splits postings not seen by an earlier scan and not in the pipeline by url key into new rows and title repeats (T13).
// A repeat is a new url key whose site title key is already on an open Pending row or taken earlier in this scan: it
// stays out of the queue but is recorded in the seen file, so a title reposted on later scan dates builds up a repost
// count. Url keys come from every section; the site title key only from open Pending rows, the rows mergeRows can raise
// a reposts= note on. A title that sits in Skipped, Flagged or Processed and comes back under a new URL is a relisting
// and is queued, not swallowed. A row with no section (a test fixture) counts as Pending.
// Company plus title is compared here, before rows enter the queue, and not in daily-triage (RULING SHOULD-9).
export function splitNew(jobs, { seen, pipelineRows }) {
  const open = (r) => (r.section ?? 'Pending') === 'Pending' && !['x', '!'].includes(r.checkbox);
  const inPipeline = new Set(pipelineRows.flatMap((r) => [urlKey(r.url), open(r) ? siteTitleKey(r) : null]).filter(Boolean));
  const fresh = [];
  const repeats = [];
  const taken = new Set();
  for (const j of jobs) {
    const key = urlKey(j.url);
    const tk = siteTitleKey(j);
    if (!key || seen.has(key) || inPipeline.has(key) || taken.has(key)) continue;
    taken.add(key);
    if (tk && (inPipeline.has(tk) || taken.has(tk))) {
      repeats.push(j);
      continue;
    }
    if (tk) taken.add(tk);
    fresh.push(j);
  }
  return { fresh, repeats };
}

// Keeps postings neither seen by an earlier scan nor already in the pipeline by url key or company plus title (T13).
export const newRows = (jobs, opts) => splitNew(jobs, opts).fresh;

// Repost history of a row already in the queue, from every seen row: the distinct scan dates on which its company plus
// title appeared under another url key, and the title's earliest scan date (its own included). null when none.
export function queuedHistory(row, allSeen) {
  const tk = titleKey(row);
  if (!tk) return null;
  const own = urlKey(row.url);
  const same = allSeen.filter((r) => r.title_key === tk && isDay(r.first_seen));
  const dates = [...new Set(same.filter((r) => r.url_key !== own).map((r) => r.first_seen))].sort();
  if (!dates.length) return null;
  const all = [...dates, ...same.filter((r) => r.url_key === own).map((r) => r.first_seen), row.notes?.get('imported')].filter(isDay).sort();
  return { reposts: dates.length, titleSince: all[0] };
}

// Repost history per job from the seen rows. A repost is the same company plus title under another url key first seen on
// an earlier scan date, and it counts once per scan date: same-title openings in several cities seen in one scan
// (the first, seeding scan included) are one date, not reposts of each other. posted stays the job's own board date, else
// today (its first-seen date), so a new posting is never backdated; titleSince carries the title's earliest scan date.
export function withHistory(jobs, seenRows, today = '') {
  const byTitle = new Map();
  for (const r of seenRows) {
    if (!r.title_key) continue;
    const list = byTitle.get(r.title_key) ?? [];
    list.push(r);
    byTitle.set(r.title_key, list);
  }
  return jobs.map((j) => {
    const tk = titleKey(j);
    const earlier = (tk && byTitle.get(tk)?.filter((r) => r.url_key !== urlKey(j.url) && isDay(r.first_seen) && (!today || r.first_seen < today))) ?? [];
    const dates = [...new Set(earlier.map((r) => r.first_seen))].sort();
    // An undated posting stays undated: a scan date is not a posting date, and posted=today would score it as fresh.
    const posted = isDay(j.posted) ? j.posted : '';
    return { ...j, reposts: dates.length, posted, titleSince: dates[0] ?? '' };
  });
}

const cell = (s) => String(s ?? '').replace(/[|;\n]/g, ',').trim();
const historyNotes = (j) =>
  [j.posted && `posted=${j.posted}`, j.reposts > 0 && `reposts=${j.reposts}`, j.reposts > 0 && j.titleSince && `title_since=${j.titleSince}`, isDay(j.closes) && `closes=${j.closes}`, j.places && `places=${j.places}`, j.check === 'location' && 'check=location']
    .filter(Boolean)
    .map((n) => `; ${n}`)
    .join('');
// A LinkedIn card's own signals, read by the fast lane only; board rows never carry them.
const cardNotes = (j) => [j.postedAt && `posted_at=${j.postedAt}`, j.easyApply && 'easy_apply=1', j.reposted && 'li_reposted=1'].filter(Boolean).map((n) => `; ${n}`).join('');
export const rowLine = (j, today) => `- [ ] ${j.url} | ${cell(j.company)} | ${cell(j.title)} | ${cell(j.location) || 'unknown'} | note: src=${j.src ?? 'fresh-scan'}; imported=${today}${historyNotes(j)}${cardNotes(j)}`;

/** withPostedAt(jobs, now) -> the jobs with postedAt (ISO) from each card's age at the read time; a repost gets none. */
export const withPostedAt = (jobs, now) => jobs.map((j) => {
  const postedAt = j.reposted ? null : postedAtIso(j.ageMinutes, now);
  return postedAt ? { ...j, postedAt } : j;
});

const JOB_VIEW = /\/jobs\/view\/(?:[^/?#\s]*-)?(\d{6,})/;

const LINK_REF = /^\[\d+\]\s*(.*?)\s*(?:->\s*)?(https?:\/\/\S+)$/;
const VERIFIED = /\s+with verification$/i;
// Link refs can arrive with 60 characters of link text; a cut that ends on a space loses it to LINK_REF's trim.
const LINK_TEXT_CUT = 59;

// Classic search cards put the visible title, a hidden copy and a "with verification" badge in one anchor's innerText.
function cleanTitle(text) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim().replace(VERIFIED, '');
  const half = (t.length - 1) / 2;
  return Number.isInteger(half) && t[half] === ' ' && t.slice(0, half) === t.slice(half + 1) ? t.slice(0, half) : t;
}

const sane = (s) => Boolean(s) && s.length < 100 && !s.includes('://');

// Finds a card in the page text, searching only from `from` on: cards and their anchors come in the same order, so a
// cursor keeps two cards with one title (or one 60-character prefix) on their own lines. Link refs can cut link
// text to 60 characters, so a classic card's doubled title arrives cut inside the first copy, the hidden copy or the
// badge; the card's title line names it whole. The first line from the cursor on that equals the cleaned title, that
// starts with link text cut at the 60-character limit, or that the link text starts with at a word boundary is the
// card. A line that starts with uncut link text is never the card, so a header line ("Software engineering intern jobs
// in United States") is never the title of a short card ("Software engineering intern"). When the link text starts with
// the line, the rest of the link text must start the line's hidden copy and badge, so a short nav or location line
// ("Home", "Remote") is never the title of a card whose title merely begins with it. Badge lines are never a title. Returns the title, the
// company line after it (or '') and where the next card's search starts; with no match, the cleaned title, no company
// and the same cursor.
function cardFromText(pageLines, text, from) {
  const cleaned = cleanTitle(text);
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  const cutInCopy = (l) =>
    t.startsWith(l) && (t.length === l.length || (t[l.length] === ' ' && `${l} with verification`.toLowerCase().startsWith(t.slice(l.length + 1).toLowerCase())));
  const fits = (l) => l === cleaned || (l.length >= 3 && !VERIFIED.test(l) && (cutInCopy(l) || (t.length >= LINK_TEXT_CUT && l.startsWith(t))));
  let at = from;
  while (at < pageLines.length && !fits(pageLines[at])) at++;
  if (at >= pageLines.length) return { title: cleaned, company: '', next: from, at: -1 };
  const title = pageLines[at];
  const repeats = new Set([title.toLowerCase(), `${title} with verification`.toLowerCase()]);
  let i = at + 1;
  while (i < pageLines.length && (!pageLines[i] || repeats.has(pageLines[i].toLowerCase()))) i++;
  return sane(pageLines[i]) ? { title, company: pageLines[i], next: i + 1, at } : { title, company: '', next: i, at };
}

// A card's own lines run from after its company to the next card's title. The slice also stops at a blank line and
// after CARD_LINES lines, so the last card never reads the detail pane's "Reposted 17 minutes ago" as its own.
const CARD_LINES = 6;
function cardLines(pageLines, from, to) {
  const end = Math.min(to >= from ? to : pageLines.length, from + CARD_LINES);
  const out = [];
  for (let i = from; i < end && pageLines[i]; i++) out.push(pageLines[i]);
  return out;
}

// Job cards from a page read in frame text with link refs (lib/shared/page-capture.mjs readOutputFromCapture): a jobs/view link opens a card. A company link between a card's link and
// the next card's link is that card's own and names its employer. Otherwise the page text before the refs does, and a
// company link after the last card names it only when the page text gives none: those links belong to the selected
// card's detail pane, not to the last card. A trailing " logo" (image alt text) is dropped from a link's name. Only url,
// company and title are kept; a posting's own text is read later, for new rows only.
export function linkedinJobs(readOutput) {
  const jobs = [];
  const ids = new Set();
  const pageLines = [];
  for (const line of String(readOutput ?? '').split('\n')) {
    const m = LINK_REF.exec(line.trim());
    if (!m) {
      pageLines.push(line.trim());
      continue;
    }
    if (!m[1]) continue;
    const id = JOB_VIEW.exec(m[2])?.[1];
    if (id) {
      if (!ids.has(id)) jobs.push({ url: `https://www.linkedin.com/jobs/view/${id}/`, title: m[1], company: '', src: 'fresh-linkedin' });
      ids.add(id);
      continue;
    }
    const last = jobs[jobs.length - 1];
    if (last && !last.company && /linkedin\.com\/company\//.test(m[2])) last.company = m[1].replace(/\s+logo$/i, '');
  }
  let cursor = 0;
  const cards = jobs.map((j) => {
    const card = cardFromText(pageLines, j.title, cursor);
    cursor = card.next;
    return card;
  });
  return jobs.map((j, n) => {
    const card = cards[n];
    const own = n < jobs.length - 1 && j.company;
    // A card the page text cannot place gets no signals; a placed card reads only up to the next placed card's title.
    const nextAt = cards.slice(n + 1).find((c) => c.at >= 0)?.at ?? -1;
    const { ageMinutes, easyApply, reposted } = card.at < 0 ? {} : cardSignals(cardLines(pageLines, card.next, nextAt));
    const signals = { ...(ageMinutes !== null && ageMinutes !== undefined ? { ageMinutes } : {}), ...(easyApply ? { easyApply } : {}), ...(reposted ? { reposted } : {}) };
    return { ...j, title: card.title, company: own || card.company || j.company || 'unknown', ...signals };
  });
}

// hides(row) for the postings a scan read: true when one of them is the row's posting, or repeats its title on its site, and
// is in places the row's location cell leaves out. Such a posting is not queued again, so the row in the queue takes the mark.
function hiddenPlaces(jobs) {
  const keysOf = (r) => [urlKey(r.url), siteTitleKey(r)].filter(Boolean);
  const byKey = Map.groupBy(jobs.flatMap((job) => keysOf(job).map((key) => ({ key, job }))), (x) => x.key);
  return (row) => !row.notes.has('places') && keysOf(row).some((key) => (byKey.get(key) ?? []).some(({ job }) => hidesPlaces(job, row.location)));
}
const MARKED_SECTIONS = ['Pending', 'Flagged'];

// Adds the new rows to Pending, marks the Pending and Flagged rows hides() names places=partial and, for each title repeated in this scan, refreshes the reposts= and title_since= notes of
// that title's Pending row, the one that still reaches triage. Rows already triaged keep their verdict and notes.
async function mergeRows(dataDir, rows, today, { repeatTitles = new Set(), allSeen = [], hides = () => false } = {}) {
  const file = join(dataDir, 'pipeline.md');
  return withLock(file, () => {
    const doc = ensureSections(parsePipeline(existsSync(file) ? readFileSync(file, 'utf8') : SKELETON));
    const present = new Set(SECTIONS.flatMap((s) => sectionRows(doc, s).map(({ row }) => urlKey(row.url))));
    const fresh = rows.filter((r) => !present.has(urlKey(r.url)));
    const pending = getSection(doc, 'Pending');
    for (const { index, row } of sectionRows(doc, 'Pending')) {
      const hist = repeatTitles.has(siteTitleKey(row)) && queuedHistory(row, allSeen);
      if (!hist) continue;
      row.notes.set('reposts', String(hist.reposts));
      row.notes.set('title_since', hist.titleSince);
      pending.lines[index] = formatRow(row);
    }
    appendLines(doc, 'Pending', fresh.map((r) => rowLine(r, today)));
    for (const name of MARKED_SECTIONS) {
      for (const { index, row } of sectionRows(doc, name)) {
        if (!hides(row)) continue;
        row.notes.set('places', 'partial');
        getSection(doc, name).lines[index] = formatRow(row);
      }
    }
    writeAtomic(file, serializePipeline(doc));
    return fresh.length;
  });
}

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

// True inside budget.mjs's LinkedIn window, in the student's time zone.
function inLinkedinWindow(config, now) {
  const t = createClock({ timezone: config.timezone }).localTime(now);
  const mins = t.hour * 60 + t.minute;
  return mins >= toMinutes(CEILINGS.window_start.value) && mins < toMinutes(CEILINGS.window_end.value);
}

// Up to JITTER_MS of random wait, cut so the read stays inside the run's local clock hour with a minute to spare.
// budget.mjs allows one fresh read per clock hour and at least 50 minutes between reads, so hourly runs whose reads each
// stay in their own clock hour, at most 10 minutes late, are never refused for the jitter.
export function jitterRoom(config, now) {
  const t = createClock({ timezone: config.timezone }).localTime(now);
  const leftMs = (60 - t.minute) * 60000 - now.getUTCSeconds() * 1000 - now.getUTCMilliseconds() - 60000;
  return Math.max(0, Math.min(JITTER_MS, leftMs));
}

// Runs a pack script through the runner (stdout, or a throw like execFileSync); returns { ok, out, code }.
function packScript(paths, runner, script, args, timeout) {
  try {
    const out = runner(process.execPath, [join(paths.packRoot, 'scripts', script), ...args, '--root', paths.root, '--data-dir', paths.dataDir], { cwd: paths.root, ...(timeout ? { timeout } : {}) });
    return { ok: true, out: String(out ?? ''), code: 0 };
  } catch (err) {
    return { ok: false, out: String(err.stdout ?? err.message ?? ''), code: err.status ?? 1 };
  }
}

const firstLine = (res) => res.out.trim().split('\n')[0] || `exit ${res.code}`;

// One LinkedIn saved-search page, only when the schedule reaches Chrome and the budget allows the hourly read. The read is
// logged before it starts (budget.mjs log is a compare-and-set under the action-log lock), so a read that fails or
// times out still uses the hour. Returns the job cards read (empty when nothing was read) and whether a page was read.
export function readRotation(dataDir) {
  try {
    return JSON.parse(readFileSync(join(dataDir, ROTATION_FILE), 'utf8'));
  } catch {
    return {};
  }
}

// One search text at a fixed look-back, shaped like a pickSearch result: the saved searches' location and level, the
// window written into the URL's f_TPR.
export function explicitSearch({ config, keywords, windowS }) {
  const { location, level } = savedSearches({ config, archetypes: [] })[0];
  const [search] = normalizeSearches([keywords], { location, level });
  return { index: 0, search, windowS, url: linkedinSearchUrl({ ...search, windowS: HOUR_S }).replace(/f_TPR=r\d+/, `f_TPR=r${windowS}`) };
}

export const SESSION_LINKEDIN_LINE = 'LinkedIn reads in a session go through browser-queue.mjs begin and done';
export const READS_OFF_LINE = 'skipped: scheduled reads off; run my browser queue';
const FRESH_ID = 'linkedin-fresh';
const FRESH_SEARCH_URL = 'https://www.linkedin.com/jobs/search/';

// The LinkedIn read ingest lives in lib/linkedin-read.mjs, which imports this file, so it is loaded when first needed.
const linkedinRead = () => import('../lib/linkedin-read.mjs');

async function linkedinFresh({ paths, config, runner, notes, nowFn, sleep, force = false, rng = Math.random, linkedinGuard = null, explicit = null, probe, today, deps = {} }) {
  if (force) {
    notes.push(`fresh scan: ${SESSION_LINKEDIN_LINE}`);
    return { pages: 0, jobs: [] };
  }
  const gateOpen = readGateOpen(config, probe);
  // An explicit search (the backfill's) reads only through the open read gate, at any hour.
  if (explicit && !gateOpen) {
    notes.push(`fresh scan: LinkedIn search "${explicit.search.keywords}" ${READS_OFF_LINE}`);
    return { pages: 0, jobs: [] };
  }
  if (!explicit) {
    if (!inLinkedinWindow(config, nowFn())) return { pages: 0, jobs: [] };
    if (!gateOpen) {
      // Only once LinkedIn is in use (the acknowledgement): the queue then lists the read the schedule left.
      if (ackGiven(config.outreach?.linkedin_risk_ack)) {
        notes.push(`fresh scan: LinkedIn ${READS_OFF_LINE}`);
        await recordSkip(paths, { id: FRESH_ID, kind: 'read', url: FRESH_SEARCH_URL, reason: 'scheduled-reads-off', at: nowFn().toISOString() });
      }
      return { pages: 0, jobs: [] };
    }
    await sleep(Math.floor(rng() * jitterRoom(config, nowFn())));
    // The window is asked again after the wait: a check that lands at 22:00 would log a refusal for the whole day.
    if (!inLinkedinWindow(config, nowFn())) return { pages: 0, jobs: [] };
  }
  if (linkedinGuard) {
    const verdict = await linkedinGuard();
    if (!verdict?.ok) {
      notes.push(`fresh scan: LinkedIn read paused (${verdict?.reason ?? 'LinkedIn guard'})`);
      return { pages: 0, jobs: [] };
    }
  }
  // A signed-out pause lifts only after a signed-in read, and every LinkedIn read is refused while paused, so the hourly
  // run starts the guard's sign-in probe (one feed read at most every 30 minutes, only after the acknowledgement).
  if ((await currentMode(paths)).mode === 'paused') {
    const res = packScript(paths, runner, 'linkedin-guard.mjs', ['probe'], 120 * 1000);
    notes.push(`fresh scan: LinkedIn jobs were paused (signed out); sign-in probe: ${firstLine(res)}`);
  }
  for (const command of ['check', 'log']) {
    const res = packScript(paths, runner, 'budget.mjs', [command, 'linkedin.fresh_search', '--target', 'fresh-search']);
    if (!res.ok) {
      notes.push(`fresh scan: LinkedIn read not allowed (${firstLine(res)})`);
      return { pages: 0, jobs: [] };
    }
  }
  const { beginFresh, finishFresh } = await linkedinRead();
  // The logged read spends the hour whether or not the page loads, so beginFresh moves the rotation on with it; only a
  // page that loads moves the start of that search's next window. An explicit search leaves the rotation as it was.
  const at = nowFn();
  // A page that came back all new last hour is followed by its next page now, in place of the rotation's pick (the hour's
  // one read either way); the saved overflow is used once.
  const more = explicit ? null : overflowPick(readOverflow(paths.dataDir), at);
  if (!explicit) rmSync(join(paths.dataDir, OVERFLOW_FILE), { force: true });
  const pick = explicit ? { url: explicit.url, at: at.toISOString() } : more ?? beginFresh({ paths, config, now: at });
  const read = await (deps.readPage ?? readPage)({ paths, id: FRESH_ID, url: pick.url, today, say: () => {}, script: LINKEDIN_JOBS_CAPTURE_SCRIPT });
  if (!read?.ok) {
    await guardSkip({ paths, config, reason: read?.reason, url: pick.url, now: at, today });
    notes.push(`fresh scan: LinkedIn page not read (skipped: ${read?.reason ?? 'error'}; the browser queue lists it)`);
    return { pages: 0, jobs: [] };
  }
  const done = await finishFresh({ paths, config, output: read.output, pick, now: at, today });
  if (done.mode !== 'run') {
    notes.push(`fresh scan: LinkedIn showed a ${done.state} page; LinkedIn jobs are ${done.mode}`);
    return { pages: 1, jobs: [] };
  }
  if (explicit) notes.push(`fresh scan: LinkedIn search "${explicit.search.keywords}" read (past ${explicit.windowS >= LINKEDIN_WINDOWS.week ? 'week' : 'hour'})`);
  else if (pick.overflow) notes.push('fresh scan: LinkedIn read the next page of the last search (its first page was all new)');
  else notes.push(`fresh scan: LinkedIn search ${pick.index + 1} of ${pick.count} read ("${pick.search.keywords}", past ${Math.round(pick.windowS / 60)} min)`);
  notes.push(linkedinCardsLine(read.capture, done.read ?? 0));
  // Every card new: the page may have cut the look-back off, so the next hourly read takes the next page. Only after a
  // rotation pick, so one search never takes more than two hours in a row.
  if (!explicit && !pick.overflow && pageOverflowed({ read: done.read ?? 0, added: done.added ?? 0 })) {
    writeAtomic(join(paths.dataDir, OVERFLOW_FILE), `${JSON.stringify({ url: pick.url, windowS: pick.windowS ?? null, at: at.toISOString() })}\n`);
    notes.push('fresh scan: every LinkedIn card was new; the next hourly read takes the next page of this search');
  }
  return { pages: 1, jobs: [], read: done.read ?? 0, added: done.added ?? 0 };
}

// ---- LinkedIn last-24-hours catch-up. Once a local day, inside the LinkedIn window, each saved search is read once
// looking back a full day, so a search the hourly rotation reaches only every few hours still finds every posting of
// the last day. Each page spends one linkedin.fast_lane_read (budget.mjs: six a day, 90 s apart) and the searches read
// are kept in data/fast-lane-catchup.json, so no search is read twice in a day.
export const FAST_LANE_ID = 'linkedin-fast-lane';
export const FAST_LANE_STATE_FILE = 'fast-lane-catchup.json';
const unreadNames = (searches) => searches.map((x) => `"${x.keywords}"`).join(', ');

function warnedToday(paths, today) {
  const file = join(paths.dataDir, 'action-log.tsv');
  if (!existsSync(file)) return false;
  return readFileSync(file, 'utf8').split('\n').some((l) => {
    const c = l.split('\t');
    return c[1] === today && c[3] === 'linkedin.warning';
  });
}

/**
 * fastLaneCatchUp -> { pages, added, read, due }: reads each saved search not yet read today with a 24-hour window.
 * Every stop writes exactly one note naming its reason and the searches left unread today. deps: readPage,
 * applySessionActive (() => boolean; the pack keeps no apply-session lock, so it defaults to false).
 */
export async function fastLaneCatchUp({ paths, config, runner, notes, nowFn = () => new Date(), sleep, today, linkedinGuard = null, probe, deps = {} }) {
  const none = { pages: 0, added: 0, read: 0 };
  const stop = (why, left) => {
    notes.push(`fast lane: ${why}${left.length ? `; not read today: ${unreadNames(left)}` : ''}`);
    return { ...none, due: left.length };
  };
  const { beginFastLane, fastLaneDue, finishFastLane } = await linkedinRead();
  let due = fastLaneDue({ paths, config, today });
  if (!fastLaneSettings(config.fast_lane).enabled) return stop('off', due);
  if (!readGateOpen(config, probe)) {
    if (ackGiven(config.outreach?.linkedin_risk_ack)) {
      await recordSkip(paths, { id: FAST_LANE_ID, kind: 'read', url: FRESH_SEARCH_URL, reason: 'scheduled-reads-off', at: nowFn().toISOString() });
    }
    return stop(READS_OFF_LINE, due);
  }
  if (!ackGiven(config.outreach?.linkedin_risk_ack)) return stop('LinkedIn risk notice not acknowledged', due);
  if ((deps.applySessionActive ?? (() => false))()) return stop('skipped: apply session active', due);
  if (!inLinkedinWindow(config, nowFn())) return stop('outside the LinkedIn window of 08:00 to 22:00', due);
  if (linkedinGuard) {
    const verdict = await linkedinGuard();
    if (!verdict?.ok) return stop(`LinkedIn read paused (${verdict?.reason ?? 'LinkedIn guard'})`, due);
  }
  // The hourly read owns the sign-in probe; the catch-up only waits for it.
  if ((await currentMode(paths)).mode === 'paused') return stop('LinkedIn jobs are paused (signed out)', due);
  if (warnedToday(paths, today)) return stop('LinkedIn warning logged today', due);
  if (!due.length) {
    notes.push('fast lane: every saved search read today');
    return { ...none, due: 0 };
  }
  const out = { ...none };
  while (due.length) {
    if (out.pages) {
      await sleep(effectiveLimits(config).values.fast_lane_read_gap_s * 1000);
      if (!inLinkedinWindow(config, nowFn())) return { ...stop('outside the LinkedIn window of 08:00 to 22:00', due), pages: out.pages, added: out.added, read: out.read };
    }
    for (const command of ['check', 'log']) {
      const budgetRun = () => packScript(paths, runner, 'budget.mjs', [command, 'linkedin.fast_lane_read', '--target', 'fast-lane']);
      let res = budgetRun();
      // A wait (exit 4) that ends within fast_lane_read_gap_s plus a small margin is slept out and checked again, up to
      // CATCH_UP_MAX_WAITS times in a row: right after the hourly read the fast-lane gap and then that read's LinkedIn
      // gap can each answer a wait. A refusal or a longer wait stops the catch-up.
      for (let waits = 0; waits < CATCH_UP_MAX_WAITS && !res.ok && res.code === 4; waits += 1) {
        const waitMs = catchUpWaitMs(res.out, nowFn(), effectiveLimits(config).values.fast_lane_read_gap_s);
        if (waitMs === null) break;
        await sleep(waitMs);
        if (!inLinkedinWindow(config, nowFn())) return { ...stop('outside the LinkedIn window of 08:00 to 22:00', due), pages: out.pages, added: out.added, read: out.read };
        res = budgetRun();
      }
      if (!res.ok) return { ...stop(`LinkedIn read not allowed (${firstLine(res)})`, due), pages: out.pages, added: out.added, read: out.read };
    }
    const at = nowFn();
    const pick = beginFastLane({ paths, config, now: at, today });
    let read;
    try {
      read = await (deps.readPage ?? readPage)({ paths, id: FAST_LANE_ID, url: pick.url, today, say: () => {}, script: LINKEDIN_JOBS_CAPTURE_SCRIPT });
    } catch (err) {
      read = { ok: false, reason: String(err?.message ?? err).split('\n')[0] };
    }
    if (!read?.ok || !String(read.output ?? '').trim()) {
      if (read?.ok === false) await guardSkip({ paths, config, reason: read?.reason, url: pick.url, now: at, today });
      return { ...stop(`LinkedIn page not read (${read?.ok ? 'empty page' : read?.reason ?? 'error'})`, due), pages: out.pages, added: out.added, read: out.read };
    }
    const done = await finishFastLane({ paths, config, output: read.output, pick, now: at, today });
    out.pages += 1;
    if (done.mode !== 'run') return { ...stop(`LinkedIn showed a ${done.state} page; LinkedIn jobs are ${done.mode}`, due), pages: out.pages, added: out.added, read: out.read };
    out.read += done.read ?? 0;
    out.added += done.added ?? 0;
    notes.push(`fast lane: LinkedIn search "${pick.search.keywords}" read (past 24 hours): ${done.read ?? 0} card(s), ${done.added ?? 0} new`);
    due = fastLaneDue({ paths, config, today });
  }
  return { ...out, due: 0 };
}

/**
 * linkedinCardsLine(capture, parsed) -> the per-read card count line: the job cards the page linked after the capture
 * script scrolled the results list (capture.cards, capture.scrolls), and the jobs parsed from it.
 */
export function linkedinCardsLine(capture, parsed) {
  const cards = Number.isInteger(capture?.cards) ? capture.cards : null;
  return `fresh scan: LinkedIn read ${cards === null ? 'an unknown number of' : cards} job cards${Number.isInteger(capture?.scrolls) ? ` after ${capture.scrolls} scroll(s)` : ''}, ${parsed} parsed`;
}

// Postings neither seen by an earlier scan nor in the pipeline; T13 off keeps the seen-file check only.
function freshOf(jobs, { seen, pipelineRows }) {
  return isOn('T13') ? splitNew(jobs, { seen, pipelineRows }) : { fresh: jobs.filter((j) => !seen.has(urlKey(j.url))), repeats: [] };
}

function readPipelineRows(dataDir) {
  const file = join(dataDir, 'pipeline.md');
  if (!existsSync(file)) return [];
  const doc = parsePipeline(readFileSync(file, 'utf8'));
  return SECTIONS.flatMap((s) => sectionRows(doc, s).map(({ row }) => ({ ...row, section: s })));
}

function boardKey(b) {
  return `${b.kind}:${b.slug}`;
}

// Board rows tagged with their board key, and the keys of the boards no seen row names yet (their first scan).
async function readBoards(boards, fetchFn, notes, { seenBoards, today }) {
  const jobs = [];
  const firstBoards = new Set();
  let boardFailures = 0;
  for (const b of boards) {
    try {
      const rows = (await readBoard(b, fetchFn, { today })).map((j) => ({ ...j, board: boardKey(b) }));
      jobs.push(...rows);
      if (!seenBoards.has(boardKey(b))) firstBoards.add(boardKey(b));
    } catch (err) {
      boardFailures += 1;
      notes.push(`fresh scan: ${b.company} board failed (${String(err.message).split('\n')[0]}); the other boards still scanned`);
    }
  }
  return { jobs, firstBoards, boardFailures };
}

// On the first scan of a board only its newest `firstMax` postings that passed the filters go on; the rest come back in
// `seedOnly`, to be marked seen without entering the queue. It runs after the filters, so the newest matching postings
// are kept even when newer off-filter postings fill the board.
export function firstScanSplit(jobs, { firstBoards, firstMax }) {
  const keep = [];
  const byBoard = new Map();
  for (const j of jobs) {
    if (!firstBoards.has(j.board)) keep.push(j);
    else byBoard.set(j.board, [...(byBoard.get(j.board) ?? []), j]);
  }
  const seedOnly = [];
  for (const rows of byBoard.values()) {
    const newest = rows.length <= firstMax ? rows : [...rows].sort((x, y) => String(y.posted ?? '').localeCompare(String(x.posted ?? '')));
    keep.push(...newest.slice(0, firstMax));
    seedOnly.push(...newest.slice(firstMax));
  }
  return { keep, seedOnly };
}

const FRESH_TITLE_RULE = 'fresh-title';
const PREFILTER_LINE = /^TRIAGE: FAIL \| (\S+) \| [^|]*\| Title pre-filter: (.+)$/;

// portals.yml title_filter as case-insensitive substrings, any positive term required when there are any, and no negative
// term. Used only when upstream exposes no buildTitleFilter, the older reading of the filter.
export function portalsTitleReason(title, titleFilter) {
  const t = String(title ?? '').toLowerCase();
  const terms = (list) => (Array.isArray(list) ? list : []).map((x) => String(x).toLowerCase()).filter(Boolean);
  const positive = terms(titleFilter?.positive);
  const negative = terms(titleFilter?.negative).find((n) => t.includes(n));
  if (negative) return `portals title_filter negative term "${negative}"`;
  if (positive.length && !positive.some((p) => t.includes(p))) return 'portals title_filter: no positive term';
  return null;
}

// Splits jobs into kept and dropped by the free title rules: prefilter.mjs's own rules (the merged preset title_rules,
// early-career pattern, seniority and cycle checks) run over the jobs as if they were Pending rows, then the portals
// title_filter. Dropped entries are { row, rule, reason } for the drop log.
export function titleSplit(jobs, { merged, config, cycle, titleFilter }) {
  const text = ['# Pipeline', '', '## Pending', ...jobs.map((j, i) => `- [ ] ${j.url}#fresh-${i} | ${cell(j.company)} | ${cell(j.title)} | ${cell(j.location) || 'unknown'}`), ''].join('\n');
  const failed = new Map();
  for (const line of prefilter({ pipelineText: text, preset: merged, config, cycle })) {
    const m = PREFILTER_LINE.exec(line);
    const at = m && /#fresh-(\d+)$/.exec(m[1]);
    // Same-job-id and already-applied checks are about the queue, not the title; the merged rows still get them.
    if (at && !/^(duplicate of|already applied)/.test(m[2])) failed.set(Number(at[1]), `title pre-filter: ${m[2].replace(/ \(.*$/, '')}`);
  }
  const kept = [];
  const dropped = [];
  jobs.forEach((j, i) => {
    const reason = failed.get(i) ?? portalsTitleReason(j.title, titleFilter);
    if (reason) dropped.push({ row: j, rule: FRESH_TITLE_RULE, reason });
    else kept.push(j);
  });
  return { kept, dropped };
}

const FILTER_NAMES = Object.freeze({ location_filter: 'buildLocationFilter', max_posting_age_days: 'buildPostingAgeFilter' });
const FILTER_MARK = 'FRESH-FILTER ';
// Runs in a child process with cwd at the upstream root: upstream is reached only through child processes, so a scan.mjs
// that fails to load, or lacks an export, costs that filter and never the scan. argv is cut to [node] before the import,
// so scan.mjs's own main guard sees no script argument and does not run a scan. The title_filter is read by upstream's
// buildTitleFilter (a scan.mjs export, else title-keywords.mjs beside it); with neither, titleOk is false and the caller
// falls back to plain substrings. Each side is built alone so a drop can say whether a negative term matched.
export const FILTER_SCRIPT = [
  "import { readFileSync } from 'node:fs';",
  'const [scanUrl, inputFile] = process.argv.slice(1);',
  'process.argv.length = 1;',
  "const input = JSON.parse(readFileSync(inputFile, 'utf8'));",
  'let m = {};',
  'try { m = await import(scanUrl); } catch { m = {}; }',
  'let build = m.buildTitleFilter;',
  "if (typeof build !== 'function') { try { build = (await import(new URL('./title-keywords.mjs', scanUrl).href)).buildTitleFilter; } catch { build = null; } }",
  "const tf = input.title_filter && typeof build === 'function' ? { neg: build({ negative: input.title_filter.negative }), pos: build({ positive: input.title_filter.positive }) } : null;",
  'const missing = [];',
  "const loc = input.location_filter === undefined ? null : typeof m.buildLocationFilter === 'function' ? m.buildLocationFilter(input.location_filter) : (missing.push('location_filter'), null);",
  "const age = input.max_posting_age_days === undefined ? null : typeof m.buildPostingAgeFilter === 'function' ? m.buildPostingAgeFilter(input.max_posting_age_days, input.now) : (missing.push('max_posting_age_days'), null);",
  // The row goes in as the offer too, as upstream's scan passes the job, so workplace_policy reads the same fields.
  "const why = input.rows.map((r) => (tf && !tf.neg(r.title) ? 'title-negative' : tf && !tf.pos(r.title) ? 'title-positive' : loc && !r.skipLocation && !loc(r.location, r.url, r.title, r) ? 'location' : age && !age(r.postedMs ?? undefined) ? 'age' : null));",
  `process.stdout.write('${FILTER_MARK}' + JSON.stringify({ why, missing, titleOk: Boolean(tf) }) + '\\n');`,
].join('\n');

// The portals title_filter, location_filter and max_posting_age_days applied through upstream scan.mjs. A row marked check=location
// (Workday's "N Locations") skips the location test: its place is one city from the URL path, not its real list. Returns { kept, filtered,
// dropped ({ row, rule, reason } for the drop log), missing, titleOk } where missing names each configured location or
// age filter that could not be loaded (rows then pass it) and titleOk says upstream applied the title_filter.
export function upstreamFilter(jobs, { root, portalsDoc, runner, today }) {
  const config = {};
  if (portalsDoc?.title_filter) config.title_filter = portalsDoc.title_filter;
  if (portalsDoc?.location_filter) config.location_filter = portalsDoc.location_filter;
  if (portalsDoc?.max_posting_age_days !== undefined) config.max_posting_age_days = portalsDoc.max_posting_age_days;
  const filterKeys = Object.keys(config).filter((k) => k !== 'title_filter');
  if (!jobs.length || !Object.keys(config).length) return { kept: jobs, filtered: [], dropped: [], missing: [], titleOk: false };
  const scanFile = join(root, 'scan.mjs');
  if (!existsSync(scanFile)) return { kept: jobs, filtered: [], dropped: [], missing: filterKeys, titleOk: false };
  const now = Date.parse(`${today}T23:59:59Z`);
  const rows = jobs.map((j) => ({ location: j.location ?? '', url: j.url, title: j.title, postedMs: isDay(j.posted) ? Date.parse(`${j.posted}T12:00:00Z`) : null, skipLocation: j.check === 'location' }));
  let out;
  try {
    out = withTempDir('fresh-filter-', (dir) => {
      const input = join(dir, 'input.json');
      writeFileSync(input, JSON.stringify({ ...config, now, rows }));
      return String(runner(process.execPath, ['--input-type=module', '-e', FILTER_SCRIPT, pathToFileURL(scanFile).href, input], { cwd: root, timeout: 120000, maxBuffer: 16 * 1024 * 1024 }) ?? '');
    });
  } catch {
    return { kept: jobs, filtered: [], dropped: [], missing: filterKeys, titleOk: false };
  }
  const line = out.split('\n').filter((l) => l.startsWith(FILTER_MARK)).pop();
  let res;
  try {
    res = JSON.parse(line.slice(FILTER_MARK.length));
  } catch {
    return { kept: jobs, filtered: [], dropped: [], missing: filterKeys, titleOk: false };
  }
  if (!Array.isArray(res?.why) || res.why.length !== jobs.length) return { kept: jobs, filtered: [], dropped: [], missing: filterKeys, titleOk: false };
  const filtered = jobs.filter((_, i) => res.why[i]);
  const because = {
    'title-negative': () => ({ rule: FRESH_TITLE_RULE, reason: 'portals title_filter: a negative term matched' }),
    'title-positive': () => ({ rule: FRESH_TITLE_RULE, reason: 'portals title_filter: no positive term' }),
    location: (row) => ({ rule: 'fresh-location', reason: `location "${row.location ?? ''}" outside location_filter` }),
    age: (row) => ({ rule: 'fresh-age', reason: `posted ${row.posted} is older than max_posting_age_days ${config.max_posting_age_days}` }),
  };
  const dropped = jobs.flatMap((row, i) => (because[res.why[i]] ? [{ row, ...because[res.why[i]](row) }] : []));
  return { kept: jobs.filter((_, i) => !res.why[i]), filtered, dropped, missing: Array.isArray(res.missing) ? res.missing : [], titleOk: res.titleOk === true };
}

// Upstream reads short terms as words ("rn" never matches inside "Intern"); the substring fallback does not, so say so.
const TITLE_FALLBACK_NOTE = 'fresh scan: title_filter read as plain substrings (upstream scan.mjs has no buildTitleFilter); update career-ops for word-anchored terms';
const missingFilterNote = (name) => `fresh scan: ${name} not applied (upstream scan.mjs has no ${FILTER_NAMES[name]}); rows were staged without it`;

// Appends the scan's lines to data/digest/fresh-<today>.md, a file of its own so the daily digest never erases them.
export function appendFreshDigest({ dataDir, today, lines }) {
  const file = join(dataDir, 'digest', `fresh-${today}.md`);
  mkdirSync(join(dataDir, 'digest'), { recursive: true });
  const top = existsSync(file) ? '' : `# Fresh scan ${today}\n\n`;
  appendFileSync(file, `${top}${lines.map((l) => `- ${l}`).join('\n')}\n`);
}

const seenRow = (j, today) => ({ url_key: urlKey(j.url), first_seen: today, title_key: titleKey(j) ?? '', board: j.board ?? LINKEDIN_BOARD });

// The free title and row rules of prefilter.mjs, run in this process on the merged pipeline; failed rows move to
// Skipped through apply-triage's own writer under the pipeline lock. Returns how many rows failed.
async function runPrefilter(paths, config, today) {
  const read = (name) => (existsSync(join(paths.dataDir, name)) ? readFileSync(join(paths.dataDir, name), 'utf8') : '');
  const lines = prefilter({
    pipelineText: read('pipeline.md'),
    applicationsText: read('applications.md'),
    preset: loadMerged(config.presets ?? [], { root: paths.root }),
    config,
    cycle: readCycle(join(paths.dataDir, 'student-cycle.json')),
  });
  if (!lines.length) return 0;
  await applyTriageFile({ pipelineFile: join(paths.dataDir, 'pipeline.md'), verdicts: parseResults(lines.join('\n')), today });
  return lines.length;
}

// The new postings among jobs go into Pending (with their repost history), every posting read is marked seen, and the
// free rules run on what was added. The fresh scan and a LinkedIn page read in a session (lib/linkedin-read.mjs) both
// end here, so a job card is queued the same way whichever read found it. Returns { fresh, seed, added, failed }.
// Postings a filter kept out never get here, so they are read and judged again on the next scan: a widened filter, a
// changed preset or the next cycle brings them back. read is every posting the scan read, those included: a row already in the
// queue is marked when its posting is in more places than the row shows.
export async function ingestJobs({ paths, config, today, jobs: all, seedOnly = [], seenRows: given = null, read = all }) {
  const seenFile = join(paths.dataDir, SEEN_FILE);
  const seenRows = given ?? (await readTsv(seenFile)).rows;
  const seen = new Set(seenRows.map((r) => r.url_key));
  // data/blacklist.md companies (by name, or by board domain) never reach Pending from the hourly scan either, as
  // merge-post.mjs drops them from the staged rows. They are not marked seen, so taking a company off the list lets its
  // postings in on the next run.
  const blacklistFile = join(paths.dataDir, 'blacklist.md');
  const jobs = notBlacklisted(all, existsSync(blacklistFile) ? readFileSync(blacklistFile, 'utf8') : '');
  const pipelineRows = readPipelineRows(paths.dataDir);
  const split = freshOf(jobs, { seen, pipelineRows });
  const hides = hiddenPlaces(read);
  const fresh = withHistory(split.fresh, seenRows, today);
  const seed = seedOnly.filter((j) => !seen.has(urlKey(j.url)));
  const newSeen = [...fresh, ...split.repeats, ...seed].map((j) => seenRow(j, today));
  const repeatTitles = new Set(split.repeats.map(siteTitleKey).filter(Boolean));
  const toMark = pipelineRows.some((row) => MARKED_SECTIONS.includes(row.section) && hides(row));
  const added = fresh.length || repeatTitles.size || toMark ? await mergeRows(paths.dataDir, fresh, today, { repeatTitles, allSeen: [...seenRows, ...newSeen], hides }) : 0;
  await appendTsv(seenFile, SEEN_HEADER, newSeen);
  const failed = added ? await runPrefilter(paths, config, today) : 0;
  return { fresh, seed, added, failed, blacklisted: all.length - jobs.length };
}

/** notBlacklisted(jobs, blacklistText) -> the jobs whose company and posting host no data/blacklist.md row names. */
export function notBlacklisted(jobs, blacklistText) {
  if (!String(blacklistText ?? '').trim()) return jobs;
  const byName = blacklistMatcher(blacklistText);
  const byDomain = blacklistDomainMatcher(blacklistText);
  return jobs.filter((j) => !byName(j.company) && !byDomain(j.url));
}

// The board postings not seen before, run through the title rules, then the upstream location and age filters. Every
// drop is logged for the filter report (fresh-title, fresh-location, fresh-age). Dropped rows are read again every
// hour, so each url and rule is logged once a day; the weekly report counts a url once per rule anyway. Returns
// { jobs (kept, plus every posting seen before, which ingestJobs skips), titles, places }.
async function filterJobs({ paths, config, today, portalsDoc, runner, notes, jobs, seen }) {
  const unseen = jobs.filter((j) => !seen.has(urlKey(j.url)));
  const known = jobs.filter((j) => seen.has(urlKey(j.url)));
  const merged = loadMerged(config.presets ?? [], { root: paths.root });
  const titles = titleSplit(unseen, { merged, config, cycle: readCycle(join(paths.dataDir, 'student-cycle.json')) });
  const places = upstreamFilter(titles.kept, { root: paths.root, portalsDoc, runner, today });
  // An upstream without buildTitleFilter: the title_filter is read as plain substrings, as before.
  const fallback = places.titleOk ? [] : places.kept.flatMap((row) => {
    const reason = portalsTitleReason(row.title, portalsDoc?.title_filter);
    return reason ? [{ row, rule: FRESH_TITLE_RULE, reason }] : [];
  });
  const kept = places.kept.filter((row) => !fallback.some((d) => d.row === row));
  const titleDrops = [...titles.dropped, ...fallback, ...places.dropped.filter((d) => d.rule === FRESH_TITLE_RULE)];
  const placeDrops = places.dropped.filter((d) => d.rule !== FRESH_TITLE_RULE);
  const loggedToday = new Set((await readDrops(paths.dataDir)).filter((r) => r.date === today).map((r) => `${r.rule}\t${r.url}`));
  await appendDrops(paths.dataDir, today, [...titleDrops, ...placeDrops].filter((d) => !loggedToday.has(`${d.rule}\t${d.row.url}`)));
  notes.push(...places.missing.map(missingFilterNote));
  const tf = portalsDoc?.title_filter;
  if (!places.titleOk && titles.kept.length && [tf?.positive, tf?.negative].some((l) => Array.isArray(l) && l.length)) notes.push(TITLE_FALLBACK_NOTE);
  return { jobs: [...known, ...kept], titles: titleDrops.length, places: placeDrops.length };
}

/**
 * deps: fetchFn (fetch-shaped), robots ({ check }), sleep, runner (child processes), now, rng, linkedinGuard (async () => { ok, reason }),
 * probe (the read-probe record), readPage (the read runner stand-in).
 * firstScan replaces fresh_first_scan; linkedinSearch { keywords, windowS } reads that search in place of the rotation's.
 * Returns { added, failed (rows that failed the free rules), boardFailures, linkedinPages, linkedinNew, notes }.
 */
export async function freshScan({ paths, today, deps = {}, linkedinOnly = false, firstScan = null, linkedinSearch = null }) {
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const runner = deps.runner ?? runText;
  const fetchFn = politeFetch({
    ...(deps.fetchFn ? { fetch: deps.fetchFn } : {}),
    ...(deps.robots ? { checker: deps.robots } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    gapMs: effectiveLimits(config).values.request_gap_ms,
    timeoutMs: BOARD_TIMEOUT_MS,
  });
  const portalsText = existsSync(paths.portalsFile) ? readFileSync(paths.portalsFile, 'utf8') : '';
  const portalsDoc = portalsText.trim() ? yaml.load(portalsText) : {};
  const scanned = linkedinOnly ? { boards: [], unsupported: [] } : boardScan(portalsText);
  const rotationFile = join(paths.dataDir, BOARD_ROTATION_FILE);
  const pick = pickBoards(scanned.boards, { next: readJsonFile(rotationFile).next ?? null, cap: multiPageCap(config) });
  const boards = pick.boards;
  const notes = [];
  // Named once a day, on the day's first run, so an hourly digest does not repeat the same list 24 times.
  if (scanned.unsupported.length && !existsSync(join(paths.dataDir, 'digest', `fresh-${today}.md`))) {
    notes.push(`fresh scan: ${scanned.unsupported.length} board(s) have no hourly reader (${scanned.unsupported.join(', ')}); the daily scan still reads them`);
  }
  if (pick.read < pick.multi) {
    notes.push(`fresh scan: read ${pick.read} of ${pick.multi} Workday and SmartRecruiters boards; the next run starts at ${pick.next}`);
    writeAtomic(rotationFile, `${JSON.stringify({ next: pick.next })}\n`);
  }
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const seenFile = join(paths.dataDir, SEEN_FILE);
  const seenRows = (await readTsv(seenFile)).rows;
  const seenBoards = new Set(seenRows.map((r) => r.board).filter(Boolean));
  const read = await readBoards(boards, fetchFn, notes, { seenBoards, today });
  const { boardFailures } = read;
  const filtered = await filterJobs({ paths, config, today, portalsDoc, runner, notes, jobs: read.jobs, seen: new Set(seenRows.map((r) => r.url_key)) });
  const { keep: jobs, seedOnly } = firstScanSplit(filtered.jobs, { firstBoards: read.firstBoards, firstMax: firstScan ?? config.fresh_first_scan ?? 25 });
  const probe = deps.probe !== undefined ? deps.probe : readProbeRecord(paths);
  const linkedin = await linkedinFresh({ paths, config, runner, notes, sleep, rng: deps.rng, nowFn: deps.now ?? (() => new Date()), force: linkedinOnly, linkedinGuard: deps.linkedinGuard ?? null, explicit: linkedinSearch ? explicitSearch({ config, ...linkedinSearch }) : null, probe, today, deps });
  // finishFresh already queued the LinkedIn cards and appended them to the seen file, so the boards re-read it.
  const { seed, added: boardAdded, failed } = await ingestJobs({ paths, config, today, jobs, seedOnly, seenRows: linkedin.pages ? null : seenRows, read: read.jobs });
  const newLinkedin = linkedin.added ?? 0;
  const github = linkedinOnly ? { added: 0, failed: 0 } : await githubHourly({ paths, config, today, runner, notes });
  const added = boardAdded + newLinkedin + github.added;
  const linkedinLine = linkedin.pages && linkedin.read !== undefined ? [`fresh LinkedIn page: ${linkedin.read} job card(s) read, ${newLinkedin} new row(s) in Pending noted src=fresh-linkedin`] : [];
  const summary = `fresh scan: ${boards.length} board(s), ${added} new row(s), ${failed + github.failed} failed the free rules${filtered.titles ? `, ${filtered.titles} dropped by the title rules` : ''}${filtered.places ? `, ${filtered.places} outside location_filter or max_posting_age_days` : ''}${seed.length ? `, ${seed.length} older posting(s) marked seen on a first scan` : ''}`;
  appendFreshDigest({ dataDir: paths.dataDir, today, lines: [summary, ...linkedinLine, ...notes] });
  await appendLedger(paths.dataDir, [zeroRow({ date: today, step: 'fresh-scan', feature: 'U1', rows: boards.length }), zeroRow({ date: today, step: 'fresh-linkedin', feature: 'M12', rows: linkedin.pages })]);
  return { added, failed, boards: boards.length, boardFailures, linkedinPages: linkedin.pages, linkedinNew: newLinkedin, notes };
}

// The GitHub new-grad and intern lists, read every hour as well as in the daily run: the github-lists hook asks for each
// list fully read earlier today with a conditional GET (If-None-Match / If-Modified-Since), so an unchanged list costs a
// 304 and no parse, then merge-post moves the rows it staged into Pending and the free rules run on them. Only once the
// list registry exists (setup wrote data/student-github-sources.json). { added, failed }; a failure is a note.
export const GITHUB_HOURLY_TIMEOUT_MS = 60 * 1000;
// merge-post may spend EXPAND_BUDGET_MS (120 s) expanding short links before it merges; the hourly run gives it a short
// expansion budget and a kill timeout above that budget plus one request's own wait (robots read, polite gap, 15 s fetch
// timeout), the 8 s lock wait and the merge, so the staged GitHub rows merge this hour. Links left over wait for the next
// merge (the daily run's has the full budget).
export const GITHUB_HOURLY_EXPAND_BUDGET_MS = 10 * 1000;
export const GITHUB_HOURLY_MERGE_TIMEOUT_MS = 90 * 1000;
export async function githubHourly({ paths, config, today, runner, notes }) {
  const none = { added: 0, failed: 0 };
  if (!existsSync(join(paths.dataDir, 'student-github-sources.json'))) return none;
  try {
    const env = { ...process.env, STUDENT_TODAY: today, STUDENT_PACK_ROOT: paths.packRoot };
    runner(process.execPath, [join(paths.root, 'plugins.mjs'), 'run', 'github-lists'], { cwd: paths.root, env, timeout: GITHUB_HOURLY_TIMEOUT_MS });
  } catch (err) {
    notes.push(`fresh scan: GitHub lists not read this hour (${String(err?.message ?? err).split('\n')[0]})`);
    return none;
  }
  const merged = packScript(paths, runner, 'merge-post.mjs', ['--today', today, '--expand-budget-ms', String(GITHUB_HOURLY_EXPAND_BUDGET_MS)], GITHUB_HOURLY_MERGE_TIMEOUT_MS);
  if (!merged.ok) {
    notes.push(`fresh scan: GitHub list rows not merged this hour (${firstLine(merged)})`);
    return none;
  }
  let stats = {};
  try {
    stats = JSON.parse(merged.out.trim().split('\n')[0] || '{}');
  } catch {
    stats = {};
  }
  const added = Number(stats.added) || 0;
  const failed = added ? await runPrefilter(paths, config, today) : 0;
  if (added) notes.push(`fresh scan: GitHub lists (hourly, conditional GET): ${added} new row(s) in Pending`);
  return { added, failed };
}

// True when the scan tried at least one board, every one failed, and no LinkedIn page was read either (the personal
// scheduled.mjs allBoardsFailed).
export const allBoardsFailed = (res) => Number(res?.boards) > 0 && Number(res?.boardFailures) >= Number(res.boards) && !Number(res?.linkedinPages);
// The lines scheduled.mjs --fresh reads from this child's output to record the hourly run as failed: the scan returns
// normally when every board fetch failed, and main() catches a throw, so the exit code alone reads an outage as ok.
export const FRESH_ALL_FAILED_LINE = 'fresh-scan: every board failed';
export const FRESH_STOPPED_LINE = 'fresh-scan: stopped';

// The --fast-lane run: the catch-up alone, its notes in the fresh digest, and the 'fresh-scan: N new row(s)' line
// scheduled.mjs reads.
export async function fastLaneRun({ paths, today, deps = {} }) {
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const notes = [];
  const probe = deps.probe !== undefined ? deps.probe : readProbeRecord(paths);
  const res = await fastLaneCatchUp({ paths, config, runner: deps.runner ?? runText, notes, nowFn: deps.now ?? (() => new Date()), sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), today, linkedinGuard: deps.linkedinGuard ?? null, probe, deps });
  appendFreshDigest({ dataDir: paths.dataDir, today, lines: notes });
  await appendLedger(paths.dataDir, [zeroRow({ date: today, step: 'fast-lane', feature: 'M12', rows: res.pages })]);
  return { ...res, notes };
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: { 'log-file': 'string', linkedin: 'boolean', 'first-scan': 'int', 'linkedin-window': 'string', search: 'string', 'fast-lane': 'boolean' } });
  if (flags.firstScan !== undefined && !(Number.isInteger(flags.firstScan) && flags.firstScan > 0)) throw new UsageError('--first-scan expects a positive whole number');
  if ((flags.linkedinWindow === undefined) !== (flags.search === undefined)) throw new UsageError('--linkedin-window and --search go together');
  if (flags.linkedinWindow !== undefined && !LINKEDIN_WINDOWS[flags.linkedinWindow]) throw new UsageError('--linkedin-window expects hour, day or week');
  if (flags.search !== undefined && !String(flags.search).trim()) throw new UsageError('--search expects the search words');
  const linkedinSearch = flags.search === undefined ? null : { keywords: String(flags.search).trim(), windowS: LINKEDIN_WINDOWS[flags.linkedinWindow] };
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
  const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
  if (flags.fastLane) {
    try {
      const res = await fastLaneRun({ paths, today });
      console.log(`fresh-scan: ${res.added} new row(s)`);
      for (const note of res.notes) console.log(note);
    } catch (err) {
      console.log(`${FRESH_STOPPED_LINE} (${String(err.message).split('\n')[0]})`);
    }
    return 0;
  }
  try {
    const res = await freshScan({ paths, today, linkedinOnly: Boolean(flags.linkedin), firstScan: flags.firstScan ?? null, linkedinSearch });
    console.log(`fresh-scan: ${res.added} new row(s)`);
    for (const note of res.notes) console.log(note);
    if (allBoardsFailed(res)) console.log(`${FRESH_ALL_FAILED_LINE} (${res.boardFailures} of ${res.boards}) and no LinkedIn page was read`);
  } catch (err) {
    console.log(`${FRESH_STOPPED_LINE} (${String(err.message).split('\n')[0]})`);
  }
  return 0;
}

if (isMain(import.meta.url)) runCli(main);

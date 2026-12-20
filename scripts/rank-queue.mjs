#!/usr/bin/env node
// Ranked daily apply list. Read-only: it never writes a file.
// Every triaged Pending row can rank: there is no score floor (rework phase 2), scores only order the list. The order
// and the pick come from the shared ranker (lib/shared/job-rank.mjs): referrals first, then warm contacts, then the
// interview likelihood (lib/shared/likelihood.mjs): the triage fit from the triage= note plus freshness (real posted age,
// reposts, a likely ghost, an aggregator page), network (referral, warm contact or none) and reply history (the role
// family's and source's reply rate against the student's own, from 5 applications), each computed here at rank time;
// a part with no data drops out. The ranker adds no fresh boost, ghost penalty or reply nudge, so nothing counts twice;
// job_prefs.soft and rank.weights marquee, metro and effort still nudge. Pay (listed in the saved job text against
// job_prefs.target_hourly) and location (against the student's locations) only break ties, after a close date. At most per_company_per_day rows per company, after folding parent companies
// together, a mix of role types, and companies the student is in process with (Responded through Offer, or Applied in
// the last 21 days) are held unless rank.company_caps names them.
// Optional rank config: company_caps, intern_only, one_track_per_company and ignore_words narrow the list; weights,
// easy_apply_hosts, contacts_format, metro_match and hold_on_pending_connect tune scoring and contact parsing (docs/usage.md).
// Pending rows may carry a hold=YYYY-MM-DD note (held until that date; free text after the date is allowed) or a reserved-slot
// note (free text after the key is allowed; the company's other Pending rows are blocked, not held).
// A closes=YYYY-MM-DD or deadline=YYYY-MM-DD note (on the row, or in the notes column of data/student-rows.tsv where the usajobs and nyc-jobs feeds
// write it) is a posting deadline: a row closing today through 7 days out wins ties on score and says so in why; a row whose
// date has passed is skipped and counted as closed.
// LinkedIn last-24-hours fast lane (config fast_lane, on by default): Pending rows with a numeric triage, no ANOMALY,
// a known fit, a posted_at= note from the LinkedIn card within the last day, an employer (non-aggregator) URL and a
// likelihood of at least fast_lane.min_score go first, tagged lane fast24, in likelihood band then age order, at most
// fast_lane.per_day and never past the daily cap. They pass the same holds and company caps as every pick; the rest of
// the cap is filled by the normal ranking over every other row. posted_at never feeds the normal freshness part, so
// with no such row the list is the one the normal ranking gives.
// Easy Apply filler (fast_lane.easy_apply, off by default, and only with the LinkedIn acknowledgement): a LinkedIn Easy
// Apply card posted in the last day, from Pending or a Flagged browser-jd row scored from its card, can be a fast pick
// too, with via easy-apply and kind easy-apply, at most fast_lane.easy_apply_per_day (and limits.easy_apply_per_day)
// a local day: the Easy Apply items already planned on today's batches or submitted today count against it, as the
// fast-lane items planned or submitted today count against fast_lane.per_day. The student clicks Submit application on
// each. Flagged rows never join the normal ranking. The cards not picked are result.fastLane.handList, to apply to by
// hand.
// Usage: rank-queue.mjs [--n N] [--json] [--fast-lane-digest] [--root R] [--data-dir D] [--today YYYY-MM-DD]
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, runCli, isMain } from '../lib/args.mjs';
import { ISO_DATE, createClock, isRealDate } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { detailValue, readActionLog } from '../lib/action-log.mjs';
import { listBatches, readBatch } from '../lib/batch-file.mjs';
import { parsePipeline, postedSegment, sectionRows } from '../lib/pipeline-md.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { parseTsv } from '../lib/tsv.mjs';
import { urlKey } from '../lib/url-key.mjs';
import { baseRate, replyRates } from '../lib/reply-rates.mjs';
import { effectiveLimits } from './budget.mjs';
import { load as loadJd } from '../lib/jd-store.mjs';
import { keyOfFromConfig, prefsFromConfig } from '../lib/job-prefs.mjs';
import { normName, parsePay, parseTracker, trackerIndex } from '../lib/shared/job-filters.mjs';
import { dailyCountLine, likelyGhost, rankJobs } from '../lib/shared/job-rank.mjs';
import { compScore, locationScore } from '../lib/shared/job-score.mjs';
import { isFitUnknown } from '../lib/triage-verdict.mjs';
import { MIN_GROUP, earlyPart, freshnessPart, historyPart, isAggregator, likelihood, networkPart } from '../lib/shared/likelihood.mjs';
import { holdDecision } from '../lib/shared/outreach-plan.mjs';
import { reapplyHolds } from '../lib/shared/after-apply.mjs';
import { furthestStage, reachedStates } from '../lib/shared/outcome-stats.mjs';
import { ageHours, fastLaneSettings, fastSegment, isLinkedinJob, laneUsedToday, whyFast } from '../lib/shared/fast-lane.mjs';
import { ackGiven } from '../lib/shared/linkedin-guard.mjs';

// The after-apply store (after-apply.json in the data dir), or null when it is missing or unreadable.
export const readStore = (dataDir) => {
  try {
    return JSON.parse(readFileSync(join(dataDir, 'after-apply.json'), 'utf8'));
  } catch {
    return null;
  }
};

// Used only when config.rank.weights is empty; a configured map replaces it, so unlisted factors weigh nothing. All but
// triage are score points on the 0-5 triage scale: age is the boost for a posting 3 days old or less, ghost the penalty
// for a likely ghost. Referral and warm contacts are tiers in the shared ranker, so their weights no longer add points.
// effort defaults to 0 so default scores ignore it; a student opts in through rank.weights.
export const DEFAULT_WEIGHTS = Object.freeze({ triage: 1, age: 0.3, marquee: 0.2, metro: 0.1, ghost: 0.5, effort: 0 });
const DAY_MS = 86400000;
// A hold value is a leading date, then end of value or whitespace and free text; '2026-11-05x' is not a date.
const HOLD_DATE = /^(\d{4}-\d{2}-\d{2})(?:\s|$)/;
// The bare key or the key followed by free text; a longer key such as reserved-slots is a different note.
// A closes value is a leading date, then end of value or whitespace and free text.
const CLOSES_DATE = /^(\d{4}-\d{2}-\d{2})(?:\s|$)/;
// Rows closing within this many days (today included) win ties on score.
const CLOSING_SOON_DAYS = 7;
const RESERVED_SLOT = /^reserved-slot(?:$|[\s(])/;
// Used only when config.rank.easy_apply_hosts is unset; these ATS hosts count as quick to apply to, which the effort factor rewards.
const DEFAULT_EASY_HOSTS = ['greenhouse', 'ashby', 'lever'];
// Statuses that mean an application was made. Rejected is left out: a rejected row stops counting toward track history,
// and its slot against company_caps survives only through the logged submit in submitCounts.
const APPLIED_STATUS = new Set(['applied', 'responded', 'assessment', 'interview', 'offer', 'hired']);
// co-?op covers both spellings; \b keeps 'internal' from reading as an internship.
const isIntern = (title) => /\b(intern|internship|co-?op)\b/i.test(title ?? '');

const readIf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY_MS);

const newer = (a, b) => (!a || b > a ? b : a);
const freshState = () => ({ referred: false, warm: false, connectOn: null, askedOn: null });
// Notes that withdraw a pending connection request: the contact accepted, or the student marked the contact off limits.
const INVITE_CANCEL = /status:accepted|do-not-contact|do-not-ask|skipped/i;

// A contact who declined or asked not to be contacted adds no referral, warm or pending state.
const DECLINED = /status:declined|\bdeclined\b|do-not-contact/i;

// contacts.tsv columns: date, company, name, stage (connect | accepted | replied | referral-ask | referred | declined).
function stageState(text, keyOf) {
  const state = new Map();
  for (const r of parseTsv(text).rows) {
    const key = keyOf(r.company);
    if (!key || r.stage === 'declined' || DECLINED.test(r.notes ?? '')) continue;
    const s = state.get(key) ?? freshState();
    if (r.stage === 'referred') s.referred = true;
    if (r.stage === 'accepted' || r.stage === 'replied') s.warm = true;
    if (r.stage === 'connect') s.connectOn = newer(s.connectOn, r.date);
    if (r.stage === 'referral-ask') s.askedOn = newer(s.askedOn, r.date);
    state.set(key, s);
  }
  return state;
}

// MM-DD in today's year, or in the previous year when that date is still ahead of today (a note is written about the past).
// null for a month and day that do not exist, such as 13-45 or 02-30.
function resolveMonthDay(mmdd, today) {
  const [m, d] = mmdd.split('-').map(Number);
  const build = (y) => {
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : null;
  };
  const year = Number(today.slice(0, 4));
  const here = build(year);
  return here !== null && here > today ? build(year - 1) : here;
}

// A tab-separated file with company and notes columns, the header optionally starting with '# '. State comes from status: tokens in the notes:
// referred; warm or accepted; asked MM-DD (referral ask date); sent MM-DD (connect = date of a pending connection request; the literal token ends with '(connect').
// missing names the header columns that are absent; with any missing the state is empty and the caller reports it.
function statusNotesState(text, keyOf, today) {
  const state = new Map();
  const lines = text.split(/\r?\n/).filter((l) => l !== '');
  if (!lines.length) return { state, missing: [] };
  const header = lines[0].replace(/^#\s*/, '').split('\t').map((h) => h.trim().toLowerCase());
  const at = { company: header.indexOf('company'), notes: header.indexOf('notes') };
  const missing = ['company', 'notes'].filter((name) => at[name] === -1);
  if (missing.length) return { state, missing };
  for (const l of lines.slice(1)) {
    const cells = l.split('\t');
    const key = keyOf(cells[at.company] ?? '');
    if (!key) continue;
    const notes = cells[at.notes] ?? '';
    if (DECLINED.test(notes)) continue;
    const s = state.get(key) ?? freshState();
    if (/status:referred/i.test(notes)) s.referred = true;
    if (/status:(?:warm|accepted|replied)/i.test(notes)) s.warm = true;
    for (const m of notes.matchAll(/status:asked\s+(\d{2}-\d{2})/gi)) {
      const on = resolveMonthDay(m[1], today);
      if (on) s.askedOn = newer(s.askedOn, on);
    }
    if (!INVITE_CANCEL.test(notes)) {
      for (const m of notes.matchAll(/status:sent\s+(\d{2}-\d{2})\s*\(connect/gi)) {
        const on = resolveMonthDay(m[1], today);
        if (on) s.connectOn = newer(s.connectOn, on);
      }
    }
    state.set(key, s);
  }
  return { state, missing: [] };
}

// The contact who referred the student at company, from contacts.tsv text: { name } of the first row at that company key
// whose stage is referred (stage format) or whose notes hold status:referred (status-notes format), or null. Missing or
// empty text, or no such contact, is the no-referral case; it never throws. fill-plan and session-fill read it for the
// referral and heard_about rules, with the same company key the ranker uses.
export function referredContact(contactsText, company, { keyOf = keyOfFromConfig({}), format = 'stage' } = {}) {
  const want = keyOf(company ?? '');
  const text = String(contactsText ?? '');
  if (!want || !text.trim()) return null;
  const named = (name) => ({ name: String(name ?? '').trim() || null });
  if (format === 'status-notes') {
    const lines = text.split(/\r?\n/).filter((l) => l !== '');
    const header = lines[0].replace(/^#\s*/, '').split('\t').map((h) => h.trim().toLowerCase());
    const at = { company: header.indexOf('company'), notes: header.indexOf('notes'), name: header.indexOf('name') };
    if (at.company === -1 || at.notes === -1) return null;
    const hit = lines.slice(1).map((l) => l.split('\t')).find((c) => keyOf(c[at.company] ?? '') === want && /status:referred/i.test(c[at.notes] ?? ''));
    return hit ? named(at.name === -1 ? null : hit[at.name]) : null;
  }
  let rows;
  try {
    rows = parseTsv(text).rows;
  } catch {
    return null;
  }
  const hit = rows.find((r) => r.stage === 'referred' && keyOf(r.company ?? '') === want);
  return hit ? named(hit.name) : null;
}

// Returns { state, missing }; missing is non-empty only for status-notes contacts whose header lacks a required column.
function contactState(text, keyOf, { format = 'stage', today } = {}) {
  return format === 'status-notes' ? statusNotesState(text, keyOf, today) : { state: stageState(text, keyOf), missing: [] };
}

// Posting age in days from a posted~<N>d token, else from a posted=<date> token or upstream scan.mjs's `| posted: <date>`
// cell (segment), else an imported=<date> token. realPosted says whether it came from the posting's own date: an import
// date says when the row arrived, not when the job was posted.
export function postingAge(notes, today, segment = '') {
  for (const k of notes.keys()) {
    const m = /^posted~(\d+)d$/.exec(k);
    if (m) return { age: Number(m[1]), realPosted: true };
  }
  if (ISO_DATE.test(notes.get('posted') ?? '')) return { age: daysBetween(notes.get('posted'), today), realPosted: true };
  if (ISO_DATE.test(segment ?? '')) return { age: daysBetween(segment, today), realPosted: true };
  const date = notes.get('imported');
  return { age: ISO_DATE.test(date ?? '') ? daysBetween(date, today) : null, realPosted: false };
}

// Close dates from the notes column of data/student-rows.tsv, keyed by canonical url.
function sidecarCloses(text) {
  const out = new Map();
  for (const r of parseTsv(text).rows) {
    const date = /(?:^|;\s*)closes=(\d{4}-\d{2}-\d{2})/.exec(r.notes ?? '')?.[1];
    const key = urlKey(r.url);
    if (date && key) out.set(key, date);
  }
  return out;
}

// The posting's close date: the row's own closes= (or deadline=, which apply-triage pulls out of the triage reason) note
// first, else the feed sidecar; null when absent or not a real date.
function closeDate(row, fromSidecar) {
  const own = CLOSES_DATE.exec(row.notes.get('closes') ?? '')?.[1] ?? CLOSES_DATE.exec(row.notes.get('deadline') ?? '')?.[1];
  const date = own ?? fromSidecar.get(urlKey(row.url));
  return date && isRealDate(date) ? date : null;
}

function connectionCounts(csvText, keyOf) {
  const counts = new Map();
  const lines = csvText.split(/\r?\n/);
  const header = lines.findIndex((l) => /^First Name,/i.test(l));
  if (header === -1) return counts;
  const cols = lines[header].split(',');
  const at = cols.indexOf('Company');
  for (const l of lines.slice(header + 1)) {
    const company = l.split(',')[at];
    if (!company) continue;
    const key = keyOf(company);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

// Logged apply.submit rows per company key; a date limits the count to that day, otherwise it is all-time.
function submitCounts(actionRows, keyOf, date) {
  const counts = new Map();
  for (const r of actionRows) {
    if (r.action === 'apply.submit' && (date === undefined || r.date === date) && !/refus|dry/i.test(r.detail ?? '')) {
      const key = keyOf(r.company);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

// applications.md rows at an applied-or-later status, per company key: { n, intern, fulltime }.
// Track comes from the role cell here; isBlocked reads the Pending row's title with the same isIntern test, so both
// sides classify a role the same way.
// Columns: | # | date | company | role | score | status | ...; splitting on '|' puts the # cell at index 1.
function appliedHistory(text, keyOf) {
  const history = new Map();
  for (const l of text.split(/\r?\n/)) {
    const cells = l.split('|').map((c) => c.trim());
    if (!/^\d+$/.test(cells[1] ?? '') || !APPLIED_STATUS.has((cells[6] ?? '').replace(/\*/g, '').toLowerCase())) continue;
    const key = keyOf(cells[3]);
    const h = history.get(key) ?? { n: 0, intern: false, fulltime: false };
    h.n++;
    if (isIntern(cells[4])) h.intern = true;
    else h.fulltime = true;
    history.set(key, h);
  }
  return history;
}

// Application effort: a prebuilt application is cheapest, a posting on an easy-apply host next, any other form the most work.
// Substring of the host, not an exact label: 'ashby' has to match jobs.ashbyhq.com. Broad entries such as 'lever' also hit 'clever.com'; see docs/usage.md.
function effortFactor(row, easyHosts) {
  if (String(row.notes.get('prebuilt') ?? '').toLowerCase() === 'yes') return 1;
  let host;
  try {
    host = new URL(row.url).hostname.toLowerCase();
  } catch {
    return 0.5;
  }
  return easyHosts.some((h) => host.includes(h)) ? 0.8 : 0.5;
}

// One test per metro. word mode anchors at word boundaries so the metro LA does not match Atlanta; the metro is escaped
// so a dot or bracket in it is literal. substring mode matches anywhere in the location.
function metroTests(metros, mode) {
  return metros.map((m) => {
    if (mode === 'substring') {
      const needle = m.toLowerCase();
      return (location) => location.toLowerCase().includes(needle);
    }
    const re = new RegExp(`\\b${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    return (location) => re.test(location);
  });
}

// A blocked row is counted apart from a held one because holds lift on their own.
function isBlocked(row, key, rules) {
  const { reservedFor, internOnly, oneTrack, history, caps, appliedCount } = rules;
  if (reservedFor.has(key) && reservedFor.get(key) !== row.url) return true;
  const intern = isIntern(row.title);
  if (internOnly.has(key) && !intern) return true;
  const past = history.get(key);
  if (oneTrack && past && (intern ? past.fulltime : past.intern)) return true;
  return caps.has(key) && appliedCount(key) >= caps.get(key);
}

// Apply now or wait (lib/shared/outreach-plan.mjs holdDecision): a referral ask gets three days, a fresh connection
// request at most three days, and a posting a week old with no warm contact is applied to now. holdOnConnect false is for
// setups that only lower the score of a row with a pending invite; the referral-ask wait stays because those setups still honor it.
function isHeld(state, age, today, holdOnConnect = true) {
  return holdDecision({ today, postedDays: age, askedOn: state.askedOn ?? null, connectOn: state.connectOn ?? null, warm: Boolean(state.warm), referred: Boolean(state.referred), holdOnConnect }).hold;
}

// Role family from title words, shared by tracker rows and pending rows so reply rates line up.
export function roleFamily(title) {
  const t = String(title ?? '').toLowerCase();
  if (/\b(software|developer|engineer(ing)?|swe|frontend|backend)\b/.test(t)) return 'software';
  if (/\b(data|analytics|analyst|scientist)\b/.test(t)) return 'data';
  if (/\b(finance|financial|accounting|investment|audit)\b/.test(t)) return 'finance';
  if (/\b(policy|government|legislative|public)\b/.test(t)) return 'policy';
  if (/\b(nurse|nursing|clinical|rn)\b/.test(t)) return 'nursing';
  return 'other';
}

// The family split by track (personal lib/reply-rates.mjs trackFamily): a software title is software-intern,
// software-new-grad or software (neither), so an internship's reply rate does not weigh a new-grad row; every other
// family stays as roleFamily returns it.
export function trackFamily(title) {
  const family = roleFamily(title);
  if (family !== 'software') return family;
  const t = String(title ?? '');
  if (/\b(intern|internship|co-?op)\b/i.test(t)) return 'software-intern';
  return /\b(new[\s-]?grad(uate)?|graduate|entry[\s-]level|early[\s-]career|university grad)\b/i.test(t) ? 'software-new-grad' : 'software';
}

// Tracker rows as reply-rate input: status, the furthest stage the status ledger (data/status-log.tsv) knows, role
// family and track (trackFamily), the tracker Date (date, read by the maturity window) and the src= and resume= tokens of
// the Notes column.
export function trackerApps(applicationsText, statusLogText = '') {
  const reached = reachedStates(statusLogText);
  return [...String(applicationsText ?? '').matchAll(/^\|\s*(\d+)\s*\|([^|]*)\|[^|]*\|([^|]*)\|[^|]*\|([^|]*)\|[^|]*\|[^|]*\|([^|]*)\|/gm)].map(([, num, date, title, status, notes]) => [title, status.trim(), notes, furthestStage(status, reached.get(num)), date.trim()]).map((m) => ({
    date: m[4],
    family: roleFamily(m[0]),
    track: trackFamily(m[0]),
    status: m[1],
    stage: m[3],
    source: /\bsrc=([^;\s]+)/.exec(m[2])?.[1] ?? '',
    resume: /\bresume=([^;\s]+)/.exec(m[2])?.[1] ?? '',
    ...laneOf(m[2]),
  }));
}

// { lane } from a lane= tracker note, else nothing: a row with no note keeps the shape it always had.
const laneOf = (notes) => {
  const lane = /\blane=([^;\s]+)/.exec(notes)?.[1];
  return lane ? { lane } : {};
};

// The history part's input for one row: the mean reply rate of its role family and source groups that have one (a group
// under MIN_GROUP applications has none) against the student's base rate. The row's track group (software-intern,
// software-new-grad) stands in for its family once it has a rate, so intern and new-grad reply rates do not blend.
export function historyInput(row, rates, base) {
  const src = row.notes?.get?.('src') ?? row.src ?? '';
  const track = rates?.track?.[trackFamily(row.title)];
  const family = typeof track === 'number' ? track : rates?.family?.[roleFamily(row.title)];
  const known = [family, rates?.source?.[src]].filter((v) => typeof v === 'number');
  return known.length ? { rate: known.reduce((a, b) => a + b, 0) / known.length, baseRate: base ?? null, n: MIN_GROUP } : { rate: null, baseRate: base ?? null, n: 0 };
}

// Ties on score break by close date first (sooner wins), then pay, then location (higher wins; unknown sits at the
// midpoint). One ascending number, as the shared ranker reads tiebreak.
export const tiebreakValue = ({ closesIn = null, pay = null, location = null }) => (closesIn ?? 99) * 10000 + Math.round((5 - (pay ?? 2.5)) * 10) * 100 + Math.round((5 - (location ?? 2.5)) * 10);

// The shared ranker's input for one row: the base score (weights.triage x the interview likelihood), the repo's own nudges
// (marquee, metro and effort, in score points), the contact tier flags and the posting's real age. Closing soon, then pay
// and location, win ties through tiebreak.
// Score points a company with at least one 1st-degree LinkedIn connection gets. A connection that never accepted a
// request from you or replied is not a warm contact, so it never lifts a row into the warm tier.
export const CONNECTION_NUDGE = 0.2;

function scoreRow({ row, triage, key, age, state, closesIn }, { weights, marquee, metroTests, connections, appliedBefore, easyHosts, rates, base, haveContacts, payTarget, locations, jdText }) {
  const why = [];
  if (closesIn !== null) why.push(closesIn === 0 ? 'closes today' : `closes in ${closesIn} day${closesIn === 1 ? '' : 's'}`);
  const inMetro = metroTests.some((test) => test(row.location)) ? 1 : 0;
  // A bare LinkedIn connection is a small nudge only: the warm tier is for contacts who accepted or replied.
  const nudge = weights.marquee * (marquee.has(key) ? 1 : 0) + weights.metro * inMetro + weights.effort * effortFactor(row, easyHosts) + (connections.get(key) ? CONNECTION_NUDGE : 0);
  const ageDays = age.realPosted ? age.age : null;
  const reposts = Number(row.notes.get('reposts')) || 0;
  const referral = Boolean(state.referred);
  const warm = Boolean(state.warm);
  // The saved job text is read once: a new-grad role posted under a plain title says so in its text.
  const text = jdText(row.url);
  const lh = likelihood({
    fit: triage === null ? { value: null, known: false } : { value: triage, known: true },
    early: earlyPart({ title: row.title, text }),
    freshness: freshnessPart({ ageDays, reposts, ghost: likelyGhost({ reposts, ageDays }), aggregator: isAggregator(row.url) }),
    network: haveContacts ? networkPart(referral ? 'referral' : warm ? 'warm' : 'none') : networkPart(null),
    history: historyPart(historyInput(row, rates, base)),
  });
  const pay = payTarget ? compScore({ listedHourly: listedHourly(text), targetHourly: payTarget }) : { known: false };
  const place = locationScore({ location: row.location, locations });
  const tiebreak = tiebreakValue({ closesIn, pay: pay.known ? pay.score : null, location: place.known ? place.score : null });
  // track goes into the fill plan, so the submit check passes --track and budget.mjs runs its other-track check.
  return {
    // check=location: the cell holds one city of a longer list (a Workday "3 Locations" row), so fill-plan does not read it.
    // places=partial: the board lists further places the cell leaves out (lib/ats-boards.mjs withMorePlaces).
    ...(row.notes.get('check') === 'location' ? { check: 'location' } : {}),
    ...(row.notes.get('places') === 'partial' ? { places: 'partial' } : {}),
    url: row.url, company: row.company, title: row.title, location: row.location, triage: triage ?? undefined, fitUnknown: isFitUnknown(triage, row.notes.get('reason')), likelihood: lh.value, score: weights.triage * lh.value, nudge,
    ageDays, reposts, referral, warm,
    anomaly: [...row.notes.values()].some((v) => /\bANOMALY\b/.test(String(v))), whyExtra: why, tiebreak, closesIn, key, applied: appliedBefore.has(key), track: isIntern(row.title) ? 'intern' : 'fulltime', roleType: `${roleFamily(row.title)}-${isIntern(row.title) ? 'intern' : 'fulltime'}`,
  };
}

// The midpoint of the pay listed in a saved job text, per hour, or null.
function listedHourly(text) {
  const pay = parsePay(text ?? '');
  return pay ? Math.round(((pay.hourlyLow + pay.hourlyHigh) / 2) * 100) / 100 : null;
}

// Cap, track and reserved-slot inputs. The cap count is the larger of the tracker rows and the logged submits, so a
// tracker row later marked Rejected still uses its slot while its logged submit exists.
function blockRules({ config, pending, keyOf, history, submitted }) {
  const caps = new Map();
  // Two cap names that fold to one key keep the smaller cap: a student listing two spellings of one company gets the stricter limit.
  for (const [name, cap] of Object.entries(config.rank?.company_caps ?? {})) {
    const key = keyOf(name);
    caps.set(key, Math.min(caps.get(key) ?? Infinity, cap));
  }
  // First reserved-slot row in Pending file order wins; a later one for the same company is blocked like any other row.
  const reservedFor = new Map();
  for (const { row } of pending) {
    const key = keyOf(row.company);
    if (!reservedFor.has(key) && [...row.notes.keys()].some((k) => RESERVED_SLOT.test(k))) reservedFor.set(key, row.url);
  }
  const appliedCount = (key) => Math.max(history.get(key)?.n ?? 0, submitted.get(key) ?? 0);
  return {
    caps,
    reservedFor,
    history,
    appliedCount,
    internOnly: new Set((config.rank?.intern_only ?? []).map(keyOf)),
    oneTrack: config.rank?.one_track_per_company === true,
    remainder: (key) => (caps.has(key) ? caps.get(key) - appliedCount(key) : Infinity),
  };
}

// A configured rank.weights map. The scale before rework phase 2 had triage about 10 and age about 4; such a map is
// divided by its triage weight so the score stays on the 0-5 scale the shared ranker reads. A map without a ghost key
// keeps the default ghost penalty.
export function normalizeWeights(given = {}) {
  if (!Object.keys(given).length) return DEFAULT_WEIGHTS;
  const w = { triage: 0, age: 0, marquee: 0, metro: 0, warm: 0, referral: 0, effort: 0, ghost: DEFAULT_WEIGHTS.ghost, ...given };
  if (!(w.triage > 2)) return w;
  return Object.fromEntries(Object.entries(w).map(([k, v]) => [k, k === 'ghost' && given.ghost === undefined ? v : v / w.triage]));
}

// Scoring inputs shared by every row: weights, hosts, marquee names, metro tests, connections, history, reply rates and the
// tie-break inputs (pay target, locations, saved job text). haveContacts is false when neither contacts.tsv nor
// Connections.csv has any text, so the network part is unknown rather than 'none'.
function scoringContext({ config, keyOf, connectionsText, applicationsText, statusLogText = '', contactsText = '', jdText = () => '', today }) {
  const given = config.rank?.weights ?? {};
  const apps = trackerApps(applicationsText, statusLogText);
  return {
    weights: normalizeWeights(given),
    easyHosts: (config.rank?.easy_apply_hosts ?? DEFAULT_EASY_HOSTS).map((h) => h.toLowerCase()),
    marquee: new Set((config.rank?.marquee ?? []).map(keyOf)),
    metroTests: metroTests(config.rank?.metros ?? [], config.rank?.metro_match ?? 'word'),
    connections: connectionCounts(connectionsText, keyOf),
    appliedBefore: new Set([...applicationsText.matchAll(/^\|\s*\d+\s*\|[^|]*\|\s*([^|]+?)\s*\|/gm)].map((m) => keyOf(m[1]))),
    // The history part reads the stage-weighted rate: an answer that reached an interview counts more than a reply.
    // An unanswered application younger than MATURITY_DAYS is not counted yet (lib/reply-rates.mjs mature).
    rates: replyRates(apps, { byStage: true, today }),
    base: baseRate(apps, { byStage: true, today }),
    haveContacts: Boolean(String(contactsText).trim() || String(connectionsText).trim()),
    payTarget: Number(config.job_prefs?.target_hourly) > 0 ? Number(config.job_prefs.target_hourly) : null,
    locations: config.locations ?? [],
    jdText,
  };
}

// Order: untriaged, closed, blocked, hold=DATE, contact-state hold, scoring. Blocked rows are permanent company rules
// (reserved-slot, intern_only, one track, caps); a reserving row is itself evaluated normally. Blocked precedes holds
// so a permanently blocked row is never reported as held and never looks like it will lift. Returns the scored row or the
// name of the count it adds to.
function rowOutcome(row, { closes, today, keyOf, rules, contacts, holdOnConnect, scoring, untriaged = false }) {
  const scored = row.notes.has('triage') && Number.isFinite(Number(row.notes.get('triage')));
  if (!scored && !untriaged) return 'untriaged';
  // An untriaged row (zero-model ranking) has no fit: its fit part drops out of the likelihood.
  const triage = scored ? Number(row.notes.get('triage')) : null;
  // A passed close date ends the row before any other rule, so a closed posting is never reported as held or blocked.
  const closeOn = closeDate(row, closes);
  const left = closeOn ? daysBetween(today, closeOn) : null;
  if (left !== null && left < 0) return 'closed';
  const closesIn = left !== null && left <= CLOSING_SOON_DAYS ? left : null;
  const key = keyOf(row.company);
  if (isBlocked(row, key, rules)) return 'blocked';
  // hold=YYYY-MM-DD holds the row until that date passes; free text after the date is an annotation, any other shape is ignored. held also counts contact-state holds.
  const holdUntil = HOLD_DATE.exec(row.notes.get('hold') ?? '')?.[1];
  if (holdUntil && holdUntil > today) return 'held';
  const age = postingAge(row.notes, today, postedSegment(row));
  const state = contacts.get(key) ?? {};
  return isHeld(state, age.age, today, holdOnConnect) ? 'held' : scoreRow({ row, triage, key, age, state, closesIn }, scoring);
}

// Applications prepared a day: daily_target (the setting students are told about and can lower), never above the
// submit_per_day ceiling.
export const dailyCap = (config = {}) => Math.min(Number.isInteger(config.daily_target) ? config.daily_target : 10, effectiveLimits(config).values.submit_per_day);

// jdText(url) returns the saved job text of a posting ('' when none), for the early-career part and the pay tie-break.
// reapply: the after-apply store's reapply cooldowns ([{ company, role, until }], lib/shared/after-apply.mjs reapplyHolds),
// held like a recent rejection.
// untriaged true ranks the Pending rows no triage scored too (the zero-model ranking the digest shows while model triage
// is off): their fit part drops out, and freshness, network, history and the nudges order them.
export function rankQueue({ doc, config, today, actionRows = [], contactsText = '', connectionsText = '', applicationsText = '', statusLogText = '', sidecarText = '', n, spares = 0, jdText = () => '', reapply = [], untriaged = false, fastLane = null, now = new Date(), laneUsed = null }) {
  const { values: limits } = effectiveLimits(config);
  const pending = sectionRows(doc, 'Pending');
  const keyOf = keyOfFromConfig(config);
  const history = appliedHistory(applicationsText, keyOf);
  const { state: contacts, missing: contactsMissing } = contactState(contactsText, keyOf, { format: config.rank?.contacts_format, today });
  // A contacts file whose header lacks a needed column gives no contact state, so it counts as no contacts data.
  const scoring = scoringContext({ config, keyOf, connectionsText, applicationsText, statusLogText, contactsText: contactsMissing.length ? '' : contactsText, jdText, today });
  const closes = sidecarCloses(sidecarText);
  const holdOnConnect = config.rank?.hold_on_pending_connect !== false;
  const rules = blockRules({ config, pending, keyOf, history, submitted: submitCounts(actionRows, keyOf) });
  // A company the student set an explicit cap for is governed by that cap, not by the in-process hold. A big employer
  // (BIG_EMPLOYERS, plus rank.hold_exempt) is held per requisition: only rows with the same company and title.
  const index = trackerIndex(parseTracker(applicationsText), { today, keyOf, exempt: new Set(rules.caps.keys()), holdExempt: config.rank?.hold_exempt ?? [], reapply });
  const inProcess = index.inProcess;
  const reqHeld = (row) => Boolean(row.title && index.heldTitles?.get(`${keyOf(row.company)}|${normName(row.title)}`));
  // The tracker's 90-day rejection hold and the reapply date both hold here: a row triaged before the rejection came in
  // would otherwise still be picked.
  const cooling = (row) => index.rejected.has(keyOf(row.company));

  const ctx = { closes, today, keyOf, rules, contacts, holdOnConnect, scoring, untriaged };
  const scored = [];
  // Saved job descriptions (local:jds/<file>) have no link to apply through, so they take no pick and no spare.
  const noLink = [];
  // The fast lane's inputs per scored row (by url), kept apart so the normal output keeps its exact shape.
  const signals = new Map();
  const counts = { held: 0, blocked: 0, closed: 0, untriaged: 0 };
  // A posting of the last day: inside the fast lane's window by its card age.
  const inDay = (postedAt) => {
    const h = ageHours(postedAt, now);
    return h !== null && h <= fastLane.windowHours;
  };
  // Closed postings of the last day, listed on the digest with the reason 'closed' like any held 24-hour row.
  const closedFast = [];
  for (const { row } of pending) {
    // An Easy Apply card already on a batch (fill-plan wrote ea_batch=) is not offered again.
    if (row.notes.has('ea_batch')) continue;
    if ((row.notes.has('triage') && reqHeld(row)) || cooling(row)) {
      counts.held++;
      continue;
    }
    const out = rowOutcome(row, ctx);
    if (out === 'closed' && fastLane?.enabled && inDay(row.notes.get('posted_at'))) closedFast.push({ company: row.company, title: row.title, url: row.url, likelihood: null, ageHours: ageHours(row.notes.get('posted_at'), now), reason: 'closed' });
    if (typeof out === 'string') counts[out]++;
    else if (row.url.startsWith('local:')) noLink.push({ url: row.url, company: row.company, title: row.title, triage: out.triage });
    else {
      scored.push(out);
      signals.set(out.url, laneSignals(row));
    }
  }
  // The Flagged Easy Apply cards scored from the card (flag=browser-jd, never flag=review), not yet on a batch: fast-lane
  // candidates only.
  const flagged = [];
  if (fastLane?.enabled) {
    for (const { row } of sectionRows(doc, 'Flagged')) {
      if (row.notes.get('flag') !== 'browser-jd' || row.notes.get('easy_apply') !== '1' || row.notes.has('ea_batch') || !Number.isFinite(Number(row.notes.get('triage'))) || row.notes.get('triage') === '') continue;
      if (reqHeld(row) || cooling(row)) continue;
      const out = rowOutcome(row, ctx);
      if (out === 'closed' && inDay(row.notes.get('posted_at'))) closedFast.push({ company: row.company, title: row.title, url: row.url, likelihood: null, ageHours: ageHours(row.notes.get('posted_at'), now), reason: 'closed' });
      if (typeof out === 'string') continue;
      flagged.push(out);
      signals.set(out.url, { ...laneSignals(row), section: 'Flagged' });
    }
  }
  const appliedToday = submitCounts(actionRows, keyOf, today);
  const rankOpts = {
    spares,
    perCompany: limits.per_company_per_day,
    maxPerCompany: { get: (k) => rules.remainder(k) },
    inProcess: new Set(inProcess.keys()),
    // Freshness, ghost signals and reply history are parts of the likelihood score already.
    freshBoost: 0,
    ghostPenalty: 0,
    softPrefs: prefsFromConfig(config).soft,
    // The role mix is opt-in: unset rank.role_mix leaves the picks to the score alone.
    roleMix: config.rank?.role_mix ?? null,
  };
  // score is the adjusted rank value on the 0-5 triage scale; triage stays the 0-5 fit the fill plan and batch page read.
  const shape = ({ adjusted, nudge, whyExtra, tiebreak, ageDays, reposts, referral, warm, ghost, fresh, tier, rank, roleType, anomaly, ...r }) => ({ ...r, score: Math.round(adjusted * 10) / 10 });
  // The filler picks only with the LinkedIn acknowledgement budget.mjs asks before any LinkedIn step.
  const settings = fastLane?.enabled ? { ...fastLane, easyApply: Boolean(fastLane.easyApply) && ackGiven(config.outreach?.linkedin_risk_ack) } : null;
  // The day's use: laneUsed from the caller's batches (main), else today's apply.easy_apply rows alone.
  const used = laneUsed ?? laneUse(actionRows, today, []);
  const easyLeft = Math.min(fastLane?.easyApplyPerDay ?? 0, limits.easy_apply_per_day) - used.easy;
  const lane = settings ? fastSegment({ rows: scored.filter((r) => inDay(signals.get(r.url).postedAt)), cards: flagged.filter((r) => inDay(signals.get(r.url).postedAt)), all: scored, signals, rankJobs, rankOpts, appliedToday, settings, cap: n ?? dailyCap(config), now, easyLeft, pickedToday: used.picks }) : null;
  const ranked = lane?.picks.length ? lane.normal : rankJobs(scored, { ...rankOpts, n, appliedToday });
  const fastPicks = lane?.picks.length ? lane.picks.map(({ via, section, easyApply, review, linkedinJob, ...r }) => ({
    ...shape(r),
    lane: 'fast24',
    ...(via === 'easy-apply' ? { via, kind: 'easy-apply' } : {}),
    ageHours: Math.round(r.ageHours * 100) / 100,
    why: [via === 'easy-apply' ? `${whyFast(r.ageHours)}; Easy Apply: you click Submit application; scored from the card` : whyFast(r.ageHours), r.why].filter(Boolean).join(', '),
  })) : [];
  const picks = [...fastPicks, ...ranked.picks.map(shape)];
  const heldOut = ranked.held;
  return { picks, spares: ranked.spares.map((r) => ({ ...shape(r), spare: true })), eligible: scored.length - heldOut.length, held: counts.held, inProcess: heldOut.filter((h) => !h.anomaly).length, review: heldOut.filter((h) => h.anomaly).length, blocked: counts.blocked, closed: counts.closed, untriaged: counts.untriaged, noLink, contactsMissing, ...(lane ? { fastLane: { picks: fastPicks, held: [...lane.report, ...closedFast], handList: lane.handList } } : {}) };
}

// The fast lane's inputs from one pipeline row's notes.
const laneSignals = (row) => ({
  postedAt: row.notes.get('posted_at') ?? null,
  reposted: row.notes.get('li_reposted') === '1',
  aggregator: isAggregator(row.url),
  easyApply: row.notes.get('easy_apply') === '1',
  review: row.notes.get('flag') === 'review',
  linkedinJob: isLinkedinJob(row.url),
});

// The batch item an action row names ('batchId#item'), or null.
const itemKey = (r) => {
  const batch = detailValue(r.detail, 'batch');
  const item = Number(detailValue(r.detail, 'item'));
  return batch && Number.isInteger(item) ? `${batch}#${item}` : null;
};
const submittedToday = (actionRows, today) => actionRows.filter((r) => r.date === today && (r.action === 'apply.submit' || r.action === 'apply.easy_apply'));

// laneUsedToday over the given batches and the action log's submits of today and dropped items.
const laneUse = (actionRows, today, batches) => laneUsedToday({
  batches,
  today,
  submitted: submittedToday(actionRows, today).map((r) => ({ key: itemKey(r), easyApply: r.action === 'apply.easy_apply' })),
  dropped: actionRows.filter((r) => r.action === 'apply.dropped').map(itemKey).filter(Boolean),
});

/**
 * laneUsedFrom(dataDir, actionRows, today) -> laneUsedToday over the batches dated today and the batches today's submit
 * rows name, read from the data folder.
 */
export function laneUsedFrom(dataDir, actionRows, today) {
  const named = submittedToday(actionRows, today).map((r) => detailValue(r.detail, 'batch')).filter(Boolean);
  const ids = new Set([...listBatches(dataDir).filter((id) => id.startsWith(`${today}-`)), ...named]);
  return laneUse(actionRows, today, [...ids].map((id) => readBatch(dataDir, id)).filter(Boolean));
}

// The rankQueue inputs read from the data folder.
async function rankInputs(dataDir, today) {
  const read = (name) => readIf(join(dataDir, name));
  const actionRows = await readActionLog(join(dataDir, 'action-log.tsv'));
  return {
    doc: parsePipeline(read('pipeline.md')),
    actionRows,
    laneUsed: laneUsedFrom(dataDir, actionRows, today),
    contactsText: read('contacts.tsv'),
    connectionsText: read('Connections.csv'),
    applicationsText: read('applications.md'),
    statusLogText: read('status-log.tsv'),
    sidecarText: read('student-rows.tsv'),
    jdText: (url) => loadJd(dataDir, url),
    reapply: reapplyHolds(readStore(dataDir), today),
  };
}

export const LOOK_AT_N = 10;

/**
 * lookAtLines({ dataDir, config, today, n }) -> the digest's zero-model top n while model triage is off: the Pending
 * rows ranked with no triage fit (rankQueue untriaged), one line each with company, title, rank score, why and link.
 * Ranking only: nothing is applied to and no row moves.
 */
export async function lookAtLines({ dataDir, config, today, n = LOOK_AT_N }) {
  const res = rankQueue({ ...(await rankInputs(dataDir, today)), config, today, n, untriaged: true });
  return res.picks.map((r, i) => `${i + 1}. ${r.company} | ${r.title} (rank ${r.score})${r.why ? ` [${r.why}]` : ''} ${r.url}`);
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: { n: 'int', spares: 'int', 'fast-lane-digest': 'boolean' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root });
  if (!config) throw new Error('config/student.yml is missing: start the personalization interview first');
  const today = createClock({ today: flags.today, timezone: config.timezone }).today();
  const inputs = await rankInputs(paths.dataDir, today);
  const res = rankQueue({
    ...inputs,
    config,
    today,
    n: flags.n ?? dailyCap(config),
    spares: flags.spares ?? 0,
    fastLane: fastLaneSettings(config.fast_lane),
  });
  if (flags.fastLaneDigest) {
    // Loaded on use, so the plain ranking never loads the digest and push code.
    const { fastLaneReport } = await import('../lib/fast-lane-report.mjs');
    const out = await fastLaneReport({ paths, today, result: res, pipelineText: readIf(join(paths.dataDir, 'pipeline.md')), apps: trackerApps(inputs.applicationsText), config });
    console.log(`rank-queue: fast lane ${res.fastLane?.picks.length ?? 0} pick(s), digest ${out.written ? 'written' : 'unchanged'}, ${out.pushed} pushed`);
    return 0;
  }
  if (res.contactsMissing.length) {
    console.error(`rank-queue: contacts.tsv has no ${res.contactsMissing.join(' or ')} column for contacts_format status-notes; contact state ignored`);
  }
  // On stderr with --json, whose stdout is the picks alone.
  if (res.noLink.length) (flags.json ? console.error : console.log)(`rank-queue: ${res.noLink.length} saved job description(s) listed apart, no link to apply through: ${res.noLink.map((r) => `${r.url} (${r.triage.toFixed(1)})`).join(', ')}`);
  // --json prints the picks, then any spares (marked spare: true) for the live check to fall back on.
  if (flags.json) console.log(JSON.stringify([...res.picks, ...res.spares], null, 2));
  else {
    const blocked = res.blocked > 0 ? `, ${res.blocked} blocked by caps, track or reserved-slot rules` : '';
    const closed = res.closed > 0 ? `, ${res.closed} closed` : '';
    const process = res.inProcess > 0 ? `, ${res.inProcess} held at companies you are in process with` : '';
    const review = res.review > 0 ? `, ${res.review} held for your review (the posting text addressed the AI)` : '';
    console.log(`Top ${res.picks.length} of ${res.eligible} eligible (${res.held} waiting on referral timing)${blocked}${closed}${process}${review}`);
    res.picks.forEach((r, i) => console.log(`${String(i + 1).padStart(2)}. ${r.score}  ${r.triage.toFixed(1)}  ${r.company} | ${r.title}${r.why ? `  [${r.why}]` : ''}\n    ${r.url}`));
    if (res.spares.length) console.log(`Spares (used when a pick turns out closed):\n${res.spares.map((r) => `  - ${r.score}  ${r.triage.toFixed(1)}  ${r.company} | ${r.title}\n    ${r.url}`).join('\n')}`);
    console.log(dailyCountLine(Math.min(config.daily_target, effectiveLimits(config).values.submit_per_day)));
  }
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);

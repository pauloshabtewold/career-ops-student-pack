// Shared module. Source of truth: career-ops-student-pack lib/shared/fast-lane.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// LinkedIn last-24-hours fast lane: reads a LinkedIn card's age, Easy Apply and Reposted lines, decides which Pending
// rows posted in the last day go to the front of the daily ranked list, and keeps the once-a-day catch-up state. Every
// function takes the time as an argument and reads no file, so each host decides where its state and clock come from.
// The fast segment of the daily ranking, the digest block's lines and the posting-text check live here too, so the pack
// and the personal copy rank, word and check the same way; the hosts keep only their file reads and writes.
import { createHash } from 'node:crypto';

export const FAST_LANE_DEFAULTS = Object.freeze({
  enabled: true,
  windowHours: 24,
  // 3.0 on the 0-5 likelihood scale is the owner's "about 0.6" floor.
  minScore: 3.0,
  perDay: 10,
  // The lane fills slots inside the daily application cap (10 by default), so it never asks for more than that.
  perDayMax: 10,
  pushMinScore: 4.0,
  pushMaxAgeHours: 2,
  tag: 'fast24',
  // The Easy Apply filler: off unless the person turns it on (automated Easy Apply is against LinkedIn's terms), at most
  // easyApplyPerDay a day (never above easyApplyPerDayMax), easyApplyGapS seconds apart.
  easyApply: false,
  easyApplyPerDay: 5,
  easyApplyPerDayMax: 12,
  easyApplyGapS: 300,
});

const MINUTES = { minute: 1, min: 1, hour: 60, hr: 60, day: 1440, week: 10080, month: 43200 };
const AGE_LINE = /^(reposted\s+|posted\s+)?(\d+)\s+(minute|min|hour|hr|day|week|month)s?\s+ago$/i;
// LinkedIn rounds a day-or-longer age down: "1 day ago" covers 24 to 47 hours. The 24-hour window keeps a row aged
// exactly 24 hours, so such a line reads at least one minute past a day and never enters the lane.
const DAY_MINUTES = 1440;
const NOW_LINE = /^(reposted\s+|posted\s+)?(just now|moments? ago)$/i;
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * cardSignals(lines) -> { ageMinutes, reposted, easyApply, promoted } from the text lines of one LinkedIn job card.
 * The first age line wins. A "Reposted N hours ago" line sets reposted and leaves ageMinutes null: the stamp is the
 * repost time, not when the opening was first listed, so it would make an old opening look new.
 */
export function cardSignals(lines) {
  const out = { ageMinutes: null, reposted: false, easyApply: false, promoted: false };
  let aged = false;
  // A card can carry its age in the location line ("Austin, TX · 3 hours ago"), so each " · " part is read on its own.
  const parts = (Array.isArray(lines) ? lines : []).flatMap((raw) => clean(raw).split(/\s+·\s+/));
  for (const line of parts) {
    if (!line) continue;
    const low = line.toLowerCase();
    if (low === 'easy apply') out.easyApply = true;
    else if (low === 'promoted') out.promoted = true;
    if (aged) continue;
    const m = AGE_LINE.exec(line);
    const n = m ? null : NOW_LINE.exec(line);
    if (!m && !n) continue;
    aged = true;
    if (/^reposted/i.test(line)) out.reposted = true;
    else if (!m) out.ageMinutes = 0;
    else {
      const unit = MINUTES[m[3].toLowerCase()];
      out.ageMinutes = unit >= DAY_MINUTES ? Math.max(Number(m[2]) * unit, DAY_MINUTES + 1) : Number(m[2]) * unit;
    }
  }
  return out;
}

/** postedAtIso(ageMinutes, now) -> the ISO time `ageMinutes` before `now`, floored to the minute, or null. */
export function postedAtIso(ageMinutes, now) {
  const age = Number(ageMinutes);
  if (ageMinutes === null || ageMinutes === undefined || !Number.isFinite(age) || age < 0) return null;
  const t = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(t)) return null;
  const at = t - age * 60000;
  return new Date(at - (((at % 60000) + 60000) % 60000)).toISOString();
}

/** ageHours(postedAt, now) -> hours since postedAt (a stamp in the future reads 0), or null when either is unreadable. */
export function ageHours(postedAt, now) {
  const at = Date.parse(String(postedAt ?? ''));
  const t = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(at) || !Number.isFinite(t)) return null;
  return Math.max(0, (t - at) / 3600000);
}

// Half-point bands: a fresh weak match never beats an older strong one, and inside a band the newest goes first.
export const band = (likelihood) => Math.floor(Number(likelihood) * 2) / 2;

const onOff = (v, dflt) => {
  if (v === true || clean(v).toLowerCase() === 'on' || clean(v).toLowerCase() === 'true') return true;
  if (v === false || clean(v).toLowerCase() === 'off' || clean(v).toLowerCase() === 'false') return false;
  return dflt;
};
const num = (v, dflt, lo, hi) => {
  const n = Number(v);
  if (v === null || v === undefined || v === '' || !Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
};

/**
 * fastLaneSettings(block) -> { enabled, windowHours, minScore, perDay, pushMinScore, pushMaxAgeHours, easyApply,
 * easyApplyPerDay } from config.
 */
export function fastLaneSettings(block) {
  const b = block && typeof block === 'object' ? block : {};
  const d = FAST_LANE_DEFAULTS;
  return {
    enabled: onOff(b.enabled, d.enabled),
    windowHours: d.windowHours,
    minScore: num(b.min_score, d.minScore, 0, 5),
    perDay: Math.floor(num(b.per_day, d.perDay, 0, d.perDayMax)),
    pushMinScore: num(b.push_min_score, d.pushMinScore, 0, 5),
    pushMaxAgeHours: num(b.push_max_age_hours, d.pushMaxAgeHours, 0.5, 24),
    easyApply: onOff(b.easy_apply, d.easyApply),
    easyApplyPerDay: Math.floor(num(b.easy_apply_per_day, d.easyApplyPerDay, 0, d.easyApplyPerDayMax)),
  };
}

/** isLinkedinJob(url) -> true for an https linkedin.com (any subdomain) /jobs/view/ posting URL. */
export function isLinkedinJob(url) {
  try {
    const u = new URL(String(url ?? ''));
    return u.protocol === 'https:' && /(^|\.)linkedin\.com$/i.test(u.hostname) && u.pathname.startsWith('/jobs/view/');
  } catch {
    return false;
  }
}

/**
 * easyApplyEligibility(row, { now, settings }) -> { ok: true, ageHours } or { ok: false, reason }: whether a LinkedIn
 * Easy Apply card may be filled (or, with the filler off, listed to apply to by hand). row carries what eligibility
 * reads plus easyApply (the card's Easy Apply line), review (flag=review) and linkedinJob (a LinkedIn posting URL).
 */
export function easyApplyEligibility(row, { now, settings = fastLaneSettings() } = {}) {
  const r = row ?? {};
  if (r.triage === null || r.triage === undefined || r.triage === '' || !Number.isFinite(Number(r.triage))) return { ok: false, reason: 'not-pass' };
  if (r.anomaly) return { ok: false, reason: 'anomaly' };
  if (r.review) return { ok: false, reason: 'review' };
  if (r.fitUnknown) return { ok: false, reason: 'fit-unknown' };
  if (r.reposted) return { ok: false, reason: 'reposted' };
  const age = r.postedAt ? ageHours(r.postedAt, now) : null;
  if (age === null) return { ok: false, reason: 'no-age' };
  if (age > settings.windowHours) return { ok: false, reason: 'not-24h' };
  if (!r.easyApply || !(r.linkedinJob ?? isLinkedinJob(r.url))) return { ok: false, reason: 'not-easy-apply' };
  // A card is scored from the card alone, so its triage score must clear the floor as well as its likelihood.
  if (!(Number(r.likelihood) >= settings.minScore) || !(Number(r.triage) >= settings.minScore)) return { ok: false, reason: 'below-floor' };
  return { ok: true, ageHours: age };
}

/**
 * eligibility(row, { now, settings }) -> { ok: true, ageHours } or { ok: false, reason }. row carries triage (a number
 * for a PASS, else null), anomaly, fitUnknown, aggregator, reposted, postedAt and likelihood. The order puts the
 * reasons a person cannot fix (not a PASS, held, reposted, too old) before the one that resolving at the employer fixes.
 */
export function eligibility(row, { now, settings = fastLaneSettings() } = {}) {
  const r = row ?? {};
  if (r.triage === null || r.triage === undefined || r.triage === '' || !Number.isFinite(Number(r.triage))) return { ok: false, reason: 'not-pass' };
  if (r.anomaly) return { ok: false, reason: 'anomaly' };
  if (r.fitUnknown) return { ok: false, reason: 'fit-unknown' };
  if (r.reposted) return { ok: false, reason: 'reposted' };
  const age = r.postedAt ? ageHours(r.postedAt, now) : null;
  if (age === null) return { ok: false, reason: 'no-age' };
  if (age > settings.windowHours) return { ok: false, reason: 'not-24h' };
  // A LinkedIn-hosted row is an aggregator listing: the employer must confirm it before it is presented as live.
  if (r.aggregator) return { ok: false, reason: 'not-at-employer' };
  if (!(Number(r.likelihood) >= settings.minScore)) return { ok: false, reason: 'below-floor' };
  return { ok: true, ageHours: age };
}

const order = (a, b) => band(b.row.likelihood) - band(a.row.likelihood)
  || a.ageHours - b.ageHours
  || Number(b.row.likelihood) - Number(a.row.likelihood)
  || String(a.row.url ?? '').localeCompare(String(b.row.url ?? ''));

/**
 * selectFastLane(rows, { now, settings, cap, easyLeft, pickedToday }) -> { picks, held, handList }. picks are the
 * eligible rows, band then age order, at most min(settings.perDay - pickedToday, cap), each with ageHours; pickedToday is
 * the fast-lane items already planned or submitted this local day (laneUsedToday). With settings.easyApply on, a
 * LinkedIn row that passes easyApplyEligibility is a candidate too (via 'easy-apply') instead of being held
 * 'not-at-employer', sorted with the employer rows and picked while the easy picks stay under
 * min(settings.easyApplyPerDay, easyLeft). held lists every other row posted in the last day with its reason; rows older
 * than a day or with no age are not part of the lane and are not listed. handList is every row passing
 * easyApplyEligibility that was not picked, with its reason ('filler off', 'easy apply cap reached' or 'cap reached'),
 * for the person to apply to by hand on LinkedIn; a 'filler off' row is listed there only, never also held.
 */
export function selectFastLane(rows, { now, settings = fastLaneSettings(), cap = Infinity, easyLeft, pickedToday = 0 } = {}) {
  const ok = [];
  const held = [];
  const handList = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const e = eligibility(row, { now, settings });
    const easy = e.reason === 'not-at-employer' ? easyApplyEligibility(row, { now, settings }) : { ok: false };
    if (e.ok) ok.push({ row, ageHours: e.ageHours });
    else if (easy.ok && settings.easyApply) ok.push({ row, ageHours: easy.ageHours, easy: true });
    else if (easy.ok) handList.push({ row, reason: 'filler off' });
    else if (e.reason !== 'not-24h' && e.reason !== 'no-age') held.push({ row, reason: e.reason });
  }
  ok.sort(order);
  const dayLeft = settings.perDay - (Number.isFinite(Number(pickedToday)) ? Number(pickedToday) : 0);
  const limit = Math.max(0, Math.min(dayLeft, Number.isFinite(Number(cap)) ? Number(cap) : Infinity));
  const easyMax = Math.max(0, Math.min(settings.easyApplyPerDay, Number.isFinite(Number(easyLeft)) ? Number(easyLeft) : Infinity));
  const picks = [];
  let easyPicks = 0;
  for (const { row, ageHours: h, easy } of ok) {
    const reason = picks.length >= limit ? 'cap reached' : easy && easyPicks >= easyMax ? 'easy apply cap reached' : null;
    if (reason) {
      held.push({ row, reason });
      if (easy) handList.push({ row, reason });
      continue;
    }
    if (easy) easyPicks++;
    picks.push(easy ? { ...row, ageHours: h, via: 'easy-apply' } : { ...row, ageHours: h });
  }
  return { picks, held, handList };
}

/**
 * laneUsedToday({ batches, submitted, dropped, today }) -> { picks, easy }: the fast-lane items this local day already
 * used, so fast_lane.per_day and fast_lane.easy_apply_per_day hold for the day and not for one ranking run. batches are
 * the apply batches ({ id, date, items }) dated today plus any batch a submit of today names; submitted lists today's
 * submits as { key, easyApply } (key 'batchId#item', or null for a submit with no batch item); dropped lists the
 * 'batchId#item' keys of dropped items. An item counts once, by batch and item: a fast24 or easy-apply item planned on a
 * batch dated today, or one submitted today, unless it was dropped. An Easy Apply submit with no batch item counts as one
 * more Easy Apply.
 */
export function laneUsedToday({ batches = [], submitted = [], dropped = [], today } = {}) {
  const byId = new Map((Array.isArray(batches) ? batches : []).filter((b) => b && b.id).map((b) => [b.id, b]));
  const gone = new Set(Array.isArray(dropped) ? dropped : []);
  const picks = new Set();
  const easy = new Set();
  const itemOf = (key) => {
    const at = key.lastIndexOf('#');
    return byId.get(key.slice(0, at))?.items?.[Number(key.slice(at + 1)) - 1] ?? null;
  };
  const add = (key, it) => {
    if (!it || gone.has(key)) return;
    if (it.lane === 'fast24') picks.add(key);
    if (it.kind === 'easy-apply') easy.add(key);
  };
  for (const b of byId.values()) {
    if (b.date !== today && !String(b.id).startsWith(`${today}-`)) continue;
    (Array.isArray(b.items) ? b.items : []).forEach((it, i) => add(`${b.id}#${i + 1}`, it));
  }
  (Array.isArray(submitted) ? submitted : []).forEach((s, i) => {
    if (s?.key) add(s.key, itemOf(s.key));
    if (s?.easyApply) easy.add(s.key ?? `submit ${i}`);
  });
  return { picks: picks.size, easy: easy.size };
}

/**
 * catchUpWaitMs(output, now, gapS) -> the milliseconds to wait before checking a catch-up read again, from the
 * earliest time a budget.mjs wait answer names, or null when the answer names none or that time is more than gapS plus
 * CATCH_UP_WAIT_MARGIN_S seconds away. A refusal names no earliest time, so it gives null too.
 */
export const CATCH_UP_WAIT_MARGIN_S = 30;
export function catchUpWaitMs(output, now, gapS) {
  const stamps = String(output ?? '').match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g);
  if (!stamps) return null;
  const t = now instanceof Date ? now.getTime() : Date.parse(now);
  const wait = Date.parse(stamps[stamps.length - 1]) - t;
  if (!Number.isFinite(wait)) return null;
  if (wait > (Number(gapS) + CATCH_UP_WAIT_MARGIN_S) * 1000) return null;
  return Math.max(0, wait);
}

/** whyFast(ageHours) -> 'posted 40m ago (last 24h)' under an hour, else 'posted 3h ago (last 24h)'. */
export function whyFast(hours) {
  const h = Math.max(0, Number(hours) || 0);
  return h < 1 ? `posted ${Math.floor(h * 60)}m ago (last 24h)` : `posted ${Math.floor(h)}h ago (last 24h)`;
}

/** pushPicks(picks, settings) -> the picks strong and new enough for a phone push. */
export function pushPicks(picks, settings = fastLaneSettings()) {
  return (Array.isArray(picks) ? picks : []).filter((p) => Number(p.likelihood) >= settings.pushMinScore && Number(p.ageHours) < settings.pushMaxAgeHours);
}

const validState = (s) => s && typeof s === 'object' && typeof s.day === 'string' && Array.isArray(s.done);

/** catchUpDue(searches, state, day) -> the searches (normalizeSearches shape) not yet read by the catch-up on `day`. */
export function catchUpDue(searches, state, day) {
  const list = Array.isArray(searches) ? searches : [];
  if (!validState(state) || state.day !== day) return list;
  const done = new Set(state.done);
  return list.filter((s) => !done.has(s.key));
}

/** markCatchUp(state, search, day) -> the state with the search read on `day`; a state from another day starts over. */
export function markCatchUp(state, search, day) {
  const done = validState(state) && state.day === day ? state.done : [];
  return { day, done: done.includes(search.key) ? [...done] : [...done, search.key] };
}

/** unchecked(checkbox) -> true unless a pipeline row's checkbox is ticked ('x' or 'X'). */
export const unchecked = (checkbox) => !/^[xX]$/.test(String(checkbox ?? ''));

/**
 * fastSegment({ rows, cards, all, signals, rankJobs, rankOpts, appliedToday, settings, cap, now, easyLeft, pickedToday }): rankJobs
 * (job-rank.mjs, passed in since a shared module imports only node: builtins) over the rows posted in the last day (so holds and company caps apply to them as to any pick), then selectFastLane's floor,
 * employer and band-then-age order over its picks. rows are the ranked rows posted in the last day, cards the Flagged
 * Easy Apply cards posted in the last day (after the same holds and closed check as rows), all every ranked row; signals
 * maps a url to its lane inputs (postedAt, reposted, aggregator, easyApply, review, linkedinJob). With the Easy Apply
 * filler on, the cards rank with the rows; with it off, they are only checked for the hand list, after the same holds
 * and company caps with the fast picks counted. With fast picks, the normal ranking fills the rest of the cap from every
 * other row, the held 24-hour rows included and untagged, with the fast picks counted against each company's daily room.
 * Returns { picks, report (every held 24-hour row with its reason), handList (the Easy Apply cards to apply to by hand,
 * with their reason), normal (the normal rankJobs result, or null with no fast pick) }.
 */
export function fastSegment({ rows = [], cards = [], all = [], signals, rankJobs, rankOpts = {}, appliedToday = new Map(), settings, cap, now, easyLeft, pickedToday = 0 }) {
  if (!rows.length && !cards.length) return { picks: [], report: [], handList: [], normal: null };
  const asLane = (r) => ({ ...r, ...signals.get(r.url), triage: r.triage ?? null });
  const pool = settings.easyApply ? [...rows, ...cards] : rows;
  const ranked = rankJobs(pool, { ...rankOpts, n: pool.length, spares: 0, appliedToday });
  const sel = selectFastLane(ranked.picks.map(asLane), { now, settings, cap, easyLeft, pickedToday });
  const fields = ({ row, reason }) => ({ company: row.company, title: row.title, url: row.url, likelihood: row.likelihood, ageHours: ageHours(row.postedAt, now), reason });
  const report = [
    ...sel.held,
    ...ranked.held.map((r) => ({ row: asLane(r), reason: r.anomaly ? 'anomaly' : 'company in process' })),
    ...ranked.bench.map((r) => ({ row: asLane(r), reason: 'company cap reached' })),
  ].map(fields);
  const raised = new Map(appliedToday);
  for (const p of sel.picks) raised.set(p.key, (raised.get(p.key) ?? 0) + 1);
  const handList = sel.handList.map(fields);
  if (!settings.easyApply && cards.length) {
    const checked = rankJobs(cards, { ...rankOpts, n: cards.length, spares: 0, appliedToday: raised });
    for (const r of checked.picks.map(asLane)) if (easyApplyEligibility(r, { now, settings }).ok) handList.push(fields({ row: r, reason: 'filler off' }));
  }
  if (!sel.picks.length) return { picks: [], report, handList, normal: null };
  const taken = new Set(sel.picks.map((p) => p.url));
  const normal = rankJobs(all.filter((r) => !taken.has(r.url)), { ...rankOpts, n: Math.max(0, cap - sel.picks.length), appliedToday: raised });
  return { picks: sel.picks, report, handList, normal };
}

const fixed = (n) => (n !== null && n !== undefined && n !== '' && Number.isFinite(Number(n)) ? Number(n).toFixed(1) : '?');
const hoursText = (h) => (h < 1 ? `${Math.floor(h * 60)}m` : `${Math.floor(h)}h`);

/** reasonWords(reason, minScore, likelihood) -> the plain words a held or hand-list row is listed with. */
export function reasonWords(reason, minScore, likelihood) {
  const words = {
    'not-at-employer': 'not confirmed at the employer yet',
    'below-floor': `below the ${fixed(minScore)} floor (${fixed(likelihood)})`,
    'cap reached': 'cap reached',
    'company cap reached': 'company cap reached for today',
    'company in process': 'held company (you are in process there)',
    anomaly: 'held for your review (the posting text addressed the AI)',
    'fit-unknown': 'fit unknown (no job text)',
    reposted: 'reposted (not a new opening)',
    'not-pass': 'not a triage PASS',
    closed: 'the posting closes date has passed',
    review: 'held for your review (flag=review)',
    'easy apply cap reached': 'Easy Apply cap reached for today',
    'filler off': 'Easy Apply filler off',
  };
  return words[reason] ?? reason;
}

/**
 * laneLines({ picks, held, handList, minScore }) -> { lines, keys }: the digest block's pick, hand-list and held lines
 * (the none-qualified line when there are none), and one key per listed row naming where it is listed. The host adds its
 * reply-rate and card-age lines after these.
 */
export function laneLines({ picks = [], held = [], handList = [], minScore = FAST_LANE_DEFAULTS.minScore } = {}) {
  const easy = (p) => (p.via === 'easy-apply' ? 'Easy Apply (filled in your Chrome; you click Submit application; not confirmed at the employer): ' : '');
  const lines = [
    ...picks.map((p) => `${easy(p)}${p.company} | ${p.title} | posted ${hoursText(p.ageHours)} ago | likelihood ${fixed(p.likelihood)} | ${p.url}`),
    ...handList.map((h) => `apply by hand on LinkedIn (not confirmed at the employer): ${h.company} | ${h.title} | posted ${hoursText(h.ageHours)} ago | ${h.url}`),
    ...held.map((h) => `held: ${h.company} | ${h.title}: ${reasonWords(h.reason, minScore, h.likelihood)}`),
  ];
  if (!lines.length) lines.push('none qualified: no LinkedIn posting of the last 24 hours passed the fast lane');
  // A card moving from the hand list to an Easy Apply pick is a new block, so each key names where the row is listed.
  const keys = [...picks.map((p) => `${p.via === 'easy-apply' ? 'easy' : 'pick'} ${p.url}`), ...handList.map((h) => `hand ${h.url}`), ...held.map((h) => `held ${h.url}`)];
  return { lines, keys };
}

/**
 * laneFingerprint(keys) -> the digest dedup fingerprint of laneLines keys: a block is appended only when it differs from
 * the last block written that day, so an hourly run that lists the same rows in the same places adds nothing.
 */
export const laneFingerprint = (keys) => createHash('sha256').update((Array.isArray(keys) ? keys : []).join('\n')).digest('hex');

// LinkedIn page chrome that renders around or in place of the job body. The AGENTS.md LinkedIn JD loading guard counts
// none of it as a job description, so it is removed before the words are counted.
const PAGE_CHROME = /\b(?:sign in(?: to see more)?|join now|see more|show more|show less|loading|easy apply|apply|save|dismiss|promoted|reposted|about the job)\b|\.{2,}|…/gi;
// The heading LinkedIn puts above the job description. The top card above it (title, company, location, posted age,
// applicant count, Easy Apply, Save) and the nav bar render while the body is still a grey placeholder, so only the
// text under this heading counts as the job description.
const JD_HEADING = /^about the job$/i;
// Lines that start the sections LinkedIn renders below the job description: the hiring team, the collapse control, the
// similar-jobs and premium panels, and the footer.
const JD_END = /^(?:meet the hiring team|people you can reach out to|show more|show less|see more|set alert for similar jobs|similar jobs|people also viewed|more jobs|looking for talent\??|job search faster with premium|accessibility|talent solutions|community guidelines|privacy & terms|linkedin corporation ©.*)$/i;
// Side panels LinkedIn can render between the heading and the description (benefits, Premium insights, the profile
// match blocks). They end the section, so their lines never count as job-description words.
const JD_PANEL = /^(?:featured benefits|benefits found in job post|(?:exclusive )?job seeker insights|see how you compare to .*|try premium.*|.*exclusive features with premium\.?|show match details|am i a good fit(?: for this job)?\??|how your profile and resume fit this job|pay found in job post|applicants for this job|\d+ of \d+ skills? match.*|skills? match(?:ed)?:? .*|skills: .*\+\d+ more)$/i;
// "About the company" and a bare "About" are also lines a description can start with, so they end the section only when
// LinkedIn's company card (followers, Follow, an employee range) or its footer comes right after them.
const COMPANY_HEADING = /^about the company$/i;
const COMPANY_CARD = /^(?:[\d,.]+k?\s+followers|follow)$|(?:^|·\s*)\d[\d,]*(?:\s*-\s*\d[\d,]*|\+)?\s+employees(?:\s*·|$)/i;
const FOOTER_START = /^about$/i;
const FOOTER_NEXT = /^(?:accessibility|talent solutions|community guidelines|careers|privacy & terms)$/i;
// Top-card and nav-bar lines: the posted age or applicant count next to a middle dot, and the nav entries. A section
// holding one is a page capture with a heading put above it, not the description LinkedIn renders under the heading.
const TOP_CARD = /·.*\b(?:\d+|an?)\s+(?:minute|hour|day|week|month)s?\s+ago\b|\bover\s+\d[\d,]*\s+(?:applicants|people clicked apply)\b|^(?:skip to main content|my network|messaging|notifications)$/i;
// Twelve words is under the shortest job description the fixtures and proofs carry under the heading (19 words); the
// body of a page whose description has not loaded holds only a loading placeholder there.
export const JD_MIN_WORDS = 12;

const jdWords = (text) => String(text ?? '').replace(PAGE_CHROME, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'+#.-]*/gu) ?? [];

const sectionEnd = (lines, i) => {
  const l = lines[i];
  if (JD_END.test(l)) return 'end';
  if (JD_PANEL.test(l)) return 'panel';
  const next = lines.slice(i + 1, i + 4);
  if (COMPANY_HEADING.test(l) && next.some((n) => COMPANY_CARD.test(n))) return 'end';
  if (FOOTER_START.test(l) && FOOTER_NEXT.test(next[0] ?? '')) return 'end';
  return null;
};

// jdSection(text) -> { body, panel } for the text under the first "About the job" heading line, where panel names the
// side panel that ended it (or null); null when the text has no such heading.
function jdSection(text) {
  const lines = String(text ?? '').split(/\r?\n/).map(clean);
  const start = lines.findIndex((l) => JD_HEADING.test(l));
  if (start === -1) return null;
  for (let i = start + 1; i < lines.length; i += 1) {
    const kind = sectionEnd(lines, i);
    if (kind) return { body: lines.slice(start + 1, i).join('\n'), panel: kind === 'panel' ? lines[i] : null };
  }
  return { body: lines.slice(start + 1).join('\n'), panel: null };
}

/**
 * jdBody(text) -> the text under the first "About the job" heading line, up to the first line of a section or side
 * panel LinkedIn renders below or beside the job description; null when the text has no such heading.
 */
export function jdBody(text) {
  return jdSection(text)?.body ?? null;
}

/**
 * jdBodyProblem(text, { pasted }) -> null when the posting text holds a job description, else why not: empty, only page
 * chrome (a sign-in or loading placeholder), under JD_MIN_WORDS words once the chrome is removed, no "About the job"
 * heading, or a section under that heading that is a loading placeholder, holds the top card or nav bar, ends at a side
 * panel, or is under JD_MIN_WORDS words. The top card, nav bar and footer around the heading are never counted.
 * pasted is set only for job text the person pasted in chat, never for a page capture: it needs no heading (with one,
 * only the section under it counts), and every other check still applies.
 */
export function jdBodyProblem(text, { pasted = false } = {}) {
  const raw = String(text ?? '');
  if (!raw.trim()) return 'the posting text is empty';
  const words = jdWords(raw);
  if (!words.length) return 'the posting text is only page chrome (a sign-in or loading placeholder)';
  if (words.length < JD_MIN_WORDS) return `the posting text has ${words.length} word(s) of job description, under ${JD_MIN_WORDS}`;
  const section = jdSection(raw);
  if (section === null && !pasted) return 'the posting text has no "About the job" heading, so the job description itself was not captured (a title, company, location, applicant count and Apply button are not a job description)';
  const { body, panel } = section ?? { body: raw, panel: null };
  const where = section ? 'the "About the job" section' : 'the pasted text';
  if (body.split('\n').some((l) => TOP_CARD.test(clean(l)))) return `${where} holds LinkedIn's top card or nav bar (a posted age, an applicant count or a menu line), so it is a page capture, not the job description`;
  const bodyWords = jdWords(body);
  if (panel && bodyWords.length < JD_MIN_WORDS) return `${where} has ${bodyWords.length} word(s) before LinkedIn's "${panel}" panel, under ${JD_MIN_WORDS}, so the job description has not loaded under the heading`;
  if (!bodyWords.length) return `${where} is only page chrome (a loading placeholder)`;
  if (bodyWords.length < JD_MIN_WORDS) return `${where} has ${bodyWords.length} word(s), under ${JD_MIN_WORDS}`;
  return null;
}

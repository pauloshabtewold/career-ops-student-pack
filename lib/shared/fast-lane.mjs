// Shared module. Source of truth: career-ops-student-pack lib/shared/fast-lane.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// LinkedIn last-24-hours fast lane: reads a LinkedIn card's age, Easy Apply and Reposted lines, decides which Pending
// rows posted in the last day go to the front of the daily ranked list, and keeps the once-a-day catch-up state. Every
// function takes the time as an argument and reads no file, so each host decides where its state and clock come from.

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

/** fastLaneSettings(block) -> { enabled, windowHours, minScore, perDay, pushMinScore, pushMaxAgeHours } from config. */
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
  };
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
 * selectFastLane(rows, { now, settings, cap }) -> { picks, held }. picks are the eligible rows, band then age order,
 * at most min(settings.perDay, cap), each with ageHours. held lists every other row posted in the last day with its
 * reason; rows older than a day or with no age are not part of the lane and are not listed.
 */
export function selectFastLane(rows, { now, settings = fastLaneSettings(), cap = Infinity } = {}) {
  const ok = [];
  const held = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const e = eligibility(row, { now, settings });
    if (e.ok) ok.push({ row, ageHours: e.ageHours });
    else if (e.reason !== 'not-24h' && e.reason !== 'no-age') held.push({ row, reason: e.reason });
  }
  ok.sort(order);
  const limit = Math.max(0, Math.min(settings.perDay, Number.isFinite(Number(cap)) ? Number(cap) : Infinity));
  const picks = ok.slice(0, limit).map(({ row, ageHours: h }) => ({ ...row, ageHours: h }));
  for (const { row } of ok.slice(limit)) held.push({ row, reason: 'cap reached' });
  return { picks, held };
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

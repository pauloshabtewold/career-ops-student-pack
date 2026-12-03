// Shared module. Source of truth: career-ops-student-pack lib/shared/outreach-plan.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Who to contact, on which channel, what kind of message, and when. Outreach warms companies ranked warmFrom to warmTo
// (11 to 50) now so a referral is ready when their jobs reach the top ten, and runs each day until every company the
// queue reaches within a week has a contact in progress. Contacts go in a fixed order (someone known, a university
// recruiter, an alumni engineer, an early-career engineer, a hiring manager only when the posting names one), and inside
// a kind a moderately weak tie (a second-degree contact with a few mutual connections) comes first, the tie strength
// that led to the most job moves in the 2022 LinkedIn field experiment. Times are scheduling only: a send still needs its
// approved batch item. Pure: no file, clock or network access; the caller passes now and the time zones.

export const CONTACT_ORDER = Object.freeze(['known', 'university-recruiter', 'alumni-engineer', 'early-career-engineer', 'hiring-manager']);
export const WARM_FROM = 11;
export const WARM_TO = 50;
export const HORIZON_DAYS = 7;
// A referral likely to come gets this many days before the job is applied to cold.
export const HOLD_MAX_DAYS = 3;
// A posting this old is applied to now unless a warm contact is already in progress.
export const APPLY_NOW_AGE_DAYS = 7;

const DAY_MS = 86400000;
const lower = (s) => String(s ?? '').trim().toLowerCase();
const companyOf = (r) => lower(r.companyKey ?? r.company);

const RECRUITER = /\b(recruit\w*|talent|sourcer|university relations|campus|early (?:career|talent) (?:recruit|program)\w*)\b/i;
const UNIVERSITY = /\b(university|campus|early career|early talent|emerging talent|new grad|graduate|intern(?:ship)?s?)\b/i;
const ENGINEER = /\b(engineer\w*|developer|sde|swe|scientist|programmer|analyst|designer|technician)\b/i;
const SENIOR = /\b(senior|sr\.?|staff|principal|lead|manager|director|head|vp|architect|distinguished|fellow)\b/i;
const MANAGER = /\b(hiring manager|engineering manager|manager|director|head of|team lead)\b/i;

// The contact kind, or null when the person fits none of the five. c: { name, headline, known, school, degree,
// mutual, years }. school is the user's school; an alumnus is a contact whose school field or headline names it.
// postingManager is the hiring manager the posting names ('' when it names none): only that person is a hiring-manager
// contact, so outreach never cold-messages a manager the posting does not point to.
export function contactKind(c, { school = '', postingManager = '' } = {}) {
  if (c?.known) return 'known';
  const head = String(c?.headline ?? c?.role ?? '');
  if (RECRUITER.test(head)) return UNIVERSITY.test(head) ? 'university-recruiter' : null;
  const alum = Boolean(school) && (lower(c?.school).includes(lower(school)) || lower(head).includes(lower(school)));
  if (postingManager && lower(c?.name) === lower(postingManager)) return 'hiring-manager';
  if (MANAGER.test(head) && !ENGINEER.test(head.replace(MANAGER, ''))) return null;
  if (!ENGINEER.test(head)) return null;
  if (alum) return 'alumni-engineer';
  const early = !SENIOR.test(head) && (c?.years === undefined || c?.years === null || Number(c.years) <= 3);
  return early ? 'early-career-engineer' : null;
}

// Higher is better. Second degree with 1 to 10 mutual connections is the moderately weak tie that does best; a
// first-degree tie is strong (it sits in the known lane anyway); third degree or no mutuals is the weakest.
export function tieScore(c) {
  const degree = Number(c?.degree ?? 0);
  const mutual = Number(c?.mutual ?? 0);
  if (degree === 2 && mutual >= 1 && mutual <= 10) return 3;
  if (degree === 2) return 2;
  if (degree === 1) return 1;
  return mutual > 0 ? 1 : 0;
}

// Candidates in contact order with their kind; people with no kind are left out.
export function rankContacts(candidates = [], opts = {}) {
  return candidates
    .map((c, i) => ({ ...c, kind: contactKind(c, opts), i }))
    .filter((c) => c.kind)
    .sort((a, b) => CONTACT_ORDER.indexOf(a.kind) - CONTACT_ORDER.indexOf(b.kind) || tieScore(b) - tieScore(a) || a.i - b.i)
    .map(({ i, ...c }) => c);
}

// Channel of a contact: a recruiter with a sourced address gets email; everyone else LinkedIn. A company may hold one
// active contact per channel, so the recruiter email and one engineer on LinkedIn go out at the same time.
export const channelFor = (c) => (/recruiter/.test(c.kind ?? '') && c.email ? 'email' : 'linkedin');

// At most one new contact per company per channel, in the order given, skipping a company and channel that already has
// an active contact (activeChannels: Set of "<company>|<channel>").
export function onePerChannel(items = [], activeChannels = new Set()) {
  const taken = new Set(activeChannels);
  return items.filter((it) => {
    const key = `${companyOf(it)}|${it.channel}`;
    if (taken.has(key)) return false;
    taken.add(key);
    return true;
  });
}

// The distinct companies of queue rows ranked warmFrom..warmTo (1-based), in rank order.
export function warmTargets(queue = [], { warmFrom = WARM_FROM, warmTo = WARM_TO } = {}) {
  const seen = new Set();
  const out = [];
  queue.slice(warmFrom - 1, warmTo).forEach((row) => {
    const key = companyOf(row);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(row);
  });
  return out;
}

// Whether outreach is a week ahead of the queue: every company from rank warmFrom to the rank the queue reaches in
// horizonDays (appsPerDay a day) has a contact in progress (warmed: Set of lowercase company names or keys).
// { ahead, missing } lists the companies still to warm, nearest first.
export function outreachAhead({ queue = [], appsPerDay = 10, warmed = new Set(), warmFrom = WARM_FROM, horizonDays = HORIZON_DAYS }) {
  const reach = Math.max(warmFrom - 1, appsPerDay * horizonDays);
  const missing = warmTargets(queue, { warmFrom, warmTo: reach }).filter((r) => !warmed.has(companyOf(r)));
  return { ahead: missing.length === 0, missing };
}

// The LinkedIn send budget for a day: half for today's applications, half for warm-up. A half the day cannot use (fewer
// same-day contacts than its share) goes to warm-up, never past the total.
export function splitBudget(total, sameDayWanted) {
  const t = Math.max(0, Math.floor(total));
  const half = Math.ceil(t / 2);
  const sameDay = Math.min(half, Math.max(0, Math.floor(sameDayWanted)));
  return { sameDay, warmup: t - sameDay };
}

// The LinkedIn message kind for a contact: connect (no note) before they accepted; for today's application a direct
// same-day message that may ask for the referral at once; a warm-up opener that asks advice only; and a referral ask by
// job id only after the contact replied while the company has an open posting.
export function linkedinKind({ accepted = false, replied = false, messaged = false, sameDay = false, jobId = '' } = {}) {
  if (!accepted) return 'connect';
  if (sameDay && !messaged) return 'same-day';
  if (!messaged) return 'advice';
  if (replied && jobId) return 'referral-ask';
  return 'wait';
}

// ---- Time zones (Intl only; no clock reads)

const PARTS = (timeZone) =>
  new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });

// Wall clock parts of an instant in a zone: { date: 'YYYY-MM-DD', hour, minute, weekday: 0 (Sun) .. 6 }.
export function zonedParts(ms, timeZone = 'UTC') {
  const p = Object.fromEntries(PARTS(timeZone).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute), weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}

// The instant (ms) of a wall-clock date and HH:MM in a zone. Two passes settle the zone offset across a DST change.
export function zonedMs(date, hhmm, timeZone = 'UTC') {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let ms = want;
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(ms, timeZone);
    const [py, pmo, pd] = p.date.split('-').map(Number);
    ms += want - Date.UTC(py, pmo - 1, pd, p.hour, p.minute);
  }
  return ms;
}

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const hhmmOf = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

// n send times spread evenly through [start, end) of date in timeZone, none before nowMs: ISO strings, earliest first.
// When the rest of today's window is too short for the gap, later items move to the next day's window.
export function spreadTimes(n, { date, nowMs = -Infinity, start = '09:00', end = '20:00', timeZone = 'UTC', minGapMin = 20 } = {}) {
  const out = [];
  let day = date;
  for (let guard = 0; out.length < n && guard < 30; guard++, day = addDays(day, 1)) {
    const open = Math.max(zonedMs(day, start, timeZone), nowMs);
    const close = zonedMs(day, end, timeZone);
    if (close - open < minGapMin * 60000) continue;
    const fit = Math.floor((close - open) / (minGapMin * 60000));
    const k = Math.min(n - out.length, fit);
    const step = (close - open) / k;
    for (let i = 0; i < k; i++) out.push(new Date(Math.round(open + step * i + step / 2)).toISOString());
  }
  return out;
}

// Kinds sent at once whatever the hour: a thank-you and an answer to an interview invite should not wait for a morning.
export const IMMEDIATE_EMAIL = Object.freeze(['thanks', 'invite-reply']);

// Earliest send time for an email: a weekday morning (start..end) in the recipient's time zone, or nowMs for a thank-you
// or an invite reply. Returns an ISO string.
export function emailNotBefore({ nowMs, timeZone = 'UTC', kind = 'intro', start = '08:30', end = '10:30' }) {
  if (IMMEDIATE_EMAIL.includes(kind)) return new Date(nowMs).toISOString();
  let day = zonedParts(nowMs, timeZone).date;
  for (let i = 0; i < 8; i++, day = addDays(day, 1)) {
    const weekday = zonedParts(zonedMs(day, '12:00', timeZone), timeZone).weekday;
    if (weekday === 0 || weekday === 6) continue;
    const open = zonedMs(day, start, timeZone);
    const close = zonedMs(day, end, timeZone);
    if (nowMs >= close) continue;
    return new Date(Math.max(open, nowMs)).toISOString();
  }
  return new Date(nowMs).toISOString();
}

// Proposed call times: count slots on Tuesday to Thursday mid-morning (prefs.hours overrides), never the last slot of a
// day, at least bufferMin apart from busy ranges ([{start, end}] ISO) and from each other. ISO strings.
export function proposeTimes({ nowMs, timeZone = 'UTC', count = 3, hours = ['10:00', '10:30', '11:00', '11:30'], days = [2, 3, 4], durationMin = 30, bufferMin = 30, busy = [], leadHours = 24 }) {
  const usable = hours.length > 1 ? hours.slice(0, -1) : hours;
  const blocked = busy.map((b) => [Date.parse(b.start) - bufferMin * 60000, Date.parse(b.end) + bufferMin * 60000]);
  const out = [];
  let day = zonedParts(nowMs, timeZone).date;
  for (let i = 0; i < 21 && out.length < count; i++, day = addDays(day, 1)) {
    const weekday = zonedParts(zonedMs(day, '12:00', timeZone), timeZone).weekday;
    if (!days.includes(weekday)) continue;
    for (const h of usable) {
      const s = zonedMs(day, h, timeZone);
      const e = s + durationMin * 60000;
      if (s < nowMs + leadHours * 3600000) continue;
      if (blocked.some(([bs, be]) => s < be && e > bs)) continue;
      out.push(new Date(s).toISOString());
      blocked.push([s - bufferMin * 60000, e + bufferMin * 60000]);
      break;
    }
  }
  return out;
}

// ---- Apply now or wait

const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

// Whether to hold a job's application for a referral: { hold, until, reason }. A referral already made applies now. A
// referral counts as likely after a referral ask (askedOn) or while a fresh connection request is pending (connectOn,
// when holdOnConnect); either holds for at most HOLD_MAX_DAYS from that date. A posting APPLY_NOW_AGE_DAYS or older
// with no warm contact applies now. postedDays is the posting's age in days (null when unknown).
export function holdDecision({ today, postedDays = null, askedOn = null, connectOn = null, warm = false, referred = false, holdOnConnect = true }) {
  if (referred) return { hold: false, until: null, reason: 'referral ready' };
  const window = (since) => (since && daysBetween(since, today) < HOLD_MAX_DAYS ? addDays(since, HOLD_MAX_DAYS) : null);
  const asked = window(askedOn);
  if (asked) return { hold: true, until: asked, reason: `referral asked ${askedOn}; wait until ${asked}` };
  const old = postedDays !== null && postedDays >= APPLY_NOW_AGE_DAYS;
  if (old && !warm) return { hold: false, until: null, reason: `posting is ${postedDays} days old with no warm contact; apply now` };
  const connect = holdOnConnect && !warm && !old ? window(connectOn) : null;
  if (connect) return { hold: true, until: connect, reason: `connection request ${connectOn} may become a referral; wait until ${connect}` };
  return { hold: false, until: null, reason: 'no referral likely; apply now' };
}

// The job id a referral ask names: a req, job id or requisition note first, else the id in the posting URL (Greenhouse
// /jobs/<n> or gh_jid, Workday R-12345, LinkedIn /jobs/view/<n>, a Lever or Ashby UUID, a trailing number of 5 or more
// digits). '' when there is none, and then no referral ask is drafted.
export function jobIdOf({ url = '', notes = '' } = {}) {
  const note = /\b(?:req(?:uisition)?|job ?id|ref)\s*[=:#]?\s*([A-Za-z]{0,3}[-_]?\d[\w-]*)/i.exec(String(notes))?.[1];
  if (note) return note;
  const u = String(url);
  const tries = [/[?&]gh_jid=(\d+)/, /\/jobs\/view\/(\d+)/, /\/jobs\/(\d{4,})/, /[_/](J?R-?\d{4,})(?:[/?_-]|$)/i, /\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i, /\/(\d{5,})(?:[/?#]|$)/];
  for (const re of tries) {
    const m = re.exec(u);
    if (m) return m[1];
  }
  return '';
}

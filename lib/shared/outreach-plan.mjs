// Shared module. Source of truth: career-ops-student-pack lib/shared/outreach-plan.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Who to contact, on which channel, what kind of message, and when. Outreach warms companies ranked warmFrom to warmTo
// (11 to 50) now so a referral is ready when their jobs reach the top ten, and runs each day until every company the
// queue reaches within a week has a contact in progress. Contacts go in a fixed order (someone known, a university
// recruiter, an alumni engineer, a technical recruiter or talent acquisition partner, an early-career engineer, a senior
// or staff engineer, a hiring manager only when the posting names one or the manager's headline names the posting's
// team), and inside
// a kind a moderately weak tie (a second-degree contact with a few mutual connections) comes first, the tie strength
// that led to the most job moves in the 2022 LinkedIn field experiment. Times are scheduling only: a send still needs its
// approved batch item. Pure: no file, clock or network access; the caller passes now and the time zones.

import { createHash } from 'node:crypto';

export const CONTACT_ORDER = Object.freeze(['known', 'university-recruiter', 'alumni-engineer', 'recruiter', 'early-career-engineer', 'senior-engineer', 'hiring-manager']);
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
const UNIVERSITY = /\b(university|campus|early careers?|early talent|emerging talent|new grad|graduate|intern(?:ship)?s?)\b/i;
// A software builder: software engineer or developer, software development engineer (Amazon's SDE, SDE II, SDE in
// Test), SWE, SDE, SDET, developer, programmer, QA automation, and the
// software specialties (product, backend, frontend, full stack, mobile, platform ...) named before "engineer". An analyst,
// designer, technician, sales engineer or an engineer of another field is no engineer contact.
const SOFTWARE_FIELD = String.raw`software|product|back[- ]?end|front[- ]?end|full[- ]?stack|mobile|ios|android|web|platform|infrastructure|cloud|devops|site reliability|machine learning|ml|ai|data`;
const ENGINEER = new RegExp(String.raw`\b(?:(?:${SOFTWARE_FIELD})\s+(?:engineer\w*|developer)|software\s+development\s+engineer\w*|swe|sdes?|sdet|developers?|programmers?|qa automation|test automation engineer\w*)\b`, 'i');
// A recruiter for technical hiring outside the university program: a technical, engineering or software recruiter, or
// talent acquisition.
const TECH_RECRUITER = /\b(?:(?:technical|technology|tech|engineering|software|it)\s+(?:recruit\w*|sourcer)|talent acquisition)\b/i;
// A plain recruiter, recruiting, sourcer or talent partner title ("Recruiter at Acme", "Sourcer", "Recruiting
// Coordinator", "Talent Partner, Engineering"), unless it names hiring outside software (an executive, sales, clinical or
// retail recruiter).
const PLAIN_RECRUITER = /\b(?:recruiter|recruiting|sourcer|talent (?:acquisition )?partner)\b/i;
const NON_TECH_RECRUITER = /\b(?:executive|sales|gtm|go-to-market|nurs\w*|clinical|medical|healthcare|retail|hourly|warehouse|store|finance|legal|marketing|manufacturing)\s+(?:recruit\w*|sourc\w*|talent)/i;
// Member of Technical Staff, a software title at many labs; its "staff" is no seniority.
const MTS = /\bmember of (?:the )?technical staff\b/i;
// "Engineer" opening a headline segment before an at/@ employer: "Engineer at Acme", "Senior Engineer II @ Acme". It
// counts only when that employer is the company the person was found under.
// "Engineering at Acme" or "Engineering @ Acme" (a team named instead of a title) counts the same way.
const BARE_ENGINEER = /(?:^|[|,·•/(])\s*(?:(?:senior|sr\.?|staff|principal|lead)\s+)*engineer(?:ing)?(?:\s+(?:i{1,3}|iv|[1-4]))?\s*(?:\bat\b|@)/i;
// A tech lead is a senior engineer who still writes code: an engineer contact (the senior-engineer lane), unless the
// headline names a team of the posting, which makes them its hiring manager.
const TECH_LEAD = /\btech(?:nical)?[- ]lead\b/i;
// A tech lead or a product developer counts as an engineer only when the rest of the headline names software work
// ("Tech Lead, Software Engineer"): "Technical Lead, Mechanical Engineering" or an apparel "Product Developer" do not.
const SOFTWARE_WORD = /\b(?:engineers?|developers?|software|swe)\b/i;
const PRODUCT_DEVELOPER = /\bproduct\s+developers?\b/i;
const softwareBeside = (head, re) => SOFTWARE_WORD.test(head.replace(re, ' '));
// A senior individual contributor: kept as a fallback engineer lane after early-career peers. Managers, directors,
// architects and fellows are no peer contact.
const SENIOR_IC = /\b(senior|sr\.?|staff|principal|lead)\b/i;
const NOT_PEER = /\b(manager|director|head|vp|architect|distinguished|fellow)\b/i;
// A people or team leader title: manager, lead or head of.
const LEADER_AT = /\b(manager|lead|head of)\b/i;
const MANAGER = /\b(hiring manager|engineering manager|manager|director|head of|team lead)\b/i;
// Only people who work at the company full time now can refer (modes/outreach.md): an intern or co-op (not a recruiter
// "for Intern and New Grad roles", "of interns" or an "Intern & Co-op Hiring" program), part-time staff and former
// employees are no contact. INTERNSHIP is checked only for engineers, since a recruiter headline names internships it
// recruits for.
const PROGRAM_AFTER = String.raw`(?:\s*(?:and|&|/|,|\+)\s*(?:new grad(?:uate)?s?|co-?ops?|interns?|internships?|early careers?|university))*\s*(?:recruit|program|hiring|talent|roles?|positions?|candidates?|students?)`;
const NOT_STAFF = new RegExp(String.raw`\b(?:intern|co-?op)\b(?!${PROGRAM_AFTER})|\bpart[- ]?time\b|\bretired\b`, 'i');
// A former or ex- tag: "Former SWE at Acme", "ex-Acme". It refuses only when it names the company the person was found
// under, or when no "at"/"@" mention names that company now, so "Software Engineer at Acme | ex-Google" is current staff.
const FORMER = /(?:\bformer(?:ly)?\b|(?:^|[\s(/|,])ex-)([^|,·•/()]*)/gi;
const INTERNSHIP = /\binternships?\b/i;
const squashed = (s) => lower(s).replace(/[^a-z0-9]/g, '');
// Brands that hire under another name than the company record: a contact at AWS works for Amazon. Squashed names.
const ALIASES = [['amazon', 'aws', 'amazonwebservices'], ['meta', 'facebook', 'instagram', 'whatsapp'], ['google', 'alphabet', 'youtube', 'deepmind'], ['microsoft', 'linkedin', 'github']];
const brand = (s) => s.replace(/(?:inc|llc|ltd|corp|corporation|com|co)$/, '');
const sameEmployer = (named, own) =>
  Boolean(own && named) && (named.includes(own) || own.includes(named) || ALIASES.some((set) => set.includes(brand(named)) && set.includes(brand(own))));
// The employers a headline names: every "@ X", and every "at X" except before a short list of lowercase words that
// never start an employer's name ("at scale", "at the edge", "at a startup"). Employers can start lowercase (eBay, iRobot,
// bp), so a lowercase word alone does not rule one out. The list is matched case-sensitively, so "at The Home Depot" and
// "at Scale AI" still name an employer.
const NOT_EMPLOYER = /^(?:scale|the|a|an|large|heart|home|work|speed|night|least|edge)\b/;
function employers(head) {
  return [...String(head).matchAll(/(?:^|\s)(?:([Aa]t)\b|@)\s*([^|,·•/()]+)/g)].filter((m) => !m[1] || !NOT_EMPLOYER.test(m[2].trim())).map((m) => squashed(m[2]));
}
// True when the headline names employers and none of them is the company the person was found under.
function elsewhere(head, company) {
  const own = squashed(company);
  const named = employers(head).filter(Boolean);
  return Boolean(own) && named.length > 0 && !named.some((n) => sameEmployer(n, own));
}
// True when a former or ex- tag rules the person out (see FORMER).
function former(head, company) {
  const tags = [...String(head).matchAll(FORMER)];
  if (!tags.length) return false;
  const own = squashed(company);
  if (!own) return true;
  return tags.some((m) => sameEmployer(squashed(m[1]), own)) || !employers(head).some((n) => sameEmployer(n, own));
}

// Words of a posting title that say nothing about its team or function.
const GENERIC_TITLE = new Set(['software', 'engineer', 'engineers', 'engineering', 'developer', 'development', 'senior', 'sr', 'junior', 'jr', 'staff', 'principal', 'lead', 'manager', 'intern', 'interns', 'internship', 'co', 'op', 'new', 'grad', 'graduate', 'graduates', 'entry', 'level', 'early', 'career', 'careers', 'university', 'campus', 'the', 'and', 'for', 'with', 'of', 'in', 'on', 'to', 'at', 'ii', 'iii', 'iv', 'summer', 'fall', 'spring', 'winter', 'full', 'time', 'part', 'remote', 'hybrid', 'onsite', 'us', 'usa', 'role', 'position', 'associate', 'team', 'program']);
// The team and function words of a posting title ("Software Engineer, Payments Platform" -> payments, platform).
export function teamWords(title) {
  return [...new Set(lower(title).split(/[^a-z0-9+#]+/).filter((w) => w.length >= 2 && !GENERIC_TITLE.has(w) && !/^\d+$/.test(w)))];
}
const namesTeam = (head, title) => teamWords(title).some((w) => new RegExp(`(?:^|[^a-z0-9])${w.replace(/[+#]/g, '\\$&')}(?![a-z0-9])`, 'i').test(head));

// The contact kind, or null when the person fits none of the seven. c: { name, company, headline, known, school, degree,
// mutual, years }. school is the user's school; an alumnus is a contact whose school field or headline names it.
// postingManager is the hiring manager the posting names ('' when it names none); postingTitle is the posting's title. A
// manager, lead or head-of headline that names the company the person was found under is a hiring-manager contact only
// when it also names a team or function word of the posting title (LEADER_AT, teamWords); a manager headline that names
// no employer or another team stays out. A plain recruiter or sourcer headline is a recruiter. A software or product
// engineer, a tech lead, a Member of Technical Staff, or an "Engineer at <company>" or "Engineering @ <company>" headline
// is an engineer: early-career when no senior word
// and at most 3 years, else a senior-engineer fallback. company is the company the person was found under; a headline
// that names another employer is no contact there.
export function contactKind(c, { school = '', postingManager = '', postingTitle = '' } = {}) {
  if (c?.known) return 'known';
  const head = String(c?.headline ?? c?.role ?? '');
  if (NOT_STAFF.test(head) || former(head, c?.company) || elsewhere(head, c?.company)) return null;
  if (RECRUITER.test(head)) {
    if (UNIVERSITY.test(head)) return 'university-recruiter';
    return TECH_RECRUITER.test(head) || (PLAIN_RECRUITER.test(head) && !NON_TECH_RECRUITER.test(head)) ? 'recruiter' : null;
  }
  const alum = Boolean(school) && (lower(c?.school).includes(lower(school)) || lower(head).includes(lower(school)));
  if (postingManager && lower(c?.name) === lower(postingManager)) return 'hiring-manager';
  const own = squashed(c?.company);
  const atOwn = Boolean(own) && employers(head).some((n) => sameEmployer(n, own));
  if (LEADER_AT.test(head) && atOwn && namesTeam(head, postingTitle)) return 'hiring-manager';
  if (MANAGER.test(head) && !ENGINEER.test(head.replace(MANAGER, ''))) return null;
  const engineer = ENGINEER.test(head) && (!PRODUCT_DEVELOPER.test(head) || softwareBeside(head, PRODUCT_DEVELOPER));
  const builder = engineer || MTS.test(head) || (TECH_LEAD.test(head) && softwareBeside(head, TECH_LEAD)) || (atOwn && BARE_ENGINEER.test(head));
  if (!builder || INTERNSHIP.test(head)) return null;
  if (alum) return 'alumni-engineer';
  const rank = head.replace(MTS, 'mts');
  if (NOT_PEER.test(rank)) return null;
  const senior = SENIOR_IC.test(rank) || (c?.years !== undefined && c?.years !== null && c?.years !== '' && Number(c.years) > 3);
  return senior ? 'senior-engineer' : 'early-career-engineer';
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

// The LinkedIn message kind for a contact: connect (no note) before they accepted; for today's application a same-day
// warm opener that names the role by its title, never the job id, and asks for nothing beyond a conversation; otherwise a
// warm-up opener that
// asks advice only; and a referral ask by job id only when replied is true, which callers set only when outreach-state
// recommends the ask (two exchanges, their reply unanswered, an open posting).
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
// when holdOnConnect, or while the conversation with that contact is at stage chatting or rapport); either holds for at
// most HOLD_MAX_DAYS from that date. A connection request holds only when holdOnConnect is true (default false) or the conversation is at stage chatting or rapport. A posting APPLY_NOW_AGE_DAYS or older
// with no warm contact applies now. postedDays is the posting's age in days (null when unknown).
export function holdDecision({ today, postedDays = null, askedOn = null, connectOn = null, warm = false, referred = false, holdOnConnect = false, stage = null }) {
  if (referred) return { hold: false, until: null, reason: 'referral ready' };
  const window = (since) => (since && daysBetween(since, today) < HOLD_MAX_DAYS ? addDays(since, HOLD_MAX_DAYS) : null);
  const asked = window(askedOn);
  if (asked) return { hold: true, until: asked, reason: `referral asked ${askedOn}; wait until ${asked}` };
  const old = postedDays !== null && postedDays >= APPLY_NOW_AGE_DAYS;
  if (old && !warm) return { hold: false, until: null, reason: `posting is ${postedDays} days old with no warm contact; apply now` };
  const talking = ['chatting', 'rapport'].includes(lower(stage));
  const connect = (holdOnConnect || talking) && !warm && !old ? window(connectOn) : null;
  if (connect) return { hold: true, until: connect, reason: `connection request ${connectOn} may become a referral; wait until ${connect}` };
  return { hold: false, until: null, reason: 'no referral likely; apply now' };
}

// A posting status, liveness or note that says the posting is gone.
const GONE = /\b(closed|expired|filled|no longer accepting|removed|dead)\b/i;

/**
 * openForAsk(posting) -> true when a referral ask may still name this posting: an applied posting counts as open unless
 * something says it closed (closed or expired true, a closed liveness, or a status or note saying closed, expired,
 * filled or removed). posting: { status, liveness, notes, closed, expired }.
 */
export function openForAsk(posting = {}) {
  if (posting?.closed === true || posting?.expired === true) return false;
  return ![posting?.liveness, posting?.status, posting?.notes].some((v) => GONE.test(String(v ?? '')));
}

// Days after an application during which a referral ask may still name its posting.
export const APPLIED_ASK_DAYS = 30;

/**
 * appliedOpenPostings(rows, { today, maxDays }) -> the tracker rows a referral ask may still name after the application
 * left Pending: status Applied, dated within maxDays before today, and openForAsk (nothing says the posting closed).
 * rows: tracker rows { date, company, role, status, notes, url } (job-filters.mjs parseTracker).
 */
export function appliedOpenPostings(rows = [], { today = '', maxDays = APPLIED_ASK_DAYS } = {}) {
  return rows.filter((r) => {
    if (!/^applied$/i.test(String(r?.status ?? '').trim()) || !/^\d{4}-\d{2}-\d{2}$/.test(String(r?.date ?? ''))) return false;
    const age = /^\d{4}-\d{2}-\d{2}$/.test(today) ? daysBetween(r.date, today) : 0;
    return age >= 0 && age <= maxDays && openForAsk(r);
  });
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

// ---- LinkedIn lane search: one people-search URL per company for the contact lanes, and the filters on its result page.
const LANES = Object.freeze(['university recruiter', 'software engineer']);

/**
 * laneSearch(company, { school, companyId, page, lanes }) -> the one people-search URL for a company: its keywords OR the lanes
 * ("university recruiter" OR "software engineer", plus the school when one is set; lanes replaces that list). With a known LinkedIn company id
 * the company is the currentCompany facet (origin FACETED_SEARCH); otherwise the quoted company name joins the keywords
 * after the lanes in parentheses, ("university recruiter" OR "software engineer") "Acme", since LinkedIn applies AND
 * before OR and an unbracketed list would match a software engineer at any company.
 */
export function laneSearch(company, { school = '', companyId = null, page = 1, lanes: only = null } = {}) {
  const list = only ?? [...LANES, ...(String(school).trim() ? [String(school).trim()] : [])];
  const lanes = list.map((l) => `"${String(l).replace(/"/g, '')}"`).join(' OR ');
  const tail = page > 1 ? `&page=${page}` : '';
  if (companyId) return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(lanes)}&currentCompany=${encodeURIComponent(JSON.stringify([String(companyId)]))}&origin=FACETED_SEARCH${tail}`;
  return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`(${lanes}) "${String(company).replace(/"/g, '')}"`)}&origin=GLOBAL_SEARCH_HEADER${tail}`;
}

// The kinds that fill each lane laneSearch searches: a recruiter lane and an engineer lane.
const RECRUITER_KINDS = new Set(['university-recruiter', 'recruiter']);
const ENGINEER_KINDS = new Set(['alumni-engineer', 'early-career-engineer', 'senior-engineer']);

/**
 * nextLaneRead({ companyId, faceted, page, ranked }) -> the next lane-search read of a company in the same run, or null
 * when none is needed. When the read just made had no currentCompany facet and the company id is known now (learned from
 * that page, companyIdFrom), it is { page: 1 } under the facet, which keeps the employer-less "Software Engineer |
 * Python" headlines the plain search drops; else, while the recruiter lane or the engineer lane is still empty among
 * ranked (rankContacts of everyone read so far), it is { page: page + 1 }. The caller keeps its own read caps.
 */
export function nextLaneRead({ companyId = null, faceted = false, page = 1, ranked = [] } = {}) {
  if (companyId && !faceted) return { page: 1 };
  const kinds = ranked.map((c) => c.kind);
  return kinds.some((k) => RECRUITER_KINDS.has(k)) && kinds.some((k) => ENGINEER_KINDS.has(k)) ? null : { page: page + 1 };
}

/**
 * alumniSearch(company, { school, companyId, page }) -> the alumni lane's own people-search URL: the school alone as the
 * keywords at the company (the same facet rule as laneSearch), or null when no school is set. Everyone its page finds is
 * saved with that school, so contactKind files an engineer there as an alumni-engineer.
 */
export function alumniSearch(company, { school = '', companyId = null, page = 1 } = {}) {
  const s = String(school ?? '').trim();
  return s ? laneSearch(company, { companyId, page, lanes: [s] }) : null;
}

const escRe = (t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** atCompany(people, company) -> the people whose headline names the company as their employer (" at <company>" or "@ <company>"). */
export const atCompany = (people, company) => {
  const re = new RegExp(`(?:\\bat\\s+|@\\s*)${escRe(String(company).trim())}(?![\\p{L}\\p{N}])`, 'iu');
  return people.filter((p) => re.test(String(p.headline ?? '')));
};

/** facetedSearch(url) -> true when a people-search URL filters by the currentCompany facet. */
export const facetedSearch = (url) => /[?&]currentCompany=/.test(String(url ?? ''));

/**
 * peopleAt(people, company, url) -> the people of a result page who can count as staff of company. Under the
 * currentCompany facet LinkedIn already filtered by employer, so only a headline that names another employer or a
 * former tag for this one is dropped; a typical "Software Engineer | Python" headline names no employer and stays.
 * Without the facet the headline must name the company as employer (atCompany).
 */
export function peopleAt(people, company, url = '') {
  if (!facetedSearch(url)) return atCompany(people, company);
  return people.filter((p) => !elsewhere(String(p.headline ?? ''), company) && !former(String(p.headline ?? ''), company));
}

/**
 * schoolFromCv(cvText) -> the school name of the first entry under cv.md's Education heading, or ''. Only the name: the
 * text before a dash, bar or comma, and only when it reads as a school (university, college, institute, school,
 * academy). Callers use it when outreach.school is empty.
 */
export function schoolFromCv(cvText) {
  const lines = String(cvText ?? '').split('\n');
  const start = lines.findIndex((l) => /^#{1,3}\s.*\beducation\b/i.test(l.replace(/[*_[\]{}.]/g, ' ')));
  if (start < 0) return '';
  const level = lines[start].match(/^#+/)[0].length;
  for (const l of lines.slice(start + 1)) {
    if (new RegExp(`^#{1,${level}}\\s`).test(l)) break;
    const name = l.replace(/[*_]/g, '').replace(/^(?:#+|[-*])\s*/, '').trim().split(/\s+[\u2014\u2013|-]\s+|,\s|\s+\|\s*/)[0].trim();
    if (!name) continue;
    return /\b(university|college|institute|school|academy|polytechnic)\b/i.test(name) ? name : '';
  }
  return '';
}

// The LinkedIn company id a result page links for the company ("[n] <company> ... linkedin.com/company/<id>"), or null.
export function companyIdFrom(text, company) {
  const name = lower(company);
  for (const m of String(text ?? '').matchAll(/^\[\d+\]\s+(.*?)\s+(?:->\s+)?https:\/\/www\.linkedin\.com\/company\/(\d+)\/?/gm)) if (lower(m[1]).startsWith(name)) return m[2];
  return null;
}

// ---- Conversation styles (owner, 2026-12-07: try several ways of talking to people before a referral ask, then keep
// the best ones). The style ids come from the caller (STYLE_IDS in lib/shared/outreach-text.mjs) so this module keeps
// importing only node: builtins. Epsilon-greedy: one new contact in five draws from every style and the rest from the
// active set; the active set narrows weekly once each style has STYLE_MIN_CONTACTS exposed contacts and STYLE_MIN_DAYS
// have passed (the owner's decision card: about 15 contacts per style and three weeks, switch automatically).

export const EXPLORE_SHARE = 0.2;

// Two uniforms in [0, 1) from the sha256 of the contact key: the first picks explore or exploit, the second the style.
// A hash rather than Math.random so outreach-day and outreach-drafts draw the same style for a contact.
function styleDraws(key) {
  const hex = createHash('sha256').update(lower(key)).digest('hex');
  return [parseInt(hex.slice(0, 8), 16) / 2 ** 32, parseInt(hex.slice(8, 16), 16) / 2 ** 32];
}

// The style for a new contact key ('name|company'). active holds the styles still in rotation; ids not in all are
// ignored, and an empty or unknown active list draws from all.
// explore is the share of new contacts drawn from every style; the two-arm tournament passes 0, so only its two arms
// are drawn.
export function assignStyle(key, { active = [], all = [], explore: share = EXPLORE_SHARE } = {}) {
  if (!all.length) throw new Error('assignStyle needs at least one style');
  const kept = all.filter((s) => active.includes(s));
  const [explore, pick] = styleDraws(key);
  const pool = explore < share || !kept.length ? all : kept;
  return pool[Math.floor(pick * pool.length)];
}

// A contact's style: the stored one (assigned: Map key -> { style }) when it is known, a fresh draw only for a contact
// never messaged (a style starts at the first opener, so a conversation never changes style), else none.
export function pickStyle({ key, assigned = new Map(), active = [], all = [], messaged = false, explore = EXPLORE_SHARE }) {
  const stored = assigned.get(lower(key))?.style;
  if (stored && all.includes(stored)) return { style: stored, isNew: false };
  if (!messaged) return { style: assignStyle(key, { active, all, explore }), isNew: true };
  return { style: '', isNew: false };
}

export const STYLE_MIN_CONTACTS = 30;
export const STYLE_MIN_DAYS = 21;
// The two-arm tournament may decide early, at STYLE_EARLY_CONTACTS accepted contacts per arm, when the gap is large: the
// leader's reply rate at least STYLE_EARLY_RATIO times the other arm's, with at least STYLE_EARLY_REPLIES replies. Any
// smaller gap waits for STYLE_MIN_CONTACTS.
export const STYLE_EARLY_CONTACTS = 15;
export const STYLE_EARLY_RATIO = 2;
export const STYLE_EARLY_REPLIES = 3;
// Referral rate decides only when the eligible styles hold this many referrals each on average; fewer is too sparse.
export const STYLE_REFERRAL_FLOOR = 3;
// z for a one-sided 90% bound (the upper end of an 80% interval): at 15 contacts it drops 1 or 3 replies against a
// leader at 6 and keeps 4, so only a clearly behind style goes.
export const WILSON_Z = 1.2816;

// Wilson score upper bound of successes out of n (0 when n is 0).
export function wilsonUpper(successes, n, z = WILSON_Z) {
  if (!n) return 0;
  const p = successes / n;
  const z2 = z * z;
  return (p + z2 / (2 * n) + z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
}

// The weekly narrowing decision. stats: style -> { exposed, replied, referred, mature, matureReferred } (mature counts
// exposed contacts first messaged STYLE_MIN_DAYS or more days ago); days: whole days since the first styled contact.
// Referral rate counts mature contacts only, because a style with a higher referral bar needs more exchanges before an
// ask and its recent contacts would read as zeros; reply rate does not depend on the bar and counts every exposed
// contact. The leader always stays; an eligible style whose upper bound falls below the leader's rate is dropped; a
// style not yet eligible keeps its state. needs maps every style in all to the contacts it still lacks for eligibility,
// on both branches, for the digest. Returns { active, metric, dropped, leader, rates, needs, daysLeft }. enabled false
// turns narrowing off: every style in all stays active.
export function narrowStyles({ stats = {}, active = [], all = [], days = 0, enabled = true }) {
  if (enabled === false) return { active: [...all], metric: null, dropped: [], leader: null, rates: {}, needs: {}, daysLeft: 0 };
  const known = (s) => all.includes(s);
  const kept = active.filter(known);
  const current = kept.length ? all.filter((s) => kept.includes(s)) : [...all];
  const num = (s, f) => Number(stats[s]?.[f] ?? 0) || 0;
  const needOf = (list) => Object.fromEntries(list.map((s) => [s, Math.max(0, STYLE_MIN_CONTACTS - num(s, 'exposed'))]));
  const daysLeft = Math.max(0, STYLE_MIN_DAYS - days);
  const eligible = all.filter((s) => num(s, 'exposed') >= STYLE_MIN_CONTACTS);
  if (days < STYLE_MIN_DAYS || !eligible.length) return { active: current, metric: null, dropped: [], leader: null, rates: {}, needs: needOf(all), daysLeft };
  const matureOk = eligible.every((s) => num(s, 'mature') >= STYLE_MIN_CONTACTS);
  const referrals = eligible.reduce((sum, s) => sum + num(s, 'matureReferred'), 0);
  const metric = matureOk && referrals >= STYLE_REFERRAL_FLOOR * eligible.length ? 'referral' : 'reply';
  const counts = (s) => (metric === 'referral' ? [num(s, 'matureReferred'), num(s, 'mature')] : [num(s, 'replied'), num(s, 'exposed')]);
  const rates = Object.fromEntries(eligible.map((s) => {
    const [k, n] = counts(s);
    return [s, n ? k / n : 0];
  }));
  // Strictly greater keeps the earlier style in all on a tie; the tied style stays too, since its bound is at least its rate.
  const leader = eligible.reduce((best, s) => (rates[s] > rates[best] ? s : best), eligible[0]);
  const stays = (s) => s === leader || (eligible.includes(s) ? wilsonUpper(...counts(s)) >= rates[leader] : current.includes(s));
  const next = all.filter(stays);
  return { active: next, metric, dropped: eligible.filter((s) => !next.includes(s)), leader, rates, needs: needOf(all), daysLeft };
}

// ---- Two-arm tournament. At most TOURNAMENT_ARMS styles run at a time and new contacts draw only from them (explore 0):
// at this system's contact volume four arms would each need months to reach STYLE_MIN_CONTACTS. The rate is the reply
// rate of accepted contacts (stats acceptedReplied / accepted): a connection request carries no note, so a contact who
// never accepted never saw the style and is left out of the rate.
export const TOURNAMENT_ARMS = 2;

/** tournamentPair(active, all, retired) -> the arms in play: the known, not retired styles of active (at most two),
 * filled up in all order. */
export function tournamentPair(active = [], all = [], retired = []) {
  const pool = all.filter((s) => !retired.includes(s));
  const pair = active.filter((s, i) => pool.includes(s) && active.indexOf(s) === i).slice(0, TOURNAMENT_ARMS);
  for (const s of pool) if (pair.length < TOURNAMENT_ARMS && !pair.includes(s)) pair.push(s);
  return pair;
}

/**
 * styleTournament({ stats, active, all, retired, days, retire }) -> { active, retired, dropped, challenger, leader,
 * rates, needs, daysLeft, metric }. The two arms are compared once both hold STYLE_MIN_CONTACTS accepted contacts and
 * STYLE_MIN_DAYS have passed. The arm with the higher rate stays (the incumbent, active[0], on a tie); the other leaves
 * only when its Wilson upper bound falls below the leader's rate, so a style that is not clearly behind keeps running.
 * Before STYLE_MIN_CONTACTS the arms are compared once both hold STYLE_EARLY_CONTACTS accepted contacts, and the other
 * arm leaves only on a large gap (earlyGap); the result then carries early: true.
 * The challenger that enters is the least-tried style left (fewest accepted contacts, then all order). retire true
 * retires the loser for good (retired grows); retire false sends it back to the pool, so the test rotates but no style
 * is ever removed. needs maps each arm to the accepted contacts it still lacks.
 */
export function styleTournament({ stats = {}, active = [], all = [], retired = [], days = 0, retire = true }) {
  const out = (extra) => ({ dropped: [], challenger: null, leader: null, rates: {}, metric: null, ...extra });
  const known = retired.filter((s) => all.includes(s));
  const pair = tournamentPair(active, all, known);
  const num = (s, f) => Number(stats[s]?.[f] ?? 0) || 0;
  const needs = Object.fromEntries(pair.map((s) => [s, Math.max(0, STYLE_MIN_CONTACTS - num(s, 'accepted'))]));
  const daysLeft = Math.max(0, STYLE_MIN_DAYS - days);
  const early = pair.some((s) => needs[s] > 0);
  if (pair.length < TOURNAMENT_ARMS || daysLeft > 0 || pair.some((s) => num(s, 'accepted') < STYLE_EARLY_CONTACTS)) return out({ active: pair, retired: known, needs, daysLeft });
  const counts = (s) => [num(s, 'acceptedReplied'), num(s, 'accepted')];
  const rates = Object.fromEntries(pair.map((s) => [s, num(s, 'acceptedReplied') / num(s, 'accepted')]));
  const [first, second] = pair;
  const leader = rates[second] > rates[first] ? second : first;
  const loser = leader === first ? second : first;
  if (early && !earlyGap(counts(leader), counts(loser))) return out({ active: pair, retired: known, needs, daysLeft });
  if (!early && wilsonUpper(...counts(loser)) >= rates[leader]) return out({ active: [leader, loser], retired: known, needs, daysLeft, leader, rates, metric: 'reply-accepted' });
  const nextRetired = retire ? [...known, loser] : known;
  const candidates = all.filter((s) => !nextRetired.includes(s) && s !== leader && s !== loser);
  const challenger = [...candidates].sort((a, b) => num(a, 'accepted') - num(b, 'accepted') || all.indexOf(a) - all.indexOf(b))[0] ?? (retire ? null : loser);
  return out({ active: challenger ? [leader, challenger] : [leader], retired: nextRetired, dropped: [loser], challenger: challenger === loser ? null : challenger, leader, rates, needs, daysLeft, metric: 'reply-accepted', ...(early ? { early: true } : {}) });
}

/** earlyGap([leaderReplied, leaderN], [otherReplied, otherN]) -> true when the leader has STYLE_EARLY_REPLIES or more
 * replies and a reply rate at least STYLE_EARLY_RATIO times the other arm's. */
export function earlyGap([lk, ln], [ok, on]) {
  if (!(ln > 0) || !(on > 0) || lk < STYLE_EARLY_REPLIES) return false;
  return lk / ln >= STYLE_EARLY_RATIO * (ok / on);
}

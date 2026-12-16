// Shared module. Source of truth: career-ops-student-pack lib/shared/after-apply.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// After-apply logic: OA deadlines and reminders, the OA workload plan, interview slot proposals, follow-up timing, stale
// close-outs, offers and rejections, the interviewers of each interview (one intro, thank-you and LinkedIn connect request
// each, returned as requests the repo puts on its outreach batch rails), calendar events for every dated item and the
// 'today:' lines of the due-today digest block. Everything works on wall-clock dates in the user's time zone and epoch ms,
// takes its settings and the user's busy times as inputs, and reads no file; each repo's scripts/after-apply.mjs does the
// I/O.

const DAY_MS = 86400000;
const MIN_MS = 60000;

// Online-assessment senders. Each preset may add more; a mail from one of these is a relay, never the company itself.
export const OA_VENDOR_DOMAINS = Object.freeze([
  'codesignal.com', 'hackerrank.com', 'hackerrankforwork.com', 'codility.com', 'hirevue.com', 'testgorilla.com',
  'mettl.com', 'imocha.io', 'shl.com', 'pymetrics.ai', 'harver.com', 'karat.com', 'coderbyte.com', 'qualified.io',
  'devskiller.com', 'vervoe.com', 'criteriacorp.com', 'talentlyft.com',
]);

const ASSESSMENT_RE = /\b(online assessment|coding (assessment|challenge|test)|technical (assessment|challenge|screen(ing)? test)|take[- ]home (assignment|challenge|test|project)|skills? assessment|assessment invitation|complete (the|your|this) (assessment|challenge|test))\b|\bOA\b/i;
export const assessmentPhrase = (text) => ASSESSMENT_RE.test(String(text ?? ''));

// Bulk mail (newsletters, talent-community and marketing mail) can carry interview or offer wording ("tips to ace your
// interview") from the company's own domain. Such a mail is never enough to change a status on its own.
const BULK_RE = /\bunsubscribe\b|\bview (this email )?in (your )?browser\b|\bnewsletter\b|\btalent (community|network)\b|\bmanage (your )?(email )?preferences\b|\bjob alert\b|\bwebinar\b|\bhiring event\b|\btips (to|for) (ace|acing|prepare|preparing|nail)/i;
export const bulkMail = (text) => BULK_RE.test(String(text ?? ''));

// An application receipt (the pack's mail-classify CONFIRMATION and CONDITIONAL rules): "thanks for applying", "we
// received your application", an automated do-not-reply note, or "if selected, we may contact you". Receipt wording with
// an interview word, a scheduling ask, next-step wording (next round, move you forward, speak with you, set up a call) or
// assessment wording is not a plain receipt.
const RECEIPT_RE = /\bautomated\b|\bdo not reply\b|\bdon't reply\b|\breceived your application\b|\bthank(s| you) for applying\b/i;
const IF_SELECTED_RE = /\bif (you are |you're )?selected\b|\bshould you be selected\b|\bmay contact you\b/i;
const SCHEDULE_RE = /\b(availability|schedul(e|ing)|calendly|book a (time|slot)|(few|some) times|times (that |which )?(work|suit)|phone screen|a call)\b/i;
// Next-step wording: a mail that moves the application forward is never a plain receipt, even with receipt wording in it.
const PROGRESS_RE = /\b(next (round|step|stage)s?|final round|move (you )?forward|moving (you )?forward|speak with you|talk with you|set up a (call|time|chat)|like to (chat|talk|connect|meet|speak)|interview\w*)\b/i;
export const receiptMail = (text) => {
  const t = String(text ?? '');
  if (assessmentPhrase(t) || SCHEDULE_RE.test(t) || PROGRESS_RE.test(t)) return false;
  return IF_SELECTED_RE.test(t) || (RECEIPT_RE.test(t) && !/\binterview\b/i.test(t));
};

// ---- dates and time zones ----

const pad = (n) => String(n).padStart(2, '0');
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (date, n) => isoOf(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS);
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
const realDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && isoOf(Date.parse(`${s}T00:00:00Z`)) === s;

const partsCache = new Map();
function formatter(tz) {
  if (!partsCache.has(tz)) {
    partsCache.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  }
  return partsCache.get(tz);
}

// { date, time, weekday } of an instant in a time zone ('' or undefined is UTC).
export function localParts(ms, tz) {
  const p = Object.fromEntries(formatter(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, weekday: p.weekday, second: Number(p.second) };
}

const offsetMs = (ms, tz) => {
  const p = localParts(ms, tz);
  return Date.parse(`${p.date}T${p.time}:${pad(p.second)}Z`) - Math.floor(ms / 1000) * 1000;
};

// The instant of a wall-clock date and HH:MM in a time zone. The offset is read twice so a time next to a daylight-saving
// change lands on the right side of it.
export function zonedMs(date, time, tz) {
  const guess = Date.parse(`${date}T${time}:00Z`);
  const first = guess - offsetMs(guess, tz);
  const second = guess - offsetMs(first, tz);
  return second;
}

const toMinutes = (hm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm).trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
// "18:00-21:00" -> { from: 1080, to: 1260 } minutes after midnight; null for a malformed window.
export function parseWindow(w) {
  const [a, b] = String(w).split('-');
  const from = toMinutes(a ?? '');
  const to = toMinutes(b ?? '');
  return from !== null && to !== null && to > from ? { from, to } : null;
}
const hm = (minutes) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

// ---- time-zone labels in mail ----

// A zone label right after a clock time: ET/EST/EDT, CT, MT, PT (and the words Eastern, Central, Mountain, Pacific) are
// the US region zones, so EST written in summer still reads as Eastern time; UTC or GMT (with an offset in hours, or hours
// and minutes: UTC+5:30, UTC+05:30, GMT+0530), an IANA name ("Europe/London"), or "your (local) time", which means the
// owner's own zone. "Central European Time" or "Eastern Europe" is never a US zone. Any other zone-like label (CET, CEST,
// BST, IST, AEST, "Central European Time", an unknown IANA name) cannot be resolved exactly: zoneAfter marks it unknown
// and the time is left as the mail wrote it.
const US_ZONES = { E: 'America/New_York', C: 'America/Chicago', M: 'America/Denver', P: 'America/Los_Angeles' };
const GENERIC_LABEL = { 'America/New_York': 'ET', 'America/Chicago': 'CT', 'America/Denver': 'MT', 'America/Los_Angeles': 'PT', UTC: 'UTC' };
const NOT_US = String.raw`(?!\s+(?:[Ee]urope|[Ee]uropean|[Aa]frica|[Aa]frican|[Aa]ustralia|[Aa]ustralian|[Aa]sia|[Aa]sian|[Ii]ndonesia|[Ii]ndonesian|[Bb]razil|[Bb]razilian|[Gg]reenland)\b)`;
const ZONE_AFTER = new RegExp(String.raw`^\s*\(?\s*(?:([ECMP])[SD]?T\b|([Ee]astern|[Cc]entral|[Mm]ountain|[Pp]acific)${NOT_US}(?:\s+(?:[Ss]tandard\s+|[Dd]aylight\s+)?[Tt]ime)?\b|(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?\b|(UTC|GMT)\b|([A-Z][A-Za-z_]+\/[A-Z][A-Za-z_]+(?:\/[A-Z][A-Za-z_]+)?)\b|([Yy]our (?:local )?time(?: zone)?)|([A-Z]{2,4}T\b|(?:[A-Z][a-z]+\s+){1,3}(?:(?:Standard|Daylight|Summer)\s+)?Time\b|(?:[Cc]entral|[Ee]astern|[Ww]estern)\s+Europe(?:an)?\b))\)?`);
const knownZone = (zone) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/**
 * zoneAfter(text) -> { zone, label, raw } for a zone label at the start of text (the words right after a clock time), or
 * null when none is there. zone is null for "your time" (the owner's own zone). A zone-like label that cannot be resolved
 * exactly gives { zone: null, unknown: true, label, raw }: the time is not converted.
 */
export function zoneAfter(text) {
  const m = ZONE_AFTER.exec(String(text ?? ''));
  if (!m) return null;
  if (m[1]) return { zone: US_ZONES[m[1]], label: `${m[1]}T`, raw: m[0] };
  if (m[2]) return { zone: US_ZONES[m[2][0].toUpperCase()], label: `${m[2][0].toUpperCase()}T`, raw: m[0] };
  const unknown = (label) => ({ zone: null, unknown: true, label: label.trim(), raw: m[0] });
  if (m[3]) {
    const h = Number(m[4]);
    const min = m[5] ? Number(m[5]) : 0;
    const label = `UTC${m[3]}${h}${min ? `:${pad(min)}` : ''}`;
    if (h > 14 || min > 59) return unknown(m[0].replace(/[()]/g, ''));
    if (!min) return { zone: h === 0 ? 'UTC' : `Etc/GMT${m[3] === '+' ? '-' : '+'}${h}`, label, raw: m[0] };
    // Etc/GMT has no half or quarter hours: a fixed offset zone (+05:30) reads the minutes exactly.
    const zone = `${m[3]}${pad(h)}:${pad(min)}`;
    return knownZone(zone) ? { zone, label, raw: m[0] } : unknown(label);
  }
  if (m[6]) return { zone: 'UTC', label: m[6], raw: m[0] };
  if (m[7]) return knownZone(m[7]) ? { zone: m[7], label: m[7], raw: m[0] } : unknown(m[7]);
  if (m[8]) return { zone: null, label: 'your time', raw: m[0] };
  return unknown(m[9]);
}

// The words after a time in an output line: "your time", or, for a zone the mail named that could not be resolved, the
// label and that the time was not converted.
const UNKNOWN_ZONE_NOTE = 'zone not converted: check the zone in the mail';
const zoneWords = (unknownZone) => (unknownZone ? `${unknownZone} (${UNKNOWN_ZONE_NOTE})` : 'your time');

const clock12 = (ms, tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
const zoneShort = (ms, tz) => GENERIC_LABEL[tz || 'UTC'] ?? new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', timeZoneName: 'short' }).formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value ?? tz;

/**
 * A wall-clock date and time written in the zone z (zoneAfter's result, or null) as the instant and the owner's local
 * date and time: -> { ms, date, time, conversion }. conversion is '2:00 PM ET = 11:00 AM PT' when the mail's zone differs
 * from the owner's (with the owner's date when the day changes), '2:00 PM ET, your time zone' when it is the same, and ''
 * with no label or "your time". A zone zoneAfter could not resolve (unknown) leaves the date and time as the mail wrote them,
 * with unknownZone set to its label, so no line calls that time the owner's.
 */
function inOwnerZone(date, time, z, tz) {
  if (z?.unknown) return { ms: zonedMs(date, time, tz), date, time, conversion: '', unknownZone: z.label };
  const from = z?.zone ?? tz;
  const ms = zonedMs(date, time, from);
  const own = localParts(ms, tz);
  let conversion = '';
  if (z?.zone) {
    const same = (localParts(ms, z.zone).time === own.time && localParts(ms, z.zone).date === own.date);
    conversion = same ? `${clock12(ms, from)} ${z.label}, your time zone` : `${clock12(ms, from)} ${z.label} = ${clock12(ms, tz)} ${zoneShort(ms, tz)}${own.date !== date ? ` on ${own.date}` : ''}`;
  }
  return { ms, date: own.date, time: own.time, conversion };
}

// ---- deadlines ----

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fourteen: 14, fifteen: 15, twenty: 20, 'twenty-one': 21, thirty: 30, 'forty-eight': 48, 'seventy-two': 72 };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const NUM = `(\\d{1,3}|${Object.keys(NUMBER_WORDS).join('|')})`;
const UNIT = '(hours?|hrs?|(?:business |working |calendar )?days?|weeks?)';
const LEAD = '(?:by|before|until|no later than|deadline(?: is|:)?|due(?: by| on| date(?: is|:)?)?|expires?(?: on)?|closes?(?: on)?|complete (?:it |this |the assessment )?(?:by|before))';
// Relative windows count only when tied to deadline wording ("within 7 days", "72 hours to complete", "expires in 3
// days"). A bare "in 2 weeks" or "you will have 2 hours" is not a deadline, and an hours phrase under 24 hours with "to
// complete" or "once you begin" is a timed-test duration, not the time left to start it.
const RELATIVE_RES = [
  new RegExp(`\\b(?:within|in the next|over the next|expires? in|due in)\\s+${NUM}\\s*${UNIT}`, 'i'),
  new RegExp(`\\b${NUM}[- ]${UNIT}\\s+(?:to complete|window|deadline|to finish|to submit|from (?:receipt|now|today))`, 'i'),
];
const DURATION_HINT = /once you (?:begin|start|open)|timed|time limit|to complete (?:it|the (?:test|assessment|challenge)) once/i;
const MONTH_RE = new RegExp(`\\b${LEAD}\\s+(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day,?\\s+)?(${MONTHS.join('|')})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d\\d))?`, 'i');
const NUMERIC_RE = new RegExp(`\\b${LEAD}\\s+(\\d{1,2})/(\\d{1,2})(?:/(20\\d\\d|\\d\\d))?\\b`, 'i');
const WEEKDAY_RE = new RegExp(`\\b${LEAD}\\s+(?:this |next )?(sun|mon|tues|wednes|thurs|fri|satur)day\\b`, 'i');
const ISO_RE = /\b(20\d\d-\d\d-\d\d)\b/g;

const numberOf = (s) => (/^\d+$/.test(s) ? Number(s) : (NUMBER_WORDS[s.toLowerCase()] ?? null));

// A clock time right after an explicit deadline date ("December 20 at 11:59 PM PT", "12/20, 5pm ET"), with its zone
// label when one follows. A bare number with no am/pm and no minutes is not a time. -> { time, z, raw } or null.
const CLOCK_AFTER = /^\s*,?\s*(?:at\s+|by\s+|before\s+|@\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/i;
function clockAfter(rest) {
  const m = CLOCK_AFTER.exec(String(rest ?? ''));
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const half = String(m[3] ?? '').toLowerCase().replace(/\./g, '');
  if (!half && !m[2]) return null;
  if (half === 'pm' && hour < 12) hour += 12;
  if (half === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59 || (half && Number(m[1]) > 12)) return null;
  const z = zoneAfter(String(rest).slice(m[0].length));
  return { time: `${pad(hour)}:${pad(minute)}`, z, raw: `${m[0]}${z?.raw ?? ''}` };
}
// An explicit deadline with the clock time that follows its date: the time (and, past midnight, the date) in the owner's
// zone, the mail's zone shown as a conversion. With no clock time the entry is returned as it was.
function withClock(entry, rest, tz) {
  const c = clockAfter(rest);
  if (!c) return entry;
  const at = inOwnerZone(entry.date, c.time, c.z, tz);
  return { ...entry, date: at.date, time: at.time, phrase: `${entry.phrase}${c.raw}`.trim(), ...(at.conversion ? { conversion: at.conversion } : {}), ...(at.unknownZone ? { unknownZone: at.unknownZone } : {}) };
}
function addBusinessDays(date, n) {
  let d = date;
  for (let left = n; left > 0;) {
    d = addDays(d, 1);
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return d;
}
// A month and day with no year: this year when it is not before the received date, else next year.
const withYear = (receivedDate, month, day, year) => {
  const y = year ? Number(year.length === 2 ? `20${year}` : year) : Number(receivedDate.slice(0, 4));
  const date = `${y}-${pad(month)}-${pad(day)}`;
  if (!realDate(date)) return null;
  return !year && date < receivedDate ? `${y + 1}-${pad(month)}-${pad(day)}` : date;
};

/**
 * The deadline a mail states. received is the mail's date (YYYY-MM-DD or a full ISO time), tz the user's time zone.
 * Returns { date, time, how, phrase, conversion? } (time for an hours window when the received time is known, and for an
 * explicit date followed by a clock time, "December 20 at 11:59 PM PT", converted to the owner's zone tz, with the mail's
 * zone shown in conversion), or null when the
 * mail states no deadline; the caller then asks the user once.
 */
export function parseDeadline(text, { received, tz } = {}) {
  const body = String(text ?? '');
  const receivedMs = Number.isFinite(Date.parse(received)) ? Date.parse(received) : null;
  if (receivedMs === null) return null;
  // A bare YYYY-MM-DD is a date with no time; anything else Date.parse reads (ISO with a time, or an RFC 2822 mail date
  // such as "Thu, 03 Dec 2026 10:00:00 -0500") is a moment, turned into the user's local date.
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(String(received).trim());
  const hasTime = !dateOnly;
  const rDate = dateOnly ? String(received).trim() : localParts(receivedMs, tz).date;
  // Explicit dates first: an explicit date beats any relative phrase, and the earliest explicit date wins.
  const explicit = [];
  const month = MONTH_RE.exec(body);
  if (month) {
    const date = withYear(rDate, MONTHS.indexOf(month[1].slice(0, 3).toLowerCase()) + 1, Number(month[2]), month[3]);
    if (date) explicit.push(withClock({ date, time: null, how: 'date', phrase: month[0] }, body.slice(month.index + month[0].length), tz));
  }
  const numeric = NUMERIC_RE.exec(body);
  if (numeric) {
    // US order (month/day). When both numbers could be a month the date is flagged so the user can check it.
    const date = withYear(rDate, Number(numeric[1]), Number(numeric[2]), numeric[3]);
    const ambiguous = Number(numeric[1]) <= 12 && Number(numeric[2]) <= 12 && numeric[1] !== numeric[2];
    if (date) explicit.push(withClock({ date, time: null, how: 'date', phrase: numeric[0], ...(ambiguous ? { note: 'read as month/day' } : {}) }, body.slice(numeric.index + numeric[0].length), tz));
  }
  const isoHit = [...body.matchAll(ISO_RE)].find((m) => realDate(m[1]) && m[1] >= rDate);
  if (isoHit) explicit.push(withClock({ date: isoHit[1], time: null, how: 'date', phrase: isoHit[1] }, body.slice(isoHit.index + isoHit[0].length), tz));
  if (explicit.length) return explicit.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))[0];
  for (const re of RELATIVE_RES) {
    const m = re.exec(body);
    const n = m ? numberOf(m[1]) : null;
    if (!m || !n) continue;
    const unit = m[2].toLowerCase();
    if (/^h/.test(unit)) {
      const sentence = body.slice(Math.max(0, body.lastIndexOf('.', m.index) + 1), body.indexOf('.', m.index) + 1 || undefined);
      if (n < 24 && (/to (?:complete|finish)/i.test(m[0]) || DURATION_HINT.test(sentence))) continue;
      if (!hasTime) return { date: addDays(rDate, Math.ceil(n / 24)), time: null, how: 'relative', phrase: m[0] };
      const at = localParts(receivedMs + n * 3600000, tz);
      return { date: at.date, time: at.time, how: 'relative', phrase: m[0] };
    }
    if (/business|working/.test(unit)) return { date: addBusinessDays(rDate, n), time: null, how: 'relative', phrase: m[0] };
    return { date: addDays(rDate, /^w/.test(unit) ? n * 7 : n), time: null, how: 'relative', phrase: m[0] };
  }
  const wd = WEEKDAY_RE.exec(body);
  if (wd) {
    const target = WEEKDAYS.indexOf(wd[1].slice(0, 3).toLowerCase());
    const from = new Date(`${rDate}T00:00:00Z`).getUTCDay();
    const ahead = ((target - from + 7) % 7) || 7;
    return { date: addDays(rDate, ahead), time: null, how: 'weekday', phrase: wd[0] };
  }
  return null;
}

// ---- online assessments ----

export const OA_NO_HELP = 'No help is given during an OA: answers, hints and code review wait until it is submitted.';

/**
 * Reminders for one OA: on arrival, 3 days and 1 day before the deadline. A reminder whose day is already past at arrival
 * is left out (a 2-day window gets the arrival and the 1-day reminder). Returns [{ kind, date }] in date order; the
 * calendar alarms are the same offsets in minutes before the deadline (see oaAlarmMinutes).
 */
export function oaReminders({ arrived, deadline }) {
  const out = [{ kind: 'arrival', date: arrived }];
  if (!deadline) return out;
  for (const [kind, days] of [['3d', 3], ['1d', 1]]) {
    const date = addDays(deadline, -days);
    if (date > arrived) out.push({ kind, date });
  }
  return out;
}
export const oaAlarmMinutes = (reminders) => reminders.filter((r) => r.kind !== 'arrival').map((r) => (r.kind === '3d' ? 3 : 1) * 1440);

// Free windows of one local day: each preferred window, cut by busy spans and their buffers.
function overlaps(start, end, busy, bufferMs = 0) {
  return busy.some((b) => start < b.end + bufferMs && end > b.start - bufferMs);
}
const spans = (busy) => (busy ?? []).map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) })).filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end) && b.end > b.start);

/**
 * The OA workload plan: open OAs ordered by deadline, then rank (lower first), each given a work block and a prep block
 * right before it in the user's preferred OA hours, finishing by the day before the deadline when there is room, never
 * over a busy time or another block. oas: [{ id, company, role, deadline, rank?, minutes? }]. opts: { nowMs, tz, hours,
 * days?, busy?, prepMinutes = 30, stepMinutes = 30, minutes = 90 }. Returns [{ ...oa, prep, work, onDeadlineDay } |
 * { ...oa, unplaced: reason }]; an unplaced OA is the case for an extension request.
 */
export function workloadPlan(oas, { nowMs, tz, hours = ['18:00-21:00'], days = null, busy = [], prepMinutes = 30, stepMinutes = 30, minutes = 90 } = {}) {
  const windows = hours.map(parseWindow).filter(Boolean);
  const taken = spans(busy);
  const today = localParts(nowMs, tz).date;
  const ordered = [...oas].filter((o) => o.deadline).sort((a, b) => (a.deadline === b.deadline ? (a.rank ?? Infinity) - (b.rank ?? Infinity) : a.deadline < b.deadline ? -1 : 1));
  const out = [];
  const find = (from, to, need) => {
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const wd = localParts(zonedMs(d, '12:00', tz), tz).weekday;
      if (days && !days.includes(wd)) continue;
      for (const w of windows) {
        for (let m = w.from; m + need <= w.to; m += stepMinutes) {
          const start = zonedMs(d, hm(m), tz);
          const end = start + need * MIN_MS;
          if (start >= nowMs && !overlaps(start, end, taken)) return { start, end, date: d };
        }
      }
    }
    return null;
  };
  for (const oa of ordered) {
    const work = oa.minutes ?? minutes;
    const need = work + prepMinutes;
    if (oa.deadline < today) {
      out.push({ ...oa, unplaced: 'the deadline has passed' });
      continue;
    }
    const slot = find(today, addDays(oa.deadline, -1), need) ?? find(oa.deadline, oa.deadline, need);
    if (!slot) {
      out.push({ ...oa, unplaced: `no ${need}-minute opening in your OA hours before the deadline` });
      continue;
    }
    taken.push({ start: slot.start, end: slot.end });
    out.push({ ...oa, prep: { start: slot.start, end: slot.start + prepMinutes * MIN_MS }, work: { start: slot.start + prepMinutes * MIN_MS, end: slot.end }, onDeadlineDay: slot.date === oa.deadline });
  }
  return out;
}

// ---- interviews ----

const LINK_HOSTS = /(^|\.)(calendly\.com|goodtime\.io|cal\.com|youcanbook\.me|savvycal\.com|zcal\.co|meetings\.hubspot\.com|calendar\.app\.google|calendar\.google\.com|outlook\.office365\.com|outlook\.office\.com|bookings\.microsoft\.com|ashbyhq\.com|greenhouse\.io|lever\.co|paradox\.ai|modernloop\.io|rippling\.com)$/i;
const LINK_PATH = /schedul|\/book(?:ing)?s?\b|calendar|appointment|availability|\/meetings?\b/i;
// On an ATS host (the same hosts serve job postings and apply forms) only a scheduling path counts, never a posting.
const ATS_HOSTS = /(^|\.)(ashbyhq\.com|greenhouse\.io|lever\.co|rippling\.com|paradox\.ai)$/i;
const ATS_SCHEDULING_PATH = /schedul|availability|\/interviews?\/(?:book|select|pick)/i;

// The first scheduling link in a mail (a booking page the user would pick a time on), or null. Read as text, never opened.
export function schedulingLink(text) {
  for (const m of String(text ?? '').matchAll(/https?:\/\/[^\s<>()"']+/gi)) {
    let url;
    try {
      url = new URL(m[0].replace(/[.,;]+$/, ''));
    } catch {
      continue;
    }
    if (!LINK_HOSTS.test(url.hostname)) continue;
    const hostOnly = /calendly|goodtime|cal\.com|youcanbook|savvycal|zcal|hubspot|modernloop/i.test(url.hostname);
    if (ATS_HOSTS.test(url.hostname)) {
      if (ATS_SCHEDULING_PATH.test(url.pathname + url.search)) return url.href;
      continue;
    }
    if (hostOnly || LINK_PATH.test(url.pathname + url.search)) return url.href;
  }
  return null;
}

// The buffer a proposed interview time must keep from busy times to be accepted, and how far out a proposed date may be.
const ACCEPT_BUFFER_MIN = 15;
const ACCEPT_WITHIN_DAYS = 60;
export const DEFAULT_INTERVIEW = Object.freeze({ days: ['Tue', 'Wed', 'Thu'], hours: ['09:30-11:30'], minutes: 45, bufferMinutes: 45 });

/**
 * Up to count interview slots to offer: one per day, on the allowed weekdays (Tue to Thu by default), inside the user's
 * best hours (mid-morning by default), starting the day after nowMs, with bufferMinutes clear of every busy time, and
 * never the last possible start of a day. opts: { nowMs, tz, days, hours, minutes, bufferMinutes, busy, count = 3,
 * horizonDays = 14, stepMinutes = 30 }. Returns [{ start, end }] in ms.
 */
export function proposeSlots({ nowMs, tz, days = DEFAULT_INTERVIEW.days, hours = DEFAULT_INTERVIEW.hours, minutes = DEFAULT_INTERVIEW.minutes, bufferMinutes = DEFAULT_INTERVIEW.bufferMinutes, busy = [], count = 3, horizonDays = 14, stepMinutes = 30 } = {}) {
  const windows = (hours?.length ? hours : DEFAULT_INTERVIEW.hours).map(parseWindow).filter(Boolean);
  const taken = spans(busy);
  const bufferMs = bufferMinutes * MIN_MS;
  const today = localParts(nowMs, tz).date;
  const out = [];
  for (let i = 1; i <= horizonDays && out.length < count; i++) {
    const d = addDays(today, i);
    if (!(days?.length ? days : DEFAULT_INTERVIEW.days).includes(localParts(zonedMs(d, '12:00', tz), tz).weekday)) continue;
    const starts = [];
    for (const w of windows) for (let m = w.from; m + minutes <= w.to; m += stepMinutes) starts.push(m);
    // The last start of the day is left out when the day has any other: interviewers rate late slots against a long day.
    const usable = starts.length > 1 ? starts.slice(0, -1) : starts;
    for (const m of usable) {
      const start = zonedMs(d, hm(m), tz);
      const end = start + minutes * MIN_MS;
      if (!overlaps(start, end, taken, bufferMs)) {
        out.push({ start, end });
        break;
      }
    }
  }
  return out;
}

// "Tuesday, December 8, 10:00 to 10:45 AM PST" in the user's time zone.
export function slotLabel({ start, end }, tz) {
  const day = new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(start));
  const t = (ms, zone) => new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', hour: 'numeric', minute: '2-digit', ...(zone ? { timeZoneName: 'short' } : {}) }).format(new Date(ms));
  return `${day}, ${t(start, false)} to ${t(end, true)}`;
}

// Interview reminders: 1 day and 1 hour before.
export const INTERVIEW_ALARM_MINUTES = Object.freeze([1440, 60]);

// ---- after the interview ----

export const DEFAULT_FOLLOWUP = Object.freeze({ firstDays: 10, gapDays: 7, maxExtra: 2 });

/**
 * Follow-up timing after an interview on interviewDate: a thank-you by the next day, one follow-up firstDays later
 * (inside the 1 to 2 week window), then at most maxExtra more, gapDays apart. sent = dates of follow-ups already sent.
 * Returns { thankYouBy, next, sentCount, done }.
 */
export function followupDue({ interviewDate, sent = [], firstDays = DEFAULT_FOLLOWUP.firstDays, gapDays = DEFAULT_FOLLOWUP.gapDays, maxExtra = DEFAULT_FOLLOWUP.maxExtra }) {
  const thankYouBy = addDays(interviewDate, 1);
  const total = 1 + maxExtra;
  if (sent.length >= total) return { thankYouBy, next: null, sentCount: sent.length, done: true };
  const last = [...sent].sort().at(-1);
  return { thankYouBy, next: last ? addDays(last, gapDays) : addDays(interviewDate, firstDays), sentCount: sent.length, done: false };
}

export const DEFAULT_STALE_DAYS = Object.freeze({ Applied: 45, Responded: 21, Assessment: 21, Interview: 30, Offer: 30 });
// A big employer (each repo passes job-filters.mjs BIG_EMPLOYERS as ctx.bigEmployers) often answers an application two or
// three months later, so its Applied rows go stale only after this many days.
export const BIG_APPLIED_DAYS = 60;
const nameWords = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// True when the company is a big employer or one of its units ("Amazon Web Services", "Google LLC"); "Metabase" is not
// "Meta".
export const bigEmployer = (company, list = []) => {
  const k = nameWords(company);
  return Boolean(k) && list.some((b) => {
    const n = nameWords(b);
    return Boolean(n) && (k === n || k.startsWith(`${n} `));
  });
};

// A row closed after no reply: Rejected with after-apply's "ghosted:" note (outcome-stats.mjs reads the same note). A
// late answer can still come, so the inbox pass keeps searching the company for GHOST_SEARCH_DAYS after the close and an
// outcome mail about the row becomes a proposal instead of being held as a later status.
export const GHOST_SEARCH_DAYS = 120;
const GHOST_NOTE = /(^|;)\s*ghosted:/i;
export const ghostClosed = (status, notes) => /^rejected$/i.test(String(status ?? '').trim()) && GHOST_NOTE.test(String(notes ?? ''));

// The newest status-log.tsv date per tracker # ('<num>\t<date>\t...' lines): the day a row last changed status.
export function lastLogDates(statusLogText) {
  const out = new Map();
  for (const line of String(statusLogText ?? '').split('\n')) {
    const [num, date] = line.split('\t');
    const day = String(date ?? '').slice(0, 10);
    if (/^\d+$/.test(num ?? '') && realDate(day) && day > (out.get(num) ?? '')) out.set(num, day);
  }
  return out;
}
// A stale row left as a proposal is listed again only after this many days.
export const STALE_LIST_DAYS = 7;

/**
 * Tracker rows open longer than their status allows: rows [{ num, company, role, status, lastDate, fromLog }] where lastDate is the
 * row's last activity and fromLog says it came from status-log.tsv. staleDays maps a status to days (a status not listed never goes stale);
 * an Applied row at a company of bigEmployers waits at least bigAppliedDays (BIG_APPLIED_DAYS). Returns
 * [{ ...row, days, limit }]; the due command closes an Applied, Responded or Assessment row as Rejected (ghosted) and only
 * proposes closing an Interview or Offer row.
 */
export function staleRows(rows, { today, staleDays = DEFAULT_STALE_DAYS, bigEmployers = [], bigAppliedDays = BIG_APPLIED_DAYS }) {
  const out = [];
  for (const r of rows) {
    const base = staleDays[r.status];
    const limit = r.status === 'Applied' && Number.isInteger(base) && Number.isInteger(bigAppliedDays) && bigEmployer(r.company, bigEmployers) ? Math.max(base, bigAppliedDays) : base;
    if (!Number.isInteger(limit) || limit <= 0 || !realDate(r.lastDate ?? '')) continue;
    const days = daysBetween(r.lastDate, today);
    if (days >= limit) out.push({ ...r, days, limit });
  }
  return out;
}

const closedOnlyByUser = (status) => status === 'Interview' || status === 'Offer';

/**
 * staleSplit(stale, max) -> { close, propose }. Of the stale rows (staleRows), the oldest max that may close on silence
 * (an Applied, Responded or Assessment row with status-log history) close this run; every other row is a proposal with
 * its reason in why: an interview or offer, a row with no status history, or a row past this run's cap, which closes on
 * a later run.
 */
export function staleSplit(stale, max) {
  const cap = Math.max(0, Math.floor(Number(max) || 0));
  const closable = stale.filter((r) => r.fromLog && !closedOnlyByUser(r.status)).sort((a, b) => String(a.lastDate).localeCompare(String(b.lastDate)) || String(a.num ?? '').localeCompare(String(b.num ?? '')));
  const close = closable.slice(0, cap);
  const closing = new Set(close);
  const propose = stale.filter((r) => !closing.has(r)).map((r) => ({
    ...r,
    why: closedOnlyByUser(r.status) ? `an ${r.status.toLowerCase()} is closed only by you` : !r.fromLog ? 'no status history for this row' : cap === 0 ? 'stale rows close only on your word (after_apply.stale_max_per_run 0)' : `${closable.length} rows look stale at once (limit ${cap} a run), so the oldest close first and this one waits for a later run`,
  }));
  return { close, propose };
}

/**
 * staleAcceptRefusal(flags, env) -> a refusal line, or null in an interactive session. `stale --accept` closes a row only
 * on the user's own word naming it, so it is refused with --scheduled and in every unattended run: the scheduled run
 * (CAREER_OPS_SCHEDULED=1), the scheduled Claude run (CAREER_OPS_SCHEDULED_CLAUDE=1), a headless batch
 * (CAREER_OPS_HEADLESS=1) and a print-mode or SDK run (CLAUDE_CODE_ENTRYPOINT sdk-*).
 */
export function staleAcceptRefusal({ scheduled = false } = {}, env = {}) {
  const unattended = scheduled || env.CAREER_OPS_SCHEDULED === '1' || env.CAREER_OPS_SCHEDULED_CLAUDE === '1' || env.CAREER_OPS_HEADLESS === '1' || /^sdk/i.test(env.CLAUDE_CODE_ENTRYPOINT ?? '');
  return unattended ? 'refused: after-apply.mjs stale --accept never runs in a scheduled or unattended run; a stale row closes only when the user names it in their own session; nothing changed' : null;
}

// The status-set note for a stale row closed as Rejected.
const ghostNote = (r, accepted = false) => `ghosted: no reply ${r.days} days (${r.status}, limit ${r.limit})${accepted ? '; closed on your accept' : ''}`;

/**
 * Tracker rows with what the after-apply store knows folded in. A row with an open OA, an invite, an interview today or
 * later, or an offer whose deadline is today or later is active and never stale (lastDate set to today); otherwise its
 * lastDate is the newest of the row's own date and every stored event (OA arrival, invite, interview, follow-ups,
 * offer). Rows match by tracker # or by company.
 */
export function withAfterApplyActivity(rows, store, today) {
  const same = (r, x) => (x.num && r.num && String(x.num) === String(r.num)) || slug(x.company) === slug(r.company);
  return rows.map((r) => {
    const oas = (store?.oas ?? []).filter((x) => same(r, x));
    const ivs = (store?.interviews ?? []).filter((x) => same(r, x));
    const offers = (store?.offers ?? []).filter((x) => same(r, x));
    const active = oas.some((o) => !o.done) || ivs.some((i) => i.state === 'invited' || (i.state === 'scheduled' && (i.date ?? '') >= today)) || offers.some((o) => (o.deadline ?? '') >= today);
    if (active) return { ...r, lastDate: today };
    const dates = [r.lastDate, ...oas.map((o) => o.arrived), ...ivs.flatMap((i) => [i.invited, i.date, ...(i.followups ?? [])]), ...offers.map((o) => o.received)].filter((d) => realDate(d ?? ''));
    return { ...r, lastDate: dates.sort().at(-1) ?? r.lastDate };
  });
}

// After a rejection: the earliest date to apply to the company again.
export const reapplyAfter = (today, cooldownDays = 180) => addDays(today, cooldownDays);

// The reapply cooldowns still running on today, for the rankers' company hold (lib/shared/job-filters.mjs trackerIndex
// reapply): [{ company, role, until }].
export const reapplyHolds = (store, today) => (store?.rejections ?? []).filter((r) => r?.company && realDate(r.reapplyAfter ?? '') && r.reapplyAfter > today).map((r) => ({ company: r.company, role: r.role ?? '', until: r.reapplyAfter }));

// ---- drafts (never sent from here; each repo saves them for the user's OK) ----

const greet = (contact) => (contact ? `Hi ${String(contact).split(/\s+/)[0]},` : 'Hello,');
// With no name on file the sign-off is 'Best,' alone, never a bracket for the user to fill.
const sign = (name) => (name ? `Best,\n${name}` : 'Best,');
const roleAt = (role, company) => (role ? `the ${role} role at ${company}` : `the role at ${company}`);

export function slotReplyDraft({ company, role, contact, name, labels, calendarChecked, clashLabel = '' }) {
  const body = [
    greet(contact),
    '',
    `Thank you for the invitation to interview for ${roleAt(role, company)}. I would be glad to talk.${clashLabel ? ` Unfortunately ${clashLabel} does not work for me.` : ''} Any of these times works for me:`,
    '',
    ...labels.map((l) => `- ${l}`),
    '',
    'If none of these suit you, please send a few times that do and I will make one work.',
    '',
    sign(name),
  ];
  const note = calendarChecked ? 'Times checked against your calendar busy list.' : 'Calendar not checked: no busy list was given, so confirm these times are free before you send.';
  return { subject: `Re: interview for ${role || 'the role'} at ${company}`, body: body.join('\n'), note };
}

/**
 * The reply accepting the time an invite proposed. The time is written as the mail wrote it (in its zone, zoneLabel
 * named) when the mail named one, else in the user's zone; the note gives the user's own time. calendar is 'free' (checked
 * against the busy list), 'clash' (the busy list has something then) or 'unknown' (no busy list: not checked).
 */
// A proposed time as the mail wrote it: in the mail's zone with its label when it named one, else the user's slot label.
const asWrittenLabel = ({ start, end }, tz, zone, zoneLabel) => {
  if (!zone || !zoneLabel) return slotLabel({ start, end }, tz);
  const day = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(start));
  return `${day} at ${clock12(start, zone)} ${zoneLabel}`;
};

export function acceptReplyDraft({ company, role, contact, name, start, end, tz, zone, zoneLabel, calendar = 'unknown' }) {
  const own = slotLabel({ start, end }, tz);
  const asWritten = asWrittenLabel({ start, end }, tz, zone, zoneLabel);
  const body = [greet(contact), '', `Thank you for the invitation to interview for ${roleAt(role, company)}. ${asWritten} works for me, and I look forward to it.`, '', 'Please send the meeting details when you have them.', '', sign(name)];
  const check = calendar === 'free' ? 'Checked against your calendar busy list: that time is free.' : calendar === 'clash' ? 'Your calendar busy list has something at that time: move it or reply with other times before you send.' : 'Calendar not checked: no busy list was given, so confirm this time is free before you send.';
  const note = `Accepts the time ${company} proposed: ${own} your time${asWritten !== own ? ` (${asWritten} in the mail)` : ''}. ${check}`;
  return { subject: `Re: interview for ${role || 'the role'} at ${company}`, body: body.join('\n'), note };
}

export function bookingDraft({ company, role, link, labels }) {
  return {
    subject: `Book interview: ${company}`,
    body: [`${company} sent a scheduling link for ${roleAt(role, company)}:`, link, '', 'Your best open times, in order:', ...labels.map((l) => `- ${l}`), '', 'Approve and the booking is made through that page at the first time still open there. Nothing is booked before your OK.'].join('\n'),
    note: 'Booking prepared for your OK.',
  };
}

export function extensionDraft({ company, role, contact, name, deadline }) {
  return {
    subject: `Assessment deadline for ${role || 'my application'} at ${company}`,
    body: [greet(contact), '', `Thank you for the assessment for ${roleAt(role, company)}. I want to give it my full attention, and my schedule before ${deadline} is already committed. Would it be possible to extend the deadline by a few days?`, '', 'Thank you for considering it.', '', sign(name)].join('\n'),
    note: 'Send only if you want the extension; a reply asking for one is normal and usually granted.',
  };
}

// line is the user's own debrief note on what was discussed, verbatim; with none the draft has no topic line.
export function thankYouDraft({ company, role, contact, name, line = '' }) {
  const topic = String(line ?? '').trim();
  return {
    subject: `Thank you: ${role || 'interview'} at ${company}`,
    body: [greet(contact), '', `Thank you for taking the time to talk with me about ${roleAt(role, company)}. I enjoyed the conversation and I am excited about the chance to join the team.`, ...(topic ? ['', withStop(topic)] : []), '', sign(name)].join('\n'),
    note: 'Send within 24 hours of the interview.',
  };
}

export function followupDraft({ company, role, contact, name, n }) {
  const line = n <= 1
    ? `I wanted to follow up on my interview for ${roleAt(role, company)}. I am still very interested and would be glad to share anything else that helps.`
    : `I am following up once more on ${roleAt(role, company)}. If the timeline has changed, I would appreciate a quick note either way.`;
  return { subject: `Following up: ${role || 'interview'} at ${company}`, body: [greet(contact), '', line, '', sign(name)].join('\n'), note: `Follow-up ${n}.` };
}

// The one check-in on an application that got no reply: drafted followup_first_days after it was sent.
export function checkinDraft({ company, role, contact, name, applied }) {
  const when = applied ? ` on ${applied}` : '';
  return {
    subject: `Following up on my application: ${role || 'the role'} at ${company}`,
    body: [greet(contact), '', `I applied for ${roleAt(role, company)}${when} and wanted to follow up. I am still very interested and would be glad to share anything else that helps with your review.`, '', 'Thank you for your time.', '', sign(name)].join('\n'),
    note: 'One check-in on an application with no reply. Send it to the recruiter or hiring contact if you have one, or skip it.',
  };
}

// After an OA was submitted with no reply: one follow-up draft OA_FOLLOWUP_DAYS later (the due command), a draft only.
export const OA_FOLLOWUP_DAYS = 7;
export function oaFollowupDraft({ company, role, contact, name, submitted }) {
  const when = submitted ? ` on ${submitted}` : '';
  return {
    subject: `Following up on the online assessment: ${role || 'the role'} at ${company}`,
    body: [greet(contact), '', `I completed the online assessment for ${roleAt(role, company)}${when} and wanted to check on the next steps and timing. I remain very interested in the role.`, '', 'Thank you for your time.', '', sign(name)].join('\n'),
    note: `One follow-up after an OA with no reply in ${OA_FOLLOWUP_DAYS} days. Send it to the recruiter if you have one, or skip it.`,
  };
}

/**
 * Applied rows with no reply that are due their one check-in: status Applied, last activity (withAfterApplyActivity)
 * at least firstDays ago and before the Applied stale limit (a row past it closes instead), and no check-in drafted yet
 * (checkins, keyed by tracker # and company). covered names the companies whose application the repo's outreach
 * follow-up already handles (submitted through the apply flow, which drafts its own follow-up onto the approval batch),
 * so no row gets two. Oldest first. -> [{ ...row, days, key }].
 */
export function checkinRows(rows, { today, firstDays = DEFAULT_FOLLOWUP.firstDays, staleLimit = DEFAULT_STALE_DAYS.Applied, checkins = {}, covered = [] }) {
  const skip = new Set((covered ?? []).map((c) => slug(c)));
  const out = [];
  for (const r of rows) {
    if (!/^applied$/i.test(String(r.status ?? '')) || !realDate(r.lastDate ?? '') || !(firstDays > 0) || skip.has(slug(r.company))) continue;
    const days = daysBetween(r.lastDate, today);
    const key = `${r.num ?? ''}|${slug(r.company, r.role)}`;
    if (days >= firstDays && (!(staleLimit > 0) || days < staleLimit) && !checkins[key]) out.push({ ...r, days, key });
  }
  return out.sort((a, b) => b.days - a.days);
}

export function feedbackAskDraft({ company, role, contact, name }) {
  return {
    subject: `Thank you, and a quick question about ${role || 'my application'}`,
    body: [greet(contact), '', `Thank you for letting me know about ${roleAt(role, company)}. If you have a moment, I would value any feedback on where I could be stronger. Either way, I appreciate your time.`, '', sign(name)].join('\n'),
    note: 'Optional; many companies do not give feedback, and no answer is normal.',
  };
}

export function keepWarmDraft({ company, contact, name }) {
  return {
    subject: `Staying in touch with ${company}`,
    body: [greet(contact), '', `Thank you again for your time during the process at ${company}. I would be glad to be considered for future roles that fit, and I will keep an eye on your openings.`, '', sign(name)].join('\n'),
    note: 'Keeps the recruiter warm; send to the recruiter you talked with, not a no-reply address.',
  };
}

// ---- interviewers ----

// Interviewer names and roles come from what the user typed or from invite text (untrusted data): control characters,
// tabs, pipes and runs of spaces are flattened and the length is capped, so a name can never break a TSV cell, a table
// row or a draft line.
const PERSON_MAX = 80;
const cleanPerson = (s) => String(s ?? '').replace(/[\p{Cc}|]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, PERSON_MAX).trim();
const samePerson = (a, b) => cleanPerson(a).toLowerCase() === cleanPerson(b).toLowerCase();

// 'NAME[:ROLE]' (the --interviewer flag) -> { name, role }, or null when no name is left.
export function parseInterviewer(spec) {
  if (spec && typeof spec === 'object') return cleanPerson(spec.name) ? { name: cleanPerson(spec.name), role: cleanPerson(spec.role) } : null;
  const text = String(spec ?? '');
  const i = text.indexOf(':');
  const name = cleanPerson(i >= 0 ? text.slice(0, i) : text);
  return name ? { name, role: i >= 0 ? cleanPerson(text.slice(i + 1)) : '' } : null;
}

// One stored interviewer, for the current round: intro is none or queued (on an outreach batch), thanks none, drafted
// or sent (seen in the approved send path's record); note is the user's debrief line for them.
export const interviewerRecord = ({ name, role = '' }) => ({ name, role, intro: 'none', thanks: 'none', note: '' });

// The stored interviewers with the given people added (matched by name, any case); a role given later fills in the role.
export function mergeInterviewers(existing = [], people = []) {
  const out = (existing ?? []).map((r) => ({ ...r }));
  for (const p of people.map(parseInterviewer).filter(Boolean)) {
    const hit = out.find((r) => samePerson(r.name, p.name));
    if (!hit) out.push(interviewerRecord(p));
    else if (p.role) hit.role = p.role;
  }
  return out;
}

// The interviewers for a new round (a later interview after one already held): intro, thank-you and debrief line start
// over, so a person met again is thanked again. A moved round (same round, new start) only offers the intro again.
const freshRound = (list = []) => list.map((r) => ({ ...r, intro: 'none', thanks: 'none', note: '' }));
const movedRound = (list = []) => list.map((r) => ({ ...r, intro: 'none' }));

// Debrief notes ('NAME: line', one per interviewer) -> { lines: Map(lowercased name -> line), unmatched: [NAME] }.
export function debriefLines(notes = [], interviewers = []) {
  const lines = new Map();
  const unmatched = [];
  for (const raw of notes ?? []) {
    const text = String(raw ?? '');
    const i = text.indexOf(':');
    if (i <= 0) {
      unmatched.push(cleanPerson(text).slice(0, 40));
      continue;
    }
    const who = interviewers.find((r) => samePerson(r.name, text.slice(0, i)));
    const line = text.slice(i + 1).replace(/[\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (who && line) lines.set(who.name.toLowerCase(), line);
    else unmatched.push(cleanPerson(text.slice(0, i)));
  }
  return { lines, unmatched };
}

// The store with intro set to 'queued' for each interviewer of the company and role's interview whose intro is on an
// outreach batch now (targets: their names). The repo calls it with what its batch rails took, so an intro a rail held
// or a switch kept off stays 'none' and is offered again.
export function markQueued(store, company, targets = [], role = '') {
  for (const iv of store?.interviews ?? []) {
    if (iv.key !== keyOf(company, role)) continue;
    for (const r of iv.interviewers ?? []) if (targets.some((t) => samePerson(r.name, t))) r.intro = 'queued';
  }
  return store;
}

const dayLabel = (ms, tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(ms));
const withStop = (line) => (/[.!?]$/.test(line) ? line : `${line}.`);

// A warm LinkedIn note before the round. It asks for nothing: no referral, no favour, no question.
export function introDraft({ company, role, person, name, startMs, tz }) {
  const when = Number.isFinite(startMs) ? ` on ${dayLabel(startMs, tz)}` : '';
  const text = [greet(person), '', `I am looking forward to meeting you at my interview for ${roleAt(role, company)}${when}. Thank you for making the time.`, ...(name ? ['', name] : [])].join('\n');
  return { text, note: 'A warm note before the round; it asks for nothing.' };
}

// The per-interviewer thank-you email: code-written thanks, then the user's own debrief line for that person, verbatim.
export function interviewerThanksDraft({ company, role, person, name, line }) {
  const body = [greet(person), '', `Thank you for taking the time to talk with me about ${roleAt(role, company)}. I enjoyed the conversation and I am excited about the chance to join the team.`, ...(line ? ['', withStop(line)] : []), '', sign(name)].join('\n');
  return { subject: `Thank you: ${role || 'interview'} at ${company}`, body, note: 'Send within 24 hours of the interview.' };
}

export const draftText = (d) => [`Subject: ${d.subject}`, '', d.body, '', `(${d.note} Draft only: nothing is sent without your OK.)`, ''].join('\n');

// ---- prep pack ----

const STUB_TITLE = '# Research note (stub): ';
const STUB_QUESTIONS = Object.freeze([
  '- What the company makes, and who buys or uses it (its own site).',
  '- News from the last six months: launches, funding, reorganizations.',
  '- The team this role sits in and what it is building (the posting, an engineering blog or talks).',
  '- The interviewers, once you know their names (their public profiles).',
  '- How the interview process for this role runs (ask the recruiter).',
  '- Why you want this company, in your own words.',
]);

// The file name of a company's research stub in the repo's prep folder.
export const researchStubName = (company) => `research-${slug(company)}.md`;

/**
 * researchStubFilled(text) -> true when the user has written in a research stub (a line under "## To look up" or "## Notes"
 * that the stub did not have, or a file that no longer starts as the stub does), so the prep pack uses it as the
 * company's research note; false for an empty file or a stub as written.
 */
export function researchStubFilled(text) {
  const t = String(text ?? '');
  if (!t.trim()) return false;
  if (!t.startsWith(STUB_TITLE)) return true;
  const i = t.indexOf('\n## To look up');
  if (i < 0) return true;
  return t.slice(i).split('\n').map((l) => l.trim()).some((l) => l && !l.startsWith('## ') && !STUB_QUESTIONS.includes(l));
}

/**
 * researchStubText({ company, role, postingUrl, posting, rows, contacts }) -> the research note stub written at the invite
 * when no research note exists: what is on file (the posting link and archived text, the company's tracker rows
 * [{ num, date, role, status }], saved contacts there [{ name, type }]) and what to look up. Nothing is filled in for the
 * user: every fact in it comes from a file on disk, and the rest are questions.
 */
export function researchStubText({ company, role = '', postingUrl = '', posting = '', rows = [], contacts = [] }) {
  const clean = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
  return [
    `${STUB_TITLE}${clean(company)}`,
    '',
    `Role: ${clean(role) || 'not on file'}`,
    `Posting: ${clean(postingUrl) || 'no link on file'}`,
    `Archived posting: ${clean(posting) || 'not archived'}`,
    '',
    'Written at the invite from your own files. Nothing below is filled in for you: write what you find under each question, with where you found it.',
    '',
    '## On file',
    ...(rows.length ? rows.map((r) => `- Tracker #${clean(r.num)}: ${clean(r.role) || 'role not named'}, ${clean(r.status) || 'no status'}${r.date ? ` (${clean(r.date)})` : ''}`) : ['- No tracker row for this company.']),
    ...(contacts.length ? contacts.map((c) => `- Contact: ${clean(c.name)}${c.type ? ` (${clean(c.type)})` : ''}`) : ['- No saved contact at this company.']),
    '',
    '## To look up',
    ...STUB_QUESTIONS,
    '',
    '## Notes',
    '',
  ].join('\n');
}

const STOP = new Set('the and for with you your our are will this that from have has into work team role able also all any can more must not one per who what when where which while about across within using use used new other such than their them they its it was were been being able strong experience years year skills skill ability including include etc'.split(' '));
const terms = (s) => new Set(String(s ?? '').toLowerCase().split(/[^a-z0-9+#.]+/).map((w) => w.replace(/\.+$/, '')).filter((w) => w.length >= 3 && !STOP.has(w)));

// Story matching reads stems, not raw words, so "debugged" in a story meets "debugging" in the posting and "deployment"
// meets "deploy": a few common suffixes come off and the rest is cut to STEM_CHARS letters. A short synonym list maps
// abbreviations to one form first (js and javascript, k8s and kubernetes). Words with a digit, +, # or . stay whole.
const STEM_CHARS = 5;
const SYNONYMS = new Map([['js', 'javascript'], ['ts', 'typescript'], ['py', 'python'], ['k8s', 'kubernetes'], ['golang', 'go'], ['postgres', 'postgresql'], ['psql', 'postgresql'], ['ml', 'machinelearning'], ['ai', 'artificialintelligence'], ['nlp', 'naturallanguage'], ['cicd', 'ci'], ['reactjs', 'react'], ['nodejs', 'node'], ['aws', 'amazonwebservices'], ['gcp', 'googlecloud']]);
const SUFFIXES = ['ations', 'ation', 'ments', 'ment', 'ings', 'ing', 'ers', 'er', 'ies', 'ied', 'ed', 'es', 'ly', 's', 'e'];
export function stemTerm(word) {
  const w = SYNONYMS.get(word) ?? word;
  if (/[0-9+#.]/.test(w) || w.length <= 3) return w;
  const suffix = SUFFIXES.find((x) => w.endsWith(x) && w.length - x.length >= 3);
  return (suffix ? w.slice(0, -suffix.length) : w).slice(0, STEM_CHARS);
}
// word -> stem for the terms of a text (terms: stop words and short words left out).
const stems = (s) => new Map([...terms(s)].map((w) => [w, stemTerm(w)]));

/**
 * matchStories(storyText, postingText, n, { requirements }) -> the n story-bank `### ` blocks that best fit the posting,
 * [{ title, bestFor, matched }], best first. A story's title, Best for and Action lines are compared with the posting by
 * stem (stemTerm). Stories rank by the posting's required skills first: the skill words of its required bullets
 * (requirements: the bullet texts postingRequirements returns) and the languages and topics postingSkills reads from the
 * posting and those bullets, each counted once when the story shows it. Other shared words only break ties, so a story
 * that shows a required skill always outranks one that only shares general wording. matched lists the story's own words
 * that met the posting, required ones first. Only titles and the Best-for line are shown, so no story figure reaches
 * the pack unchecked.
 */
export function matchStories(storyText, postingText, n = 3, { requirements = [] } = {}) {
  const posting = new Set(stems(postingText).values());
  const required = new Set([...stems((requirements ?? []).join(' ')).entries()].filter(([w]) => !REQ_FILLER.has(w)).map(([, st]) => st));
  for (const st of required) posting.add(st);
  const named = [postingSkills(postingText), postingSkills((requirements ?? []).map((t) => `- ${t}`).join('\n'))];
  const skillNames = new Set(named.flatMap((k) => [...k.languages, ...k.topics]));
  const skillRes = [...SKILL_LANGUAGES, ...SKILL_TOPICS].filter(([name]) => skillNames.has(name));
  const blocks = String(storyText ?? '').split(/\n(?=###\s)/).filter((b) => /^###\s/.test(b.trimStart()));
  return blocks.map((b, i) => {
    const body = b.split(/\n##\s/)[0];
    const title = body.split('\n')[0].replace(/^###\s*/, '').trim();
    const best = /\*\*Best for questions about:\*\*\s*(.+)/.exec(body)?.[1]?.trim() ?? '';
    const action = /\*\*A \(Action\):\*\*\s*(.+)/.exec(body)?.[1] ?? '';
    const own = [...stems(`${title} ${best} ${action}`)].filter(([, st]) => posting.has(st));
    const byStem = new Map();
    for (const [w, st] of own) if (!byStem.has(st)) byStem.set(st, w);
    const req = [...byStem].filter(([st]) => required.has(st)).map(([, w]) => w);
    const rest = [...byStem].filter(([st]) => !required.has(st)).map(([, w]) => w);
    const shown = `${title}\n${best}\n${action}`;
    const skills = skillRes.filter(([, re]) => re.test(shown)).length;
    return { title, bestFor: best, matched: [...req, ...rest], need: req.length + skills, overlap: rest.length, i };
  }).filter((s) => s.need + s.overlap > 0).sort((a, b) => b.need - a.need || b.overlap - a.overlap || a.i - b.i).slice(0, n).map(({ need, overlap, i, ...s }) => s);
}

// The round type an invite names, from its own words: 'onsite', 'technical', 'behavioral' or 'phone screen', '' when it
// names none. The first that matches wins, so a final round that also mentions coding reads as onsite.
const ROUND_TYPES = [
  ['onsite', /\b(on-?site|final round|final interview|super ?day|in-person interview|interview loop)\b/i],
  ['technical', /\b(technical (interview|screen|round|call)|coding (interview|round|exercise|session)|live coding|pair programming|system design|whiteboard)\b/i],
  ['behavioral', /\b(behaviou?ral|culture fit|values interview|hiring manager (chat|call|interview|conversation))\b/i],
  ['phone screen', /\b(phone (screen|call|interview)|recruiter (screen|call|chat)|initial (call|screen|conversation|chat)|intro(ductory)? call|screening call)\b/i],
];
export const roundType = (text) => ROUND_TYPES.find(([, re]) => re.test(String(text ?? '')))?.[0] ?? '';
const ROUND_PREP = {
  'phone screen': 'Have a 60-second introduction and your reason for this company ready; expect questions on your resume, timeline and availability.',
  technical: 'Practise solving problems out loud and review the core skills the posting lists; ask which language or tools the round uses.',
  behavioral: 'Prepare STAR stories for teamwork, a conflict, a mistake you fixed and your biggest impact.',
  onsite: 'Expect several rounds, technical and behavioral; plan a question for each interviewer and ask for the schedule.',
};

const REQ_HEADING = /^\s*(?:#{1,6}\s*)?(?:\*\*)?\s*(minimum qualifications|basic qualifications|preferred qualifications|qualifications|requirements|what you('ll| will) need|what we('re| are) looking for|who you are|you (have|bring)|skills)\b/i;
const OTHER_HEADING = /^\s*(?:#{1,6}\s+\S|\*\*[^*]+\*\*\s*:?\s*$|[A-Z][A-Za-z ,&'/-]{2,60}:\s*$)/;
const BULLET = /^\s*(?:[-*\u2022]|\d+[.)])\s+(.+)$/;
const reqWords = (s) => new Set(String(s ?? '').toLowerCase().split(/[^a-z0-9+#]+/).filter((w) => w.length >= 3 && !STOP.has(w)));

// Words a requirement bullet uses around its skill ("strong proficiency in", "working knowledge of"): they say nothing
// about whether the resume covers it, so the resume check leaves them out.
const REQ_FILLER = new Set('proficiency proficient knowledge familiarity familiar understanding working excellent good solid demonstrated preferred required plus bonus degree pursuing currently enrolled comfortable hands ideally exposure least minimum basic advanced related field equivalent relevant practical'.split(' '));

// 'met' when the resume holds at least half of a requirement's skill words, 'partly' when it holds some, 'missing' when
// it holds none; 'met or partly' when the bullet has no skill word to check.
function resumeState(text, cvWords) {
  const w = [...reqWords(text)].filter((x) => !REQ_FILLER.has(x));
  if (!w.length) return 'met or partly';
  const hit = w.filter((x) => cvWords.has(x)).length;
  return hit * 2 >= w.length ? 'met' : hit > 0 ? 'partly' : 'missing';
}

/**
 * The posting's top requirements for the prep pack: the first n bullets under a requirements heading of the archived
 * posting text, each marked 'missing' when it shares most of its words with a requirement triage listed as missing (the
 * cached verdict's missing list). The rest are checked against the resume text when opts.cv is given (cv.md): 'met',
 * 'partly' or 'missing' by the share of the bullet's skill words the resume holds; without it they stay 'met or partly'
 * (triage did not list them missing). Missing requirements triage named that no bullet matches are added as 'missing'.
 * -> [{ text, state }], at most n.
 */
export function postingRequirements(postingText, missing = [], n = 5, { cv = null } = {}) {
  const cvWords = cv == null || !String(cv).trim() ? null : reqWords(cv);
  const bullets = [];
  let inReqs = false;
  for (const line of String(postingText ?? '').split(/\r?\n/)) {
    if (REQ_HEADING.test(line)) {
      inReqs = true;
      continue;
    }
    const b = BULLET.exec(line);
    if (inReqs && b) bullets.push(b[1].replace(/\s+/g, ' ').replace(/\*\*/g, '').trim().slice(0, 160));
    else if (inReqs && OTHER_HEADING.test(line) && !b) inReqs = false;
  }
  const gaps = (missing ?? []).map((g) => String(g ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const isGap = (text) => {
    const w = reqWords(text);
    return gaps.findIndex((g) => {
      const gw = [...reqWords(g)];
      return gw.length > 0 && gw.filter((x) => w.has(x)).length * 2 >= gw.length;
    });
  };
  const used = new Set();
  const out = [...new Set(bullets)].filter(Boolean).slice(0, n).map((text) => {
    const i = isGap(text);
    if (i >= 0) used.add(i);
    return { text, state: i >= 0 ? 'missing' : cvWords ? resumeState(text, cvWords) : 'met or partly' };
  });
  for (const [i, g] of gaps.entries()) if (!used.has(i) && out.length < n) out.push({ text: g, state: 'missing' });
  return out;
}

// Where an applied posting's saved text may be, from its tracker row cells: the jd=<file> note token the job-text store
// writes, and the posting url (a markdown link's target or a bare url in any cell; report links are relative and never
// match). -> { jd, url }, each '' when the row has none.
export function postingRefOf(cells) {
  const all = (cells ?? []).map((c) => String(c ?? ''));
  const jd = all.map((c) => /(?:^|[;\s])jd=([A-Za-z0-9._-]+\.txt)\b/.exec(c)?.[1]).find(Boolean) ?? '';
  const url = all.map((c) => /\((https?:\/\/[^)\s]+)\)/.exec(c)?.[1] ?? /(?:^|\s)(https?:\/\/[^\s|)]+)/.exec(c)?.[1]).find(Boolean) ?? '';
  return { jd, url };
}

// The missing requirements in a cached TRIAGE verdict line (' missing: a / b / c' at the end of its reason).
export const verdictMissing = (line) => {
  const m = /\bmissing:\s*(.+)$/i.exec(String(line ?? ''));
  return m ? m[1].split(/\s+\/\s+/).map((g) => g.trim()).filter(Boolean) : [];
};

// The saved busy list (calendar/busy.json) and whether it counts as checked: { "fetched_at": ISO, "busy": [{ start,
// end }] } from the session that read the calendar, or a bare list from an older version, whose file time (fileMs)
// stands for the fetch. A slot draft says "checked against your calendar" only while the list is under
// BUSY_FRESH_HOURS old; an older one still keeps its busy times out of the slots but says the calendar was not checked.
// -> { busy, known, fetchedMs }.
export const BUSY_FRESH_HOURS = 24;
const BUSY_FUTURE_SLACK_MS = 10 * 60000;
export function busyState(raw, { fileMs = NaN, nowMs = Date.now() } = {}) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.busy) ? raw.busy : null;
  if (!list) return { busy: [], known: false, fetchedMs: null };
  const stated = Date.parse(String(raw?.fetched_at ?? ''));
  const fetchedMs = Number.isFinite(stated) ? stated : Number.isFinite(fileMs) ? fileMs : null;
  // A stated fetched_at more than BUSY_FUTURE_SLACK_MS ahead of now (a wrong zone) is not fresh: it would stay fresh
  // past the window. The file time is the machine's own clock and is not held to it.
  const future = Number.isFinite(stated) && stated > nowMs + BUSY_FUTURE_SLACK_MS;
  return { busy: list, known: fetchedMs !== null && !future && nowMs - fetchedMs < BUSY_FRESH_HOURS * 3600000, fetchedMs };
}

// Languages and topics a coding round can test, as the posting names them (case matters for Go and C, which are
// ordinary words otherwise). Only these generic names are ever shown: no course, site or book is named.
const SKILL_LANGUAGES = Object.freeze([
  ['Python', /\bpython\b/i], ['Java', /\bjava\b(?!\s*script)/i], ['C++', /\bc\+\+/i], ['C#', /\bc#/i], ['Go', /\bgolang\b|\bGo\b(?=\s*(?:,|\/|\)|\bor\b|\band\b|\.|$))/],
  ['JavaScript', /\bjavascript\b/i], ['TypeScript', /\btypescript\b/i], ['Rust', /\brust\b/i], ['Kotlin', /\bkotlin\b/i], ['Swift', /\bswift\b/i],
  ['Ruby', /\bruby\b/i], ['Scala', /\bscala\b/i], ['C', /(?:^|[\s,(/])C(?=\s*(?:,|\/|\)|\bor\b|\band\b|\.|$))/], ['SQL', /\bsql\b/i],
]);
const SKILL_TOPICS = Object.freeze([
  ['data structures and algorithms', /\bdata structures?\b|\balgorithms?\b/i],
  ['object-oriented design', /\bobject[- ]oriented\b|\bOOP\b|\bOOD\b/],
  ['system design and distributed systems', /\bsystem design\b|\bdistributed systems?\b|\bscalab(?:le|ility)\b/i],
  ['databases and SQL queries', /\bdatabases?\b|\bsql\b/i],
  ['operating systems and Linux', /\boperating systems?\b|\blinux\b|\bunix\b/i],
  ['concurrency and multithreading', /\bconcurren(?:cy|t)\b|\bmulti-?thread/i],
  ['computer networking', /\bnetworking\b|\btcp\/?ip\b|\bhttp\b/i],
  ['machine learning basics', /\bmachine learning\b|\bdeep learning\b/i],
  ['web APIs (REST)', /\brest(?:ful)?\b|\bapis?\b/i],
  ['testing and debugging', /\bunit tests?\b|\btesting\b|\bdebugging\b/i],
]);

/**
 * postingSkills(postingText) -> { languages, topics }: the programming languages and the coding-round topics the posting
 * names, from its requirement bullets (postingRequirements' headings), or from the whole text when it has no
 * requirements heading. Read from the posting text only; nothing is added that it does not name.
 */
export function postingSkills(postingText) {
  const text = String(postingText ?? '');
  const lines = [];
  let inReqs = false;
  for (const line of text.split(/\r?\n/)) {
    if (REQ_HEADING.test(line)) {
      inReqs = true;
      continue;
    }
    const b = BULLET.exec(line);
    if (inReqs && b) lines.push(b[1]);
    else if (inReqs && OTHER_HEADING.test(line) && !b) inReqs = false;
  }
  const hay = lines.length ? lines.join('\n') : text;
  return { languages: SKILL_LANGUAGES.filter(([, re]) => re.test(hay)).map(([n]) => n), topics: SKILL_TOPICS.filter(([, re]) => re.test(hay)).map(([n]) => n) };
}

// The coding-practice block of the prep pack: generic practice keyed to the languages and topics the posting names
// (postingSkills). skills: { languages, topics }; reqTexts: the requirement bullets shown, also read for skills.
export function codingPractice(skills = {}, reqTexts = []) {
  const fromReqs = postingSkills((reqTexts ?? []).map((t) => `- ${t}`).join('\n'));
  const langs = [...new Set([...(skills.languages ?? []), ...fromReqs.languages])].filter((l) => l !== 'SQL');
  const topics = [...new Set([...(skills.topics ?? []), ...fromReqs.topics])];
  const lang = langs.length ? `in ${langs.slice(0, 2).join(' or ')} (the posting names ${langs.length === 1 ? 'it' : 'them'})` : 'in the language you know best';
  return [
    `- Practise two medium coding problems a day ${lang}, out loud and timed to about 25 minutes each: arrays and strings, hash maps, two pointers, trees and graphs, then one dynamic programming problem a week.`,
    ...topics.slice(0, 4).map((t) => `- Review ${t}: the posting asks for it; prepare one example of where you used it.`),
    '- Ask the recruiter which language, editor and format (live coding, take-home, whiteboard) the round uses.',
  ];
}

// Standard behavioral prompts, prepared as STAR stories when no story in the bank matches the posting yet.
export const BEHAVIORAL_PROMPTS = Object.freeze([
  'Tell me about a time you worked in a team to finish something.',
  'Tell me about a disagreement or conflict and how you handled it.',
  'Tell me about a mistake or a failure and what you changed after it.',
  'Tell me about something you had to learn quickly to get a task done.',
  'What is the project you are proudest of, and what was your part in it?',
]);

export const QUESTIONS_TO_ASK = Object.freeze([
  'What does success look like in the first 90 days?',
  'What is the team working on right now, and where would I fit in?',
  'How do new hires get feedback and support?',
  'What do you enjoy most about working here?',
  'What are the next steps in the process, and the timeline?',
]);

// Practice prompts from the posting's own requirement bullets, the missing ones first, at most n. Each quotes the
// bullet as written, so a prompt adds no fact the posting does not state.
export function practicePrompts(reqs, n = 5) {
  const clean = (Array.isArray(reqs) ? reqs : []).filter((r) => r && String(r.text ?? '').trim()).map((r) => ({ text: String(r.text).replace(/\s+/g, ' ').trim(), state: r.state }));
  const ordered = [...clean.filter((r) => r.state === 'missing'), ...clean.filter((r) => r.state !== 'missing')];
  return ordered.slice(0, n).map((r) => (r.state === 'missing'
    ? `The role asks for "${r.text}". What is the closest thing you have done, and how would you get up to speed?`
    : `Walk me through a project where your work called for "${r.text}". What did you do, and what was the result?`));
}

/**
 * The prep pack for one interview as markdown, pointing to what already exists: the resume and letter sent, the archived
 * posting, the company research note, matched stories (standard behavioral prompts when none matches), a coding-practice
 * block keyed to the posting's languages and topics (not for a behavioral round or a phone screen), questions to ask and
 * the practice modes. prep: { resume, cover, posting, research, researchFresh, stories: matchStories() result, skills:
 * postingSkills() result }. Paths are shown as given.
 */
export function prepPackText({ company, role, whenLabel, thankYouBy, prep = {} }) {
  const line = (label, v, missing) => `- ${label}: ${v || missing}`;
  const stories = prep.stories ?? [];
  // The gaps triage found for this posting (its missing= list) come first: they are what to prepare hardest.
  const gaps = (Array.isArray(prep.gaps) ? prep.gaps : []).map((g) => String(g ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 8);
  const reqs = (Array.isArray(prep.requirements) ? prep.requirements : []).filter((r) => r && String(r.text ?? '').trim()).slice(0, 5);
  const reqLine = (r) => (r.state === 'missing'
    ? `- ${r.text}: missing. Prepare one example of the closest thing you have done, and how you would learn the rest.`
    : `- ${r.text}: ${r.state === 'met' ? 'met' : r.state === 'partly' ? 'partly met' : 'met or partly'}. Prepare one example from your resume that shows it.`);
  const round = ROUND_PREP[prep.round] ? prep.round : '';
  return [
    `# Interview prep: ${company}${role ? `, ${role}` : ''}`,
    '',
    whenLabel ? `When: ${whenLabel}. Reminders 1 day and 1 hour before.` : 'When: not scheduled yet.',
    thankYouBy ? `Thank-you note due by ${thankYouBy}.` : '',
    round ? `Round: ${round} (read from the invite). ${ROUND_PREP[round]}` : 'Round: the invite does not say; ask the recruiter what the round covers.',
    '',
    ...(reqs.length ? ["## The posting's top requirements", ...reqs.map(reqLine), ''] : []),
    ...(gaps.length ? ['## Gaps the posting asks for (from triage)', ...gaps.map((g) => `- ${g}: prepare an honest answer and what you would do to close it`), ''] : []),
    '## What you sent',
    line('Resume', prep.resume, 'not found; check the batch you approved'),
    line('Cover letter', prep.cover, 'none on file'),
    line('Posting (archived)', prep.posting, 'not archived; save it before the interview if it is still live'),
    '',
    '## Company research',
    prep.research ? `- Note: ${prep.research}${prep.researchFresh === false ? ' (older than your research_cache_days; refresh it)' : ''}` : prep.researchStub ? `- No research note yet: a stub with what to look up is in the prep folder (${prep.researchStub}); fill it in, or run the deep mode for this company and save the note.` : '- No research note yet: run the deep mode for this company, then save the note.',
    '',
    '## Questions to ask',
    ...QUESTIONS_TO_ASK.map((q) => `- ${q}`),
    '',
    "## Stories matched to the job's skills",
    ...(stories.length ? stories.map((s) => `- ${s.title}${s.bestFor ? ` (best for: ${s.bestFor})` : ''}; shares: ${s.matched.slice(0, 6).join(', ')}`) : ['- No story in interview-prep/story-bank.md matches this posting yet; add one with the interview-prep mode. Until then, prepare a STAR story (situation, task, action, result) for each of these standard prompts:', ...BEHAVIORAL_PROMPTS.map((q) => `  - ${q}`)]),
    '- A figure from a story counts only when it traces to your resume: run node story-provenance-check.mjs --summary first.',
    '',
    // A coding round is likely unless the invite named a behavioral round or a phone screen.
    ...(round === 'behavioral' || round === 'phone screen' ? [] : ['## Coding practice', ...codingPractice(prep.skills ?? {}, reqs.map((r) => r.text)), '']),
    '## Practice',
    ...practicePrompts(reqs).map((q) => `- Practise out loud: ${q}`),
    '- Practice questions with feedback: the interview/practice mode (modes/interview/practice.md).',
    '- Time-blocked plan: the interview/plan mode. After the interview: the interview/debrief mode.',
    '',
  ].filter((l, i, all) => !(l === '' && all[i - 1] === '')).join('\n');
}

// Explicit date-and-time phrases in a recruiter's mail ("Tuesday, March 3 at 2:00 PM", "3/4 at 10am", "2026-03-04
// 14:00"): a month name or a numeric date, then a clock time. A weekday alone, "tomorrow" or a time with no date is not
// explicit and gives nothing.
const CLOCK = String.raw`(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?`;
const PROPOSED_RES = [
  ['iso', new RegExp(String.raw`\b(20\d\d)-(\d\d)-(\d\d)[ T,]+(?:at\s+)?${CLOCK}`, 'i')],
  ['month', new RegExp(String.raw`\b(${MONTHS.join('|')})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d\d))?,?\s+(?:at\s+|@\s*|from\s+)?${CLOCK}`, 'i')],
  ['numeric', new RegExp(String.raw`\b(\d{1,2})/(\d{1,2})(?:/(20\d\d|\d\d))?,?\s+(?:at\s+|@\s*|from\s+)?${CLOCK}`, 'i')],
];

/**
 * parseProposedTime(text, tz, { nowMs }) -> { date, time, ms, phrase, conversion } for the first explicit date and time in
 * text, or null. A zone label after the time ("2:00 PM ET", "14:00 UTC", "10am Europe/Berlin") is read and the time
 * converted to the owner's zone tz: date and time are always the owner's, and conversion shows the change ("2:00 PM ET =
 * 11:00 AM PT"; '' when the mail names no zone, and then the time is read in tz). A date with no year takes the year of
 * nowMs, or the next one when that date has passed. A bare hour needs am or pm (unless it is 13 or later or carries
 * minutes).
 */
export function parseProposedTime(text, tz, { nowMs = Date.now() } = {}) {
  const t = String(text ?? '');
  for (const [kind, re] of PROPOSED_RES) {
    const m = re.exec(t);
    if (!m) continue;
    let y;
    let mo;
    let d;
    let rest;
    if (kind === 'iso') [y, mo, d, rest] = [Number(m[1]), Number(m[2]), Number(m[3]), m.slice(4)];
    else if (kind === 'month') [y, mo, d, rest] = [m[3] ? Number(m[3]) : null, MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, Number(m[2]), m.slice(4)];
    else [y, mo, d, rest] = [m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : null, Number(m[1]), Number(m[2]), m.slice(4)];
    let hour = Number(rest[0]);
    const minute = rest[1] ? Number(rest[1]) : 0;
    const half = String(rest[2] ?? '').toLowerCase().replace(/\./g, '');
    if (!half && !rest[1] && hour < 13) continue;
    if (half === 'pm' && hour < 12) hour += 12;
    if (half === 'am' && hour === 12) hour = 0;
    if (hour > 23 || minute > 59) continue;
    const pad = (n) => String(n).padStart(2, '0');
    const nowDate = localParts(nowMs, tz).date;
    let year = y ?? Number(nowDate.slice(0, 4));
    let date = `${year}-${pad(mo)}-${pad(d)}`;
    const rolled = Boolean(!y && realDate(date) && date < nowDate);
    if (rolled) date = `${(year += 1)}-${pad(mo)}-${pad(d)}`;
    if (!realDate(date)) continue;
    const z = zoneAfter(t.slice(m.index + m[0].length));
    const at = inOwnerZone(date, `${pad(hour)}:${pad(minute)}`, z, tz);
    return { date: at.date, time: at.time, ms: at.ms, phrase: `${m[0]}${z?.raw ?? ''}`.trim(), conversion: at.conversion, ...(rolled ? { rolled } : {}), ...(z?.zone ? { zone: z.zone, zoneLabel: z.label } : {}), ...(at.unknownZone ? { unknownZone: at.unknownZone } : {}) };
  }
  return null;
}

// The round length an invite states: "a 30-minute phone screen", "a 1-hour interview", "the call will last about 45
// minutes", "half an hour", "an hour and a half". A length counts only next to an interview word or a duration verb, so
// "reply within 30 minutes" or "90 minutes to complete the assessment" is not a round length, nor is a lead time ("arrive 15
// minutes early", "30 minutes before the interview") or a length in a clause about a test ("the take-home takes 2 hours").
// -> minutes (15 to 480) or null.
const LENGTH_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, fifteen: 15, twenty: 20, thirty: 30, 'forty-five': 45, forty: 40, sixty: 60, ninety: 90 };
const LENGTH = /\b(half an hour|half-hour|(?:an?|one) hour and a half|(\d{1,3}(?:\.5)?|a|an|one|two|three|fifteen|twenty|thirty|forty-five|forty|sixty|ninety)[- ]?(hours?|hrs?|minutes?|mins?)\b|hour-long)/gi;
const ROUND_WORD = /^(?:[- ]long)?\s*(?:[\w-]+\s+){0,3}?(?:interview|call|chat|conversation|meeting|screen|screening|session|round|video|zoom|phone)\b/i;
const DURATION_VERB = /\b(?:last|lasts|take|takes|run|runs|scheduled for|be|is|for)\s+(?:about|approximately|around|roughly|up to)?\s*$/i;
const NOT_LENGTH_AFTER = /^\s*(?:early|earlier|before|after|prior|ahead|in advance)\b/i;
const ASSESSMENT_CLAUSE = /\b(?:take[- ]home|assessment|OA|test|challenge|exercise|assignment|quiz)\b/i;
// Where the clause holding index starts: after the last sentence or clause mark (. ; : ! ?) or "then".
const clauseStart = (t, index) => {
  const head = t.slice(0, index);
  const marks = [...head.matchAll(/[.;:!?]|\bthen\b/gi)];
  return marks.length ? marks[marks.length - 1].index + marks[marks.length - 1][0].length : 0;
};
export function interviewMinutes(text) {
  const t = String(text ?? '');
  for (const m of t.matchAll(LENGTH)) {
    const before = t.slice(Math.max(0, m.index - 30), m.index);
    const after = t.slice(m.index + m[0].length);
    if (/\b(?:within|in the next|in)\s*$/i.test(before) || /^\s*(?:to complete|to finish|time limit|window)/i.test(after)) continue;
    // "15 minutes early", "30 minutes before the interview": a lead time, not the round's length.
    if (NOT_LENGTH_AFTER.test(after)) continue;
    const round = ROUND_WORD.test(after);
    // "The take-home takes 2 hours", "the assessment is 90 minutes long": the length of a test, not of the round.
    if (!round && ASSESSMENT_CLAUSE.test(t.slice(clauseStart(t, m.index), m.index))) continue;
    if (!round && !DURATION_VERB.test(before)) continue;
    const whole = m[1].toLowerCase();
    let minutes;
    if (/half an hour|half-hour/.test(whole)) minutes = 30;
    else if (/hour and a half/.test(whole)) minutes = 90;
    else if (whole === 'hour-long') minutes = 60;
    else {
      const n = /^\d/.test(m[2]) ? Number(m[2]) : LENGTH_WORDS[m[2].toLowerCase()];
      minutes = /^h/i.test(m[3]) ? n * 60 : n;
    }
    if (Number.isFinite(minutes) && minutes >= 15 && minutes <= 480) return Math.round(minutes);
  }
  return null;
}

// ---- class schedule -> after_apply hours ----

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_TOKEN = /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/gi;
const RANGE = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|\u2013|\u2014|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/gi;
const CLASS_BUFFER = 15;
const minutesOf = (h, m, half, otherHalf) => {
  let hour = Number(h);
  const ap = String(half || otherHalf || '').toLowerCase();
  if (ap === 'pm' && hour < 12) hour += 12;
  else if (ap === 'am' && hour === 12) hour = 0;
  // A bare hour from 1 to 6 is an afternoon class ("Tue 1-2:30").
  else if (!ap && hour >= 1 && hour <= 6) hour += 12;
  return hour * 60 + Number(m ?? 0);
};
const freeIn = ([from, to], busy) => {
  let free = [[from, to]];
  for (const [bs, be] of busy) free = free.flatMap(([s, e]) => (be <= s || bs >= e ? [[s, e]] : [...(bs > s ? [[s, bs]] : []), ...(be < e ? [[be, e]] : [])]));
  return free;
};
const intersect = (a, b) => a.flatMap(([s1, e1]) => b.map(([s2, e2]) => [Math.max(s1, s2), Math.min(e1, e2)]).filter(([s, e]) => e > s));
const longest = (list) => list.reduce((n, [s, e]) => Math.max(n, e - s), 0);

/**
 * scheduleFromClasses(text) -> { classes, interview_days, interview_hours, oa_hours } from a class timetable in plain
 * words ("Mon Wed 10:00-11:15; Tue Thu 1-2:30pm"), or null when it names no day with a time. Interview slots go on the
 * weekdays whose free daytime (09:00-17:00, 15 minutes clear of a class) shares a window of an hour or more, the most
 * days first; OA blocks keep 18:00-21:00 when it is free on every day, else the first evening window (17:00-23:00) of two
 * hours or more free on every day. A part with no free window keeps its default (null).
 */
export function scheduleFromClasses(text) {
  const busy = new Map(DAY_NAMES.map((d) => [d, []]));
  let classes = 0;
  for (const part of String(text ?? '').split(/[;\n]+/)) {
    const days = [...new Set([...part.matchAll(DAY_TOKEN)].map((m) => DAY_NAMES.find((d) => d.toLowerCase() === m[1].toLowerCase())))];
    for (const r of part.matchAll(RANGE)) {
      const start = minutesOf(r[1], r[2], r[3], r[6]);
      const end = minutesOf(r[4], r[5], r[6], r[3]);
      if (!(end > start) || end > 24 * 60) continue;
      for (const d of days) {
        busy.get(d).push([start - CLASS_BUFFER, end + CLASS_BUFFER]);
        classes++;
      }
    }
  }
  if (!classes) return null;
  const weekdays = DAY_NAMES.slice(0, 5).map((d) => ({ d, free: freeIn([9 * 60, 17 * 60], busy.get(d)) })).sort((a, b) => longest(b.free) - longest(a.free));
  let days = [];
  let common = null;
  for (const { d, free } of weekdays) {
    const next = common === null ? free : intersect(common, free);
    if (longest(next) >= 60) {
      days.push(d);
      common = next;
    }
  }
  days = DAY_NAMES.filter((d) => days.includes(d));
  const evening = DAY_NAMES.reduce((acc, d) => intersect(acc, freeIn([17 * 60, 23 * 60], busy.get(d))), [[17 * 60, 23 * 60]]);
  const windows = (list, min) => list.filter(([s, e]) => e - s >= min).map(([s, e]) => `${hm(s)}-${hm(e)}`);
  // The default evening window stays when it is free; otherwise the first free evening window of two hours or more.
  const oa = evening.some(([s, e]) => s <= 18 * 60 && e >= 21 * 60) ? ['18:00-21:00'] : windows(evening, 120);
  return {
    classes,
    interview_days: days.length ? days : null,
    interview_hours: common && windows(common, 60).length ? windows(common, 60) : null,
    oa_hours: oa.length ? [oa[0]] : null,
  };
}

// ---- the command runner (pure: each repo reads the store and inputs, then writes what this returns) ----

export const DEFAULT_SETTINGS = Object.freeze({
  oa_hours: ['18:00-21:00'], oa_days: [], oa_minutes: 90,
  interview_days: [...DEFAULT_INTERVIEW.days], interview_hours: [...DEFAULT_INTERVIEW.hours], interview_minutes: DEFAULT_INTERVIEW.minutes, buffer_minutes: DEFAULT_INTERVIEW.bufferMinutes,
  followup_first_days: DEFAULT_FOLLOWUP.firstDays, followup_gap_days: DEFAULT_FOLLOWUP.gapDays, followup_max_extra: DEFAULT_FOLLOWUP.maxExtra,
  stale_days: { ...DEFAULT_STALE_DAYS }, stale_max_per_run: 0, reapply_cooldown_days: 180, checkin_max_per_run: 3,
});

export const emptyStore = () => ({ v: 1, oas: [], interviews: [], offers: [], rejections: [], asked: [], pendingInterviews: [], staleListed: {}, checkins: {} });
// FNV-1a of a string as 8 hex digits: the slug of a part with no Latin letter or digit (a name in another script), so
// two such names never share a key, a uid or a file name.
const fnv = (text) => {
  let h = 0x811c9dc5;
  for (const ch of String(text)) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
};
const slugPart = (p) => {
  const raw = String(p ?? '').trim();
  const latin = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return latin || (raw ? `u${fnv(raw.normalize('NFC').toLowerCase())}` : '');
};
const slug = (...parts) => parts.map(slugPart).filter(Boolean).join('.');
export const uidOf = (...parts) => `${slug(...parts)}@career-ops.local`;
const keyOf = (company, role) => slug(company, role || 'any');
const upsert = (list, item) => {
  const i = list.findIndex((x) => x.key === item.key);
  if (i >= 0) list[i] = { ...list[i], ...item };
  else list.push(item);
  return list[i >= 0 ? i : list.length - 1];
};

// A dated event's uid: '<kind>-<company.role slug>-<date>', so a second run on the same day replaces the entry and two
// roles at one company stay two events.
export const dayUid = (kind, company, role, date) => `${kind}-${slug(company, role)}-${date}@career-ops.local`;
// All-day events start at 00:00 local, and a reminder counts minutes before that start: 900 is 9:00 the day before,
// 2340 is 9:00 two days before, 3780 is 9:00 three days before. None fires at midnight.
export const CLOSING_ALARM_MINUTES = Object.freeze([2340, 900]);
export const DUE_ALARM_MINUTES = Object.freeze([900]);
export const OFFER_ALARM_MINUTES = Object.freeze([3780, 900]);
// The timed thank-you event: half an hour ending at the deadline, with a popup an hour before it starts.
export const THANKS_EVENT_MINUTES = 30;
export const THANKS_ALARM_MINUTES = Object.freeze([60]);

/**
 * Runs one after-apply command. ctx: { store, input, settings, nowMs, tz, name, busy, tracker, closings, repliesWaiting,
 * thanksSent, bigEmployers }. bigEmployers (job-filters.mjs BIG_EMPLOYERS) are the companies whose Applied rows wait
 * BIG_APPLIED_DAYS before a stale close. out.research is a research note stub { name, text } (invite and interview, when
 * input.prep has no research note), written by the repo only when no file of that name exists.
 * Commands: oa, oa-done, plan, invite, interview, interviewed, followup-sent, offer, rejected, due. input.interviewers is
 * [{ name, role }] or 'NAME[:ROLE]' strings (invite, interview, interviewed; input.contact stands for one when none is
 * given) and input.notes the 'NAME: line' debrief notes (interviewed). closings is [{ company, role, date }] (due) and
 * repliesWaiting the outreach replies waiting for an answer (due). Returns { store, lines, drafts: [{ name, text }],
 * events: [calendar event input], prep: { name, text } | null, statusChanges: [{ num, status, note }], contacts: [{ name,
 * company, type: 'interviewer', role }], requests: [{ kind: intro | thanks | connect, company, role, target, targetRole,
 * channel, text, subject?, notBefore, dueBy?, expires?, round }] } (round: the intro's round start, or the thank-you
 * and connect round's date; the repo keys its once-per-person rail on it); thanksSent is [{ company, role?, target, at,
 * round? }] (due), the thank-yous the approved send path recorded as sent and when; checkinCovered is [company] (due),
 * the applications whose follow-up the repo's outreach path already drafts (no check-in for those). The repo writes drafts, .ics and the prep pack, upserts contacts, puts
 * requests on its outreach batch rails (each still needs the user's approval), adds lines to its digest and runs
 * set-status for each status change.
 */
export function afterApply(command, ctx) {
  const s = { ...DEFAULT_SETTINGS, ...(ctx.settings ?? {}) };
  const store = structuredClone(ctx.store ?? emptyStore());
  for (const k of Object.keys(emptyStore())) store[k] ??= emptyStore()[k];
  // Keys are recomputed from company and role, so a record keyed before a slug change (company names with no Latin
  // letter or digit) still matches.
  for (const list of [store.oas, store.interviews, store.offers, store.rejections]) for (const x of list ?? []) if (x?.company != null) x.key = keyOf(x.company, x.role);
  const { nowMs, tz, name } = ctx;
  const input = ctx.input ?? {};
  const today = localParts(nowMs, tz).date;
  const out = { store, lines: [], drafts: [], events: [], prep: null, research: null, statusChanges: [], contacts: [], requests: [] };
  const draft = (kind, company, d) => out.drafts.push({ name: `${today}-${slug(company)}-${kind}.md`, text: draftText(d) });
  const busy = ctx.busy ?? [];
  const company = input.company;
  const role = input.role ?? '';
  const nowIso = new Date(nowMs).toISOString();
  // The people named for this interview: --interviewer entries, else --contact as one.
  const named = (input.interviewers ?? []).map(parseInterviewer).filter(Boolean);
  const people = named.length ? named : parseInterviewer(input.contact ?? '') ? [parseInterviewer(input.contact)] : [];
  const contactsOf = (list) => list.map((r) => ({ name: r.name, company, type: 'interviewer', role: r.role }));

  // An explicit date and time in mail about an invited interview becomes a pending interview: the owner confirms it in one
  // word (after-apply.mjs confirm), which runs interview --at. Nothing is booked here.
  // The time is the owner's local time; a zone the mail names is converted and the conversion shown, so a confirm never
  // books the wrong hour. The round length the mail states (interviewMinutes) goes with it.
  function pendFromText(text, minutes = null) {
    const found = parseProposedTime(text, tz, { nowMs });
    if (!found) return null;
    const length = interviewMinutes(text) ?? minutes;
    // A zone the parser cannot resolve exactly (CET, IST, "Central European Time"): the time stays as the mail wrote it and
    // nothing is pended, so a one-word confirm never books it at a guessed hour.
    if (found.unknownZone) {
      out.lines.push(`ask: interview ${company}${role ? `, ${role}` : ''} at ${found.date} ${found.time} ${found.unknownZone}${length ? `, ${length} minutes` : ''} (read "${found.phrase}"); ${UNKNOWN_ZONE_NOTE}, then book it with after-apply.mjs interview --company "${company}"${role ? ` --role "${role}"` : ''} --at YYYY-MM-DDTHH:MM in your time; nothing is booked before that`);
      return null;
    }
    if (found.ms <= nowMs) return null;
    const at = `${found.date}T${found.time}`;
    const key = keyOf(company, role);
    const id = slug(company, role || 'any', at.replace(/[-:T]/g, ''));
    store.pendingInterviews = store.pendingInterviews.filter((p) => p.key !== key);
    store.pendingInterviews.push({ id, key, company, role, at, seen: today, ...(length ? { minutes: length } : {}), ...(found.conversion ? { conversion: found.conversion } : {}), ...(found.zone ? { zone: found.zone, zoneLabel: found.zoneLabel } : {}) });
    out.lines.push(`proposal: interview ${company}${role ? `, ${role}` : ''} at ${found.date} ${found.time} your time${found.conversion ? ` (${found.conversion})` : ''}${length ? `, ${length} minutes` : ''} (read "${found.phrase}"); say "confirm" to put it on the calendar, write the prep pack and draft the reply accepting it (after-apply.mjs confirm --id ${id}; if it clashes with your calendar the draft says so); nothing is booked or sent before that`);
    return { start: found.ms, end: found.ms + (length ?? minutes ?? s.interview_minutes) * MIN_MS, zone: found.zone, zoneLabel: found.zoneLabel, conversion: found.conversion, rolled: found.rolled === true };
  }

  if (command === 'interview-time') {
    const invited = store.interviews.find((x) => x.key === keyOf(company, role) && x.state === 'invited') ?? (role ? null : store.interviews.find((x) => slug(x.company) === slug(company) && x.state === 'invited'));
    if (!invited) return out;
    const r = input.role ?? '';
    if (!r && invited.role) return afterApply('interview-time', { ...ctx, input: { ...input, role: invited.role } });
    pendFromText(input.text, invited.minutes ?? null);
    return out;
  }

  if (command === 'oa') {
    const given = input.received && Number.isFinite(Date.parse(input.received)) ? String(input.received).trim() : null;
    const received = given ?? new Date(nowMs).toISOString();
    const arrived = /^\d{4}-\d{2}-\d{2}$/.test(received) ? received : localParts(Date.parse(received), tz).date;
    const found = input.deadline ? { date: input.deadline, how: 'given' } : parseDeadline(input.text, { received, tz });
    const key = keyOf(company, role);
    const oa = upsert(store.oas, { key, company, role, num: input.num ?? null, vendor: input.vendor ?? '', arrived, deadline: found?.date ?? null, deadlineTime: found?.time ?? null, deadlineZone: found?.unknownZone ?? null, rank: input.rank ?? null, done: false });
    if (!oa.deadline) {
      if (!store.asked.includes(`oa:${key}`)) {
        store.asked.push(`oa:${key}`);
        out.lines.push(`ask: ${company} OA has no deadline in the mail. When is it due? Answer with: after-apply.mjs oa --company "${company}"${role ? ` --role "${role}"` : ''} --deadline YYYY-MM-DD`);
      }
      out.lines.push(`oa: ${company}${role ? `, ${role}` : ''} arrived ${arrived}; deadline unknown. ${OA_NO_HELP}`);
      return out;
    }
    const reminders = oaReminders({ arrived, deadline: oa.deadline });
    out.lines.push(`oa: ${company}${role ? `, ${role}` : ''} due ${oa.deadline}${oa.deadlineTime ? ` ${oa.deadlineTime} ${zoneWords(oa.deadlineZone)}` : ''}${found?.conversion ? ` (${found.conversion})` : ''}${found?.phrase ? ` (read "${found.phrase}")` : ''}; reminders ${reminders.map((r) => `${r.kind} ${r.date}`).join(', ')}. ${OA_NO_HELP}`);
    out.events.push({ uid: uidOf('oa', company, role), title: `OA due: ${company}${role ? `, ${role}` : ''}`, description: `Online assessment deadline${oa.deadlineTime ? ` at ${oa.deadlineTime} ${zoneWords(oa.deadlineZone)}` : ''}. ${OA_NO_HELP}`, date: oa.deadline, reminders: oaAlarmMinutes(reminders) });
    return out;
  }

  if (command === 'oa-done') {
    const oa = store.oas.find((o) => o.key === keyOf(company, role));
    if (oa) {
      oa.done = true;
      oa.submitted ??= today;
    }
    out.lines.push(oa ? `oa: ${company} marked submitted` : `oa: no open OA for ${company}`);
    return out;
  }

  // The OA workload plan: work blocks for the open OAs with a deadline (all of them, or only those `only` keeps), each
  // OA marked with the deadline it was planned for. Returns the number of OAs planned.
  const planOas = (only = () => true) => {
    // Rank: one set on the OA, else its tracker row's score (a higher score comes first at the same deadline).
    const scoreOf = (o) => Number.parseFloat((ctx.tracker ?? []).find((r) => (o.num && String(r.num) === String(o.num)) || keyOf(r.company, '') === keyOf(o.company, ''))?.score);
    const open = store.oas.filter((o) => !o.done && o.deadline && only(o)).map((o) => ({ ...o, rank: o.rank ?? (Number.isFinite(scoreOf(o)) ? 5 - scoreOf(o) : null) }));
    const plan = workloadPlan(open, { nowMs, tz, hours: s.oa_hours, days: s.oa_days?.length ? s.oa_days : null, busy, minutes: s.oa_minutes });
    for (const o of store.oas.filter((x) => !x.done && x.deadline && only(x))) o.planned = o.deadline;
    for (const p of plan) {
      if (p.unplaced) {
        out.lines.push(`oa plan: ${p.company} due ${p.deadline}: ${p.unplaced}; an extension request is drafted`);
        draft('oa-extension', p.company, extensionDraft({ company: p.company, role: p.role, name, deadline: p.deadline }));
        continue;
      }
      out.lines.push(`oa plan: ${p.company}${p.role ? `, ${p.role}` : ''} (due ${p.deadline}): prep ${slotLabel(p.prep, tz)}, work ${slotLabel(p.work, tz)}${p.onDeadlineDay ? ' (on the deadline day: no earlier opening)' : ''}`);
      out.events.push({ uid: uidOf('oa-block', p.company, p.role), title: `OA work block: ${p.company}`, description: `Prep 30 minutes, then the assessment. ${OA_NO_HELP}`, start: p.prep.start, end: p.work.end, reminders: [30] });
    }
    return plan.length;
  };

  if (command === 'plan') {
    if (!planOas()) out.lines.push('oa plan: no open OA with a deadline');
    return out;
  }

  // A research note stub when the prep inputs found no research note: the repo writes it to its prep folder only when no
  // file of that name exists, so the user's own notes are never overwritten.
  const researchStub = (prep) => {
    if (prep?.research) return '';
    const stubName = researchStubName(company);
    out.research = { name: stubName, text: researchStubText({ company, role, postingUrl: prep?.postingUrl, posting: prep?.posting, rows: prep?.companyRows ?? [], contacts: prep?.contacts ?? [] }) };
    return stubName;
  };

  if (command === 'invite') {
    // The round length: --minutes, else what the invite states, else the interview_minutes setting.
    const minutes = input.minutes ?? interviewMinutes(input.text) ?? s.interview_minutes;
    const slots = proposeSlots({ nowMs, tz, days: s.interview_days, hours: s.interview_hours, minutes, bufferMinutes: s.buffer_minutes, busy });
    const labels = slots.map((x) => slotLabel(x, tz));
    const prior = store.interviews.find((x) => x.key === keyOf(company, role));
    const interviewers = mergeInterviewers(prior?.interviewers, named);
    const round = roundType(input.text) || prior?.round || '';
    // The invite's prep pack name is kept on the record, so the interview command rewrites that same file.
    const prepName = `invited-${slug(company, role)}.md`;
    upsert(store.interviews, { key: keyOf(company, role), company, role, num: input.num ?? null, state: 'invited', invited: today, interviewers, prep: prepName, minutes, ...(round ? { round } : {}), ...(input.contact ? { contact: input.contact } : {}) });
    out.contacts.push(...contactsOf(interviewers));
    // A future time the invite proposes is accepted when the busy list has nothing then, or when there is no busy list
    // (the draft then says the calendar was not checked); other times are offered only when it clashes.
    const proposed = pendFromText(input.text, minutes);
    const calendarChecked = ctx.busyKnown === true;
    // A short buffer (not the 45 minutes kept around offered slots): the employer chose this time, but a meeting that
    // ends right at its start still clashes.
    const clash = proposed && calendarChecked ? overlaps(proposed.start, proposed.end, spans(busy), ACCEPT_BUFFER_MIN * MIN_MS) : false;
    // Only a date the mail wrote for the coming weeks is accepted: a yearless date already past this year (read as next
    // year) or one more than ACCEPT_WITHIN_DAYS out is more likely some other date in the mail, so slots are offered.
    const acceptable = proposed && !proposed.rolled && proposed.start - nowMs <= ACCEPT_WITHIN_DAYS * DAY_MS;
    const proposedLabel = proposed ? `${slotLabel(proposed, tz)}${proposed.conversion ? ` (${proposed.conversion})` : ''}` : '';
    const link = schedulingLink(input.text);
    if (acceptable && !clash) {
      draft('accept', company, acceptReplyDraft({ company, role, contact: input.contact, name, ...proposed, tz, calendar: calendarChecked ? 'free' : 'unknown' }));
      out.lines.push(`interview: ${company} proposed ${proposedLabel}; ${calendarChecked ? 'free on your calendar' : 'calendar not checked'}; reply drafted accepting it, for your OK`);
    } else if (link) {
      draft('booking', company, bookingDraft({ company, role, link, labels }));
      out.lines.push(`interview: ${company} sent a scheduling link; booking prepared for your OK (first choice ${labels[0] ?? 'none found'})${clash ? `; the proposed ${proposedLabel} clashes with your calendar` : ''}`);
    } else {
      draft('slots', company, slotReplyDraft({ company, role, contact: input.contact, name, labels, calendarChecked, clashLabel: clash ? asWrittenLabel(proposed, tz, proposed.zone, proposed.zoneLabel) : '' }));
      out.lines.push(`interview: ${company} reply drafted offering ${labels.length} slot(s): ${labels.join('; ')}${clash ? `; the proposed ${proposedLabel} clashes with your calendar` : ''}`);
    }
    // The prep pack starts at the invite, with no time yet; the interview command writes it again once a time is set.
    out.prep = { name: prepName, text: prepPackText({ company, role, whenLabel: '', thankYouBy: '', prep: { ...(input.prep ?? {}), round: input.prep?.round || round, researchStub: researchStub(input.prep) } }) };
    out.lines.push(`interview: ${company} prep pack written at the invite; it is rewritten once the time is set`);
    return out;
  }

  if (command === 'interview') {
    const [date, time] = String(input.at ?? '').split('T');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || !/^\d{2}:\d{2}$/.test(time ?? '')) throw new Error('interview needs at as YYYY-MM-DDTHH:MM in your time zone');
    const start = zonedMs(date, time, tz);
    const prior = store.interviews.find((x) => x.key === keyOf(company, role));
    // The round length: --minutes, else the length the invite stated (kept on the invited record), else the setting.
    const minutes = input.minutes ?? (prior?.state === 'invited' ? prior.minutes : null) ?? s.interview_minutes;
    const end = start + minutes * MIN_MS;
    const thankYouBy = addDays(date, 1);
    const atIso = new Date(start).toISOString();
    // A round after one already held starts its interviewers over; a moved round offers each intro again with the new
    // day and expiry (the old unsent item no longer matches the round and budget.mjs refuses it).
    const carried = prior?.state === 'done' ? freshRound(prior.interviewers) : prior?.at && prior.at !== atIso ? movedRound(prior.interviewers) : prior?.interviewers;
    // The file the invite wrote (its name is on the record) is the one rewritten with the time; with no invite waiting,
    // as for a later round, a dated name.
    const prepName = prior?.state === 'invited' && prior.prep ? prior.prep : `${date}-${slug(company)}.md`;
    const stored = upsert(store.interviews, { key: keyOf(company, role), company, role, num: input.num ?? prior?.num ?? null, state: 'scheduled', at: atIso, date, minutes, contact: input.contact ?? '', followups: [], interviewers: mergeInterviewers(carried, people), prep: prepName });
    const whenLabel = slotLabel({ start, end }, tz);
    out.events.push({ uid: uidOf('interview', company, role), title: `Interview: ${company}${role ? `, ${role}` : ''}`, description: 'Prep pack in the after-apply prep folder.', start, end, reminders: [...INTERVIEW_ALARM_MINUTES] });
    out.prep = { name: prepName, text: prepPackText({ company, role, whenLabel, thankYouBy, prep: { ...(input.prep ?? {}), round: input.prep?.round || prior?.round || '', researchStub: researchStub(input.prep) } }) };
    // Booking the time the mail proposed (the one-word confirm) also drafts the reply accepting it.
    const accepted = store.pendingInterviews.find((p) => p.key === keyOf(company, role) && p.at === `${date}T${time}`);
    if (accepted && start > nowMs) {
      const calendar = ctx.busyKnown === true ? (overlaps(start, end, spans(busy), ACCEPT_BUFFER_MIN * MIN_MS) ? 'clash' : 'free') : 'unknown';
      draft('accept', company, acceptReplyDraft({ company, role, contact: input.contact || prior?.contact, name, start, end, tz, zone: accepted.zone, zoneLabel: accepted.zoneLabel, calendar }));
    }
    store.pendingInterviews = store.pendingInterviews.filter((p) => p.key !== keyOf(company, role));
    out.contacts.push(...contactsOf(stored.interviewers));
    // One warm intro per interviewer before the round. Its text is a draft file every run, so it is never lost; it goes
    // on the outreach batch rails, waits for an OK and expires at the round's start, so it never goes out after it. The
    // repo sets intro to 'queued' once an item is on a batch (markQueued); until then a later run offers it again.
    let intros = 0;
    if (start > nowMs) {
      for (const r of stored.interviewers.filter((x) => x.intro === 'none')) {
        const d = introDraft({ company, role, person: r.name, name, startMs: start, tz });
        draft(`intro-${slug(r.name)}`, company, { subject: `LinkedIn note to ${r.name}`, body: d.text, note: `${d.note} Send it before the interview starts.` });
        out.requests.push({ kind: 'intro', company, role, target: r.name, targetRole: r.role, channel: 'linkedin', text: d.text, notBefore: nowIso, expires: atIso, round: atIso });
        intros++;
      }
    }
    const ivLine = stored.interviewers.length ? `; interviewers ${stored.interviewers.map((r) => r.name).join(', ')}${intros ? `, ${intros} intro(s) drafted for your OK` : ''}` : '';
    out.lines.push(`interview: ${company} on ${whenLabel}; reminders 1 day and 1 hour before; prep pack written; thank-you due ${thankYouBy}${ivLine}`);
    if (accepted && start > nowMs) out.lines.push(`interview: ${company} reply accepting the proposed time drafted for your OK; nothing is sent`);
    return out;
  }

  if (command === 'interviewed') {
    const iv = store.interviews.find((x) => x.key === keyOf(company, role));
    // Running interviewed again for a round already recorded (to add an address, a person or a note: no --date, or the
    // recorded date) keeps that round's date, end and thank-you deadline; only a different --date records another round,
    // whose interviewers start over.
    const rerun = iv?.state === 'done' && realDate(iv.date ?? '') && (!input.date || input.date === iv.date);
    const date = rerun ? iv.date : (input.date ?? today);
    const interviewers = mergeInterviewers(iv?.state === 'done' && !rerun ? freshRound(iv.interviewers) : iv?.interviewers, people);
    // The round ends at the scheduled start plus its length; with no scheduled time on that day it is now (a round
    // recorded today) or 17:00 that day. Every thank-you is due 24 hours after it.
    const keptEnd = rerun ? Date.parse(iv.roundEnd ?? '') : NaN;
    const roundEnd = Number.isFinite(keptEnd) ? keptEnd : iv?.at && iv.date === date ? Date.parse(iv.at) + (iv.minutes ?? s.interview_minutes) * MIN_MS : date === today ? nowMs : zonedMs(date, '17:00', tz);
    const thanksDue = new Date(roundEnd + DAY_MS).toISOString();
    // A round counts as debriefed once a note was given for it; the due command asks for one the day after it until then.
    const debriefed = (input.notes ?? []).some((n) => String(n ?? '').trim()) || (rerun && iv?.debriefed === true);
    const stored = upsert(store.interviews, { key: keyOf(company, role), company, role, state: 'done', date, followups: iv?.followups ?? [], interviewers, roundEnd: new Date(roundEnd).toISOString(), thankYouBy: thanksDue, debriefed });
    const due = followupDue({ interviewDate: date, firstDays: s.followup_first_days, gapDays: s.followup_gap_days, maxExtra: s.followup_max_extra });
    if (!stored.interviewers.length) {
      const topic = String((input.notes ?? []).find((n) => String(n ?? '').trim()) ?? '').replace(/^[^:]{1,80}:\s*/, '');
      draft('thank-you', company, thankYouDraft({ company, role, contact: input.contact ?? iv?.contact, name, line: topic }));
      out.lines.push(`interview: ${company} done ${date}; thank-you drafted (send by ${due.thankYouBy}); debrief with the interview/debrief mode; first follow-up ${due.next}`);
      if (!topic) out.lines.push(`debrief: ${company} - say what you discussed with each interviewer`);
      return out;
    }
    out.contacts.push(...contactsOf(stored.interviewers));
    const { lines: debrief, unmatched } = debriefLines(input.notes, stored.interviewers);
    for (const r of stored.interviewers) {
      const line = debrief.get(r.name.toLowerCase()) ?? r.note ?? '';
      r.note = line;
      const d = interviewerThanksDraft({ company, role, person: r.name, name, line });
      draft(`thank-you-${slug(r.name)}`, company, { ...d, note: `${d.note}${line ? '' : ' No debrief line for this person yet: add one with --note "NAME: line" and run interviewed again.'}` });
      if (r.thanks !== 'sent') out.requests.push({ kind: 'thanks', company, role, target: r.name, targetRole: r.role, channel: 'email', subject: d.subject, text: d.body, notBefore: nowIso, dueBy: thanksDue, round: date });
      out.requests.push({ kind: 'connect', company, role, target: r.name, targetRole: r.role, channel: 'linkedin', text: '', notBefore: new Date(roundEnd).toISOString(), round: date });
      if (r.thanks !== 'sent') r.thanks = 'drafted';
    }
    for (const u of unmatched) out.lines.push(`interview: debrief note for "${u}" matches no recorded interviewer of ${company}; not used`);
    if (!(input.notes ?? []).length) out.lines.push(`debrief: ${company} - say what you discussed with each interviewer`);
    const nThanks = out.requests.filter((q) => q.kind === 'thanks').length;
    const nConnect = out.requests.filter((q) => q.kind === 'connect').length;
    out.lines.push(`interview: ${company} done ${date}${rerun ? ' (round date kept)' : ''}; ${nThanks} thank-you(s) drafted for your OK (send by ${slotLabel({ start: roundEnd + DAY_MS, end: roundEnd + DAY_MS }, tz).replace(/ to .*$/, '')}), ${nConnect} LinkedIn connect request(s) after the round; debrief with the interview/debrief mode; first follow-up ${due.next}`);
    return out;
  }

  if (command === 'followup-sent') {
    const iv = store.interviews.find((x) => x.key === keyOf(company, role));
    if (iv) iv.followups = [...(iv.followups ?? []), input.date ?? today];
    out.lines.push(iv ? `followup: ${company} recorded (${iv.followups.length})` : `followup: no interview on file for ${company}`);
    return out;
  }

  if (command === 'offer') {
    const received = input.received ?? new Date(nowMs).toISOString();
    const found = input.deadline ? { date: input.deadline } : parseDeadline(input.text, { received, tz });
    const key = keyOf(company, role);
    upsert(store.offers, { key, company, role, num: input.num ?? null, deadline: found?.date ?? null, received: today });
    out.lines.push(`offer: ${company}${found?.date ? ` decide by ${found.date}` : '; no deadline in the mail'}. Compare offers with the ofertas mode and prepare with the offer-prep mode (negotiation-roi.mjs for the numbers).`);
    if (!found?.date && !store.asked.includes(`offer:${key}`)) {
      store.asked.push(`offer:${key}`);
      out.lines.push(`ask: when do you need to answer the ${company} offer? Answer with: after-apply.mjs offer --company "${company}" --deadline YYYY-MM-DD`);
    }
    if (found?.date) out.events.push({ uid: uidOf('offer', company, role), title: `Offer decision due: ${company}`, description: 'Compare with the ofertas mode; negotiate with offer-prep.', date: found.date, reminders: [...OFFER_ALARM_MINUTES] });
    return out;
  }

  if (command === 'rejected') {
    const after = reapplyAfter(today, s.reapply_cooldown_days);
    upsert(store.rejections, { key: keyOf(company, role), company, role, date: today, reapplyAfter: after, contact: input.contact ?? '' });
    draft('feedback-ask', company, feedbackAskDraft({ company, role, contact: input.contact, name }));
    draft('keep-warm', company, keepWarmDraft({ company, contact: input.contact, name }));
    out.lines.push(`rejected: ${company}; feedback ask and keep-warm notes drafted; reapply after ${after}`);
    return out;
  }

  if (command === 'due') {
    const tomorrow = addDays(today, 1);
    // 'today:' lines, one per item due today: the digest's due-today block and the count in the push.
    const todayLines = [];
    const label = (c, r) => `${c}${r ? `, ${r}` : ''}`;
    // The daily run places the OA work blocks (the plan command) when an open OA has a deadline it was not planned for
    // yet: a new OA or a changed deadline. Every open OA is planned together so the blocks never overlap; plan re-plans on
    // request.
    if (store.oas.some((o) => !o.done && o.deadline && o.deadline >= today && o.planned !== o.deadline)) planOas((o) => o.deadline >= today);
    for (const oa of store.oas.filter((o) => !o.done && o.deadline)) {
      const reminders = oaReminders({ arrived: oa.arrived, deadline: oa.deadline });
      for (const r of reminders) {
        if (r.kind !== 'arrival' && r.date === today) out.lines.push(`reminder: ${oa.company} OA due ${oa.deadline} (${r.kind === '3d' ? '3 days' : '1 day'} left). ${OA_NO_HELP}`);
        // The 1-day reminder is also a due-today item, so the due-today block and the count-only push carry it.
        if (r.kind === '1d' && r.date === today) todayLines.push(`oa ${oa.company} due tomorrow (${oa.deadline})`);
      }
      // Every open OA is listed on every run until it is submitted, so a session opened on any day sees it.
      if (oa.deadline >= today) {
        const left = daysBetween(today, oa.deadline);
        out.lines.push(`open: OA ${label(oa.company, oa.role)} due ${oa.deadline}${oa.deadlineTime ? ` ${oa.deadlineTime} ${zoneWords(oa.deadlineZone)}` : ''} (${left === 0 ? 'today' : `${left} day${left === 1 ? '' : 's'} left`})`);
      }
      if (oa.deadline < today) out.lines.push(`reminder: ${oa.company} OA deadline ${oa.deadline} passed; mark it with oa-done or ask for an extension`);
      if (oa.deadline >= today) out.events.push({ uid: uidOf('oa', oa.company, oa.role), title: `OA due: ${label(oa.company, oa.role)}`, description: `Online assessment deadline. ${OA_NO_HELP}`, date: oa.deadline, reminders: oaAlarmMinutes(reminders) });
      if (oa.deadline === today) todayLines.push(`oa ${oa.company} due today`);
    }
    // An OA whose mail gave no deadline is assumed due 5 days after it arrived, with a reminder the day before; setting
    // its deadline (oa --deadline) replaces the assumption.
    for (const oa of store.oas.filter((o) => !o.done && !o.deadline && realDate(o.arrived ?? ''))) {
      const assume = addDays(oa.arrived, 5);
      out.lines.push(`oa ${oa.company} has no deadline: assume ${assume}`);
      if (addDays(oa.arrived, 4) === today) out.lines.push(`reminder: ${oa.company} OA has no deadline; assume it is due ${assume}, tomorrow. ${OA_NO_HELP}`);
      if (assume === today) todayLines.push(`oa ${oa.company} assumed due today`);
    }
    // A submitted OA with no reply after OA_FOLLOWUP_DAYS: one follow-up draft (the user sends it or skips it). A tracker
    // row that moved past Applied or Assessment had its reply.
    for (const oa of store.oas.filter((o) => o.done && realDate(o.submitted ?? '') && !o.followupDrafted)) {
      const waited = daysBetween(oa.submitted, today);
      if (waited < OA_FOLLOWUP_DAYS) continue;
      const row = (ctx.tracker ?? []).find((r) => (oa.num && r.num && String(r.num) === String(oa.num)) || slug(r.company) === slug(oa.company));
      if (row && !/^(applied|assessment)$/i.test(String(row.status ?? '').trim())) continue;
      oa.followupDrafted = today;
      draft('oa-followup', oa.company, oaFollowupDraft({ company: oa.company, role: oa.role, name, submitted: oa.submitted }));
      out.lines.push(`due: follow-up on the ${label(oa.company, oa.role)} OA drafted (submitted ${oa.submitted}, no reply in ${waited} days); send it yourself or skip it`);
      todayLines.push(`follow-up ${oa.company} OA follow-up drafted`);
    }
    // Thank-yous the repo found sent through the approved send path ([{ company, role?, target, at, round? }]): that
    // interviewer is no longer owed one for that round, in the store, the due-today block, the push and the calendar. A
    // send counts only for the same company and role and for its round (the item's round tag, else a send after the
    // round ended), so a thank-you from an earlier round never covers a later one.
    for (const sent of ctx.thanksSent ?? []) {
      const sentMs = Date.parse(sent.at ?? '');
      for (const iv of store.interviews.filter((x) => (sent.role == null ? slug(x.company) === slug(sent.company) : x.key === keyOf(sent.company, sent.role)))) {
        if (iv.state !== 'done') continue;
        if (sent.round && sent.round !== iv.date) continue;
        // A send tagged with its round counts for that round whenever it went out (an interview that ends early is often
        // thanked before its booked end); an untagged send counts only once the round has ended.
        const endMs = Date.parse(iv.roundEnd ?? '');
        if (!sent.round && Number.isFinite(endMs) && !(sentMs >= endMs)) continue;
        for (const r of iv.interviewers ?? []) if (samePerson(r.name, sent.target)) r.thanks = 'sent';
      }
    }
    for (const iv of store.interviews) {
      const minutes = iv.minutes ?? s.interview_minutes;
      // The day after a round with no debrief note (held, or still scheduled and not recorded): one due item asking for a
      // line per interviewer, which the thank-yous use. Asked once per round, up to 3 days late when a run was missed.
      const noted = iv.debriefed === true || (iv.interviewers ?? []).some((r) => String(r.note ?? '').trim());
      if ((iv.state === 'done' || iv.state === 'scheduled') && realDate(iv.date ?? '') && iv.date < today && daysBetween(iv.date, today) <= 3 && !noted && iv.debriefAsked !== iv.date) {
        iv.debriefAsked = iv.date;
        const cmd = `after-apply.mjs interviewed --company "${iv.company}"${iv.role ? ` --role "${iv.role}"` : ''}${iv.state === 'done' ? ` --date ${iv.date}` : ''} --note "NAME: what you discussed"`;
        out.lines.push(`due: debrief owed for ${label(iv.company, iv.role)} (interview ${iv.date}): say one line per interviewer, then run ${cmd}`);
        todayLines.push(`debrief ${iv.company} owed: one line per interviewer (${cmd})`);
      }
      if (iv.state === 'scheduled' && iv.date === tomorrow) out.lines.push(`reminder: ${iv.company} interview tomorrow (${slotLabel({ start: Date.parse(iv.at), end: Date.parse(iv.at) + minutes * MIN_MS }, tz)})`);
      if (iv.state === 'scheduled' && iv.date === today) out.lines.push(`reminder: ${iv.company} interview today; a 1-hour reminder is on the calendar`);
      if (iv.state === 'scheduled' && iv.date < today) out.lines.push(`reminder: ${iv.company} interview on ${iv.date} is past; run after-apply.mjs interviewed for the thank-you and follow-ups`);
      if (iv.state === 'scheduled' && iv.date >= today && Number.isFinite(Date.parse(iv.at))) {
        const start = Date.parse(iv.at);
        out.events.push({ uid: uidOf('interview', iv.company, iv.role), title: `Interview: ${label(iv.company, iv.role)}`, description: 'Prep pack in the after-apply prep folder.', start, end: start + minutes * MIN_MS, reminders: [...INTERVIEW_ALARM_MINUTES] });
        if (iv.date === today) todayLines.push(`interview ${iv.company} at ${localParts(start, tz).time}`);
      }
      if (iv.state !== 'done') continue;
      const row = (ctx.tracker ?? []).find((r) => slug(r.company) === slug(iv.company));
      if (row && !/^interview$/i.test(row.status)) continue;
      const due = followupDue({ interviewDate: iv.date, sent: iv.followups ?? [], firstDays: s.followup_first_days, gapDays: s.followup_gap_days, maxExtra: s.followup_max_extra });
      if (today <= due.thankYouBy && !(iv.followups ?? []).length) out.lines.push(`due: thank-you to ${iv.company} by ${due.thankYouBy}`);
      // The thank-you event sits on the day it is due: 24 hours after the round when the interviewers are recorded.
      const owed = (iv.interviewers ?? []).filter((r) => r.thanks !== 'sent');
      const thanksDate = Number.isFinite(Date.parse(iv.thankYouBy ?? '')) ? localParts(Date.parse(iv.thankYouBy), tz).date : due.thankYouBy;
      if (!(iv.followups ?? []).length && thanksDate >= today && (owed.length || !(iv.interviewers ?? []).length)) {
        const byMs = Date.parse(iv.thankYouBy ?? '');
        const when = Number.isFinite(byMs) ? { start: byMs - THANKS_EVENT_MINUTES * MIN_MS, end: byMs, reminders: [...THANKS_ALARM_MINUTES] } : { date: thanksDate, reminders: [...DUE_ALARM_MINUTES] };
        out.events.push({ uid: dayUid('thank-you', iv.company, iv.role, thanksDate), title: `Thank-you due: ${iv.company}`, description: owed.length ? `One thank-you each to ${owed.map((r) => r.name).join(', ')}; drafts wait in your outreach batch.` : 'Send the thank-you drafted after the interview.', ...when });
        if (thanksDate === today) todayLines.push(`thank-you ${iv.company}${owed.length ? ` to ${owed.map((r) => r.name).join(', ')}` : ''}${iv.thankYouBy ? ` by ${localParts(Date.parse(iv.thankYouBy), tz).time}` : ''}`);
      }
      if (!due.done && due.next >= today) out.events.push({ uid: dayUid('follow-up', iv.company, iv.role, due.next), title: `Follow-up due: ${iv.company}`, description: `Follow-up ${due.sentCount + 1} of ${1 + s.followup_max_extra}; record it with followup-sent once sent.`, date: due.next, reminders: [...DUE_ALARM_MINUTES] });
      if (!due.done && due.next <= today && !(iv.drafted ?? []).includes(due.sentCount + 1)) {
        iv.drafted = [...(iv.drafted ?? []), due.sentCount + 1];
        draft(`followup-${due.sentCount + 1}`, iv.company, followupDraft({ company: iv.company, role: iv.role, contact: iv.contact, name, n: due.sentCount + 1 }));
        out.lines.push(`due: follow-up ${due.sentCount + 1} of ${1 + s.followup_max_extra} to ${iv.company} drafted; record it with followup-sent once sent`);
        todayLines.push(`follow-up ${iv.company} follow-up ${due.sentCount + 1} drafted`);
      } else if (!due.done && due.next === today) todayLines.push(`follow-up ${iv.company} follow-up ${due.sentCount + 1} due`);
    }
    for (const o of store.offers.filter((x) => x.deadline)) {
      const left = daysBetween(today, o.deadline);
      if (left >= 0 && left <= 3) {
        out.lines.push(`reminder: ${o.company} offer decision due ${o.deadline} (${left} day(s)); compare with ofertas, negotiate with offer-prep`);
        todayLines.push(`offer ${o.company} decide by ${o.deadline} (${left} day(s))`);
      }
      if (left >= 0) out.events.push({ uid: uidOf('offer', o.company, o.role), title: `Offer decision due: ${o.company}`, description: 'Compare with the ofertas mode; negotiate with offer-prep.', date: o.deadline, reminders: [...OFFER_ALARM_MINUTES] });
    }
    // Closing dates of the rows the user is acting on (the repo passes them): popups 2 days and 1 day before.
    const seen = new Set();
    for (const c of ctx.closings ?? []) {
      if (!c?.company || !realDate(c.date ?? '') || c.date < today) continue;
      const uid = dayUid('closing', c.company, c.role, c.date);
      if (seen.has(uid)) continue;
      seen.add(uid);
      out.events.push({ uid, title: `Closes: ${label(c.company, c.role)}`, description: 'The posting closes on this day; apply before it does.', date: c.date, reminders: [...CLOSING_ALARM_MINUTES] });
      if (c.date === today) todayLines.push(`closing ${c.company}${c.role ? ` ${c.role}` : ''} closes today`);
    }
    // A pending interview time waits for the owner's one-word confirm; one already past is dropped.
    store.pendingInterviews = store.pendingInterviews.filter((p) => zonedMs(...p.at.split('T'), tz) > nowMs);
    for (const p of store.pendingInterviews) {
      out.lines.push(`proposal: interview ${label(p.company, p.role)} at ${p.at.replace('T', ' ')} your time${p.conversion ? ` (${p.conversion})` : ''}${p.minutes ? `, ${p.minutes} minutes` : ''} read from mail; say "confirm" to put it on the calendar (after-apply.mjs confirm --id ${p.id})`);
      todayLines.push(`confirm interview ${p.company} at ${p.at.replace('T', ' ')}`);
    }
    // An Applied row with no reply gets one check-in draft followup_first_days after it was sent (a draft only, for the
    // user to send or skip), at most checkin_max_per_run a run, so an old tracker never gets a burst of drafts.
    const active = withAfterApplyActivity(ctx.tracker ?? [], store, today);
    for (const r of checkinRows(active, { today, firstDays: s.followup_first_days, staleLimit: s.stale_days?.Applied, checkins: store.checkins, covered: ctx.checkinCovered }).slice(0, Math.max(0, s.checkin_max_per_run))) {
      store.checkins[r.key] = today;
      draft('checkin', r.company, checkinDraft({ company: r.company, role: r.role, name, applied: r.appliedOn || '' }));
      out.lines.push(`due: check-in on ${label(r.company, r.role)} drafted (Applied ${r.days} days, no reply); send it yourself or skip it`);
      todayLines.push(`follow-up ${r.company} check-in drafted`);
    }
    const stale = staleRows(active, { today, staleDays: s.stale_days, bigEmployers: ctx.bigEmployers ?? [] });
    // A mass close is spread out: at most stale_max_per_run rows close a run, the oldest first, and the rest wait for a
    // later run. A row with no status-log history (its Date column is the evaluation date, not its last news) and an
    // interview or an offer are only proposed.
    const { close, propose } = staleSplit(stale, s.stale_max_per_run);
    for (const r of propose) {
      const rowLabel = label(r.company, r.role);
      // A stale proposal is listed once a week (STALE_LIST_DAYS), never as a due-today item: it waits for the user but is
      // not due on any one day, so it would otherwise fill the due-today block and its push every day.
      const listKey = `${r.num ?? ''}|${slug(r.company, r.role)}|${r.status}`;
      const listed = store.staleListed[listKey];
      if (realDate(listed ?? '') && daysBetween(listed, today) < STALE_LIST_DAYS) continue;
      store.staleListed[listKey] = today;
      // An interview or offer gets no command hint: the user closes it by naming it, never on a hint in the digest.
      const accept = r.num && !closedOnlyByUser(r.status) ? `; close it now with after-apply.mjs stale --accept ${r.num}` : '';
      out.lines.push(`stale: ${rowLabel} looks stale (${r.status} ${r.days} days); proposed ${closedOnlyByUser(r.status) ? 'Rejected' : 'Rejected (ghosted)'}, not changed: ${r.why}${accept}; listed again in ${STALE_LIST_DAYS} days`);
    }
    for (const r of close) {
      out.statusChanges.push({ num: r.num, status: 'Rejected', note: ghostNote(r) });
      out.lines.push(`stale: ${label(r.company, r.role)} closed as Rejected, ghosted (${r.status} ${r.days} days)`);
    }
    const replies = Math.max(0, Math.floor(Number(ctx.repliesWaiting) || 0));
    if (replies) todayLines.push(`replies ${replies}`);
    out.lines.push(...todayLines.map((l) => `today: ${l}`));
    if (!out.lines.length) out.lines.push('after-apply: nothing due today');
    return out;
  }

  // The stale proposals, and the user's accept of them: input.accept is a tracker # (any stale row, an interview or
  // offer included, since the user names it) or 'all' (every stale row except interviews and offers, which are closed
  // only by number). Accepted rows come back as statusChanges for set-status.mjs; nothing else changes.
  if (command === 'stale') {
    const stale = staleRows(withAfterApplyActivity(ctx.tracker ?? [], store, today), { today, staleDays: s.stale_days, bigEmployers: ctx.bigEmployers ?? [] });
    const label = (r) => `#${r.num ?? '?'} ${r.company}${r.role ? `, ${r.role}` : ''}`;
    const accept = String(input.accept ?? '').trim();
    if (!accept) {
      for (const r of stale) out.lines.push(`stale: ${label(r)} (${r.status} ${r.days} days, limit ${r.limit})${closedOnlyByUser(r.status) ? ', closed only by its number' : ''}`);
      out.lines.push(stale.length ? `stale: ${stale.length} row(s); close one with after-apply.mjs stale --accept <tracker#>, or every one but interviews and offers with --accept all` : 'stale: no stale rows');
      return out;
    }
    const chosen = accept === 'all' ? stale.filter((r) => r.num && !closedOnlyByUser(r.status)) : stale.filter((r) => String(r.num) === accept);
    if (!chosen.length) out.lines.push(accept === 'all' ? 'stale: nothing to close' : `stale: #${accept} is not a stale row; nothing changed`);
    for (const r of chosen) {
      out.statusChanges.push({ num: r.num, status: 'Rejected', note: ghostNote(r, true) });
      out.lines.push(`stale: ${label(r)} closed as Rejected on your accept (${r.status} ${r.days} days)`);
    }
    return out;
  }

  throw new Error(`unknown after-apply command ${command}`);
}

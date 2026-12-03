// Shared module. Source of truth: career-ops-student-pack lib/shared/calendar-ics.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Calendar events for OA deadlines, OA work blocks and interviews, in two forms with the same reminders: the event JSON
// an interactive Claude session hands to the Google Calendar connector, and an RFC 5545 .ics file for Codex users or
// anyone without the connector. Times are written in UTC, so the file needs no VTIMEZONE block. parseIcs reads a file
// back, so a generated file is checked before it is offered.

const utcStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const dateStamp = (date) => date.replace(/-/g, '');
const nextDate = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

/**
 * One event. Either start/end in ms (a timed event) or date (an all-day event on YYYY-MM-DD). reminders are minutes
 * before the start. Returns the Google Calendar API event shape (uid goes in iCalUID, the API's field, so a re-add matches
 * the same event), which the connector call passes as is and the .ics writer reads as UID.
 */
export function calendarEvent({ uid, title, description = '', start, end, date, reminders = [] }) {
  if (!uid || !title) throw new Error('calendarEvent needs uid and title');
  const timed = Number.isFinite(start) && Number.isFinite(end);
  if (!timed && !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) throw new Error('calendarEvent needs start and end, or date');
  return {
    iCalUID: uid,
    summary: title,
    description,
    start: timed ? { dateTime: new Date(start).toISOString() } : { date },
    end: timed ? { dateTime: new Date(end).toISOString() } : { date: nextDate(date) },
    reminders: { useDefault: false, overrides: [...new Set(reminders)].sort((a, b) => b - a).map((minutes) => ({ method: 'popup', minutes })) },
  };
}

// RFC 5545 text escaping, then folding at 75 octets with CRLF and one leading space.
const escapeText = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function fold(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts = [];
  let i = 0;
  let limit = 75;
  while (i < bytes.length) {
    let j = Math.min(i + limit, bytes.length);
    // Never split inside a UTF-8 sequence: back up while the next byte is a continuation byte.
    while (j < bytes.length && (bytes[j] & 0xc0) === 0x80) j--;
    parts.push(bytes.subarray(i, j).toString('utf8'));
    i = j;
    limit = 74;
  }
  return parts.join('\r\n ');
}
const duration = (minutes) => (minutes % 1440 === 0 ? `-P${minutes / 1440}D` : minutes % 60 === 0 ? `-PT${minutes / 60}H` : `-PT${minutes}M`);

// The .ics text for a list of calendarEvent objects. now is the DTSTAMP instant (ms).
export function toIcs(events, { now = Date.now(), prodId = '-//career-ops//after-apply//EN' } = {}) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${prodId}`, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${e.iCalUID}`, `DTSTAMP:${utcStamp(now)}`);
    if (e.start.dateTime) lines.push(`DTSTART:${utcStamp(Date.parse(e.start.dateTime))}`, `DTEND:${utcStamp(Date.parse(e.end.dateTime))}`);
    else lines.push(`DTSTART;VALUE=DATE:${dateStamp(e.start.date)}`, `DTEND;VALUE=DATE:${dateStamp(e.end.date)}`);
    lines.push(`SUMMARY:${escapeText(e.summary)}`);
    if (e.description) lines.push(`DESCRIPTION:${escapeText(e.description)}`);
    for (const { minutes } of e.reminders?.overrides ?? []) {
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeText(e.summary)}`, `TRIGGER:${duration(minutes)}`, 'END:VALARM');
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

// One pass, so an escaped backslash followed by n stays a backslash and an n.
const unescapeText = (s) => s.replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
const STAMP = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
const parseStamp = (v) => {
  const m = STAMP.exec(v);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
};
const triggerMinutes = (v) => {
  const m = /^-P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(v);
  return m && (m[1] || m[2] || m[3]) ? (+(m[1] ?? 0)) * 1440 + (+(m[2] ?? 0)) * 60 + (+(m[3] ?? 0)) : NaN;
};

/**
 * Reads an .ics file back: unfolds lines, checks every BEGIN has its END, every event has UID, DTSTAMP, DTSTART and
 * SUMMARY, and every alarm a valid negative TRIGGER. Throws an Error naming the first problem. Returns
 * [{ uid, summary, description, start, end, allDay, alarms: [minutes] }] with start/end in ms (all-day at UTC midnight).
 */
export function parseIcs(text) {
  const raw = String(text ?? '');
  if (/(^|[^\r])\n/.test(raw)) throw new Error('ics: lines must end with CRLF');
  const lines = raw.replace(/\r\n[ \t]/g, '').split('\r\n').filter((l) => l.length);
  const stack = [];
  const events = [];
  let ev = null;
  let alarm = null;
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 1) throw new Error(`ics: malformed line ${JSON.stringify(line)}`);
    const [name, ...params] = line.slice(0, colon).split(';');
    const value = line.slice(colon + 1);
    if (name === 'BEGIN') {
      stack.push(value);
      if (value === 'VEVENT') ev = { alarms: [] };
      if (value === 'VALARM') alarm = {};
      continue;
    }
    if (name === 'END') {
      if (stack.pop() !== value) throw new Error(`ics: END:${value} does not close the open block`);
      if (value === 'VALARM') {
        if (!Number.isFinite(alarm.trigger)) throw new Error('ics: alarm without a valid TRIGGER');
        ev.alarms.push(alarm.trigger);
        alarm = null;
      }
      if (value === 'VEVENT') {
        for (const k of ['uid', 'stamp', 'start', 'summary']) if (ev[k] === undefined || Number.isNaN(ev[k])) throw new Error(`ics: event without ${k.toUpperCase()}`);
        events.push(ev);
        ev = null;
      }
      continue;
    }
    if (alarm) {
      if (name === 'TRIGGER') alarm.trigger = triggerMinutes(value);
      continue;
    }
    if (!ev) continue;
    const isDate = params.includes('VALUE=DATE');
    const when = (v) => (isDate ? Date.parse(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T00:00:00Z`) : parseStamp(v));
    if (name === 'UID') ev.uid = value;
    else if (name === 'DTSTAMP') ev.stamp = parseStamp(value);
    else if (name === 'DTSTART') {
      ev.start = when(value);
      ev.allDay = isDate;
    } else if (name === 'DTEND') ev.end = when(value);
    else if (name === 'SUMMARY') ev.summary = unescapeText(value);
    else if (name === 'DESCRIPTION') ev.description = unescapeText(value);
  }
  if (stack.length) throw new Error(`ics: ${stack.at(-1)} is never closed`);
  return events.map(({ stamp, ...e }) => ({ ...e, alarms: e.alarms.sort((a, b) => b - a) }));
}

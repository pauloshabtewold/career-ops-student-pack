// lib/shared/calendar-ics.mjs: Google Calendar event JSON, the .ics writer (CRLF, escaping, folding, alarms) and the
// parseIcs read-back that rejects a malformed file.
//
// Run:  node --test --test-concurrency=1 tests/shared/calendar-ics.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calendarEvent, parseIcs, toIcs } from '../../lib/shared/calendar-ics.mjs';

const NOW = Date.parse('2026-12-03T00:00:00Z');

test('calendarEvent gives the connector shape: timed or all-day, reminders as popup overrides, largest first', () => {
  const timed = calendarEvent({ uid: 'i@x', title: 'Interview', start: Date.parse('2026-12-09T18:00:00Z'), end: Date.parse('2026-12-09T18:45:00Z'), reminders: [60, 1440, 60] });
  assert.deepEqual(timed.start, { dateTime: '2026-12-09T18:00:00.000Z' });
  assert.deepEqual(timed.reminders, { useDefault: false, overrides: [{ method: 'popup', minutes: 1440 }, { method: 'popup', minutes: 60 }] });
  const day = calendarEvent({ uid: 'o@x', title: 'OA due', date: '2026-12-31' });
  assert.deepEqual([day.start, day.end], [{ date: '2026-12-31' }, { date: '2027-01-01' }]);
  assert.throws(() => calendarEvent({ uid: 'x', title: 'No time' }), /needs start and end, or date/);
});

test('toIcs writes CRLF lines, escapes text, folds at 75 octets and round-trips through parseIcs with the same alarms', () => {
  const long = 'OA due: Northwind Robotics, Software Engineer Intern; a title long enough to fold more than once over the limit é';
  const events = [
    calendarEvent({ uid: 'oa.northwind@uid.example.com', title: long, description: 'line one\nline two, with comma', date: '2026-12-10', reminders: [4320, 1440] }),
    calendarEvent({ uid: 'iv@uid.example.com', title: 'Interview', start: Date.parse('2026-12-09T17:30:00Z'), end: Date.parse('2026-12-09T18:15:00Z'), reminders: [1440, 60] }),
  ];
  const ics = toIcs(events, { now: NOW });
  assert.ok(ics.endsWith('\r\n') && !/[^\r]\n/.test(ics), 'CRLF only');
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, `line over 75 octets: ${line}`);
  assert.match(ics, /TRIGGER:-P3D\r\n/);
  assert.match(ics, /TRIGGER:-PT1H\r\n/);
  assert.match(ics, /DTSTART;VALUE=DATE:20261210\r\n/);
  const back = parseIcs(ics);
  assert.equal(back.length, 2);
  assert.equal(back[0].summary, long);
  assert.equal(back[0].description, 'line one\nline two, with comma');
  assert.deepEqual(back[0].alarms, [4320, 1440]);
  assert.equal(back[0].allDay, true);
  assert.deepEqual([back[1].start, back[1].end, back[1].alarms], [Date.parse('2026-12-09T17:30:00Z'), Date.parse('2026-12-09T18:15:00Z'), [1440, 60]]);
});

test('parseIcs rejects LF-only files, unclosed blocks, events without a UID and alarms without a trigger', () => {
  const good = toIcs([calendarEvent({ uid: 'a@b', title: 'T', date: '2026-12-10', reminders: [1440] })], { now: NOW });
  assert.throws(() => parseIcs(good.replace(/\r\n/g, '\n')), /CRLF/);
  assert.throws(() => parseIcs(good.replace('END:VCALENDAR\r\n', '')), /never closed/);
  assert.throws(() => parseIcs(good.replace('UID:a@b\r\n', '')), /without UID/);
  assert.throws(() => parseIcs(good.replace('TRIGGER:-P1D', 'TRIGGER:soon')), /TRIGGER/);
});

test('review 11: the event carries iCalUID, the Google Calendar API field, so a re-add matches the same event', () => {
  const e = calendarEvent({ uid: 'iv.northwind@uid.example.com', title: 'Interview', date: '2026-12-09' });
  assert.equal(e.iCalUID, 'iv.northwind@uid.example.com');
  assert.equal(e.uid, undefined, 'no field the API does not know');
  assert.match(toIcs([e], { now: NOW }), /\r\nUID:iv\.northwind@uid\.example\.com\r\n/);
});

test('review 12: a literal backslash followed by n round-trips as text, not as a line break', () => {
  const e = calendarEvent({ uid: 'a@b', title: 'Path C:\\new\\notes, line two\nnext', date: '2026-12-10' });
  assert.equal(parseIcs(toIcs([e], { now: NOW }))[0].summary, 'Path C:\\new\\notes, line two\nnext');
});

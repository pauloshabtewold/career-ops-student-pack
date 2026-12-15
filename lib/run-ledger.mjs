// data/student-runs.tsv: one row per scheduled run (start, end, kind, status, detail), so a laptop that slept through runs
// catches up once on the next run and the digest names what was missed instead of silently skipping days.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClock } from './clock.mjs';
import { isPidAlive, withLock } from './dir-lock.mjs';
import { appendTsv, parseTsv, readTsv, writeTsvAtomic } from './tsv.mjs';

export const RUNS_FILE = 'student-runs.tsv';
// detail names the failed steps of a run that still finished ok (failed=<step>,<step>), as personal's runs.tsv does.
const HEADER = ['start', 'end', 'kind', 'status', 'detail'];
export const MAX_LISTED = 7;
const DAY_MS = 86400000;

// Recorded runs from the run ledger.
export async function readRuns(dataDir) {
  return (await readTsv(join(dataDir, RUNS_FILE))).rows;
}

// A ledger written before the detail column gets it first, so the detail of a new row is read back by its name.
export async function recordRun(dataDir, row) {
  const file = join(dataDir, RUNS_FILE);
  const oldHeader = (f) => {
    const { header } = existsSync(f) ? parseTsv(readFileSync(f, 'utf8')) : { header: [] };
    return header.length > 0 && !header.includes('detail');
  };
  if (oldHeader(file)) {
    await withLock(file, () => {
      if (oldHeader(file)) writeTsvAtomic(file, HEADER, parseTsv(readFileSync(file, 'utf8')).rows);
    });
  }
  return appendTsv(file, HEADER, [row]);
}

// A run finished when it has an end; a status other than ok (a run that recorded its failure) does not count.
const finished = (r) => Boolean(r.end) && (!r.status || r.status === 'ok');

// The start of the last finished run of this kind, or null.
export function lastSuccess(rows, kind) {
  const ok = rows.filter((r) => r.kind === kind && finished(r)).map((r) => r.start).sort();
  return ok.length ? ok.at(-1) : null;
}

// The start of the run that makes a day done, or null: the last ok run of this kind on that day (isDay(start)) with no
// failed step, else its second ok run, so a run whose step failed (failed=<step> in detail) is retried once that day.
export function dayDone(rows, kind, isDay) {
  const ok = rows.filter((r) => r.kind === kind && finished(r) && r.start && isDay(r.start)).sort((a, b) => String(a.start).localeCompare(String(b.start)));
  const clean = ok.filter((r) => !/(?:^|;)failed=/.test(r.detail ?? ''));
  if (clean.length) return clean.at(-1).start;
  return ok.length >= 2 ? ok.at(-1).start : null;
}

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const toDate = (v) => (v instanceof Date ? v : new Date(v));

// Local dates of runs recorded as paused: a day the student paused on purpose is not a missed run.
export function pausedDates(rows, tz) {
  const clock = createClock({ timezone: tz || undefined });
  return rows.filter((r) => r.status === 'paused' && r.start).map((r) => clock.localTime(toDate(r.start)).date);
}

/**
 * Missed slots since the last successful run, called as missedSlots({ lastSuccess, now, tz, kind, skip }) or
 * missedSlots(lastSuccess, now, tz). lastSuccess and now may be Dates or strings; a YYYY-MM-DD lastSuccess is that local
 * date. Daily: each local date strictly between the last success and today, minus the dates in skip (paused days); the
 * most recent MAX_LISTED are listed in dates and count is how many more there were. Hourly misses collapse into one
 * count, because the next hourly run covers them all. Returns { dates, count }.
 */
export const CATCH_UP_DAYS = 400;

export function missedSlots(arg, nowArg, tzArg) {
  const named = arg !== null && typeof arg === 'object' && !(arg instanceof Date);
  const { lastSuccess: last, now: rawNow, tz, kind = 'daily', skip = [] } = named ? arg : { lastSuccess: arg, now: nowArg, tz: tzArg };
  if (!last) return { dates: [], count: 0 };
  const now = rawNow == null ? new Date() : toDate(rawNow);
  if (kind === 'hourly') {
    const hours = Math.floor((now.getTime() - toDate(last).getTime()) / 3600000) - 1;
    return { dates: [], count: Math.max(0, hours) };
  }
  const clock = createClock({ timezone: tz || undefined });
  const today = clock.localTime(now).date;
  const from = LOCAL_DATE.test(String(last)) ? String(last) : clock.localTime(toDate(last)).date;
  const skipped = new Set(skip);
  const dates = [];
  // At most CATCH_UP_DAYS days before today are walked, so a very old or malformed last-success date cannot make the walk
  // unbounded (personal's 400-day bound); the most recent days are the ones kept.
  const floor = addDays(today, -CATCH_UP_DAYS);
  const start = addDays(from, 1) > floor ? addDays(from, 1) : floor;
  for (let d = start; d < today; d = addDays(d, 1)) if (!skipped.has(d)) dates.push(d);
  const listed = dates.slice(-MAX_LISTED);
  return { dates: listed, count: dates.length - listed.length };
}

// Digest line naming missed run dates; null when none were missed.
export function missedLine({ dates, count }) {
  if (!dates.length && !count) return null;
  const more = count ? ` and ${count} earlier date${count === 1 ? '' : 's'}` : '';
  return `missed runs: ${dates.join(', ')}${more}; this run caught up once`;
}

// The daily scheduled run marks itself while it runs (scheduled.mjs), so the hourly job holds approved sends back until
// it ends: the pack's counterpart of the personal repo's scheduled-run refusal. A marker whose process is gone, or older
// than DAILY_MARKER_MAX_MS, is stale and does not hold anything back.
export const DAILY_MARKER = '.daily-run-active';
export const DAILY_MARKER_MAX_MS = 12 * 60 * 60 * 1000;

export function markDailyRun(dataDir, { pid = process.pid, now = new Date() } = {}) {
  writeFileSync(join(dataDir, DAILY_MARKER), `${JSON.stringify({ pid, started: now.toISOString() })}\n`);
}

export const clearDailyRun = (dataDir) => rmSync(join(dataDir, DAILY_MARKER), { force: true });

// { pid, started } of a daily run still in progress, or null.
export function dailyRunActive(dataDir, { now = Date.now(), isAlive = isPidAlive } = {}) {
  const file = join(dataDir, DAILY_MARKER);
  if (!existsSync(file)) return null;
  let m = {};
  try {
    m = JSON.parse(readFileSync(file, 'utf8')) ?? {};
  } catch {
    m = {};
  }
  const started = Date.parse(m.started ?? '');
  if (!Number.isFinite(started) || now - started >= DAILY_MARKER_MAX_MS || !isAlive(Number(m.pid))) return null;
  return { pid: Number(m.pid), started: m.started };
}

#!/usr/bin/env node
// After applying: OA deadlines and reminders, the OA workload plan, interview invites (a booking prepared for the
// student's OK, or a reply offering three slots), interview reminders and the prep pack, thank-you and follow-up drafts,
// offers, rejections and stale close-outs. The logic is lib/shared/after-apply.mjs; this file reads the store and inputs,
// writes drafts, calendar files and prep packs under data/, and changes a status only through upstream set-status.mjs.
// Nothing here sends, books or submits: every message is a draft and a booking waits for the student's OK.
// The student asks for it in plain words: "my OA plan" runs plan; "interview prep pack" runs interview for a scheduled time.
// Calendar: each event goes to data/calendar/<uid>.ics (open it in any calendar app, the Codex path) and to
// data/calendar/pending.json, which an interactive Claude session adds through the Google Calendar connector and then
// clears with `calendar --mark-added`. data/calendar/busy.json ([{ start, end }] ISO times, written by that session from
// the connector) is the busy list for slots and the OA plan.
// Usage: after-apply.mjs <command> [--company C] [--role R] [--text FILE] [--deadline YYYY-MM-DD] [--received ISO]
//        [--at YYYY-MM-DDTHH:MM] [--minutes N] [--contact NAME] [--busy FILE] [--date YYYY-MM-DD] [--mark-added UID]
//        [--root R] [--data-dir D] [--today YYYY-MM-DD]
//   commands: oa, oa-done, plan, invite, interview, interviewed, followup-sent, offer, rejected, due, calendar
// Exit 0 ok, 2 usage.
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { companyKey } from '../lib/company-key.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { jdFileName } from '../lib/jd-store.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runResult } from '../lib/run.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import { afterApply, emptyStore, matchStories } from '../lib/shared/after-apply.mjs';
import { calendarEvent, parseIcs, toIcs } from '../lib/shared/calendar-ics.mjs';

export const COMMANDS = ['oa', 'oa-done', 'plan', 'invite', 'interview', 'interviewed', 'followup-sent', 'offer', 'rejected', 'due', 'calendar'];
export const STORE_FILE = 'after-apply.json';
const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};
const readIf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const same = (a, b) => companyKey(String(a ?? '')) === companyKey(String(b ?? ''));

// Tracker rows with their last activity: the row date, or the latest status-log transition for that row (fromLog true).
export function trackerRows(dataDir) {
  const lastByNum = new Map();
  for (const line of readIf(join(dataDir, 'status-log.tsv')).split('\n')) {
    const [num, date] = line.split('\t');
    if (/^\d+$/.test(num ?? '') && /^\d{4}-\d{2}-\d{2}/.test(date ?? '') && date.slice(0, 10) > (lastByNum.get(num) ?? '')) lastByNum.set(num, date.slice(0, 10));
  }
  const rows = [];
  for (const raw of readIf(join(dataDir, 'applications.md')).split('\n')) {
    const c = raw.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.trim());
    if (!raw.trim().startsWith('|') || !/^\d+$/.test(c[0])) continue;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(c[1]) ? c[1] : '';
    const last = [date, lastByNum.get(c[0]) ?? ''].sort().at(-1);
    rows.push({ num: c[0], date, company: c[2] ?? '', role: c[3] ?? '', score: c[4] ?? '', status: c[5] ?? '', lastDate: last, fromLog: lastByNum.has(c[0]) });
  }
  return rows;
}

// The newest fill plan for the company (and role when given): what was sent, for the prep pack.
function sentPlan(dataDir, company, role) {
  const dir = join(dataDir, 'fill-plans');
  if (!existsSync(dir)) return null;
  const plans = [];
  for (const batch of readdirSync(dir).sort()) {
    const bdir = join(dir, batch);
    let files = [];
    try {
      files = readdirSync(bdir).filter((f) => f.endsWith('.json'));
    } catch {
      continue;
    }
    for (const f of files) {
      const p = readJson(join(bdir, f), null);
      if (p && same(p.company, company) && (!role || !p.role || companyKey(p.role) === companyKey(role))) plans.push(p);
    }
  }
  return plans.at(-1) ?? null;
}

function prepInputs(paths, config, company, role, today) {
  const plan = sentPlan(paths.dataDir, company, role);
  const jdFile = plan?.url ? join(paths.dataDir, 'jds', jdFileName(plan.url)) : null;
  const research = join(paths.dataDir, 'research', `${companyKey(company)}.md`);
  const researchText = readIf(research);
  const fetched = /fetched[:=]\s*(\d{4}-\d{2}-\d{2})/i.exec(researchText)?.[1];
  const maxDays = config?.research_cache_days ?? 30;
  return {
    resume: plan?.resume ?? null,
    cover: plan?.cover ?? null,
    posting: jdFile && existsSync(jdFile) ? jdFile : null,
    research: researchText ? research : null,
    researchFresh: fetched ? (Date.parse(today) - Date.parse(fetched)) / 86400000 <= maxDays : undefined,
    stories: matchStories(readIf(join(paths.root, 'interview-prep', 'story-bank.md')), jdFile ? readIf(jdFile) : ''),
  };
}

const firstName = (root) => {
  try {
    const doc = yaml.load(readIf(join(root, 'config', 'profile.yml'))) ?? {};
    return String(doc?.candidate?.full_name ?? '').trim().split(/\s+/)[0] ?? '';
  } catch {
    return '';
  }
};

export const defaultRunner = async (argv, { cwd }) => runResult(process.execPath, argv, { cwd });

/**
 * Runs one command and writes its outputs. input: { company, role, num, text, received, deadline, at, minutes, contact,
 * date }. opts: { root, dataDir, today, nowMs, busyFile, runner, say }. Returns the shared result plus { written } and
 * { notices } (one line for each status set or ask, the student's ping).
 */
export async function runAfterApply(command, input, opts = {}) {
  const paths = resolvePaths({ root: opts.root, dataDir: opts.dataDir });
  const config = opts.config ?? (await loadStudentConfig({ root: paths.root }));
  const clock = createClock({ today: opts.today, timezone: config?.timezone });
  const tz = config?.timezone || clock.timeZone;
  const nowMs = opts.nowMs ?? clock.now().getTime();
  const say = opts.say ?? console.log;
  const runner = opts.runner ?? defaultRunner;
  const storeFile = join(paths.dataDir, STORE_FILE);
  const busyFile = opts.busyFile ?? join(paths.dataDir, 'calendar', 'busy.json');
  const busy = readJson(busyFile, null);
  const tracker = trackerRows(paths.dataDir);
  const row = input.company ? tracker.filter((r) => same(r.company, input.company)).at(-1) : null;
  const filled = { ...input, num: input.num ?? row?.num ?? null, role: input.role ?? row?.role ?? '' };
  if (command === 'interview') filled.prep = prepInputs(paths, config, filled.company, filled.role, clock.today());
  const res = afterApply(command, { store: readJson(storeFile, emptyStore()), input: filled, settings: config?.after_apply ?? {}, nowMs, tz, name: firstName(paths.root), busy: Array.isArray(busy) ? busy : [], busyKnown: Array.isArray(busy), tracker });
  const written = [];
  const notices = [];
  for (const d of res.drafts) {
    const file = join(paths.dataDir, 'drafts', 'after-apply', d.name);
    writeAtomic(file, d.text);
    written.push(file);
  }
  if (res.prep) {
    const file = join(paths.dataDir, 'prep', res.prep.name);
    writeAtomic(file, res.prep.text);
    written.push(file);
  }
  if (res.events.length) written.push(...writeCalendar(paths.dataDir, res.events, nowMs));
  for (const ch of res.statusChanges) {
    const out = await runner(['set-status.mjs', String(ch.num), ch.status, '--note', ch.note], { cwd: paths.root });
    const code = typeof out === 'number' ? out : (out?.code ?? 1);
    res.lines.push(code === 0 ? `set: #${ch.num} ${ch.status}` : `stale: set-status.mjs exit ${code} for #${ch.num}; status unchanged`);
    if (code === 0) notices.push(`#${ch.num} marked ${ch.status} (stale)`);
  }
  mkdirSync(paths.dataDir, { recursive: true });
  writeAtomic(storeFile, `${JSON.stringify(res.store, null, 2)}\n`);
  for (const l of res.lines) {
    say(l);
    if (/^ask: /.test(l)) notices.push(l.slice(5));
  }
  for (const f of written) say(`wrote ${f}`);
  return { ...res, written, notices };
}

// One .ics per event plus the pending list for the Google Calendar connector; each file is read back before it counts.
export function writeCalendar(dataDir, inputs, nowMs) {
  const dir = join(dataDir, 'calendar');
  const pendingFile = join(dir, 'pending.json');
  const pending = readJson(pendingFile, []).filter((e) => !inputs.some((i) => i.uid === e.iCalUID));
  const written = [];
  for (const input of inputs) {
    const event = calendarEvent(input);
    const text = toIcs([event], { now: nowMs });
    parseIcs(text);
    const file = join(dir, `${event.iCalUID.replace(/@.*$/, '')}.ics`);
    writeAtomic(file, text);
    written.push(file);
    pending.push(event);
  }
  writeAtomic(pendingFile, `${JSON.stringify(pending, null, 2)}\n`);
  return written;
}

function calendarCommand(dataDir, flags, say) {
  const file = join(dataDir, 'calendar', 'pending.json');
  const pending = readJson(file, []);
  if (flags.markAdded) {
    const left = pending.filter((e) => e.iCalUID !== flags.markAdded);
    writeAtomic(file, `${JSON.stringify(left, null, 2)}\n`);
    say(`calendar: ${pending.length - left.length} marked added, ${left.length} pending`);
    return;
  }
  say(JSON.stringify(pending, null, 2));
  say(`calendar: ${pending.length} event(s) for the Google Calendar connector; .ics files in ${join(dataDir, 'calendar')}`);
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, flags } = parseArgs(argv, { flags: { company: 'string', role: 'string', text: 'string', deadline: 'string', received: 'string', at: 'string', minutes: 'int', contact: 'string', busy: 'string', date: 'string', 'mark-added': 'string' } });
  if (!COMMANDS.includes(command)) throw new UsageError(`usage: after-apply.mjs <${COMMANDS.join('|')}> [flags]`);
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const say = deps.say ?? console.log;
  if (command === 'calendar') {
    calendarCommand(paths.dataDir, flags, say);
    return 0;
  }
  const needsCompany = !['plan', 'due'].includes(command);
  if (needsCompany && !flags.company) throw new UsageError(`${command} needs --company`);
  if (flags.text && !existsSync(flags.text)) throw new UsageError(`no text file ${flags.text}`);
  if (flags.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(flags.deadline)) throw new UsageError('--deadline must be YYYY-MM-DD');
  const input = { company: flags.company, role: flags.role, text: flags.text ? readFileSync(flags.text, 'utf8') : '', deadline: flags.deadline, received: flags.received, at: flags.at, minutes: flags.minutes, contact: flags.contact, date: flags.date };
  try {
    const res = await runAfterApply(command, input, { root: flags.root, dataDir: flags.dataDir, today: flags.today, busyFile: flags.busy, runner: deps.runner, say, nowMs: deps.nowMs, config: deps.config });
    for (const n of res.notices) say(`notice: ${n}`);
  } catch (err) {
    if (/needs at as/.test(err.message)) throw new UsageError(err.message);
    throw err;
  }
  return 0;
}

if (isMain(import.meta.url)) await runCli(() => main());

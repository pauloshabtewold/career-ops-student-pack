#!/usr/bin/env node
// The browser queue: every piece of browser work waiting for a live session in the student's own Chrome (Claude in
// Chrome, or the Codex Chrome plugin), in one fixed order: the LinkedIn guard, reply reads, applications to fill (every
// unsubmitted, unblocked apply item; no approval), approved sends, forms to read, then catch-up reads (the ones the schedule skipped or that are due, and up to
// FLAGGED_MAX rows of the pipeline's Flagged section waiting for an employer URL or a browser read). It only
// lists and orders work and gates LinkedIn page reads: it never clicks, fills, submits or sends. Each item names the
// gate that does the work (modes/run.md, modes/browser-queue.md). A LinkedIn read spends its budget at begin, before the
// page opens, and done ingests only a page captured under a live single-use token.
// Usage: browser-queue.mjs list [--json] | begin <item-id> | done <item-id> --token T --page FILE | done <conversation-id> | script [jobs]
//        [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0 ok, 2 usage, 3 refused, 4 wait (a budget limit; the line names the earliest time).
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendAction, readActionLog } from '../lib/action-log.mjs';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { FIELDS_DIR, formFieldsFile } from '../lib/ats-fields.mjs';
import { listBatches, readBatch } from '../lib/batch-file.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { withLock } from '../lib/dir-lock.mjs';
import {
  LINKEDIN_ACCEPTED_URL, LINKEDIN_FEED_URL, LINKEDIN_MESSAGING_URL, beginFastLane, beginFresh, fastLaneDue, finishAccepted, finishFastLane, finishFresh, finishMessages, finishPeople, finishProbe,
} from '../lib/linkedin-read.mjs';
import { easyApplyCards } from '../lib/easy-apply-cards.mjs';
import { fastLaneSettings } from '../lib/shared/fast-lane.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { readSkips, recordSkip } from '../lib/read-runner.mjs';
import { parsePipeline } from '../lib/pipeline-md.mjs';
import { readTsv } from '../lib/tsv.mjs';
import { NOTHING_WAITING, TOKEN_TTL_MS, linkedinAction, listableSkip, orderItems, renderQueue } from '../lib/shared/browser-queue.mjs';
import { ackGiven, classifyLinkedInPage, guardMode, guardRefusal } from '../lib/shared/linkedin-guard.mjs';
import { CAPTURE_SCRIPT, LINKEDIN_JOBS_CAPTURE_SCRIPT, assembleSaved, parseCapture, readOutputFromCapture } from '../lib/shared/page-capture.mjs';
import { formUrlOf } from '../lib/shared/form-url.mjs';
import { blockedApply, blockedWaitingLine, linkKey, submittedLinks, unsubmittedApply } from './autopilot.mjs';
import { CEILINGS, approvedItem, evaluate } from './budget.mjs';
import { companyIdFor, dueCompanies, dueContext, outreachSchool } from './contact-search.mjs';
import { laneSearch } from '../lib/shared/outreach-plan.mjs';
import { FOUND_FILE, loadQueue } from './outreach-day.mjs';
import { EXPIRE_DAYS, LAST_CHANCE_DAYS, flaggedRows, pendingLookupRows, rowId } from './flagged.mjs';
import { likelyGhost } from '../lib/shared/job-rank.mjs';
import { earlyPart, freshnessPart, likelihood } from '../lib/shared/likelihood.mjs';
import { replyQuery } from './reply-watch.mjs';

export const EXIT = Object.freeze({ ok: 0, usage: 2, refused: 3, wait: 4 });
export const TOKENS_FILE = join('browser-queue', 'tokens.json');
export const FORMS_FILE = 'forms-to-read.json';
const BEGIN_LOCK = join('browser-queue', 'begin');
export const SCHEDULED_REFUSAL = 'browser-queue: never runs inside a scheduled run; a live session works the queue';
const LINKEDIN_HOST = 'https://www.linkedin.com/';
const SESSION = 'browser-queue';

// The fill gate: the standard fill path lives in modes/run.md 'apply to N'; the queue only names it.
export const fillGate = (batchId, item, tabUrl) => [
  `modes/run.md 'apply to N' or 'fill batch B': open a new tab in the Claude tab group straight to the ATS apply URL in plan.tab.url (${tabUrl || 'the ATS apply URL'}), never a short link;`,
  `the session process is modes/apply-loop.md step 5: the code fill first (node student/scripts/session-fill.mjs page-script ${batchId} ${item}, the script it prints run in the form's tab with javascript_tool, unchanged, until the part whose part equals its of, saving every result to a new file; the fill runs once per page load and a rerun only hands its parts out again), then Claude for the rest, recording each value with session-fill.mjs answer --input FILE --batch-id ${batchId} --item ${item} --source SOURCE (the file and the sources: modes/apply-loop.md step 5.4); upload plan.resume with file_upload on the hidden file input, and plan.cover (the letter PDF) in every cover letter file slot, optional ones included, never a .txt;`,
  `ask every blank required field in one message (session-fill.mjs leftovers --batch-id ${batchId} --item ${item}); after the resume upload read every field back with the script session-fill.mjs read-script --batch-id ${batchId} --item ${item} prints, run apply-gate.mjs record --batch-id ${batchId} --item ${item} --read FILE --shot PNG and show the student the table and the summary, which ends with Submit?;`,
  `if the student clicks Submit themselves and says submitted, run applied.mjs --batch-id ${batchId} --item ${item}; when the session judges their reply a clear go-ahead for this application (for example 'submit it'; a question, a condition or a no is not) it reads the form again into a file and runs apply-gate.mjs record --batch-id ${batchId} --item ${item} --read FILE --submit --words '<their words>' --go (it refuses a reply without --go, a go the words contradict, a page that differs from the summary and a reached cap, and otherwise logs apply.pending) and clicks Submit only after it exits 0, then reads the confirmation page and runs applied.mjs --batch-id ${batchId} --item ${item};`,
  `if the site refuses the click or no confirmation shows: apply-gate.mjs blocked --batch-id ${batchId} --item ${item} --reason '<what the page showed>', and tell the student to check first whether the application went through (a confirmation page or email) and only if it did not, to click Submit themselves in that tab or come back to it later`,
].join(' ');

// The Easy Apply steps of a fast-lane filler item (modes/fast-lane.md, Easy Apply filler): the student clicks Submit
// application, so the session never records a go-ahead for it.
export const easyApplyGate = (batchId, item, url) => [
  `modes/fast-lane.md 'Easy Apply filler': node student/scripts/budget.mjs check apply.easy_apply --batch-id ${batchId} --item ${item} --target ${url || '<posting URL>'} (wait when it says so);`,
  `open ${url || 'the LinkedIn posting'} in one tab of your own Chrome, save the posting text to a file and run node student/scripts/easy-apply-gate.mjs check --batch-id ${batchId} --item ${item} --text FILE (drop or finish on a refusal);`,
  `click Easy Apply, fill each step with session-fill.mjs page-script ${batchId} ${item} and apply-gate.mjs record --batch-id ${batchId} --item ${item} --read FILE --page P, stop at Submit application;`,
  `the student clicks Submit application themselves, then node student/scripts/applied.mjs --batch-id ${batchId} --item ${item} --kind easy-apply`,
].join(' ');

const readJson = (file, fallback) => {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
  } catch {
    return fallback;
  }
};
const atomicJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
};
const formId = (url) => `form:${createHash('sha256').update(String(url)).digest('hex').slice(0, 12)}`;
const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};
function inWindow(config, now) {
  const t = createClock({ timezone: config.timezone }).localTime(now);
  const mins = t.hour * 60 + t.minute;
  return mins >= toMinutes(CEILINGS.window_start.value) && mins < toMinutes(CEILINGS.window_end.value);
}
const planFileOf = (dataDir, it) => it.plan || join(dataDir, 'fill-plans', it.batchId, `${it.item}.json`);
const linkedinGate = (id, url) => `browser-queue.mjs begin ${id}; open ${url} in a Claude tab, run the output of browser-queue.mjs script there with javascript_tool, unchanged, until the part whose part equals its of, save every result to a file, one per line, then browser-queue.mjs done ${id} --token T --page FILE`;

// Why a LinkedIn read waits, or null: { held, reason, wait } with wait set for a budget wait.
function linkedinHold({ id, action, args, ctx, windowed }) {
  const { config, rows, now, mode } = ctx;
  if (!ackGiven(config.outreach?.linkedin_risk_ack)) return { reason: 'LinkedIn risk notice not acknowledged (linkedin-guard.mjs notice, then ack --yes)' };
  if (id !== 'guard' && mode.mode !== 'run') return { reason: guardRefusal(mode) };
  if (windowed && !inWindow(config, now)) return { reason: 'outside the LinkedIn window (08:00-22:00)' };
  if (!action || id === 'guard') return null;
  const verdict = evaluate({ action, args, history: rows, config, session: SESSION, now });
  if (verdict.status === 'wait') return { reason: `budget wait; earliest ${verdict.earliest}`, wait: true };
  if (verdict.status !== 'ok') return { reason: verdict.reason };
  return null;
}

function linkedinItem({ id, kind, target, url, args, ctx, windowed = false }) {
  const hold = linkedinHold({ id, action: linkedinAction(id), args, ctx, windowed });
  return { id, kind, target, url, args, gate: linkedinGate(id, url), held: Boolean(hold), reason: hold?.reason ?? null, wait: Boolean(hold?.wait) };
}

async function sendItems(dataDir, rows) {
  const out = [];
  for (const id of listBatches(dataDir)) {
    const b = readBatch(dataDir, id);
    if (b?.kind !== 'outreach') continue;
    (b.items ?? []).forEach((it, i) => {
      if (!approvedItem(rows, id, i + 1)) return;
      const tool = it.channel === 'email' ? 'mail-send.mjs' : 'linkedin-send.mjs';
      out.push({ id: `send:${id}:${i + 1}`, kind: 'send', target: `${it.channel ?? 'linkedin'} to ${it.target ?? 'contact'} at ${it.company ?? ''}`, gate: `send it through ${tool} for batch ${id} item ${i + 1}, one at a time after its check passes (modes/browser-queue.md, Sends)` });
    });
  }
  return out;
}

async function applyItems(dataDir, rows) {
  const done = submittedLinks(dataDir, rows);
  const fill = [];
  const forms = [];
  for (const it of await unsubmittedApply(dataDir)) {
    // submittedLinks holds posting keys, so the raw link is keyed the same way (tracking codes never relist a submit).
    if (done.has(linkKey(it.link))) continue;
    const plan = readJson(planFileOf(dataDir, it), null);
    if (plan?.via === 'easy-apply') {
      fill.push({ id: `fill:${it.batchId}:${it.item}`, kind: 'fill', target: `${it.company} Easy Apply (batch ${it.batchId} item ${it.item})`, gate: easyApplyGate(it.batchId, it.item, plan.tab?.url ?? plan.url) });
    } else if (Array.isArray(plan?.fields) && plan.fields.length) {
      fill.push({ id: `fill:${it.batchId}:${it.item}`, kind: 'fill', target: `${it.company} (batch ${it.batchId} item ${it.item})`, gate: fillGate(it.batchId, it.item, plan?.tab?.url ?? formUrlOf(plan?.url)) });
    } else if (it.link) {
      forms.push({ id: formId(it.link), kind: 'form', target: `${it.company} ${formUrlOf(it.link)}`, gate: `open ${formUrlOf(it.link)} in a Claude tab, read the form with the session form read (modes/run.md), then fill it in the session with session-fill.mjs for batch ${it.batchId} item ${it.item} (modes/apply-loop.md)` });
    }
  }
  return { fill, forms };
}

function formRows(dataDir) {
  const dir = join(dataDir, FIELDS_DIR);
  const rows = readJson(join(dataDir, FORMS_FILE), []);
  return (Array.isArray(rows) ? rows : []).filter((r) => /^https:\/\//.test(String(r?.url ?? '')) && !existsSync(formFieldsFile(dir, r.url))).map((r) => ({
    id: formId(r.url), kind: 'form', target: `${r.company ?? ''} ${formUrlOf(r.url)}`.trim(), gate: `open ${formUrlOf(r.url)} in a Claude tab, read the form with the session form read (modes/run.md), then session-fill.mjs import-read --read <file> --url '${r.url}' saves it for the next fill plan (the posting URL, not the form address)`,
  }));
}

// LinkedIn reads are listed only once LinkedIn is in use (an acknowledgement of any date in the config, or any LinkedIn
// row in the action log), so a student who never turned LinkedIn on sees an empty queue rather than held reads.
const linkedinInUse = (config, rows) => Boolean(String(config.outreach?.linkedin_risk_ack ?? '').trim()) || rows.some((r) => String(r.action).startsWith('linkedin.'));

// Flagged rows listed per run: each one is a careers-page lookup or a page read, so a session works a few at a time and
// the rest wait for the next session (or expire to Skipped after 14 days, scripts/flagged.mjs). Five, the number the
// mode works in a session (modes/browser-queue.md), best first by the zero-model rank (flaggedRank), and among rows of
// one rank nearest expiry first: the oldest flagged= day is the next row lost to Skipped.
export const FLAGGED_MAX = 5;

const DAY_MS = 86400000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/**
 * flaggedRank(row, today) -> the zero-model rank of a Flagged row (it has no triage fit): the shared likelihood over the
 * parts known without a model call, early-career wording and freshness (age from posted=, reposts, a likely ghost), the
 * same parts and weights rank-queue uses. The aggregator cut is left out: nearly every Flagged row is on an aggregator
 * or has no URL, which is why it waits for its employer posting. 0 when none is known.
 */
export function flaggedRank(row, today) {
  const posted = row.notes.get('posted') ?? '';
  const ageDays = ISO_DAY.test(posted) && ISO_DAY.test(today ?? '') ? Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${posted}T00:00:00Z`)) / DAY_MS)) : null;
  const reposts = Number(row.notes.get('reposts')) || 0;
  return likelihood({ early: earlyPart({ title: row.title }), freshness: freshnessPart({ ageDays, reposts, ghost: likelyGhost({ reposts, ageDays }) }) }).value ?? 0;
}
// The row nearest expiry (the oldest flagged= day) in its last LAST_CHANCE_DAYS days before it goes to Skipped, which
// keeps the last of the FLAGGED_MAX slots when the rank left it out: ranks rarely tie, so the nearest-expiry tie-break
// alone would let a lower-ranked row expire without ever being shown.
function lastChanceRow(rows, today) {
  if (!ISO_DAY.test(today ?? '')) return null;
  const age = (day) => Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY_MS);
  const days = rows.map((x) => ({ x, day: x.row.notes.get('flagged') ?? '' })).filter(({ day }) => ISO_DAY.test(day) && age(day) >= EXPIRE_DAYS - LAST_CHANCE_DAYS && age(day) <= EXPIRE_DAYS);
  return days.sort((a, b) => a.day.localeCompare(b.day))[0]?.x ?? null;
}

// The command names the row by its id (flagged.mjs rowId), never by its URL: that URL came from alert mail or an
// aggregator and does not go into a command line. The employer URL and the reason go in single quotes.
const flaggedGate = (id) => `find this posting on the employer's own careers page, or read the page once through the read gate (modes/browser-queue.md, Flagged rows); then node student/scripts/flagged.mjs resolve --id ${id} --employer-url '<employer posting URL>', or node student/scripts/flagged.mjs drop --id ${id} --reason '<why>'`;

// Up to FLAGGED_MAX 'flagged:' items, highest flaggedRank first; a tie goes nearest expiry first: the oldest flagged= day
// first (a row with no day has its 14 days start at the next expire run, so it sorts last). forFiller(row): an Easy Apply
// card the filler could still pick (easyApplyCards); a scored one (flag=browser-jd) waits for it, so it is no browser work
// here, and is listed once the filler can no longer pick it (over 24 hours old, or the filler off).
export function flaggedItems(dataDir, today = new Date().toISOString().slice(0, 10), forFiller = () => false) {
  const file = join(dataDir, 'pipeline.md');
  if (!existsSync(file)) return [];
  const day = ({ row }) => row.notes.get('flagged') ?? '';
  const rank = new Map();
  const rankOf = (x) => {
    if (!rank.has(x)) rank.set(x, flaggedRank(x.row, today));
    return rank.get(x);
  };
  const rows = flaggedRows(parsePipeline(readFileSync(file, 'utf8'))).filter(({ row }) => !row.notes.has('ea_batch') && !(row.notes.get('flag') === 'browser-jd' && forFiller(row))).sort((a, b) => rankOf(b) - rankOf(a) || (!day(a) - !day(b)) || day(a).localeCompare(day(b)));
  const shown = rows.slice(0, FLAGGED_MAX);
  const last = lastChanceRow(rows, today);
  if (last && shown.length === FLAGGED_MAX && !shown.includes(last)) shown[FLAGGED_MAX - 1] = last;
  return shown.map(({ row }) => ({
    id: `flagged:${rowId(row)}`,
    kind: 'read',
    target: `flagged: ${row.company} | ${row.title} (${row.notes.get('flag') ?? 'needs-url'}) ${row.url}`,
    gate: flaggedGate(rowId(row)),
  }));
}

// Pending job-alert rows still waiting for their employer posting (flagged.mjs pendingLookupRows), listed per run beside
// the Flagged rows: the daily lookup missed them, and each expires to Skipped 14 days after its flagged= day. Nearest
// expiry first (the oldest flagged= day; a row with no day yet sorts last).
export const ALERT_WAITING_MAX = 3;
const alertGate = (id) => `find this posting on the employer's own careers page (modes/browser-queue.md, Flagged rows; a job alert names no link); then node student/scripts/flagged.mjs resolve --id ${id} --employer-url '<employer posting URL>', or node student/scripts/flagged.mjs drop --id ${id} --reason '<why>'`;

export function waitingAlertItems(dataDir) {
  const file = join(dataDir, 'pipeline.md');
  if (!existsSync(file)) return [];
  const day = ({ row }) => (ISO_DAY.test(row.notes.get('flagged') ?? '') ? row.notes.get('flagged') : '');
  const rows = pendingLookupRows(parsePipeline(readFileSync(file, 'utf8'))).sort((a, b) => (!day(a) - !day(b)) || day(a).localeCompare(day(b)));
  return rows.slice(0, ALERT_WAITING_MAX).map(({ row }) => ({
    id: `alert:${rowId(row)}`,
    kind: 'read',
    target: `waiting alert: ${row.company} | ${row.title}${day({ row }) ? ` (waiting since ${day({ row })})` : ''}`,
    gate: alertGate(rowId(row)),
  }));
}

const gmailGate = (query) => `search Gmail with the connector or in Chrome for ${query}, at most 10 conversations, write [{id,ts,from,subject,text,channel:email}] to a file, then reply-watch.mjs poll --input FILE`;

// The LinkedIn last-24-hours catch-up item: listed while the fast lane is on and a saved search is still unread today.
const FAST_LANE_ITEM = 'linkedin-fast-lane';
function fastLaneQueue({ paths, config, now, today }) {
  if (!fastLaneSettings(config.fast_lane).enabled) return [];
  const day = today ?? createClock({ timezone: config.timezone, nowFn: () => now }).today();
  const due = fastLaneDue({ paths, config, today: day });
  return Object.assign(due, { total: fastLaneDue({ paths, config, today: '' }).length });
}

// Every waiting item in queue order. deps: now (Date), queue (contact-search queue rows).
export async function collect({ paths, config, deps = {} }) {
  const now = deps.now ?? new Date();
  const rows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const mode = guardMode(rows);
  const ctx = { config, rows, now, mode };
  const items = [];
  if (mode.mode === 'stopped') items.push({ id: 'guard', kind: 'guard', target: `LinkedIn guard stopped after a ${mode.state} page`, held: true, reason: 'resolve it in Chrome, then linkedin-guard.mjs clear --yes' });
  if (mode.mode === 'paused') items.push(linkedinItem({ id: 'guard', kind: 'guard', target: 'LinkedIn is signed out: sign-in probe of the feed', url: LINKEDIN_FEED_URL, args: {}, ctx }));
  const query = replyQuery(rows, now.getTime());
  if (query) items.push({ id: 'replies-gmail', kind: 'replies', target: 'outreach replies in Gmail', query, gate: gmailGate(query) });
  const linkedin = linkedinInUse(config, rows);
  const fastDue = linkedin ? fastLaneQueue({ paths, config, now, today: deps.today }) : [];
  if (linkedin) {
    items.push(linkedinItem({ id: 'linkedin-messages', kind: 'replies', target: 'LinkedIn messages', url: LINKEDIN_MESSAGING_URL, args: { target: 'messages' }, ctx }));
    items.push(linkedinItem({ id: 'linkedin-accepted', kind: 'replies', target: 'LinkedIn accepted invitations', url: LINKEDIN_ACCEPTED_URL, args: { target: 'accepted' }, ctx }));
  }
  const { fill, forms } = await applyItems(paths.dataDir, rows);
  items.push(...fill, ...(await sendItems(paths.dataDir, rows)), ...forms, ...formRows(paths.dataDir));
  const listed = new Set(items.map((i) => i.id));
  if (linkedin) {
    items.push(linkedinItem({ id: 'linkedin-fresh', kind: 'read', target: 'LinkedIn fresh search (next saved search)', url: 'https://www.linkedin.com/jobs/search/', args: { target: 'fresh-search' }, ctx, windowed: true }));
    if (fastDue.length) {
      const total = fastDue.total;
      items.push(linkedinItem({ id: FAST_LANE_ITEM, kind: 'read', target: `LinkedIn last 24h catch-up (${fastDue.length} of ${total} saved searches left today)`, url: 'https://www.linkedin.com/jobs/search/', args: { target: 'fast-lane' }, ctx, windowed: true }));
    }
    const { rows: found } = await readTsv(join(paths.dataDir, FOUND_FILE));
    const { rows: contactRows } = await readTsv(join(paths.dataDir, 'contacts.tsv'));
    const queue = deps.queue ?? (await loadQueue({ paths, config, today: deps.today, actionRows: rows, n: config.outreach?.warm_to ?? 50 }).catch(() => []));
    // The lane search (university recruiter OR software engineer OR the school) with the company facet once its id is
    // known, the same URL the scheduled contact search reads.
    const school = outreachSchool(config, paths.root);
    const today = deps.today ?? createClock({ timezone: config.timezone, nowFn: () => now }).today();
    const context = await dueContext({ paths, config, contactRows, actionRows: rows, nowMs: now.getTime(), today });
    for (const company of dueCompanies({ queue, found, contactRows, actionRows: rows, nowMs: now.getTime(), ...context })) {
      items.push(linkedinItem({ id: `contacts:${company}`, kind: 'read', target: `contact search: ${company}`, url: laneSearch(company, { school, companyId: companyIdFor(paths.dataDir, company) }), args: { target: 'contact-search', company }, ctx, windowed: true }));
    }
  }
  items.push(...flaggedItems(paths.dataDir, now.toISOString().slice(0, 10), easyApplyCards(config, () => now.getTime())), ...waitingAlertItems(paths.dataDir));
  for (const s of readSkips(paths)) {
    if (!s?.id || s.handRead || listed.has(s.id) || items.some((i) => i.id === s.id) || String(s.id).startsWith('form:') || !listableSkip(s)) continue;
    // A skipped catch-up is listed only while a saved search is still due today; the item above already carries it.
    if (s.id === FAST_LANE_ITEM) continue;
    const id = String(s.id);
    if (linkedinAction(id)) {
      items.push({ ...linkedinItem({ id, kind: 'read', target: `${s.url ?? id} (skipped: ${s.reason})`, url: s.url ?? LINKEDIN_HOST, args: { target: id }, ctx }), skipped: s.reason });
    } else {
      items.push({ id, kind: 'read', target: `${s.query ?? s.url ?? id} (skipped: ${s.reason})`, gate: s.query ? gmailGate(s.query) : `read ${s.url} in a Claude tab${id.includes(':thread:') ? `, then browser-queue.mjs done ${id}` : ''}`, skipped: s.reason });
    }
  }
  return orderItems(items);
}

const loadConfig = async (paths) => (await loadStudentConfig({ root: paths.root })) ?? {};

async function cmdList({ paths, config, flags, deps, say }) {
  const items = await collect({ paths, config, deps });
  say(flags.json ? JSON.stringify(items.map(({ args, wait, ...rest }) => rest), null, 2) : renderQueue(items));
  // A blocked application is the student's to finish, not a session step, so it is named under the list, not in it.
  const blocked = flags.json ? null : blockedWaitingLine(await blockedApply(paths.dataDir));
  if (blocked) say(blocked);
  return EXIT.ok;
}

async function cmdBegin({ paths, config, positionals, deps, say }) {
  const id = positionals[0];
  if (!id) throw new UsageError('begin needs an item id');
  const action = linkedinAction(id);
  if (!action) {
    say(`browser-queue: begin takes a LinkedIn read only (linkedin-fresh, linkedin-fast-lane, linkedin-messages, linkedin-accepted, contacts:<company>, guard); ${id} is worked in the session by its gate`);
    return EXIT.refused;
  }
  const now = deps.now ?? new Date();
  const lockFile = join(paths.dataDir, BEGIN_LOCK);
  mkdirSync(dirname(lockFile), { recursive: true });
  // The budget check and its log row happen in one locked section, so two begins at once cannot both pass the check.
  const gate = await withLock(lockFile, async () => {
    const found = (await collect({ paths, config, deps: { ...deps, now } })).find((i) => i.id === id);
    if (!found) return { line: `browser-queue: ${id} is not in the queue`, code: EXIT.refused };
    if (found.held) return { line: `browser-queue: ${id} held: ${found.reason}`, code: found.wait ? EXIT.wait : EXIT.refused };
    const day = deps.today ?? createClock({ timezone: config.timezone }).localTime(now).date;
    await appendAction(join(paths.dataDir, 'action-log.tsv'), { ts: now.toISOString(), date: day, session: SESSION, action, target: found.args?.target ?? id, company: found.args?.company ?? '', approval: '', detail: 'via=browser-queue' });
    return { item: found };
  });
  if (!gate.item) {
    say(gate.line);
    return gate.code;
  }
  const { item } = gate;
  const day = deps.today ?? createClock({ timezone: config.timezone }).localTime(now).date;
  const pick = id === 'linkedin-fresh' ? beginFresh({ paths, config, now }) : id === FAST_LANE_ITEM ? beginFastLane({ paths, config, now, today: day }) : null;
  const url = pick?.url ?? item.url;
  const token = randomBytes(8).toString('hex');
  const file = join(paths.dataDir, TOKENS_FILE);
  mkdirSync(dirname(file), { recursive: true });
  await withLock(file, () => {
    const live = readJson(file, []).filter((t) => !t.used && now.getTime() - t.issuedMs <= TOKEN_TTL_MS);
    atomicJson(file, [...live, { token, id, url, pick, issuedMs: now.getTime(), used: false }]);
  });
  say(`url: ${url}`);
  say(`token: ${token}`);
  // A job-search page renders its cards as the list scrolls, so its capture script scrolls the list first.
  say(`capture: run the output of browser-queue.mjs script${id === 'linkedin-fresh' || id === FAST_LANE_ITEM ? ' jobs' : ''} in the page with javascript_tool, unchanged, until the part whose "part" equals its "of", and save every result to a file, one per line`);
  return EXIT.ok;
}

// The token check and the used mark happen in one locked section, so two done calls with one token ingest once.
// wrongPage(entry) names why the saved page is not the one the token was issued for, or is null; it runs inside that
// section on a live token of this item. The first wrong page leaves the token unspent (marked wrongTries: 1), so the page
// can be opened and read again without a new begin; a second spends it, because every reopen is a LinkedIn page load the
// budget charged at begin did not count.
async function claimToken({ paths, id, token, nowMs, wrongPage = () => null }) {
  const file = join(paths.dataDir, TOKENS_FILE);
  mkdirSync(dirname(file), { recursive: true });
  return withLock(file, () => {
    const all = readJson(file, []);
    const hit = all.find((t) => t.token === token);
    if (!hit) return { refused: 'unknown token' };
    if (nowMs - hit.issuedMs > TOKEN_TTL_MS) return { refused: 'the token is older than one hour; run begin again' };
    if (hit.used) return { refused: 'the token was already used' };
    const wrong = hit.id === id ? wrongPage(hit) : null;
    if (wrong && !hit.wrongTries) {
      atomicJson(file, all.map((t) => (t.token === token ? { ...t, wrongTries: 1 } : t)));
      return { refused: wrong, unspent: true };
    }
    if (wrong) {
      atomicJson(file, all.map((t) => (t.token === token ? { ...t, used: true, wrongTries: hit.wrongTries + 1 } : t)));
      return { refused: `${wrong}; a second wrong page spends the token, run begin again` };
    }
    // Any other presentation of a live token spends it, so a token refused for another item cannot be retried.
    atomicJson(file, all.map((t) => (t.token === token ? { ...t, used: true } : t)));
    if (hit.id !== id) return { refused: `the token was issued for ${hit.id}` };
    return { entry: hit };
  });
}

// The guard states of a page LinkedIn shows instead of the one asked for; the finisher records them.
const STOP_STATES = new Set(['logged-out', 'checkpoint', 'captcha', 'restricted']);
const pathOf = (url) => {
  try {
    return new URL(url).pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
};
// Why a captured page is not the page the token was issued for, or null. A capture carries its path only, never its
// query (page-capture.mjs QUERY_FREE), so the path is compared: the capture's path is the token's or under it (LinkedIn
// opens /messaging/ on the newest thread). A sign-in, checkpoint, captcha or restriction page passes, so the guard
// records it. A token for the bare host names no page. In the page, a finished capture is handed out again only on its
// own full address (page-capture.mjs), so one search's capture is not saved for another.
export function captureMismatch(capture, tokenUrl) {
  const want = pathOf(tokenUrl);
  const got = pathOf(capture?.url);
  if (!want) return null;
  if (got !== null && (got === want || got.startsWith(`${want}/`))) return null;
  if (STOP_STATES.has(classifyLinkedInPage({ url: capture?.url ?? '', title: capture?.title ?? '', text: capture?.text ?? '' }).state)) return null;
  return `the page is not the one begin opened: path ${got ?? '(none)'}, not ${want}`;
}

// A long Gmail conversation the read runner skipped (lib/read-runner.mjs readGmail) has no token: after reading it in
// a Claude tab the session runs done <id>, which keeps the entry, marked read by hand, so the queue stops listing it
// while the scheduled read still leaves it out until a new message changes its list date.
async function doneThread({ paths, id, deps, say }) {
  const entry = readSkips(paths).find((s) => s?.id === id);
  if (!entry) {
    say(`browser-queue: ${id} is not a skipped conversation`);
    return EXIT.refused;
  }
  await recordSkip(paths, { ...entry, handRead: (deps.now ?? new Date()).toISOString() });
  say(`browser-queue: ${id} marked read by hand; the scheduled read opens it again when it gets a new message`);
  return EXIT.ok;
}

const FINISH = {
  'linkedin-fresh': (a) => finishFresh(a),
  'linkedin-fast-lane': (a) => finishFastLane(a),
  'linkedin-messages': (a) => finishMessages(a),
  'linkedin-accepted': (a) => finishAccepted(a),
  guard: (a) => finishProbe(a),
};

async function cmdDone({ paths, config, positionals, flags, deps, say }) {
  const id = positionals[0];
  if (id && String(id).includes(':thread:')) return doneThread({ paths, id, deps, say });
  if (!id || !flags.token || !flags.page) throw new UsageError('done needs <item-id> --token T --page FILE, or a skipped conversation id alone');
  // The saved parts are put together before the token is claimed, so a save with a part missing does not use it up.
  const saved = existsSync(flags.page) ? assembleSaved(readFileSync(flags.page, 'utf8')) : null;
  if (saved?.problem) {
    say(`browser-queue: done refused (${saved.problem}; run the same script again in the same tab, unchanged: after its last part it hands out every part again from part 1. Save every result, one per line, until the part whose "part" equals its "of", in a new file, and run done again with it); the token is still good`);
    return EXIT.usage;
  }
  const now = deps.now ?? new Date();
  // The page is parsed before the token is claimed, so the host and path checks run inside the claim and a wrong page
  // does not spend the token. A page that does not parse is refused before the claim, as a save with a part missing is.
  let capture;
  try {
    capture = parseCapture(saved ? saved.text : readFileSync(flags.page, 'utf8'));
  } catch (err) {
    say(`browser-queue: done refused (${String(err.message).split('\n')[0]}); nothing ingested`);
    return EXIT.refused;
  }
  const wrongPage = (entry) => (capture.url.startsWith(LINKEDIN_HOST) ? captureMismatch(capture, entry.url) : 'the page is not on https://www.linkedin.com/');
  const claim = await claimToken({ paths, id, token: flags.token, nowMs: now.getTime(), wrongPage });
  if (claim.unspent) {
    say(`browser-queue: done refused (${claim.refused}); nothing ingested; the token is still good for one more done`);
    return EXIT.refused;
  }
  if (claim.refused) {
    say(`browser-queue: done refused (${claim.refused}); nothing ingested`);
    return EXIT.refused;
  }
  const today = deps.today ?? createClock({ timezone: config.timezone }).localTime(now).date;
  const args = { paths, config, output: readOutputFromCapture(capture), pick: claim.entry.pick, url: claim.entry.url, now, today, deps, say };
  const res = id.startsWith('contacts:') ? await finishPeople({ ...args, company: id.slice('contacts:'.length) }) : await FINISH[id](args);
  if (res.mode !== 'run') {
    say(`LinkedIn showed a ${res.state} page; LinkedIn work is ${res.mode}`);
    return EXIT.refused;
  }
  // A job-search capture counts its cards, so a read that yields few is visible here.
  const counted = capture.cards === undefined ? res : { ...res, cards: capture.cards };
  say(`browser-queue: ${id} done (${Object.entries(counted).filter(([k]) => !['mode', 'state'].includes(k)).map(([k, v]) => `${k} ${v}`).join(', ') || 'ok'})`);
  return EXIT.ok;
}

// `script` prints the page capture script; `script jobs` the LinkedIn job-search one, which scrolls the results first.
// Both are chunked (page-capture.mjs chunkedScript): run the same script until the part whose "part" equals its "of",
// and save every result, one per line, for done. Run again after that, it hands out every part again from part 1.
async function cmdScript({ positionals = [], say }) {
  say(positionals[0] === 'jobs' ? LINKEDIN_JOBS_CAPTURE_SCRIPT : CAPTURE_SCRIPT);
  return EXIT.ok;
}

const COMMANDS = { list: cmdList, begin: cmdBegin, done: cmdDone, script: cmdScript };

export async function main(argv = process.argv.slice(2), deps = {}) {
  const say = deps.out ?? ((l) => console.log(l));
  if ((deps.env ?? process.env).CAREER_OPS_SCHEDULED === '1') {
    // begin and done name the item they would have worked (a send item included), so the refusal says which one waits.
    const [cmd, item] = argv.filter((a) => !String(a).startsWith('--'));
    say(['begin', 'done'].includes(cmd) && item ? `${SCHEDULED_REFUSAL} (item ${item})` : SCHEDULED_REFUSAL);
    return EXIT.refused;
  }
  const { command, positionals: rest, flags } = parseArgs(argv, { flags: { token: 'string', page: 'string' } });
  if (!Object.hasOwn(COMMANDS, command ?? '')) throw new UsageError('usage: browser-queue.mjs list [--json] | begin <item-id> | done <item-id> --token T --page FILE | done <conversation-id> | script [jobs]');
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadConfig(paths);
  return COMMANDS[command]({ paths, config, positionals: rest, flags, deps: { ...deps, ...(flags.today ? { today: flags.today } : {}) }, say });
}

export { NOTHING_WAITING };

if (isMain(import.meta.url)) await runCli(() => main());

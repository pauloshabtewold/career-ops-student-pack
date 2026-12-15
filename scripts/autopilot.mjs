#!/usr/bin/env node
// The daily autopilot, run by scheduled.mjs after the daily steps: ranks today's rows, prepares fill plans and cover
// letters (fill-plan.mjs), the day's outreach (outreach-day.mjs), outreach drafts and due follow-ups (outreach-drafts.mjs) as one-page batches, and nothing goes
// out until the student says submit at an application's summary in a session, or approves an outreach batch. Rows and
// contacts already on a waiting batch are not prepared again. While the read gate is open for forms (lib/shared/read-runner-core.mjs readGateOpen: chrome_in_schedule yes and
// a pass read probe with its form task) it reads each ranked posting's form through the read runner (lib/read-runner.mjs
// readForm, Claude in Chrome in the student's own Chrome) into data/form-fields before the fill plans are built; a form
// it could not read goes to data/forms-to-read.json for the browser queue. While the gate is open for Gmail it reads
// outcome mail through readGmail into inbox.mjs; while it is closed that read is recorded as skipped. Nothing scheduled
// fills, submits or sends: application items wait for the student's session ('run my browser queue', modes/run.md). On the
// weekly lessons day it runs the outreach lessons step (lib/outreach-lessons.mjs).
// A failing step becomes one digest line; the section ends with the guided footer; the run always exits 0.
// --hourly (started by scheduled.mjs --fresh every hour) reads outreach replies (reply-watch.mjs gmail, then linkedin),
// which only drafts answers into batches; once per local day, inside the LinkedIn window and after the LinkedIn risk
// acknowledgement, it searches LinkedIn people at the queued companies with no contact yet (contact-search.mjs due), so
// the next outreach day has contacts to draft for. Those reads run only through the read runner while the read gate is
// open: one preflight in this process first, then each child with the preflight pass in its env; a failed preflight
// records every read as skipped not-connected and starts no reader child. With the gate closed each read is recorded as
// skipped scheduled-reads-off and waits for the browser queue.
// Usage: autopilot.mjs [--hourly] [--root R] [--data-dir D] [--today YYYY-MM-DD] [--log-file F]
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { detailValue, readActionLog } from '../lib/action-log.mjs';
import { EMPTY_READ_TRIES, FIELDS_DIR, atsOf, formFieldsFile, formGaveUp } from '../lib/ats-fields.mjs';
import { blockedItems, listBatches, readBatch, unsubmittedItems, writeBatches } from '../lib/batch-file.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { footerLines, waitingCounts } from '../lib/digest.mjs';
import { weeklyLessons } from '../lib/outreach-lessons.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { formReadScript, preflight, preflightEnv, readForm, readGmail, readProbeRecord, recordSkip } from '../lib/read-runner.mjs';
import { runText } from '../lib/run.mjs';
import { readGateOpen } from '../lib/shared/read-runner-core.mjs';
import { stepErrorText } from '../lib/text.mjs';
import { urlKey } from '../lib/url-key.mjs';
import { appendDigestLines } from '../lib/triage-budget.mjs';
import { readTsv, writeAtomic } from '../lib/tsv.mjs';
import { importDue, main as importConnections } from './connections-import.mjs';
import { FINISH_REPLY, KEPT_OUT_OFFER, NO_JOB_TEXT, NO_SUBMIT_REASONS, finishGuide, keptOutCount, keptOutReason } from '../lib/kept-out.mjs';
import { append as appendLedger, zeroRow } from '../lib/usage-ledger.mjs';
import { CEILINGS, itemSpent } from './budget.mjs';
import { dailyCap } from './rank-queue.mjs';
import { fitScore } from './fill-plan.mjs';
import { replyQuery } from './reply-watch.mjs';
import { LINKEDIN_ACK_LINE, ackGiven } from '../lib/shared/linkedin-guard.mjs';

// Positive terms only: a negated phrase once hid real rejection mail. regret, candidates, selected, invitation, invited and
// call reach outcome mails that name no application, interview or offer (tests/fixtures/quality/outcome-mails.json).
export const OUTCOME_QUERY = 'newer_than:2d (application OR interview OR offer OR unfortunately OR "next steps" OR regret OR candidates OR selected OR invitation OR invited OR call)';
const CHILD_TIMEOUT_MS = 60 * 60 * 1000;
const FILL_REPORT = /^fill-plan: \d+ of \d+ ready/m;
const KEPT_OUT_MARK = 'kept out: ';
const KEPT_OUT_FINISH = /: kept out: finish these yourself: /;
const DRAFTS_REPORT = /^outreach-drafts: .*(draft\(s\) in|already waiting|outreach is)/;
const INBOX_REPORT = /^inbox: (\d+) read, (\d+) proposal\(s\), (\d+) set$/m;
// At most this many outcome conversations are opened per run.
const MAIL_CAP = 10;
// Form fields per posting (the session form read, or the scheduled readForm), read by fill-plan --fields-dir; plans
// without a file there carry no fields.
export { FIELDS_DIR };
// Postings whose form waits for a session read; browser-queue.mjs lists each one under forms to read.
export const FORMS_FILE = 'forms-to-read.json';
// The ids the browser queue knows these scheduled reads by.
export const OUTCOMES_ID = 'gmail-outcomes';
export const CONTACTS_ID = 'contacts:*';
// A form read's id, the same one browser-queue.mjs gives the posting under forms to read.
export const formReadId = (url) => `form:${createHash('sha256').update(String(url)).digest('hex').slice(0, 12)}`;
const SPENT_ACTIONS = new Set(['apply.submit', 'apply.easy_apply', 'apply.pending']);
// A finish-yourself item is offered with FINISH_REPLY (mapped in AGENTS.student.md to modes/apply-loop.md).
export { FINISH_REPLY };

// Application items still to fill in a session, in batch order: every apply batch item with no submit, pending or blocked
// row and not on the finish-these-yourself list (lib/batch-file.mjs unsubmittedItems). No approval is needed: the
// student's own "submit" at the summary is the one gate. kind is apply or easy-apply; plan is the item's fill plan file.
export async function unsubmittedApply(dataDir) {
  const rows = await readActionLog(join(dataDir, 'action-log.tsv'));
  const out = [];
  for (const id of listBatches(dataDir)) {
    const b = readBatch(dataDir, id);
    for (const n of unsubmittedItems(b, rows)) {
      const it = b.items[n - 1];
      out.push({ batchId: id, item: n, company: it.company, link: it.link ?? '', plan: it.plan ?? '', kind: it.kind === 'easy-apply' ? 'easy-apply' : 'apply' });
    }
  }
  return out;
}

// Application items the site refused at the submit click and no submit row finished since (lib/batch-file.mjs
// blockedItems), in batch order, same shape as unsubmittedApply. They wait for the student, never for a session click.
export async function blockedApply(dataDir) {
  const rows = await readActionLog(join(dataDir, 'action-log.tsv'));
  const out = [];
  for (const id of listBatches(dataDir)) {
    const b = readBatch(dataDir, id);
    for (const n of blockedItems(b, rows)) {
      const it = b.items[n - 1];
      out.push({ batchId: id, item: n, company: it.company, link: it.link ?? '', plan: it.plan ?? '', kind: it.kind === 'easy-apply' ? 'easy-apply' : 'apply' });
    }
  }
  return out;
}

// Links of apply batch items the student dropped (an apply.dropped row, apply-gate.mjs drop). They stay in waitingLinks,
// so the posting is not prepared again, but nothing waits on them: the rank line does not count them as waiting.
export function droppedLinks(dataDir, rows) {
  const out = new Set();
  for (const r of rows.filter((x) => x.action === 'apply.dropped')) {
    const link = readBatch(dataDir, detailValue(r.detail, 'batch') ?? '')?.items?.[Number(detailValue(r.detail, 'item')) - 1]?.link;
    if (link) out.add(linkKey(link));
  }
  return out;
}

// The posting key from lib/url-key.mjs (query ids such as gh_jid kept, tracking parameters dropped); a link it cannot
// parse is compared as its trimmed, lowercased text.
export const linkKey = (url) => urlKey(url) ?? String(url ?? '').trim().replace(/\/+$/, '').toLowerCase();

// Links already submitted or mid-submit: the target of every submit or pending row, and the link of every batch item such
// a row spent. A posting on two approved pages is submitted once.
export function submittedLinks(dataDir, rows) {
  const done = new Set();
  const spent = rows.filter((r) => SPENT_ACTIONS.has(r.action));
  for (const r of spent) if (r.target) done.add(linkKey(r.target));
  for (const r of spent) {
    const b = readBatch(dataDir, detailValue(r.detail, 'batch') ?? '');
    const link = b?.items?.[Number(detailValue(r.detail, 'item')) - 1]?.link;
    if (link) done.add(linkKey(link));
  }
  done.delete('');
  return done;
}

// Links of apply batch items not spent yet (no submit or pending row), on any apply batch. A ranked row with one of these
// links is already on a page waiting for the student, so it is not prepared again. A blocked item is not spent
// (budget.mjs itemSpent: the blocked row released its pending row) and waits for the student on the browser queue, so it
// is not prepared again either.
export function waitingLinks(dataDir, rows) {
  const used = (id, n) => itemSpent(rows, `${id}#${n}`);
  const out = new Set();
  for (const id of listBatches(dataDir)) {
    const b = readBatch(dataDir, id);
    if (b?.kind !== 'apply') continue;
    b.items.forEach((it, i) => {
      if (it.link && !used(id, i + 1)) out.add(linkKey(it.link));
    });
  }
  return out;
}
const lastLine = (text) => String(text ?? '').trim().split('\n').filter(Boolean).pop() ?? '';

// One pack script as a child process: runner(process.execPath, [script, ...args], opts) returns stdout or throws. env, when
// given, is merged over this process's env (the hourly reader children get the parent's preflight pass this way).
function childRunner({ paths, today, runner }) {
  return (script, extra = [], env = null) => String(runner(process.execPath, [join(paths.packRoot, 'scripts', script), ...extra, '--root', paths.root, '--data-dir', paths.dataDir, '--today', today], { cwd: paths.root, timeout: CHILD_TIMEOUT_MS, ...(env ? { env: { ...process.env, ...env } } : {}) }) ?? '');
}

const readJsonFile = (file, fallback) => {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
  } catch {
    return fallback;
  }
};

/**
 * connectionsStep({ paths, today, config, deps }) -> digest lines of the connections import: none when no newer
 * data/Connections.csv was saved (importDue), the import's summary otherwise, and one problem line for an export with no
 * connections header (its import state keeps the step quiet until a newer file is saved). deps.importConnections
 * replaces the in-process import.
 */
export async function connectionsStep({ paths, today, config, deps = {} }) {
  if (!importDue(paths.dataDir)) return [];
  const said = [];
  try {
    await (deps.importConnections ?? importConnections)(['--root', paths.root, '--data-dir', paths.dataDir, '--today', today], { config, say: (l) => said.push(l) });
  } catch (err) {
    if (err instanceof UsageError) return [`problem: data/Connections.csv is not a LinkedIn connections export; save a new export to import it (${String(err.message).slice(0, 160)})`];
    throw err;
  }
  return [lastLine(said.join('\n')).replace(/^connections-import: /, '') || 'done'];
}

// Adds postings to data/forms-to-read.json (one entry per url) for the browser queue's forms to read.
export function queueFormReads(dataDir, rows) {
  const file = join(dataDir, FORMS_FILE);
  const have = readJsonFile(file, []);
  const list = Array.isArray(have) ? have : [];
  const known = new Set(list.map((r) => r?.url));
  const add = rows.filter((r) => r.url && !known.has(r.url)).map((r) => ({ url: r.url, company: r.company ?? '' }));
  if (add.length) writeAtomic(file, `${JSON.stringify([...list, ...add], null, 2)}\n`);
  return add.length;
}

// The fields a form read returned, saved as data/form-fields/<url key>.json in the shape fill-plan reads.
function saveFields(dataDir, url, fields) {
  const doc = Array.isArray(fields) ? { fields } : { ...fields };
  writeAtomic(formFieldsFile(join(dataDir, FIELDS_DIR), url), `${JSON.stringify({ ...doc, ats: atsOf(url), url, fields: Array.isArray(doc.fields) ? doc.fields : [] }, null, 2)}\n`);
}

// Each ranked posting with no saved form yet. While the read gate is open for forms and the session-fill thread's form
// read script exists, readForm reads it (read-only: it never types or clicks) so fill-plan maps real fields with
// selectors, writes a cover letter for a form with a cover slot and plans the resume upload. A skipped read, a closed gate
// or a missing script puts the posting in data/forms-to-read.json, where the browser queue lists it.
// A posting given up after EMPTY_READ_TRIES empty reads is listed under finish these yourself and not read again.
async function readForms({ paths, today, rows, gateOpen, deps }) {
  const dir = join(paths.dataDir, FIELDS_DIR);
  const unread = rows.filter((r) => /^https?:\/\//i.test(String(r.url ?? '')) && !existsSync(formFieldsFile(dir, r.url)));
  const todo = unread.filter((r) => !formGaveUp(dir, r.url));
  const notes = unread.filter((r) => formGaveUp(dir, r.url)).map((r) => `finish these yourself: ${r.company} (${r.url}): no application form found in ${EMPTY_READ_TRIES} reads; apply on the page yourself`);
  if (!todo.length) return ['no form to read', ...notes];
  const script = gateOpen ? await (deps.formReadScript ?? formReadScript)() : null;
  if (!script) {
    const queued = queueFormReads(paths.dataDir, todo);
    const why = gateOpen ? 'the session form read script is not installed' : 'scheduled reads off';
    for (const r of todo) await recordSkip(paths, { id: formReadId(r.url), kind: 'form', url: r.url, reason: 'scheduled-reads-off', at: new Date().toISOString() }).catch(() => {});
    return [`${todo.length} form(s) wait for the browser queue (${why}); ${queued} added to forms to read`, ...notes];
  }
  let read = 0;
  const skipped = [];
  for (const r of todo) {
    const res = await (deps.readForm ?? readForm)({ paths, id: formReadId(r.url), url: r.url, script, today, say: () => {} });
    if (res?.ok) {
      saveFields(paths.dataDir, r.url, res.fields);
      read++;
    } else skipped.push({ r, reason: res?.reason ?? 'error' });
  }
  if (skipped.length) queueFormReads(paths.dataDir, skipped.map((s) => s.r));
  for (const s of skipped) notes.push(`${s.r.company}: form not read (${s.reason}); it waits for the browser queue`);
  return [`read ${read} of ${todo.length} form(s)${rows.length > todo.length ? `; ${rows.length - todo.length} already read or with no link` : ''}`, ...notes];
}

// fill-plan writes today's apply batches. When it printed no ready count (a fill-plan that could not report, so nothing
// says which rows it prepared), the ranked rows go into one review batch with no fill plans: the student still sees the
// day's picks, and nothing scheduled fills or submits.
function prepareApplications({ paths, today, child, rows, cap = rows.length }) {
  if (!rows.length) return ['no ranked rows today; no apply batch'];
  const file = join(paths.dataDir, `.autopilot-rows-${today}.json`);
  writeAtomic(file, `${JSON.stringify(rows)}\n`);
  const before = new Set(listBatches(paths.dataDir));
  let text;
  try {
    // --n: fill-plan prepares at most the day's cap; the rows past it are spares for a dead posting's slot.
    text = child('fill-plan.mjs', ['--rows', file, '--fields-dir', join(paths.dataDir, FIELDS_DIR), '--n', String(cap), '--unattended']);
  } catch (err) {
    return [`fill-plan.mjs failed (${stepErrorText(err)})`];
  }
  const made = listBatches(paths.dataDir).filter((id) => !before.has(id) && readBatch(paths.dataDir, id)?.kind === 'apply');
  // fill-plan's finish lines (a read that can never be submitted, often saved by read-form this same run) keep their
  // link and reason in the digest, ahead of its summary line.
  const finish = String(text ?? '').split('\n').filter((l) => KEPT_OUT_FINISH.test(l)).map((l) => l.slice(l.indexOf(KEPT_OUT_MARK) + KEPT_OUT_MARK.length));
  if (made.length || FILL_REPORT.test(text)) return [...finish, lastLine(text) || `apply batches: ${made.join(', ')}`];
  const items = rows.slice(0, cap).map((r) => ({ company: r.company, role: r.title, score: fitScore(r), preview: 'fill plan not ready yet; open the link to apply yourself, or ask me to prepare it', link: r.url }));
  const ids = writeBatches(paths.dataDir, { date: today, kind: 'apply', items });
  return [`review batch ${ids.join(', ')} with ${items.length} ranked row(s) and no fill plans yet`];
}


// Outcome mail through the read runner: one Gmail search, at most MAIL_CAP conversations, each message keyed by its Gmail
// message id (id-<id>), so inbox.mjs's seen ids keep a message from being read twice. Returns { mails, more } or
// { skipped } with the runner's reason; more counts the matching conversations past the cap.
export async function readOutcomeMail({ paths, query, date, deps = {} }) {
  const res = await (deps.readGmail ?? readGmail)({ paths, id: OUTCOMES_ID, query, cap: MAIL_CAP, today: date, say: () => {} });
  if (!res?.ok) return { skipped: res?.reason ?? 'error' };
  const mails = (res.messages ?? []).map((m) => {
    const when = Date.parse(String(m.date ?? ''));
    return { id: `id-${m.id}`, from: String(m.from ?? ''), subject: String(m.subject ?? '').slice(0, 200), snippet: String(m.text ?? '').slice(0, 2000), ...(Number.isNaN(when) ? {} : { date: new Date(when).toISOString() }) };
  });
  return { mails, more: Math.max(0, (res.threads ?? 0) - MAIL_CAP) };
}

// Outcome mail goes through inbox.mjs, which applies lib/outcome-rules.mjs. --classify-outcomes is always passed:
// decideOutcome orders rules and the agent classifier by lever T7. The digest line carries inbox.mjs's own counts and
// names the matching conversations left unread. A mail keeps the date Gmail showed for it, else the run time.
async function readOutcomes({ paths, today, child, deps }) {
  const got = await (deps.readOutcomeMail ?? readOutcomeMail)({ paths, query: OUTCOME_QUERY, date: today, deps });
  if (got.skipped) return [`skipped (${got.skipped}); the browser queue lists it`];
  const { mails, more = 0 } = got;
  const moreLine = more ? [`${more} more matching conversation(s) not read yet; the next scheduled run reads them`] : [];
  if (!mails.length) return ['none new', ...moreLine];
  const file = join(paths.dataDir, `.autopilot-mail-${today}.json`);
  const date = new Date().toISOString();
  writeAtomic(file, `${JSON.stringify(mails.map((m) => ({ date, ...m })))}\n`);
  const text = child('inbox.mjs', ['--backend', 'connector', '--input', file, '--classify-outcomes']);
  const m = INBOX_REPORT.exec(text);
  return [m ? `${m[1]} read, ${m[2]} proposal(s), ${m[3]} set` : `${mails.length} message(s) read; inbox.mjs printed no counts`, ...moreLine];
}

async function lessonsStep({ paths, today, config, deps }) {
  const actionRows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const { rows: contactRows } = await readTsv(join(paths.dataDir, 'contacts.tsv'));
  const res = await weeklyLessons({ dataDir: paths.dataDir, root: paths.root, today, agent: config.agent ?? 'claude', actionRows, contactRows, ...(deps.headless ? { headless: deps.headless } : {}) });
  return res.line ? [res.line.replace(/^outreach lessons: /, '')] : [];
}

// A child's output lines that start with the script name, without the name; a failing child's own last line names why.
const reportLines = (text, name) => String(text).split('\n').filter((l) => l.startsWith(`${name}: `)).map((l) => l.slice(name.length + 2));
const childLines = (child, script, args, name, env = null) => {
  try {
    const lines = reportLines(child(script, args, env), name);
    return lines.length ? lines : ['done'];
  } catch (err) {
    const said = reportLines(err?.stdout ?? '', name);
    return said.length ? said : [`failed (${stepErrorText(err)})`];
  }
};

// The day the hourly job last ran the contact search and how many times ("YYYY-MM-DD N", local). The daily run starts
// before the LinkedIn window opens, so the search runs from the hourly job instead, on its first runs inside the window.
export const CONTACT_SEARCH_DAY_FILE = '.contact-search-day';
const minutesOf = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

// Hourly runs a day that search contacts: every hourly run inside the LinkedIn window (08:00 to 22:00, 14 runs) while
// companies are still due. Each run reads at most linkedin_contact_search_per_hour pages and 2 per company a day
// (contact-search.mjs, budget.mjs), so the read caps bound it, not the run count.
export const CONTACT_SEARCH_RUNS_PER_DAY = 15;
// When a search found no company due, the next CONTACT_SEARCH_IDLE_HOURS skip it (data/.contact-search-idle holds the
// time), so an hour with nothing due starts no read; a company that becomes due later is searched after that.
export const CONTACT_SEARCH_IDLE_FILE = '.contact-search-idle';
export const CONTACT_SEARCH_IDLE_HOURS = 3;
const NOTHING_DUE = /^no company to search\b/m;
const ALUMNI_READ = /^\d+ of \d+ alumni searches read/m;
// The runs recorded for a local date in the day file ("YYYY-MM-DD N"; a bare date from an older version is one run).
export function contactSearchRuns(text, date) {
  const [day, n] = String(text ?? '').trim().split(/\s+/);
  return day === date ? Math.max(1, Number(n) || 1) : 0;
}

// Whether this hourly run searches contacts: inside budget.mjs's LinkedIn window (local time), fewer than
// CONTACT_SEARCH_RUNS_PER_DAY runs today, and no search in the last CONTACT_SEARCH_IDLE_HOURS that found nothing due.
export function contactSearchDue({ dataDir, local, nowMs = Date.now() }) {
  const file = join(dataDir, CONTACT_SEARCH_DAY_FILE);
  if (existsSync(file) && contactSearchRuns(readFileSync(file, 'utf8'), local.date) >= CONTACT_SEARCH_RUNS_PER_DAY) return { due: false, reason: `already ran ${CONTACT_SEARCH_RUNS_PER_DAY} times today` };
  const mins = local.hour * 60 + local.minute;
  if (mins < minutesOf(CEILINGS.window_start.value) || mins >= minutesOf(CEILINGS.window_end.value)) return { due: false, reason: `outside the LinkedIn window of ${CEILINGS.window_start.value} to ${CEILINGS.window_end.value}` };
  const idle = join(dataDir, CONTACT_SEARCH_IDLE_FILE);
  const idleAt = Number(existsSync(idle) ? readFileSync(idle, 'utf8').trim() : NaN);
  if (Number.isFinite(idleAt) && nowMs - idleAt < CONTACT_SEARCH_IDLE_HOURS * 3600000 && nowMs >= idleAt) return { due: false, reason: `no company was due at the last search, less than ${CONTACT_SEARCH_IDLE_HOURS} h ago` };
  return { due: true };
}

// The run is counted before the child runs, so a search that fails or waits at the hourly limit uses one of the day's
// runs. A run that found no company due and read no alumni page marks the idle time.
function contactSearchStep({ child, dataDir, local, env, nowMs = Date.now() }) {
  const file = join(dataDir, CONTACT_SEARCH_DAY_FILE);
  const runs = existsSync(file) ? contactSearchRuns(readFileSync(file, 'utf8'), local.date) : 0;
  writeFileSync(file, `${local.date} ${runs + 1}\n`);
  const lines = childLines(child, 'contact-search.mjs', ['due'], 'contact-search', env);
  const text = lines.join('\n');
  if (NOTHING_DUE.test(text) && !ALUMNI_READ.test(text)) writeFileSync(join(dataDir, CONTACT_SEARCH_IDLE_FILE), `${nowMs}\n`);
  return lines.slice(-1);
}

// Applications that wait to be filled in the student's session (finish-yourself items are the student's own).
const fillWaitingCount = async (dataDir) => (await unsubmittedApply(dataDir)).length;
export const fillWaitingLine = (n) => `${n} application(s) wait to be filled in a session; each goes only after you say submit at its summary`;
// Blocked applications (the site refused the session's submit click) named one by one, so an item left "for later" is
// offered again in every digest and queue list until the student says "submitted" or gives it up (apply-gate.mjs drop);
// null when none waits.
const BLOCKED_NAMED = 5;
export function blockedWaitingLine(items) {
  if (!items.length) return null;
  const named = items.slice(0, BLOCKED_NAMED).map((it) => `${it.company} (node student/scripts/applied.mjs --batch-id ${it.batchId} --item ${it.item})`);
  const more = items.length > BLOCKED_NAMED ? ` and ${items.length - BLOCKED_NAMED} more (node student/scripts/batch.mjs status)` : '';
  return `${items.length} blocked application(s) wait for you: ${named.join('; ')}${more}. The site refused the submit click: check first whether each went through, otherwise click Submit yourself in its tab; say "submitted" and the applied.mjs step records it. To give one up instead (the posting closed), say "drop it" (node student/scripts/apply-gate.mjs drop --batch-id B --item N --reason '<why>')`;
}

/**
 * The hourly job: the reply watch (Gmail, then LinkedIn) and the daily contact search, all reads through the read runner.
 * deps: runner for the children, config, probe (the read-probe record), preflight, nowFn, out. Returns { lines, footer }
 * and never rejects. Nothing here fills, submits or sends.
 */
export async function hourly({ paths, today, deps = {} }) {
  const out = deps.out ?? ((l) => console.log(l));
  const child = childRunner({ paths, today, runner: deps.runner ?? runText });
  const config = (deps.config !== undefined ? deps.config : await loadStudentConfig({ root: paths.root }).catch(() => null)) ?? {};
  const record = deps.probe !== undefined ? deps.probe : readProbeRecord(paths);
  const lines = [];
  const step = async (name, fn) => {
    try {
      for (const l of await fn()) lines.push(`${name}: ${l}`);
    } catch (err) {
      lines.push(`${name}: failed (${stepErrorText(err)})`);
    }
  };
  const ack = ackGiven(config.outreach?.linkedin_risk_ack);
  const nowMs = (deps.nowFn ?? Date.now)();
  const query = replyQuery(await readActionLog(join(paths.dataDir, 'action-log.tsv')), Number(nowMs));
  const clock = createClock({ timezone: config.timezone, ...(deps.nowFn ? { nowFn: deps.nowFn } : {}) });
  const local = clock.localTime(clock.now());
  const contactsDue = ack && contactSearchDue({ dataDir: paths.dataDir, local, nowMs: Number(nowMs) }).due;
  // Every read this run would make, each with the gate task it needs and the skipped-reads entry it leaves.
  const reads = [
    ...(query ? [{ id: 'replies-gmail', kind: 'replies', query, task: 'gmail' }] : []),
    ...(ack ? [{ id: 'linkedin-messages', kind: 'replies', url: 'https://www.linkedin.com/messaging/', task: 'page' }, { id: 'linkedin-accepted', kind: 'replies', url: 'https://www.linkedin.com/mynetwork/invite-connect/connections/', task: 'page' }] : []),
    ...(contactsDue ? [{ id: CONTACTS_ID, kind: 'read', url: 'https://www.linkedin.com/search/results/people/', task: 'page' }] : []),
  ];
  const open = (task) => readGateOpen(config, record, task);
  // The contact search leaves no skipped-reads entry: the browser queue lists each due company as contacts:<company>,
  // held on the acknowledgement, the guard and the budget like every LinkedIn read begin starts.
  const skipAll = async (list, reason) => {
    for (const r of list.filter((x) => x.id !== CONTACTS_ID)) {
      const { task, ...entry } = r;
      await recordSkip(paths, { ...entry, reason, at: new Date(Number(nowMs)).toISOString() }).catch(() => {});
    }
  };
  const closed = reads.filter((r) => !open(r.task));
  const runnable = reads.filter((r) => open(r.task));
  if (closed.length) {
    await skipAll(closed, 'scheduled-reads-off');
    lines.push(`scheduled reads off: ${closed.length} read(s) wait for the browser queue`);
  }
  if (!ack) lines.push(`reply watch: LinkedIn messages not read; ${LINKEDIN_ACK_LINE}`);
  if (runnable.length) {
    // One preflight for the whole run; the children trust its pass through CAREER_OPS_PREFLIGHT.
    const pre = await (deps.preflight ?? preflight)({ paths, today });
    if (!pre?.ok) {
      await skipAll(runnable, 'not-connected');
      lines.push(`scheduled reads: ${runnable.length} read(s) skipped (${pre?.reason ?? 'not-connected'}); the browser queue lists them`);
    } else {
      const env = preflightEnv(pre);
      const has = (id) => runnable.some((r) => r.id === id);
      if (has('replies-gmail')) await step('reply watch', () => childLines(child, 'reply-watch.mjs', ['gmail'], 'reply-watch', env));
      if (has('linkedin-messages')) await step('reply watch', () => childLines(child, 'reply-watch.mjs', ['linkedin'], 'reply-watch', env));
      if (has(CONTACTS_ID)) await step('contact search', () => contactSearchStep({ child, dataDir: paths.dataDir, local, env, nowMs: Number(nowMs) }));
    }
  }
  const toFill = await fillWaitingCount(paths.dataDir).catch(() => 0);
  if (toFill) lines.push(fillWaitingLine(toFill));
  const blockedLine = blockedWaitingLine(await blockedApply(paths.dataDir).catch(() => []));
  if (blockedLine) lines.push(blockedLine);
  try {
    appendDigestLines({ dataDir: paths.dataDir, today, heading: 'Hourly', lines });
  } catch (err) {
    out(`autopilot: digest not written (${stepErrorText(err)})`);
  }
  for (const l of lines) out(`autopilot: ${l}`);
  return { lines, footer: [] };
}

/**
 * deps: runner(cmd, args, opts) for every pack-script child, config, probe (the read-probe record), out(line) for
 * progress, and optional readForm, formReadScript, readOutcomeMail, readGmail and headless. Returns { lines, waiting,
 * footer } and never rejects.
 */
export async function autopilot({ paths, today, deps = {} }) {
  const runner = deps.runner ?? runText;
  const out = deps.out ?? ((l) => console.log(l));
  const child = childRunner({ paths, today, runner });
  const config = (deps.config !== undefined ? deps.config : await loadStudentConfig({ root: paths.root }).catch(() => null)) ?? {};
  const record = deps.probe !== undefined ? deps.probe : readProbeRecord(paths);
  const lines = [];
  const step = async (name, fn) => {
    try {
      for (const l of await fn()) lines.push(`${name}: ${l}`);
    } catch (err) {
      lines.push(`${name}: failed (${stepErrorText(err)})`);
    }
    out(`autopilot: ${lines.at(-1) ?? name}`);
  };
  let rows = [];
  let cap = dailyCap(config);
  await step('rank', async () => {
    cap = dailyCap(config);
    const actionRows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
    const waitingSet = waitingLinks(paths.dataDir, actionRows);
    const dropped = droppedLinks(paths.dataDir, actionRows);
    // The list is ranked at the daily count (so the role mix holds at that count); spares follow it, so a row already
    // waiting, kept out, held or closed at the live check gives its slot to the next one. fill-plan stops at the count.
    const ranked = JSON.parse(child('rank-queue.mjs', ['--json', '--n', String(cap), '--spares', String(cap + waitingSet.size + keptOutCount(paths.dataDir))]) || '[]');
    const fresh = ranked.filter((r) => !waitingSet.has(linkKey(r.url)));
    // A row kept out for no job text or a given-up form takes no slot: the cap is filled from the next rows, and the
    // digest names it with the guided offer.
    const kept = fresh.map((r) => ({ r, why: keptOutReason(paths.dataDir, r.url, today) })).filter((k) => k.why);
    rows = fresh.filter((r) => !kept.some((k) => k.r === r));
    const gaveUp = ranked.filter((r) => dropped.has(linkKey(r.url))).length;
    const already = ranked.length - fresh.length - gaveUp;
    const keptLine = (r, why) => {
      if (why === NO_JOB_TEXT) return `kept out: ${r.company} (${r.url}): no job text found; ${KEPT_OUT_OFFER}`;
      if (NO_SUBMIT_REASONS.includes(why)) return finishGuide(r.company, r.url, why);
      return `finish these yourself: ${r.company} (${r.url}): ${why}; apply on the page yourself, or ${KEPT_OUT_OFFER}`;
    };
    const keptLines = kept.map(({ r, why }) => keptLine(r, why));
    return [`${Math.min(rows.length, cap)} row(s) ranked for today${rows.length > cap ? ` (${rows.length - cap} spare)` : ''}${already ? `; ${already} already waiting for your approval` : ''}${gaveUp ? `; ${gaveUp} dropped earlier` : ''}${kept.length ? `; ${kept.length} kept out` : ''}`, ...keptLines];
  });
  if (rows.length) await step('read forms', () => readForms({ paths, today, rows: rows.slice(0, cap), gateOpen: readGateOpen(config, record, 'form'), deps }));
  await step('prepare applications', () => prepareApplications({ paths, today, child, rows, cap }));
  // A LinkedIn connections export saved since the last import adds its first-degree connections at the companies in play
  // as known contacts before outreach-day picks contacts (connections-import.mjs; the CSV is only read, nothing is sent).
  await step('connections import', () => connectionsStep({ paths, today, config, deps }));
  // Phase 4: new contacts, same-day messages, referral asks by job id and recruiter emails first; warm openers, replies
  // and follow-ups stay with outreach-drafts. Both write batches only; nothing is sent before the student approves.
  await step('outreach day', async () => {
    const text = child('outreach-day.mjs', ['--source', 'scheduled']);
    const report = String(text).split('\n').filter((l) => /^outreach-day: \d+ item/.test(l)).map((l) => l.replace(/^outreach-day: /, ''));
    return report.length ? report : [lastLine(text) || 'done'];
  });
  await step('outreach drafts', async () => {
    const text = child('outreach-drafts.mjs', ['--source', 'scheduled', '--skip-waiting']);
    const report = String(text).split('\n').filter((l) => DRAFTS_REPORT.test(l)).map((l) => l.replace(/^outreach-drafts: /, ''));
    return report.length ? report : [lastLine(text) || 'done'];
  });
  await step('outreach lessons', () => lessonsStep({ paths, today, config, deps }));
  const waiting = [];
  const mailOpen = readGateOpen(config, record, 'gmail');
  if (mailOpen) await step('outcome mail', () => readOutcomes({ paths, today, child, deps }));
  else {
    await recordSkip(paths, { id: OUTCOMES_ID, kind: 'read', query: OUTCOME_QUERY, reason: 'scheduled-reads-off', at: new Date().toISOString() }).catch(() => {});
    waiting.push('reading outcome mail');
  }
  const forms = readJsonFile(join(paths.dataDir, FORMS_FILE), []);
  const formsWaiting = (Array.isArray(forms) ? forms : []).filter((r) => r?.url && !existsSync(formFieldsFile(join(paths.dataDir, FIELDS_DIR), r.url))).length;
  if (formsWaiting) waiting.push(`reading ${formsWaiting} form(s)`);
  const toFill = await fillWaitingCount(paths.dataDir);
  if (toFill) lines.push(fillWaitingLine(toFill));
  const blockedLine = blockedWaitingLine(await blockedApply(paths.dataDir));
  if (blockedLine) lines.push(blockedLine);
  if (waiting.length) lines.push(`browser steps waiting: ${waiting.join(', ')}; say "run my browser queue" in a session`);
  if (!ackGiven(config.outreach?.linkedin_risk_ack)) lines.push(LINKEDIN_ACK_LINE);
  let footer = [];
  try {
    footer = await sectionFooter({ paths, waiting });
    appendDigestLines({ dataDir: paths.dataDir, today, heading: 'Autopilot', lines });
    appendFileSync(join(paths.dataDir, 'digest', `student-${today}.md`), `\n${footer.join('\n')}\n`);
    await appendLedger(paths.dataDir, [zeroRow({ date: today, step: 'autopilot', feature: 'M3', rows: 1 }), zeroRow({ date: today, step: 'outcome-mail', feature: 'G3', rows: mailOpen ? 1 : 0 })]);
  } catch (err) {
    out(`autopilot: digest or ledger not written (${stepErrorText(err)})`);
  }
  return { lines, waiting, footer };
}

// The guided footer that ends the autopilot section, from the same state the digest summary takes (lib/digest.mjs): the
// waiting browser steps and the applications that wait to be filled in a session.
async function sectionFooter({ paths, waiting }) {
  const rows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const counts = waitingCounts(listBatches(paths.dataDir).map((id) => readBatch(paths.dataDir, id)), rows);
  return footerLines({ waitingChrome: waiting, ...counts });
}

// scheduled.mjs --fresh reads this line to record the hourly run as failed, since --hourly catches the throw and exits 0.
export const HOURLY_STOPPED_LINE = 'autopilot: hourly stopped';
export const AUTOPILOT_STOPPED_LINE = 'autopilot: stopped';

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: { 'log-file': 'string', hourly: 'boolean' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
  const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
  if (flags.hourly) {
    await hourly({ paths, today }).catch((err) => console.log(`${HOURLY_STOPPED_LINE} (${stepErrorText(err)})`));
    return 0;
  }
  try {
    const res = await autopilot({ paths, today });
    console.log(`autopilot: ${res.lines.length} line(s) in the digest at data/digest/student-${today}.md`);
    for (const l of res.footer) console.log(l);
  } catch (err) {
    console.log(`${AUTOPILOT_STOPPED_LINE} (${stepErrorText(err)})`);
  }
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);

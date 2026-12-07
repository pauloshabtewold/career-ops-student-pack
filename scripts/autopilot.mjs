#!/usr/bin/env node
// The daily autopilot, run by scheduled.mjs after the daily steps: ranks today's rows, prepares fill plans and cover
// letters (fill-plan.mjs), the day's outreach (outreach-day.mjs), outreach drafts and due follow-ups (outreach-drafts.mjs) as one-page batches, and nothing goes
// out until the student approves a batch. Rows and contacts already in a batch that waits for approval are not prepared
// again. When the schedule reaches Chrome (chrome_in_schedule yes and the automation Chrome is up) it reads each ranked
// posting's form with `chrome.mjs read-form` into data/form-fields before the fill plans are built, and reads outcome
// mail through the Gmail path into inbox.mjs. The daily run fills and submits nothing: approved items wait for the hourly
// job. Without Chrome those steps wait and the digest names them. On the weekly lessons day it runs the outreach lessons
// step (lib/outreach-lessons.mjs).
// A failing step becomes one digest line; the section ends with the guided footer; the run always exits 0.
// --hourly (started by scheduled.mjs --fresh every hour) reads outreach replies (reply-watch.mjs gmail, then linkedin),
// which only drafts answers into batches; once per local day, inside the LinkedIn window and after the LinkedIn risk
// acknowledgement, it searches LinkedIn people at the queued companies with no contact yet (contact-search.mjs due), so
// the next outreach day has contacts to draft for. Then it sends the approved, unsent email items of outreach batches
// through gmail-chrome, whose budget.mjs checks bind each send to its approved item and keep a morning email inside its
// window, and fills and submits the approved, unsent items of apply batches through `chrome.mjs fill --plan` and
// `chrome.mjs submit`, whose budget.mjs check (with the plan's score) refuses any item not approved or already used and
// never submits a link that was already submitted. Only a plan that carries the form's fields is filled and submitted;
// any other approved item waits for a fill in a session. The hourly job does nothing unless chrome_in_schedule is yes
// and the automation Chrome is open, and it sends and submits nothing while the daily scheduled run is in progress,
// checked before every item. Nothing outside an approved batch is ever sent or submitted.
// Usage: autopilot.mjs [--hourly] [--root R] [--data-dir D] [--today YYYY-MM-DD] [--log-file F]
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, parseArgs, runCli } from '../lib/args.mjs';
import { detailValue, readActionLog } from '../lib/action-log.mjs';
import { EMPTY_READ_TRIES, FIELDS_DIR, formFieldsFile, formGaveUp, readFormDoc } from '../lib/ats-fields.mjs';
import { addFinishYourself, listBatches, readBatch, writeBatches } from '../lib/batch-file.mjs';
import { evaluate, openPage, withBrowser } from '../lib/cdp.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { footerLines, waitingCounts } from '../lib/digest.mjs';
import { SIGN_IN_LINE, THREAD_SCRIPT, gmailSignedIn, readThread, replyKey, searchUrl, sendEmail } from '../lib/gmail-chrome.mjs';
import { weeklyLessons } from '../lib/outreach-lessons.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { RECHECK_OFFER, probeUnsure } from '../lib/probe-state.mjs';
import { dailyRunActive } from '../lib/run-ledger.mjs';
import { runText } from '../lib/run.mjs';
import { stepErrorText } from '../lib/text.mjs';
import { urlKey } from '../lib/url-key.mjs';
import { appendDigestLines } from '../lib/triage-budget.mjs';
import { readTsv, writeAtomic } from '../lib/tsv.mjs';
import { FINISH_REPLY, KEPT_OUT_OFFER, NO_JOB_TEXT, NO_SUBMIT_REASONS, daysBetween, finishGuide, keptOutCount, keptOutReason, noSubmitReason, planFinishReason } from '../lib/kept-out.mjs';
import { append as appendLedger, zeroRow } from '../lib/usage-ledger.mjs';
import { CEILINGS, approvedItem } from './budget.mjs';
import { dailyCap } from './rank-queue.mjs';
import { liveState } from './chrome.mjs';
import { fitScore } from './fill-plan.mjs';
import { emailOf } from './gmail.mjs';
import { LINKEDIN_ACK_LINE, ackGiven } from '../lib/shared/linkedin-guard.mjs';

// Positive terms only: a negated phrase once hid real rejection mail. regret, candidates, selected, invitation, invited and
// call reach outcome mails that name no application, interview or offer (tests/fixtures/quality/outcome-mails.json).
export { THREAD_SCRIPT };

export const OUTCOME_QUERY = 'newer_than:2d (application OR interview OR offer OR unfortunately OR "next steps" OR regret OR candidates OR selected OR invitation OR invited OR call)';
const CHILD_TIMEOUT_MS = 60 * 60 * 1000;
const FILL_REPORT = /^fill-plan: \d+ of \d+ ready/m;
const KEPT_OUT_MARK = 'kept out: ';
const KEPT_OUT_FINISH = /: kept out: finish these yourself: /;
const DRAFTS_REPORT = /^outreach-drafts: .*(draft\(s\) in|already waiting|outreach is)/;
const INBOX_REPORT = /^inbox: (\d+) read, (\d+) proposal\(s\), (\d+) set$/m;
// At most this many outcome conversations are opened per run; the list read is bounded by LIST_MAX rows.
const MAIL_CAP = 10;
const LIST_MAX = 100;
// Conversations already handed to inbox.mjs, one `<thread id>|<row hash>` per line next to the inbox seen file. The row
// hash changes when a new message arrives in the conversation, so a reply in a handled thread is still read.
export const THREADS_SEEN_FILE = '.outcome-threads-seen';
// Problem lines chrome.mjs fill prints for a field it could not fill or one only the student fills.
const FILL_PROBLEM = /^chrome: (?:could not fill (.+)|blocked-on-user: (.+?) is a )/;
// A Gmail search list renders this many rows per page, so a full page may hide more matches.
const GMAIL_PAGE = 50;
// Gmail's standard page sizes: a list exactly this long may be one page of more, so its count is a lower bound.
const GMAIL_PAGE_SIZES = [25, 50, 100];
// Form fields per posting (chrome.mjs read-form writes them), read by fill-plan --fields-dir; plans without a file there
// carry no fields.
export { FIELDS_DIR };
const SPENT_ACTIONS = new Set(['apply.submit', 'apply.easy_apply', 'apply.pending']);
// A finish-yourself item is named in full in the digest for this many days after it was added; older ones are folded
// into one count line offering FINISH_REPLY (mapped in AGENTS.student.md to modes/apply-loop.md).
const FINISH_FULL_DAYS = 7;
export { FINISH_REPLY };

// Approved apply items not yet submitted, in batch order: the same rule budget.mjs checks (a logged batch.approve lists
// the item and no send or pending row spent it yet). kind is apply or easy-apply; plan is the item's fill plan file;
// finish is the reason of the batch's finish these yourself entry for the item's link, or null, and finishAdded the date
// that entry was added (the batch date for an entry saved without one).
export async function approvedUnsent(dataDir) {
  const rows = await readActionLog(join(dataDir, 'action-log.tsv'));
  const out = [];
  for (const id of listBatches(dataDir)) {
    const b = readBatch(dataDir, id);
    if (b?.kind !== 'apply') continue;
    const finish = new Map((b.finishYourself ?? []).map((f) => [f.link, f]));
    b.items.forEach((it, i) => {
      const f = finish.get(it.link);
      if (approvedItem(rows, id, i + 1)) out.push({ batchId: id, item: i + 1, company: it.company, link: it.link ?? '', plan: it.plan ?? '', kind: it.kind === 'easy-apply' ? 'easy-apply' : 'apply', finish: f ? f.reason ?? 'CAPTCHA' : null, finishAdded: f ? f.added ?? b.date ?? null : null });
    });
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
// links is already on a page waiting for the student, so it is not prepared again.
export function waitingLinks(dataDir, rows) {
  const used = (id, n) => rows.some((r) => SPENT_ACTIONS.has(r.action) && detailValue(r.detail, 'batch') === id && Number(detailValue(r.detail, 'item')) === n);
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

// One pack script as a child process: runner(process.execPath, [script, ...args], opts) returns stdout or throws.
function childRunner({ paths, today, runner }) {
  return (script, extra = []) => String(runner(process.execPath, [join(paths.packRoot, 'scripts', script), ...extra, '--root', paths.root, '--data-dir', paths.dataDir, '--today', today], { cwd: paths.root, timeout: CHILD_TIMEOUT_MS }) ?? '');
}

// While the automation Chrome is up, each ranked posting with no saved form yet gets its form read by `chrome.mjs
// read-form` (read-only: it never types or clicks), so fill-plan maps real fields with selectors, writes a cover letter
// for a form with a cover slot and plans the resume upload. A row whose form cannot be read keeps a plan without fields,
// which waits for a fill in a session.
// A page with no application form saves no file and is read again on the next run; after EMPTY_READ_TRIES such reads
// the posting is listed under finish these yourself and not read again.
function readForms({ paths, child, rows }) {
  const dir = join(paths.dataDir, FIELDS_DIR);
  const unread = rows.filter((r) => /^https?:\/\//i.test(String(r.url ?? '')) && !existsSync(formFieldsFile(dir, r.url)));
  const todo = unread.filter((r) => !formGaveUp(dir, r.url));
  const notes = unread.filter((r) => formGaveUp(dir, r.url)).map((r) => `finish these yourself: ${r.company} (${r.url}): no application form found in ${EMPTY_READ_TRIES} reads; apply on the page yourself`);
  let read = 0;
  for (const r of todo) {
    try {
      child('chrome.mjs', ['read-form', '--url', r.url]);
      read++;
    } catch (err) {
      notes.push(`${r.company}: form not read (${stepErrorText(err)}); its plan waits for a fill in a session`);
    }
  }
  return [`read ${read} of ${todo.length} form(s)${rows.length > todo.length ? `; ${rows.length - todo.length} already read or with no link` : ''}`, ...notes];
}

// fill-plan writes today's apply batches. When it printed no ready count (a fill-plan that could not report, so nothing
// says which rows it prepared), the ranked rows go into one review batch with no fill plans: the student still sees the
// day's picks, and chrome.mjs submit refuses any item without a fill plan, so nothing can be submitted from it.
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

const readPlan = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

// Why a plan cannot be filled and submitted by the autopilot, as the waiting line's tail, or null when it can: it must
// carry the form's fields, no field only the student fills (plan.blocked, named by label, never by value), no unknown
// question, and every resume or cover letter upload it names on disk. fill-plan writes fields only from a form that was
// read (data/form-fields, written by chrome.mjs read-form), so a plan without fields means no form was read for it. A
// plan whose read recorded its form but saved no submit, or whose read is too old to name its form, is never ready: it
// is the student's to finish.
export function planWait(plan) {
  // A form finished in a session goes out only from a session, after the student's OK on the filled form; a refill here
  // would also wipe what was picked by hand.
  if (plan?.session?.changed) return 'waits for you: it was finished in a session; it goes out after your OK on the filled form (your own Chrome: read back, apply-gate.mjs record, your "submit it", then applied.mjs; the automation profile: chrome.mjs commit, ok, submit)';
  if (!Array.isArray(plan?.fields) || !plan.fields.length) return 'waits for a fill in a session (no form was read for it)';
  const finish = planFinishReason(plan);
  if (finish) return `not submitted: finish these yourself: ${finish}`;
  if (plan.blocked?.length) return `waits for you: fields only you fill (${plan.blocked.map((b) => String(b).replace(/\s+/g, ' ').trim().slice(0, 60)).join(', ')})`;
  if (plan.unknown?.length) return `waits for a fill in a session (it has ${plan.unknown.length} question(s) to answer)`;
  const files = [...(plan.uploads ?? []).map((u) => u?.path), ...(plan.cover ? [plan.cover] : [])];
  if (!files.every((f) => f && existsSync(f))) return 'waits for a fill in a session (an upload file is missing)';
  return null;
}

export const planReady = (plan) => planWait(plan) === null;

// Moves an approved item that can never be submitted by script to its batch's finish these yourself list and returns
// the guided line; a batch file that cannot be updated is named in the line instead.
function moveToFinish(dataDir, it, role, reason) {
  try {
    addFinishYourself(dataDir, it.batchId, { company: it.company, role, link: it.link, reason });
  } catch (err) {
    return `${finishGuide(it.company, it.link, reason)} It could not be added to the batch's finish-yourself list (${stepErrorText(err)}).`;
  }
  return finishGuide(it.company, it.link, reason, { onBatch: true });
}

// Why a finished fill must not be submitted, or null: chrome.mjs printed a field it could not fill or one only the
// student fills, or it typed no text field (the plan's tab has no sentinel; an upload alone does not count).
function fillHold(text, plan) {
  const labels = String(text).split('\n').map((l) => FILL_PROBLEM.exec(l.trim())).filter(Boolean).map((m) => String(m[1] ?? m[2]).replace(/\s+/g, ' ').trim());
  if (labels.length) return `waits for a fill in a session (the fill could not fill ${labels.join(', ')})`;
  if (!plan?.tab?.sentinel) return 'waits for a fill in a session (no text field was filled, so nothing was submitted)';
  return null;
}

// An approved plan built while its form was not read has no fields (the batch line said "form not read yet"): its form is
// read now (unless a saved read exists) and `fill-plan.mjs --replan` rebuilds that item's plan in place, with the cover
// letter when the form has a slot, before any fill. A posting whose form was given up is not read again (until a read
// in a session saves its fields). A read that can never be submitted (noSubmitReason) is not replanned: { finish } names
// its reason. Returns why the item waits, { finish }, or null when the plan has fields.
function replanUnread({ paths, child, it }) {
  if (readPlan(it.plan)?.fields?.length) return null;
  const dir = join(paths.dataDir, FIELDS_DIR);
  if (formGaveUp(dir, it.link)) return `not submitted: finish these yourself: no application form found in ${EMPTY_READ_TRIES} reads of ${it.link}; apply on the page yourself, or ${KEPT_OUT_OFFER}`;
  try {
    if (!existsSync(formFieldsFile(dir, it.link))) child('chrome.mjs', ['read-form', '--url', it.link]);
    const read = readFormDoc(dir, it.link);
    const finish = read.fields.length ? noSubmitReason(read) : null;
    if (finish) return { finish };
    child('fill-plan.mjs', ['--replan', '--batch-id', it.batchId, '--item', String(it.item)]);
  } catch (err) {
    return `not submitted: its form could not be read and the plan rebuilt (${stepErrorText(err)}); it waits for a session`;
  }
  return readPlan(it.plan)?.fields?.length ? null : 'not submitted: the rebuilt plan still has no form fields; it waits for a session';
}

// Each approved, unsent item whose plan is ready: chrome.mjs fill --plan, then chrome.mjs submit, whose budget.mjs check
// passes the plan's score and refuses an item not approved or already used. The batch approval covers both. Submit runs
// only after a clean fill that typed a text field (fillHold); an item whose plan is not ready (planWait), whose fill
// needs the student or failed, or whose fill is held waits with its reason and is counted in tally.fillWaiting. An item with no plan file still goes to chrome.mjs submit, which refuses it before any click. A link
// already submitted, or submitted earlier in this run, is skipped, so a posting approved on two pages goes out once.
// shouldStop() is asked before every item; a truthy answer ({ started }) leaves that item and the rest for a later run,
// so a daily run that starts mid-loop never shares the automation Chrome with this one.
async function submitApproved({ paths, today, child, tally, shouldStop = () => null }) {
  const items = await approvedUnsent(paths.dataDir);
  const done = submittedLinks(paths.dataDir, await readActionLog(join(paths.dataDir, 'action-log.tsv')));
  let submitted = 0;
  let olderFinish = 0;
  let finishCount = 0;
  const notes = [];
  const wait = (line) => {
    tally.fillWaiting++;
    notes.push(line);
  };
  for (const [i, it] of items.entries()) {
    const held = shouldStop();
    if (held) {
      notes.push(`${items.length - i} approved item(s) not started: the daily scheduled run (started ${held.started}) began; they go on the next hourly run`);
      break;
    }
    const name = `item ${it.item} of ${it.batchId}`;
    const key = linkKey(it.link);
    if (key && done.has(key)) {
      notes.push(`${name} not submitted: ${it.link} was already submitted`);
      continue;
    }
    // A job on finish these yourself is the student's now: it is neither filled nor submitted again. It is named in full
    // for FINISH_FULL_DAYS after it was added, then counted in one line, since approvals never expire.
    if (it.finish) {
      finishCount++;
      if (it.finishAdded && daysBetween(it.finishAdded, today) >= FINISH_FULL_DAYS) olderFinish++;
      else notes.push(`${name} not submitted: finish these yourself: ${it.finish} (${it.link})`);
      continue;
    }
    if (it.plan && existsSync(it.plan)) {
      // A form finished in a session is never replanned or refilled here: a replan would write a fresh plan without it.
      const sessionHold = readPlan(it.plan)?.session?.changed ? planWait(readPlan(it.plan)) : null;
      if (sessionHold) {
        wait(`${name} ${sessionHold}`);
        continue;
      }
      const unread = replanUnread({ paths, child, it });
      if (typeof unread === 'string') {
        wait(`${name} ${unread}`);
        continue;
      }
      // A plan (or a fresh read) that can never be submitted is never filled: it moves to the batch's finish these
      // yourself list.
      const finish = unread?.finish ?? planFinishReason(readPlan(it.plan));
      if (finish) {
        finishCount++;
        notes.push(`${name} not submitted: ${moveToFinish(paths.dataDir, it, readPlan(it.plan)?.role, finish)}`);
        continue;
      }
      const why = planWait(readPlan(it.plan));
      if (why) {
        wait(`${name} ${why}`);
        continue;
      }
      let text;
      try {
        text = String(child('chrome.mjs', ['fill', '--plan', it.plan]));
      } catch (err) {
        wait(`${name} not filled (${stepErrorText(err)}); it waits for a fill in a session`);
        continue;
      }
      const held = fillHold(text, readPlan(it.plan));
      if (held) {
        wait(`${name} ${held}`);
        continue;
      }
    }
    try {
      child('chrome.mjs', ['submit', '--batch-id', it.batchId, '--item', String(it.item), '--kind', it.kind]);
      submitted++;
      if (key) done.add(key);
    } catch (err) {
      notes.push(`${name} not submitted (${stepErrorText(err)})`);
    }
  }
  if (olderFinish) notes.push(`${olderFinish} older jobs to finish yourself: type ${FINISH_REPLY}`);
  return [`submitted ${submitted} of ${items.length - finishCount} approved item(s)`, ...notes];
}

// Gmail list rows with their thread ids (the legacy hex id, or the decimal thread-f id turned into hex) and row text.
const LIST_SCRIPT = `(() => Array.from(document.querySelectorAll('[role="row"]')).slice(0, ${LIST_MAX}).map((r) => {
  const legacy = r.querySelector('[data-legacy-thread-id]');
  const thread = r.querySelector('[data-thread-id]');
  return { id: (legacy && legacy.getAttribute('data-legacy-thread-id')) || ((thread && thread.getAttribute('data-thread-id')) || '').replace(/^#?thread-f:/, ''), text: String(r.innerText || r.textContent || '').replace(/\\s+/g, ' ').trim() };
}).filter((r) => r.text))()`;

const hexId = (id) => (/^\d{15,}$/.test(id) ? BigInt(id).toString(16) : id);

// List-row text without Gmail's relative time ("9:14 AM", "Nov 21", "11/21/26"), so the same row reads the same on
// every day.
const TIME_TOKENS = [/\b\d{1,2}:\d{2}\s?(?:[ap]\.?m\.?)?/gi, /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}(?:, \d{4})?\b/gi, /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g];
export const stableRowText = (text) => TIME_TOKENS.reduce((t, re) => t.replace(re, ' '), String(text ?? '')).replace(/\s+/g, ' ').trim();
const rowSeenKey = (row) => `${row.id || '-'}|${createHash('sha256').update(stableRowText(row.text).toLowerCase()).digest('hex').slice(0, 16)}`;

const readSeenThreads = (dataDir) => {
  const file = join(dataDir, THREADS_SEEN_FILE);
  return new Set(existsSync(file) ? readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean) : []);
};

const isoDate = (title) => {
  const t = Date.parse(String(title ?? ''));
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

// Outcome mail through the automation Chrome: the search list, then each conversation not handled before (at most
// MAIL_CAP) opened for its newest message's sender, Gmail message id and date. A row that cannot be opened keeps no
// sender, so inbox.mjs can only make it a proposal. The id is the Gmail message id, else `t-<thread id>-<message count>`,
// else a hash of the row text without its relative time, so the same mail has the same id on every run. Returns
// { mails, keys, more, fullPage }: keys mark the conversations read (written to THREADS_SEEN_FILE once inbox.mjs took
// them), more counts the unhandled conversations left for a later run, and fullPage says the list filled a Gmail page,
// so more is a lower bound.
export async function readOutcomeMail({ dataDir, port, query, date, browser = withBrowser }) {
  const seen = readSeenThreads(dataDir);
  const res = await browser(port, async (client) => {
    const { sessionId, targetId } = await openPage(client, searchUrl(query));
    let rows;
    try {
      rows = (await evaluate(client, sessionId, LIST_SCRIPT)) ?? [];
    } finally {
      await Promise.resolve(client.send('Target.closeTarget', { targetId })).catch(() => {});
    }
    const fresh = rows.map((r) => ({ ...r, id: hexId(String(r.id ?? '')) })).filter((r) => !seen.has(rowSeenKey(r)));
    const mails = [];
    for (const row of fresh.slice(0, MAIL_CAP)) {
      const url = row.id ? `${searchUrl(query)}/${row.id}` : '';
      const msg = url ? await readThread(client, url).catch(() => null) : null;
      const from = String(msg?.from ?? '');
      const id = msg?.id ? replyKey({ id: msg.id }) : row.id && msg?.count ? `t-${row.id}-${msg.count}` : replyKey({ text: stableRowText(row.text), from });
      const when = isoDate(msg?.date);
      mails.push({ id, from, subject: String(row.text).slice(0, 200), snippet: String(msg?.text || row.text).slice(0, 2000), ...(when ? { date: when } : {}) });
    }
    return { mails, keys: fresh.slice(0, MAIL_CAP).map(rowSeenKey), more: Math.max(0, fresh.length - MAIL_CAP), fullPage: rows.length >= GMAIL_PAGE || GMAIL_PAGE_SIZES.includes(rows.length) };
  });
  await appendLedger(dataDir, zeroRow({ date, step: 'gmail-read', feature: 'G3', rows: res.mails.length }));
  return res;
}

// Outcome mail read in Chrome goes through inbox.mjs, which applies lib/outcome-rules.mjs. --classify-outcomes is always
// passed: decideOutcome orders rules and the agent classifier by lever T7. The digest line carries inbox.mjs's own counts
// and names the matching conversations left unread. A mail keeps the date Gmail showed for it, else the run time.
async function readOutcomes({ paths, today, child, deps }) {
  const state = await (deps.chromeState ?? (() => liveState(paths.dataDir)))();
  if (!state?.port) return ['the automation Chrome has no recorded port; outcome mail is read on the next run'];
  const got = await (deps.readOutcomeMail ?? readOutcomeMail)({ dataDir: paths.dataDir, port: state.port, query: OUTCOME_QUERY, date: today });
  const { mails, keys = [], more = 0, fullPage = false } = got;
  const moreLine = more ? [`${fullPage ? 'at least ' : ''}${more} more matching conversation(s) not read yet; the next scheduled run reads them`] : [];
  if (!mails.length) return ['none new', ...moreLine];
  const file = join(paths.dataDir, `.autopilot-mail-${today}.json`);
  const date = new Date().toISOString();
  writeAtomic(file, `${JSON.stringify(mails.map((m) => ({ date, ...m })))}\n`);
  const text = child('inbox.mjs', ['--backend', 'connector', '--input', file, '--classify-outcomes']);
  if (keys.length) appendFileSync(join(paths.dataDir, THREADS_SEEN_FILE), `${keys.join('\n')}\n`);
  const m = INBOX_REPORT.exec(text);
  return [m ? `${m[1]} read, ${m[2]} proposal(s), ${m[3]} set` : `${mails.length} message(s) read; inbox.mjs printed no counts`, ...moreLine];
}

async function lessonsStep({ paths, today, config, deps }) {
  const actionRows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const { rows: contactRows } = await readTsv(join(paths.dataDir, 'contacts.tsv'));
  const res = await weeklyLessons({ dataDir: paths.dataDir, root: paths.root, today, agent: config.agent ?? 'claude', actionRows, contactRows, ...(deps.headless ? { headless: deps.headless } : {}) });
  return res.line ? [res.line.replace(/^outreach lessons: /, '')] : [];
}

const defaultChromeOpen = (dataDir) => async () => Boolean(await liveState(dataDir));

// A child's output lines that start with the script name, without the name; a failing child's own last line names why.
const reportLines = (text, name) => String(text).split('\n').filter((l) => l.startsWith(`${name}: `)).map((l) => l.slice(name.length + 2));
const childLines = (child, script, args, name) => {
  try {
    const lines = reportLines(child(script, args), name);
    return lines.length ? lines : ['done'];
  } catch (err) {
    const said = reportLines(err?.stdout ?? '', name);
    return said.length ? said : [`failed (${stepErrorText(err)})`];
  }
};

// The day the hourly job last ran the contact search (YYYY-MM-DD, local). The daily run starts before the LinkedIn window
// opens, so the search runs from the hourly job instead, on its first run inside the window each day.
export const CONTACT_SEARCH_DAY_FILE = '.contact-search-day';
const minutesOf = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

// Whether this hourly run searches contacts: not yet today and inside budget.mjs's LinkedIn window (local time).
export function contactSearchDue({ dataDir, local }) {
  const file = join(dataDir, CONTACT_SEARCH_DAY_FILE);
  if (existsSync(file) && readFileSync(file, 'utf8').trim() === local.date) return { due: false, reason: 'already ran today' };
  const mins = local.hour * 60 + local.minute;
  if (mins < minutesOf(CEILINGS.window_start.value) || mins >= minutesOf(CEILINGS.window_end.value)) return { due: false, reason: `outside the LinkedIn window of ${CEILINGS.window_start.value} to ${CEILINGS.window_end.value}` };
  return { due: true };
}

// The day is recorded before the child runs, so a search that fails or waits at the hourly limit is not retried every hour.
function contactSearchStep({ child, dataDir, local }) {
  writeFileSync(join(dataDir, CONTACT_SEARCH_DAY_FILE), `${local.date}\n`);
  return childLines(child, 'contact-search.mjs', ['due'], 'contact-search').slice(-1);
}

// Approved, unsent email items of outreach batches, in batch order: a logged batch.approve lists the item and no send or
// pending row spent it yet (budget.mjs approvedItem). Nothing outside a logged approval is ever returned.
export async function approvedEmails(dataDir) {
  const rows = await readActionLog(join(dataDir, 'action-log.tsv'));
  const out = [];
  for (const id of listBatches(dataDir)) {
    const b = readBatch(dataDir, id);
    if (b?.kind !== 'outreach') continue;
    (b.items ?? []).forEach((it, i) => {
      if (it.channel === 'email' && approvedItem(rows, id, i + 1)) out.push({ batchId: id, item: i + 1, listed: it });
    });
  }
  return out;
}

// Each approved email item through gmail-chrome sendEmail, whose budget.mjs checks (approval, daily limit, hygiene, the
// item's send window) and item binding run before any click. Held back while the daily scheduled run is in progress,
// checked before every item. Each send spends its item and a place in the day's email limit (gmail.pending) before the
// click, so a signed-out Gmail is checked once first, and the first failure in Chrome (code 5: sign-in page, no Send
// button, no confirmation) stops the run: the rest stay unspent for the next run instead of all failing unattended.
export async function sendApprovedEmails({ paths, today, port, deps = {} }) {
  const queue = await approvedEmails(paths.dataDir);
  if (!queue.length) return ['no approved email waiting'];
  const busyNow = () => (deps.dailyRunActive ?? dailyRunActive)(paths.dataDir);
  const busy = busyNow();
  if (busy) return [`${queue.length} approved email(s) wait: the daily scheduled run (started ${busy.started}) is in progress; they go on the next hourly run`];
  const browserDep = deps.browser ? { browser: deps.browser } : {};
  if (!(await (deps.gmailSignedIn ?? gmailSignedIn)({ port, ...browserDep }))) return [`${queue.length} approved email(s) wait: ${SIGN_IN_LINE}`];
  const notes = [];
  let sent = 0;
  for (const [i, q] of queue.entries()) {
    const held = busyNow();
    if (held) {
      notes.push(`${queue.length - i} approved email(s) wait: the daily scheduled run (started ${held.started}) began; they go on the next hourly run`);
      break;
    }
    const res = await (deps.sendEmail ?? sendEmail)({ paths, port, email: emailOf(q.batchId, q.item, q.listed), date: today, ...browserDep });
    if (res.sent) sent++;
    if (!res.sent || res.code) notes.push(`item ${q.item} of ${q.batchId} (${q.listed.company ?? '?'}): ${res.sent ? '' : 'not sent: '}${res.reason}`);
    if (!res.sent && res.code === 5) {
      if (i + 1 < queue.length) notes.push(`stopped: ${queue.length - i - 1} approved email(s) left unspent for the next run`);
      break;
    }
  }
  return [`${sent} of ${queue.length} approved email(s) sent`, ...notes];
}

// Approved applications that still wait to be submitted (finish-yourself items are the student's own).
const approvedWaitingCount = async (dataDir) => (await approvedUnsent(dataDir)).filter((it) => !it.finish).length;

// Approved applications are submitted in the hourly job only, so they go out within the hour of approval rather than
// at the next morning's run; while a daily run is in progress the hourly job leaves them to the next hour, so the two
// never drive the automation Chrome at once; the marker is read again before every item, as the email path does.
// Returns the count of items whose fill was held, for the guided footer.
async function submitHourly({ paths, today, child, deps, step, lines }) {
  const tally = { fillWaiting: 0 };
  const busyNow = () => (deps.dailyRunActive ?? dailyRunActive)(paths.dataDir);
  let busy = busyNow();
  if (!busy) await step('submit approved', () => submitApproved({ paths, today, child, tally, shouldStop: () => (busy = busyNow()) }));
  const n = await approvedWaitingCount(paths.dataDir);
  if (n) lines.push(busy ? `${n} approved item(s) wait: a daily run is in progress` : `${n} approved item(s) wait for the next hour`);
  return tally.fillWaiting;
}

/**
 * The hourly job: the reply watch (Gmail, then LinkedIn), the approved outreach emails and the approved applications.
 * deps: runner for the children, chromeOpen, chromeState, sendEmail, dailyRunActive, out. Returns { lines, footer } and
 * never rejects; footer is the guided footer, written only when an approved application's fill was held.
 */
export async function hourly({ paths, today, deps = {} }) {
  const out = deps.out ?? ((l) => console.log(l));
  const child = childRunner({ paths, today, runner: deps.runner ?? runText });
  const config = (await loadStudentConfig({ root: paths.root }).catch(() => null)) ?? {};
  const lines = [];
  const step = async (name, fn) => {
    try {
      for (const l of await fn()) lines.push(`${name}: ${l}`);
    } catch (err) {
      lines.push(`${name}: failed (${stepErrorText(err)})`);
    }
  };
  let state = null;
  let fillWaiting = 0;
  if (config.chrome_in_schedule !== 'yes') lines.push('waiting: chrome_in_schedule is not yes, so replies are not read, and approved emails and approved applications wait for a session (gmail.mjs send for the emails)');
  else {
    try {
      state = await (deps.chromeState ?? (() => liveState(paths.dataDir)))();
    } catch {
      state = null;
    }
    if (!state?.port) lines.push('waiting for Chrome: the automation Chrome was not open; replies, approved emails and approved applications wait for the next hourly run');
  }
  if (state?.port) {
    await step('reply watch', () => childLines(child, 'reply-watch.mjs', ['gmail'], 'reply-watch'));
    if (ackGiven(config.outreach?.linkedin_risk_ack)) await step('reply watch', () => childLines(child, 'reply-watch.mjs', ['linkedin'], 'reply-watch'));
    else lines.push(`reply watch: LinkedIn messages not read; ${LINKEDIN_ACK_LINE}`);
    if (ackGiven(config.outreach?.linkedin_risk_ack)) {
      const clock = createClock({ timezone: config.timezone, ...(deps.nowFn ? { nowFn: deps.nowFn } : {}) });
      const local = clock.localTime(clock.now());
      if (contactSearchDue({ dataDir: paths.dataDir, local }).due) await step('contact search', () => contactSearchStep({ child, dataDir: paths.dataDir, local }));
    }
    await step('send approved', () => sendApprovedEmails({ paths, today, port: state.port, deps }));
    fillWaiting = await submitHourly({ paths, today, child, deps, step, lines });
  }
  let footer = [];
  try {
    appendDigestLines({ dataDir: paths.dataDir, today, heading: 'Hourly', lines });
    // The fills the submit step held need the student in a session; the guided footer says so where they look. Up to 24
    // hourly runs a day can hold the same fill, so a digest that already carries the footer's first line is not given it again.
    if (fillWaiting) {
      footer = await sectionFooter({ paths, config, waiting: [], fillWaiting });
      const digestFile = join(paths.dataDir, 'digest', `student-${today}.md`);
      const has = existsSync(digestFile) && footer.length && readFileSync(digestFile, 'utf8').split('\n').includes(footer[0]);
      if (!has) appendFileSync(digestFile, `\n${footer.join('\n')}\n`);
    }
  } catch (err) {
    out(`autopilot: digest not written (${stepErrorText(err)})`);
  }
  for (const l of lines) out(`autopilot: ${l}`);
  return { lines, footer };
}

/**
 * deps: runner(cmd, args, opts) for every pack-script child, chromeOpen() -> true when the automation Chrome is up,
 * out(line) for progress, and optional readOutcomeMail, chromeState and headless. Returns { lines, waiting, footer }
 * and never rejects.
 */
export async function autopilot({ paths, today, deps = {} }) {
  const runner = deps.runner ?? runText;
  const out = deps.out ?? ((l) => console.log(l));
  const child = childRunner({ paths, today, runner });
  const config = (await loadStudentConfig({ root: paths.root }).catch(() => null)) ?? {};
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
    const waitingSet = waitingLinks(paths.dataDir, await readActionLog(join(paths.dataDir, 'action-log.tsv')));
    // The list is ranked at the daily count (so the role mix holds at that count); spares follow it, so a row already
    // waiting, kept out, held or closed at the live check gives its slot to the next one. fill-plan stops at the count.
    const ranked = JSON.parse(child('rank-queue.mjs', ['--json', '--n', String(cap), '--spares', String(cap + waitingSet.size + keptOutCount(paths.dataDir))]) || '[]');
    const fresh = ranked.filter((r) => !waitingSet.has(linkKey(r.url)));
    // A row kept out for no job text or a given-up form takes no slot: the cap is filled from the next rows, and the
    // digest names it with the guided offer.
    const kept = fresh.map((r) => ({ r, why: keptOutReason(paths.dataDir, r.url, today) })).filter((k) => k.why);
    rows = fresh.filter((r) => !kept.some((k) => k.r === r));
    const already = ranked.length - fresh.length;
    const keptLine = (r, why) => {
      if (why === NO_JOB_TEXT) return `kept out: ${r.company} (${r.url}): no job text found; ${KEPT_OUT_OFFER}`;
      if (NO_SUBMIT_REASONS.includes(why)) return finishGuide(r.company, r.url, why);
      return `finish these yourself: ${r.company} (${r.url}): ${why}; apply on the page yourself, or ${KEPT_OUT_OFFER}`;
    };
    const keptLines = kept.map(({ r, why }) => keptLine(r, why));
    return [`${Math.min(rows.length, cap)} row(s) ranked for today${rows.length > cap ? ` (${rows.length - cap} spare)` : ''}${already ? `; ${already} already waiting for your approval` : ''}${kept.length ? `; ${kept.length} kept out` : ''}`, ...keptLines];
  });
  let live = false;
  if (config.chrome_in_schedule === 'yes') {
    try {
      live = Boolean(await (deps.chromeOpen ?? defaultChromeOpen(paths.dataDir))());
    } catch {
      live = false;
    }
  }
  if (live && rows.length) await step('read forms', () => readForms({ paths, child, rows }));
  await step('prepare applications', () => prepareApplications({ paths, today, child, rows, cap }));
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
  if (live) {
    const approved = await approvedWaitingCount(paths.dataDir);
    if (approved) lines.push(`${approved} approved item(s) wait for the hourly job`);
    await step('outcome mail', () => readOutcomes({ paths, today, child, deps }));
  } else {
    waiting.push('submitting approved applications', 'reading outcome mail');
    const recheck = config.chrome_in_schedule !== 'yes' && probeUnsure(paths.dataDir) ? `; the schedule probe could not tell, so ${RECHECK_OFFER}` : '';
    lines.push(`waiting for Chrome: ${waiting.join(', ')}${config.chrome_in_schedule === 'yes' ? ' (the automation Chrome was not open)' : ' (chrome_in_schedule is no)'}${recheck}`);
  }
  if (!ackGiven(config.outreach?.linkedin_risk_ack)) lines.push(LINKEDIN_ACK_LINE);
  let footer = [];
  try {
    footer = await sectionFooter({ paths, config, waiting, fillWaiting: 0 });
    appendDigestLines({ dataDir: paths.dataDir, today, heading: 'Autopilot', lines });
    appendFileSync(join(paths.dataDir, 'digest', `student-${today}.md`), `\n${footer.join('\n')}\n`);
    await appendLedger(paths.dataDir, [zeroRow({ date: today, step: 'autopilot', feature: 'M3', rows: 1 }), zeroRow({ date: today, step: 'outcome-mail', feature: 'G3', rows: live ? 1 : 0 })]);
  } catch (err) {
    out(`autopilot: digest or ledger not written (${stepErrorText(err)})`);
  }
  return { lines, waiting, footer };
}

// The guided footer that ends the autopilot section, from the same state the digest summary takes (lib/digest.mjs).
async function sectionFooter({ paths, config, waiting, fillWaiting }) {
  const counts = waitingCounts(listBatches(paths.dataDir).map((id) => readBatch(paths.dataDir, id)));
  const approvedWaiting = waiting.length ? (await approvedUnsent(paths.dataDir)).filter((it) => !it.finish).length : 0;
  // An unset chrome_in_schedule counts as no (scheduled.mjs runsAutopilot).
  return footerLines({ waitingChrome: waiting, chromeInSchedule: config.chrome_in_schedule === 'yes' ? 'yes' : 'no', chromeProbeUnsure: probeUnsure(paths.dataDir), approvedWaiting, fillWaiting, ...counts });
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: { 'log-file': 'string', hourly: 'boolean' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
  const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
  if (flags.hourly) {
    await hourly({ paths, today }).catch((err) => console.log(`autopilot: hourly stopped (${stepErrorText(err)})`));
    return 0;
  }
  try {
    const res = await autopilot({ paths, today });
    console.log(`autopilot: ${res.lines.length} line(s) in the digest at data/digest/student-${today}.md`);
    for (const l of res.footer) console.log(l);
  } catch (err) {
    console.log(`autopilot: stopped (${stepErrorText(err)})`);
  }
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);

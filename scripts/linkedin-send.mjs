#!/usr/bin/env node
// Approved LinkedIn connection requests and messages, sent by an agent (Claude or Codex) in the student's own Chrome.
// Nothing here drives a browser: the agent clicks, and these three commands gate the click and record it, so only an
// item of a batch the student approved goes out, once, to the person it was approved for, under the budget.mjs caps,
// window, gap and hygiene rules and the LinkedIn guard (lib/shared/linkedin-send.mjs holds the pure checks, shared with
// the personal repo).
//   next     the next approved, unsent LinkedIn item whose check passes now: person, profile link and the exact text.
//   pending  before the click: the agent passes the profile page it read (--url, --page-file) and, for a connection
//            request, the pending invitation count from the sent-invitations page (--pending). The guard reads the page
//            (a CAPTCHA, checkpoint or restricted page stops every LinkedIn job), the page must be that person's profile
//            with Connect (or Message for a 1st-degree contact), and budget.mjs log linkedin.pending spends the item under
//            the action-log lock. Then it prints the steps to click.
//   done     after the click: the page the agent read again must show the send (Pending / "Invitation sent", or the
//            message text); then the send is logged and a message kept in the contact's thread file.
// Usage: linkedin-send.mjs next [--batch-id ID] [--pending N] | pending --batch-id ID --item N --url URL --page-file F
//        [--pending N] | done --batch-id ID --item N --page-file F [--url URL]   [--root R] [--data-dir D] [--today D]
// Exit codes: 0 ok, 1 sent but the log failed (log it by hand), 2 usage, 3 refused or nothing to send, 4 wait (next: the
// earliest item is not due yet), 5 the page did not confirm the send (the item stays spent: look at the profile).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detailValue, readActionLog } from '../lib/action-log.mjs';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { listBatches, readBatch } from '../lib/batch-file.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runResult } from '../lib/run.mjs';
import { splitFrame } from '../lib/shared/linkedin-guard.mjs';
import { alreadyConnected, approvedText, itemProblem, profileFor, profileProblem, profileUrl, sameProfile, sendKind, sendSteps, sentConfirmed } from '../lib/shared/linkedin-send.mjs';
import { archiveMessage } from '../lib/thread-archive.mjs';
import { readTsv } from '../lib/tsv.mjs';
import { append as appendLedger, zeroRow } from '../lib/usage-ledger.mjs';
import { approvedItem } from './budget.mjs';
import { linkedinGate, observeLinkedIn } from './linkedin-guard.mjs';
import { FOUND_FILE } from './outreach-day.mjs';

const EXIT = Object.freeze({ ok: 0, logFailed: 1, refused: 3, wait: 4, unconfirmed: 5 });
const LINKEDIN_SENDS = ['linkedin.connect', 'linkedin.message', 'linkedin.nudge'];
const SCRIPT = 'node student/scripts/linkedin-send.mjs';
const STOP_CMD = 'node student/scripts/linkedin-guard.mjs stop';

// Every saved profile link for a person: contact-search's found list (data/contacts.tsv keeps no links in the pack).
export async function savedProfiles(paths) {
  const { rows } = await readTsv(join(paths.dataDir, FOUND_FILE));
  return rows.map((r) => ({ name: r.name, company: r.company, url: r.profile_url }));
}

// Approved, unspent LinkedIn items of outreach batches, in batch and item order: [{ id, n, item, kind, skipped }].
// skipped is true for an item the profile page refused today (a linkedin.skipped row of that date): next passes over it
// so the items behind it go, and tries it again the next day (AI-2).
export async function approvedLinkedIn(paths, batchId, today = null) {
  const rows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const skippedToday = (id, n) => rows.some((r) => r.action === 'linkedin.skipped' && r.date === today && detailValue(r.detail, 'batch') === id && Number(detailValue(r.detail, 'item')) === n);
  return listBatches(paths.dataDir).filter((id) => !batchId || id === batchId).flatMap((id) => {
    const b = readBatch(paths.dataDir, id);
    return (b?.items ?? []).map((item, i) => ({ id, n: i + 1, item, kind: sendKind(item) })).filter((q) => q.kind && approvedItem(rows, q.id, q.n)).map((q) => ({ ...q, skipped: skippedToday(q.id, q.n) }));
  });
}

// budget.mjs as a child process (it prints to stdout): { code, out }.
function budget({ paths, flags, deps }, argv) {
  const runner = deps.runner ?? runResult;
  const args = [join(paths.packRoot, 'scripts', 'budget.mjs'), ...argv, '--root', paths.root, '--data-dir', paths.dataDir, ...(flags.today ? ['--today', flags.today] : [])];
  const res = runner(process.execPath, args, { cwd: paths.packRoot });
  return { code: res.code, out: `${res.stdout ?? ''}${res.stderr ?? ''}`.trim() };
}

const idArgs = (q) => ['--batch-id', q.id, '--item', String(q.n), '--target', q.item.target, '--company', q.item.company];
const noteArgs = (q) => (q.kind === 'linkedin.connect' && approvedText(q.item) ? ['--length', String(approvedText(q.item).length)] : []);
const pendingArgs = (q, flags) => (q.kind === 'linkedin.connect' && Number.isInteger(flags.pending) ? ['--pending', String(flags.pending)] : []);
const nameOf = (q) => `item ${q.n} of ${q.id} (${q.item.target} at ${q.item.company}, ${q.kind})`;
const notesOn = (config) => config?.outreach?.connect_notes === 'on';
const SENT_INVITES = 'https://www.linkedin.com/mynetwork/invitation-manager/sent/';

function readPage(file, url) {
  if (!file) throw new UsageError('needs --page-file with the page text you read in Chrome');
  if (!existsSync(file)) throw new UsageError(`no such file ${file}`);
  return splitFrame(readFileSync(file, 'utf8'), url ?? '');
}

function mustItem(paths, flags) {
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('needs --batch-id ID --item N');
  const item = readBatch(paths.dataDir, flags.batchId)?.items?.[flags.item - 1];
  if (!item) throw new UsageError(`batch ${flags.batchId} has no item ${flags.item}`);
  return { id: flags.batchId, n: flags.item, item, kind: sendKind(item) };
}

async function cmdNext(ctx) {
  const { paths, flags, config, today, say } = ctx;
  const queue = await approvedLinkedIn(paths, flags.batchId, today);
  if (!queue.length) {
    say('linkedin-send: no approved LinkedIn item is waiting');
    return EXIT.refused;
  }
  const profiles = await savedProfiles(paths);
  let waits = 0;
  let needsCount = false;
  for (const q of queue) {
    if (q.skipped) {
      say(`linkedin-send: ${nameOf(q)} skipped for today: its profile page refused it earlier today; next names it again tomorrow`);
      continue;
    }
    const problem = itemProblem(q.item, { notesOn: notesOn(config) }) ?? profileFor(q.item, profiles).problem;
    if (problem) {
      say(`linkedin-send: ${nameOf(q)} cannot go: ${problem}`);
      continue;
    }
    // A connection request is checked against the pending invitation count, which only the sent-invitations page shows.
    if (q.kind === 'linkedin.connect' && !Number.isInteger(flags.pending)) {
      // Messages behind it can still go: name the step and keep looking.
      say(`linkedin-send: ${nameOf(q)} is a connection request: read the pending count on ${SENT_INVITES}, then run ${SCRIPT} next --pending <count>`);
      needsCount = true;
      continue;
    }
    const res = budget(ctx, ['check', q.kind, ...idArgs(q), ...noteArgs(q), ...pendingArgs(q, flags)]);
    if (res.code === EXIT.wait) {
      waits++;
      say(`linkedin-send: ${nameOf(q)} waits: ${res.out.replace(/^wait: /, '')}`);
      continue;
    }
    if (res.code !== 0) {
      say(`linkedin-send: ${nameOf(q)} refused: ${res.out.replace(/^refused: /, '')}`);
      continue;
    }
    const { url } = profileFor(q.item, profiles);
    say(`linkedin-send: next is ${nameOf(q)}`);
    say(`profile: ${url}`);
    say(approvedText(q.item) ? `text (send exactly this):\n${approvedText(q.item)}` : 'text: none (a connection request with no note)');
    say(`Open the profile in Chrome, read the page, save its text to a file, then run: ${SCRIPT} pending --batch-id ${q.id} --item ${q.n} --url "<the address Chrome shows>" --page-file <file>${q.kind === 'linkedin.connect' ? ' --pending <count>' : ''}`);
    return EXIT.ok;
  }
  return waits && !needsCount ? EXIT.wait : EXIT.refused;
}

async function cmdPending(ctx) {
  const { paths, flags, config, now, today, deps, say } = ctx;
  const q = mustItem(paths, flags);
  if (!flags.url) throw new UsageError('pending needs --url with the address Chrome shows for the profile');
  const page = readPage(flags.pageFile, flags.url);
  const refuse = (why) => {
    say(`linkedin-send: ${nameOf(q)} refused: ${why}; click nothing`);
    return EXIT.refused;
  };
  // The guard reads every LinkedIn page first: a stop or sign-in page is recorded and nothing is clicked.
  const seen = await observeLinkedIn({ paths, config, page, now, today, deps });
  if (seen.mode !== 'run') return refuse(`LinkedIn showed a ${seen.verdict.state} page${seen.ping ? ` (${seen.ping})` : ''}`);
  if (seen.weeklyLimit) return refuse('LinkedIn shows its weekly invitation limit notice; a LinkedIn warning is logged and nothing more goes on LinkedIn today');
  const problem = itemProblem(q.item, { notesOn: notesOn(config) });
  if (problem) return refuse(problem);
  if (q.kind === 'linkedin.connect' && !Number.isInteger(flags.pending)) return refuse(`a connection request needs --pending with the count on ${SENT_INVITES}`);
  const gate = await linkedinGate(paths, config);
  if (!gate.ok) return refuse(gate.reason);
  const profile = profileFor(q.item, await savedProfiles(paths));
  if (profile.problem) return refuse(profile.problem);
  // A refused item is recorded, so next moves on to the items behind it instead of naming this one again (AI-2). The
  // line says the item was skipped only when the skip row was written (AI-5).
  const skip = (why) => {
    const res = budget(ctx, ['log', 'linkedin.skipped', ...idArgs(q)]);
    return refuse(res.code === 0 ? `${why}; skipped for today, so next moves on to the items behind it` : `${why}; the skip was not recorded (budget.mjs: ${res.out}), so next names this item again`);
  };
  // An address that is not the saved profile (and no redirect of a saved member-id link to this person's card) is skipped
  // for today like a card refusal, so it does not hold up the items behind it (OU-2).
  if (!sameProfile(profile.url, page, q.item.target)) return skip(`Chrome shows ${page.url}, not the saved profile ${profile.url}; if the person changed their address, save the new link with contact-search.mjs add --profile-url`);
  const url = profileUrl(page.url);
  const onPage = profileProblem(q.kind, page, q.item.target);
  if (onPage) {
    // A connection request to someone already a 1st-degree connection is closed for good, and the person is recorded as
    // connected (a linkedin.connected row, which outreach-state reads like an accept), so the next round drafts the warm
    // opener instead of the same connection request again (OU-1). It is no linkedin.accept row: no request was sent, so
    // the drafter's known facts and the pilot report must not claim one was accepted (QR1B-2). Any other refusal skips the item for the rest of today.
    if (alreadyConnected(q.kind, page, q.item.target)) {
      const closed = budget(ctx, ['log', 'linkedin.closed', ...idArgs(q)]);
      if (closed.code !== 0) return refuse(`${q.item.target} is already a 1st-degree connection, but the close was not recorded (budget.mjs: ${closed.out}), so next names this item again`);
      const accept = budget(ctx, ['log', 'linkedin.connected', '--target', q.item.target, '--company', q.item.company]);
      return refuse(`${q.item.target} is already a 1st-degree connection, so this connection request is closed and next moves on${accept.code === 0 ? '; recorded as connected, so the next round drafts a warm opener' : `; recording them as connected failed (budget.mjs: ${accept.out}), so log it by hand: node student/scripts/budget.mjs log linkedin.connected --target "${q.item.target}" --company "${q.item.company}"`}`);
    }
    return skip(onPage);
  }
  const res = budget(ctx, ['log', 'linkedin.pending', '--kind', q.kind, ...idArgs(q), ...noteArgs(q), ...pendingArgs(q, flags)]);
  if (res.code === EXIT.wait) {
    say(`linkedin-send: ${nameOf(q)} waits: ${res.out.replace(/^wait: /, '')}; click nothing yet`);
    return EXIT.wait;
  }
  if (res.code !== 0) return refuse(`budget.mjs: ${res.out.replace(/^refused: /, '')}`);
  say(`linkedin-send: ${nameOf(q)} may go now; the item is spent, so do it once:`);
  const doneCmd = `${SCRIPT} done --batch-id ${q.id} --item ${q.n}`;
  for (const line of sendSteps({ kind: q.kind, url, name: q.item.target, text: approvedText(q.item), stopCmd: STOP_CMD, doneCmd })) say(line);
  return EXIT.ok;
}

async function cmdDone(ctx) {
  const { paths, flags, config, now, today, deps, say } = ctx;
  const q = mustItem(paths, flags);
  const rows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const mine = (r) => detailValue(r.detail, 'batch') === q.id && Number(detailValue(r.detail, 'item')) === q.n;
  const pending = rows.find((r) => r.action === 'linkedin.pending' && mine(r));
  if (!pending) {
    say(`linkedin-send: ${nameOf(q)} has no linkedin.pending row; run pending before the click`);
    return EXIT.refused;
  }
  if (rows.some((r) => LINKEDIN_SENDS.includes(r.action) && mine(r))) {
    say(`linkedin-send: ${nameOf(q)} is already logged as sent`);
    return EXIT.ok;
  }
  const kind = detailValue(pending.detail, 'kind');
  const page = readPage(flags.pageFile, flags.url);
  const seen = await observeLinkedIn({ paths, config, page, now, today, deps });
  const text = approvedText(q.item);
  if (seen.mode !== 'run' || !sentConfirmed(kind, page, q.item.target, text)) {
    if (seen.mode !== 'run') {
      // A guard stop after the click: the send may or may not have gone out, and nothing on LinkedIn may be touched now.
      say(`linkedin-send: ${nameOf(q)} not confirmed: LinkedIn showed a ${seen.verdict.state} page, recorded as a stop. Touch nothing on LinkedIn; tell the student to resolve the check in Chrome and run node student/scripts/linkedin-guard.mjs clear. The item stays spent and counts as sent.`);
      return EXIT.unconfirmed;
    }
    const why = kind === 'linkedin.connect' ? 'the page shows no Pending invitation' : 'the page does not show the message text';
    say(`linkedin-send: ${nameOf(q)} not confirmed: ${why}. The item stays spent and counts as sent; look at ${q.item.target}'s profile: if it went out, read the page again and rerun done, otherwise leave it.`);
    return EXIT.unconfirmed;
  }
  // budget.mjs wants every LinkedIn send log to carry the approval it went out under; the batch item number is that.
  const res = budget(ctx, ['log', kind, ...idArgs(q), ...noteArgs({ ...q, kind }), '--approval', `send ${q.n}`]);
  if (kind !== 'linkedin.connect') archiveMessage(paths.dataDir, { name: q.item.target, company: q.item.company, direction: 'sent', channel: 'linkedin', text });
  await appendLedger(paths.dataDir, zeroRow({ date: today, step: 'linkedin-send', feature: 'M7', rows: 1, source: 'session' }));
  if (res.code !== 0) {
    const cmd = [`node student/scripts/budget.mjs log ${kind}`, ...[...idArgs(q), ...noteArgs({ ...q, kind }), '--approval', `send ${q.n}`].map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(' ');
    say(`linkedin-send: ${nameOf(q)} went out but was not logged: ${res.out}; log it by hand: ${cmd}`);
    return EXIT.logFailed;
  }
  say(`linkedin-send: ${nameOf(q)} sent and logged`);
  return EXIT.ok;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, flags } = parseArgs(argv, { commands: ['next', 'pending', 'done'], flags: { 'batch-id': 'string', item: 'int', url: 'string', 'page-file': 'string', pending: 'int' } });
  if (!command) throw new UsageError('use one of next, pending, done');
  // Nothing sends unattended: the scheduled run (scheduled.mjs sets CAREER_OPS_SCHEDULED=1) never logs a pending or sent row.
  if (command !== 'next' && (deps.env ?? process.env).CAREER_OPS_SCHEDULED === '1') {
    (deps.say ?? ((l) => console.log(l)))(`linkedin-send: refused: linkedin-send.mjs ${command} never runs inside a scheduled run (CAREER_OPS_SCHEDULED=1); sends happen in your own session (batch ${flags.batchId ?? '?'} item ${flags.item ?? '?'}); click nothing`);
    return EXIT.refused;
  }
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = deps.config ?? (await loadStudentConfig({ root: paths.root })) ?? {};
  const clock = createClock({ today: flags.today, timezone: config.timezone, ...(deps.nowFn ? { nowFn: deps.nowFn } : {}) });
  const ctx = { paths, flags, config, now: clock.now(), today: clock.today(), deps, say: deps.say ?? ((l) => console.log(l)) };
  return { next: cmdNext, pending: cmdPending, done: cmdDone }[command](ctx);
}

if (isMain(import.meta.url)) await runCli(() => main());

#!/usr/bin/env node
// Approved emails (outreach, a contact's one follow-up, an application's one follow-up), sent by an agent (Claude or
// Codex) in Gmail in the student's own Chrome. Nothing here drives a browser: the agent clicks Send, and these three
// commands gate the click and record it, so only an email item of a batch the student approved goes out, once, to the
// address, with the subject and the text it was approved with, under the budget.mjs caps and hygiene rules
// (lib/shared/mail-send.mjs holds the pure checks, shared with the personal repo).
//   next     the next approved, unsent email item whose checks pass now: recipient, subject, text.
//   pending  before the click: the agent passes the Gmail page it read (--url, --page-file); a sign-in page stops. The
//            budget checks (gmail.send, and apply.followup for an application follow-up) run, and budget.mjs log
//            gmail.pending spends the item under the action-log lock. Then it prints the steps to click.
//   done     after the click: the Sent folder page the agent read must show the subject and the recipient; then the send
//            is logged and the email kept in the contact's thread file.
// next and pending refuse every email while one spent today has no confirmed send (unconfirmedMail), so sending stops at
// the first failure.
// Usage: mail-send.mjs next [--batch-id ID] | pending --batch-id ID --item N --url URL --page-file F
//        | done --batch-id ID --item N --url URL --page-file F   [--root R] [--data-dir D] [--today D]
// Exit codes: 0 ok, 1 sent but a log failed (log it by hand), 2 usage, 3 refused or nothing to send, 4 wait, 5 the page
// did not confirm the send (the item stays spent: look in the Sent folder).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detailValue, readActionLog } from '../lib/action-log.mjs';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { listBatches, readBatch } from '../lib/batch-file.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runResult } from '../lib/run.mjs';
import { approvedMail, mailProblem, mailSent, mailSteps, pageProblem, unconfirmedMail } from '../lib/shared/mail-send.mjs';
import { archiveMessage } from '../lib/thread-archive.mjs';
import { append as appendLedger, zeroRow } from '../lib/usage-ledger.mjs';
import { approvedItem } from './budget.mjs';

const EXIT = Object.freeze({ ok: 0, logFailed: 1, refused: 3, wait: 4, unconfirmed: 5 });
const SCRIPT = 'node student/scripts/mail-send.mjs';
const BUDGET = 'node student/scripts/budget.mjs';

// Approved, unspent email items of every batch, in batch and item order: [{ id, n, item }].
export async function approvedEmails(paths, batchId) {
  const rows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  return listBatches(paths.dataDir).filter((id) => !batchId || id === batchId).flatMap((id) => {
    const b = readBatch(paths.dataDir, id);
    return (b?.items ?? []).map((item, i) => ({ id, n: i + 1, item })).filter((q) => q.item?.channel === 'email' && approvedItem(rows, q.id, q.n));
  });
}

// The email one approved item spends: the item's own target and company; an application follow-up names its application,
// and a contact's one follow-up is a nudge.
export function emailOf(batchId, item, listed) {
  const base = { batchId, item, target: listed?.target ?? '', company: listed?.company ?? '' };
  if (listed?.action === 'application-follow-up') return { ...base, followup: { target: base.target, company: base.company } };
  return listed?.action === 'follow-up' ? { ...base, nudge: true } : base;
}

// The budget.mjs actions one email spends, each with its flags: gmail.send keyed by the contact (the address in
// --email), or by the application with --followup, which also needs apply.followup for the same item.
function checksFor(q) {
  const email = emailOf(q.id, q.n, q.item);
  const who = email.followup ?? { target: email.target, company: email.company };
  const ids = ['--batch-id', q.id, '--item', String(q.n), '--target', who.target, ...(who.company ? ['--company', who.company] : [])];
  const send = ['gmail.send', [...ids, '--email', approvedMail(q.item).to, ...(email.followup ? ['--followup'] : email.nudge ? ['--nudge'] : [])]];
  return { send, all: [send, ...(email.followup ? [['apply.followup', ids]] : [])] };
}

// budget.mjs as a child process (it prints to stdout): { code, out }.
function budget({ paths, flags, deps }, argv) {
  const runner = deps.runner ?? runResult;
  const args = [join(paths.packRoot, 'scripts', 'budget.mjs'), ...argv, '--root', paths.root, '--data-dir', paths.dataDir, ...(flags.today ? ['--today', flags.today] : [])];
  const res = runner(process.execPath, args, { cwd: paths.packRoot });
  return { code: res.code, out: `${res.stdout ?? ''}${res.stderr ?? ''}`.trim() };
}

const nameOf = (q) => `item ${q.n} of ${q.id} (email to ${q.item.target}${q.item.company ? ` at ${q.item.company}` : ''})`;
const quote = (a) => (/\s/.test(a) ? `"${a}"` : a);

function readPage(flags) {
  if (!flags.pageFile) throw new UsageError('needs --page-file with the page text you read in Chrome');
  if (!flags.url) throw new UsageError('needs --url with the address Chrome shows');
  if (!existsSync(flags.pageFile)) throw new UsageError(`no such file ${flags.pageFile}`);
  return { url: flags.url, text: readFileSync(flags.pageFile, 'utf8') };
}

function mustItem(paths, flags) {
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('needs --batch-id ID --item N');
  const item = readBatch(paths.dataDir, flags.batchId)?.items?.[flags.item - 1];
  if (!item) throw new UsageError(`batch ${flags.batchId} has no item ${flags.item}`);
  return { id: flags.batchId, n: flags.item, item };
}

// The refusal line while an email spent today is still unconfirmed (unconfirmedMail), else null.
async function stoppedAt(paths, today) {
  const open = unconfirmedMail(await readActionLog(join(paths.dataDir, 'action-log.tsv')), today);
  if (!open) return null;
  return `item ${open.item} of ${open.batch} was spent today but its send is not confirmed. Sending stops here: look in the Sent folder; if it went out, read that page and run ${SCRIPT} done --batch-id ${open.batch} --item ${open.item}, otherwise tell the student (Gmail may be on the wrong account or the compose window may not fill). The other emails wait until it is confirmed or until tomorrow.`;
}

async function cmdNext(ctx) {
  const { paths, flags, say } = ctx;
  const stopped = await stoppedAt(paths, ctx.today);
  if (stopped) {
    say(`mail-send: ${stopped}`);
    return EXIT.refused;
  }
  const queue = await approvedEmails(paths, flags.batchId);
  if (!queue.length) {
    say('mail-send: no approved email item is waiting');
    return EXIT.refused;
  }
  let waits = 0;
  for (const q of queue) {
    const problem = mailProblem(q.item);
    if (problem) {
      say(`mail-send: ${nameOf(q)} cannot go: ${problem}`);
      continue;
    }
    const res = checksFor(q).all.map(([action, args]) => budget(ctx, ['check', action, ...args])).find((r) => r.code !== 0);
    if (res?.code === EXIT.wait) {
      waits++;
      say(`mail-send: ${nameOf(q)} waits: ${res.out.replace(/^wait: /, '')}`);
      continue;
    }
    if (res) {
      say(`mail-send: ${nameOf(q)} refused: ${res.out.replace(/^refused: /, '')}`);
      continue;
    }
    const mail = approvedMail(q.item);
    say(`mail-send: next is ${nameOf(q)}`);
    say(`to: ${mail.to}`);
    say(`subject: ${mail.subject}`);
    say(`text (send exactly this):\n${mail.body}`);
    say(`Open Gmail in Chrome, read the page, save its text to a file, then run: ${SCRIPT} pending --batch-id ${q.id} --item ${q.n} --url "<the address Chrome shows>" --page-file <file>`);
    return EXIT.ok;
  }
  return waits ? EXIT.wait : EXIT.refused;
}

async function cmdPending(ctx) {
  const { paths, flags, say } = ctx;
  const q = mustItem(paths, flags);
  const page = readPage(flags);
  const refuse = (why) => {
    say(`mail-send: ${nameOf(q)} refused: ${why}; click nothing`);
    return EXIT.refused;
  };
  const stopped = await stoppedAt(paths, ctx.today);
  if (stopped) return refuse(stopped);
  const problem = mailProblem(q.item) ?? pageProblem(page);
  if (problem) return refuse(problem);
  const checks = checksFor(q);
  for (const [action, args] of checks.all) {
    const res = budget(ctx, ['check', action, ...args]);
    if (res.code !== 0) return res.code === EXIT.wait ? (say(`mail-send: ${nameOf(q)} waits: ${res.out}; click nothing yet`), EXIT.wait) : refuse(`budget.mjs: ${res.out.replace(/^refused: /, '')}`);
  }
  // Every check runs first (the item's send window, its target and the caps), then gmail.pending re-checks the caps and
  // hygiene on the fresh rows under the lock and spends the item.
  const res = budget(ctx, ['log', 'gmail.pending', ...checks.send[1]]);
  if (res.code === EXIT.wait) {
    say(`mail-send: ${nameOf(q)} waits: ${res.out.replace(/^wait: /, '')}; click nothing yet`);
    return EXIT.wait;
  }
  if (res.code !== 0) return refuse(`budget.mjs: ${res.out.replace(/^refused: /, '')}`);
  say(`mail-send: ${nameOf(q)} may go now; the item is spent, so send it once:`);
  for (const line of mailSteps({ mail: approvedMail(q.item), name: q.item.target, doneCmd: `${SCRIPT} done --batch-id ${q.id} --item ${q.n}` })) say(line);
  return EXIT.ok;
}

async function cmdDone(ctx) {
  const { paths, flags, today, say } = ctx;
  const q = mustItem(paths, flags);
  const rows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const mine = (r) => detailValue(r.detail, 'batch') === q.id && Number(detailValue(r.detail, 'item')) === q.n;
  if (!rows.some((r) => r.action === 'gmail.pending' && mine(r))) {
    say(`mail-send: ${nameOf(q)} has no gmail.pending row; run pending before the click`);
    return EXIT.refused;
  }
  if (rows.some((r) => r.action === 'gmail.send' && mine(r))) {
    say(`mail-send: ${nameOf(q)} is already logged as sent`);
    return EXIT.ok;
  }
  const mail = approvedMail(q.item);
  const page = readPage(flags);
  if (!mailSent(page, mail, q.item.target)) {
    say(`mail-send: ${nameOf(q)} not confirmed: the page does not show "${mail.subject}" to ${mail.to} in Gmail. The item stays spent and counts as sent; look in the Sent folder: if it went out, read that page again and rerun done, otherwise leave it.`);
    return EXIT.unconfirmed;
  }
  const failed = [];
  for (const [action, args] of checksFor(q).all) {
    const res = budget(ctx, ['log', action, ...args]);
    if (res.code !== 0) failed.push(`${action}: ${res.out}; log it by hand: ${[`${BUDGET} log ${action}`, ...args.map(quote)].join(' ')}`);
  }
  if (q.item.target && q.item.company) archiveMessage(paths.dataDir, { name: q.item.target, company: q.item.company, direction: 'sent', channel: 'email', text: `Subject: ${mail.subject}\n\n${mail.body}` });
  await appendLedger(paths.dataDir, zeroRow({ date: today, step: 'mail-send', feature: q.item.action === 'application-follow-up' ? 'G6' : 'M7', rows: 1, source: 'session' }));
  if (failed.length) {
    say(`mail-send: ${nameOf(q)} went out but was not logged: ${failed.join(' | ')}`);
    return EXIT.logFailed;
  }
  say(`mail-send: ${nameOf(q)} sent and logged`);
  return EXIT.ok;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, flags } = parseArgs(argv, { commands: ['next', 'pending', 'done'], flags: { 'batch-id': 'string', item: 'int', url: 'string', 'page-file': 'string' } });
  if (!command) throw new UsageError('use one of next, pending, done');
  // Nothing sends unattended: the scheduled run (scheduled.mjs sets CAREER_OPS_SCHEDULED=1) never logs a pending or sent row.
  if (command !== 'next' && (deps.env ?? process.env).CAREER_OPS_SCHEDULED === '1') {
    (deps.say ?? ((l) => console.log(l)))(`mail-send: refused: mail-send.mjs ${command} never runs inside a scheduled run (CAREER_OPS_SCHEDULED=1); sends happen in your own session (batch ${flags.batchId ?? '?'} item ${flags.item ?? '?'}); click nothing`);
    return EXIT.refused;
  }
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = deps.config ?? (await loadStudentConfig({ root: paths.root })) ?? {};
  const clock = createClock({ today: flags.today, timezone: config.timezone, ...(deps.nowFn ? { nowFn: deps.nowFn } : {}) });
  const ctx = { paths, flags, config, now: clock.now(), today: clock.today(), deps, say: deps.say ?? ((l) => console.log(l)) };
  return { next: cmdNext, pending: cmdPending, done: cmdDone }[command](ctx);
}

if (isMain(import.meta.url)) await runCli(() => main());

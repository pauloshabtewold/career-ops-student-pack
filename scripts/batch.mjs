#!/usr/bin/env node
// The student's one-page batches: list them, show one, record an outreach approval in their own words, and see what went
// out. approve parses the reply ("send all", "all except 3, 7", "send 1,3") and logs it through budget.mjs log
// batch.approve, which every outreach send checks before it acts. An application batch needs no approval: each form is
// filled in a session, and the student's own "submit" after its summary is the one gate (apply-gate.mjs), so approve
// refuses an apply batch with one line and logs nothing.
// withdraw takes one outreach item back before it is sent ("don't send this one"): budget.mjs log outreach.withdrawn,
// which every send path reads, so linkedin-send.mjs and mail-send.mjs never offer it again. An application item is
// given up with apply-gate.mjs drop instead.
// Usage: batch.mjs list | show <id> | approve <outreach-id> "<words>" | withdraw <outreach-id> <item> | status [<id>]
//        [--root R] [--data-dir D] [--today D]
// status without an id shows every batch.
// Exit codes follow the pack convention: 0 ok, 2 usage (including no such batch), 3 refused, 4 wait and 5 needs the user
// (a reply the grammar cannot read, so the student is asked again); budget.mjs 3, 4 and 5 pass through unchanged.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { ApprovalError, parse } from '../lib/approval-grammar.mjs';
import { approvable, listBatches, readBatch, renderBatch, updateBatch } from '../lib/batch-file.mjs';
import { createClock } from '../lib/clock.mjs';
import { readActionLog, detailValue } from '../lib/action-log.mjs';
import { guidedFooter } from '../lib/next-step.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runResult } from '../lib/run.mjs';
import { releasedPending } from './budget.mjs';
import { append, zeroRow } from '../lib/usage-ledger.mjs';

const SEND_ACTIONS = new Set(['apply.submit', 'apply.easy_apply', 'linkedin.connect', 'linkedin.message', 'linkedin.nudge', 'gmail.send', 'apply.followup']);

const NEEDS_USER = 5;
const REFUSED = 3;
export const APPLY_NO_APPROVAL = 'applications need no batch approval: each is filled in a session and goes only after you say submit at its summary; nothing was logged';
const PASS_THROUGH = new Set([3, 4, 5]);

// An unknown batch id is a usage error: the id came from the student or the agent, not from a refusal.
function mustRead(dataDir, id) {
  const batch = id ? readBatch(dataDir, id) : null;
  if (!batch) throw new UsageError(`no batch ${id ?? '(none given)'}`);
  return batch;
}

// Records batch.approve for the approved items through budget.mjs log.
export function logApproval({ paths, id, items, words, runner = runResult }) {
  const args = [join(paths.packRoot, 'scripts', 'budget.mjs'), 'log', 'batch.approve', '--batch-id', id, '--items', items.join(','), '--approval', words, '--root', paths.root, '--data-dir', paths.dataDir];
  return runner(process.execPath, args, { cwd: paths.root });
}

// The footer after an outreach approval: the approval is the send decision, so it says what happens now and asks nothing
// more; Type is only a way to check on it.
export function afterApproval(batch, id, items) {
  return {
    step: `I'm sending items ${items.join(', ')} of ${id} now; nothing else goes out`,
    prompt: `show the status of ${id}`,
    why: `you approved them, so I go ahead without asking again; each is checked by budget.mjs first, and batch.mjs status ${id} shows what went out.`,
  };
}

async function cmdApprove({ paths, positionals, say, today, runner }) {
  const [id, words] = positionals;
  if (!id || !words) throw new UsageError('usage: batch.mjs approve <id> "<your words>"');
  const batch = mustRead(paths.dataDir, id);
  if (batch.kind === 'apply') {
    say(`batch: ${id}: ${APPLY_NO_APPROVAL}`);
    return REFUSED;
  }
  if (!approvable(batch).length) {
    say(`batch: ${id} has nothing to approve; nothing was logged`);
    return 0;
  }
  let res;
  try {
    res = parse(words, batch.items.length);
  } catch (err) {
    if (!(err instanceof ApprovalError)) throw err;
    res = { error: err.message };
  }
  if (res.error) {
    say(`batch: ${res.error}`);
    for (const line of guidedFooter({ step: `say again which items of ${id} to approve`, prompt: 'send all, or all except 3', why: 'I could not read that reply, and nothing goes out without an approval I can read.' })) say(line);
    return NEEDS_USER;
  }
  const logged = logApproval({ paths, id, items: res.items, words, runner });
  if (logged.code !== 0) {
    say(`batch: budget.mjs refused the approval: ${(logged.stdout || logged.stderr).trim()}`);
    return PASS_THROUGH.has(logged.code) ? logged.code : 1;
  }
  // A later approval adds items: every logged approval stays spendable in budget.mjs, so the page keeps them all.
  updateBatch(paths.dataDir, id, (b) => ({ ...b, approved: { items: [...new Set([...(b.approved?.items ?? []), ...res.items])].sort((x, y) => x - y), words } }));
  await append(paths.dataDir, zeroRow({ date: today, step: 'batch-approve', feature: 'H3', rows: res.items.length, source: 'session' }));
  say(`batch: approved items ${res.items.join(', ')} of ${id}`);
  // LinkedIn and email items are clicked by the agent in the student's own Chrome, gated by linkedin-send.mjs and mail-send.mjs.
  if (res.items.some((n) => batch.items[n - 1]?.channel === 'linkedin')) say('batch: the approved LinkedIn items go out in your Chrome: node student/scripts/linkedin-send.mjs next (steps: modes/outreach.md, Sending)');
  if (res.items.some((n) => batch.items[n - 1]?.channel === 'email')) say('batch: the approved emails go out in Gmail in your Chrome: node student/scripts/mail-send.mjs next (steps: modes/outreach.md, Gmail path)');
  for (const line of guidedFooter(afterApproval(batch, id, res.items))) say(line);
  return 0;
}

// Takes one outreach item back before it goes out, approved or not, through budget.mjs log outreach.withdrawn (r8 AI-3).
// Refused for an application batch (apply-gate.mjs drop gives an application up), and by budget.mjs for an item already
// sent or with a send click not yet confirmed.
export function cmdWithdraw({ paths, positionals, say, runner = runResult }) {
  const [id, n] = positionals;
  const item = Number(n);
  if (!id || !Number.isInteger(item) || item < 1) throw new UsageError('usage: batch.mjs withdraw <id> <item>');
  const batch = mustRead(paths.dataDir, id);
  if (batch.kind === 'apply') {
    say(`batch: ${id} is an application batch: give an application up with node student/scripts/apply-gate.mjs drop --batch-id ${id} --item ${item} --reason '<why>'; nothing was logged`);
    return REFUSED;
  }
  const entry = batch.items[item - 1];
  if (!entry) throw new UsageError(`no item ${item} in batch ${id}`);
  const args = [join(paths.packRoot, 'scripts', 'budget.mjs'), 'log', 'outreach.withdrawn', '--batch-id', id, '--item', String(item), '--target', String(entry.target ?? entry.link ?? ''), '--company', String(entry.company ?? ''), '--root', paths.root, '--data-dir', paths.dataDir];
  const res = runner(process.execPath, args, { cwd: paths.root });
  if (res.code !== 0) {
    say(`batch: item ${item} of ${id} was not withdrawn: ${(res.stdout || res.stderr || '').trim().split('\n')[0]}`);
    return PASS_THROUGH.has(res.code) ? res.code : 1;
  }
  say(`batch: item ${item} of ${id} (${entry.company ?? '?'}) is withdrawn: it is never sent; linkedin-send.mjs and mail-send.mjs pass over it`);
  return 0;
}

// One batch's items with their send state (submitted for applications, sent for outreach), then its finish-these-yourself
// jobs with their direct links and reasons. An apply.pending, gmail.pending or linkedin.pending row with no send row is a
// click the page never confirmed: the application, email or LinkedIn send may or may not have gone out. An application
// item has no approval state: it is filled and waits for the student's submit (its summary was shown), waits to be
// filled in a session, is blocked (the site refused the click; the student clicks or comes back to it), or was dropped
// (apply-gate.mjs drop), after a block or before any fill.
function sayBatchStatus(batch, id, rows, say, dataDir) {
  const mine = rows.filter((r) => detailValue(r.detail, 'batch') === id);
  const itemsWith = (pred) => new Set(mine.filter(pred).map((r) => Number(detailValue(r.detail, 'item'))));
  const sent = itemsWith((r) => SEND_ACTIONS.has(r.action));
  const released = releasedPending(mine);
  const pending = itemsWith((r) => ['apply.pending', 'gmail.pending', 'linkedin.pending'].includes(r.action) && !released.has(r));
  const blocked = itemsWith((r) => r.action === 'apply.blocked');
  const dropped = itemsWith((r) => r.action === 'apply.dropped');
  const withdrawn = itemsWith((r) => r.action === 'outreach.withdrawn');
  const apply = batch.kind === 'apply';
  const done = apply ? 'submitted' : 'sent';
  const approved = new Set(batch.approved?.items ?? []);
  const finishReason = new Map((batch.finishYourself ?? []).map((f) => [f.link, f.reason]));
  const waiting = (n) => {
    if (!apply) return withdrawn.has(n) ? 'withdrawn (not sent)' : approved.has(n) ? 'approved, waiting' : batch.approved ? 'not approved' : 'waiting for approval';
    if (dropped.has(n)) return blocked.has(n) ? 'blocked, then dropped (not applying)' : 'dropped (not applying)';
    if (blocked.has(n)) return 'blocked, user clicks or comes back';
    return existsSync(join(dataDir, 'fill-plans', id, `${n}.shown.json`)) ? 'filled, waiting for submit' : 'to fill in a session';
  };
  batch.items.forEach((it, i) => {
    const n = i + 1;
    const finish = finishReason.has(it.link) ? `on finish these yourself${finishReason.get(it.link) ? `: ${finishReason.get(it.link)}` : ''}` : null;
    const state = sent.has(n) ? done : pending.has(n) ? `clicked, not confirmed: check ${it.link || (it.channel === 'linkedin' ? `${it.target}'s profile` : 'the Sent folder')}` : finish ?? waiting(n);
    say(`${n}. ${it.company} | ${it.role} | ${state}`);
  });
  const finish = batch.finishYourself ?? [];
  if (finish.length) {
    say('Finish these yourself:');
    for (const f of finish) say(`  ${f.company} | ${f.role} | ${f.link}${f.reason ? ` (${f.reason})` : ''}`);
  }
}

async function cmdStatus({ paths, positionals, say }) {
  const rows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const id = positionals[0];
  if (id) {
    sayBatchStatus(mustRead(paths.dataDir, id), id, rows, say, paths.dataDir);
    return 0;
  }
  const ids = listBatches(paths.dataDir);
  if (!ids.length) say('batch: no batches yet');
  for (const each of ids) {
    say(`${each}:`);
    sayBatchStatus(readBatch(paths.dataDir, each), each, rows, say, paths.dataDir);
  }
  return 0;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, positionals, flags } = parseArgs(argv, { commands: ['list', 'show', 'approve', 'withdraw', 'status'] });
  // Nothing approves unattended: the scheduled run (scheduled.mjs sets CAREER_OPS_SCHEDULED=1) never records an approval.
  if (command === 'approve' && (deps.env ?? process.env).CAREER_OPS_SCHEDULED === '1') {
    (deps.say ?? ((l) => console.log(l)))(`batch: refused: batch.mjs approve never runs inside a scheduled run (CAREER_OPS_SCHEDULED=1); approvals and sends happen in your own session (batch ${positionals[0] ?? '?'}); nothing was approved`);
    return 3;
  }
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const say = deps.say ?? ((l) => console.log(l));
  const today = createClock({ today: flags.today }).today();
  const env = { paths, positionals, say, today, runner: deps.runner };
  if (command === 'list') {
    const ids = listBatches(paths.dataDir);
    for (const id of ids) {
      const b = readBatch(paths.dataDir, id);
      const state = b.kind === 'apply' ? (approvable(b).length ? 'to fill in a session, each submitted after you say submit' : 'nothing to fill') : b.approved ? `approved ${b.approved.items.join(',')}` : approvable(b).length ? 'waiting for approval' : 'nothing to approve';
      say(`${id}: ${b.items.length} item(s), ${state}`);
    }
    if (!ids.length) say('batch: no batches yet');
    return 0;
  }
  if (command === 'show') {
    say(renderBatch(mustRead(paths.dataDir, positionals[0])));
    return 0;
  }
  if (command === 'withdraw') return cmdWithdraw(env);
  return command === 'approve' ? cmdApprove(env) : cmdStatus(env);
}

if (isMain(import.meta.url)) await runCli(() => main());

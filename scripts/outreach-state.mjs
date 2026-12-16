#!/usr/bin/env node
// Prints where outreach stands with no model call: the stage-driven next action per contact (due), the contacts whose
// reply waits for an answer (replies), and the weekly sent count (weekly). archive appends one message to the contact's
// thread file in data/threads/ (a LinkedIn message after it is sent and logged, or a reply read through Claude in Chrome).
// followups lists the application follow-ups due with the address each goes to, or "needs an address" with the words
// that give one ("my follow-ups" in a session runs it). A company matches its open postings however its name is written ('Acme, Inc.' = 'Acme').
// Usage: outreach-state.mjs due|replies|weekly|followups [--json] [--root R] [--data-dir D] [--today YYYY-MM-DD]
//        outreach-state.mjs archive --target NAME --company C --direction sent|received [--channel linkedin|email] --text-file F
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, parseArgs, runCli, UsageError } from '../lib/args.mjs';
import { readActionLog } from '../lib/action-log.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { companyKey } from '../lib/company-key.mjs';
import { readStyles } from '../lib/outreach-lessons.mjs';
import { INVITE_RELEASE_DAYS, contactRecords, followupsDue, sourcedFollowupAddress, lastChannel, lower, nextAction, oneActivePerCompany, releaseDaysOf, staleInvites, weeklySentBy, withPendingSends } from '../lib/outreach-state.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { parsePipeline, sectionRows } from '../lib/pipeline-md.mjs';
import { archiveMessage } from '../lib/thread-archive.mjs';
// A cycle (outreach-drafts reads outreachState); each side reads the other only inside functions.
import { followupAddress, sourcedAddressInputs } from './outreach-drafts.mjs';
import { parseTsv } from '../lib/tsv.mjs';
import { OUTREACH_STYLES } from '../lib/shared/outreach-text.mjs';
import { parseTracker } from '../lib/shared/job-filters.mjs';
import { appliedOpenPostings } from '../lib/shared/outreach-plan.mjs';

const readIf = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');

// Builds contact records from contacts.tsv joined with action-log.tsv (both through contactRecords, the helper budget.mjs
// uses, so a contact known only from a logged linkedin.connect holds its company too) and returns the due actions (at
// most one opener per company, none while another contact there is active), the application follow-ups due and the
// weekly sent counts. A contact follow-up carries the channel (and address) of the contact's last message. Each due entry
// carries the contact's conversation style ('' when none), and a styled contact's referral bar is its style's.
// styles (readStyles of the data folder by default) lets a test pass the ledger. releaseDays is
// outreach.invite_release_days (releaseDaysOf); a caller holding the config passes it.
export async function outreachState(dataDir, now, { styles = readStyles(dataDir), releaseDays = INVITE_RELEASE_DAYS } = {}) {
  // A Date or epoch milliseconds.
  const nowMs = Number(now);
  // An unconfirmed gmail.pending counts as its email, so a contact with a pending first email gets no second opener.
  const actions = withPendingSends(await readActionLog(join(dataDir, 'action-log.tsv')));
  const contacts = contactRecords(parseTsv(readIf(join(dataDir, 'contacts.tsv'))).rows, actions);
  // Open postings: the Pending rows, plus applied postings still open (appliedOpenPostings), so a referral ask that
  // becomes ready after the application left Pending can still name the job.
  const pending = sectionRows(parsePipeline(readIf(join(dataDir, 'pipeline.md')) || '# Pipeline\n'), 'Pending');
  const applied = appliedOpen(dataDir, nowMs).map((row) => ({ row }));
  const openPostings = new Set([...pending, ...applied].flatMap(({ row }) => [lower(row.company), companyKey(String(row.company ?? ''))]).filter(Boolean));
  const styleOf = (c) => styles.get(`${lower(c.name)}|${lower(c.company)}`)?.style ?? '';
  const all = contacts
    .map((c) => ({ name: c.name, company: c.company, style: styleOf(c), ...nextAction(c, { nowMs, openPostings, referralAfter: OUTREACH_STYLES[styleOf(c)]?.referralAfter }) }))
    .filter((d) => !['stop', 'wait'].includes(d.action))
    // A follow-up and a referral ask go out on the channel of the contact's last message (lib/outreach-state.mjs lastChannel).
    .map((d) => (d.action === 'follow-up' || d.action === 'referral-ask' ? { ...d, ...lastChannel(actions, d.name, d.company) } : d));
  return { due: oneActivePerCompany(all, contacts, nowMs, { releaseDays }), followups: followupsDue(actions, nowMs), weekly: weeklySentBy(actions, nowMs), pendingInvites: staleInvites(contacts, nowMs).length };
}

/** appliedOpen(dataDir, nowMs) -> the data/applications.md rows a referral ask may still name (appliedOpenPostings). */
export const appliedOpen = (dataDir, nowMs) => appliedOpenPostings(parseTracker(readIf(join(dataDir, 'applications.md'))), { today: new Date(Number(nowMs)).toISOString().slice(0, 10) });

function archive(paths, flags) {
  if (!flags.target || !flags.company || !flags.direction || !flags.textFile) throw new UsageError('archive needs --target, --company, --direction sent|received and --text-file');
  if (!existsSync(flags.textFile)) throw new UsageError(`--text-file ${flags.textFile} does not exist`);
  const file = archiveMessage(paths.dataDir, { name: flags.target, company: flags.company, direction: flags.direction, channel: flags.channel ?? 'linkedin', text: readFileSync(flags.textFile, 'utf8') });
  console.log(`archived to ${file}`);
  return 0;
}

// The words that give a follow-up its address, as outreach-drafts reads them.
export const addressPrompt = (company) => `follow up with ${company} at <email>`;

// One line per application follow-up due: the address it goes to, or "needs an address" with the words that give one.
export function followupLine(f) {
  return f.email ? `application follow-up${f.late ? ' (late)' : ''}\t${f.company}\t${f.target}\tto ${f.email}` : `needs an address\t${f.company}\t${f.target}\tsay "${addressPrompt(f.company)}"`;
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2), {
    commands: ['due', 'replies', 'weekly', 'followups', 'archive'],
    flags: { target: 'string', company: 'string', direction: 'string', channel: 'string', 'text-file': 'string' },
  });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  if (command === 'archive') return archive(paths, flags);
  const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
  const nowMs = createClock({ today: flags.today, timezone: config?.timezone }).now().getTime();
  const st = await outreachState(paths.dataDir, nowMs, { releaseDays: releaseDaysOf(config) });
  if (command === 'weekly') {
    const w = st.weekly;
    console.log(flags.json ? JSON.stringify(w) : `outreach this week: ${w.total} sent (connects ${w.connects}, messages ${w.messages}, emails ${w.emails})`);
    return 0;
  }
  const records = { actionRows: await readActionLog(join(paths.dataDir, 'action-log.tsv')), contactRows: parseTsv(readIf(join(paths.dataDir, 'contacts.tsv'))).rows, nowMs };
  const sourced = await sourcedAddressInputs(paths.dataDir);
  const followups = st.followups.map((f) => ({ ...f, email: followupAddress(f, records) || sourcedFollowupAddress(f, sourced) }));
  if (command === 'followups') {
    if (flags.json) console.log(JSON.stringify(followups));
    else if (!followups.length) console.log('outreach: no application follow-up due');
    else for (const f of followups) console.log(followupLine(f));
    return 0;
  }
  const followupAction = (f) => (f.email ? 'application-follow-up (email)' : `application-follow-up (needs an address: say "${addressPrompt(f.company)}")`);
  const rows = command === 'replies'
    ? st.due.filter((d) => d.action === 'reply' || d.action === 'referral-ask')
    : [...st.due, ...followups.map((f) => ({ name: f.target, company: f.company, stage: 'applied', action: followupAction(f) }))];
  if (flags.json) console.log(JSON.stringify(rows));
  else if (!rows.length) console.log('outreach: nothing due');
  else for (const d of rows) console.log(`${d.action}\t${d.name}\t${d.company}\t${d.stage}`);
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);

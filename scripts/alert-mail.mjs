#!/usr/bin/env node
// Daily job-alert read through the scheduled read runner (lib/read-runner.mjs readGmail, Claude in Chrome in the
// student's own Chrome): searches Gmail for alert mail from LinkedIn, Indeed, Handshake and Glassdoor, reads each alert's
// body text and link targets as text (never opening a link), parses the jobs with lib/shared/alert-parsers.mjs and hands the messages that carried jobs to the inbox step
// (scripts/inbox.mjs, connector backend, --resolve), so the rows are staged, deduped and resolved to the employer's
// board exactly as connector mail is; an alert job the inbox step could not resolve to an employer posting goes to
// Flagged (scripts/merge-post.mjs), where the daily run's flagged.mjs auto-resolve looks it up once more through
// lib/employer-lookup.mjs (the portals.yml board for that company first) and moves a hit to Pending; the rest wait for
// the browser queue. At most GMAIL_ALERT_CAP (25) conversations are read per run, because alert senders send 15-30
// digests a day, and the read's ledger row carries the step name alert-mail. Messages with no parsed job are left alone, so LinkedIn's other mail never stages a
// row. The inbox step's seen-ids file keeps a message from being staged twice.
// While the read gate is closed for Gmail (readGateOpen with the gmail task) the read is skipped with one line and a
// recorded skip the browser queue lists; the scheduled inbox pass (Gmail connector) still reads alert mail that day.
// Usage: alert-mail.mjs [--days N] [--cap N] [--dry-run] [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0 after a run, a skip or a failed Gmail read (each a line, never a failed daily step); an error while staging
// exits 1, so the daily run lists the step as failed; 2 usage.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { readGmail, readProbeRecord, recordSkip } from '../lib/read-runner.mjs';
import { GMAIL_ALERT_CAP, readGateOpen } from '../lib/shared/read-runner-core.mjs';
import { alertSearchQuery, parseAlertEmail } from '../lib/shared/alert-parsers.mjs';
import { withTempDir } from '../lib/temp-dir.mjs';
import { runInbox } from './inbox.mjs';

export const DEFAULT_DAYS = 2;
// The alert read cap (lib/shared/read-runner-core.mjs GMAIL_ALERT_CAP). A reached cap is reported, because older alert
// mail past it is not read that day; --cap can only lower it.
export const DEFAULT_CAP = GMAIL_ALERT_CAP;

// One Gmail search for every alert sender, newer than `days` days, without LinkedIn's message and invitation senders.
export const alertQuery = (days = DEFAULT_DAYS) => alertSearchQuery(days);

// The messages worth staging: those the parser finds at least one job in. Each keeps its read time as its date, because
// the inbox step drops undated mail and the search already limits the age.
export function alertMessages(messages, nowIso) {
  return messages.map((m) => ({ ...m, date: m.date || nowIso, parsed: parseAlertEmail(m).jobs.length })).filter((m) => m.parsed > 0).map(({ parsed, ...m }) => m);
}

export const ALERTS_ID = 'gmail-alerts';

// readGmail messages in the inbox step's connector shape.
const connectorShape = (messages) => messages.map((m) => ({ id: m.id, from: m.from, subject: m.subject, snippet: '', text: m.text, links: m.links ?? [], ...(Array.isArray(m.anchors) ? { anchors: m.anchors } : {}), ...(m.date ? { date: m.date } : {}) }));

/**
 * deps: config (the student config, else loaded), probe (the read-probe record, else read), read (readGmail stand-in),
 * inbox (runInbox stand-in), now, say. Returns { read, alerts, dropped, jobs, skipped }; dropped counts messages read
 * with no parsed job.
 */
export async function alertMail({ paths, today, days = DEFAULT_DAYS, cap = DEFAULT_CAP, dryRun = false, deps = {} }) {
  const say = deps.say ?? ((l) => console.log(l));
  const config = deps.config !== undefined ? deps.config : await loadStudentConfig({ root: paths.root }).catch(() => null);
  const query = alertQuery(days);
  if (!readGateOpen(config, deps.probe !== undefined ? deps.probe : readProbeRecord(paths), 'gmail')) {
    say('alert-mail: skipped: scheduled reads off; run my browser queue (alert mail is left to the inbox pass today)');
    await recordSkip(paths, { id: ALERTS_ID, kind: 'read', query, reason: 'scheduled-reads-off', at: new Date().toISOString() });
    return { read: 0, alerts: 0, dropped: 0, jobs: 0, skipped: 'scheduled-reads-off' };
  }
  const limit = Math.min(cap, GMAIL_ALERT_CAP);
  const res = await (deps.read ?? readGmail)({ paths, id: ALERTS_ID, step: 'alert-mail', query, cap: limit, today, say });
  if (!res?.ok) {
    say(`alert-mail: skipped: Gmail read ${res?.reason ?? 'failed'}; alert mail is left to the inbox pass today`);
    return { read: 0, alerts: 0, dropped: 0, jobs: 0, skipped: res?.reason ?? 'read' };
  }
  const messages = connectorShape(res.messages ?? []);
  const now = (deps.now ?? (() => new Date()))();
  const alerts = alertMessages(messages, now.toISOString());
  const jobs = alerts.reduce((n, m) => n + parseAlertEmail(m).jobs.length, 0);
  const dropped = messages.length - alerts.length;
  say(`alert-mail: ${messages.length} alert message(s) read, ${alerts.length} with jobs, ${dropped} without a parsed job, ${jobs} job(s) parsed`);
  if (messages.length >= limit) say(`alert-mail: read cap of ${limit} reached; older alert mail in the last ${days} day(s) was not read (the inbox pass reads alert mail too)`);
  if (!alerts.length) return { read: messages.length, alerts: 0, dropped, jobs: 0, skipped: null };
  await withTempDir('alert-mail-', async (tmp) => {
    const file = join(tmp, 'alerts.json');
    writeFileSync(file, `${JSON.stringify(alerts)}\n`);
    const argv = ['--backend', 'connector', '--input', file, '--resolve', '--root', paths.root, '--data-dir', paths.dataDir, '--today', today, ...(dryRun ? ['--dry-run'] : [])];
    await (deps.inbox ?? runInbox)(argv, { out: say, ...(deps.inboxDeps ?? {}) });
  });
  return { read: messages.length, alerts: alerts.length, dropped, jobs, skipped: null };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: { days: 'int', cap: 'int' } });
  for (const [name, v] of [['--days', flags.days], ['--cap', flags.cap]]) if (v !== undefined && !(Number.isInteger(v) && v > 0)) throw new UsageError(`${name} expects a positive whole number`);
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
  const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
  await alertMail({ paths, today, days: flags.days ?? DEFAULT_DAYS, cap: flags.cap ?? DEFAULT_CAP, dryRun: Boolean(flags.dryRun), deps });
  return 0;
}

if (isMain(import.meta.url)) await runCli(() => main());

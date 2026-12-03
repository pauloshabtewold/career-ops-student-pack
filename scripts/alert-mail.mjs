#!/usr/bin/env node
// Daily job-alert read through the automation Chrome, with zero model calls: searches Gmail for alert mail from
// LinkedIn, Indeed, Handshake and Glassdoor, reads each alert's body text and link targets as text (never opening a
// link), parses the jobs with lib/shared/alert-parsers.mjs and hands the messages that carried jobs to the inbox step
// (scripts/inbox.mjs, connector backend, --resolve), so the rows are staged, deduped and resolved to the employer's
// board exactly as connector mail is. Messages with no parsed job are left alone, so LinkedIn's other mail never stages a
// row. The inbox step's seen-ids file keeps a message from being staged twice.
// When the automation Chrome is not running the read is skipped with one line; the scheduled inbox pass (Gmail
// connector) still reads alert mail that day.
// Usage: alert-mail.mjs [--days N] [--cap N] [--dry-run] [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0 after a run, a skip or a failed Gmail read (each a line, never a failed daily step); an error while staging
// exits 1, so the daily run lists the step as failed; 2 usage.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { readAlerts } from '../lib/gmail-chrome.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { alertSearchQuery, parseAlertEmail } from '../lib/shared/alert-parsers.mjs';
import { withTempDir } from '../lib/temp-dir.mjs';
import { liveState } from './chrome.mjs';
import { runInbox } from './inbox.mjs';

export const DEFAULT_DAYS = 2;
// One Gmail result page. A reached cap is reported, because older alert mail past it is not read that day.
export const DEFAULT_CAP = 50;

// One Gmail search for every alert sender, newer than `days` days, without LinkedIn's message and invitation senders.
export const alertQuery = (days = DEFAULT_DAYS) => alertSearchQuery(days);

// The messages worth staging: those the parser finds at least one job in. Each keeps its read time as its date, because
// the inbox step drops undated mail and the search already limits the age.
export function alertMessages(messages, nowIso) {
  return messages.map((m) => ({ ...m, date: m.date || nowIso, parsed: parseAlertEmail(m).jobs.length })).filter((m) => m.parsed > 0).map(({ parsed, ...m }) => m);
}

/**
 * deps: chromeState (() => { port } | null), read (readAlerts stand-in), inbox (runInbox stand-in), now, say.
 * Returns { read, alerts, dropped, jobs, skipped }; dropped counts messages read with no parsed job.
 */
export async function alertMail({ paths, today, days = DEFAULT_DAYS, cap = DEFAULT_CAP, dryRun = false, deps = {} }) {
  const say = deps.say ?? ((l) => console.log(l));
  const live = await (deps.chromeState ?? (() => liveState(paths.dataDir)))();
  if (!live?.port) {
    say('alert-mail: automation Chrome is not running; alert mail is left to the inbox pass today');
    return { read: 0, alerts: 0, dropped: 0, jobs: 0, skipped: 'chrome' };
  }
  let messages;
  try {
    messages = await (deps.read ?? readAlerts)({ dataDir: paths.dataDir, port: live.port, query: alertQuery(days), date: today, cap });
  } catch (err) {
    say(`alert-mail: Gmail read failed (${String(err?.message ?? err).split('\n')[0]}); alert mail is left to the inbox pass today`);
    return { read: 0, alerts: 0, dropped: 0, jobs: 0, skipped: 'read' };
  }
  const now = (deps.now ?? (() => new Date()))();
  const alerts = alertMessages(messages, now.toISOString());
  const jobs = alerts.reduce((n, m) => n + parseAlertEmail(m).jobs.length, 0);
  const dropped = messages.length - alerts.length;
  say(`alert-mail: ${messages.length} alert message(s) read, ${alerts.length} with jobs, ${dropped} without a parsed job, ${jobs} job(s) parsed`);
  if (messages.length >= cap) say(`alert-mail: read cap of ${cap} reached; older alert mail in the last ${days} day(s) was not read (raise --cap)`);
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

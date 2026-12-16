#!/usr/bin/env node
// Imports the student's first-degree LinkedIn connections at the companies they are working on as known contacts. Reads
// the LinkedIn export data/Connections.csv (read-only) and adds each connection whose Company matches a company in the
// tracker (data/applications.md) or the outreach queue (rank-queue order, as outreach-day reads it) to
// data/contacts-found.tsv with source known and degree 1, matched by company key or key words (outreach-day.mjs
// connectionContacts). There the known lane sees them in every step that reads contacts-found.tsv (contact search, due
// companies, outreach-day and outreach-drafts), not only the day's queue. Nothing is sent and the CSV is never written.
// The CSV's modification time is kept in data/.connections-import.json after each import, so the autopilot imports again
// only when a newer export was saved (importDue). A CSV with no connections header is recorded the same way (with its
// problem), so the autopilot names it once and not every day until a new export is saved. Port of the personal
// local/v2/scripts/connections-import.mjs.
// Usage: connections-import.mjs [--csv FILE] [--queue FILE.json] [--json] [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit codes: 0 done (including no match), 1 no CSV file, 2 usage or a CSV whose header is not a LinkedIn connections
// export.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readActionLog } from '../lib/action-log.mjs';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import { saveFound } from './contact-search.mjs';
import { trackerCompanies } from './inbox.mjs';
import { connectionContacts, loadQueue } from './outreach-day.mjs';

export const IMPORT_STATE = '.connections-import.json';
export const csvPath = (dataDir) => join(dataDir, 'Connections.csv');
// The LinkedIn export's header row; a file without it is not a connections export.
const HEADER = /^First Name,/i;

const readImported = (dataDir) => {
  try {
    return Number(JSON.parse(readFileSync(join(dataDir, IMPORT_STATE), 'utf8')).csvMtimeMs) || 0;
  } catch {
    return 0;
  }
};

/** importDue(dataDir) -> true when data/Connections.csv exists and is newer than the export the last import read. */
export function importDue(dataDir) {
  const csv = csvPath(dataDir);
  return existsSync(csv) && statSync(csv).mtimeMs > readImported(dataDir);
}

// The companies the student is working on: tracker rows, then the outreach queue, once each (case-insensitive).
async function targetsOf({ paths, config, today, queueFile }) {
  const appsFile = join(paths.dataDir, 'applications.md');
  const fromTracker = trackerCompanies(existsSync(appsFile) ? readFileSync(appsFile, 'utf8') : '').map((c) => c.name);
  let fromQueue = [];
  try {
    const actionRows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
    fromQueue = (await loadQueue({ paths, config, today, actionRows, queueFile, n: config.outreach?.warm_to ?? 50 })).map((r) => r.company);
  } catch (err) {
    if (queueFile) throw err;
  }
  const seen = new Set();
  return [...fromTracker, ...fromQueue].filter((c) => c && !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase()));
}

/**
 * knownContacts(csvText, companies) -> contacts-found rows (source known, degree 1) for every connection whose Company
 * matches one of companies, named with that company (outreach-day.mjs connectionContacts).
 */
export const knownContacts = (csvText, companies) => connectionContacts(csvText, companies.map((company) => ({ company })));

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: { csv: 'string', queue: 'string' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = (deps.config !== undefined ? deps.config : await loadStudentConfig({ root: paths.root }).catch(() => null)) ?? {};
  const say = deps.say ?? ((l) => console.log(l));
  const today = flags.today ?? createClock({ timezone: config.timezone }).today();
  const csv = flags.csv ?? csvPath(paths.dataDir);
  if (!existsSync(csv)) {
    say(`connections-import: no ${csv}; export your connections from LinkedIn (Settings > Data privacy > Get a copy of your data) and save Connections.csv there`);
    return 1;
  }
  const text = readFileSync(csv, 'utf8');
  const lines = text.split(/\r?\n/);
  const record = (extra = {}) => {
    if (!flags.csv) writeAtomic(join(paths.dataDir, IMPORT_STATE), `${JSON.stringify({ csvMtimeMs: statSync(csv).mtimeMs, imported: today, ...extra })}\n`);
  };
  if (!lines.some((l) => HEADER.test(l))) {
    const at = Math.max(0, lines.findIndex((l) => l.trim()));
    // The bad export is recorded too, so the autopilot reports it once and tries again only when a newer file is saved.
    record({ problem: 'no LinkedIn connections header' });
    throw new UsageError(`${csv} has no LinkedIn connections header (First Name, Last Name, URL, Company, Position); line ${at + 1} reads ${JSON.stringify((lines[at] ?? '').slice(0, 120))}`);
  }
  const connections = Math.max(0, lines.slice(lines.findIndex((l) => HEADER.test(l)) + 1).filter((l) => l.trim()).length);
  const rows = knownContacts(text, await targetsOf({ paths, config, today, queueFile: flags.queue }));
  if (rows.length) await saveFound(paths.dataDir, rows, today);
  record();
  if (flags.json) say(JSON.stringify(rows.map(({ company, name, headline }) => ({ company, name, headline }))));
  else say(`connections-import: ${connections} connection(s) read; ${rows.length} at companies you are working on added as known contacts`);
  return 0;
}

if (isMain(import.meta.url)) await runCli(() => main());

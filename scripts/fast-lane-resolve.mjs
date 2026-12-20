#!/usr/bin/env node
// LinkedIn fast lane, employer step (zero model calls). A LinkedIn listing is an aggregator page: it is not presented as
// live until the employer's own board has the role. Each hour, before the hourly triage, this looks up the Pending
// LinkedIn rows posted in the last 24 hours (posted_at= note) that have no triage yet, no orig= and no fl_tried= for
// today, newest first, at most MAX_ROWS a run, with lib/employer-lookup.mjs findEmployerPosting (the student's portals
// boards first, then the Greenhouse, Lever and Ashby guesses). The lookups run outside the pipeline lock; then, under it,
// a hit rewrites that row's URL cell in place to the employer posting and adds orig=<the LinkedIn URL>, keeping
// posted_at, easy_apply and every other note, so the hourly triage scores it on the employer's job text this same hour.
// A miss gets fl_tried=<today>, so a row is tried once a day; a lookup the time budget cut is no try. A row that moved
// meanwhile is skipped. Prints one line per row and a last line 'fast-lane-resolve: N resolved'. Exit 0 always.
// Usage: fast-lane-resolve.mjs [--root R] [--data-dir D] [--today YYYY-MM-DD] [--log-file F]
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { withLock } from '../lib/dir-lock.mjs';
import { findEmployerPosting } from '../lib/employer-lookup.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { formatRow, getSection, parsePipeline, sectionRows, serializePipeline } from '../lib/pipeline-md.mjs';
import { politeFetch } from '../lib/robots.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import { urlKey } from '../lib/url-key.mjs';
import { ageHours, fastLaneSettings, unchecked } from '../lib/shared/fast-lane.mjs';
import { employerUrlRefusal } from './flagged.mjs';

// Ten lookups a run inside a 2-minute budget keep the hourly run short; rows left over are next hour's.
export const MAX_ROWS = 10;
export const DEADLINE_MS = 2 * 60 * 1000;
const LINKEDIN_JOB = /^https:\/\/([a-z0-9-]+\.)*linkedin\.com\/jobs\/view\//i;
const DEFERRED = /^deferred: time budget reached/;
const SECTIONS = ['Pending', 'Flagged', 'Skipped', 'Processed'];

/** candidates(doc, { now, today, settings }) -> the Pending LinkedIn rows to look up this run, newest posted_at first. */
export function candidates(doc, { now, today, settings = fastLaneSettings() }) {
  return sectionRows(doc, 'Pending')
    .map(({ row }) => ({ row, age: ageHours(row.notes.get('posted_at'), now) }))
    .filter(({ row, age }) => LINKEDIN_JOB.test(row.url) && unchecked(row.checkbox) && age !== null && age <= settings.windowHours
      && !row.notes.has('triage') && !row.notes.has('orig') && row.notes.get('fl_tried') !== today)
    .sort((a, b) => a.age - b.age)
    .slice(0, MAX_ROWS)
    .map(({ row }) => row);
}

// Under the pipeline lock: each hit rewrites its row in place, each miss is stamped. Returns the lines and the count.
function applyResults(doc, results, today) {
  const pending = getSection(doc, 'Pending');
  const keys = new Set(SECTIONS.flatMap((s) => sectionRows(doc, s).map(({ row }) => urlKey(row.url))));
  const lines = [];
  let resolved = 0;
  for (const r of results) {
    const hit = sectionRows(doc, 'Pending').find(({ row }) => row.url === r.url);
    if (!hit) {
      lines.push(`fast-lane-resolve: ${r.url} moved meanwhile; skipped`);
      continue;
    }
    const { row, index } = hit;
    if (!r.employer) {
      if (!r.deferred) row.notes.set('fl_tried', today);
      pending.lines[index] = formatRow(row);
      lines.push(`fast-lane-resolve: ${row.company} | ${row.title} not found at the employer (${r.how})`);
      continue;
    }
    const why = employerUrlRefusal(r.employer) ?? (keys.has(urlKey(r.employer)) ? 'already in the pipeline' : null);
    if (why) {
      row.notes.set('fl_tried', today);
      pending.lines[index] = formatRow(row);
      lines.push(`fast-lane-resolve: ${row.company} | ${row.title} employer URL ${r.employer} refused (${why})`);
      continue;
    }
    row.notes.set('orig', row.url);
    if (r.places) row.notes.set('places', r.places);
    pending.lines[index] = formatRow({ ...row, url: r.employer });
    keys.add(urlKey(r.employer));
    resolved++;
    lines.push(`fast-lane-resolve: ${row.company} | ${row.title} now points at its employer posting ${r.employer} (${r.how})`);
  }
  return { lines, resolved };
}

/**
 * fastLaneResolve({ paths, config, today, now, deps }) -> { lines, resolved }. deps: fetch (fetch-shaped), lookup
 * (findEmployerPosting stand-in), deadlineMs.
 */
export async function fastLaneResolve({ paths, config, today, now = new Date(), deps = {} }) {
  const settings = fastLaneSettings(config?.fast_lane);
  if (!settings.enabled) return { lines: ['fast-lane-resolve: off'], resolved: 0, off: true };
  const file = join(paths.dataDir, 'pipeline.md');
  if (!existsSync(file)) return { lines: [], resolved: 0 };
  const rows = candidates(parsePipeline(readFileSync(file, 'utf8')), { now, today, settings });
  if (!rows.length) return { lines: [], resolved: 0 };
  const portals = existsSync(paths.portalsFile) ? yaml.load(readFileSync(paths.portalsFile, 'utf8'), { schema: yaml.JSON_SCHEMA }) ?? {} : {};
  const fetchFn = deps.fetch ?? politeFetch();
  const lookup = deps.lookup ?? findEmployerPosting;
  const deadline = Date.now() + (deps.deadlineMs ?? DEADLINE_MS);
  const results = [];
  for (const row of rows) {
    try {
      const res = await lookup({ company: row.company, title: row.title, location: row.location, url: row.url }, { portals, fetch: fetchFn, deadline });
      results.push({ url: row.url, employer: res.url ?? null, places: res.places, how: res.how ?? '', deferred: !res.url && DEFERRED.test(res.how ?? '') });
    } catch (err) {
      results.push({ url: row.url, employer: null, how: `lookup error: ${String(err?.message ?? err).split('\n')[0]}`, deferred: false });
    }
  }
  return withLock(file, () => {
    const doc = parsePipeline(readFileSync(file, 'utf8'));
    const out = applyResults(doc, results, today);
    writeAtomic(file, serializePipeline(doc));
    return out;
  });
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2), { flags: { 'log-file': 'string' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
  const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
  try {
    const res = await fastLaneResolve({ paths, config, today });
    for (const line of res.lines) console.log(line);
    if (!res.off) console.log(`fast-lane-resolve: ${res.resolved} resolved`);
  } catch (err) {
    console.log(`fast-lane-resolve: stopped (${String(err?.message ?? err).split('\n')[0]})`);
    console.log('fast-lane-resolve: 0 resolved');
  }
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);

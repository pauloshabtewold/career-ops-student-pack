#!/usr/bin/env node
// Early-career postings from big-tech careers sites no upstream scan.mjs provider reads, into data/pipeline.staging.md,
// with zero model calls. The fetchers and parsers are lib/shared/bigtech-sources.mjs, the same code the personal repo
// runs; this host keeps the pack's own filters. The pack serves many fields, so a software-only filter would hide
// Apple, TikTok and AMD intern roles in finance, marketing or supply chain: rows pass the merged preset title_rules
// (include/exclude through effectiveTitleRules) and its early_career pattern instead.
// Sources: apple and amd by default. TikTok runs only when config bigtech_feed.tiktok is true (or --sources names it).
// Before a source's first request its host's robots.txt is checked through lib/robots.mjs with the User-agent the
// requests send (one robots.txt read per host per run): TikTok's API host has no recorded reading, and the recorded
// Apple and AMD readings can go stale. A deny skips that source with one line.
// Rows: `- [ ] {url} | {company} | {title} | {location} | note: src=bigtech; imported=YYYY-MM-DD`. A row whose URL or
// company+title is already in the staging file, data/pipeline.md, data/applications.md or data/scan-history.tsv is
// skipped, and so is a company data/blacklist.md names (merge-post's matcher). US locations only; a title naming only
// terms outside data/student-cycle.json is stale. merge-post.mjs moves the staged rows into Pending.
// Under node --test (NODE_TEST_CONTEXT, inherited by spawned scripts) main makes no request unless a test passes a fetch,
// so a test run of the daily or first run never reaches the live careers sites; the same rule as metricsUrl in metrics.mjs.
// Usage: bigtech-feed.mjs [--dry-run] [--sources apple,tiktok,amd] [--limit N] [--root R] [--data-dir D] [--today D]
// Exit 0 when at least one requested source was read, 1 when every requested source failed, 2 usage.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { readCycle } from '../lib/cycle-file.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { effectiveTitleRules, loadMerged } from '../lib/presets.mjs';
import { createRobotsChecker } from '../lib/robots.mjs';
import { urlKey } from '../lib/url-key.mjs';
import { EARLY_TITLE, FETCHERS, ROBOTS_PROBES, SOURCES, USER_AGENT, makeHttp, staleTitle } from '../lib/shared/bigtech-sources.mjs';
import { blacklistMatcher } from './merge-post.mjs';

export const DEFAULT_SOURCES = Object.freeze(['apple', 'amd']);
export const TIKTOK_PROBE_URL = ROBOTS_PROBES.tiktok;

const readIf = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const compact = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const cell = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
const anyMatch = (patterns, text) => (patterns ?? []).some((p) => new RegExp(p, 'i').test(text));
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The ## Pending part of pipeline.md. Company+title pairs come from it and the staging file only: a title that sits in
// Skipped or Processed and comes back under a new URL is a new requisition, so it is staged again; the merge step still
// drops it when applications.md holds that company and title. Rows above the first heading count as Pending.
function pendingLines(text) {
  const out = [];
  let inPending = true;
  for (const l of text.split('\n')) {
    const h = /^## (.+?)\s*$/.exec(l);
    if (h) inPending = h[1] === 'Pending';
    else if (inPending) out.push(l);
  }
  return out.join('\n');
}

// URLs and company+title pairs already known, and the hosts each pair sits on (boards); read-only.
export function knownState(dataDir, stagingText) {
  const urls = new Set();
  const pairs = new Set();
  const boards = new Map();
  const lists = [readIf(join(dataDir, 'pipeline.md')), readIf(join(dataDir, 'applications.md')), stagingText];
  for (const txt of lists) for (const m of txt.matchAll(/https?:\/\/[^\s|)\]>]+/g)) urls.add(urlKey(m[0]));
  for (const line of readIf(join(dataDir, 'scan-history.tsv')).split('\n')) {
    const u = line.split('\t', 1)[0].replace(/^'/, '');
    if (u.startsWith('http')) urls.add(urlKey(u));
  }
  for (const txt of [pendingLines(readIf(join(dataDir, 'pipeline.md'))), stagingText]) {
    for (const l of txt.split('\n')) {
      if (!l.startsWith('- ') || !l.includes(' | ')) continue;
      const c = l.split('|').map((x) => x.trim());
      if (c.length < 3) continue;
      const ck = `${compact(c[1])}|${compact(c[2])}`;
      pairs.add(ck);
      boards.set(ck, [...(boards.get(ck) ?? []), hostOf(/https?:\/\/\S+/.exec(c[0])?.[0] ?? '')]);
    }
  }
  return { urls, pairs, boards };
}

const hostOf = (u) => {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return '';
  }
};

// Title filter of the student's fields: the include rules (when any) and the early-career pattern or the source's own
// early-career flag, minus the exclude rules. With no preset early_career pattern (a config without presets) the shared
// EARLY_TITLE wording applies, so senior roles are never staged for a student.
export function fieldFilter(merged, config) {
  const rules = effectiveTitleRules(merged, config);
  const early = merged?.early_career ? new RegExp(merged.early_career, 'i') : EARLY_TITLE;
  return (job) => {
    const title = String(job.title ?? '');
    if (rules.include.length && !anyMatch(rules.include, title)) return false;
    if (anyMatch(rules.exclude, title)) return false;
    return Boolean(job.early) || early.test(title);
  };
}

// The sources this run reads, and the lines naming the ones it leaves out. Every planned source is checked against its
// host's robots.txt first; a deny sends nothing to that host.
export async function plannedSources({ requested, sourcesGiven, tiktokOn, checker, say }) {
  const run = [...requested];
  if (!sourcesGiven && tiktokOn) run.push('tiktok');
  if (!run.includes('tiktok') && !sourcesGiven) say('bigtech-feed: tiktok off (bigtech_feed.tiktok is false)');
  const kept = [];
  for (const src of run) {
    const verdict = await checker.check(ROBOTS_PROBES[src]);
    if (verdict.allowed) kept.push(src);
    else say(`bigtech-feed: ${src} skipped (robots.txt: ${verdict.reason})`);
  }
  return kept;
}

/** deps: fetchFn, sleep, config, preset, say, robots (a lib/robots.mjs checker). Returns { rows, stats, failures, attempted }. */
export async function bigtechFeed({ paths, today, sources = DEFAULT_SOURCES, sourcesGiven = false, limit = Infinity, dryRun = false, deps = {} }) {
  const say = deps.say ?? console.log;
  const sleep = deps.sleep ?? realSleep;
  const fetchFn = deps.fetchFn ?? globalThis.fetch;
  const config = deps.config ?? (await loadStudentConfig({ root: paths.root })) ?? {};
  const merged = deps.preset ?? loadMerged(config.presets ?? []) ?? {};
  const keep = fieldFilter(merged, config);
  const cycle = readCycle(join(paths.dataDir, 'student-cycle.json'));
  const stagingFile = join(paths.dataDir, 'pipeline.staging.md');
  const stagingText = readIf(stagingFile);
  const known = knownState(paths.dataDir, stagingText);
  const blacklisted = blacklistMatcher(readIf(join(paths.dataDir, 'blacklist.md')));
  const run = await plannedSources({ requested: sources, sourcesGiven, tiktokOn: config.bigtech_feed?.tiktok === true, checker: deps.robots ?? createRobotsChecker({ fetch: fetchFn, agent: USER_AGENT }), say });
  const http = makeHttp(fetchFn, sleep);
  const rows = [];
  const stats = {};
  let failures = 0;
  for (const src of run) {
    const st = (stats[src] = { fetched: 0, matching: 0, new: 0, err: '' });
    try {
      const jobs = await FETCHERS[src](http, sleep);
      st.fetched = jobs.length;
      for (const j of jobs) {
        if (!j.us || !keep(j) || (cycle && staleTitle(j.title, cycle))) continue;
        st.matching++;
        const uk = urlKey(j.url);
        const ck = `${compact(j.company)}|${compact(j.title)}`;
        const host = hostOf(j.url);
        // AMD and Apple post one intern title as several requisitions in different cities on their own site, so a
        // same-site twin is another opening and is staged too; the title on another site is the same opening twice
        // (merge-post repeatsTwin). Mirror: personal local/v2/scripts/bigtech-feed.mjs and gov-feed.mjs (F-08).
        const twinElsewhere = (known.boards.get(ck) ?? []).some((h) => h && host && h !== host);
        if (known.urls.has(uk) || twinElsewhere || blacklisted(j.company)) continue;
        known.urls.add(uk);
        known.boards.set(ck, [...(known.boards.get(ck) ?? []), host]);
        if (rows.length >= limit) continue;
        st.new++;
        rows.push(`- [ ] ${j.url} | ${cell(j.company)} | ${cell(j.title)} | ${cell(j.location)} | note: src=bigtech; imported=${today}`);
      }
    } catch (e) {
      st.err = String(e?.message ?? e).split('\n')[0];
      failures++;
      say(`bigtech-feed: ${src} FAILED (${st.err})`);
    }
  }
  for (const [s, st] of Object.entries(stats)) say(`bigtech-feed: ${s} ${st.fetched} read, ${st.matching} match your fields (US, early career), ${st.new} new${st.err ? ' (FAILED)' : ''}`);
  if (rows.length && !dryRun) {
    mkdirSync(dirname(stagingFile), { recursive: true });
    appendFileSync(stagingFile, `${stagingText.length && !stagingText.endsWith('\n') ? '\n' : ''}${rows.join('\n')}\n`);
  }
  say(`bigtech-feed: ${rows.length} new row(s)${dryRun ? ' (dry run, nothing staged)' : rows.length ? ' staged in data/pipeline.staging.md' : ''}`);
  if (dryRun) for (const r of rows) say(r);
  return { rows, stats, failures, attempted: run.length };
}

export async function main(argv = process.argv.slice(2), deps = {}, env = process.env) {
  const { flags } = parseArgs(argv, { flags: { sources: 'string', limit: 'int' } });
  const sources = (flags.sources ?? DEFAULT_SOURCES.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
  const bad = sources.filter((s) => !SOURCES.includes(s));
  if (bad.length) throw new UsageError(`unknown source ${bad.join(', ')}; known: ${SOURCES.join(', ')}`);
  if (flags.limit !== undefined && !(Number.isInteger(flags.limit) && flags.limit > 0)) throw new UsageError('--limit expects a positive whole number');
  if (env.NODE_TEST_CONTEXT && !deps.fetchFn) {
    (deps.say ?? console.log)('bigtech-feed: not run under the test runner (no fetch given)');
    return 0;
  }
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = deps.config ?? (await loadStudentConfig({ root: paths.root })) ?? {};
  // The student's own calendar day: a UTC slice would roll to tomorrow every evening west of Greenwich.
  const today = flags.today ?? createClock({ timezone: config.timezone, nowFn: deps.now }).today();
  const res = await bigtechFeed({ paths, today, sources, sourcesGiven: flags.sources !== undefined, limit: flags.limit ?? Infinity, dryRun: Boolean(flags.dryRun), deps: { ...deps, config } });
  return res.attempted && res.failures === res.attempted ? 1 : 0;
}

if (isMain(import.meta.url)) await runCli(() => main());

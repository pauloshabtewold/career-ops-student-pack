// Per-run feed health for the daily digest, computed from files only (no network, no model). Rows added today come from
// data/scan-history.tsv (first_seen = today), which merge-post and scan both write. Each row is credited to a feed by its
// portal or host: github:<list> and plugin:<feed> (upstream plugins.mjs) to that feed, bigtech to bigtech-feed, a
// job-alert src (linkedin-alert, ...) to alert-mail, cityjobs.nyc.gov to nyc-jobs, usajobs.gov to usajobs, anything else
// to scan.
// A small history of rows per feed per run is kept in data/feed-health.tsv. A feed with no rows in EMPTY_RUNS or more
// runs in a row, today included, is EMPTY (personal's verdict). The caller wraps this in a try/catch: a health check
// must never fail the daily run.
// A feed's count is what survived: rows of it first seen today that still sit in Pending or Flagged of pipeline.md
// after merge-post and the prefilter, because a feed whose rows were all duplicates or dropped added nothing. The
// hourly fresh-scan feed (rows src=fresh-scan or fresh-linkedin imported today) is judged on a day the hourly job
// finished a run. Alert mail, a gated source, gets a line when it has not run in GATED_SILENT_DAYS days.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseTracker } from './shared/job-filters.mjs';
import { parseTsv, serializeTsv, writeAtomic } from './tsv.mjs';
import { urlKey } from './url-key.mjs';

export const HISTORY_FILE = 'feed-health.tsv';
export const FEED_STEPS = Object.freeze(['github-lists', 'nyc-jobs', 'usajobs', 'bigtech-feed', 'scan', 'alert-mail']);
export const HOURLY_FEED = 'fresh-scan';
export const GATED_SILENT_DAYS = 7;
const GATED_FEEDS = Object.freeze({ 'alert-mail': 'the Gmail read gate (chrome_in_schedule and a read probe pass)' });
// The by-hand check for a feed the pack runs itself; upstream plugin feeds use plugins.mjs and the scan uses scan.mjs.
const PACK_CHECKS = Object.freeze({ 'fresh-scan': 'node student/scripts/fresh-scan.mjs --dry-run', 'bigtech-feed': 'node student/scripts/bigtech-feed.mjs --dry-run', 'alert-mail': 'node student/scripts/alert-mail.mjs --dry-run' });
// Runs kept per feed, today included. The baseline is the earlier runs among them.
export const HISTORY_RUNS = 7;
export const EMPTY_RUNS = 3;
const HEADER = ['date', 'feed', 'rows'];

const ENTITY = /&(?:[a-z][a-z0-9]{1,8}|#\d{1,6}|#x[0-9a-f]{1,6});/i;
const TAG = /<\/?[a-z][^>]*>/i;
const EMPTY_COMPANY = new Set(['', 'null', 'undefined', 'nan', 'none']);

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

export function feedOf(row) {
  const host = hostOf(row.url);
  const portal = String(row.portal ?? '');
  if (portal.startsWith('github:')) return 'github-lists';
  const plugin = /^plugin:(.+)$/.exec(portal)?.[1];
  if (FEED_STEPS.includes(plugin)) return plugin;
  if (portal === 'bigtech') return 'bigtech-feed';
  if (/-alert$/.test(portal)) return 'alert-mail';
  if (host === 'cityjobs.nyc.gov' || host.endsWith('.cityjobs.nyc.gov')) return 'nyc-jobs';
  if (host === 'usajobs.gov' || host.endsWith('.usajobs.gov')) return 'usajobs';
  return 'scan';
}

const readIf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');

// Tracker statuses a row reaches only after the application went out.
const APPLIED = new Set(['applied', 'responded', 'assessment', 'interview', 'offer', 'hired', 'rejected']);
const shift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const firstUrl = (text) => /https?:\/\/[^\s|)\]>]+/.exec(String(text ?? ''))?.[0] ?? '';

// The Sunday digest line: each tracker row applied to in the 7 days ending today, credited to the feed that found it
// with feedOf (the row's scan-history portal, else its host), so the student sees which sources lead to applications.
export function appliedBySource({ dataDir, today }) {
  const from = shift(today, -6);
  const portals = new Map(parseTsv(readIf(join(dataDir, 'scan-history.tsv'))).rows.map((r) => [urlKey(r.url), r.portal ?? '']));
  const counts = new Map();
  for (const row of parseTracker(readIf(join(dataDir, 'applications.md')))) {
    if (!APPLIED.has(row.status.toLowerCase()) || row.date < from || row.date > today) continue;
    const url = row.url || firstUrl(row.notes);
    const feed = feedOf({ url, portal: portals.get(urlKey(url)) ?? '' });
    counts.set(feed, (counts.get(feed) ?? 0) + 1);
  }
  const parts = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([feed, n]) => `${feed} ${n}`);
  return `applied rows by source, last 7 days: ${parts.length ? parts.join(', ') : 'none'}`;
}

// Rows first seen today that were added (a status column other than "added" is a skipped duplicate or title reject).
export function rowsAddedToday(dataDir, today) {
  const { rows } = parseTsv(readIf(join(dataDir, 'scan-history.tsv')));
  return rows.filter((r) => r.first_seen === today && (!r.status || r.status === 'added'));
}

const SECTION = /^##\s+(.+?)\s*$/;
// The Pending and Flagged rows of pipeline.md as { url, company, title, src, imported }.
function liveRows(dataDir) {
  const rows = [];
  let section = '';
  for (const line of readIf(join(dataDir, 'pipeline.md')).split('\n')) {
    const head = SECTION.exec(line);
    if (head) section = head[1].toLowerCase();
    else if ((section === 'pending' || section === 'flagged') && /^- /.test(line)) {
      const [, company = '', title = ''] = line.replace(/^- (\[.\] )?/, '').split('|').map((c) => c.trim());
      rows.push({ url: firstUrl(line), company, title, src: /\bsrc=([\w.-]+)/.exec(line)?.[1] ?? '', imported: /\bimported=(\d{4}-\d{2}-\d{2})/.exec(line)?.[1] ?? '' });
    }
  }
  return rows;
}

const hourlyRanToday = (dataDir, today) => parseTsv(readIf(join(dataDir, 'student-runs.tsv'))).rows.some((r) => r.kind === 'fresh' && r.status === 'ok' && String(r.start ?? '').startsWith(today));

// More than half of the earlier runs (at least one) had rows, so a feed that is often quiet is not flagged.
export function zeroYield(prior) {
  return prior.length > 0 && prior.filter((n) => n > 0).length * 2 > prior.length;
}

// The line for a day no alert mail was read: the scheduled inbox pass is off and the Gmail read gate is closed, so the
// job-alert emails wait unread in the mailbox until a session reads them.
export const ALERT_MAIL_UNREAD_LINE = '- alert-mail: job-alert emails are unread (the inbox pass is off and the Gmail read gate is closed); say "check my inbox" in a session, or set mailbox.schedule to on';

// Lines for the "## Feed health" section. results are the daily run's step results; a failed step is already in the
// digest's failures, so it is neither judged nor recorded. Updates data/feed-health.tsv. alertMailUnread (the inbox pass
// off and the Gmail read gate closed) puts ALERT_MAIL_UNREAD_LINE first, in place of the alert-mail silence line.
export function feedHealth({ dataDir, today, results, keep = HISTORY_RUNS, alertMailUnread = false }) {
  const live = liveRows(dataDir);
  const hourly = hourlyRanToday(dataDir, today);
  const steps = [...results.filter((r) => r.ok && FEED_STEPS.includes(r.name)).map((r) => r.name), ...(hourly ? [HOURLY_FEED] : [])];
  const historyFile = join(dataDir, HISTORY_FILE);
  const history = parseTsv(readIf(historyFile)).rows.filter((r) => r.date && r.feed && /^\d+$/.test(r.rows));
  const silent = [...(alertMailUnread ? [ALERT_MAIL_UNREAD_LINE] : []), ...Object.entries(GATED_FEEDS)
    .filter(([feed]) => !(alertMailUnread && feed === 'alert-mail') && !steps.includes(feed) && !history.some((h) => h.feed === feed && h.date > shift(today, -GATED_SILENT_DAYS)))
    .map(([feed, gate]) => `- ${feed}: not run in ${GATED_SILENT_DAYS} days (gate: ${gate})`)];
  if (!steps.length) return ['- no feed step ran', ...silent];
  const byFeed = new Map(steps.map((s) => [s, []]));
  const surviving = new Set(live.map((r) => urlKey(r.url)).filter(Boolean));
  for (const row of rowsAddedToday(dataDir, today)) if (surviving.has(urlKey(row.url))) byFeed.get(feedOf(row))?.push(row);
  if (hourly) byFeed.set(HOURLY_FEED, live.filter((r) => /^fresh-/.test(r.src) && r.imported === today));
  const lines = [...silent];
  for (const [feed, rows] of byFeed) {
    const prior = history.filter((h) => h.feed === feed && h.date !== today).sort((a, b) => a.date.localeCompare(b.date)).slice(-(keep - 1)).map((h) => Number(h.rows));
    const runs = [...prior, rows.length];
    let zeros = 0;
    for (let i = runs.length - 1; i >= 0 && runs[i] === 0; i--) zeros++;
    const where = `in the career-ops folder: ${PACK_CHECKS[feed] ?? (feed === 'scan' ? 'node scan.mjs' : `node plugins.mjs run ${feed}`)}`;
    if (rows.length === 0 && zeroYield(prior)) {
      lines.push(`- ${feed}: 0 new rows today, ${prior.filter((n) => n > 0).length} of the last ${prior.length} runs had rows; check by hand ${where}`);
    } else if (zeros >= EMPTY_RUNS) {
      lines.push(`- ${feed}: EMPTY, no new rows in the last ${zeros} runs; check by hand ${where}`);
    }
    const noCompany = rows.filter((r) => EMPTY_COMPANY.has(String(r.company ?? '').trim().toLowerCase())).length;
    if (noCompany) lines.push(`- ${feed}: ${noCompany} new row(s) with an empty or null company`);
    const dirty = rows.filter((r) => ENTITY.test(r.title ?? '') || TAG.test(r.title ?? '')).length;
    if (dirty) lines.push(`- ${feed}: ${dirty} new row(s) with HTML entities or tags in the title`);
  }

  const all = [...history.filter((h) => !(h.date === today && byFeed.has(h.feed))), ...[...byFeed].map(([feed, rows]) => ({ date: today, feed, rows: String(rows.length) }))];
  const recent = all.filter((h) => [...new Set(all.filter((x) => x.feed === h.feed).map((x) => x.date))].sort().slice(-keep).includes(h.date));
  writeAtomic(historyFile, serializeTsv(HEADER, recent));
  return lines.length ? lines : ['- no feed flagged'];
}

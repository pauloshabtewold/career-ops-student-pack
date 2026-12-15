#!/usr/bin/env node
// Look-alike companies, as suggestions only: companies resembling the ones the student liked (applied to, heard back
// from, interviewed with, got an offer from, or scored 4.0 or more), from the words in what each company posts. Liked
// companies come from data/applications.md; the postings come from data/pipeline.md (every section, with its src=
// notes) and upstream's data/scan-history.tsv. Companies already in the tracker or in portals.yml are never suggested,
// and neither is a company data/blacklist.md names (merge-post's matchers: by company name, or by board domain for a
// domain-scoped row), nor a scan-history row skipped as blacklisted.
// Writes data/lookalike-suggestions.md and data/lookalike-boards.txt (one 'company<TAB>careers URL' line per suggestion
// whose postings sit on a board lib/ats-boards.mjs reads; the weekly ATS sweep audits those boards) and prints the list;
// nothing is added to portals.yml or the pipeline here. main returns the suggestions. The daily run calls it on Sundays. Zero model calls, no network.
// Usage: lookalike.mjs [--limit N] [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0, 2 usage.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { companyProfiles, likedCompanies, suggestLookalikes, suggestionLines } from '../lib/shared/lookalike.mjs';
import { trackedCompanies } from './ats-sweep.mjs';
import { boardOf } from '../lib/ats-boards.mjs';
import { blacklistDomainMatcher, blacklistMatcher } from './merge-post.mjs';

export const OUT_FILE = 'lookalike-suggestions.md';
export const BOARDS_FILE = 'lookalike-boards.txt';

const BOARD_HOME = Object.freeze({ greenhouse: (b) => `https://job-boards.greenhouse.io/${b.slug}`, lever: (b) => `https://jobs.lever.co/${b.slug}`, ashby: (b) => `https://jobs.ashbyhq.com/${b.slug}` });
// A board's careers URL: the board home for the three slug boards, else the posting URL's origin and first path part.
const careersUrlOf = (url, board) => BOARD_HOME[board.kind]?.(board) ?? (() => {
  const u = new URL(url);
  return `${u.origin}/${u.pathname.split('/').filter(Boolean)[0] ?? ''}`;
})();

// [{ company, careers_url }] for each suggestion with a posting on a supported board.
export function suggestionBoards(suggestions, records) {
  const out = [];
  for (const s of suggestions) {
    const rec = records.find((r) => r.company.toLowerCase() === s.company.toLowerCase() && boardOf(r.url));
    if (rec) out.push({ company: s.company, careers_url: careersUrlOf(rec.url, boardOf(rec.url)) });
  }
  return out;
}
const readIf = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');

// Tracker rows: | # | date | company | role | score | status | ...
export function trackerRows(text) {
  return String(text).split('\n').filter((l) => /^\|\s*\d+\s*\|/.test(l)).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())).map((c) => ({ company: c[2] ?? '', role: c[3] ?? '', score: c[4] ?? '', status: c[5] ?? '' }));
}

// Pipeline rows '- [ ] url | company | title | location | note: src=...' from every section.
export function pipelineRecords(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!/^- \[[ x!]\] /.test(line)) continue;
    const cells = line.replace(/^- \[[ x!]\] /, '').split(' | ').map((c) => c.trim());
    const note = cells.find((c) => c.startsWith('note:')) ?? '';
    const src = /\bsrc=([^;\s]+)/.exec(note)?.[1] ?? '';
    if (cells[1] && cells[2]) out.push({ company: cells[1], title: cells[2], source: src, url: cells[0] });
  }
  return out;
}

// scan-history.tsv rows read by header name (url, first_seen, portal, title, company, ...).
export function historyRecords(text) {
  const [head, ...rows] = String(text).split('\n').filter((l) => l.trim());
  if (!head) return [];
  const cols = head.split('\t');
  const at = (name) => cols.indexOf(name);
  return rows.map((r) => r.split('\t')).filter((c) => !/blacklist/i.test(c[at('status')] ?? '')).map((c) => ({ company: c[at('company')] ?? '', title: c[at('title')] ?? '', source: c[at('portal')] ?? '', url: c[at('url')] ?? '' })).filter((r) => r.company && r.title);
}

export function lookalikes({ dataDir, root, portalsFile = join(root, 'portals.yml'), limit = 10 }) {
  const tracker = trackerRows(readIf(join(dataDir, 'applications.md')));
  const liked = likedCompanies(tracker);
  const blacklistText = readIf(join(dataDir, 'blacklist.md'));
  const blocked = blacklistMatcher(blacklistText);
  const blockedDomain = blacklistDomainMatcher(blacklistText);
  const records = [...pipelineRecords(readIf(join(dataDir, 'pipeline.md'))), ...historyRecords(readIf(join(dataDir, 'scan-history.tsv')))].filter((r) => !blocked(r.company) && !blockedDomain(r.url));
  const exclude = [...tracker.map((t) => t.company), ...trackedCompanies(readIf(portalsFile)).map((c) => c.name)];
  const suggestions = suggestLookalikes({ liked, profiles: companyProfiles(records), exclude, limit });
  return { liked, suggestions, boards: suggestionBoards(suggestions, records) };
}

export function report({ today, liked, suggestions }) {
  const lines = [`# Look-alike companies, ${today}`, '', 'Suggestions only: companies whose postings look like the ones you liked. Say which to add and they go into portals.yml or your target list.', ''];
  if (!liked.length) lines.push('No liked companies yet: applied, replied, interview, offer or a 4.0+ score in the tracker starts this list.');
  else if (!suggestions.length) lines.push(`Liked: ${liked.map((l) => l.company).join(', ')}. No company in the postings seen so far shares enough with them yet.`);
  else lines.push(`Liked: ${liked.map((l) => l.company).join(', ')}.`, '', ...suggestionLines(suggestions));
  return `${lines.join('\n')}\n`;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: { limit: 'int' } });
  if (flags.limit !== undefined && !(Number.isInteger(flags.limit) && flags.limit > 0)) throw new UsageError('--limit expects a positive whole number');
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = await loadStudentConfig({ root: paths.root }).catch(() => null);
  const today = createClock({ today: flags.today, timezone: config?.timezone }).today();
  const res = lookalikes({ dataDir: paths.dataDir, root: paths.root, portalsFile: paths.portalsFile, limit: flags.limit ?? 10 });
  const text = report({ today, ...res });
  writeFileSync(join(paths.dataDir, OUT_FILE), text);
  writeFileSync(join(paths.dataDir, BOARDS_FILE), res.boards.map((b) => `${b.company.replace(/\t/g, ' ')}\t${b.careers_url}\n`).join(''));
  const say = deps.say ?? ((l) => console.log(l));
  say(`lookalike: ${res.suggestions.length} suggestion(s) from ${res.liked.length} liked compan${res.liked.length === 1 ? 'y' : 'ies'}; data/${OUT_FILE}`);
  for (const l of suggestionLines(res.suggestions)) say(l);
  return res.suggestions;
}

if (isMain(import.meta.url)) await runCli(() => main());

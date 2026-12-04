// Shared module. Source of truth: career-ops-student-pack lib/shared/board-proposals.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The weekly full ATS sweep (upstream scan-ats-full.mjs) finds fresh postings that match the title and location filters
// on every public board it can list. This module turns those postings into board proposals: the employer boards that
// carried a match and are not in portals.yml yet, ranked by how many matches each carried. With auto_add on, the boards
// that pass the audit with 2 or more matches are added to portals.yml on their own (at most AUTO_ADD_WEEKLY_CAP in any 7
// days); the rest stay proposals until the user says which to add. It also writes the audit file upstream
// audit-portals.mjs reads and joins its verdicts back onto the proposals. Apart from addSweepBoards, which writes portals.yml
// and the sweep-added ledger, it takes data as inputs and reads no file.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const compact = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Workday puts an optional locale segment before the site name (/en-US/External/job/...).
const LOCALE = /^[a-z]{2}(-[A-Za-z]{2})?$/;

// { kind, slug, careers_url } for a posting or careers URL on a board host the sweep reads, else the URL's origin as
// a board of kind 'site'. null for a URL that does not parse.
export function boardOf(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  const first = parts[0] ?? '';
  if (/^(job-boards|boards)\.greenhouse\.io$/.test(host) && first) return { kind: 'greenhouse', slug: first.toLowerCase(), careers_url: `https://job-boards.greenhouse.io/${first}` };
  if (/^jobs\.(eu\.)?lever\.co$/.test(host) && first) return { kind: 'lever', slug: first.toLowerCase(), careers_url: `https://${host}/${first}` };
  if (host === 'jobs.ashbyhq.com' && first) return { kind: 'ashby', slug: first.toLowerCase(), careers_url: `https://jobs.ashbyhq.com/${first}` };
  if (/\.myworkdayjobs\.com$/.test(host)) {
    const site = LOCALE.test(first) ? parts[1] : first;
    if (site) return { kind: 'workday', slug: `${host.split('.')[0]}/${site}`.toLowerCase(), careers_url: `https://${host}/${site}` };
  }
  if (/\.bamboohr\.com$/.test(host)) return { kind: 'bamboohr', slug: host.split('.')[0], careers_url: `https://${host}/careers` };
  if (host === 'apply.workable.com' && first) return { kind: 'workable', slug: first.toLowerCase(), careers_url: `https://apply.workable.com/${first}` };
  if (/\.icims\.com$/.test(host)) return { kind: 'icims', slug: host.split('.')[0], careers_url: `https://${host}/jobs` };
  if (host === 'join.com' && first === 'companies' && parts[1]) return { kind: 'join', slug: parts[1].toLowerCase(), careers_url: `https://join.com/companies/${parts[1]}` };
  return { kind: 'site', slug: host, careers_url: `${u.protocol}//${host}` };
}

const keyOf = (board) => (board ? `${board.kind}:${board.slug}` : '');

const hostOf = (url) => {
  try {
    return new URL(String(url)).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return '';
  }
};

// Whether a URL's host is one of the blocked domains or under one, as upstream scan.mjs findBlacklistEntry matches a
// domain row: ibm.com covers jobs.ibm.com, never notibm.com.
export function domainBlocked(url, domains = []) {
  const host = hostOf(url);
  return Boolean(host) && domains.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * offers: scan-ats-full --json offers [{ company, title, url, location, source }]; tracked: portals.yml entries
 * [{ name, careers_url }]; blocked: company names never to propose (the do-not-apply list); blockedDomains: its domain
 * rows (blacklistDomains), matched against the posting and board hosts. titleOk(title), when given, is the host's level
 * check: only postings it passes count as matches, so a board is never proposed (or auto-added) on senior postings
 * that only matched the title filter's field words. Returns proposals
 * [{ company, kind, careers_url, key, matches, titles, locations, sources }] for boards neither tracked by board nor by
 * company name, most matches first, at most `limit`.
 */
// Titles above entry level. Used by each host's titleOk alongside its early-career wording, because a field word such as
// "Data Scientist" in portals.yml title_filter matches a Senior Data Scientist posting just as well.
export const SENIOR_TITLE = /\b(senior|sr|staff|principal|lead|manager|director|head|vp|vice president|architect|distinguished|fellow)\b|\b(ii|iii|iv)\b/i;

export function proposeBoards({ offers = [], tracked = [], blocked = [], blockedDomains = [], limit = 25, samples = 3, titleOk = null }) {
  const trackedKeys = new Set(tracked.map((t) => keyOf(boardOf(t?.careers_url))).filter(Boolean));
  const trackedNames = new Set([...tracked.map((t) => compact(t?.name)), ...blocked.map(compact)].filter(Boolean));
  const byKey = new Map();
  for (const o of offers) {
    const board = boardOf(o?.url);
    const company = squash(o?.company);
    if (!board || !company || board.kind === 'site') continue;
    const key = keyOf(board);
    if (trackedKeys.has(key) || trackedNames.has(compact(company))) continue;
    if (domainBlocked(o.url, blockedDomains) || domainBlocked(board.careers_url, blockedDomains)) continue;
    if (titleOk && !titleOk(String(o.title ?? ''))) continue;
    const p = byKey.get(key) ?? { company, kind: board.kind, careers_url: board.careers_url, key, matches: 0, titles: [], locations: [], sources: [] };
    p.matches += 1;
    const title = squash(o.title);
    if (title && p.titles.length < samples && !p.titles.includes(title)) p.titles.push(title);
    const loc = squash(o.location);
    if (loc && p.locations.length < samples && !p.locations.includes(loc)) p.locations.push(loc);
    const src = squash(o.source);
    if (src && !p.sources.includes(src)) p.sources.push(src);
    byKey.set(key, p);
  }
  return [...byKey.values()].sort((a, b) => b.matches - a.matches || a.company.localeCompare(b.company)).slice(0, limit);
}

// data/blacklist.md rows as upstream scan.mjs parseBlacklist reads them: | Company | Since | Scope | Reason |, where a
// blank or unknown Scope means company and only 'domain' makes the first cell a hostname suffix. The header row and
// --- rows are skipped.
function blacklistRows(text) {
  const rows = [];
  for (const line of String(text ?? '').replace(/\r/g, '').split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.trim().split('|').map(squash);
    const first = cells[1] ?? '';
    if (!first || /^(company|:?-+:?)$/i.test(first)) continue;
    rows.push({ value: first, scope: (cells[3] ?? '').toLowerCase() === 'domain' ? 'domain' : 'company' });
  }
  return rows;
}

// Company names from the company-scope rows; a domain row is not a name, so 'ibm.com' never becomes a name key.
export function blacklistNames(text) {
  return blacklistRows(text).filter((r) => r.scope === 'company').map((r) => r.value);
}

// Hostname suffixes from the domain-scope rows, lowercased, without a trailing dot.
export function blacklistDomains(text) {
  return blacklistRows(text).filter((r) => r.scope === 'domain').map((r) => r.value.toLowerCase().replace(/\.$/, '')).filter(Boolean);
}

// A fixed constant rather than a config key: the weekly cap is a hard limit, so a key could only be dead config or a way
// past it.
export const AUTO_ADD_WEEKLY_CAP = 25;
const DAY_MS = 86400000;
const AUTO_ADD_VERDICTS = ['ok', 'small'];
const LEDGER_HEADER = 'date\tkey\tcompany\tcareers_url';

// Rows of the sweep-added ledger (date, key, company, careers_url tab-separated, one header line).
export function parseSweepLedger(text) {
  return String(text ?? '').split('\n').filter((l) => l.trim() && l !== LEDGER_HEADER).map((l) => {
    const [date = '', key = '', company = '', careers_url = ''] = l.split('\t');
    return { date, key, company, careers_url };
  });
}

// The ledger text with one row per added proposal appended; the header is written once.
export function sweepLedgerText(prevText, added, date) {
  const prev = String(prevText ?? '');
  const head = prev.trim() ? `${prev}${prev.endsWith('\n') ? '' : '\n'}` : `${LEDGER_HEADER}\n`;
  const cell = (s) => squash(s).replace(/\t/g, ' ');
  return `${head}${added.map((p) => `${date}\t${p.key}\t${cell(p.company)}\t${p.careers_url}\n`).join('')}`;
}

/**
 * The proposals to add to portals.yml on their own: audit verdict ok or small (audit-portals cannot tell a parent
 * company's board from the right one, so an empty or erroring board is the only kind it can screen out), at least
 * minMatches matches, company and board host not blocked, and neither key nor company in the ledger, so a board the user deleted never
 * comes back. At most AUTO_ADD_WEEKLY_CAP minus the ledger adds dated within the last 7 days ending today.
 */
export function pickAutoAdds({ proposals = [], ledger = [], today, blocked = [], blockedDomains = [], minMatches = 2 }) {
  return eligibleAdds({ proposals, ledger, blocked, blockedDomains, minMatches }, Math.max(0, AUTO_ADD_WEEKLY_CAP - recentAdds(ledger, today)));
}

// Ledger adds dated within the last 7 days ending today.
function recentAdds(ledger, today) {
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  return ledger.filter((r) => {
    const ms = Date.parse(`${r.date}T00:00:00Z`);
    return Number.isFinite(ms) && todayMs - ms >= 0 && todayMs - ms < 7 * DAY_MS;
  }).length;
}

// The eligible proposals in order, at most room of them (Infinity counts the boards the cap would hold back).
function eligibleAdds({ proposals, ledger, blocked, blockedDomains, minMatches }, room) {
  const blockedNames = new Set(blocked.map(compact).filter(Boolean));
  const seenKeys = new Set(ledger.map((r) => r.key).filter(Boolean));
  const seenNames = new Set(ledger.map((r) => compact(r.company)).filter(Boolean));
  const picked = [];
  for (const p of proposals) {
    if (picked.length >= room) break;
    if (!AUTO_ADD_VERDICTS.includes(p?.audit?.verdict) || !(p.matches >= minMatches)) continue;
    const name = compact(p.company);
    if (blockedNames.has(name) || domainBlocked(p.careers_url, blockedDomains) || seenKeys.has(p.key) || seenNames.has(name)) continue;
    picked.push(p);
    seenKeys.add(p.key);
    seenNames.add(name);
  }
  return picked;
}

// tracked_companies entry lines for added boards, in the form research-sources writes (name quoted, URL bare).
export function sweepEntryLines(proposals) {
  return proposals.flatMap((p) => [`  - name: ${JSON.stringify(p.company)}`, `    careers_url: ${p.careers_url}`, '    enabled: true']);
}

// The marked portals.yml block the sweep writes its boards into.
export const SWEEP_BLOCK = 'sweep_companies';

/**
 * Adds the eligible proposals (pickAutoAdds) to the sweep_companies block of portalsFile and appends them to the
 * sweep-added ledger at ledgerFile. tag is the host's block tag ('student-pack' or 'career-ops-v2'); portalsBlock is the
 * host's import of portals-block.mjs (blockLines, writePortalsBlockFile), passed in because a shared module imports only
 * node: builtins. The block is rebuilt from the portals.yml text read at write time, so entries already in it, and every
 * line outside it, stay. validate(after, before, addedCount) is the host's check of the new text (writePortalsBlockFile): a reason
 * it returns leaves portals.yml and the ledger unchanged. Returns { added, line }: added is [] when nothing was eligible,
 * portals.yml is missing, it holds a tracked_companies value the block writer must not touch (a flow-style list) or the
 * validator refused the text, and line says why.
 */
export function addSweepBoards({ ledgerFile, portalsFile, proposals, blocked, blockedDomains = [], today, tag, portalsBlock, validate = null }) {
  const ledgerText = existsSync(ledgerFile) ? readFileSync(ledgerFile, 'utf8') : '';
  const ledger = parseSweepLedger(ledgerText);
  const picks = pickAutoAdds({ proposals, ledger, today, blocked, blockedDomains });
  if (!picks.length) {
    // An empty pick has two causes: no board was eligible, or the weekly cap is used up and held the eligible ones.
    const held = eligibleAdds({ proposals, ledger, blocked, blockedDomains, minMatches: 2 }, Infinity).length;
    if (held) return { added: [], line: `ats-sweep: weekly cap of ${AUTO_ADD_WEEKLY_CAP} reached (${recentAdds(ledger, today)} added in the last 7 days); ${held} board(s) passed the audit and were held by the cap` };
    return { added: [], line: 'ats-sweep: no board passed the audit with 2 or more matches this week' };
  }
  if (!existsSync(portalsFile)) return { added: [], line: `ats-sweep: portals.yml is missing; ${picks.length} board(s) not added` };
  const res = portalsBlock.writePortalsBlockFile(portalsFile, SWEEP_BLOCK, 'tracked_companies', (text) => [...portalsBlock.blockLines(text, SWEEP_BLOCK, tag), ...sweepEntryLines(picks)], tag, validate ? (after, before) => validate(after, before, picks.length) : null);
  if (res.refused) return { added: [], line: `ats-sweep: portals.yml not changed (${res.refused}); ${picks.length} board(s) not added` };
  if (res.kept) return { added: [], line: `ats-sweep: portals.yml tracked_companies is not a block list the sweep can extend; ${picks.length} board(s) not added` };
  writeFileSync(ledgerFile, sweepLedgerText(ledgerText, picks, today));
  return { added: picks, line: `ats-sweep: ${picks.length} board(s) added to portals.yml (${tag} ${SWEEP_BLOCK} block)` };
}

// The company names the weekly sweep added that the digest has not reported yet: state is the sweep's state file
// (ats-sweep.json), since the last digest of an earlier day in ms (NaN when there was none). The added list stays in the
// state file after a later sweep that added nothing; addedAt names the sweep that did, so only that sweep's list counts.
export function sweepAddedSince(state, since) {
  const added = Array.isArray(state?.added) ? state.added : [];
  if (!added.length || state.addedAt !== state.lastDate) return [];
  return !Number.isFinite(since) || Date.parse(state.lastEnd) > since ? added : [];
}

// A portals file holding only the proposals, for audit-portals.mjs --file. JSON strings are valid YAML scalars.
export function auditFileText(proposals) {
  const lines = ['# Board proposals from the weekly ATS sweep; not the user portals.yml.', 'tracked_companies:'];
  for (const p of proposals) lines.push(`  - name: ${JSON.stringify(p.company)}`, `    careers_url: ${JSON.stringify(p.careers_url)}`, '    enabled: true');
  if (!proposals.length) lines[1] = 'tracked_companies: []';
  return `${lines.join('\n')}\n`;
}

// audit-portals.mjs --json prints rows, or { rows, drops } with --baseline. Each proposal gains audit: { verdict, count,
// detail } from the row for its own board (same careers_url), else from the row of the same name when no other
// proposal shares that name, else null: one company can have boards on two ATSes, and a name alone cannot say which.
export function withAudit(proposals, auditJson) {
  const rows = Array.isArray(auditJson) ? auditJson : (Array.isArray(auditJson?.rows) ? auditJson.rows : []);
  const named = (name) => proposals.filter((p) => compact(p.company) === compact(name)).length;
  return proposals.map((p) => {
    const row = rows.find((r) => r?.careers_url && r.careers_url === p.careers_url)
      ?? (named(p.company) === 1 ? rows.find((r) => compact(r?.name) === compact(p.company)) : undefined);
    return { ...p, audit: row ? { verdict: String(row.verdict ?? ''), count: Number.isFinite(row.count) ? row.count : null, detail: squash(row.detail) } : null };
  });
}

// A sweep cut short (the time limit's partial JSON, or an outage stop) says how far it got; boards after that point
// were not read this week.
function partialNote(sweep) {
  if (!sweep.stoppedEarly && !sweep.stoppedByOutage) return '';
  const of = Number.isFinite(sweep.companiesAvailable) ? ` of ${sweep.companiesAvailable}` : '';
  return ` Partial sweep: it stopped after ${sweep.companiesScanned ?? '?'}${of} boards (${sweep.stoppedByOutage ? 'a board host outage' : 'the time limit'}); the boards after that point were not read this week.`;
}

const MANUAL_NOTE = 'Nothing here is added on its own. Say which boards to add and they go into portals.yml.';
const AUTO_NOTE = `Boards that pass the audit with 2 or more matches are added to portals.yml on their own (sweep_companies block, at most ${AUTO_ADD_WEEKLY_CAP} a week); delete a line to remove a board and it is not added again. Say which of the rest to add.`;

// Markdown for the user: the boards added on their own (autoAdd), a table of the proposals with their audit verdicts,
// then the portals.yml lines to paste for any they accept. Boards whose audit says empty, error or no-provider are
// listed but left out of the paste block.
export function proposalsMarkdown({ date, proposals, sweep = {}, autoAdd = false, added = [] }) {
  const usable = (p) => !p.audit || ['ok', 'small'].includes(p.audit.verdict);
  const lines = [`# Board proposals, ${date}`, '', `From the weekly ATS sweep: ${sweep.companiesScanned ?? '?'} boards read, ${sweep.postingsKept ?? '?'} matching postings, ${proposals.length} boards not in portals.yml.${partialNote(sweep)}`, '', autoAdd ? AUTO_NOTE : MANUAL_NOTE, ''];
  if (autoAdd && added.length) {
    lines.push('## Added to portals.yml', '');
    for (const p of added) lines.push(`- ${p.company.replace(/\|/g, '/')}: ${p.careers_url}`);
    lines.push('');
  }
  if (!proposals.length) return `${[...lines, 'No new boards this week.'].join('\n')}\n`;
  lines.push('| # | Company | ATS | Matches | Audit | Sample titles |', '| - | - | - | - | - | - |');
  proposals.forEach((p, i) => {
    const audit = p.audit ? `${p.audit.verdict}${p.audit.count == null ? '' : ` (${p.audit.count})`}` : 'not audited';
    lines.push(`| ${i + 1} | ${p.company.replace(/\|/g, '/')} | ${p.kind} | ${p.matches} | ${audit} | ${p.titles.join('; ').replace(/\|/g, '/')} |`);
  });
  const paste = proposals.filter(usable);
  lines.push('', '## portals.yml lines for accepted boards', '', '```yaml');
  for (const p of paste) lines.push(`  - name: ${JSON.stringify(p.company)}`, `    careers_url: ${JSON.stringify(p.careers_url)}`, '    enabled: true');
  lines.push('```', '');
  return `${lines.join('\n')}\n`;
}

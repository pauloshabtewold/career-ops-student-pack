// Shared module. Source of truth: career-ops-student-pack lib/shared/board-proposals.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The weekly full ATS sweep (upstream scan-ats-full.mjs) finds fresh postings that match the title and location filters
// on every public board it can list. This module turns those postings into board proposals: the employer boards that
// carried a match and are not in portals.yml yet, ranked by how many matches each carried. Proposals are only that: a
// board reaches portals.yml when the user says so. It also writes the audit file upstream audit-portals.mjs reads and
// joins its verdicts back onto the proposals. It takes data as inputs and reads no file.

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

/**
 * offers: scan-ats-full --json offers [{ company, title, url, location, source }]; tracked: portals.yml entries
 * [{ name, careers_url }]; blocked: company names never to propose (the do-not-apply list). Returns proposals
 * [{ company, kind, careers_url, key, matches, titles, locations, sources }] for boards neither tracked by board nor by
 * company name, most matches first, at most `limit`.
 */
export function proposeBoards({ offers = [], tracked = [], blocked = [], limit = 25, samples = 3 }) {
  const trackedKeys = new Set(tracked.map((t) => keyOf(boardOf(t?.careers_url))).filter(Boolean));
  const trackedNames = new Set([...tracked.map((t) => compact(t?.name)), ...blocked.map(compact)].filter(Boolean));
  const byKey = new Map();
  for (const o of offers) {
    const board = boardOf(o?.url);
    const company = squash(o?.company);
    if (!board || !company || board.kind === 'site') continue;
    const key = keyOf(board);
    if (trackedKeys.has(key) || trackedNames.has(compact(company))) continue;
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

// Markdown for the user: a table of the proposals with their audit verdicts, then the portals.yml lines to paste for any
// they accept. Boards whose audit says empty, error or no-provider are listed but left out of the paste block.
export function proposalsMarkdown({ date, proposals, sweep = {} }) {
  const usable = (p) => !p.audit || ['ok', 'small'].includes(p.audit.verdict);
  const lines = [`# Board proposals, ${date}`, '', `From the weekly ATS sweep: ${sweep.companiesScanned ?? '?'} boards read, ${sweep.postingsKept ?? '?'} matching postings, ${proposals.length} boards not in portals.yml.${partialNote(sweep)}`, '', 'Nothing here is added on its own. Say which boards to add and they go into portals.yml.', ''];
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

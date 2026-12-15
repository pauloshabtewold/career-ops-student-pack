// Shared module. Source of truth: career-ops-student-pack lib/shared/inbox-proposals.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Open status proposals from the inbox step. A mail the inbox step does not act on by itself (an ATS-relayed rejection,
// an invite the rules and the agent did not all agree on) becomes a proposal; it is kept in <data dir>/inbox-proposals.json
// until the user accepts or dismisses it, and every digest lists the open ones (each repo's after-apply due prints
// proposalLines). Accepting one is the user's own word, and each repo applies it through set-status. A proposal holds the
// company, role, tracker row, proposed status, the fixed reason phrase and the mail id: never mail text.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const PROPOSALS_FILE = 'inbox-proposals.json';
// Statuses a proposal can carry; a 'check by hand' line with no status is not kept, as there is nothing to accept.
export const PROPOSAL_STATUSES = Object.freeze(['Rejected', 'Interview', 'Assessment', 'Offer', 'Responded']);

const flat = (s, n = 160) => String(s ?? '').replace(/[\p{Cc}|]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const lower = (s) => flat(s).toLowerCase();

export const proposalId = ({ company, num, status, mail }) => createHash('sha256').update(`${lower(company)}|${num ?? ''}|${status}|${mail ?? ''}`).digest('hex').slice(0, 8);

/** The stored proposals ([] when the file is missing or unreadable). */
export function readProposals(file) {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(v) ? v.filter((p) => p && typeof p.id === 'string') : [];
  } catch {
    return [];
  }
}

export function writeProposals(file, list) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

/**
 * addProposals(list, items, today) -> { list, added }. items: [{ company, role, num, status, reason, mail }]. An item
 * whose status is not a PROPOSAL_STATUSES value, or with no company, is skipped; so is one an open proposal already
 * holds (same company, row and status), so mail read again never lists the same proposal twice.
 */
export function addProposals(list, items, today) {
  const out = [...(list ?? [])];
  const added = [];
  for (const it of items ?? []) {
    if (!PROPOSAL_STATUSES.includes(it?.status) || !flat(it.company)) continue;
    const num = /^\d+$/.test(String(it.num ?? '')) ? String(it.num) : '';
    const dup = out.some((p) => p.state === 'open' && lower(p.company) === lower(it.company) && (p.num ?? '') === num && p.status === it.status);
    if (dup) continue;
    const p = { id: proposalId({ company: it.company, num, status: it.status, mail: it.mail }), company: flat(it.company), role: flat(it.role), num, status: it.status, reason: flat(it.reason, 200), mail: flat(it.mail, 64), since: today, state: 'open' };
    if (out.some((x) => x.id === p.id)) continue;
    out.push(p);
    added.push(p);
  }
  return { list: out, added };
}

export const openProposals = (list) => (list ?? []).filter((p) => p.state === 'open');

/**
 * resolveProposal(list, id, state, today) -> { list, proposal } with the open proposal marked state ('accepted' or
 * 'dismissed') on today, or { list, proposal: null } when no open proposal has that id.
 */
export function resolveProposal(list, id, state, today, extra = {}) {
  let proposal = null;
  const out = (list ?? []).map((p) => {
    if (p.id !== id || p.state !== 'open') return p;
    proposal = { ...p, ...extra, state, resolved: today };
    return proposal;
  });
  return { list: out, proposal };
}

/** One digest line per open proposal; cmd is the repo's inbox.mjs invocation. */
export function proposalLines(list, cmd) {
  return openProposals(list).map((p) => `proposal: open ${p.id} ${p.company}${p.role ? ` | ${p.role}` : ''}${p.num ? ` | #${p.num}` : ''} | ${p.status} (since ${p.since}): ${p.reason || 'check by hand'}; accept: ${cmd} accept ${p.id}${p.num ? '' : ' --row N'}, or ${cmd} dismiss ${p.id}`);
}

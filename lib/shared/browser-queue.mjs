// Shared module. Source of truth: career-ops-student-pack lib/shared/browser-queue.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Order and wording of the browser queue: the browser work a live session does in the user's own Chrome. The queue only
// lists and orders work; every click, fill, submit and send happens in the session behind the gate each item names.
// Pure: no file, clock or network access.

// Replies come before sends because a stop request read in a reply must be logged before any send check runs; filling
// approved applications and approved sends are the session's main work; the remaining reads are catch-up.
export const KINDS = Object.freeze([
  Object.freeze({ kind: 'guard', label: 'LinkedIn guard' }),
  Object.freeze({ kind: 'replies', label: 'read outreach replies' }),
  Object.freeze({ kind: 'fill', label: 'approved application ready to fill' }),
  Object.freeze({ kind: 'send', label: 'approved message' }),
  Object.freeze({ kind: 'form', label: 'read an application form' }),
  Object.freeze({ kind: 'read', label: 'catch-up read' }),
]);

export const NOTHING_WAITING = 'browser queue: nothing waiting';
// A begin token is good for one done within the hour; a page read later than that needs a new begin (and budget).
export const TOKEN_TTL_MS = 3600000;
const TARGET_CHARS = 120;

// The budget action each LinkedIn read spends; begin logs it before the page opens, so a read that fails after the
// page opens still counts against the budget and a session cannot read LinkedIn unbudgeted.
export const LINKEDIN_READS = Object.freeze({
  'linkedin-fresh': 'linkedin.fresh_search',
  'linkedin-fast-lane': 'linkedin.fast_lane_read',
  'linkedin-messages': 'linkedin.inbox_read',
  'linkedin-accepted': 'linkedin.inbox_read',
  'contacts:*': 'linkedin.contact_search',
  guard: 'linkedin.guard_probe',
});
export const CONTACTS_ACTION = LINKEDIN_READS['contacts:*'];

// The budget action an item id spends, or null when it is not a LinkedIn read begin can start.
export function linkedinAction(id) {
  const key = String(id ?? '');
  if (key === 'contacts:*') return null;
  if (Object.hasOwn(LINKEDIN_READS, key)) return LINKEDIN_READS[key];
  return key.startsWith('contacts:') && key.length > 'contacts:'.length ? CONTACTS_ACTION : null;
}

// True when the URL's host is linkedin.com or one of its subdomains.
export function onLinkedin(url) {
  try {
    const host = new URL(String(url ?? '')).hostname.toLowerCase();
    return host === 'linkedin.com' || host.endsWith('.linkedin.com');
  } catch {
    return false;
  }
}

// Whether a skipped read can be listed as a plain gate. A LinkedIn page that begin cannot start (no linkedinAction for
// its id) would be read with no acknowledgement check, no guard and no budget row, so it is never listed.
export const listableSkip = (skip) => Boolean(linkedinAction(skip?.id)) || !onLinkedin(skip?.url);

const kindIndex = (kind) => {
  const i = KINDS.findIndex((k) => k.kind === kind);
  return i < 0 ? KINDS.length : i;
};
const labelOf = (kind) => KINDS.find((k) => k.kind === kind)?.label ?? kind;

// Items { id, kind, target, gate, held, reason } in KINDS order, stable inside a kind.
export function orderItems(items = []) {
  return items.map((item, i) => ({ item, i })).sort((a, b) => kindIndex(a.item.kind) - kindIndex(b.item.kind) || a.i - b.i).map(({ item }) => item);
}

const cap = (s, n) => {
  const text = String(s ?? '').replace(/\s+/g, ' ').trim();
  return text.length > n ? `${text.slice(0, n - 3)}...` : text;
};

// The numbered list a session works top to bottom; each item ends with what to do, or why it is held.
export function renderQueue(items = []) {
  const ordered = orderItems(items);
  if (!ordered.length) return NOTHING_WAITING;
  const lines = [];
  ordered.forEach((item, i) => {
    lines.push(`${i + 1}. [${labelOf(item.kind)}] ${cap(item.target, TARGET_CHARS)} (${item.id})`);
    lines.push(item.held ? `   held: ${item.reason ?? 'held'}` : `   do: ${item.gate ?? ''}`);
  });
  const held = ordered.filter((item) => item.held).length;
  lines.push(`${ordered.length - held} to do, ${held} held`);
  return lines.join('\n');
}

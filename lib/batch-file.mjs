// One-page batches: data/batches/<date>-<kind>-<n>.md holds one numbered line per item (company, role, fit score,
// one-line letter or message preview, link; an application line adds the top missing requirements and the boxes the
// session ticks), at most approval_batch_max items per page, a "finish these yourself" section for jobs a CAPTCHA
// stopped, and the guided footer. An outreach page is approved in one reply; an application page is filled in a session
// and each item goes only after the student says submit at its summary (apply-gate.mjs). A JSON twin beside it keeps the
// items for batch.mjs and the browser queue, so the page itself stays short.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { withLockSync } from './dir-lock.mjs';
import { guidedFooter } from './next-step.mjs';
import { writeAtomic } from './tsv.mjs';

export const BATCH_DIR = 'batches';
export const PAGE_MAX = 10;
const PREVIEW_CHARS = 90;

const oneLine = (s, n) => {
  const flat = String(s ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n - 3)}...` : flat;
};

const VERB = { apply: 'fill', outreach: 'send', followup: 'send' };

// Item numbers (1-based) still open on the page: every item not on the finish-these-yourself list (an outreach approval
// can cover them; an application item is filled in a session).
export function approvable(batch) {
  const finish = new Set((batch.finishYourself ?? []).map((f) => f.link));
  return batch.items.flatMap((it, i) => (finish.has(it.link) ? [] : [i + 1]));
}

// The actions that end an application item's wait for a session: a submit row, a pending row (mid-submit) or a blocked
// row (the site refused the click, so the student finishes it).
const APPLY_TOUCHED = new Set(['apply.submit', 'apply.easy_apply', 'apply.pending', 'apply.blocked']);
const detailOf = (detail, key) => new RegExp(`(?:^|[;\\s])${key}=([^;\\s]*)`).exec(detail ?? '')?.[1];

// Item numbers (1-based) of an application batch still to fill in a session: no submit, pending or blocked row in the
// action log rows, and not on the finish-these-yourself list. No approval is involved. [] for an outreach batch.
export function unsubmittedItems(batch, rows = []) {
  if (batch?.kind !== 'apply') return [];
  const touched = new Set(rows.filter((r) => APPLY_TOUCHED.has(r.action) && detailOf(r.detail, 'batch') === batch.id).map((r) => Number(detailOf(r.detail, 'item'))));
  return approvable(batch).filter((n) => !touched.has(n));
}

// Markdown page for one batch: header, then one line per item.
export function renderBatch(batch) {
  const verb = VERB[batch.kind] ?? 'approve';
  const lines = [`# Batch ${batch.id} (${batch.kind})`, ''];
  batch.items.forEach((it, i) => {
    const fit = typeof it.score === 'number' ? `fit ${it.score.toFixed(1)}` : 'fit n/a';
    lines.push(`${i + 1}. ${it.company} | ${it.role} | ${fit} | "${oneLine(it.preview, PREVIEW_CHARS)}" | ${it.link}`);
    // The top missing requirements daily triage found (the row's missing= note), so the student knows the gaps first.
    const missing = (Array.isArray(it.missing) ? it.missing : []).slice(0, 3);
    if (missing.length) lines.push(`   missing: ${missing.join(' / ')}`);
    if (it.ticks?.length) lines.push(`   boxes the session ticks and shows in the summary: ${it.ticks.join(', ')}`);
    // One of the student's first applications: everything that goes out is shown in full before it goes.
    if (it.full) lines.push(`   read in full before ${batch.kind === 'apply' ? 'you say submit' : 'approving'}: ${it.full}`);
  });
  if (!batch.items.length) lines.push('(no items)');
  if (batch.finishYourself?.length) {
    lines.push('', '## Finish these yourself', '');
    for (const f of batch.finishYourself) lines.push(`- ${f.company} | ${f.role} | ${f.link} (${f.reason ?? 'CAPTCHA'})`);
  }
  // A page with nothing left open (its only job hit a CAPTCHA) must not ask for anything.
  const open = approvable(batch).length;
  const next = !open
    ? { step: `nothing to approve in this batch; finish the jobs listed above in your own browser`, prompt: 'done, check again', why: 'every job on this page is yours to finish, and nothing goes out from it.' }
    : batch.kind === 'apply'
      ? { step: 'fill these in a session; nothing is submitted until you say submit after the summary', prompt: 'fill my applications', why: "I'll fill each form in your own Chrome, ask only what is blank, and show you a summary; each one goes only after you say submit." }
      : { step: `${verb} this batch`, prompt: `${verb} all, or all except 3, 7`, why: 'nothing is submitted or sent until you approve it, and only the items you approve go out.' };
  lines.push('', ...guidedFooter(next), '');
  return lines.join('\n');
}

const jsonFile = (dataDir, id) => join(dataDir, BATCH_DIR, `${id}.json`);
const mdFile = (dataDir, id) => join(dataDir, BATCH_DIR, `${id}.md`);

function save(dataDir, batch) {
  writeAtomic(jsonFile(dataDir, batch.id), `${JSON.stringify(batch, null, 2)}\n`);
  writeAtomic(mdFile(dataDir, batch.id), renderBatch(batch));
}

// Batches stored under dataDir; empty when the directory does not exist.
export function listBatches(dataDir) {
  const dir = join(dataDir, BATCH_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
}

// Batch by id, or null when absent.
export function readBatch(dataDir, id) {
  const file = jsonFile(dataDir, id);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

// Splits items into pages of at most pageMax and writes each as its own batch; returns the batch ids.
export function writeBatches(dataDir, { date, kind, items, finishYourself = [], pageMax = PAGE_MAX }) {
  const taken = new Set(listBatches(dataDir));
  let n = 1;
  const nextId = () => {
    while (taken.has(`${date}-${kind}-${n}`)) n++;
    const id = `${date}-${kind}-${n}`;
    taken.add(id);
    return id;
  };
  const pages = [];
  for (let i = 0; i < Math.max(items.length, finishYourself.length ? 1 : 0); i += pageMax) pages.push(items.slice(i, i + pageMax));
  return pages.map((page, i) => {
    const batch = { id: nextId(), date, kind, items: page, finishYourself: i === 0 ? finishYourself : [], approved: null };
    save(dataDir, batch);
    return batch.id;
  });
}

// Applies change to the stored batch under the batch file's lock, so an approval and a CAPTCHA move running at the same
// time never drop each other's change; throws when the batch does not exist.
export function updateBatch(dataDir, id, change) {
  const file = jsonFile(dataDir, id);
  if (!existsSync(file)) throw new Error(`no batch ${id}`);
  return withLockSync(file, () => {
    const batch = readBatch(dataDir, id);
    if (!batch) throw new Error(`no batch ${id}`);
    const next = change(batch);
    save(dataDir, next);
    return next;
  });
}

// A job stopped by a CAPTCHA or bot check joins the finish-yourself list with its link. Before approval it also leaves
// the numbered list; after approval the numbers stay as approved, because the logged approval names items by number.
// added (YYYY-MM-DD, today by default) lets the digest list a recent entry in full and fold older ones into a count.
export function addFinishYourself(dataDir, id, { company, role, link, reason = 'CAPTCHA', added = new Date().toISOString().slice(0, 10) }) {
  return updateBatch(dataDir, id, (b) => ({
    ...b,
    items: b.approved ? b.items : b.items.filter((it) => it.link !== link),
    finishYourself: [...(b.finishYourself ?? []).filter((f) => f.link !== link), { company, role, link, reason, added }],
  }));
}

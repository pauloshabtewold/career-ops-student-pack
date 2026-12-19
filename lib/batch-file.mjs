// One-page batches: data/batches/<date>-<kind>-<n>.md holds one numbered line per item (company, role, fit score,
// one-line letter or message preview, link; an application line adds the top missing requirements and the boxes the
// session ticks), at most approval_batch_max items per page, a "finish these yourself" section for jobs a CAPTCHA
// stopped, the items the self-check kept out with their fault, and the guided footer. An outreach page is approved in one
// reply; an application page is filled in a session and each item goes only after the student says submit at its
// summary (apply-gate.mjs). Item numbers never change for the life of a batch: a job a CAPTCHA stopped keeps its number
// and its line says "finish yourself", so "all except 3, 7" always means the page as first shown. An application line
// links its field table (label -> value source) and the filled-form screenshot once a session fill took one. A JSON twin
// beside it keeps the items for batch.mjs and the browser queue, so the page itself stays short.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { withLockSync } from './dir-lock.mjs';
import { guidedFooter } from './next-step.mjs';
import { writeAtomic } from './tsv.mjs';
import { keywordGapLines, keywordGapsAcross } from './shared/resume-checks.mjs';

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

// The actions that end an application item's wait for a session: a submit row, a pending row (mid-submit), a blocked
// row (the site refused the click, so the student finishes it) or a dropped row (apply-gate.mjs drop: the posting closed
// or the student gave the application up, so no session fills it).
const APPLY_TOUCHED = new Set(['apply.submit', 'apply.easy_apply', 'apply.pending', 'apply.blocked', 'apply.dropped']);
const detailOf = (detail, key) => new RegExp(`(?:^|[;\\s])${key}=([^;\\s]*)`).exec(detail ?? '')?.[1];

// Item numbers (1-based) of an application batch still to fill in a session: no submit, pending, blocked or dropped row
// in the action log rows, and not on the finish-these-yourself list. No approval is involved. [] for an outreach batch.
export function unsubmittedItems(batch, rows = []) {
  if (batch?.kind !== 'apply') return [];
  const touched = new Set(rows.filter((r) => APPLY_TOUCHED.has(r.action) && detailOf(r.detail, 'batch') === batch.id).map((r) => Number(detailOf(r.detail, 'item'))));
  return approvable(batch).filter((n) => !touched.has(n));
}

// Item numbers (1-based) of an application batch the site refused at the submit click (an apply.blocked row) and that no
// submit row has finished since: the student checks whether it went through and otherwise clicks Submit themselves, so
// the browser queue keeps listing it until they say "submitted". [] for an outreach batch.
export function blockedItems(batch, rows = []) {
  if (batch?.kind !== 'apply') return [];
  const mine = rows.filter((r) => detailOf(r.detail, 'batch') === batch.id);
  const itemsWith = (actions) => new Set(mine.filter((r) => actions.includes(r.action)).map((r) => Number(detailOf(r.detail, 'item'))));
  const blocked = itemsWith(['apply.blocked']);
  // A submit row ends the wait, and so does an apply.dropped row (apply-gate.mjs drop: the posting closed or the
  // application was given up), so no one has to say a false "submitted" to silence the line.
  const done = itemsWith(['apply.submit', 'apply.easy_apply', 'apply.dropped']);
  return batch.items.flatMap((_, i) => (blocked.has(i + 1) && !done.has(i + 1) ? [i + 1] : []));
}

// How long a finish-yourself entry for a job that is no batch item (fill-plan's kept-out form) counts as open, the same
// week the personal digest lists an entry in full.
export const FINISH_RECENT_DAYS = 7;
// The finish-these-yourself entries still open across batches, one per job link (the newest), each as { batchId, item,
// company, role, link, reason, added }: what the session-start count, the digest and the browser queue name. An entry is
// done once the action log holds a submit or dropped row for its job, by its batch item or its link: the user finished
// it and said "submitted" (applied.mjs), or gave it up (apply-gate.mjs drop). An entry for a job that is no item of its
// batch (a form fill-plan kept out) has no item a submit row can name, so it counts while added within days of today;
// fill-plan adds it again while the job still waits. item is null for such an entry.
const FINISH_DONE = new Set(['apply.submit', 'apply.easy_apply', 'apply.dropped']);
export function openFinishYourself(batches, rows = [], today = new Date().toISOString().slice(0, 10), days = FINISH_RECENT_DAYS) {
  const done = rows.filter((r) => FINISH_DONE.has(r.action));
  const doneItems = new Set(done.map((r) => `${detailOf(r.detail, 'batch')}#${Number(detailOf(r.detail, 'item'))}`));
  const doneLinks = new Set(done.map((r) => r.target).filter(Boolean));
  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
  const byLink = new Map();
  for (const b of batches) {
    if (!b) continue;
    for (const f of b.finishYourself ?? []) {
      const n = (b.items ?? []).findIndex((it) => it.link === f.link) + 1;
      const closed = doneLinks.has(f.link) || (n > 0 && doneItems.has(`${b.id}#${n}`));
      const recent = typeof f.added === 'string' && f.added >= cutoff;
      const prev = byLink.get(f.link);
      // A later batch's entry for the same job replaces an earlier one; a closed job stays closed.
      if (closed || (n === 0 && !recent)) {
        if (closed) byLink.set(f.link, null);
        continue;
      }
      if (prev === null) continue;
      if (!prev || String(f.added ?? '') >= String(prev.added ?? '')) byLink.set(f.link, { batchId: b.id, item: n || null, company: f.company, role: f.role, link: f.link, reason: f.reason, added: f.added });
    }
  }
  return [...byLink.values()].filter(Boolean);
}

const keptOut = (batch) => (batch.flags ?? []).filter((f) => f && typeof f === 'object');

// Markdown page for one batch: header, then one line per item.
export function renderBatch(batch) {
  const verb = VERB[batch.kind] ?? 'approve';
  const lines = [`# Batch ${batch.id} (${batch.kind})`, ''];
  const finishLinks = new Map((batch.finishYourself ?? []).map((f) => [f.link, f.reason ?? 'CAPTCHA']));
  batch.items.forEach((it, i) => {
    const fit = typeof it.score === 'number' ? `fit ${it.score.toFixed(1)}` : 'fit n/a';
    // A fast-lane pick says so on its line: it was posted on LinkedIn in the last day, so it is filled first. An Easy Apply
    // filler item also says the student clicks Submit application and that the employer has not confirmed the posting.
    const easy = it.kind === 'easy-apply' && it.via === 'easy-apply' ? '; Easy Apply: you click Submit application; not confirmed at the employer' : '';
    const lane = it.lane === 'fast24' ? ` | posted in last 24h${easy}` : '';
    lines.push(`${i + 1}. ${it.company} | ${it.role} | ${fit}${lane} | "${oneLine(it.preview, PREVIEW_CHARS)}" | ${it.link}`);
    if (finishLinks.has(it.link)) lines.push(`   finish yourself (${finishLinks.get(it.link)}); never submitted for you`);
    // The field table (where each value comes from) and the screenshot the session fill takes before the summary.
    if (it.fields) lines.push(`   fields: ${it.fields} | screenshot: ${it.shot ?? 'none yet (the session fill takes it before the summary)'}`);
    // The top missing requirements daily triage found (the row's missing= note), so the student knows the gaps first.
    const missing = (Array.isArray(it.missing) ? it.missing : []).slice(0, 3);
    if (missing.length) lines.push(`   missing: ${missing.join(' / ')}`);
    // The resume's own keyword gap (fill-plan resumeChecks): required terms cv.md never names, and ones the page fit cut.
    if (it.resumeMissing?.length) lines.push(`   missing (resume): ${it.resumeMissing.join(' / ')} (have you used it? add to cv.md only if true)`);
    if (it.resumeLeftOut?.length) lines.push(`   in cv.md, left out by the page fit: ${it.resumeLeftOut.join(' / ')}`);
    if (it.ticks?.length) lines.push(`   boxes the session ticks and shows in the summary: ${it.ticks.join(', ')}`);
    // One of the student's first applications: everything that goes out is shown in full before it goes.
    if (it.full) lines.push(`   read in full before ${batch.kind === 'apply' ? 'you say submit' : 'approving'}: ${it.full}`);
  });
  if (!batch.items.length) lines.push('(no items)');
  // The resume keyword gap of every item, merged: each required term cv.md never names is asked once, with how many of
  // these jobs require it, so an answer reaches cv.md before the session (the next prepare rebuilds the stale packages).
  const gaps = keywordGapsAcross(batch.items.map((it) => it.resumeMissing));
  if (gaps.length) lines.push('', '## Skills these postings require that cv.md never names', '', ...keywordGapLines(gaps, batch.items.length));
  // flags holds { company, role, fault } for each item the self-check kept out, and plain strings for notes about the
  // whole batch (the outreach claim check that ran on the drafting agent, SAME_AGENT_CHECK_NOTE), shown on their own.
  const kept = keptOut(batch);
  const notes = (batch.flags ?? []).filter((f) => typeof f === 'string');
  if (notes.length) {
    lines.push('', '## Notes on this batch', '');
    for (const note of notes) lines.push(`- ${note}`);
  }
  if (kept.length) {
    lines.push('', '## Kept out of this batch', '');
    for (const f of kept) lines.push(`- ${f.company} | ${f.role} | ${f.fault}`);
  }
  if (batch.finishYourself?.length) {
    lines.push('', '## Finish these yourself', '');
    // A finish-yourself entry with files (a Handshake package) names them, so the student uploads the tailored ones.
    const filesOf = (f) => (f.files?.resume ? ` | upload: ${[f.files.resume, f.files.cover].filter(Boolean).join(', ')}${f.files.base ? ' (your base resume; no tailored package)' : ''}` : '');
    for (const f of batch.finishYourself) {
      lines.push(`- ${f.company} | ${f.role} | ${f.link} (${f.reason ?? 'CAPTCHA'})${filesOf(f)}`);
      // A Handshake package among the first applications is read in full before it is uploaded, as a batch item is.
      if (f.full) lines.push(`   read in full before you upload it: ${f.full}`);
    }
  }
  // A page with nothing left open (its only job hit a CAPTCHA) must not ask for anything.
  const open = approvable(batch).length;
  const next = !open && !batch.finishYourself?.length && kept.length
    ? { step: 'nothing to approve in this batch', prompt: `why was ${kept[0].company} kept out?`, why: 'the self-check kept everything on this page out, and nothing goes out from it.' }
    : !open
    ? { step: `nothing to approve in this batch; finish the jobs listed above in your own browser`, prompt: 'done, check again', why: 'every job on this page is yours to finish, and nothing goes out from it.' }
    : batch.kind === 'apply'
      ? { step: 'fill these in a session; nothing is submitted until you say submit after the summary', prompt: 'fill my applications', why: "I'll fill each form in your own Chrome, ask only what is blank, and show you a summary; each one goes only after you say submit." }
      : { step: `${verb} this batch`, prompt: `${verb} all, or all except 3, 7`, why: 'nothing is submitted or sent until you approve it, and only the items you approve go out.' };
  lines.push('', ...guidedFooter(next), '');
  return lines.join('\n');
}

const jsonFile = (dataDir, id) => join(dataDir, BATCH_DIR, `${id}.json`);
const mdFile = (dataDir, id) => join(dataDir, BATCH_DIR, `${id}.md`);

// Records the filled-form screenshot for the item whose link matches; a batch with no such item is left as it is.
export function setItemShot(dataDir, id, link, shot) {
  if (!readBatch(dataDir, id)) return null;
  return updateBatch(dataDir, id, (b) => ({ ...b, items: b.items.map((it) => (it.link === link ? { ...it, shot } : it)) }));
}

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
export function writeBatches(dataDir, { date, kind, items, finishYourself = [], flags = [], pageMax = PAGE_MAX }) {
  const taken = new Set(listBatches(dataDir));
  let n = 1;
  const nextId = () => {
    while (taken.has(`${date}-${kind}-${n}`)) n++;
    const id = `${date}-${kind}-${n}`;
    taken.add(id);
    return id;
  };
  // A page of fewer than 1 item would never advance the loop.
  const step = Math.max(1, Math.floor(pageMax) || 1);
  const pages = [];
  for (let i = 0; i < Math.max(items.length, finishYourself.length || flags.length ? 1 : 0); i += step) pages.push(items.slice(i, i + step));
  return pages.map((page, i) => {
    const batch = { id: nextId(), date, kind, items: page, finishYourself: i === 0 ? finishYourself : [], ...(i === 0 && flags.length ? { flags } : {}), approved: null };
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

// A job stopped by a CAPTCHA or bot check joins the finish-yourself list with its link. Its numbered line stays, marked
// finish yourself, before and after approval: a reply to the page as first shown must name the same jobs, and the
// browser queue never offers a fill for an item on this list (approvable leaves it out).
// added (YYYY-MM-DD, today by default) lets the digest list a recent entry in full and fold older ones into a count.
export function addFinishYourself(dataDir, id, { company, role, link, reason = 'CAPTCHA', added = new Date().toISOString().slice(0, 10) }) {
  return updateBatch(dataDir, id, (b) => ({
    ...b,
    finishYourself: [...(b.finishYourself ?? []).filter((f) => f.link !== link), { company, role, link, reason, added }],
  }));
}

// Takes a job off finish these yourself, for a job the student dropped (apply-gate.mjs drop): a dropped job is not theirs
// to finish any more. The same helper as the personal lib/batch-file.mjs.
export function clearFinishYourself(dataDir, id, link) {
  return updateBatch(dataDir, id, (b) => ({ ...b, finishYourself: (b.finishYourself ?? []).filter((f) => f.link !== link) }));
}

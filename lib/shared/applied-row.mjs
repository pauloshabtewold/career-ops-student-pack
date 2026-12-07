// Shared module. Source of truth: career-ops-student-pack lib/shared/applied-row.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The Applied tracker row of a confirmed submit. The tracker is written only through upstream's own CLIs: a new row is
// a headed TSV in <dataRoot>/batch/tracker-additions/ merged by merge-tracker.mjs, an existing row is moved with
// set-status.mjs. merge-tracker.mjs --dry-run decides which: its duplicate match (URL, report, company + fuzzy role) is
// the one the merge itself applies, so this code never guesses a duplicate on its own. A missing tracker is first created
// empty, as AGENTS.md's first-run step does. A real merge is never run over
// an existing row, because its update path rewrites the row's score and report link. The report number comes from
// reserve-report-num.mjs and is released at the end. Takes paths, plain values and a run(script, args) callback that
// runs an upstream script from the career-ops root and resolves to { code, stdout, stderr }; imports only node:
// builtins.
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Statuses a submit moves to Applied. Anything later (Responded, Interview, Offer, Rejected...) or Applied itself is
// kept: a submit never moves a row backwards.
const MOVABLE = new Set(['', 'evaluated', 'skip', 'discarded']);

const flat = (s) => String(s ?? '').replace(/[\t\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim();
const slug = (s) => flat(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'job';

/** The headed tracker-addition TSV for one submitted application (no evaluation, so the score is the N/A sentinel). */
export function appliedTsv({ num, date, company, role, url = '', note = '', pdf = false }) {
  const head = ['num', 'date', 'company', 'role', 'status', 'score', 'pdf', 'report', 'notes', 'url'];
  const row = [String(num), date, flat(company), flat(role), 'Applied', 'N/A', pdf ? '✅' : '❌', '\u2014', flat(note), flat(url)];
  return `${head.join('\t')}\n${row.join('\t')}\n`;
}

/**
 * What merge-tracker.mjs --dry-run would do with one addition, read from its log:
 * { kind: 'add' } | { kind: 'existing', num } | { kind: 'unknown', detail }.
 */
export function mergeDecision(log, { file, company, role }) {
  const pair = `${flat(company)} \u2014 ${flat(role)}`;
  for (const line of String(log ?? '').split(/\r?\n/)) {
    const mine = line.includes(file) || line.includes(pair);
    if (!mine) continue;
    if (/^\s*➕ Add #\d+:/.test(line)) return { kind: 'add' };
    const dup = line.match(/(?:Update: #|re-eval of #)(\d+)\b/);
    if (dup) return { kind: 'existing', num: Number(dup[1]) };
    if (/❌|refus|NOT merged|Skipping/i.test(line)) return { kind: 'unknown', detail: line.trim() };
  }
  return { kind: 'unknown', detail: 'merge-tracker named no row for this addition' };
}

/** The Status cell of tracker row #num, read from the markdown table by its header labels; null when not found. */
export function trackerStatus(text, num) {
  let cols = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (!cols) {
      const lower = cells.map((c) => c.toLowerCase());
      if (lower.includes('#') && lower.includes('status')) cols = { num: lower.indexOf('#'), status: lower.indexOf('status') };
      continue;
    }
    if (cells[cols.num] === String(num)) return cells[cols.status] ?? '';
  }
  return null;
}

const trackerFile = (dataRoot, env) => {
  if (env?.CAREER_OPS_TRACKER?.trim()) return env.CAREER_OPS_TRACKER.trim();
  const canonical = join(dataRoot, 'data', 'applications.md');
  return existsSync(canonical) || !existsSync(join(dataRoot, 'applications.md')) ? canonical : join(dataRoot, 'applications.md');
};

// The empty tracker AGENTS.md's first-run step creates; merge-tracker.mjs merges into nothing when the file is missing.
export const TRACKER_SKELETON = '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n';

const tail = (r) => flat(String(r?.stderr || r?.stdout || '').trim().split(/\r?\n/).slice(-1)[0]).slice(0, 200);

/**
 * Records the Applied row for a confirmed submit. plan: { company, role, url }. Resolves to
 * { state: 'added' | 'set' | 'kept' | 'failed', num?, status?, detail? }. Never throws for a child failure.
 */
export async function recordApplied({ dataRoot, plan, date, note = '', pdf = false, run, env = process.env }) {
  const company = flat(plan?.company);
  const role = flat(plan?.role);
  if (!company || !role) return { state: 'failed', detail: 'the plan names no company or role' };
  // merge-tracker.mjs never lets an addition with no URL claim a row whose posting URL is known, so without one a submit
  // of an already tracked posting would become a second row.
  if (!/^https?:\/\//.test(flat(plan.url))) return { state: 'failed', detail: 'the plan names no posting URL' };
  const reserved = await run('reserve-report-num.mjs', []);
  const id = String(reserved?.stdout ?? '').trim().split(/\r?\n/).pop();
  if (reserved?.code !== 0 || !/^\d+$/.test(id ?? '')) return { state: 'failed', detail: `reserve-report-num.mjs exit ${reserved?.code}: ${tail(reserved)}` };
  const tracker = trackerFile(dataRoot, env);
  if (!existsSync(tracker)) {
    mkdirSync(dirname(tracker), { recursive: true });
    writeFileSync(tracker, TRACKER_SKELETON);
  }
  const dir = join(dataRoot, 'batch', 'tracker-additions');
  const file = `${id}-${slug(company)}-applied.tsv`;
  const path = join(dir, file);
  const drop = () => { if (existsSync(path)) unlinkSync(path); };
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, appliedTsv({ num: Number(id), date, company, role, url: plan.url ?? '', note, pdf }));
    const dry = await run('merge-tracker.mjs', ['--dry-run']);
    const decision = dry?.code === 0 ? mergeDecision(dry.stdout, { file, company, role }) : { kind: 'unknown', detail: `merge-tracker.mjs --dry-run exit ${dry?.code}: ${tail(dry)}` };
    if (decision.kind === 'add') {
      const merged = await run('merge-tracker.mjs', []);
      const added = String(merged?.stdout ?? '').match(new RegExp(`➕ Add #(\\d+): ${company.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \u2014 `));
      if (merged?.code !== 0 || !added) { drop(); return { state: 'failed', detail: `merge-tracker.mjs exit ${merged?.code}: ${tail(merged)}` }; }
      return { state: 'added', num: Number(added[1]) };
    }
    drop();
    if (decision.kind !== 'existing') return { state: 'failed', detail: decision.detail };
    const status = existsSync(tracker) ? trackerStatus(readFileSync(tracker, 'utf8'), decision.num) : null;
    if (status === null) return { state: 'failed', num: decision.num, detail: `tracker row #${decision.num} not found in ${tracker}` };
    if (!MOVABLE.has(status.toLowerCase())) return { state: 'kept', num: decision.num, status };
    const set = await run('set-status.mjs', ['--row', String(decision.num), 'Applied', ...(note ? ['--note', flat(note)] : [])]);
    if (set?.code !== 0) return { state: 'failed', num: decision.num, detail: `set-status.mjs exit ${set?.code}: ${tail(set)}` };
    return { state: 'set', num: decision.num, status };
  } finally {
    await run('reserve-report-num.mjs', ['--release', id]);
  }
}

/** One line for the submit output. */
export function appliedLine(res, { company, role }) {
  const who = `${flat(company)} \u2014 ${flat(role)}`;
  if (res.state === 'added') return `tracker: added #${res.num} ${who} as Applied`;
  if (res.state === 'set') return `tracker: #${res.num} ${who} set to Applied (was ${res.status || 'blank'})`;
  if (res.state === 'kept') return `tracker: #${res.num} ${who} kept at ${res.status} (already Applied or later)`;
  return `tracker: the Applied row for ${who} was not written (${res.detail}); add it with set-status.mjs or a tracker-additions TSV and merge-tracker.mjs`;
}

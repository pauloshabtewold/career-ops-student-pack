// Shared module. Source of truth: career-ops-student-pack lib/shared/applied-row.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The Applied tracker row of a confirmed submit. The tracker is written only through upstream's own CLIs: a new row is
// a headed TSV in <dataRoot>/batch/tracker-additions/ merged by merge-tracker.mjs, an existing row is moved with
// set-status.mjs. merge-tracker.mjs --dry-run decides which: its duplicate match (URL, report, company + fuzzy role) is
// the one the merge itself applies, so this code never guesses a duplicate on its own. A real merge is never run over an
// existing row, because its update path rewrites the row's score and report link, and nothing runs while other TSVs
// wait in that folder, because merge-tracker.mjs would merge them too. A missing tracker is first created empty, as
// AGENTS.md's first-run step does. The report number comes from reserve-report-num.mjs and is released at the end.
// Takes paths, plain values and a run(script, args) callback that runs an upstream script from the career-ops root and
// resolves to { code, stdout, stderr }; imports only node: builtins. recordApplied never throws.
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

// Statuses a submit moves to Applied. Anything later (Responded, Interview, Offer, Rejected...) or Applied itself is
// kept: a submit never moves a row backwards.
const MOVABLE = new Set(['', 'evaluated', 'skip', 'discarded']);

const flat = (s) => String(s ?? '').replace(/[\t\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim();
const slug = (s) => flat(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'job';

// merge-tracker.mjs writes no status-log line for a row it adds, and the stale close-out (lib/shared/after-apply.mjs
// staleRows) closes on its own only a row with status-log history. So a new Applied row gets one ledger line here:
// '<num>\t<date>\t-\tApplied\tmanual\t<note>' in status-log.tsv beside the tracker, the upstream ledger format, with
// the closed-set source 'manual' (counted, kept out of the funnel's day math) and '-' for the unknown prior state. A
// ledger whose last line has no newline gets one first, as upstream's appendLedgerRows does, so the new line never runs
// into the last one; the file is only ever appended to. A failed append is ignored: the row itself is written.
export const APPLIED_LOG_NOTE = 'applied row added by merge-tracker (recordApplied)';
export function appendAppliedLog(trackerPath, num, date) {
  if (!Number.isInteger(num) || !/^\d{4}-\d{2}-\d{2}$/.test(String(date ?? ''))) return false;
  const log = join(dirname(trackerPath), 'status-log.tsv');
  try {
    if (existsSync(log) && !endsWithNewline(log)) appendFileSync(log, '\n');
    appendFileSync(log, `${num}\t${date}\t-\tApplied\tmanual\t${APPLIED_LOG_NOTE}\n`);
    return true;
  } catch {
    return false;
  }
}

// True when the file is empty or its last byte is a newline; reads only that byte.
function endsWithNewline(path) {
  const size = statSync(path).size;
  if (size === 0) return true;
  const fd = openSync(path, 'r');
  try {
    const b = Buffer.alloc(1);
    readSync(fd, b, 0, 1, size - 1);
    return b[0] === 0x0a;
  } finally {
    closeSync(fd);
  }
}

/**
 * resumeVariant({ track, intern, hash }) -> the id of the resume a submit sent: '<track>/<full-time|intern>/<tailored
 * hash>' ('' parts dropped to 'unknown'), so outcomes can be compared by resume variant later.
 */
export function resumeVariant({ track = '', intern = false, hash = '' } = {}) {
  const part = (v) => slug(v) || 'unknown';
  return `${part(track)}/${intern ? 'intern' : 'full-time'}/${String(hash ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 16) || 'untailored'}`;
}

/**
 * The headed tracker-addition TSV for one submitted application (no evaluation, so the score is the N/A sentinel). A
 * resume variant id (resumeVariant) goes into the notes as variant=<id>.
 */
export function appliedTsv({ num, date, company, role, url = '', note = '', pdf = false, variant = '' }) {
  const head = ['num', 'date', 'company', 'role', 'status', 'score', 'pdf', 'report', 'notes', 'url'];
  const notes = [flat(note), variant ? `variant=${flat(variant).replace(/\s+/g, '-')}` : ''].filter(Boolean).join('; ');
  const row = [String(num), date, flat(company), flat(role), 'Applied', 'N/A', pdf ? '✅' : '❌', '\u2014', notes, flat(url)];
  return `${head.join('\t')}\n${row.join('\t')}\n`;
}

const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What merge-tracker.mjs --dry-run would do with one addition, read from its log:
 * { kind: 'add' } | { kind: 'existing', num } | { kind: 'unknown', detail }. Only lines naming exactly this addition
 * count: its Add or Update line (`#N: Company \u2014 Role (` / `#N Company \u2014 Role (`) or a line naming its file.
 */
export function mergeDecision(log, { file, company, role }) {
  const pair = esc(`${flat(company)} \u2014 ${flat(role)} (`);
  const add = new RegExp(`➕ Add #\\d+: ${pair}`);
  const update = new RegExp(`Update: #(\\d+) ${pair}`);
  for (const line of String(log ?? '').split(/\r?\n/)) {
    if (add.test(line)) return { kind: 'add' };
    const dup = line.match(update);
    if (dup) return { kind: 'existing', num: Number(dup[1]) };
    if (!line.includes(file)) continue;
    const skip = line.match(/re-eval of #(\d+)\b/);
    if (skip) return { kind: 'existing', num: Number(skip[1]) };
    return { kind: 'unknown', detail: line.trim() };
  }
  return { kind: 'unknown', detail: 'merge-tracker named no row for this addition' };
}

// A Status cell as a canonical state id, or null for anything else (bold, a date, an alias or free text); such a row
// is left for a person rather than guessed at.
const CANONICAL = new Set(['evaluated', 'applied', 'responded', 'assessment', 'interview', 'offer', 'hired', 'rejected', 'discarded', 'skip']);
export function canonicalStatus(cell) {
  const t = flat(cell).toLowerCase();
  return CANONICAL.has(t) ? t : (t === '' ? '' : null);
}

// The Status, Date, posting URL and report link of tracker row #num, read from the markdown table by its header labels;
// null when not found. The URL is the href of a rendered [label](url) cell, '' when the tracker has no URL column; the
// report is the href of the Report cell's [num](reports/...) link, '' when it has none.
function trackerRow(text, num) {
  let cols = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (!cols) {
      const lower = cells.map((c) => c.toLowerCase());
      const url = lower.findIndex((c) => c === 'url' || c === 'link');
      if (lower.includes('#') && lower.includes('status')) cols = { num: lower.indexOf('#'), status: lower.indexOf('status'), date: lower.indexOf('date'), url, report: lower.indexOf('report') };
      continue;
    }
    if (cells[cols.num] !== String(num)) continue;
    const link = cols.url >= 0 ? cells[cols.url] ?? '' : '';
    const report = cols.report >= 0 ? /\]\(([^)\s]+\.md)\)/.exec(cells[cols.report] ?? '')?.[1] ?? '' : '';
    return { status: cells[cols.status] ?? '', date: cols.date >= 0 ? cells[cols.date] ?? '' : '', url: /\]\((https?:\/\/[^)\s]+)\)/.exec(link)?.[1] ?? link, report };
  }
  return null;
}

// One posting address for comparing a tracker row's URL with the plan's: host lowercased, no www., fragment, utm_ tracking
// parameters or trailing slash. null for a value that is not an http(s) URL, so an unknown URL never matches.
function postingKey(url) {
  try {
    const u = new URL(flat(url));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) u.searchParams.delete(k);
    const query = u.searchParams.toString();
    return `${u.hostname.toLowerCase().replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}${query ? `?${query}` : ''}`;
  } catch {
    return null;
  }
}

// The posting URL a row's evaluation report names on its **URL:** line (every report carries one), or '' when the link
// is empty, leaves the data root, or the file is missing or names none. The link is read from the tracker's own folder
// first and the data root second, the two bases merge-tracker.mjs writes and verify-pipeline.mjs reads it from.
function reportUrl(dataRoot, trackerPath, link) {
  if (!link) return '';
  const root = resolve(dataRoot);
  for (const base of [dirname(trackerPath), root]) {
    const file = resolve(base, link);
    const rel = relative(root, file);
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || !existsSync(file)) continue;
    return /^\*\*URL:\*\*[^\n]*?(https?:\/\/[^\s)>\]]+)/m.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
  }
  return '';
}

/** The tracker text with the Date cell of row #num set to date; the text unchanged when there is no such row or column. */
export function withRowDate(text, num, date) {
  let cols = null;
  return String(text ?? '').split('\n').map((line) => {
    if (!line.trim().startsWith('|')) return line;
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (!cols) {
      const lower = cells.map((c) => c.toLowerCase());
      if (lower.includes('#') && lower.includes('date')) cols = { num: lower.indexOf('#'), date: lower.indexOf('date') };
      return line;
    }
    if (cells[cols.num] !== String(num)) return line;
    cells[cols.date] = date;
    return `| ${cells.join(' | ')} |${line.endsWith('\r') ? '\r' : ''}`;
  }).join('\n');
}

// The default Date write when the caller passes no locked writer: read, change, and replace the file through a temporary
// file in the same folder, so a reader never sees half a file. The callers in a career-ops checkout pass a writer that
// runs withRowDate inside upstream's openTrackerTransaction (tracker-utils.mjs), under the tracker lock merge-tracker.mjs
// and set-status.mjs take.
async function plainSetDate(path, num, date) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, withRowDate(readFileSync(path, 'utf8'), num, date));
  renameSync(tmp, path);
}

/** The Status cell of tracker row #num, read from the markdown table by its header labels; null when not found. */
export function trackerStatus(text, num) {
  return trackerRow(text, num)?.status ?? null;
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
 * Records the Applied row for a confirmed submit. plan: { company, role, url }. cycleFrom is the first day (YYYY-MM-DD)
 * of the current recruiting cycle, '' for none. setRowDate(trackerPath, num, date) writes a row's Date cell under the
 * caller's tracker lock (default: an unlocked atomic replace). Resolves to
 * { state: 'added' | 'set' | 'kept' | 'failed', num?, status?, detail?, earlierCycle?, samePostingHint?, dateNotSet? }.
 * dateNotSet means the row went to Applied but kept its old Date, so the caller exits non-zero. Never throws for a child
 * failure.
 */
export async function recordApplied(args) {
  try {
    return await record(args);
  } catch (err) {
    // A disk error must never turn a submit that already went out into a failed one.
    return { state: 'failed', detail: flat(err?.message ?? err) };
  }
}

async function record({ dataRoot, plan, date, note = '', pdf = false, run, env = process.env, cycleFrom = '', setRowDate = plainSetDate, variant = '' }) {
  const company = flat(plan?.company);
  const role = flat(plan?.role);
  if (!company || !role) return { state: 'failed', detail: 'the plan names no company or role' };
  // merge-tracker.mjs never lets an addition with no URL claim a row whose posting URL is known, so without one a submit
  // of an already tracked posting would become a second row.
  if (!/^https?:\/\//.test(flat(plan.url))) return { state: 'failed', detail: 'the plan names no posting URL' };
  // merge-tracker.mjs merges every pending TSV in the folder, and their updates can rewrite other rows' scores, so this
  // runs only when the folder holds none.
  const dir = join(dataRoot, 'batch', 'tracker-additions');
  const pending = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.tsv')) : [];
  if (pending.length) return { state: 'failed', detail: `${pending.length} other tracker addition(s) wait in ${dir}; merge, fix or delete them first` };
  const reserved = await run('reserve-report-num.mjs', []);
  const id = String(reserved?.stdout ?? '').trim().split(/\r?\n/).pop();
  if (reserved?.code !== 0 || !/^\d+$/.test(id ?? '')) return { state: 'failed', detail: `reserve-report-num.mjs exit ${reserved?.code}: ${tail(reserved)}` };
  const file = `${id}-${slug(company)}-applied.tsv`;
  const path = join(dir, file);
  const drop = () => { if (existsSync(path)) unlinkSync(path); };
  try {
    const tracker = trackerFile(dataRoot, env);
    if (!existsSync(tracker)) {
      mkdirSync(dirname(tracker), { recursive: true });
      writeFileSync(tracker, TRACKER_SKELETON);
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, appliedTsv({ num: Number(id), date, company, role, url: plan.url, note, pdf, variant }));
    const dry = await run('merge-tracker.mjs', ['--dry-run']);
    const decision = dry?.code === 0 ? mergeDecision(dry.stdout, { file, company, role }) : { kind: 'unknown', detail: `merge-tracker.mjs --dry-run exit ${dry?.code}: ${tail(dry)}` };
    if (decision.kind === 'add') {
      const merged = await run('merge-tracker.mjs', []);
      const added = String(merged?.stdout ?? '').match(new RegExp(`➕ Add #(\\d+): ${esc(`${company} \u2014 ${role} (`)}`));
      if (merged?.code !== 0 || !added) { drop(); return { state: 'failed', detail: `merge-tracker.mjs exit ${merged?.code}: ${tail(merged)}` }; }
      appendAppliedLog(tracker, Number(added[1]), date);
      return { state: 'added', num: Number(added[1]) };
    }
    drop();
    if (decision.kind !== 'existing') return { state: 'failed', detail: decision.detail };
    const row = existsSync(tracker) ? trackerRow(readFileSync(tracker, 'utf8'), decision.num) : null;
    if (row === null) return { state: 'failed', num: decision.num, detail: `tracker row #${decision.num} not found in ${tracker}` };
    const cell = row.status;
    const status = canonicalStatus(cell);
    if (status === null) return { state: 'failed', num: decision.num, detail: `row #${decision.num} has the status "${flat(cell)}", not a canonical one; set it with set-status.mjs` };
    // merge-tracker.mjs matches company + fuzzy role when the old row has no URL or only an aggregator's, so a title the
    // recruiting cycle reopened lands on last cycle's row: keeping or moving that row would leave this cycle's
    // application with no row of its own. So a row dated before the cycle start is used only when its URL is this
    // posting's (same posting key): applied to already, it is kept; evaluated, skipped or discarded, it is moved to
    // Applied below and takes the submit date. The standard 9-column tracker has no URL column, so there the row's own
    // evaluation report stands in: its **URL:** line names the posting the row was made for. A row with neither proves
    // nothing and is refused like a row of another posting. An undated row's cycle is unknown and is matched as before.
    const oldKey = postingKey(row.url) ?? postingKey(reportUrl(dataRoot, tracker, row.report));
    const samePosting = oldKey !== null && oldKey === postingKey(plan.url);
    const applied = !MOVABLE.has(status);
    const earlier = Boolean(cycleFrom) && /^\d{4}-\d{2}-\d{2}$/.test(row.date) && row.date < cycleFrom;
    if (earlier && !samePosting) {
      const what = applied ? 'an application from an earlier recruiting cycle' : `a row (${flat(cell)}) from an earlier recruiting cycle with ${oldKey === null ? 'no posting URL' : "another posting's URL"}`;
      // With no URL on the old row nothing tells the two postings apart, so the refusal also says what to do when #N is in
      // fact this posting: move it by hand and give it the submit date.
      const samePostingHint = oldKey === null && !applied ? `if #${decision.num} is this same posting, run node set-status.mjs --row ${decision.num} Applied and set the Date of row #${decision.num} to ${date}` : '';
      return { state: 'failed', num: decision.num, earlierCycle: true, detail: `merge-tracker.mjs matches it to #${decision.num} dated ${row.date}, ${what}, which is left as is; give #${decision.num} and this posting different req or job ids in Notes, which merge-tracker.mjs keeps apart`, ...(samePostingHint ? { samePostingHint } : {}) };
    }
    if (!MOVABLE.has(status)) return { state: 'kept', num: decision.num, status: flat(cell) };
    const set = await run('set-status.mjs', ['--row', String(decision.num), 'Applied', ...(note ? ['--note', flat(note)] : [])]);
    if (set?.code !== 0) return { state: 'failed', num: decision.num, detail: `set-status.mjs exit ${set?.code}: ${tail(set)}` };
    // set-status.mjs keeps the Date cell, so an earlier-cycle row moved here would still read as last cycle's: the
    // duplicate checks (trackerIndex with cycleFrom) would then let the same company and title be applied to again.
    if (earlier) {
      try {
        await setRowDate(tracker, decision.num, date);
      } catch (err) {
        // The row is Applied but still reads as last cycle's, so the caller exits non-zero (dateNotSet) and says the fix.
        return { state: 'set', num: decision.num, status: flat(cell), dateNotSet: true, detail: `Date cell not set (${flat(err?.message ?? err)}); set the Date of row #${decision.num} to ${date}` };
      }
    }
    return { state: 'set', num: decision.num, status: flat(cell) };
  } finally {
    drop();
    await run('reserve-report-num.mjs', ['--release', id]);
  }
}

/** One line for the submit output. */
export function appliedLine(res, { company, role }) {
  const who = `${flat(company)} \u2014 ${flat(role)}`;
  if (res.state === 'added') return `tracker: added #${res.num} ${who} as Applied`;
  if (res.state === 'set') return `tracker: #${res.num} ${who} set to Applied (was ${res.status || 'blank'})${res.detail ? `; ${res.detail}` : ''}`;
  if (res.state === 'kept') return `tracker: #${res.num} ${who} kept at ${res.status} (already Applied or later)`;
  if (res.earlierCycle) return `tracker: the Applied row for ${who} was not written (${res.detail}); then add it with a tracker-additions TSV and merge-tracker.mjs, not set-status.mjs${res.samePostingHint ? `; ${res.samePostingHint} instead` : ''}`;
  return `tracker: the Applied row for ${who} was not written (${res.detail}); add it with set-status.mjs or a tracker-additions TSV and merge-tracker.mjs`;
}

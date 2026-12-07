#!/usr/bin/env node
// apply-gate.mjs record: step 4 of the standard fill path (the Zoox form, 2026-12-07). A session fills the form in
// the student's normal Chrome with the Claude in Chrome tools, from the fill plan only, and never clicks Submit. After the
// resume upload (Lever re-parses the resume and can overwrite fields) it reads every field back with javascript_tool into
// a JSON file; this script compares that read with the plan and prints the
// table for "the tab is ready". The student clicks Submit, unless they tell the session "submit it": then the session
// clicks it in their Chrome, and only right after a record that exited 0.
//
//   node student/scripts/apply-gate.mjs record --batch-id B --item N --read read.json [--shot png] [--submit --words W]
//
// A clean record saves the table it printed (fill-plans/<batch>/<n>.shown.json): that is what the student was shown.
// Only when they tell the session "submit it" does it read the form again and run record --submit --words "<their
// words>" (required; the pack's pending row has no approval column, so they are checked, not logged): the fresh table
// must equal the shown one, then budget.mjs log apply.pending runs the approval and ceiling checks and marks
// the item spent before the click; exit 0 is the only "click Submit now". After the click the session reads the page,
// and on a confirmation page runs applied.mjs, which logs apply.submit and adds the Applied tracker row.
//
// read.json: { url, fields: [{ label, selector?, name?, type, required?, value?, text?, checked?, files?, matches? }] },
// every answerable field of the form, empty ones included; a radio group is one entry per option, with its name. url is the tab address (from the tab list; javascript_tool output
// cannot hold URLs). A URL field is read as matches: true|false, the session's own check against the plan value (for
// example el.value.endsWith(tail)), never as its value. Exit codes: 0 every planned value read back, 2 usage, 3 refused
// (a mismatch, another site, a form changed since they saw it, a budget refusal), 4 budget.mjs says wait, 5 a required
// field is empty and only the student can answer it. Never writes the plan. When the student says "submitted", or the
// page confirms a submit the session clicked, applied.mjs logs the submit and adds the Applied tracker row.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readActionLog } from '../lib/action-log.mjs';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { readBatch } from '../lib/batch-file.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { isSensitive as isSensitiveField } from '../lib/profile-answers.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import { isProtectedQuestion } from '../lib/shared/form-answers.mjs';
import { approvedItem } from './budget.mjs';

export const EXIT = Object.freeze({ ok: 0, usage: 2, refused: 3, wait: 4, needsUser: 5 });
const BUDGET = join(dirname(fileURLToPath(import.meta.url)), 'budget.mjs');
const squash = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const low = (v) => squash(v).toLowerCase();
const baseName = (p) => String(p ?? '').split(/[\\/]/).pop();
const hasValue = (v) => v !== undefined && v !== null && squash(v) !== '';
const kindOf = (f) => low(f.kind ?? f.type ?? 'text');
const isChoice = (kind) => kind === 'radio' || kind.startsWith('select');
const hostOf = (u) => { try { return new URL(u).host.toLowerCase(); } catch { return null; } };
// Host, path and the query (some forms are told apart only by ?token= or ?for=), minus tracking parameters.
const TRACKING = /^(utm_.*|gh_src|lever-source|lever-origin|source|src|ref|referrer)$/i;
const pageKey = (u) => {
  try {
    const x = new URL(u);
    const q = [...x.searchParams].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('&');
    return `${x.host.toLowerCase()}${x.pathname.replace(/\/+$/, '')}${q ? `?${q}` : ''}`;
  } catch {
    return null;
  }
};
const NOT_OK = /\b(no|not|don'?t|do not|wait|hold|stop|cancel|later)\b/i;
const YES = /^(yes|y|true|on|1|checked)$/i;
const cell = (v) => squash(v).replace(/\|/g, '/');
const ME = 'node student/scripts/apply-gate.mjs';
const shellQuote = (v) => `'${String(v ?? '').replace(/'/g, "'\\''")}'`;

// What the table may show of a value: never EEO, health or other protected answers, ids, cards or secrets.
function shown(label, kind, value) {
  if (isSensitiveField({ label, type: kind }) || isProtectedQuestion(label)) return '(hidden)';
  if (kind === 'url') return '(checked as a boolean)';
  return cell(value).slice(0, 60);
}

// What the page holds for one field: the file names, the box state, the picked option's text, or the text.
function pageValue(got) {
  const kind = kindOf(got);
  if (kind === 'file') return (got.files ?? []).map(baseName).join(', ');
  if (kind === 'checkbox') return got.checked ? 'Yes' : 'No';
  // A radio entry is one option: it holds its text only while it is the checked one.
  if (kind === 'radio') return got.checked ? squash(got.text) || squash(got.value) : '';
  if (isChoice(kind)) return squash(got.text) || squash(got.value);
  return squash(got.value);
}

// Whether the page kept one planned value.
export function kept(planned, got) {
  const kind = kindOf(planned);
  if (typeof got.matches === 'boolean') return got.matches;
  if (kind === 'file') return (got.files ?? []).map(baseName).includes(baseName(planned.value));
  if (kind === 'checkbox' || kindOf(got) === 'checkbox') return Boolean(got.checked) === YES.test(squash(planned.value));
  if (kind === 'radio' || kindOf(got) === 'radio') return Boolean(got.checked) && [low(got.text), low(got.value)].includes(low(planned.value));
  if (isChoice(kind) || isChoice(kindOf(got))) return [low(got.text), low(got.value)].includes(low(planned.value));
  // A phone box that reformats the number as typed kept it when the digits are the same.
  if (kind === 'tel' || /phone|mobile/i.test(planned.label ?? '')) {
    const digits = (v) => String(v ?? '').replace(/\D/g, '');
    if (digits(got.value).length >= 7 && digits(got.value) === digits(planned.value)) return true;
  }
  return squash(got.value) === squash(planned.value);
}

// The planned values: every field with a value, plus the uploads no field names (the package resume and cover).
export function plannedValues(plan) {
  const fields = (plan.fields ?? []).filter((f) => hasValue(f.value)).map((f) => ({ label: f.label || f.selector, selector: f.selector ?? null, kind: f.kind ?? f.type ?? 'text', value: f.value }));
  for (const up of plan.uploads ?? []) {
    if (up.path && !fields.some((f) => f.selector && f.selector === up.selector)) fields.push({ label: up.label || `upload ${baseName(up.path)}`, selector: up.selector ?? null, kind: 'file', value: up.path });
  }
  return fields;
}

// Compares the session's read with the plan: a planned field is found by selector, else by label. Returns
// { rows: [{ label, status, plan, page }], ok, empty }.
export function compareRead(plan, read) {
  if (!read || typeof read !== 'object' || !Array.isArray(read.fields)) throw new UsageError('the read file needs a fields list');
  const fields = read.fields.filter((f) => f && typeof f === 'object');
  const used = new Set();
  const take = (test) => {
    const at = fields.findIndex((f, i) => !used.has(i) && test(f));
    if (at === -1) return null;
    used.add(at);
    return fields[at];
  };
  const rows = [];
  for (const p of plannedValues(plan)) {
    const kind = low(p.kind);
    let got = null;
    if (kind === 'radio') {
      // The plan names one option of the group; the page's answer is whichever option of that group (by name) is checked.
      const anchor = fields.find((f) => p.selector && f.selector === p.selector) ?? fields.find((f) => low(f.label) === low(p.label));
      const members = fields.map((f, i) => [f, i]).filter(([f]) => f === anchor || (anchor?.name && kindOf(f) === 'radio' && f.name === anchor.name));
      for (const [, i] of members) used.add(i);
      got = members.find(([f]) => f.checked)?.[0] ?? (anchor ? { ...anchor, checked: false } : null);
    } else {
      got = (p.selector && take((f) => f.selector === p.selector)) || take((f) => low(f.label) === low(p.label));
    }
    const planShown = shown(p.label, kind, kind === 'file' ? baseName(p.value) : p.value);
    if (!got) {
      rows.push({ label: p.label, status: 'MISSING from the read', plan: planShown, page: '' });
      continue;
    }
    const page = typeof got.matches === 'boolean' ? (got.matches ? 'matches' : 'does not match') : shown(p.label, kindOf(got), pageValue(got));
    rows.push({ label: p.label, status: kept(p, got) ? 'ok' : 'MISMATCH', plan: planShown, page });
  }
  const empty = [];
  // The other options of a radio group: one checked option (or the planned one) answers the whole group.
  const groupOf = (f) => (kindOf(f) === 'radio' ? f.name || null : null);
  const answered = new Set(fields.filter((f, i) => groupOf(f) && (f.checked || used.has(i))).map(groupOf));
  const reported = new Set();
  fields.forEach((f, i) => {
    if (used.has(i)) return;
    const group = groupOf(f);
    if (group && !f.checked && (answered.has(group) || reported.has(group))) return;
    if (group) reported.add(group);
    const label = f.label || f.selector || '(unlabelled field)';
    const value = typeof f.matches === 'boolean' ? (f.matches ? 'filled' : '') : pageValue(f);
    const blank = !hasValue(value) || (kindOf(f) === 'checkbox' && !f.checked);
    if (blank && f.required) empty.push(label);
    if (!blank || f.required) rows.push({ label, status: blank ? 'required, empty' : 'not in plan', plan: '', page: blank ? '' : shown(label, kindOf(f), value) });
  });
  return { rows, ok: rows.every((r) => r.status === 'ok' || r.status === 'not in plan'), empty };
}

// The fill plan of one batch item, checked against the batch line. Returns { plan, link } or { problem }.
export function planOf(dataDir, batchId, item) {
  const batch = readBatch(dataDir, batchId);
  if (!batch) return { problem: `batch ${batchId} has no batch file` };
  const line = batch.items?.[item - 1];
  if (!line) return { problem: `batch ${batchId} has no item ${item}` };
  const file = line.plan && existsSync(line.plan) ? line.plan : join(dataDir, 'fill-plans', batchId, `${item}.json`);
  if (!existsSync(file)) return { problem: `no fill plan for item ${item} of batch ${batchId}` };
  const plan = JSON.parse(readFileSync(file, 'utf8'));
  if ((plan.link ?? plan.url) !== line.link) return { problem: `the fill plan for item ${item} is for ${plan.link ?? plan.url}, not ${line.link}` };
  return { plan, link: line.link, lineScore: line.score, shownFile: file.replace(/\.json$/, '') + '.shown.json' };
}

async function cmdRecord({ paths, flags, say }) {
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('record needs --batch-id ID --item N');
  if (!flags.read) throw new UsageError('record needs --read FILE (the javascript_tool read of the filled form)');
  const { dataDir } = paths;
  const found = planOf(dataDir, flags.batchId, flags.item);
  if (found.problem) {
    say(`apply-gate: ${found.problem}`);
    return EXIT.refused;
  }
  const { plan } = found;
  let read;
  try {
    read = JSON.parse(readFileSync(flags.read, 'utf8'));
  } catch (err) {
    throw new UsageError(`the read file ${flags.read} is not readable JSON (${err.message})`);
  }
  if (!hostOf(read.url)) {
    say('apply-gate: the read file has no tab url; take it from the tab list');
    return EXIT.refused;
  }
  // One ATS host serves every company's forms, so the page must be this item's form, path and query included; the plan's tab.url
  // is the apply URL, and the batch link (possibly a short link) counts only when the plan has none.
  const known = (plan.tab?.url ? [plan.tab.url] : [plan.url, plan.link]).map(pageKey).filter(Boolean);
  if (known.length && !known.includes(pageKey(read.url))) {
    say(`apply-gate: the read is from ${hostOf(read.url)}, not the form of this item (${hostOf(plan.tab?.url ?? plan.url ?? plan.link)}); read the right tab`);
    return EXIT.refused;
  }
  const res = compareRead(plan, read);
  const { batchId, item } = flags;
  say(`apply-gate: item ${item} of ${batchId}: ${plan.company ?? ''} ${plan.role ?? ''}`.trimEnd());
  say('| Field | Status | Plan | Page |');
  say('|---|---|---|---|');
  for (const r of res.rows) say(`| ${cell(r.label)} | ${r.status} | ${r.plan} | ${r.page} |`);
  const shot = flags.shot && existsSync(flags.shot) ? flags.shot : null;
  if (flags.shot && !shot) say(`apply-gate: no screenshot at ${flags.shot}; save one before telling the student the tab is ready`);
  // A table that is not clean is the latest one the student may have seen, so the earlier clean one no longer counts.
  if ((res.empty.length || !res.ok) && !flags.submit) rmSync(found.shownFile, { force: true });
  if (res.empty.length) {
    say(`apply-gate: blocked-on-user: required field(s) not in the plan and still empty: ${res.empty.join(', ')}; ask the student, fill them, read again and rerun record`);
    return EXIT.needsUser;
  }
  if (!res.ok) {
    say('apply-gate: the page does not hold the plan as written (MISMATCH or MISSING above); fix those fields, read again and rerun record before telling the student the tab is ready');
    return EXIT.refused;
  }
  // The hash covers what the page holds (hidden answers included), not the table text, so any change shows.
  const pageState = read.fields.filter((f) => f && typeof f === 'object').map((f) => [f.selector ?? f.label ?? '', typeof f.matches === 'boolean' ? f.matches : pageValue(f), Boolean(f.checked)]);
  const tableHash = createHash('sha256').update(JSON.stringify(pageState)).digest('hex').slice(0, 16);
  if (flags.submit) {
    const words = squash(flags.words);
    if (!words || NOT_OK.test(words)) {
      say(`apply-gate: --submit needs the student's own words telling you to submit it (--words); ${words ? `"${words}" does not read as that` : 'none given'}; do not click Submit`);
      return EXIT.refused;
    }
  }
  if (flags.submit) return submitCheck({ paths, flags, found, tableHash, say });
  writeAtomic(found.shownFile, `${JSON.stringify({ hash: tableHash, at: new Date().toISOString(), shot }, null, 2)}\n`);
  say(`apply-gate: the tab is ready: show the student this table${shot ? ` and the screenshot ${shot}` : ''}; they click Submit themselves`);
  // budget.mjs refuses the pending log of an item with no unspent approval, so say so before they click.
  if (!approvedItem(await readActionLog(join(dataDir, 'action-log.tsv')), batchId, item)) say(`apply-gate: item ${item} has no unspent approval, so its submit cannot be logged until the student approves it: node student/scripts/batch.mjs approve ${shellQuote(batchId)} '<their words, single-quoted>'`);
  say(`apply-gate: if they tell you to submit it: read the form again, then ${ME} record --batch-id ${shellQuote(batchId)} --item ${item} --read FILE --submit --words '<their words, single-quoted>'`);
  // Step 6 belongs to applied.mjs: budget.mjs apply.pending then apply.submit, then the Applied tracker row.
  say(`apply-gate: when they say "submitted": node student/scripts/applied.mjs --batch-id ${shellQuote(batchId)} --item ${item}`);
  return EXIT.ok;
}

// The student said "submit it": the fresh read must be the form they were shown, then budget.mjs logs apply.pending, which checks
// the approval and the ceilings and spends the item, so the click can never happen twice on one approval.
function submitCheck({ paths, flags, found, tableHash, say }) {
  const { batchId, item } = flags;
  let shown = null;
  try {
    shown = JSON.parse(readFileSync(found.shownFile, 'utf8'));
  } catch {
    shown = null;
  }
  if (!shown?.hash) {
    say(`apply-gate: item ${item} of ${batchId} has no table the student was shown; run record without --submit, show them the table, and submit only on their words; do not click Submit`);
    return EXIT.refused;
  }
  if (shown.hash !== tableHash) {
    say(`apply-gate: the form changed since the student saw it (shown ${shown.at}); show them this table and get their words again; do not click Submit`);
    return EXIT.refused;
  }
  const plan = found.plan;
  // The full submit check first (caps, per-company and first-week limits, a posting scheduled for later, the other
  // track), as chrome.mjs submit ran it; then the pending log, which re-checks the approval under the lock and spends it.
  const s = Number(plan.score ?? found.lineScore);
  const score = Number.isFinite(s) && s > 0 ? ['--score', String(s)] : [];
  const budget = (args) => spawnSync(process.execPath, args, { cwd: paths.root, encoding: 'utf8' });
  const firstLine = (res) => (res.stdout || res.stderr || '').trim().split('\n')[0];
  const exitOf = (res) => (res.status === 4 ? EXIT.wait : res.status === 5 ? EXIT.needsUser : EXIT.refused);
  const check = budget([BUDGET, 'check', 'apply.submit', '--company', String(plan.company ?? ''), '--batch-id', batchId, '--item', String(item), '--root', paths.root, '--data-dir', paths.dataDir, '--batch', '1', ...score, ...(plan.track ? ['--track', String(plan.track)] : [])]);
  if (check.status !== 0) {
    say(`apply-gate: budget.mjs refused the submit of item ${item} (${firstLine(check)}); do not click Submit`);
    return exitOf(check);
  }
  const res = budget([BUDGET, 'log', 'apply.pending', '--batch-id', batchId, '--item', String(item), '--target', String(plan.url ?? found.link), '--company', String(plan.company ?? ''), '--root', paths.root, '--data-dir', paths.dataDir]);
  if (res.status !== 0) {
    say(`apply-gate: budget.mjs refused the submit of item ${item} (${firstLine(res)}); do not click Submit`);
    return exitOf(res);
  }
  say(`apply-gate: click Submit now on item ${item} of ${batchId} in this tab, then read the page that follows; on a confirmation page: node student/scripts/applied.mjs --batch-id ${shellQuote(batchId)} --item ${item}; otherwise tell the student what the page shows (the item is spent, so it is never clicked again)`);
  return EXIT.ok;
}

export const HANDLERS = { record: cmdRecord };
const FLAGS = { 'batch-id': 'string', item: 'int', read: 'string', shot: 'string', submit: 'boolean', words: 'string' };

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, flags } = parseArgs(argv, { commands: Object.keys(HANDLERS), flags: FLAGS });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const say = deps.say ?? ((line) => console.log(line));
  return HANDLERS[command]({ paths, flags, deps, say });
}

if (isMain(import.meta.url)) await runCli(() => main());

#!/usr/bin/env node
// applied.mjs: the step a session runs once a form went out: the student says "submitted" after clicking Submit in their own
// Chrome, or the session clicked Submit on their instruction ("submit it") and the page shows the confirmation. For a
// batch item it logs budget.mjs apply.pending (approval 'user clicked submit', no batch approval needed) and then
// apply.submit (apply.easy_apply with --kind easy-apply), both with --batch-id, --item, --target and --company, then writes the Applied tracker row: a headed TSV
// in batch/tracker-additions/ with the employer URL, merged by upstream merge-tracker.mjs, or set-status.mjs for a row
// already tracked (see lib/shared/applied-row.mjs). Nobody edits data/applications.md by hand. An item whose submit is
// already logged skips the two budget logs, and one with a live pending row (the session's own click) logs only the
// submit; a pending row apply-gate.mjs blocked released (the student clicked Submit themselves after the site refused
// the session's click) gets a fresh pending row first. A refused budget log still writes the tracker row, because the application
// went out, and exits 1 with the refusal. A job with no batch item (--company/--role/--url) gets only the tracker row.
// Usage (from the career-ops dir):
//   node student/scripts/applied.mjs --batch-id ID --item N [--kind apply|easy-apply] [--url U]   (--url when the plan
//   holds only a job-list short link)
//   node student/scripts/applied.mjs --company C --role R --url U   (the URL keeps a tracked posting from a second row)
// Exit 0 logged and tracked; 1 a budget log or the tracker row failed (the lines say why); 2 usage.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runResult } from '../lib/run.mjs';
import { detailValue, readActionLog } from '../lib/action-log.mjs';
import { markSent } from '../lib/shared/app-package.mjs';
import { appliedLine, recordApplied, resumeVariant } from '../lib/shared/applied-row.mjs';
import { DEFAULT_CYCLE_START, cycleStart } from '../lib/shared/job-filters.mjs';
import { recruitingCycleStart } from '../lib/presets.mjs';
import { isShortLink } from '../lib/shared/short-links.mjs';
import { releasedPending } from './budget.mjs';

const KINDS = { apply: 'apply.submit', 'easy-apply': 'apply.easy_apply' };
const SENDS = Object.values(KINDS);

// Job boards that re-list an employer's posting. AGENTS.md makes the employer's own URL canonical for those, and
// merge-tracker.mjs falls back to company + role when one side is an aggregator, so the tracker gets the employer page.
const AGGREGATORS = ['linkedin.com', 'indeed.com', 'glassdoor.com', 'ziprecruiter.com', 'monster.com', 'simplify.jobs', 'jobright.ai', 'zapply.jobs', 'wellfound.com'];
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
const aggregator = (u) => AGGREGATORS.some((h) => hostOf(u) === h || hostOf(u).endsWith(`.${h}`));

// The employer's own posting URL for the tracker: the plan's posting URL first, because merge-tracker.mjs reads two
// different employer URLs as two postings and the form page (tab.url, with /apply or /application added) would turn a
// row already tracked as Evaluated into a second row; then the batch link, then the form page. An aggregator page is
// used only for Easy Apply, where it is the page the application went through. A job-list short link is never used:
// with nothing else known this returns '' and the tracker row waits for --url.
export function employerUrl(plan, kind = 'apply') {
  const urls = [plan.url, plan.link, plan.tab?.url].filter((u) => /^https?:\/\//.test(String(u ?? '')) && !isShortLink(u));
  return urls.find((u) => !aggregator(u)) ?? (kind === 'easy-apply' ? urls[0] : undefined) ?? '';
}

// --url as given, unless it is a short link, which the tracker never gets.
const givenUrl = (url, say) => {
  if (url && isShortLink(url)) { say(`tracker: --url ${url} is a job-list short link; pass the ATS page instead`); return ''; }
  return url;
};

// apply.pending then the send row, logged after the click the student or the session made. Lines say what happened; returns
// false when budget.mjs refused one.
export async function logSubmit({ plan, paths, batchId, item, kind = 'apply', deps = {}, say }) {
  const action = KINDS[kind];
  const rows = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const mine = rows.filter((r) => detailValue(r.detail, 'batch') === batchId && Number(detailValue(r.detail, 'item')) === item);
  if (mine.some((r) => SENDS.includes(r.action))) {
    say(`budget: item ${item} of ${batchId} is already logged as submitted; no new budget rows`);
    return true;
  }
  const run = deps.runner ?? runResult;
  const common = ['--company', String(plan.company ?? ''), '--batch-id', batchId, '--item', String(item), '--root', paths.root, '--data-dir', paths.dataDir, '--target', String(plan.url ?? '')];
  const released = releasedPending(rows);
  // The student clicked Submit themselves: their click is the approval of the pending row.
  const steps = [
    ...(mine.some((r) => r.action === 'apply.pending' && !released.has(r)) ? [] : [['apply.pending', '--kind', action, '--approval', 'user clicked submit', '--user-clicked']]),
    [action, '--user-clicked', ...(plan.track ? ['--track', plan.track] : [])],
  ];
  for (const [step, ...extra] of steps) {
    const res = run(process.execPath, [join(paths.packRoot, 'scripts', 'budget.mjs'), 'log', step, ...extra, ...common], { cwd: paths.root });
    const line = String(res.stdout || res.stderr || '').trim().split(/\r?\n/).pop();
    if (res.code !== 0) {
      say(`budget: log ${step} refused (exit ${res.code}: ${line}); the application went out, so the tracker row is still written`);
      return false;
    }
    say(`budget: logged ${step} for item ${item} of ${batchId}`);
    // A cap stops only the session's clicks; this submit already went out, so it is logged past the cap and flagged.
    if (/\(over cap: /.test(line)) say(`budget: warning: item ${item} of ${batchId} went past a submit cap; ${step} is logged with over_cap=yes (${line})`);
  }
  return true;
}

// Writes a tracker row's Date cell inside upstream's openTrackerTransaction, under the lock merge-tracker.mjs and
// set-status.mjs take. The pack reaches upstream only through a child process (lint-imports.mjs), so a node child imports
// tracker-utils.mjs and the shared withRowDate. The child prints only the error's message and exits 1, since an uncaught
// exception would end its stderr with the Node version line instead of the cause.
const ROW_DATE_SCRIPT = [
  'const [utils, shared, path, num, date] = process.argv.slice(1);',
  'try {',
  '  const { openTrackerTransaction } = await import(utils);',
  '  const { withRowDate } = await import(shared);',
  '  const tx = await openTrackerTransaction(path);',
  '  try { tx.replace(withRowDate(tx.read(), Number(num), date)); } finally { tx.close(); }',
  '} catch (err) {',
  '  process.stderr.write(String(err?.message ?? err));',
  '  process.exitCode = 1;',
  '}',
].join('\n');
const lockedRowDate = (paths) => async (tracker, num, date) => {
  const args = ['--input-type=module', '-e', ROW_DATE_SCRIPT, pathToFileURL(join(paths.root, 'tracker-utils.mjs')).href, pathToFileURL(join(paths.packRoot, 'lib', 'shared', 'applied-row.mjs')).href, tracker, String(num), date];
  const res = runResult(process.execPath, args, { cwd: paths.root });
  if (res.code !== 0) throw new Error(String(res.stderr || res.stdout || `exit ${res.code}`).trim());
};
const FLAGS = { 'batch-id': 'string', item: 'int', kind: 'string', company: 'string', role: 'string', url: 'string' };

// The resume variant the submit sent, for the tracker notes (shared resumeVariant): the track, full-time or intern, and
// the tailored resume's hash (a hash of the package resume file's name when no hash is kept).
export const variantOf = (plan) => resumeVariant({ track: plan.track ?? '', intern: /\bintern/i.test(`${plan.track ?? ''} ${plan.role ?? ''}`), hash: plan.tailoring?.hash ?? createHash('sha256').update(String(plan.sent?.resume ?? plan.resume ?? '')).digest('hex').slice(0, 12) });

// The children get CAREER_OPS_ROOT so upstream writes to the same data root this pack reads. how names the submit path
// in the row's note.
export async function trackApplied({ plan, paths, how, deps = {}, say }) {
  const dataRoot = dirname(paths.dataDir);
  const env = { ...process.env, CAREER_OPS_ROOT: dataRoot };
  const run = deps.trackerRun ?? (async (script, args) => (existsSync(join(paths.root, script))
    ? runResult(process.execPath, [join(paths.root, script), ...args], { cwd: paths.root, env })
    : { code: 2, stdout: '', stderr: `${script} not found in ${paths.root}` }));
  const date = deps.today?.() ?? new Date().toLocaleDateString('en-CA');
  const fit = typeof plan.score === 'number' && plan.score > 0 ? `, fit ${plan.score.toFixed(1)}` : '';
  // The application already went out, so a config that cannot be read still gets its row, on the default cycle start.
  let start = DEFAULT_CYCLE_START;
  try {
    start = recruitingCycleStart(await loadStudentConfig({ root: paths.root }));
  } catch (err) {
    say(`tracker: config not read (${err.message}); using recruiting_cycle_start ${start}`);
  }
  const setRowDate = deps.setRowDate ?? (existsSync(join(paths.root, 'tracker-utils.mjs')) ? lockedRowDate(paths) : undefined);
  const res = await recordApplied({ dataRoot, plan: { company: plan.company, role: plan.role, url: plan.url }, date, note: `${how}${fit}${plan.lane === 'fast24' ? '; lane=fast24' : ''}`, pdf: Boolean(plan.package), variant: variantOf(plan), run, env, cycleFrom: cycleStart(date, start), setRowDate });
  say(appliedLine(res, plan));
  return res;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: FLAGS });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const say = deps.say ?? ((line) => console.log(line));
  if (flags.batchId || flags.item !== undefined) {
    if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('applied needs --batch-id ID --item N, or --company C --role R --url U');
    const kind = flags.kind ?? 'apply';
    if (!KINDS[kind]) throw new UsageError('--kind must be apply or easy-apply');
    const file = join(paths.dataDir, 'fill-plans', flags.batchId, `${flags.item}.json`);
    if (!existsSync(file)) throw new UsageError(`no fill plan at ${file}; pass --company, --role and --url instead`);
    const plan = JSON.parse(readFileSync(file, 'utf8'));
    const logged = await logSubmit({ plan, paths, batchId: flags.batchId, item: flags.item, kind, deps, say });
    // The application went out, so its package counts as sent (sentCount stops the first-applications full view). A
    // re-run keeps the first sentAt.
    if (plan.package && existsSync(plan.package)) {
      try {
        if (JSON.parse(readFileSync(plan.package, 'utf8')).status !== 'sent') markSent(plan.package);
      } catch (err) {
        say(`package: ${plan.package} not marked sent (${err.message})`);
      }
    }
    const url = flags.url !== undefined ? givenUrl(flags.url, say) : employerUrl(plan, kind);
    if (!url && flags.url === undefined) say('tracker: the plan holds no employer posting URL (only a job-list short link or a job-board page); run this again with --url <the ATS page the form was on>');
    const res = await trackApplied({ plan: { ...plan, url }, paths, how: `submitted, batch ${flags.batchId} item ${flags.item}`, deps, say });
    // A row moved to Applied that kept last cycle's Date (dateNotSet) still needs the fix appliedLine names.
    return logged && res.state !== 'failed' && !res.dateNotSet ? 0 : 1;
  }
  if (!flags.company || !flags.role) throw new UsageError('applied needs --batch-id ID --item N, or --company C --role R --url U');
  const res = await trackApplied({ plan: { company: flags.company, role: flags.role, url: givenUrl(flags.url ?? '', say) }, paths, how: 'submitted by hand', deps, say });
  return res.state === 'failed' || res.dateNotSet ? 1 : 0;
}

if (isMain(import.meta.url)) await runCli(() => main());

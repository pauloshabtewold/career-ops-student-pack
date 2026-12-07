#!/usr/bin/env node
// applied.mjs: the Applied tracker row of a submitted application, for every submit path. chrome.mjs submit calls
// trackApplied after a confirmed submit; a submit made outside chrome.mjs (a session driving Chrome through a browser
// extension, or the student by hand) runs this CLI once the site has confirmed it. The row is written only through
// upstream merge-tracker.mjs (new row) or set-status.mjs (existing row), see lib/shared/applied-row.mjs; nobody edits
// data/applications.md by hand. It records the tracker row only: no budget log, no package mark, nothing sent.
// Usage (from the career-ops dir):
//   node student/scripts/applied.mjs --batch-id ID --item N          (company, role and link from the fill plan)
//   node student/scripts/applied.mjs --company C --role R --url U   (the URL keeps a tracked posting from a second row)
// Exit 0 added, set or kept; 1 the row could not be written (the line says why); 2 usage.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runResult } from '../lib/run.mjs';
import { appliedLine, recordApplied } from '../lib/shared/applied-row.mjs';

const FLAGS = { 'batch-id': 'string', item: 'int', company: 'string', role: 'string', url: 'string' };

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
  const res = await recordApplied({ dataRoot, plan: { company: plan.company, role: plan.role, url: plan.url }, date, note: `${how}${fit}`, pdf: Boolean(plan.package), run, env });
  say(appliedLine(res, plan));
  return res;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: FLAGS });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const say = deps.say ?? ((line) => console.log(line));
  let plan;
  let how;
  if (flags.batchId || flags.item !== undefined) {
    if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('applied needs --batch-id ID --item N, or --company C --role R --url U');
    const file = join(paths.dataDir, 'fill-plans', flags.batchId, `${flags.item}.json`);
    if (!existsSync(file)) throw new UsageError(`no fill plan at ${file}; pass --company, --role and --url instead`);
    plan = JSON.parse(readFileSync(file, 'utf8'));
    how = `submitted in a session, batch ${flags.batchId} item ${flags.item}`;
  } else {
    if (!flags.company || !flags.role) throw new UsageError('applied needs --batch-id ID --item N, or --company C --role R --url U');
    plan = { company: flags.company, role: flags.role, url: flags.url ?? '' };
    how = 'submitted outside the automation';
  }
  const res = await trackApplied({ plan, paths, how, deps, say });
  return res.state === 'failed' ? 1 : 0;
}

if (isMain(import.meta.url)) await runCli(() => main());

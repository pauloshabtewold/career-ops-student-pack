#!/usr/bin/env node
// Keeps the base resume (data/resume/resume.pdf) no older than cv.md and the code that renders it. A stale or missing
// file is rebuilt with build-resume.mjs, which reads the new PDF back with pdf.js before it counts. Port of the personal
// refresh-resumes.mjs (four base files there, one here). "rebuild my resume" in a session runs it.
// Usage: refresh-resumes.mjs [--check] [--root R] [--data-dir D]   (--check reports and rebuilds nothing)
// Exit 0 fresh (or rebuilt), 1 a rebuild failed or (--check) the file is stale, 2 usage, 4 waiting for a browser slot.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain, parseArgs, runCli } from '../lib/args.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { shownPath, staleness } from '../lib/ats-read.mjs';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
export const EXIT = Object.freeze({ ok: 0, failed: 1, usage: 2, wait: 4 });

// build-resume.mjs as a child process; { code, out }.
export function defaultBuild({ root, dataDir }) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [join(SCRIPTS, 'build-resume.mjs'), '--root', root, '--data-dir', dataDir], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (err) {
    return { code: typeof err.status === 'number' ? err.status : 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

/**
 * The base resume checked and, when stale (or missing and missing is true), rebuilt.
 * @returns {{ path: string, fresh?: true, rebuilt?: true, waiting?: true, error?: string, reason?: string, out?: string }}
 */
export async function ensureFresh({ root, dataDir, build = defaultBuild, missing = false }) {
  const path = join(dataDir, 'resume', 'resume.pdf');
  const cv = join(root, 'cv.md');
  const st = staleness(path, { cv: existsSync(cv) ? cv : null });
  if (st.missing ? !missing : !st.newer.length) return { path, fresh: true };
  const reason = st.missing ? 'missing' : `older than ${st.newer.map((f) => shownPath(f, root)).join(', ')}`;
  if (!existsSync(cv)) return { path, reason, error: 'no cv.md to rebuild it from' };
  const res = await build({ root, dataDir });
  const out = String(res?.out ?? '');
  if (res?.code === EXIT.wait) return { path, reason, waiting: true, out };
  if (res?.code !== 0) return { path, reason, error: `rebuild failed: ${out.trim().split('\n').filter(Boolean).at(-1) ?? `exit ${res?.code}`}`, out };
  return { path, reason, rebuilt: true, out };
}

export async function main(argv = process.argv.slice(2), { say = console.log, build = defaultBuild } = {}) {
  const { flags } = parseArgs(argv, { flags: { check: 'boolean' } });
  const { root, dataDir } = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const shown = shownPath(join(dataDir, 'resume', 'resume.pdf'), root);
  if (flags.check) {
    const cv = join(root, 'cv.md');
    const st = staleness(join(dataDir, 'resume', 'resume.pdf'), { cv: existsSync(cv) ? cv : null });
    say(`refresh-resumes: ${shown} ${st.missing ? 'missing' : st.newer.length ? `stale (older than ${st.newer.map((f) => shownPath(f, root)).join(', ')})` : 'fresh'}`);
    return st.missing || st.newer.length ? EXIT.failed : EXIT.ok;
  }
  const r = await ensureFresh({ root, dataDir, build, missing: true });
  if (r.fresh) say(`refresh-resumes: ${shown} fresh`);
  else if (r.rebuilt) say(`refresh-resumes: ${shown} rebuilt (was ${r.reason})`);
  else if (r.waiting) say(`refresh-resumes: ${shown} ${r.reason}; waiting for a browser slot, rerun later`);
  else say(`refresh-resumes: ${shown} ${r.reason}; ${r.error}`);
  for (const l of String(r.out ?? '').split('\n').filter((x) => /ATS read|pdf\.js/.test(x))) say(`  ${l.replace(/^build-resume:\s*/, '')}`);
  if (r.error) return EXIT.failed;
  return r.waiting ? EXIT.wait : EXIT.ok;
}

if (isMain(import.meta.url)) await runCli(() => main());

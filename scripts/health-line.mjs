#!/usr/bin/env node
// The one-line daily health report (lib/shared/health-line.mjs): read back from the day's digest
// (data/digest/student-<date>.md) with the day's model usage against the usage cap. The daily run appends it to the
// digest and the run log; this script prints it on request ("health check" in AGENTS.student.md). No model call.
// Usage: health-line.mjs [--root R] [--data-dir D] [--today YYYY-MM-DD]
// Exit 0 for OK or WARN, 1 for FAIL.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { usageCapStatus } from '../lib/headless.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { healthLine } from '../lib/shared/health-line.mjs';

export const digestFile = (dataDir, date) => join(dataDir, 'digest', `student-${date}.md`);

// The line for one date; a usage ledger that cannot be read leaves the usage part as "usage not read". Only the Health
// section itself is dropped: daily.mjs writes it before scheduled.mjs runs the inbox pass, triage and autopilot, whose
// sections (Daily triage, Scheduled run) come after it and must still count.
export async function healthFor({ root, dataDir, date }) {
  const file = digestFile(dataDir, date);
  const digestText = existsSync(file) ? readFileSync(file, 'utf8').replace(/\n## Health\n[\s\S]*?(?=\n## |$)/g, '') : '';
  const usage = await usageCapStatus({ dataDir, root, date }).catch(() => null);
  return healthLine({ date, digestText, usage });
}

// Appends the line as the digest's last section and to the run log, so a reader of either sees it.
export async function writeHealth({ root, dataDir, date }) {
  const line = await healthFor({ root, dataDir, date });
  const file = digestFile(dataDir, date);
  if (existsSync(file)) appendFileSync(file, `\n## Health\n${line}\n`);
  appendFileSync(join(dataDir, 'run-log.md'), `- ${new Date().toISOString()} ${line}\n`);
  return line;
}

// daily.mjs stores its line before scheduled.mjs runs the later steps and writes their failed-step lines, so the stored
// line can say OK on a day a later step failed. scheduled.mjs calls this once its steps are done: the digest's Health
// line is rewritten in place, and a changed line is appended to the run log, so the newest line in both counts the
// whole run. A digest without a stored line is left alone. Returns the line, or null when none was stored.
export async function refreshHealth({ root, dataDir, date }) {
  const file = digestFile(dataDir, date);
  if (!existsSync(file)) return null;
  const m = /\n## Health\n(.*)\n/.exec(readFileSync(file, 'utf8'));
  if (!m) return null;
  const line = await healthFor({ root, dataDir, date });
  if (line === m[1]) return line;
  // Read again after the await, so a line another step appended meanwhile is kept.
  const text = readFileSync(file, 'utf8');
  const at = text.indexOf(m[0]);
  if (at === -1) return null;
  writeFileSync(file, `${text.slice(0, at)}\n## Health\n${line}\n${text.slice(at + m[0].length)}`);
  appendFileSync(join(dataDir, 'run-log.md'), `- ${new Date().toISOString()} ${line}\n`);
  return line;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { flags } = parseArgs(argv, { flags: {} });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const date = flags.today ?? createClock({ timezone: config.timezone }).today();
  const line = await healthFor({ root: paths.root, dataDir: paths.dataDir, date });
  (deps.say ?? console.log)(line);
  return line.includes(': FAIL |') ? 1 : 0;
}

if (isMain(import.meta.url)) await runCli(() => main());

#!/usr/bin/env node
// Proof run for the LinkedIn 24-hour fast lane (owner decision 2026-12-16). Builds a temp student folder from synthetic
// fixtures (fake companies and LinkedIn job ids, no personal data), runs the real scripts and writes each command with
// its output to output.txt beside this file:
//   1. fresh-scan's --fast-lane catch-up (fastLaneRun) with a stubbed page reader returning a fixture capture, the
//      budget child answering ok and the clock pinned inside the LinkedIn window;
//   2. budget.mjs refusing the seventh linkedin.fast_lane_read of a day and making a read 60 s after another wait;
//   3. rank-queue.mjs --json and --fast-lane-digest over the ingested rows (card ages are counted from 10:00 local, so a
//      run before 10:00 reads them as just posted);
//   4. browser-queue.mjs list with scheduled reads off, which shows the linkedin-fast-lane item.
// Temp paths are written as <root>. Run: node docs/proof/fast-lane-2026-12-16/run-proof.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zonedInstant } from '../../../lib/clock.mjs';
import { resolvePaths } from '../../../lib/paths.mjs';
import { fastLaneRun } from '../../../scripts/fresh-scan.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACK = join(HERE, '..', '..', '..');
const TZ = 'America/Chicago';
const LOG_HEADER = 'ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail';
const out = [];
const say = (s = '') => out.push(s);

function makeStudent(config) {
  const root = mkdtempSync(join(tmpdir(), 'fast-lane-proof-'));
  for (const d of ['config', 'data']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'config', 'student.yml'), `timezone: ${TZ}\n${config}`);
  writeFileSync(join(root, 'portals.yml'), 'tracked_companies: []\n');
  return root;
}
const clean = (text, roots) => roots.reduce((t, r) => t.split(r).join('<root>'), String(text));
function cli(title, script, args, root, env = {}) {
  const res = spawnSync(process.execPath, [join(PACK, 'scripts', script), ...args, '--root', root, '--data-dir', join(root, 'data')], { cwd: PACK, encoding: 'utf8', env: { ...process.env, CAREER_OPS_SCHEDULED: '', ...env } });
  say(`$ node scripts/${script} ${args.join(' ')}`);
  say(clean(`${res.stdout}${res.stderr}`.trimEnd(), [root]));
  say(`(exit ${res.status})`);
  say();
  return res;
}
const localDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

const CONFIG = ['outreach:', '  linkedin_risk_ack: "2026-12-07"', 'linkedin_searches:', '  - data analyst intern', '  - software engineer intern', ''].join('\n');
const CAPTURES = {
  'data analyst intern': ['data analyst intern in United States', '2 results', 'Data Analyst Intern', 'Data Analyst Intern with verification', 'Example Robotics', 'Austin, TX (On-site)', '3 hours ago', 'Easy Apply', 'Software Developer', 'Software Developer', 'Sample Labs', 'Boone, NC (On-site)', 'Viewed', '', '[1] Data Analyst Intern Data Analyst Intern with verification -> https://www.linkedin.com/jobs/view/4434210024/', '[2] Software Developer Software Developer -> https://www.linkedin.com/jobs/view/4484369864/'].join('\n'),
  'software engineer intern': ['software engineer intern in United States', '1 result', 'QA Intern', 'QA Intern', 'Demo Works', 'Remote · 45 minutes ago', '', '[1] QA Intern QA Intern -> https://www.linkedin.com/jobs/view/4486804846/'].join('\n'),
};

const roots = [];
try {
  const today = localDay(new Date());
  const now = zonedInstant(today, TZ, 10, 0);
  // 1. The catch-up, pinned to 10:00 local today, inside the LinkedIn window; scheduled reads on (chrome_in_schedule).
  const root = makeStudent(`chrome_in_schedule: "yes"\n${CONFIG}`);
  roots.push(root);
  const paths = resolvePaths({ root, dataDir: join(root, 'data') });
  const read = [];
  const res = await fastLaneRun({
    paths,
    today,
    deps: {
      probe: { result: 'pass' },
      now: () => now,
      sleep: async () => {},
      runner: (cmd, args) => (read.push(`budget.mjs ${args.slice(1, 3).join(' ')}`), 'ok'),
      readPage: async ({ url }) => {
        read.push(`readPage ${url}`);
        return { ok: true, output: CAPTURES[new URL(url).searchParams.get('keywords')] };
      },
    },
  });
  say('$ fresh-scan --fast-lane (fastLaneRun; stubbed page reader and budget child)');
  for (const l of read) say(`  ${l}`);
  say(`fresh-scan: ${res.added} new row(s)`);
  for (const n of res.notes) say(n);
  say();
  say('$ grep linkedin.com data/pipeline.md');
  for (const l of readFileSync(join(root, 'data', 'pipeline.md'), 'utf8').split('\n').filter((x) => x.includes('linkedin.com'))) say(clean(l, roots));
  say();

  // 2. budget.mjs: six fast-lane reads today refuse the seventh; a read 60 s after another LinkedIn read waits.
  const day = '2026-12-16';
  const noon = Date.parse('2026-12-16T18:00:00Z');
  const capped = makeStudent(CONFIG);
  const spaced = makeStudent(CONFIG);
  roots.push(capped, spaced);
  const row = (ms, action, target) => [new Date(ms).toISOString(), day, 's1', action, target, '', '', `next_allowed=${new Date(ms + 60000).toISOString()}`].join('\t');
  writeFileSync(join(capped, 'data', 'action-log.tsv'), `${LOG_HEADER}\n${Array.from({ length: 6 }, (_, i) => row(noon - (4 - i * 0.5) * 3600000, 'linkedin.fast_lane_read', 'fast-lane')).join('\n')}\n`);
  writeFileSync(join(spaced, 'data', 'action-log.tsv'), `${LOG_HEADER}\n${row(noon - 60000, 'linkedin.fresh_search', 'fresh-search')}\n`);
  cli('seventh read', 'budget.mjs', ['check', 'linkedin.fast_lane_read', '--target', 'fast-lane', '--today', day], capped);
  cli('gap', 'budget.mjs', ['check', 'linkedin.fast_lane_read', '--target', 'fast-lane', '--today', day, '--json'], spaced);

  // 3. Ranking: one ingested LinkedIn row resolved to its employer posting by hand here (the employer step's result),
  // triage notes added; the rest stay LinkedIn-hosted.
  const pipe = join(root, 'data', 'pipeline.md');
  const text = readFileSync(pipe, 'utf8')
    .replace('https://www.linkedin.com/jobs/view/4434210024/', 'https://boards.greenhouse.io/examplerobotics/jobs/7001')
    .replace(/(boards\.greenhouse\.io\/examplerobotics\/jobs\/7001 .*note: )/, '$1triage=4.3; orig=https://www.linkedin.com/jobs/view/4434210024/; ')
    .replace(/(4484369864\/ .*note: )/, '$1triage=3.6; ')
    .replace(/(4486804846\/ .*note: )/, '$1triage=4.1; ');
  writeFileSync(pipe, text);
  writeFileSync(join(root, 'config', 'student.yml'), `timezone: ${TZ}\ndaily_target: 5\n${CONFIG}`);
  cli('rank', 'rank-queue.mjs', ['--json', '--today', today], root);
  cli('digest', 'rank-queue.mjs', ['--fast-lane-digest', '--today', today], root);
  say(`$ cat data/digest/fresh-${today}.md`);
  say(clean(readFileSync(join(root, 'data', 'digest', `fresh-${today}.md`), 'utf8').trimEnd(), roots));
  say();

  // 4. Scheduled reads off: the catch-up waits in the browser queue.
  const queued = makeStudent(CONFIG);
  roots.push(queued);
  cli('queue', 'browser-queue.mjs', ['list', '--today', today], queued);
} finally {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
}
writeFileSync(join(HERE, 'output.txt'), `${out.join('\n').trimEnd()}\n`);
console.log(`wrote ${join('docs', 'proof', 'fast-lane-2026-12-16', 'output.txt')}`);

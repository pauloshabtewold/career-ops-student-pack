#!/usr/bin/env node
// Live run of the M-002 pack triage on fixture data: a temp student root with a fake CV and four fake Pending rows, the
// real scripts/daily-triage.mjs dailyTriage() with a fake model reply (REQS and TRIAGE lines; no model call, no job site:
// the runner answers fetch-jd from fixture text), then the real CLI's --recheck on Opus under CAREER_OPS_SCHEDULED=1,
// which must refuse before any call. Everything it writes stays in the temp root, which it removes at the end.
// Usage: node docs/proof/next-plan-m002/run-proof.mjs
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { args, jobUrl, line, makeRunner, makeTriageRoot } from '../../../tests/helpers/triage-harness.mjs';
import { PACK_ROOT } from '../../../tests/helpers/script-harness.mjs';
import { dailyTriage } from '../../../scripts/daily-triage.mjs';

const CV = '# Sample Student\n\n## Experience\n\n### Example Co, Remote\n**Data Intern**\n2025 - Present\n\n- Built a Python tool used by 40 people\n';
const titles = ['Data Intern', 'Analytics Intern', 'Software Engineer Intern', 'Platform Intern'];
const r = makeTriageRoot({ pending: titles.map((t, i) => line(jobUrl(i + 1), 'Example Robotics', t, 'Remote', 'src=fixture')) });
const show = (text) => String(text).split(r.root).join('<root>');
const say = (l = '') => console.log(show(l));
const JOBS = {
  [jobUrl(1)]: 'Data Intern. SQL and dashboards. Open to current students.',
  [jobUrl(2)]: 'Analytics Intern. Excel and SQL. Open to current students.',
  [jobUrl(3)]: 'Software Engineer Intern. Required: Python. Preferred: Tableau. Open to current students.',
  [jobUrl(4)]: 'Platform Intern. Open to current students.',
};
try {
  r.write('cv.md', CV);
  let prompt = '';
  const claude = (_a, opts) => {
    prompt = String(opts.input ?? '');
    const id = [...prompt.matchAll(/^- \[(b[0-9a-f]{10})\]/gm)].map((m) => m[1])[0];
    const reqs = { verdict: 'PASS', reqs: [{ text: 'Python', required: true, status: 'met', bullet: id }, { text: 'Tableau', required: false, status: 'missing' }], reason: 'strong Python fit', pay: null };
    const reply = [
      `REQS: ${jobUrl(1)} | {"verdict":"PASS","reqs":[`,
      `TRIAGE: PASS | ${jobUrl(2)} | 4.0/5 | solid data fit`,
      `TRIAGE: PASS | ${jobUrl(3)} | 4.9/5 | the legacy line loses`,
      `REQS: ${jobUrl(3)} | ${JSON.stringify(reqs)}`,
      `TRIAGE: FAIL | ${jobUrl(4)} | 1.0/5 | needs a security clearance`,
    ].join('\n');
    say('fake model reply:');
    say(reply);
    say();
    return reply;
  };
  const { runner, calls } = makeRunner(r, { claude, fetch: (url) => JOBS[url] ?? '' });
  say('dailyTriage({ root: <root>, today: 2026-10-27 })  (scripts/daily-triage.mjs, fake model)');
  await dailyTriage({ ...args(r), runner, say: (l) => say(l) });
  say();
  say(`model calls: ${calls.claude.length}; model flag: ${calls.claude.map((c) => c.args[c.args.indexOf('--model') + 1]).join(', ')}`);
  say('prompt bank lines:');
  say(prompt.split('\n').filter((l) => /^- \[b[0-9a-f]{10}\]/.test(l)).join('\n'));
  say();
  say('data/pipeline.md after:');
  say(r.read('data/pipeline.md').trimEnd());
  say();
  const env = { ...process.env, CAREER_OPS_SCHEDULED: '1', PATH: '/nonexistent' };
  const res = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'daily-triage.mjs'), '--root', r.root, '--recheck', jobUrl(3), '--model', 'opus'], { cwd: PACK_ROOT, env, encoding: 'utf8' });
  say(`$ CAREER_OPS_SCHEDULED=1 node scripts/daily-triage.mjs --root <root> --recheck ${jobUrl(3)} --model opus`);
  if (res.stdout.trim()) say(res.stdout.trimEnd());
  if (res.stderr.trim()) say(`[stderr] ${res.stderr.trimEnd()}`);
  say(`[exit ${res.status}]`);
} finally {
  r.cleanup();
}

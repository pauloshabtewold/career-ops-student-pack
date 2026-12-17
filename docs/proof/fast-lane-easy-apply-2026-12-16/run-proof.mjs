#!/usr/bin/env node
// Proof run for the fast lane's Easy Apply filler (owner decision 2026-12-16; off by default). Builds a temp student
// folder from synthetic fixtures (fake companies and LinkedIn job ids, no personal data), runs the real scripts and writes
// each command with its output to output.txt beside this file:
//   1. rank-queue.mjs --json and --fast-lane-digest with the filler off (the card is on the digest's hand list), then on
//      with the LinkedIn acknowledgement (the card is an easy-apply pick);
//   2. fill-plan (fillPlans, with a stub base resume, since a real one is rendered in Chrome) on that pick: an easy-apply
//      batch item and the ea_batch stamp on the card's row;
//   3. easy-apply-gate.mjs check on a sign-in placeholder and on a LinkedIn page whose job description is still loading
//      (nav, top card, hiring team and footer; no job description), on a posting text with a dealbreaker word, then on a
//      clean one with its "About the job" section;
//   4. apply-gate.mjs record --submit --go on the item, which refuses: the student clicks Submit application; then record
//      without --submit, which asks no "Submit?" and names applied.mjs --kind easy-apply;
//   5. budget.mjs check apply.easy_apply for a filler batch item 299 s and 300 s after the last Easy Apply job;
//   6. settings.mjs request "turn on easy apply filling" in a fresh folder.
// Temp paths are written as <root>. Run: node docs/proof/fast-lane-easy-apply-2026-12-16/run-proof.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeBatches } from '../../../lib/batch-file.mjs';
import { fillPlans } from '../../../scripts/fill-plan.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACK = join(HERE, '..', '..', '..');
const TZ = 'America/Chicago';
const LOG_HEADER = 'ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail';
const ACK = 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n';
const out = [];
const say = (s = '') => out.push(s);
const roots = [];

function makeStudent(config) {
  const root = mkdtempSync(join(tmpdir(), 'easy-apply-proof-'));
  for (const d of ['config', 'data']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'config', 'student.yml'), `timezone: ${TZ}\n${config}`);
  roots.push(root);
  return root;
}
const clean = (text) => roots.reduce((t, r) => t.split(r).join('<root>'), String(text));
function cli(script, args, root) {
  const res = spawnSync(process.execPath, [join(PACK, 'scripts', script), ...args, '--root', root, '--data-dir', join(root, 'data')], { cwd: PACK, encoding: 'utf8', env: { ...process.env, CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '', CLAUDE_CODE_ENTRYPOINT: 'cli' } });
  say(clean(`$ node scripts/${script} ${args.join(' ')}`));
  say(clean(`${res.stdout}${res.stderr}`.trimEnd()));
  say(`(exit ${res.status})`);
  say();
  return res;
}
const localDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const CARD = 'https://www.linkedin.com/jobs/view/4400000001/';

try {
  const now = new Date();
  const today = localDay(now);
  const posted = new Date(now.getTime() - 2 * 3600000).toISOString();
  const pipeline = ['# Pipeline', '', '## Pending', '', '- [ ] https://boards.greenhouse.io/examplerobotics/jobs/7001 | Example Robotics | Data Intern | Remote | note: triage=4.0', '', '## Flagged', '', `- [ ] ${CARD} | Demo Works | Data Analyst Intern | Remote | note: flag=browser-jd; easy_apply=1; triage=3.8; posted_at=${posted}`, '', '## Skipped', '', '## Processed', ''].join('\n');
  const base = 'onboarding:\n  complete: true\nexperience_years: 0\nlocations:\n  - Remote\ndealbreakers:\n  - no visa sponsorship\ndaily_target: 5\n';

  // 1. The filler off, then on with the acknowledgement.
  const root = makeStudent(`${base}${ACK}`);
  writeFileSync(join(root, 'data', 'pipeline.md'), pipeline);
  const rank = () => {
    const res = cli('rank-queue.mjs', ['--json', '--today', today], root);
    const picks = JSON.parse(res.stdout);
    cli('rank-queue.mjs', ['--fast-lane-digest', '--today', today], root);
    say(`$ grep -A6 "LinkedIn last 24h" data/digest/fresh-${today}.md | tail -n 7`);
    const digest = readFileSync(join(root, 'data', 'digest', `fresh-${today}.md`), 'utf8').split('\n');
    const at = digest.lastIndexOf(digest.filter((l) => l.includes('LinkedIn last 24h')).pop());
    say(digest.slice(at, at + 7).join('\n').trimEnd());
    say();
    return { picks };
  };
  rank();
  writeFileSync(join(root, 'config', 'student.yml'), `timezone: ${TZ}\n${base}fast_lane:\n  easy_apply: on\n${ACK}`);
  const on = rank();

  // 2. fill-plan on the easy-apply pick.
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\n## Experience\n- Data Intern, Example Robotics\n');
  const resume = join(root, 'Jordan_Testwell_resume.pdf');
  writeFileSync(resume, '%PDF-1.4\n%%EOF\n');
  const pick = on.picks.find((p) => p.via === 'easy-apply');
  const lines = [];
  const planned = await fillPlans({ paths: { root, dataDir: join(root, 'data'), packRoot: PACK }, rows: [pick], today, deps: { freshBase: async () => ({ path: resume }), runId: 'proof' }, say: (l) => lines.push(l) });
  say('$ fill-plan (fillPlans on the easy-apply pick; stub base resume)');
  for (const l of lines) say(clean(l));
  const id = planned.ids[0];
  say(`$ grep -c "posted in last 24h; Easy Apply: you click Submit application" data/batches/${id}.md`);
  say(String(readFileSync(join(root, 'data', 'batches', `${id}.md`), 'utf8').split('\n').filter((l) => l.includes('posted in last 24h; Easy Apply: you click Submit application')).length));
  say('$ grep ea_batch data/pipeline.md');
  say(readFileSync(join(root, 'data', 'pipeline.md'), 'utf8').split('\n').filter((l) => l.includes('ea_batch')).join('\n'));
  say();

  // 3. The posting check: a sign-in placeholder, a dealbreaker text, then a clean one.
  const bad = join(root, 'posting-bad.txt');
  const good = join(root, 'posting.txt');
  const skeleton = join(root, 'posting-skeleton.txt');
  const loading = join(root, 'posting-loading.txt');
  writeFileSync(skeleton, 'Sign in to see more. Loading...');
  writeFileSync(loading, ['Home', 'My Network', 'Jobs', 'Messaging', 'Notifications', 'Data Analyst Intern', 'Demo Works · Austin, TX · 3 hours ago · Over 100 applicants', 'Remote · Internship', 'Easy Apply', 'Save', 'Meet the hiring team', 'Jordan Example', 'Technical Recruiter at Demo Works', 'Message', 'About the job', 'Loading...', 'About', 'Accessibility', 'Talent Solutions', 'Privacy & Terms', 'LinkedIn Corporation © 2026'].join('\n'));
  writeFileSync(bad, 'Demo Works hires a Data Analyst Intern. Python and SQL. Note: no visa sponsorship is available for this role.');
  writeFileSync(good, 'Data Analyst Intern\nDemo Works · Remote · 2 hours ago\nEasy Apply\nSave\nAbout the job\nDemo Works hires a Data Analyst Intern. You will build Python and SQL reports with the analytics team. Remote.');
  cli('easy-apply-gate.mjs', ['check', '--batch-id', id, '--item', '1', '--text', skeleton], root);
  cli('easy-apply-gate.mjs', ['check', '--batch-id', id, '--item', '1', '--text', loading], root);
  cli('easy-apply-gate.mjs', ['check', '--batch-id', id, '--item', '1', '--text', bad], root);
  cli('easy-apply-gate.mjs', ['check', '--batch-id', id, '--item', '1', '--text', good], root);

  // 4. The session never clicks Submit application on a filler item.
  const read = join(root, 'read.json');
  writeFileSync(read, JSON.stringify({ url: CARD, fields: [] }));
  cli('apply-gate.mjs', ['record', '--batch-id', id, '--item', '1', '--read', read, '--submit', '--words', 'submit it', '--go'], root);
  cli('apply-gate.mjs', ['record', '--batch-id', id, '--item', '1', '--read', read], root);

  // 5. The fixed easy_apply_gap_s on a filler item: 299 s after the last Easy Apply job waits, 300 s is allowed.
  const day = '2026-12-16';
  const noon = Date.parse('2026-12-16T18:00:00Z');
  for (const secs of [299, 300]) {
    const b = makeStudent('');
    const row = [new Date(noon - secs * 1000).toISOString(), day, 's1', 'apply.easy_apply', 'ex-ea-old', 'Example Old Co', '', `next_allowed=${new Date(noon - secs * 1000 + 60000).toISOString()}`].join('\t');
    writeFileSync(join(b, 'data', 'action-log.tsv'), `${LOG_HEADER}\n${row}\n`);
    writeBatches(join(b, 'data'), { date: day, kind: 'apply', items: [{ company: 'Example Robotics', role: 'Data Intern', score: 4, link: 'ex-new', kind: 'easy-apply', via: 'easy-apply' }] });
    spawnSync(process.execPath, [join(PACK, 'scripts', 'budget.mjs'), 'log', 'batch.approve', '--batch-id', `${day}-apply-1`, '--items', '1', '--approval', 'approve all', '--root', b, '--data-dir', join(b, 'data'), '--today', day], { cwd: PACK, encoding: 'utf8' });
    cli('budget.mjs', ['check', 'apply.easy_apply', '--target', 'ex-new', '--company', 'Example Robotics', '--batch-id', `${day}-apply-1`, '--item', '1', '--today', day, '--json'], b);
  }

  // 6. The settings words switch the filler on and print the LinkedIn terms warning.
  const s = makeStudent('');
  cli('settings.mjs', ['request', 'turn on easy apply filling'], s);
} finally {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
}
writeFileSync(join(HERE, 'output.txt'), `${out.join('\n').trimEnd()}\n`);
console.log(`wrote ${join('docs', 'proof', 'fast-lane-easy-apply-2026-12-16', 'output.txt')}`);

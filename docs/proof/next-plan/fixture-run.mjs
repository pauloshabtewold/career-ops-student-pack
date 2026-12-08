#!/usr/bin/env node
// End-to-end run of the next plan (M-001..M-004) in the pack on fixture data: find (fixture Pending rows), the real
// daily triage with a fake model reply, the real rank-queue CLI, the real fillPlans() with fake writing and render steps,
// then the one gate with the real CLIs: session-fill leftovers and answer, apply-gate record (table and summary),
// record --submit on the student's reply (refused without --go, refused on a contradicting go, then a go), applied.mjs (budget rows and the Applied tracker row through upstream
// merge-tracker.mjs), the blocked-click path on a second item (apply-gate blocked, the refused re-submit, applied.mjs
// after the student's own click), and after-apply.mjs due. No browser, no site, no model call and no network: the form
// read is a fixture JSON file and nothing is sent. Everything stays in a temp root, removed at the end.
// The Applied row needs a career-ops checkout for merge-tracker.mjs, reserve-report-num.mjs and set-status.mjs:
// Usage: CAREER_OPS_UPSTREAM_DIR=<career-ops checkout> node docs/proof/next-plan/fixture-run.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { args, jobUrl, line, makeRunner, makeTriageRoot } from '../../../tests/helpers/triage-harness.mjs';
import { PACK_ROOT } from '../../../tests/helpers/script-harness.mjs';
import { echoReply } from '../../../tests/helpers/tailor-stubs.mjs';
import { dailyTriage } from '../../../scripts/daily-triage.mjs';
import { fillPlans } from '../../../scripts/fill-plan.mjs';

const UPSTREAM = process.env.CAREER_OPS_UPSTREAM_DIR;
if (!UPSTREAM || !existsSync(join(UPSTREAM, 'merge-tracker.mjs'))) {
  console.error('fixture-run: set CAREER_OPS_UPSTREAM_DIR to a career-ops checkout (it supplies merge-tracker.mjs)');
  process.exit(2);
}
const TODAY = '2026-10-27';
const CV = '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Experience\n\n### Example Co, Remote\n**Data Intern**\n2025 - Present\n\n- Built a Python tool used by 40 people\n\n## Skills\nPython, SQL\n';
const POSTING = (title) => `Example Robotics hires a ${title}. Required: Python. Preferred: Kubernetes, Go. Open to current students.`;
const titles = ['Software Engineer Intern', 'Data Intern'];
const r = makeTriageRoot({ pending: titles.map((t, i) => line(jobUrl(i + 1), 'Example Robotics', t, 'Remote', 'src=fixture')) });
// The pack lint bans the em dash (U+2014) in tracked files, so tool output shows it as a colon between words and a
// hyphen in an empty table cell.
const show = (text) => String(text).split(r.root).join('<root>').replace(/\| \u2014 \|/g, '| - |').replace(/ \u2014 /g, ': ').replace(/\u2014/g, '-');
const say = (l = '') => console.log(show(l));
const ENV = { ...process.env, CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '', CLAUDE_CODE_ENTRYPOINT: '', TZ: 'America/Chicago' };
const quote = (a) => (/[\s'"$]/.test(a) ? `'${a.replace(/'/g, "'\\''")}'` : a);
function cli(script, argv, { today = true } = {}) {
  const full = [join(PACK_ROOT, 'scripts', script), ...argv, '--root', r.root, '--data-dir', r.data, ...(today ? ['--today', TODAY] : [])];
  const res = spawnSync(process.execPath, full, { cwd: PACK_ROOT, encoding: 'utf8', env: ENV });
  say(`$ node scripts/${script} ${argv.map(quote).join(' ')}`);
  if (res.stdout.trim()) say(res.stdout.trimEnd());
  if (res.stderr.trim()) say(`[stderr] ${res.stderr.trimEnd()}`);
  say(`[exit ${res.status}]`);
  say();
  return res;
}
const actions = () => (existsSync(r.file('data/action-log.tsv')) ? r.read('data/action-log.tsv').trimEnd().split('\n').map((l) => l.split('\t')).map((c) => `${c[3]}\t${c[5]}\t${c[6]}\t${c[7]}`).join('\n') : '(none)');

try {
  r.write('cv.md', CV);
  r.write('config/profile.yml', 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  for (const s of ['merge-tracker.mjs', 'reserve-report-num.mjs', 'set-status.mjs']) symlinkSync(join(UPSTREAM, s), r.file(s));

  say('## 1. Find: two fixture postings in data/pipeline.md Pending (as a scan writes them)');
  say(r.read('data/pipeline.md').trimEnd());
  say();

  say('## 2. Triage: scripts/daily-triage.mjs dailyTriage() with a fake model reply (REQS lines; no model call)');
  const claude = (_a, opts) => {
    const prompt = String(opts.input ?? '');
    const id = [...prompt.matchAll(/^- \[(b[0-9a-f]{10})\]/gm)].map((m) => m[1])[0];
    const reqs = (score) => ({ verdict: 'PASS', reqs: [{ text: 'Python', required: true, status: 'met', bullet: id }, { text: 'Kubernetes', required: false, status: 'missing' }, { text: 'Go', required: false, status: 'missing' }, { text: 'Rust', required: false, status: 'missing' }], reason: `fixture fit ${score}`, pay: null });
    const reply = titles.map((_, i) => `REQS: ${jobUrl(i + 1)} | ${JSON.stringify(reqs(i))}`).join('\n');
    say('fake model reply:');
    say(reply);
    return reply;
  };
  const { runner } = makeRunner(r, { claude, fetch: (url) => POSTING(titles[Number(url.match(/(\d+)$/)[1]) - 1]) });
  await dailyTriage({ ...args(r), runner, say: (l) => say(l) });
  say();
  say('data/pipeline.md Pending after triage:');
  say(r.read('data/pipeline.md').split('\n').filter((l) => l.startsWith('- [')).join('\n'));
  say();

  say('## 3. Rank: the real rank-queue CLI');
  const ranked = cli('rank-queue.mjs', ['--json', '--n', '2']);
  const rows = JSON.parse(ranked.stdout).map((x) => ({ ...x, jobText: POSTING(x.title) }));

  say('## 4. Fill plans: scripts/fill-plan.mjs fillPlans() on the ranked rows (fake resume render and writing; no model call)');
  const FORM = (url) => ({ url, fields: [
    { selector: '#first_name', label: 'First Name', name: 'first_name', type: 'text', required: true },
    { selector: '#last_name', label: 'Last Name', name: 'last_name', type: 'text', required: true },
    { selector: '#email', label: 'Email', name: 'email', type: 'email', required: true },
    { selector: '#resume', label: 'Resume/CV', name: 'resume', type: 'file', required: true },
    { selector: '#language', label: 'Which programming language do you like best?', name: 'language', type: 'text', required: true },
    { selector: '#start', label: 'Earliest start date', name: 'start', type: 'text', required: true },
    { selector: '#nickname', label: 'Nickname', name: 'nickname', type: 'text' },
  ] });
  const deps = {
    fieldsFor: (row) => FORM(row.url),
    fetchJob: async (row) => POSTING(row.title),
    headless: async (o) => (o.step === 'review' ? { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' } : o.step === 'tailor-resume' ? { text: echoReply(o.prompt), usage: null, model: 'sonnet' } : { text: '' }),
    buildResume: async (o) => {
      mkdirSync(o.outDir, { recursive: true });
      writeFileSync(join(o.outDir, 'resume.html'), '<html><body>Jordan Testwell</body></html>');
      writeFileSync(join(o.outDir, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
      return { code: 0, html: join(o.outDir, 'resume.html'), pdf: join(o.outDir, 'resume.pdf') };
    },
    atsCheck: async () => ({ ok: true, problems: [] }),
    live: async () => ({ result: 'active' }),
    runId: 'proof',
  };
  const res = await fillPlans({ paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT }, rows, today: TODAY, deps, say: (l) => say(l) });
  const id = res.ids[0];
  say();
  say(`batch page data/batches/${id}.md:`);
  say(r.read(`data/batches/${id}.md`).trimEnd());
  say();
  cli('batch.mjs', ['approve', id, 'approve all'], { today: false });

  say('## 5. Fill item 1 in a session: rename the resume, ask the blank required fields in one message, record the answers');
  cli('session-fill.mjs', ['resume', '--batch-id', id, '--item', '1'], { today: false });
  cli('session-fill.mjs', ['leftovers', '--batch-id', id, '--item', '1'], { today: false });
  cli('session-fill.mjs', ['answer', '--batch-id', id, '--item', '1', '--field', '#language', '--value', 'Python', '--source', 'user'], { today: false });
  cli('session-fill.mjs', ['answer', '--batch-id', id, '--item', '1', '--field', '#start', '--value', 'May 2027', '--source', 'user'], { today: false });
  say('(the student says start dates are always "May 2027"; the session saves that handling after their yes)');
  writeFileSync(r.file('handling.json'), JSON.stringify({ value: 'May 2027' }));
  cli('session-fill.mjs', ['handle', 'start_date', '--input', r.file('handling.json'), '--yes'], { today: false });

  // The session's read-back of the filled form (the javascript_tool read in the student's Chrome), as a fixture file.
  const readFor = (n) => {
    const plan = JSON.parse(r.read(`data/fill-plans/${id}/${n}.json`));
    const fields = (plan.fields ?? []).filter((f) => f.selector && f.slot !== 'resume').map((f) => ({ selector: f.selector, label: f.label, type: f.type ?? 'text', required: Boolean(f.required), value: f.value ?? '' }));
    const resume = (plan.uploads ?? []).find((u) => u.selector === '#resume');
    fields.push({ selector: '#resume', label: 'Resume/CV', type: 'file', required: true, files: [basename(resume?.path ?? plan.resume ?? '')] });
    fields.push({ selector: '#privacy', label: 'I agree to the privacy policy', type: 'checkbox', required: true, checked: true, value: 'on' });
    const file = r.file(`read-${n}.json`);
    writeFileSync(file, JSON.stringify({ url: plan.tab?.url ?? plan.url, fields }));
    return file;
  };

  say('## 6. Summary: apply-gate record prints the table and the summary, ending "Submit?"');
  const read1 = readFor(1);
  cli('apply-gate.mjs', ['record', '--batch-id', id, '--item', '1', '--read', read1], { today: false });

  say('## 7. The session judges the student\'s reply: a question gets no --go, a go the words contradict is refused, then "go ahead" with --go; the click, then applied.mjs writes the budget rows and the Applied row');
  say('(the student asks "should I submit?": a question, not a go-ahead, so the session answers it and passes no --go)');
  cli('apply-gate.mjs', ['record', '--batch-id', id, '--item', '1', '--read', read1, '--submit', '--words', 'should I submit?'], { today: false });
  say('(a misjudged go: the reply says "don\'t submit" and the code backstop refuses the --go)');
  cli('apply-gate.mjs', ['record', '--batch-id', id, '--item', '1', '--read', read1, '--submit', '--words', "don't submit", '--go'], { today: false });
  say('(the student says "go ahead": the session judges it a clear go-ahead for this application)');
  cli('apply-gate.mjs', ['record', '--batch-id', id, '--item', '1', '--read', read1, '--submit', '--words', 'go ahead', '--go'], { today: false });
  say('(the session clicks Submit here; the fixture form shows its confirmation page)');
  cli('applied.mjs', ['--batch-id', id, '--item', '1'], { today: false });

  say('## 8. Blocked click on item 2: the site refuses the click, the item goes back to the student');
  cli('session-fill.mjs', ['resume', '--batch-id', id, '--item', '2'], { today: false });
  cli('session-fill.mjs', ['answer', '--batch-id', id, '--item', '2', '--field', '#language', '--value', 'Python', '--source', 'user'], { today: false });
  cli('session-fill.mjs', ['answer', '--batch-id', id, '--item', '2', '--field', '#start', '--value', 'May 2027', '--source', 'user'], { today: false });
  const read2 = readFor(2);
  cli('apply-gate.mjs', ['record', '--batch-id', id, '--item', '2', '--read', read2], { today: false });
  cli('apply-gate.mjs', ['record', '--batch-id', id, '--item', '2', '--read', read2, '--submit', '--words', 'send it', '--go'], { today: false });
  say('(the session clicks Submit; the fixture page shows an error and no confirmation)');
  cli('apply-gate.mjs', ['blocked', '--batch-id', id, '--item', '2', '--reason', 'the page showed "Something went wrong" after the click'], { today: false });
  cli('apply-gate.mjs', ['record', '--batch-id', id, '--item', '2', '--read', read2, '--submit', '--words', 'submit it', '--go'], { today: false });
  cli('batch.mjs', ['status', id], { today: false });
  say('(the student clicks Submit in that tab themselves and says "submitted")');
  cli('applied.mjs', ['--batch-id', id, '--item', '2'], { today: false });

  say('## 9. In a scheduled run the gate refuses');
  const sched = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'apply-gate.mjs'), 'record', '--batch-id', id, '--item', '1', '--read', read1, '--submit', '--words', 'submit it', '--go', '--root', r.root, '--data-dir', r.data], { cwd: PACK_ROOT, encoding: 'utf8', env: { ...ENV, CAREER_OPS_SCHEDULED: '1' } });
  say(`$ CAREER_OPS_SCHEDULED=1 node scripts/apply-gate.mjs record --batch-id ${id} --item 1 --read <root>/read-1.json --submit --words 'submit it' --go`);
  say((sched.stdout + sched.stderr).trimEnd());
  say(`[exit ${sched.status}]`);
  say();

  say('## 10. After applying: after-apply.mjs due on the day, and 46 days later (past the 45-day Applied close-out)');
  const appliedOn = /\| 1 \| (\d{4}-\d{2}-\d{2}) \|/.exec(r.read('data/applications.md'))?.[1];
  const later = new Date(Date.parse(`${appliedOn}T12:00:00Z`) + 46 * 86400000).toISOString().slice(0, 10);
  for (const day of [appliedOn, later]) {
    const res = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'after-apply.mjs'), 'due', '--root', r.root, '--data-dir', r.data, '--today', day], { cwd: PACK_ROOT, encoding: 'utf8', env: ENV });
    say(`$ node scripts/after-apply.mjs due --today ${day}`);
    say((res.stdout + res.stderr).trimEnd());
    say(`[exit ${res.status}]`);
    say();
  }

  say('data/action-log.tsv (action, company, approval, detail):');
  say(actions());
  say();
  say('data/applications.md:');
  say(r.read('data/applications.md').trimEnd());
} finally {
  r.cleanup();
}

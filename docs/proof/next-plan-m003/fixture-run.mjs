#!/usr/bin/env node
// Live run of the M-003 pack interviewer and reminder flow on fixture data: a temp student root with fake people, the
// real scripts/after-apply.mjs main() for interview, interviewed and due (clock pinned), the real budget.mjs CLI on the
// queued thank-you, the real lib/digest.mjs summary and the real scripts/daily.mjs sendDuePing with a recording fetch.
// Nothing is sent: no mail, no LinkedIn, no calendar API and no network. Everything stays in the temp root, removed at
// the end. Usage: node docs/proof/next-plan-m003/fixture-run.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../../scripts/after-apply.mjs';
import { sendDuePing, todayItems } from '../../../scripts/daily.mjs';
import { summaryLines } from '../../../lib/digest.mjs';
import { PACK_ROOT } from '../../../tests/helpers/script-harness.mjs';

const root = mkdtempSync(join(tmpdir(), 'm003-proof-'));
const data = join(root, 'data');
const show = (text) => String(text).split(root).join('<root>');
const say = (l = '') => console.log(show(l));
const APPS = ['# Applications', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|',
  '| 1 | 2026-11-20 | Northwind Robotics | Software Engineer Intern | 4.2/5 | Interview | no | none | |',
  '| 2 | 2026-11-30 | Tailspin Toys | Data Intern | 4.1/5 | Evaluated | no | none | closes=2026-12-11 |', ''].join('\n');
try {
  for (const d of ['data', 'config']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: Riley Example\n');
  writeFileSync(join(data, 'applications.md'), APPS);
  writeFileSync(join(data, 'contacts.tsv'), 'date\tcompany\tname\tstage\temail\n2026-11-01\tNorthwind Robotics\tAna Ruiz\taccepted\tana.ruiz@example.com\n2026-11-02\tNorthwind Robotics\tLi Wei\taccepted\tli.wei@example.com\n');
  const step = async (argv, today, nowIso) => {
    const lines = [];
    say(`$ after-apply.mjs ${argv.map((a) => (/\s/.test(a) ? `'${a}'` : a)).join(' ')}   (today ${today}, clock ${nowIso})`);
    const code = await main([...argv, '--root', root, '--data-dir', data, '--today', today], { say: (l) => lines.push(String(l)), nowMs: Date.parse(nowIso) });
    lines.forEach((l) => say(l));
    say(`[exit ${code}]`);
    say();
    return lines;
  };
  await step(['interview', '--company', 'Northwind Robotics', '--at', '2026-12-09T10:00', '--minutes', '45', '--interviewer', 'Ana Ruiz:Engineering Manager', '--interviewer', 'Li Wei'], '2026-12-07', '2026-12-07T18:00:00Z');
  await step(['interviewed', '--company', 'Northwind Robotics', '--date', '2026-12-09', '--note', 'Ana Ruiz: I liked hearing how your team tests firmware', '--note', 'Li Wei: Thanks for explaining the deploy pipeline'], '2026-12-09', '2026-12-09T19:30:00Z');
  say('data/contacts.tsv after:');
  say(readFileSync(join(data, 'contacts.tsv'), 'utf8').trimEnd());
  say();
  const batches = readdirSync(join(data, 'batches')).filter((f) => f.endsWith('.json')).sort();
  const items = batches.flatMap((f) => JSON.parse(readFileSync(join(data, 'batches', f), 'utf8')).items.map((it, i) => ({ batch: f.replace(/\.json$/, ''), n: i + 1, ...it })));
  say('outreach batch items (waiting for approval; nothing sent):');
  for (const it of items) say(`- ${it.batch} #${it.n} ${it.action} ${it.channel} -> ${it.target}${it.to ? ` <${it.to}>` : ''} interviewer=${it.interviewer}${it.due_by ? ` due_by=${it.due_by}` : ''}`);
  const thanks = items.find((it) => it.action === 'thanks' && it.target === 'Ana Ruiz');
  say();
  say('thank-you draft to Ana Ruiz:');
  say(`Subject: ${thanks.subject}`);
  say(thanks.message);
  say();
  const due = await step(['due', '--replies-waiting', '2'], '2026-12-10', '2026-12-10T15:00:00Z');
  say('data/calendar/pending.json events:');
  for (const e of JSON.parse(readFileSync(join(data, 'calendar', 'pending.json'), 'utf8'))) say(`- ${e.iCalUID.replace(/@.*/, '')}: ${e.summary} (${e.start.date ?? e.start.dateTime}) alarms ${e.reminders.overrides.map((o) => o.minutes).join(',')}`);
  say();
  const dueToday = todayItems(due.join('\n'));
  say('digest Today section (lib/digest.mjs summaryLines):');
  say(summaryLines({ dueToday, applied: 0, replies: 2 }).slice(0, dueToday.length + 2).join('\n'));
  say();
  const calls = [];
  const res = await sendDuePing({ dataDir: data, config: { outreach: { ping: 'push', ping_push_url_env: 'PROOF_PUSH' } }, count: dueToday.length, env: { PROOF_PUSH: 'https://push.example.invalid/topic' }, fetchFn: async (url, opts) => { calls.push({ url, body: opts.body }); return { ok: true, status: 200 }; }, now: new Date('2026-12-10T15:00:00Z') });
  say(`sendDuePing -> ${JSON.stringify(res)}; recorded fetch: ${JSON.stringify(calls)}`);
  const again = await sendDuePing({ dataDir: data, config: { outreach: { ping: 'push', ping_push_url_env: 'PROOF_PUSH' } }, count: dueToday.length, env: { PROOF_PUSH: 'https://push.example.invalid/topic' }, fetchFn: async (url, opts) => { calls.push({ url, body: opts.body }); return { ok: true, status: 200 }; }, now: new Date('2026-12-10T16:00:00Z') });
  say(`sendDuePing again the same day -> ${JSON.stringify(again)}; fetch calls so far: ${calls.length}`);
  const failed = await sendDuePing({ dataDir: data, config: { outreach: { ping: 'push', ping_push_url_env: 'PROOF_PUSH' } }, count: dueToday.length, env: { PROOF_PUSH: 'https://push.example.invalid/topic' }, fetchFn: async () => { throw new Error('offline'); }, now: new Date('2026-12-11T15:05:00Z') });
  say(`sendDuePing the next day with a failing fetch -> ${JSON.stringify(failed)}`);
  say();
  const budget = (args) => {
    const r = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'budget.mjs'), ...args, '--root', root, '--data-dir', data, '--today', '2026-12-10'], { cwd: PACK_ROOT, encoding: 'utf8', env: { ...process.env, TZ: 'America/Los_Angeles' } });
    say(`$ budget.mjs ${args.map((a) => (/\s/.test(a) ? `'${a}'` : a)).join(' ')} --today 2026-12-10`);
    say((r.stdout + r.stderr).trim());
    say(`[exit ${r.status}]`);
  };
  const check = ['check', 'gmail.send', '--target', 'Ana Ruiz', '--company', 'Northwind Robotics', '--email', 'ana.ruiz@example.com', '--batch-id', thanks.batch, '--item', String(thanks.n), '--approval', 'send all'];
  budget(check);
  say('(fixture approval of the batch, standing in for the user\'s own "approve all")');
  budget(['log', 'batch.approve', '--batch-id', thanks.batch, '--items', '1,2,3,4', '--approval', 'approve all']);
  budget(check);
} finally {
  rmSync(root, { recursive: true, force: true });
}

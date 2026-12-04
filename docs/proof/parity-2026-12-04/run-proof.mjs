// SYNTHETIC FIXTURE: placeholder people, employers and example.com addresses only.
// Proof run for the 2026-12-04 parity pass on fixture data in a temp folder. It starts the real hourly entry
// (scripts/scheduled.mjs --fresh) as a process for the refusals, and drives the same hourly job (autopilot.mjs
// hourly()) in process with a fake automation Chrome and a fake Gmail compose page for the send, while budget.mjs and
// batch.mjs run for real. Nothing reaches Gmail, LinkedIn or the network: the browser is a function that answers 'sent'.
// Usage: node docs/proof/parity-2026-12-04/run-proof.mjs > docs/proof/parity-2026-12-04/output.txt
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeBatches } from '../../../lib/batch-file.mjs';
import { createClock, zonedInstant } from '../../../lib/clock.mjs';
import { resolvePaths } from '../../../lib/paths.mjs';
import { clearDailyRun, markDailyRun } from '../../../lib/run-ledger.mjs';
import { hourly } from '../../../scripts/autopilot.mjs';
import { main as contactMain } from '../../../scripts/contact-search.mjs';
import { main as replyMain } from '../../../scripts/reply-watch.mjs';

const PACK = join(import.meta.dirname, '..', '..', '..');
const TZ = 'America/Chicago';
const today = createClock({ timezone: TZ }).today();
const say = (l = '') => console.log(l);
const node = (args, root) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
const TEXT = 'Hello Riley,\n\nThanks for the note about the campus team.\n\nBest regards,\nSam Placeholder';

function fixture(config) {
  const root = mkdtempSync(join(tmpdir(), 'parity-proof-'));
  for (const d of ['config', 'data', 'modes']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'config', 'student.yml'), `timezone: ${TZ}\n${config}`);
  return { root, data: join(root, 'data'), paths: resolvePaths({ root, dataDir: join(root, 'data') }), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
function emailBatch(f) {
  const [id] = writeBatches(f.data, { date: today, kind: 'outreach', items: [1, 2].map((n) => ({ company: 'Acme Example', role: `Riley Sample ${n} (intro, email to riley${n}@example.com)`, score: null, preview: TEXT, link: '', message: TEXT, action: 'intro', channel: 'email', target: `Riley Sample ${n}`, to: `riley${n}@example.com`, subject: 'State University student, intern role' })) });
  return id;
}
const approve = (f, id, words) => node([join(PACK, 'scripts', 'batch.mjs'), 'approve', id, words, '--root', f.root, '--data-dir', f.data], f.root);
const gmailRows = (f) => readFileSync(join(f.data, 'action-log.tsv'), 'utf8').split('\n').filter((l) => /\tgmail\.(pending|send)\t/.test(l)).map((l) => l.split('\t').slice(3, 5).concat(/item=\d+/.exec(l)?.[0] ?? '').join(' '));
const fakeChrome = { chromeState: async () => ({ port: 9222 }), gmailSignedIn: async () => true, runner: (cmd, args) => `reply-watch: (fake child) ${args[1]}\n`, out: () => {} };

say(`# Parity proof run (${today}, ${TZ})`);

say('\n## 1. Real hourly entry, chrome_in_schedule no: no read, no send');
{
  const f = fixture('chrome_in_schedule: "no"\n');
  const id = emailBatch(f);
  say(`$ node scripts/batch.mjs approve ${id} "send 1"  -> exit ${approve(f, id, 'send 1').status}`);
  const r = node([join(PACK, 'scripts', 'scheduled.mjs'), '--fresh', '--root', f.root, '--data-dir', f.data], f.root);
  say(`$ node scripts/scheduled.mjs --fresh  -> exit ${r.status}`);
  say(r.stdout.split('\n').filter((l) => /^autopilot:|^scheduled:/.test(l)).join('\n'));
  say(`gmail rows in the action log: ${gmailRows(f).length}`);
  f.cleanup();
}

say('\n## 2. Real hourly entry, chrome_in_schedule yes, automation Chrome not running: waits');
{
  const f = fixture('chrome_in_schedule: "yes"\n');
  const id = emailBatch(f);
  approve(f, id, 'send 1');
  const r = node([join(PACK, 'scripts', 'scheduled.mjs'), '--fresh', '--root', f.root, '--data-dir', f.data], f.root);
  say(`$ node scripts/scheduled.mjs --fresh  -> exit ${r.status}`);
  say(r.stdout.split('\n').filter((l) => /^autopilot:/.test(l)).join('\n'));
  say(`gmail rows in the action log: ${gmailRows(f).length}`);
  f.cleanup();
}

say('\n## 3. Hourly job with a fake Chrome: only the approved item goes, once; the unapproved one never');
{
  const f = fixture('chrome_in_schedule: "yes"\n');
  const id = emailBatch(f);
  const r = approve(f, id, 'send 1');
  say(`$ node scripts/batch.mjs approve ${id} "send 1"  -> exit ${r.status}`);
  const clicks = [];
  const browser = async (port) => (clicks.push(port), 'sent');
  markDailyRun(f.data);
  const busy = await hourly({ paths: f.paths, today, deps: { ...fakeChrome, browser } });
  say('while the daily run is in progress:');
  say(busy.lines.map((l) => `  ${l}`).join('\n'));
  say(`  compose-and-send calls: ${clicks.length}`);
  clearDailyRun(f.data);
  for (const run of [1, 2]) {
    const res = await hourly({ paths: f.paths, today, deps: { ...fakeChrome, browser } });
    say(`hourly run ${run}:`);
    say(res.lines.map((l) => `  ${l}`).join('\n'));
    say(`  compose-and-send calls so far: ${clicks.length}`);
  }
  say('gmail rows in the action log (action, target, item):');
  say(gmailRows(f).map((l) => `  ${l}`).join('\n'));
  f.cleanup();
}

say('\n## 4. No approval at all: nothing is sent');
{
  const f = fixture('chrome_in_schedule: "yes"\n');
  emailBatch(f);
  const clicks = [];
  const res = await hourly({ paths: f.paths, today, deps: { ...fakeChrome, browser: async (p) => (clicks.push(p), 'sent') } });
  say(res.lines.map((l) => `  ${l}`).join('\n'));
  say(`  compose-and-send calls: ${clicks.length}`);
  f.cleanup();
}

say('\n## 5. reply-watch gmail on a fake Gmail read: a stop request from an outreach contact ends outreach, drafts only');
{
  const f = fixture('');
  writeFileSync(join(f.data, 'action-log.tsv'), `ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail\n${new Date().toISOString()}\t${today}\ts1\tgmail.send\tRiley Sample\tAcme Example\tsend 1\tbatch=b;item=1;email=riley@example.com\n`);
  const out = [];
  const code = await replyMain(['gmail', '--root', f.root, '--data-dir', f.data], { say: (l) => out.push(l), chromeState: async () => ({ port: 9222 }), readReplyMail: async ({ query }) => (out.push(`(fake Gmail search: ${query})`), [{ id: 'm1', ts: new Date().toISOString(), from: 'riley@example.com', subject: '', text: 'Please stop emailing me.', channel: 'email' }]) });
  say(`exit ${code}`);
  say(out.map((l) => `  ${l}`).join('\n'));
  say(`  action log now has: ${readFileSync(join(f.data, 'action-log.tsv'), 'utf8').split('\n').filter(Boolean).slice(1).map((l) => l.split('\t')[3]).join(', ')}`);
  f.cleanup();
}

say('\n## 6. contact-search due with a fake people page at noon local time: queued companies in order, stops at the hourly limit');
{
  const noon = () => zonedInstant(today, TZ, 12, 0);
  const f = fixture('outreach:\n  linkedin_risk_ack: "2026-12-01"\n');
  const out = [];
  const reads = [];
  const runner = (cmd, args) => (reads.push(decodeURIComponent(String(args.find((a) => String(a).includes('/search/results/people/'))).replace(/.*keywords=([^&]*).*/, '$1'))), 'Riley Sample • 2nd\nUniversity Recruiter');
  const code = await contactMain(['due', '--root', f.root, '--data-dir', f.data, '--today', today], { say: (l) => out.push(l), nowFn: noon, runner, queue: ['Alpha Co', 'Beta Co', 'Gamma Co', 'Delta Co'].map((company) => ({ company })) });
  say(`exit ${code}; people searches read: ${reads.join(' | ')}`);
  say(out.map((l) => `  ${l}`).join('\n'));
  const plain = fixture('');
  const refused = await contactMain(['due', '--root', plain.root, '--data-dir', plain.data, '--today', today], { say: (l) => out.push(l), nowFn: noon, runner: () => { throw new Error('no read'); }, queue: [{ company: 'Alpha Co' }] });
  say(`without the LinkedIn acknowledgement: exit ${refused}; ${out.at(-1)}`);
  plain.cleanup();
  f.cleanup();
}

say('\n## 7. Hourly job with a fake Chrome and the LinkedIn acknowledgement: contact search once a day, inside the LinkedIn window');
{
  const f = fixture('chrome_in_schedule: "yes"\noutreach:\n  linkedin_risk_ack: "2026-12-01"\n');
  const children = [];
  const runner = (cmd, args) => {
    const script = String(args[0]).split(/[\\/]/).pop();
    children.push(`${script} ${args[1]}`);
    return script === 'contact-search.mjs' ? 'contact-search: (fake child) 3 of 4 due companies searched\n' : 'reply-watch: (fake child)\n';
  };
  for (const hhmm of ['05:00', '08:00', '09:00', '21:00']) {
    const [h, m] = hhmm.split(':').map(Number);
    children.length = 0;
    const res = await hourly({ paths: f.paths, today, deps: { ...fakeChrome, runner, nowFn: () => zonedInstant(today, TZ, h, m) } });
    say(`hourly run at ${hhmm}: children ${children.join(', ')}`);
    for (const l of res.lines.filter((x) => x.startsWith('contact search'))) say(`  ${l}`);
  }
  f.cleanup();
}

say('\n## 8. A send that fails in Chrome stops the hourly run; a signed-out Gmail spends nothing');
{
  const f = fixture('chrome_in_schedule: "yes"\n');
  const id = emailBatch(f);
  approve(f, id, 'send all');
  const out = await hourly({ paths: f.paths, today, deps: { ...fakeChrome, gmailSignedIn: async () => false, browser: async () => 'sent' } });
  say('signed out:');
  say(out.lines.filter((l) => l.startsWith('send approved')).map((l) => `  ${l}`).join('\n'));
  say(`  gmail rows in the action log: ${gmailRows(f).length}`);
  const tries = [];
  const res = await hourly({ paths: f.paths, today, deps: { ...fakeChrome, browser: async (p) => (tries.push(p), 'no-button') } });
  say('Send button missing:');
  say(res.lines.filter((l) => l.startsWith('send approved')).map((l) => `  ${l}`).join('\n'));
  say(`  compose attempts: ${tries.length}; gmail rows (action, target, item): ${gmailRows(f).join('; ')}`);
  f.cleanup();
}

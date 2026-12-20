// scripts/browser-queue.mjs: the fixed queue order, held LinkedIn reads, begin/done tokens with the budget spent first,
// the guard on captured pages, the scheduled refusal, and the text of modes/browser-queue.md and modes/run.md (the
// standard fill path and the Apply scope override). Synthetic data only.
//
// Run:  node --test tests/scripts/browser-queue.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serializeTsv } from '../../lib/tsv.mjs';
import { writeBatches } from '../../lib/batch-file.mjs';
import { recordSkip } from '../../lib/read-runner.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';
import { TOKENS_FILE, main } from '../../scripts/browser-queue.mjs';
import { main as sessionFillMain } from '../../scripts/session-fill.mjs';

const HEADER = ['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'];
const NOON = new Date('2026-12-07T18:00:00Z');
const LATE = new Date('2026-12-08T05:00:00Z');
const ACK = 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n  school: "State University"\n';
const row = (o) => ({ ts: '2026-12-07T15:00:00.000Z', date: '2026-12-07', session: 's', target: '', company: '', approval: '', detail: '', ...o });

function setup({ config = ACK, rows = [], apply = true, outreach = true } = {}) {
  const r = makeRoot({ config });
  const log = [...rows];
  if (apply) {
    const [id] = writeBatches(r.data, { date: '2026-12-06', kind: 'apply', items: [{ company: 'Example Robotics', role: 'Intern', link: 'https://jobs.lever.co/example/abc', plan: '' }, { company: 'Sample Labs', role: 'Intern', link: 'https://boards.greenhouse.io/sample/jobs/1', plan: '' }] });
    mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
    writeFileSync(join(r.data, 'fill-plans', id, '1.json'), JSON.stringify({ fields: [{ label: 'First name' }], url: 'https://jobs.lever.co/example/abc/apply', resume: '/tmp/r.pdf' }));
    log.push(row({ action: 'batch.approve', detail: `batch=${id};items=1,2` }));
  }
  if (outreach) {
    const [id] = writeBatches(r.data, { date: '2026-12-06', kind: 'outreach', items: [{ company: 'Example Robotics', target: 'Riley Sample', channel: 'email' }, { company: 'Example Robotics', target: 'Jordan Fixture', channel: 'linkedin' }] });
    log.push(row({ action: 'batch.approve', detail: `batch=${id};items=1,2` }));
    log.push(row({ action: 'gmail.send', target: 'Casey Old', detail: 'email=casey.old@example.com;batch=old;item=1' }));
  }
  writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(HEADER, log));
  writeFileSync(join(r.data, 'forms-to-read.json'), JSON.stringify([{ url: 'https://jobs.ashbyhq.com/example/123', company: 'Ashby Example' }]));
  return r;
}

async function run(r, argv, { now = NOON, env = {}, queue = [{ company: 'Example Robotics' }] } = {}) {
  const lines = [];
  const code = await main([...argv, '--root', r.root, '--data-dir', r.data, '--today', '2026-12-07'], { out: (l) => lines.push(l), now, env: { ...process.env, CAREER_OPS_SCHEDULED: '', ...env }, queue });
  return { code, out: lines.join('\n') };
}

const capture = (r, { url = 'https://www.linkedin.com/jobs/search/?keywords=intern', title = 'Jobs | LinkedIn', text = 'My Network Messaging Notifications\nSoftware Engineering Intern\nExample Robotics\nChicago, IL', links = [{ text: 'Software Engineering Intern', href: 'https://www.linkedin.com/jobs/view/4100000001/' }, { text: 'Example Robotics', href: 'https://www.linkedin.com/company/example-robotics/' }] } = {}) => {
  const file = join(r.root, `page-${Math.random().toString(16).slice(2)}.json`);
  writeFileSync(file, JSON.stringify({ url, title, text, links }));
  return file;
};
const tokenOf = (out) => /token: ([0-9a-f]{16})/.exec(out)?.[1];
const actions = (r) => readFileSync(join(r.data, 'action-log.tsv'), 'utf8');

test('M-002-S1 list prints guard, replies, fill, sends, forms, then reads, and the fill gate names the standard fill path', async () => {
  const r = setup({ rows: [row({ action: 'linkedin.guard', detail: 'state=logged-out' })] });
  try {
    const { code, out } = await run(r, ['list']);
    assert.equal(code, 0, out);
    const ids = [...out.matchAll(/^\d+\. .*\(([^()]+)\)$/gm)].map((m) => m[1]);
    assert.deepEqual(ids.slice(0, 4), ['guard', 'replies-gmail', 'linkedin-messages', 'linkedin-accepted']);
    const kinds = JSON.parse((await run(r, ['list', '--json'])).out).map((i) => i.kind);
    const order = ['guard', 'replies', 'fill', 'send', 'form', 'read'];
    assert.deepEqual(kinds, [...kinds].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
    assert.ok(kinds.includes('fill') && kinds.includes('send') && kinds.includes('form') && kinds.includes('read'));
    assert.match(out, /fill:2026-12-06-apply-1:1/);
    assert.match(out, /send:2026-12-06-outreach-1:1\)\n {3}do: send it through mail-send\.mjs/);
    assert.match(out, /send:2026-12-06-outreach-1:2\)\n {3}do: send it through linkedin-send\.mjs/);
    assert.match(out, /Sample Labs https:\/\/boards\.greenhouse\.io\/sample\/jobs\/1 \(form:[0-9a-f]{12}\)/, 'an approved item whose plan has no fields is a form to read');
    assert.match(out, /Ashby Example/);
    assert.match(out, /linkedin-fresh/);
    assert.match(out, /contacts:Example Robotics/);
    const fill = JSON.parse((await run(r, ['list', '--json'])).out).find((i) => i.kind === 'fill').gate;
    for (const want of [/modes\/run\.md/, /modes\/apply-loop\.md step 5/, /node student\/scripts\/session-fill\.mjs page-script 2026-12-06-apply-1 1/, /run in the form's tab with javascript_tool, unchanged, until the part whose part equals its of/, /session-fill\.mjs answer --input FILE/, /session-fill\.mjs read-script --batch-id 2026-12-06-apply-1 --item 1/, /apply-gate\.mjs record --batch-id 2026-12-06-apply-1 --item 1 --read FILE --shot PNG/, /then Claude for the rest/, /plan\.tab\.url \(https:\/\/jobs\.lever\.co\/example\/abc\/apply\)/, /never a short link/, /plan\.resume with file_upload on the hidden file input/, /after the resume upload read every field back/, /clicks Submit themselves/, /'submit it'/, /apply-gate\.mjs record --batch-id 2026-12-06-apply-1 --item 1 --read FILE --submit --words/, /only after it exits 0/, /applied\.mjs --batch-id 2026-12-06-apply-1 --item 1/]) {
      assert.match(fill, want);
    }
  } finally {
    r.cleanup();
  }
});

// Fix-all 2026-12-08 ISS-01: the fill gate names the form URL (plan.tab.url, else the form route of plan.url), never a
// Lever posting page that has no form.
test('ISS-01 the fill gate opens plan.tab.url, or the form route of a posting-only plan.url', async () => {
  const r = setup({ outreach: false });
  try {
    const dir = join(r.data, 'fill-plans');
    const [batch] = readdirSync(dir);
    const plan = join(dir, batch, '1.json');
    writeFileSync(plan, JSON.stringify({ fields: [{ label: 'First name' }], url: 'https://jobs.lever.co/example/abc', resume: '/tmp/r.pdf' }));
    let gate = JSON.parse((await run(r, ['list', '--json'])).out).find((i) => i.kind === 'fill').gate;
    assert.match(gate, /plan\.tab\.url \(https:\/\/jobs\.lever\.co\/example\/abc\/apply\)/, 'no tab: the Lever form route');
    writeFileSync(plan, JSON.stringify({ fields: [{ label: 'First name' }], url: 'https://jobs.lever.co/example/abc', tab: { url: 'https://jobs.lever.co/example/abc/apply?lever-source=x' }, resume: '/tmp/r.pdf' }));
    gate = JSON.parse((await run(r, ['list', '--json'])).out).find((i) => i.kind === 'fill').gate;
    assert.match(gate, /\(https:\/\/jobs\.lever\.co\/example\/abc\/apply\?lever-source=x\)/, 'the tab the plan wrote');
    const form = JSON.parse((await run(r, ['list', '--json'])).out).find((i) => i.kind === 'form' && /ashbyhq/.test(i.target));
    assert.match(form.gate, /open https:\/\/jobs\.ashbyhq\.com\/example\/123\/application in a Claude tab/, 'a form read opens the Ashby form route, not the posting page');
  } finally {
    r.cleanup();
  }
});

test('a Lever forms-to-read row opens the form route, and import-read under the posting URL the gate names clears it', async () => {
  const r = setup({ apply: false, outreach: false });
  try {
    const posting = 'https://jobs.lever.co/example/def';
    writeFileSync(join(r.data, 'forms-to-read.json'), JSON.stringify([{ url: posting, company: 'Lever Example' }]));
    const form = JSON.parse((await run(r, ['list', '--json'])).out).find((i) => i.kind === 'form');
    assert.match(form.gate, /open https:\/\/jobs\.lever\.co\/example\/def\/apply in a Claude tab/, 'the read opens the Lever form route');
    const named = /import-read --read <file> --url '([^']+)'/.exec(form.gate)?.[1];
    assert.equal(named, posting, 'the save step names the posting URL, the key fill-plan looks up');
    const file = join(r.root, 'page-read.json');
    writeFileSync(file, JSON.stringify({ url: `${posting}/apply`, form: '#application-form', submit: '#application-form button', submitText: 'Submit application', fields: [{ selector: '#name', label: 'Full name*', name: 'name', id: 'name', type: 'text', required: true, value: '', text: '' }] }));
    const said = [];
    assert.equal(await sessionFillMain(['import-read', '--read', file, '--url', named, '--root', r.root, '--data-dir', r.data], { say: (l) => said.push(l) }), 0, said.join('\n'));
    const after = JSON.parse((await run(r, ['list', '--json'])).out);
    assert.ok(!after.some((i) => i.kind === 'form'), JSON.stringify(after));
  } finally {
    r.cleanup();
  }
});

// M-004-S12
test('M-004-S12 list offers every unsubmitted, unblocked application item with no approval and leaves out finish-yourself, blocked and submitted items', async () => {
  const r = setup({ apply: false, outreach: false });
  try {
    const items = [1, 2, 3, 4].map((n) => ({ company: `Example Co ${n}`, role: 'Intern', link: `https://jobs.lever.co/example${n}/abc`, plan: '' }));
    const [id] = writeBatches(r.data, { date: '2026-12-06', kind: 'apply', items, finishYourself: [{ company: 'Example Co 4', role: 'Intern', link: items[3].link, reason: 'CAPTCHA' }] });
    mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
    for (const n of [1, 2, 3]) writeFileSync(join(r.data, 'fill-plans', id, `${n}.json`), JSON.stringify({ fields: [{ label: 'First name' }], url: `${items[n - 1].link}/apply` }));
    writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(HEADER, [
      row({ action: 'apply.submit', company: 'Example Co 2', detail: `batch=${id};item=2` }),
      row({ action: 'apply.pending', company: 'Example Co 3', approval: 'submit it', detail: `batch=${id};item=3` }),
      row({ action: 'apply.blocked', ts: '2026-12-07T15:05:00.000Z', company: 'Example Co 3', approval: 'site refused the click', detail: `batch=${id};item=3` }),
    ]));
    const list = JSON.parse((await run(r, ['list', '--json'])).out);
    assert.deepEqual(list.filter((i) => i.kind === 'fill').map((i) => i.id), [`fill:${id}:1`]);
    assert.ok(!list.some((i) => /Example Co [234]/.test(i.target ?? '')), JSON.stringify(list));
    assert.doesNotMatch(actions(r), /batch\.approve/);
  } finally {
    r.cleanup();
  }
});

test('M-002-S2 without a current acknowledgement LinkedIn reads are held; outside the window fresh and contacts are held; a budget wait names its time; an empty queue says so', async () => {
  const old = setup({ config: 'outreach:\n  linkedin_risk_ack: "2026-12-03"\n' });
  try {
    const items = JSON.parse((await run(old, ['list', '--json'])).out).filter((i) => /^linkedin|^contacts:/.test(i.id));
    assert.ok(items.length >= 3);
    for (const i of items) assert.match(i.reason, /not acknowledged/);
  } finally {
    old.cleanup();
  }
  const r = setup({ rows: [row({ action: 'linkedin.inbox_read', ts: '2026-12-07T17:50:00.000Z', target: 'messages' }), row({ action: 'linkedin.inbox_read', ts: '2026-12-07T17:55:00.000Z', target: 'accepted' })] });
  try {
    const late = JSON.parse((await run(r, ['list', '--json'], { now: LATE })).out);
    assert.match(late.find((i) => i.id === 'linkedin-fresh').reason, /outside the LinkedIn window/);
    assert.match(late.find((i) => i.id === 'contacts:Example Robotics').reason, /outside the LinkedIn window/);
    const noon = JSON.parse((await run(r, ['list', '--json'])).out);
    assert.match(noon.find((i) => i.id === 'linkedin-messages').reason, /budget wait; earliest \d{4}-/);
    assert.equal((await run(r, ['begin', 'linkedin-messages'])).code, 4);
  } finally {
    r.cleanup();
  }
  const empty = makeRoot();
  try {
    assert.equal((await run(empty, ['list'])).out, 'browser queue: nothing waiting');
  } finally {
    empty.cleanup();
  }
});

test('M-002-S3 every command refuses inside a scheduled run and writes nothing', async () => {
  const r = setup();
  try {
    const before = actions(r);
    // DIF-064: begin and done name the item in the refusal; list has no item.
    for (const [argv, tail] of [[['list'], ''], [['begin', 'linkedin-fresh'], ' (item linkedin-fresh)'], [['done', 'linkedin-fresh', '--token', 'x', '--page', 'y'], ' (item linkedin-fresh)'], [['begin', 'send:2026-12-07-outreach-1:2'], ' (item send:2026-12-07-outreach-1:2)']]) {
      const res = await run(r, argv, { env: { CAREER_OPS_SCHEDULED: '1' } });
      assert.equal(res.code, 3);
      assert.equal(res.out, `browser-queue: never runs inside a scheduled run; a live session works the queue${tail}`);
    }
    assert.equal(actions(r), before);
    assert.equal(existsSync(join(r.data, TOKENS_FILE)), false);
  } finally {
    r.cleanup();
  }
});

test('M-002-S4 begin linkedin-fresh spends the fresh search first; done with its token queues the job cards and marks the rotation read ok', async () => {
  const r = setup({ apply: false, outreach: false });
  try {
    const begin = await run(r, ['begin', 'linkedin-fresh']);
    assert.equal(begin.code, 0, begin.out);
    assert.match(begin.out, /^url: https:\/\/www\.linkedin\.com\/jobs\/search\//m);
    assert.match(begin.out, /capture: run the output of browser-queue\.mjs script/);
    assert.match(actions(r), /linkedin\.fresh_search\tfresh-search\t\t\tvia=browser-queue/);
    const done = await run(r, ['done', 'linkedin-fresh', '--token', tokenOf(begin.out), '--page', capture(r)]);
    assert.equal(done.code, 0, done.out);
    assert.match(r.read('data/pipeline.md'), /jobs\/view\/4100000001.*Example Robotics/);
    const rotation = JSON.parse(r.read('data/linkedin-rotation.json'));
    assert.ok(JSON.stringify(rotation).includes('lastOk'), JSON.stringify(rotation));
  } finally {
    r.cleanup();
  }
});

test('two begins at once pass the budget check once: the check and its log row share one lock', async () => {
  const r = setup({ apply: false, outreach: false });
  try {
    const both = await Promise.all([run(r, ['begin', 'linkedin-fresh']), run(r, ['begin', 'linkedin-fresh'])]);
    assert.deepEqual(both.map((b) => b.code).sort(), [0, 4], both.map((b) => b.out).join('\n---\n'));
    assert.equal(actions(r).split('\n').filter((l) => l.includes('linkedin.fresh_search')).length, 1);
  } finally {
    r.cleanup();
  }
});

test('M-002-S5 done refuses unknown, used, other-item and expired tokens; a budget refusal logs nothing; two done calls at once ingest once', async () => {
  const r = setup({ apply: false, outreach: false });
  try {
    assert.equal((await run(r, ['done', 'linkedin-fresh', '--token', 'feedfeedfeedfeed', '--page', capture(r)])).code, 3);
    const begin = await run(r, ['begin', 'linkedin-fresh']);
    const token = tokenOf(begin.out);
    assert.equal((await run(r, ['done', 'linkedin-messages', '--token', token, '--page', capture(r)])).code, 3);
    const expired = await run(r, ['done', 'linkedin-fresh', '--token', token, '--page', capture(r)], { now: new Date(NOON.getTime() + 61 * 60000) });
    assert.equal(expired.code, 3);
    assert.match(expired.out, /older than one hour/);
    assert.equal(r.exists('data/pipeline.md'), false, 'nothing ingested');
    const again = await run(r, ['begin', 'linkedin-fresh']);
    assert.equal(again.code, 4, 'the hourly fresh search was spent');
    assert.match(again.out, /earliest/);
    assert.equal((actions(r).match(/linkedin\.fresh_search/g) ?? []).length, 1);

    const r2 = setup({ apply: false, outreach: false });
    try {
      const t2 = tokenOf((await run(r2, ['begin', 'linkedin-fresh'])).out);
      const page = capture(r2);
      const child = () => new Promise((done) => {
        const p = spawn(process.execPath, ['--input-type=module', '-e', `import { main } from ${JSON.stringify(pathToFileURL(join(PACK_ROOT, 'scripts', 'browser-queue.mjs')).href)}; process.exitCode = await main(['done', 'linkedin-fresh', '--token', '${t2}', '--page', ${JSON.stringify(page)}, '--root', ${JSON.stringify(r2.root)}, '--data-dir', ${JSON.stringify(r2.data)}, '--today', '2026-12-07'], { now: new Date('${NOON.toISOString()}'), env: {} });`], { stdio: ['ignore', 'pipe', 'pipe'] });
        p.on('close', (code) => done(code));
      });
      const codes = (await Promise.all([child(), child()])).sort();
      assert.deepEqual(codes, [0, 3]);
      assert.equal((r2.read('data/pipeline.md').match(/4100000001/g) ?? []).length, 1);
    } finally {
      r2.cleanup();
    }
    const used = await run(r, ['done', 'linkedin-fresh', '--token', token, '--page', capture(r)]);
    assert.equal(used.code, 3);
  } finally {
    r.cleanup();
  }
});

test('M-002-S6 a captured checkpoint page records a guard stop and adds no job; a signed-out page records a pause', async () => {
  for (const [page, state] of [[{ url: 'https://www.linkedin.com/checkpoint/challenge/abc', title: 'Security Verification | LinkedIn', text: 'We noticed some unusual activity' }, 'checkpoint'], [{ url: 'https://www.linkedin.com/authwall', title: 'Sign in | LinkedIn', text: 'Sign in to view' }, 'logged-out']]) {
    const r = setup({ apply: false, outreach: false });
    try {
      const token = tokenOf((await run(r, ['begin', 'linkedin-fresh'])).out);
      const res = await run(r, ['done', 'linkedin-fresh', '--token', token, '--page', capture(r, page)]);
      assert.equal(res.code, 3);
      assert.match(res.out, new RegExp(`LinkedIn showed a ${state} page; LinkedIn work is ${state === 'checkpoint' ? 'stopped' : 'paused'}`));
      assert.match(actions(r), new RegExp(`linkedin\\.guard\\t[^\\n]*state=${state}`));
      assert.equal(r.exists('data/pipeline.md'), false);
    } finally {
      r.cleanup();
    }
  }
});

test('M-002-S7 done for messages polls the conversations, accepted records invitations and contacts saves the people found', async () => {
  const r = setup({ apply: false, outreach: false, rows: [row({ action: 'linkedin.connect', target: 'Jordan Fixture', company: 'Example Robotics' })] });
  try {
    const m = tokenOf((await run(r, ['begin', 'linkedin-messages'])).out);
    const messages = await run(r, ['done', 'linkedin-messages', '--token', m, '--page', capture(r, { url: 'https://www.linkedin.com/messaging/', title: 'Messaging | LinkedIn', text: 'My Network Messaging Notifications', links: [] })]);
    assert.equal(messages.code, 0, messages.out);
    assert.match(messages.out, /linkedin-messages done \(read 0\)/);
    const a = tokenOf((await run(r, ['begin', 'linkedin-accepted'])).out);
    const accepted = await run(r, ['done', 'linkedin-accepted', '--token', a, '--page', capture(r, { url: 'https://www.linkedin.com/mynetwork/invite-connect/connections/', title: 'Connections | LinkedIn', text: 'My Network Messaging Notifications\nJordan Fixture\nSoftware Engineer at Example Robotics\nConnected 1 hour ago', links: [] })]);
    assert.equal(accepted.code, 0, accepted.out);
    assert.match(accepted.out, /linkedin-accepted done \(recorded \d+\)/);
    // The accepted invitation made Jordan Fixture a contact at Example Robotics, so the contact search runs for a company with none.
    const queue = [{ company: 'Sample Labs' }];
    const c = tokenOf((await run(r, ['begin', 'contacts:Sample Labs'], { queue })).out);
    assert.ok(c, 'contacts begin issues a token');
    const people = await run(r, ['done', 'contacts:Sample Labs', '--token', c, '--page', capture(r, { url: 'https://www.linkedin.com/search/results/people/?keywords=Sample%20Labs', title: 'Search | LinkedIn', text: 'My Network Messaging Notifications\nRiley Sample\nSoftware Engineer at Sample Labs\nChicago', links: [{ text: 'Riley Sample', href: 'https://www.linkedin.com/in/riley-sample/' }] })], { queue });
    assert.equal(people.code, 0, people.out);
    assert.match(actions(r), /linkedin\.contact_search\tcontact-search\tSample Labs/);
  } finally {
    r.cleanup();
  }
});

test('M-002-S8 skipped reads appear as read items with their reason, and a read that later succeeded is gone', async () => {
  const r = setup({ apply: false, outreach: false, config: '' });
  try {
    const paths = { root: r.root, dataDir: r.data };
    await recordSkip(paths, { id: 'gmail-alerts', kind: 'read', query: 'from:jobalerts-noreply@linkedin.com newer_than:2d', reason: 'timeout', at: 'x' });
    await recordSkip(paths, { id: 'gmail-outcomes', kind: 'read', query: 'newer_than:2d interview', reason: 'not-connected', at: 'x' });
    const { out } = await run(r, ['list']);
    assert.match(out, /from:jobalerts-noreply@linkedin\.com newer_than:2d \(skipped: timeout\) \(gmail-alerts\)/);
    assert.match(out, /\(skipped: not-connected\) \(gmail-outcomes\)/);
    const { clearSkip } = await import('../../lib/read-runner.mjs');
    await clearSkip(paths, 'gmail-alerts');
    assert.doesNotMatch((await run(r, ['list'])).out, /gmail-alerts/);
  } finally {
    r.cleanup();
  }
});

// CI-M-001-065 / M-001-S20
// PD-017, changed in round 5: the browser queue lists the Flagged rows nearest expiry first (oldest flagged= day), 5 per
// session, the number modes/browser-queue.md works.
test('M-001-S20 browser-queue lists at most 5 flagged items, nearest expiry first, each naming flagged.mjs resolve and drop', async () => {
  const r = setup({ apply: false, outreach: false, config: '' });
  try {
    const flaggedLines = Array.from({ length: 12 }, (_, i) => `- [ ] https://jobs.example.com/listing/${i + 1} | Example Org ${i + 1} | Data Intern | Remote | note: flag=needs-url; flagged=2026-12-${String(i + 1).padStart(2, '0')}`);
    writeFileSync(join(r.data, 'pipeline.md'), ['# Pipeline', '', '## Pending', '', '## Flagged', ...flaggedLines, '', '## Skipped', '', '## Processed', ''].join('\n'));
    const { flaggedItems } = await import('../../scripts/browser-queue.mjs');
    // A fixed day: from 2026-12-20 on, a row two weeks old takes the last slot (lastChanceRow) and the order changes.
    const items = flaggedItems(r.data, '2026-12-12');
    assert.equal(items.length, 5);
    assert.deepEqual(items.map((x) => x.target.split(' | ')[0]), Array.from({ length: 5 }, (_, k) => `flagged: Example Org ${k + 1}`));
    for (const it of items) {
      assert.equal(it.kind, 'read');
      assert.match(it.id, /^flagged:[0-9a-f]{12}$/);
      const id = it.id.slice('flagged:'.length);
      assert.ok(it.gate.includes(`flagged.mjs resolve --id ${id} --employer-url '<employer posting URL>'`), it.gate);
      assert.ok(it.gate.includes(`flagged.mjs drop --id ${id} --reason '<why>'`), it.gate);
      assert.doesNotMatch(it.gate, /jobs\.example\.com/, 'the row URL never goes into the command');
    }
    const { out } = await run(r, ['list']);
    assert.equal(out.match(/flagged: Example Org/g)?.length, 5, out);
  } finally {
    r.cleanup();
  }
});

const doc = (rel) => readFileSync(join(PACK_ROOT, rel), 'utf8');
const STANDARD_FILL = [/plan\.tab\.url/, /plan\.url/, /never the short link/, /file_upload/, /plan\.resume/, /hidden file input/, /never click the attach button/, /optional.*blank|blank when optional/s, /required.*ask|asked about when required/s, /Simplify/, /after the resume upload/, /read every field back/, /screenshot/];

test('M-002-S10 modes/browser-queue.md names the commands, the gates, the click rule, the stops and the standard fill path', () => {
  const text = doc('modes/browser-queue.md');
  for (const want of [/step 5 of `modes\/apply-loop\.md`/, /node student\/scripts\/session-fill\.mjs page-script B N/, /session-fill\.mjs read-script --batch-id B --item N/, /browser-queue\.mjs list/, /begin/, /done/, /linkedin-send/, /mail-send/, /applied\.mjs --batch-id/, /--item/, /clicks Submit/, /submit it/, /apply-gate\.mjs record --batch-id B --item N --read FILE --submit --words/, /exits 0/, /CAPTCHA/, /emailed code/, /sign-in/, /never type a password/i, /Skip all approvals/, /modes\/run\.md/, ...STANDARD_FILL]) {
    assert.match(text, want);
  }
});

test('M-002-S11 modes/run.md maps each phrase to its step, carries the standard fill path and overrides the Apply scope Playwright rule', () => {
  const text = doc('modes/run.md');
  for (const want of [/run my browser queue/, /browser-queue\.mjs list/, /modes\/browser-queue\.md/, /apply to N/, /fill batch B/, /step 5 of `modes\/apply-loop\.md`/, /node student\/scripts\/session-fill\.mjs page-script <batch-id> <n>/, /session-fill\.mjs answer --batch-id <batch-id> --item <n> --input <file> --source <source>/, /session-fill\.mjs save --input <file>/, /session-fill\.mjs rule <category> --input <file> --yes/, /session-fill\.mjs read-script --batch-id <batch-id> --item <n>/, /apply-gate\.mjs record --batch-id <batch-id> --item <n> --read <file> --shot <png>/, /then Claude for the rest|then Claude/, /change X to Y/, /step 5\.5 of `modes\/apply-loop\.md`/, /session-fill\.mjs change <batch-id> <n> --input <file>/, /--save exact/, /--save rule --category <category> --yes/, /submit it/, /apply-gate\.mjs record --batch-id B --item N --read FILE --submit --words/, /confirmation page/, /submitted/, /applied\.mjs --batch-id B --item N/, /Apply scope/, /Playwright/, /mcp__claude-in-chrome__/, ...STANDARD_FILL]) {
    assert.match(text, want);
  }
  const apply = text.slice(text.indexOf("'apply to N'"));
  assert.match(apply, /plan\.url/);
});

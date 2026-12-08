// scripts/alert-mail.mjs: the daily zero-model alert read through the open Gmail read gate (chrome_in_schedule yes and a
// gmail pass in the read-probe record). The Gmail read is a stand-in read runner that returns the synthetic alert
// fixtures (tests/fixtures/alerts); the inbox step is the real scripts/inbox.mjs with the employer lookup stubbed,
// so the rows staged are the ones a real run stages. No network, no browser, no agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePaths } from '../../lib/paths.mjs';
import { alertMail, alertMessages, alertQuery } from '../../scripts/alert-mail.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'alerts');
const fixture = (n) => JSON.parse(readFileSync(join(FIX, `${n}.json`), 'utf8'));
const ALERTS = ['linkedin', 'indeed', 'handshake', 'glassdoor'].map(fixture);
const TODAY = '2026-12-03';
const NOW = new Date(`${TODAY}T15:00:00Z`);
// The Gmail read gate open: the config turns scheduled reads on and the read probe passed for Gmail.
const OPEN = { config: { chrome_in_schedule: 'yes' }, probe: { result: 'pass', tasks: { gmail: { result: 'pass' } } } };
const found = (messages) => ({ ok: true, messages, threads: messages.length });

test('P6 normal: the search names every alert sender and leaves out LinkedIn message and invitation senders; messages with no parsed job are dropped and the rest get the read time', () => {
  assert.equal(alertQuery(2), 'newer_than:2d from:(linkedin.com OR indeed.com OR indeedemail.com OR joinhandshake.com OR glassdoor.com) -from:(invitations@linkedin.com OR messages-noreply@linkedin.com OR messaging-digest-noreply@linkedin.com OR notifications-noreply@linkedin.com OR hit-reply@linkedin.com OR inmail-hit-reply@linkedin.com OR editors-noreply@linkedin.com OR news@linkedin.com OR security-noreply@linkedin.com)');
  const other = { id: 'x', from: 'LinkedIn <messages-noreply@linkedin.com>', subject: 'You appeared in 9 searches', text: 'See who viewed your profile', links: [] };
  const kept = alertMessages([...ALERTS, other], NOW.toISOString());
  assert.deepEqual(kept.map((m) => m.id), ['fx-linkedin-1', 'fx-indeed-1', 'fx-handshake-1', 'fx-glassdoor-1']);
  assert.equal(kept[0].date, NOW.toISOString());
});

test('P6 normal: alert mail from all four senders reaches pipeline staging through the inbox step, once', async () => {
  const r = makeRoot();
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const lines = [];
    const deps = { ...OPEN, read: async () => found(ALERTS), now: () => NOW, say: (l) => lines.push(l), inboxDeps: { findAtEmployer: async () => ({ url: null }), now: () => NOW.getTime() } };
    const res = await alertMail({ paths, today: TODAY, deps });
    assert.deepEqual({ read: res.read, alerts: res.alerts, jobs: res.jobs }, { read: 4, alerts: 4, jobs: 9 });
    const staged = r.read('data/pipeline.staging.md').trim().split('\n');
    assert.equal(staged.length, 9, staged.join('\n'));
    assert.ok(staged.some((l) => l.startsWith('- [ ] needs-url | Northwind Robotics | Software Engineer, New Grad | Pittsburgh, PA (On-site) | note: src=linkedin-alert; extid=4100000001;')), staged.join('\n'));
    assert.ok(staged.some((l) => l.includes('| Harbor Point Health | Associate QA Automation Engineer | Columbus, OH | note: src=indeed-alert; extid=9f8e7d6c5b4a3f2e')));
    assert.ok(staged.some((l) => l.startsWith('- [ ] https://app.joinhandshake.com/jobs/9100002 | Echo Valley Instruments | Firmware Engineering Co-op | Boise, ID | note: src=handshake-alert')));
    assert.ok(staged.some((l) => l.includes('| Foxglove Labs | Software Engineer, Entry Level | Boston, MA | note: src=glassdoor-alert; extid=1009500000001')));
    assert.ok(!staged.some((l) => /linkedin\.com|indeed\.com|glassdoor\.com/.test(l.split(' | ')[0])), 'no aggregator URL is staged');
    await alertMail({ paths, today: TODAY, deps });
    assert.equal(r.read('data/pipeline.staging.md').trim().split('\n').length, 9, 'a second read stages nothing new');
  } finally {
    r.cleanup();
  }
});

test('P6 error: a closed read gate or a failed read is one line and no staging', async () => {
  const r = makeRoot();
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const lines = [];
    let reads = 0;
    const off = await alertMail({ paths, today: TODAY, deps: { config: { chrome_in_schedule: 'yes' }, probe: null, read: async () => (reads++, found(ALERTS)), say: (l) => lines.push(l) } });
    assert.equal(off.skipped, 'scheduled-reads-off');
    assert.equal(reads, 0, 'no read with the gate closed');
    const bad = await alertMail({ paths, today: TODAY, deps: { ...OPEN, read: async () => ({ ok: false, reason: 'timeout' }), say: (l) => lines.push(l) } });
    assert.equal(bad.skipped, 'timeout');
    assert.equal(lines.length, 2, lines.join('\n'));
    assert.equal(r.exists('data/pipeline.staging.md'), false);
  } finally {
    r.cleanup();
  }
});

// A stand-in for Gmail's search: applies the query's from:(...) domains and -from:(...) addresses, newest first, at
// most cap threads, in the read runner's { ok, messages } shape.
function mailbox(threads) {
  const addr = (m) => (/<([^>]+)>/.exec(m.from)?.[1] ?? m.from).toLowerCase();
  return async ({ query, cap }) => {
    const want = /(?:^|\s)from:\(([^)]*)\)/.exec(query)[1].split(' OR ');
    const not = (/-from:\(([^)]*)\)/.exec(query)?.[1] ?? '').split(' OR ').filter(Boolean);
    return found(threads.filter((m) => want.some((d) => addr(m).endsWith(`@${d}`) || addr(m).endsWith(`.${d}`)) && !not.includes(addr(m))).slice(0, cap));
  };
}

// Review fix 2: outreach makes LinkedIn send invitations and messages from linkedin.com every day; with a 20-thread cap
// they pushed the real alerts out of the read.
test('P6 error: twenty LinkedIn invitations and messages newer than the alert do not push the alert out of the read', async () => {
  const flood = Array.from({ length: 20 }, (_, i) => ({ id: `n-${i}`, from: i % 2 ? 'LinkedIn <invitations@linkedin.com>' : 'LinkedIn <messages-noreply@linkedin.com>', subject: 'Someone accepted your invitation', text: 'See their profile', links: [] }));
  const r = makeRoot();
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const lines = [];
    const deps = { ...OPEN, read: mailbox([...flood, ALERTS[0]]), now: () => NOW, say: (l) => lines.push(l), inboxDeps: { findAtEmployer: async () => ({ url: null }), now: () => NOW.getTime() } };
    const res = await alertMail({ paths, today: TODAY, dryRun: true, deps });
    assert.equal(res.alerts, 1, lines.join('\n'));
    // A cap that is reached says so, so a loss the exclusions miss still shows. ISS-15: a cap above the Gmail read cap
    // (GMAIL_CAP, 10) is held to it, so cap 50 reads 10 messages; the old assertion pinned a 50-message read.
    const many = Array.from({ length: 60 }, (_, i) => ({ ...ALERTS[0], id: `a-${i}` }));
    const capped = await alertMail({ paths, today: TODAY, dryRun: true, cap: 50, deps: { ...deps, read: mailbox(many) } });
    assert.equal(capped.read, 10);
    assert.ok(lines.some((l) => /read cap of 10 reached/.test(l)), lines.join('\n'));
    const small = await alertMail({ paths, today: TODAY, dryRun: true, cap: 5, deps: { ...deps, read: mailbox(many) } });
    assert.equal(small.read, 5, 'a cap below the Gmail cap is kept');
    const mixed = await alertMail({ paths, today: TODAY, dryRun: true, deps: { ...deps, read: async () => found([...ALERTS, { id: 'x', from: 'jobs-noreply@linkedin.com', subject: 'x', text: 'no jobs here', links: [] }]) } });
    assert.equal(mixed.dropped, 1);
    assert.ok(lines.some((l) => /1 without a parsed job/.test(l)), lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

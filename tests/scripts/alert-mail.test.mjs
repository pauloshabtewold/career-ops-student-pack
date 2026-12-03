// scripts/alert-mail.mjs: the daily zero-model alert read. The Gmail read is a stand-in that returns the synthetic
// alert fixtures (tests/fixtures/alerts); the inbox step is the real scripts/inbox.mjs with the employer lookup stubbed,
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

test('P6 normal: the search names every alert sender; messages with no parsed job are dropped and the rest get the read time', () => {
  assert.equal(alertQuery(2), 'newer_than:2d from:(linkedin.com OR indeed.com OR indeedemail.com OR joinhandshake.com OR glassdoor.com)');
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
    const deps = { chromeState: async () => ({ port: 9 }), read: async () => ALERTS, now: () => NOW, say: (l) => lines.push(l), inboxDeps: { findAtEmployer: async () => ({ url: null }), now: () => NOW.getTime() } };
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

test('P6 error: no automation Chrome or a failed read is one line and no staging', async () => {
  const r = makeRoot();
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const lines = [];
    const off = await alertMail({ paths, today: TODAY, deps: { chromeState: async () => null, say: (l) => lines.push(l) } });
    assert.equal(off.skipped, 'chrome');
    const bad = await alertMail({ paths, today: TODAY, deps: { chromeState: async () => ({ port: 9 }), read: async () => { throw new Error('cdp: page script failed'); }, say: (l) => lines.push(l) } });
    assert.equal(bad.skipped, 'read');
    assert.equal(lines.length, 2, lines.join('\n'));
    assert.equal(r.exists('data/pipeline.staging.md'), false);
  } finally {
    r.cleanup();
  }
});

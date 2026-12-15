// Round 7, finding jobs (pack side): the session-start zero-model daily discovery for a manual student, the weekly ATS
// sweep and the look-alike catch-up from the daily run, the run-health heartbeat, the hourly big-tech feed and job-alert
// mail every 3 hours, and the merge-post dedupe of GitHub-list rows that land straight in Pending. Synthetic data only;
// no process is spawned and no request leaves the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordRun } from '../../lib/run-ledger.mjs';
import { ensureSections, getSection, parsePipeline } from '../../lib/pipeline-md.mjs';
import { urlKey } from '../../lib/url-key.mjs';
import { MANUAL_LINE, SESSION_DAILY_MARK, sessionDiscovery, sessionStart } from '../../scripts/session-start.mjs';
import { HEARTBEAT_ENV, LOOKALIKE_MARK, heartbeat, plannedSteps, startWeeklySweep } from '../../scripts/daily.mjs';
import { HOURLY_FEEDS_FILE, hourlyFeeds, hourlyFeedsDue } from '../../scripts/scheduled.mjs';
import { plan } from '../../scripts/merge-post.mjs';
import { PACK_ROOT, line, makeRoot, pipelineText } from '../helpers/script-harness.mjs';
import { checkJson, makePack, put } from '../install/_pack-repo.mjs';

const NOW = Date.parse('2026-12-15T15:00:00Z');
const H = 3600000;

function spawnStub() {
  const calls = [];
  const fn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { pid: 4242, unref() {} };
  };
  return { fn, calls };
}

test('r7 session discovery: no daily run in 20 h starts daily.mjs once, detached, with --record-run; never twice within 2 h', async () => {
  const r = makeRoot();
  try {
    writeFileSync(join(r.root, 'scan.mjs'), '');
    const s = spawnStub();
    const pid = await sessionDiscovery({ root: r.root, packRoot: '/pack', dataDir: r.data, nowMs: NOW, spawnFn: s.fn });
    assert.equal(pid, 4242);
    assert.equal(s.calls.length, 1);
    assert.match(s.calls[0].args[0], /scripts[\\/]daily\.mjs$/);
    assert.ok(s.calls[0].args.includes('--record-run'), JSON.stringify(s.calls[0].args));
    assert.equal(s.calls[0].opts.detached, true);
    assert.ok(existsSync(join(r.data, SESSION_DAILY_MARK)));
    assert.equal(await sessionDiscovery({ root: r.root, packRoot: '/pack', dataDir: r.data, nowMs: NOW + H, spawnFn: s.fn }), null, 'a start an hour ago is not repeated');
    assert.equal(s.calls.length, 1);
  } finally {
    r.cleanup();
  }
});

test('r7 session start: a manual student gets the finding-run line when the CLI passes discovery; a caller that passes none starts nothing', async () => {
  const p = makePack();
  p.up.setOutput('update-system', checkJson('up-to-date', { remote: '1.38.0' }));
  try {
    put(p.root, 'config/student.yml', 'timezone: America/Chicago\nautomation: manual\nonboarding:\n  complete: true\nswitches:\n  outreach: drafts\n  handshake: "off"\n');
    const update = async () => ({ lines: [], code: 0 });
    const asked = [];
    const out = await sessionStart({ root: p.root, packRoot: p.pack, update, refresh: () => ({}), t14On: false, discover: async (o) => (asked.push(o.root), 31) });
    assert.deepEqual(asked, [p.root]);
    assert.ok(out.some((l) => /zero-model finding run started in the background \(pid 31; no model call, nothing sent\)/.test(l)), out.join('\n'));
    assert.ok(out.includes(MANUAL_LINE), out.join('\n'));
    assert.ok(!out.some((l) => /no daily finding runs/.test(l)), 'the manual line does not deny the run it sits beside');
    const none = await sessionStart({ root: p.root, packRoot: p.pack, update, refresh: () => ({}), t14On: false });
    assert.ok(!none.some((l) => /finding run started/.test(l)), none.join('\n'));
    assert.match(readFileSync(join(PACK_ROOT, 'scripts', 'session-start.mjs'), 'utf8'), /const discover = process\.env\.NODE_TEST_CONTEXT \? null : sessionDiscovery;[\s\S]*sessionStart\(\{ root: paths\.root, packRoot: paths\.packRoot, discover \}\)/, 'the CLI passes sessionDiscovery outside node --test');
  } finally {
    p.cleanup();
  }
});

test('r7 session discovery: a daily or session-daily success in the last 20 h, or no upstream scan.mjs, starts nothing', async () => {
  const r = makeRoot();
  try {
    const s = spawnStub();
    assert.equal(await sessionDiscovery({ root: r.root, packRoot: '/pack', dataDir: r.data, nowMs: NOW, spawnFn: s.fn }), null, 'no scan.mjs: not a career-ops folder');
    writeFileSync(join(r.root, 'scan.mjs'), '');
    await recordRun(r.data, { start: new Date(NOW - 5 * H).toISOString(), end: new Date(NOW - 4 * H).toISOString(), kind: 'session-daily', status: 'ok', detail: '' });
    assert.equal(await sessionDiscovery({ root: r.root, packRoot: '/pack', dataDir: r.data, nowMs: NOW, spawnFn: s.fn }), null);
    assert.equal(s.calls.length, 0);
    assert.equal(await sessionDiscovery({ root: r.root, packRoot: '/pack', dataDir: r.data, nowMs: NOW + 21 * H, spawnFn: s.fn }), 4242, 'due again 20 h after the last success');
  } finally {
    r.cleanup();
  }
});

test('r7 daily: the weekly ATS sweep starts from the daily run when due, and a failed start is one note', () => {
  const notes = [];
  const asked = [];
  assert.equal(startWeeklySweep({ root: '/r', packRoot: '/p', dataDir: '/d', config: {}, notes, sweep: (o) => (asked.push(o.dataDir), 77) }), 77);
  assert.deepEqual(asked, ['/d']);
  assert.match(notes[0], /weekly ATS sweep started \(pid 77\)/);
  assert.equal(startWeeklySweep({ root: '/r', packRoot: '/p', dataDir: '/d', config: {}, notes, sweep: () => null }), null);
  assert.equal(notes.length, 1, 'not due: no note');
  startWeeklySweep({ root: '/r', packRoot: '/p', dataDir: '/d', config: {}, notes, sweep: () => { throw new Error('spawn failed'); } });
  assert.match(notes[1], /weekly ATS sweep not started \(spawn failed\)/);
});

test('r7 daily: look-alike suggestions run on a Sunday, catch up a missed Sunday, and wait 7 days after the last', () => {
  const base = { markerText: '2026-12', hasConfig: true };
  assert.ok(plannedSteps({ ...base, today: '2026-12-13' }).includes('lookalike'), 'Sunday with no mark');
  assert.ok(!plannedSteps({ ...base, today: '2026-12-14' }).includes('lookalike'), 'Monday with no mark waits for Sunday');
  assert.ok(plannedSteps({ ...base, today: '2026-12-15', lookalikeMark: '2026-12-06\n' }).includes('lookalike'), 'the Sunday of 12-13 was missed');
  assert.ok(!plannedSteps({ ...base, today: '2026-12-15', lookalikeMark: '2026-12-13\n' }).includes('lookalike'));
  assert.equal(LOOKALIKE_MARK, '.lookalike-week');
});

test('r7 heartbeat: one https GET to HEALTHCHECK_URL from the environment or .env; unset or non-https sends nothing', async () => {
  const r = makeRoot();
  try {
    const got = [];
    const fetchFn = async (url, opts) => (got.push([url, opts.method]), { ok: true, status: 200 });
    assert.deepEqual(await heartbeat({ root: r.root, dataDir: r.data, env: {}, fetchFn }), { sent: false, reason: 'not set' });
    assert.equal(got.length, 0);
    writeFileSync(join(r.root, '.env'), `${HEARTBEAT_ENV}=https://hc.example.invalid/ping/abc\n`);
    assert.deepEqual(await heartbeat({ root: r.root, dataDir: r.data, env: {}, fetchFn }), { sent: true });
    assert.deepEqual(got, [['https://hc.example.invalid/ping/abc', 'GET']]);
    const env = { [HEARTBEAT_ENV]: 'http://hc.example.invalid/plain' };
    assert.equal((await heartbeat({ root: r.root, dataDir: r.data, env, fetchFn })).sent, false);
    assert.equal(got.length, 1, 'plain http is refused');
    const down = await heartbeat({ root: r.root, dataDir: r.data, env: {}, fetchFn: async () => { throw new Error('offline'); } });
    assert.deepEqual(down, { sent: false, reason: 'offline' });
  } finally {
    r.cleanup();
  }
});

test('r7 hourly feeds: big-tech every 3 h; job-alert mail only with mailbox.schedule on and the Gmail gate open; then merge and title rules', () => {
  const r = makeRoot();
  try {
    const on = { mailbox: { schedule: 'on' } };
    assert.deepEqual(hourlyFeedsDue({ dataDir: r.data, config: on, nowMs: NOW, gmailOpen: true }).alertMail, true);
    assert.equal(hourlyFeedsDue({ dataDir: r.data, config: {}, nowMs: NOW, gmailOpen: true }).alertMail, false, 'mailbox schedule off');
    assert.equal(hourlyFeedsDue({ dataDir: r.data, config: on, nowMs: NOW, gmailOpen: false }).alertMail, false, 'gate closed');
    const ran = [];
    const runner = (cmd, args) => (ran.push(String(args[0]).split(/[\\/]/).pop() + (args.includes('--days') ? ` --days ${args[args.indexOf('--days') + 1]}` : '')), '');
    assert.deepEqual(hourlyFeeds({ root: r.root, packRoot: '/pack', dataDir: r.data, config: on, runner, nowMs: NOW, gmailOpen: true }), ['alert-mail', 'bigtech-feed', 'merge-post', 'prefilter']);
    assert.deepEqual(ran.slice(0, 4), ['alert-mail.mjs --days 1', 'bigtech-feed.mjs', 'merge-post.mjs', 'prefilter.mjs']);
    assert.ok(existsSync(join(r.data, HOURLY_FEEDS_FILE)));
    ran.length = 0;
    assert.deepEqual(hourlyFeeds({ root: r.root, packRoot: '/pack', dataDir: r.data, config: on, runner, nowMs: NOW + 2 * H, gmailOpen: true }), [], 'not again within 3 h');
    assert.equal(ran.length, 0);
    assert.deepEqual(hourlyFeeds({ root: r.root, packRoot: '/pack', dataDir: r.data, config: on, runner, nowMs: NOW + 3 * H, gmailOpen: true }).slice(0, 2), ['alert-mail', 'bigtech-feed']);
  } finally {
    r.cleanup();
  }
});

const APPS = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 1 | 2026-12-01 | Tracked Example | Data Intern | 4.0/5 | Applied | n | - | https://boards.greenhouse.io/tracked/jobs/5001 |\n';

test('r7 merge-post: a GitHub-list row new in Pending that repeats a Pending or tracker posting is dropped; a new one stays', () => {
  const gh = 'https://boards.greenhouse.io/acme/jobs/7001?gh_src=list';
  const pending = [
    line('https://boards.greenhouse.io/acme/jobs/7001', 'Acme Example', 'Software Intern'),
    line(gh, 'Acme Example', 'Software Intern'),
    line('https://boards.greenhouse.io/tracked/jobs/5001?utm_source=list', 'Tracked Example', 'Data Intern'),
    line('https://boards.greenhouse.io/fresh/jobs/9001', 'Fresh Example', 'Platform Intern'),
  ];
  const sidecarRows = [gh, 'https://boards.greenhouse.io/tracked/jobs/5001?utm_source=list', 'https://boards.greenhouse.io/fresh/jobs/9001'].map((url) => ({ url, src: 'github:list-a' }));
  const sidecar = { lookup: (url) => sidecarRows.find((s) => urlKey(s.url) === urlKey(url)) ?? null };
  const doc = ensureSections(parsePipeline(pipelineText({ pending })));
  const res = plan({ doc, stagingText: '', applicationsText: APPS, blacklistText: '', sidecar, today: '2026-12-15' });
  assert.equal(res.stats.listDup, 2, JSON.stringify(res.changes));
  const left = getSection(doc, 'Pending').lines.join('\n');
  assert.match(left, /acme\/jobs\/7001\b/);
  assert.doesNotMatch(left, /gh_src=list/, 'the list copy of a Pending posting is gone');
  assert.doesNotMatch(left, /tracked\/jobs\/5001/, 'the list copy of a tracked posting is gone');
  assert.match(left, /fresh\/jobs\/9001.*src=github:list-a/, 'a new list row stays and gets its src');
  // On the next merge the kept row carries src=, so it is no longer a fresh list row and is never dropped.
  const again = plan({ doc, stagingText: '', applicationsText: APPS, blacklistText: '', sidecar, today: '2026-12-16' });
  assert.equal(again.stats.listDup, 0);
});

test('r7 merge-post: a list row whose src is already set, or that has no github sidecar entry, is never dropped as a list repeat', () => {
  const pending = [line('https://boards.greenhouse.io/acme/jobs/7001', 'Acme Example', 'Software Intern'), line('https://boards.greenhouse.io/acme/jobs/7001?ref=x', 'Acme Example', 'Software Intern', 'Remote', 'src=github:list-a')];
  const doc = ensureSections(parsePipeline(pipelineText({ pending })));
  const res = plan({ doc, stagingText: '', applicationsText: APPS, blacklistText: '', sidecar: { lookup: () => null }, today: '2026-12-15' });
  assert.equal(res.stats.listDup, 0);
  assert.equal(getSection(doc, 'Pending').lines.filter((l) => /acme\/jobs\/7001/.test(l)).length, 2);
});

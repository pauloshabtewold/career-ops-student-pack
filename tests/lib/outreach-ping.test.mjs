// lib/outreach-ping.mjs kind due and the daily run's due ping (scripts/daily.mjs sendDuePing and dailyRun): with
// outreach.ping push the body is the count only, posted to the URL in the environment variable the config names; a
// failed push or any other ping setting keeps the line in data/outreach/pings.md, posts nothing more, and the daily run
// still exits 0. Every fetch is injected: nothing reaches a network. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ping } from '../../lib/outreach-ping.mjs';
import { dailyRun, sendDuePing } from '../../scripts/daily.mjs';
import { createFakeUpstream } from '../helpers/fake-upstream.mjs';
import { PACK_ROOT, line, pipelineText, jobUrl } from '../helpers/script-harness.mjs';

const PUSH = { outreach: { ping: 'push', ping_push_url_env: 'CAREER_OPS_TEST_PUSH' } };
const ENV = { CAREER_OPS_TEST_PUSH: 'https://push.example.invalid/topic' };
const NOW = new Date('2026-12-09T14:00:00Z');
const scratch = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'due-ping-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const recorder = (res = { ok: true, status: 200 }) => {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, ...opts });
    if (res instanceof Error) throw res;
    return res;
  };
  return { calls, fn };
};

test('M-003-S10 with outreach.ping push the due ping posts the count-only body to the env-named URL', async (t) => {
  const dir = scratch(t);
  const f = recorder();
  const out = await ping({ dataDir: dir, config: PUSH, kind: 'due', line: '3 item(s) due today: oa Contoso, interview Northwind Robotics with Ana Ruiz', count: 3, fetchFn: f.fn, env: ENV, now: NOW });
  assert.deepEqual(out, { kept: true, pushed: true });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, ENV.CAREER_OPS_TEST_PUSH);
  assert.equal(f.calls[0].method, 'POST');
  assert.equal(f.calls[0].body, '3 career-ops items are due today.');
  for (const name of ['Contoso', 'Northwind', 'Ana', 'Ruiz', 'interview', 'oa ']) assert.ok(!f.calls[0].body.includes(name), `no name in the body: ${name}`);
  assert.match(readFileSync(join(dir, 'outreach', 'pings.md'), 'utf8'), /due: 3 item\(s\) due today/);
  const daily = recorder();
  await sendDuePing({ dataDir: dir, config: PUSH, count: 2, fetchFn: daily.fn, env: ENV, now: NOW });
  assert.equal(daily.calls[0].body, '2 career-ops items are due today.');
  const none = recorder();
  assert.equal(await sendDuePing({ dataDir: dir, config: PUSH, count: 0, fetchFn: none.fn, env: ENV, now: NOW }), null);
  assert.equal(none.calls.length, 0, 'nothing due, nothing sent');
});

test('M-003-S11 a failed push is recorded in pings.md and never thrown; with ping off or email-self nothing is posted', async (t) => {
  const dir = scratch(t);
  // Each call is its own day: the due ping goes out at most once a day (N3).
  let day = 1;
  const today = () => `2026-12-${String(day++).padStart(2, '0')}`;
  const failing = recorder(new Error('getaddrinfo ENOTFOUND push.example.invalid'));
  const res = await sendDuePing({ dataDir: dir, config: PUSH, count: 2, fetchFn: failing.fn, env: ENV, now: NOW, today: today() });
  assert.equal(res.pushed, false);
  assert.equal(failing.calls.length, 1, 'one attempt, no retry');
  const http = recorder({ ok: false, status: 503 });
  await sendDuePing({ dataDir: dir, config: PUSH, count: 2, fetchFn: http.fn, env: ENV, now: NOW, today: today() });
  const pings = readFileSync(join(dir, 'outreach', 'pings.md'), 'utf8');
  assert.match(pings, /push failed: getaddrinfo ENOTFOUND/);
  assert.match(pings, /push failed: HTTP 503/);
  for (const config of [{}, { outreach: { ping: 'off' } }, { outreach: { ping: 'email-self', ping_address: 'riley@example.com' } }]) {
    const quiet = recorder();
    const out = await sendDuePing({ dataDir: dir, config, count: 2, fetchFn: quiet.fn, env: ENV, now: NOW, today: today() });
    assert.deepEqual(out, { kept: true, pushed: false });
    assert.equal(quiet.calls.length, 0, JSON.stringify(config));
  }
  assert.equal(readFileSync(join(dir, 'outreach', 'pings.md'), 'utf8').match(/ due: /g).length, 5, 'every ping line is kept');
});

test('M-003-S11 the daily run with a failing push still exits 0, keeps the ping line and writes the due-today block', async () => {
  const up = createFakeUpstream();
  try {
    const data = join(up.root, 'data');
    writeFileSync(join(up.root, 'config', 'student.yml'), 'timezone: America/Chicago\nautomation: scheduled-discovery\npresets: []\noutreach:\n  ping: push\n  ping_push_url_env: CAREER_OPS_TEST_PUSH\n');
    writeFileSync(join(data, 'applications.md'), '# Applications\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n');
    writeFileSync(join(data, 'pipeline.md'), pipelineText({ pending: [line(jobUrl(1), 'Example Robotics', 'Data Intern', 'Remote', 'triage=4.0')] }));
    writeFileSync(join(data, 'after-apply.json'), JSON.stringify({ v: 1, oas: [{ key: 'k', company: 'Other Co', role: '', arrived: '2026-10-20', deadline: '2026-10-27', done: false }], interviews: [], offers: [], rejections: [], asked: [] }));
    const posted = [];
    const code = await dailyRun({
      root: up.root, dataDir: data, packRoot: PACK_ROOT, today: '2026-10-27', now: () => new Date('2026-10-27T13:00:00Z'),
      fetchFn: async () => { throw new Error('no network in tests'); },
      pingFetch: async (url, opts) => { posted.push({ url, ...opts }); throw new Error('push endpoint down'); },
      env: ENV,
    });
    assert.equal(code, 0);
    assert.deepEqual(posted.map((p) => p.body), ['1 career-ops item is due today.']);
    assert.match(readFileSync(join(data, 'outreach', 'pings.md'), 'utf8'), /due: 1 item\(s\) due today[\s\S]*push failed: push endpoint down/);
    const digest = readFileSync(join(data, 'digest', 'student-2026-10-27.md'), 'utf8');
    assert.match(digest, /## Today\n- due today:\n {2}- oa Other Co due today\n- applied:/);
    assert.ok(existsSync(join(data, 'calendar', 'pending.json')));
  } finally {
    rmSync(up.root, { recursive: true, force: true });
  }
});

test('M-003 nit N3 the due ping goes out at most once a day', async (t) => {
  const dir = scratch(t);
  const f = recorder();
  const first = await sendDuePing({ dataDir: dir, config: PUSH, count: 2, fetchFn: f.fn, env: ENV, now: NOW, today: '2026-12-09' });
  assert.deepEqual(first, { kept: true, pushed: true });
  const again = await sendDuePing({ dataDir: dir, config: PUSH, count: 3, fetchFn: f.fn, env: ENV, now: NOW, today: '2026-12-09' });
  assert.equal(again.skipped, 'already pinged today');
  assert.equal(f.calls.length, 1);
  await sendDuePing({ dataDir: dir, config: PUSH, count: 1, fetchFn: f.fn, env: ENV, now: NOW, today: '2026-12-10' });
  assert.equal(f.calls.length, 2, 'the next day pings again');
});

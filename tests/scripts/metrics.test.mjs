// scripts/metrics.mjs: local log, the off switch (config and env), no URL means nothing sent, the notice before the first
// send, one send a day of a payload that passes validateCounts. fetch is a stand-in; nothing leaves the test.
//
// Run:  node --test --test-concurrency=1 tests/scripts/metrics.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_METRICS_URL, main } from '../../scripts/metrics.mjs';
import { validateCounts } from '../../lib/shared/metrics-counts.mjs';

const APPS = ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', '| 1 | 2026-12-03 | Northwind Robotics | SWE Intern | 4.2/5 | Applied | no | none | |', '| 2 | 2026-11-01 | Contoso | Analyst | 3.1/5 | Interview | no | none | |', ''].join('\n');
const PIPE = ['# Pipeline', '', '## Pending', '', '## Skipped', 'TRIAGE: FAIL | https://jobs.example.com/1 | 0.0/5 | Title pre-filter: above entry level (Senior Engineer)', 'TRIAGE: FAIL | https://jobs.example.com/2 | 0.0/5 | location outside the allowed locations', ''].join('\n');

function setup(t, yml = '') {
  const root = mkdtempSync(join(tmpdir(), 'metrics-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), `timezone: America/Los_Angeles\npresets: []\n${yml}`);
  writeFileSync(join(root, 'data', 'applications.md'), APPS);
  writeFileSync(join(root, 'data', 'pipeline.md'), PIPE);
  return { root, data: join(root, 'data') };
}
async function run(s, cmd, { env = {}, today = '2026-12-03' } = {}) {
  const sent = [];
  const lines = [];
  const fetchFn = async (url, init) => (sent.push({ url, body: JSON.parse(init.body) }), { ok: true, status: 204 });
  await main([cmd, '--root', s.root, '--data-dir', s.data, '--today', today], { env, fetchFn, nowMs: Date.parse(`${today}T20:00:00Z`), say: (l) => lines.push(String(l)) });
  return { sent, lines };
}

test('the shipped Worker URL is the maintainer\'s Worker; a default install shows the notice first and sends nothing on that run', async (t) => {
  assert.equal(DEFAULT_METRICS_URL, 'https://career-ops-metrics.career-ops-pack.workers.dev/v1/counts');
  const s = setup(t);
  const r = await run(s, 'send');
  assert.deepEqual(r.sent, []);
  assert.match(r.lines.join('\n'), /Metrics notice: once a day the pack sends anonymous counts/);
  assert.equal(r.lines.at(-1), 'metrics: notice');
  const log = readFileSync(join(s.data, 'metrics', 'metrics.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(log[0].counts, { drop_experience: 1, drop_location: 1, score_4: 1, applications_new: 1, status_applied: 1, status_interview: 1, interview_cold: 1 });
  assert.equal((await run(setup(t), 'send', { env: { NODE_TEST_CONTEXT: 'child-v8' } })).lines.at(-1), 'metrics: off (no Worker URL is set)', 'a test run never uses the live Worker');
});

test('with a URL: the first run shows the notice and sends nothing; the next sends one valid payload once a day; drops count once', async (t) => {
  const s = setup(t, 'metrics:\n  url: https://metrics.example.workers.dev/v1/counts\n');
  const first = await run(s, 'send');
  assert.deepEqual(first.sent, []);
  assert.match(first.lines.join('\n'), /Metrics notice: once a day the pack sends anonymous counts/);
  assert.equal(first.lines.at(-1), 'metrics: notice');
  const second = await run(s, 'send');
  assert.equal(second.sent.length, 1);
  assert.equal(second.sent[0].url, 'https://metrics.example.workers.dev/v1/counts');
  assert.equal(validateCounts(second.sent[0].body, { nowMs: Date.parse('2026-12-03T20:00:00Z') }).ok, true);
  assert.deepEqual(Object.keys(second.sent[0].body).sort(), ['counts', 'day', 'v']);
  assert.ok(!JSON.stringify(second.sent[0].body).includes('Northwind'), 'no company in the payload');
  assert.equal((await run(s, 'send')).sent.length, 0, 'once a day');
  const next = await run(s, 'send', { today: '2026-12-04' });
  assert.equal(next.sent[0].body.counts.drop_location, undefined, 'a Skipped row already counted is not counted again');
});

test('the off switch: CAREER_OPS_METRICS=off or metrics.send off sends nothing; on/off commands write the config', async (t) => {
  const s = setup(t, 'metrics:\n  url: https://metrics.example.workers.dev/v1/counts\n');
  await run(s, 'send');
  const env = await run(s, 'send', { env: { CAREER_OPS_METRICS: 'off' } });
  assert.deepEqual(env.sent, []);
  assert.equal(env.lines.at(-1), 'metrics: off (CAREER_OPS_METRICS is off)');
  await run(s, 'off');
  assert.match(readFileSync(join(s.root, 'config', 'student.yml'), 'utf8'), /send: 'off'|send: off/);
  const cfg = await run(s, 'send');
  assert.deepEqual(cfg.sent, []);
  assert.equal(cfg.lines.at(-1), 'metrics: off (metrics.send is off)');
  const insecure = setup(t, 'metrics:\n  url: http://metrics.example.com/v1/counts\n');
  assert.equal((await run(insecure, 'send')).lines.at(-1), 'metrics: off (the Worker URL is not https)');
});

// Phase 5 review 4: the setup notice. The first run (the interview's first-run.mjs) shows the whole notice when sending
// would happen, so the student reads it before any send; with no Worker URL it shows nothing and marks nothing.
test('review 4: first-run shows the whole metrics notice once with the shipped Worker URL, and nothing when metrics are off', async (t) => {
  const { firstRun } = await import('../../scripts/first-run.mjs');
  const { METRICS_NOTICE } = await import('../../scripts/metrics.mjs');
  const s = setup(t);
  const run = async (env) => {
    const out = [];
    await firstRun({ root: s.root, dataDir: s.data, packRoot: join(import.meta.dirname, '..', '..'), today: '2026-12-03', listOnly: true, runner: () => assert.fail('no step runs'), out: (l) => out.push(String(l)), env });
    return out.join('\n');
  };
  assert.ok(!(await run({ CAREER_OPS_METRICS: 'off' })).includes('Metrics notice'), 'metrics off: no notice');
  const first = await run({});
  assert.ok(first.includes(METRICS_NOTICE), first);
  assert.ok(!(await run({})).includes('Metrics notice'), 'shown once');
});

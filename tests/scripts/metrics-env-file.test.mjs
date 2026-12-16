// The scheduled daily run is the only metrics sender, and launchd, cron and Task Scheduler start it with no shell
// profile, so CAREER_OPS_METRICS=off exported in a shell never reached it. The opt-out is also read from the .env file in
// the career-ops folder, as HEALTHCHECK_URL and the push URL are. fetch is a stand-in; nothing leaves the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main, metricsEnv } from '../../scripts/metrics.mjs';

function setup(t, envText) {
  const root = mkdtempSync(join(tmpdir(), 'metrics-env-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\nmetrics:\n  url: https://metrics.example.workers.dev/v1/counts\n');
  writeFileSync(join(root, 'data', 'pipeline.md'), '# Pipeline\n\n## Pending\n');
  writeFileSync(join(root, 'data', 'applications.md'), ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', '| 1 | 2026-12-03 | Northwind Robotics | SWE Intern | 4.2/5 | Applied | no | none | |', ''].join('\n'));
  if (envText !== null) writeFileSync(join(root, '.env'), envText);
  return root;
}

async function send(root, env = {}) {
  const sent = [];
  const lines = [];
  // The notice run sends nothing; mark it shown so this run would send.
  mkdirSync(join(root, 'data', 'metrics'), { recursive: true });
  writeFileSync(join(root, 'data', 'metrics', 'notice-shown'), '2026-12-01\n');
  await main(['send', '--root', root, '--data-dir', join(root, 'data'), '--today', '2026-12-03'], { env, fetchFn: async (url, init) => (sent.push(url), { ok: true, status: 204 }), nowMs: Date.parse('2026-12-03T20:00:00Z'), say: (l) => lines.push(String(l)) });
  return { sent, last: lines.at(-1) };
}

test('CAREER_OPS_METRICS=off in the .env file stops the send of a run with no such variable in its environment', async (t) => {
  const root = setup(t, 'HEALTHCHECK_URL=https://hc.example.com/ping\nCAREER_OPS_METRICS=off\n');
  const res = await send(root);
  assert.deepEqual(res.sent, []);
  assert.equal(res.last, 'metrics: off (CAREER_OPS_METRICS is off)');
});

test('with no opt-out anywhere the send goes ahead; the environment wins over .env', async (t) => {
  const on = await send(setup(t, 'HEALTHCHECK_URL=https://hc.example.com/ping\n'));
  assert.equal(on.sent.length, 1, on.last);
  assert.equal(on.last, 'metrics: sent');
  assert.equal(metricsEnv({ CAREER_OPS_METRICS: 'on' }, join(setup(t, 'CAREER_OPS_METRICS=off\n'), '.env')).CAREER_OPS_METRICS, 'on');
  assert.equal(metricsEnv({}, '/nonexistent/.env').CAREER_OPS_METRICS, undefined);
});

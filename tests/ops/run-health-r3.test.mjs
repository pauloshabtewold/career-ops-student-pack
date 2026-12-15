// Round-3 run-health fixes: run-health problems are warnings at the top of the digest's Today section, a push URL set up
// turns on the failure and missed-run pushes, and the next run after missed days pushes the missed count. Synthetic data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { healthWarnings } from '../../scripts/daily.mjs';
import { MISSED_FILE, catchUp, pushSetUp } from '../../scripts/scheduled.mjs';
import { recordRun } from '../../lib/run-ledger.mjs';

test('r3: run-health problems become Today warnings; a clean or empty ledger adds none', () => {
  assert.deepEqual(healthWarnings(['- no problem found']), []);
  assert.deepEqual(healthWarnings(['- no scheduled run recorded yet']), []);
  assert.deepEqual(healthWarnings(['- not checked (bad file)']), []);
  assert.deepEqual(healthWarnings(['- the daily run has not finished since 2026-10-20']), ['run health: the daily run has not finished since 2026-10-20']);
});

test('r3: push is set up by ping push, or by a push URL variable while ping is not off', () => {
  assert.equal(pushSetUp({ outreach: { ping: 'off' } }), false);
  assert.equal(pushSetUp({ outreach: { ping: 'push' } }), true);
  // ping: off turns every push off, a set URL included (the rule the urgent push follows too).
  assert.equal(pushSetUp({ outreach: { ping: 'off', ping_push_url_env: 'CAREER_OPS_PUSH' } }), false);
  assert.equal(pushSetUp({ outreach: { ping: 'email-self', ping_push_url_env: 'CAREER_OPS_PUSH' } }), true);
  assert.equal(pushSetUp({ outreach: { ping: 'email-self' } }), false);
  assert.equal(pushSetUp(null), false);
});

test('r3: the next run after missed days writes the missed line and keeps a missed ping when push is set up', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'rh-r3-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  mkdirSync(dataDir, { recursive: true });
  await recordRun(dataDir, { start: '2026-10-20T10:00:00.000Z', end: '2026-10-20T10:10:00.000Z', kind: 'daily', status: 'ok' });
  const out = [];
  // No push URL in the environment: ping() keeps the line in pings.md and records the skipped push, never fetches.
  const config = { timezone: 'America/Chicago', outreach: { ping: 'email-self', ping_push_url_env: 'R3_TEST_PUSH_UNSET' } };
  await catchUp({ dataDir, config, kind: 'daily', start: '2026-10-25T12:00:00.000Z', out: (l) => out.push(l) });
  assert.match(readFileSync(join(dataDir, MISSED_FILE), 'utf8'), /^missed runs: 2026-10-21, /);
  const pings = readFileSync(join(dataDir, 'outreach', 'pings.md'), 'utf8');
  assert.match(pings, / missed: missed runs: /);
  assert.match(pings, /push skipped: R3_TEST_PUSH_UNSET is not an https URL/);
  const quiet = mkdtempSync(join(tmpdir(), 'rh-r3-off-'));
  t.after(() => rmSync(quiet, { recursive: true, force: true }));
  await recordRun(quiet, { start: '2026-10-20T10:00:00.000Z', end: '2026-10-20T10:10:00.000Z', kind: 'daily', status: 'ok' });
  await catchUp({ dataDir: quiet, config: { timezone: 'America/Chicago', outreach: { ping: 'off' } }, kind: 'daily', start: '2026-10-25T12:00:00.000Z', out: () => {} });
  assert.equal(existsSync(join(quiet, 'outreach', 'pings.md')), false, 'no push set up: no ping');
  assert.deepEqual(out, []);
});

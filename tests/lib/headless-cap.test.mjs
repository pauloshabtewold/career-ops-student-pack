// lib/headless.mjs runHeadless daily usage cap: a stub runner and a temp root whose data dir holds seeded
// usage-ledger rows for today. No agent CLI runs and no network is used.
//
// Run:  node --test --test-concurrency=1 tests/lib/headless-cap.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHeadless } from '../../lib/headless.mjs';
import { append, ledgerRow } from '../../lib/usage-ledger.mjs';
import { UsageCapError } from '../../lib/shared/usage-cap.mjs';

const DATE = new Date().toISOString().slice(0, 10);
const STDOUT = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Fake paragraph.', usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 5 } });

function stubRunner() {
  const calls = [];
  const runner = (cmd, args = [], opts = {}) => {
    calls.push({ cmd, args, opts });
    return STDOUT;
  };
  runner.calls = calls;
  return runner;
}

async function seededRoot(t, { calls = 0, input = 10, config = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pack-headless-cap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'config'));
  mkdirSync(join(root, 'data'));
  if (config !== null) writeFileSync(join(root, 'config', 'student.yml'), `timezone: America/Chicago\n${config}`);
  const rows = Array.from({ length: calls }, () => ledgerRow({ date: DATE, step: 'cover', feature: 'M8', agent: 'claude', model: 'sonnet', rows: 1, usage: { input, cache_read: 0, cache_write: 0, output: 0 } }));
  if (rows.length) await append(join(root, 'data'), rows);
  return { root, dataDir: join(root, 'data') };
}

const ledgerRows = (dataDir) => {
  const file = join(dataDir, 'usage-ledger.tsv');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).length - 1 : 0;
};
const runLog = (dataDir) => {
  const file = join(dataDir, 'run-log.md');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n') : [];
};

async function withStderr(fn) {
  const chunks = [];
  const saved = process.stderr.write;
  process.stderr.write = (c) => { chunks.push(String(c)); return true; };
  try {
    const result = await fn();
    return { result, stderr: chunks.join('').split('\n') };
  } catch (error) {
    return { error, stderr: chunks.join('').split('\n') };
  } finally {
    process.stderr.write = saved;
  }
}

const call = (dataDir, runner, extra = {}) => runHeadless({ agent: 'claude', model: 'sonnet', prompt: 'Write one fake paragraph.', step: 'cover', feature: 'M8', dataDir, date: DATE, runner, agentPath: '/fake/bin/claude', platform: 'darwin', ...extra });
const pingLines = (lines) => lines.filter((l) => l.includes('usage-cap') && l.includes('144/180'));

// M-001-S4-vuak
test('M-001-S4-vuak normal: with 143 calls today the call runs and the call reaching 144 writes one usage-cap ping line to run-log and stderr', async (t) => {
  const { dataDir } = await seededRoot(t, { calls: 143 });
  const runner = stubRunner();
  const { error, stderr } = await withStderr(() => call(dataDir, runner));
  assert.equal(error, undefined, String(error?.stack ?? ''));
  assert.equal(runner.calls.length, 1, 'the agent was spawned');
  assert.equal(ledgerRows(dataDir), 144);
  assert.equal(pingLines(runLog(dataDir)).length, 1, runLog(dataDir).join('\n'));
  assert.equal(pingLines(stderr).length, 1, stderr.join('\n'));
});

// M-001-S5-vuak
test('M-001-S5-vuak error: with 180 calls today runHeadless throws UsageCapError naming calls and tokens used, spawns no agent and appends no ledger row', async (t) => {
  const { dataDir } = await seededRoot(t, { calls: 180 });
  const runner = stubRunner();
  const { error } = await withStderr(() => call(dataDir, runner));
  assert.ok(error instanceof UsageCapError, `UsageCapError thrown, got ${error?.name}: ${error?.message}`);
  assert.equal(error.name, 'UsageCapError');
  assert.ok(/(^|\D)180(\D|$)/.test(error.message), `message names 180 calls: ${error.message}`);
  assert.ok(/(^|\D)1800(\D|$)/.test(error.message), `message names 1800 tokens: ${error.message}`);
  assert.equal(runner.calls.length, 0, 'no agent spawned');
  assert.equal(ledgerRows(dataDir), 180, 'no ledger row appended');
});

test('M-001-S5-vuak error: with 2400000 tokens today in one call runHeadless throws UsageCapError and spawns no agent', async (t) => {
  const { dataDir } = await seededRoot(t, { calls: 1, input: 2400000 });
  const runner = stubRunner();
  const { error } = await withStderr(() => call(dataDir, runner));
  assert.ok(error instanceof UsageCapError, `UsageCapError thrown, got ${error?.name}: ${error?.message}`);
  assert.ok(error.message.includes('2400000'), `message names 2400000 tokens: ${error.message}`);
  assert.equal(runner.calls.length, 0, 'no agent spawned');
  assert.equal(ledgerRows(dataDir), 1, 'no ledger row appended');
});

// M-001-S6-vuak
test('M-001-S6-vuak edge: a second call at or above 80% on the same date writes no second ping line', async (t) => {
  const { dataDir } = await seededRoot(t, { calls: 143 });
  const runner = stubRunner();
  const first = await withStderr(() => call(dataDir, runner));
  assert.equal(first.error, undefined, String(first.error?.stack ?? ''));
  const second = await withStderr(() => call(dataDir, runner));
  assert.equal(second.error, undefined, String(second.error?.stack ?? ''));
  assert.equal(runner.calls.length, 2);
  const capLines = runLog(dataDir).filter((l) => l.includes('usage-cap'));
  assert.equal(capLines.length, 1, `one ping line after two calls past 80%: ${capLines.join('\n')}`);
  assert.ok(capLines[0].includes('144/180'), capLines[0]);
  assert.equal(second.stderr.filter((l) => l.includes('usage-cap')).length, 0, 'no ping on stderr for the second call');
});

test('M-001-S6-vuak edge: usage_cap.calls_per_day 500 is used as 180 with one clamp line naming 500 and 180', async (t) => {
  const { dataDir } = await seededRoot(t, { calls: 143, config: 'usage_cap:\n  calls_per_day: 500\n' });
  const runner = stubRunner();
  for (let i = 0; i < 2; i += 1) {
    const r = await withStderr(() => call(dataDir, runner));
    assert.equal(r.error, undefined, String(r.error?.stack ?? ''));
  }
  const lines = runLog(dataDir);
  const clamp = lines.filter((l) => /clamp/i.test(l) && /(^|\D)500(\D|$)/.test(l) && /(^|\D)180(\D|$)/.test(l));
  assert.equal(clamp.length, 1, `one clamp line naming 500 and 180: ${lines.join('\n')}`);
  assert.equal(pingLines(lines).length, 1, `the ping uses the clamped 180: ${lines.join('\n')}`);
});

// The automation Chrome is gone from the pack: its scripts are deleted, no tracked .mjs imports or spawns them, no
// config template names automation_profile, and the parity proof's run-proof.mjs is removed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const DELETED = ['scripts/chrome.mjs', 'lib/cdp.mjs', 'lib/gmail-chrome.mjs', 'scripts/gmail.mjs', 'tools/schedule-probe.mjs', 'lib/probe-state.mjs'];
const NAMES = /(?:^|[\s'"`/(])(chrome|cdp|gmail-chrome|gmail|schedule-probe|probe-state)\.mjs\b/;
const tracked = (pattern) => execFileSync('git', ['ls-files', pattern], { cwd: PACK_ROOT, encoding: 'utf8' }).split('\n').filter((f) => f && existsSync(join(PACK_ROOT, f)));

// M-003-S1
test('M-003-S1 the automation Chrome files and run-proof.mjs are gone', () => {
  for (const f of [...DELETED, 'docs/proof/parity-2026-12-04/run-proof.mjs', 'docs/chrome.md']) assert.equal(existsSync(join(PACK_ROOT, f)), false, f);
  for (const f of ['docs/proof/parity-2026-12-04/README.md', 'docs/proof/parity-2026-12-04/output.txt', 'docs/browser.md']) assert.ok(existsSync(join(PACK_ROOT, f)), f);
});

// M-003-S1
test('M-003-S1 no tracked .mjs imports or spawns a deleted file', () => {
  const offenders = [];
  for (const f of tracked('*.mjs')) {
    if (f === 'tests/ops/automation-chrome-gone.test.mjs') continue;
    readFileSync(join(PACK_ROOT, f), 'utf8').split('\n').forEach((l, i) => {
      const code = l.replace(/^\s*(\/\/|\*).*$/, '');
      if (/\b(import|require|spawn|execFile|runText|packScript|script)\b/.test(code) && NAMES.test(code)) offenders.push(`${f}:${i + 1}: ${l.trim()}`);
    });
  }
  assert.deepEqual(offenders, []);
});

// M-003-S1
test('M-003-S1 no config template names automation_profile', () => {
  const named = tracked('templates/*').filter((f) => readFileSync(join(PACK_ROOT, f), 'utf8').includes('automation_profile'));
  assert.deepEqual(named, []);
});

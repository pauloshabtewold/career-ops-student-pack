// Windows holds DevToolsActivePort open while Chrome writes it; a read that fails with EBUSY means "not written yet".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitForDevtools } from '../../scripts/chrome.mjs';

function busyOnce(code) {
  let calls = 0;
  return (file, enc) => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error(`${code}: resource busy or locked`), { code });
    return readFileSync(file, enc);
  };
}

const deps = (extra) => ({ wait: async () => {}, isAlive: () => true, fetchFn: async () => ({ ok: true }), portWaitMs: 60000, ...extra });

test('waitForDevtools polls again when the port file read fails with EBUSY, then returns the port', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'devtools-busy-'));
  try {
    writeFileSync(join(profile, 'DevToolsActivePort'), '9333\n/devtools/browser/x\n');
    const res = await waitForDevtools(profile, 1, deps({ readFile: busyOnce('EBUSY') }));
    assert.deepEqual(res, { port: 9333, ready: true, exited: false });
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('waitForDevtools still throws a read error that is not a lock', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'devtools-busy-'));
  try {
    writeFileSync(join(profile, 'DevToolsActivePort'), '9333\n');
    await assert.rejects(waitForDevtools(profile, 1, deps({ readFile: busyOnce('EACCES') })), /EACCES/);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

// scripts/fresh-scan.mjs LinkedIn rotation: the hourly read takes its one page from the saved search whose turn it is
// (lib/shared/search-rotation.mjs), keeps the turn in data/linkedin-rotation.json, and a LinkedIn guard passed as
// deps.linkedinGuard can pause the read before the budget is asked. The read gate is open (chrome_in_schedule yes and a
// pass record in deps.probe) and the page read is a fake read runner (deps.readPage). Fake runner and fetch; no network,
// no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { resolvePaths } from '../../lib/paths.mjs';
import { makeRoot, pipelineText } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-03';
const SEARCHES = ['software engineer new grad', 'sdet', 'qa automation', 'backend engineer', 'test engineer'];
const config = ['chrome_in_schedule: "yes"', 'tracks:', '  - kind: newgrad', 'locations:', '  - United States', 'linkedin_searches:', ...SEARCHES.map((s) => `  - ${s}`), ''].join('\n');

// fail: the page read skips with a timeout, as the read runner reports it.
function fakeRunner({ fail = false } = {}) {
  const calls = [];
  const runner = (cmd, args = []) => {
    const script = basename(String(args[0] ?? ''));
    calls.push({ script, args });
    if (script === 'budget.mjs') return 'ok';
    throw new Error(`unexpected child process: ${script}`);
  };
  const readPage = async ({ url }) => {
    calls.push({ script: 'readPage', url });
    return fail ? { ok: false, reason: 'timeout' } : { ok: true, output: '' };
  };
  return { runner, calls, gate: { runner, readPage, probe: { result: 'pass' }, rng: () => 0, sleep: async () => {} } };
}

async function withRoot(fn) {
  const r = makeRoot({ config });
  r.write('portals.yml', 'tracked_companies: []\n');
  r.write('data/pipeline.md', pipelineText());
  try {
    await fn(r, resolvePaths({ root: r.root, dataDir: r.data }));
  } finally {
    r.cleanup();
  }
}

const pagesRead = (calls) => calls.filter((c) => c.script === 'readPage').map((c) => new URL(c.url).searchParams);
const windowsRead = (calls) => pagesRead(calls).map((q) => q.get('f_TPR'));
const keywordsRead = (calls) => pagesRead(calls).map((q) => q.get('keywords'));
// 10:05 in Chicago on TODAY, inside the LinkedIn window.
const IN_WINDOW = () => new Date(Date.UTC(2026, 11, 3, 16, 5));

test('P6 normal: seven simulated hours read the five saved searches in turn, one page per hour, and the turn survives between runs', async () => {
  const { freshScan, ROTATION_FILE } = await import('../../scripts/fresh-scan.mjs');
  await withRoot(async (r, paths) => {
    const read = [];
    const windows = [];
    for (let h = 0; h < 7; h++) {
      const run = fakeRunner();
      const at = new Date(Date.UTC(2026, 11, 3, 14 + h, 5));
      const res = await freshScan({ paths, today: TODAY, deps: { ...run.gate, now: () => at, fetchFn: async () => { throw new Error('no fetch'); } } });
      assert.equal(res.linkedinPages, 1, `hour ${h}: one page`);
      assert.equal(keywordsRead(run.calls).length, 1, `hour ${h}: one page read`);
      read.push(...keywordsRead(run.calls));
      windows.push(...windowsRead(run.calls));
      assert.ok(res.notes.some((n) => n.includes(`of 5 read`)), res.notes.join(' / '));
    }
    assert.deepEqual(read, [...SEARCHES, SEARCHES[0], SEARCHES[1]]);
    // Review fix 1: a first read looks back one rotation (5 h); a later one back to its own last read plus 10 minutes.
    assert.deepEqual(windows, ['r18000', 'r18000', 'r18000', 'r18000', 'r18000', 'r18600', 'r18600']);
    assert.ok(r.exists(`data/${ROTATION_FILE}`));
  });
});

test('P6 error: a guard that says no pauses the read before budget.mjs is asked, and the rotation does not move', async () => {
  const { freshScan, ROTATION_FILE } = await import('../../scripts/fresh-scan.mjs');
  await withRoot(async (r, paths) => {
    const run = fakeRunner();
    const res = await freshScan({ paths, today: TODAY, deps: { ...run.gate, now: IN_WINDOW, linkedinGuard: async () => ({ ok: false, reason: 'checkpoint page' }) } });
    assert.equal(res.linkedinPages, 0);
    assert.deepEqual(run.calls, []);
    assert.ok(res.notes.includes('fresh scan: LinkedIn read paused (checkpoint page)'), res.notes.join(' / '));
    assert.equal(r.exists(`data/${ROTATION_FILE}`), false);
    const ok = fakeRunner();
    await freshScan({ paths, today: TODAY, deps: { ...ok.gate, now: IN_WINDOW, linkedinGuard: async () => ({ ok: true }) } });
    assert.deepEqual(keywordsRead(ok.calls), [SEARCHES[0]]);
  });
});

// Re-review R1: the hour after a failed page read, the same search's window still reaches back to its last good read.
test('P6 error: a page read that fails leaves the next window anchored at the last good read', async () => {
  const { freshScan } = await import('../../scripts/fresh-scan.mjs');
  const one = config.replace(/linkedin_searches:[\s\S]*$/, 'linkedin_searches:\n  - sdet\n');
  const r = makeRoot({ config: one });
  r.write('portals.yml', 'tracked_companies: []\n');
  r.write('data/pipeline.md', pipelineText());
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const windows = [];
    for (const [h, fail] of [[14, false], [15, true], [16, false]]) {
      const run = fakeRunner({ fail });
      const at = new Date(Date.UTC(2026, 11, 3, h, 5));
      await freshScan({ paths, today: TODAY, deps: { ...run.gate, now: () => at, fetchFn: async () => { throw new Error('no fetch'); } } });
      windows.push(...windowsRead(run.calls));
    }
    assert.deepEqual(windows, ['r3600', 'r4200', 'r7800']);
  } finally {
    r.cleanup();
  }
});

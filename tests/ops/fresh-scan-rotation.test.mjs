// scripts/fresh-scan.mjs LinkedIn rotation: the hourly read takes its one page from the saved search whose turn it is
// (lib/shared/search-rotation.mjs), keeps the turn in data/linkedin-rotation.json, and a LinkedIn guard passed as
// deps.linkedinGuard can pause the read before the budget is asked. Fake runner and fetch; no network, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { resolvePaths } from '../../lib/paths.mjs';
import { makeRoot, pipelineText } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-03';
const SEARCHES = ['software engineer new grad', 'sdet', 'qa automation', 'backend engineer', 'test engineer'];
const config = ['tracks:', '  - kind: newgrad', 'locations:', '  - United States', 'linkedin_searches:', ...SEARCHES.map((s) => `  - ${s}`), ''].join('\n');

function fakeRunner() {
  const calls = [];
  const runner = (cmd, args = []) => {
    const script = basename(String(args[0] ?? ''));
    calls.push({ script, args });
    if (script === 'budget.mjs') return 'ok';
    if (script === 'chrome.mjs') return '';
    throw new Error(`unexpected child process: ${script}`);
  };
  return { runner, calls };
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

const windowsRead = (calls) => calls.filter((c) => c.script === 'chrome.mjs' && c.args.includes('read')).map((c) => new URL(c.args[c.args.indexOf('read') + 1]).searchParams.get('f_TPR'));
const keywordsRead = (calls) => calls.filter((c) => c.script === 'chrome.mjs' && c.args.includes('read')).map((c) => new URL(c.args[c.args.indexOf('read') + 1]).searchParams.get('keywords'));

test('P6 normal: seven simulated hours read the five saved searches in turn, one page per hour, and the turn survives between runs', async () => {
  const { freshScan, ROTATION_FILE } = await import('../../scripts/fresh-scan.mjs');
  await withRoot(async (r, paths) => {
    const read = [];
    const windows = [];
    for (let h = 0; h < 7; h++) {
      const run = fakeRunner();
      const at = new Date(Date.UTC(2026, 11, 3, 14 + h, 5));
      const res = await freshScan({ paths, today: TODAY, linkedinOnly: true, deps: { runner: run.runner, sleep: async () => {}, now: () => at, fetchFn: async () => { throw new Error('no fetch'); } } });
      assert.equal(res.linkedinPages, 1, `hour ${h}: one page`);
      assert.equal(keywordsRead(run.calls).length, 1, `hour ${h}: one chrome read`);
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
    const res = await freshScan({ paths, today: TODAY, linkedinOnly: true, deps: { runner: run.runner, sleep: async () => {}, linkedinGuard: async () => ({ ok: false, reason: 'checkpoint page' }) } });
    assert.equal(res.linkedinPages, 0);
    assert.deepEqual(run.calls, []);
    assert.ok(res.notes.includes('fresh scan: LinkedIn read paused (checkpoint page)'), res.notes.join(' / '));
    assert.equal(r.exists(`data/${ROTATION_FILE}`), false);
    const ok = fakeRunner();
    await freshScan({ paths, today: TODAY, linkedinOnly: true, deps: { runner: ok.runner, sleep: async () => {}, linkedinGuard: async () => ({ ok: true }) } });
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
    for (const [h, fail] of [[8, false], [9, true], [10, false]]) {
      const run = fakeRunner();
      const runner = (cmd, args = []) => {
        if (fail && basename(String(args[0] ?? '')) === 'chrome.mjs') { run.calls.push({ script: 'chrome.mjs', args }); throw Object.assign(new Error('page timed out'), { status: 1 }); }
        return run.runner(cmd, args);
      };
      const at = new Date(Date.UTC(2026, 11, 3, h, 5));
      await freshScan({ paths, today: TODAY, linkedinOnly: true, deps: { runner, sleep: async () => {}, now: () => at, fetchFn: async () => { throw new Error('no fetch'); } } });
      windows.push(...windowsRead(run.calls));
    }
    assert.deepEqual(windows, ['r3600', 'r4200', 'r7800']);
  } finally {
    r.cleanup();
  }
});

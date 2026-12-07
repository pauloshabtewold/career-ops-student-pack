// The one-shot backfill writes its marker only when Pending grew: offline runs (children that fail, or that swallow
// their fetch errors and exit 0) leave no marker, so the next first-run backfills again. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { BACKFILL_MARKER, BACKFILL_PROGRESS, backfill, freshScanOutcome } from '../../scripts/backfill.mjs';
import { PACK_ROOT, TODAY, line, makeRoot, pipelineText } from '../helpers/script-harness.mjs';

const OFFLINE_FRESH = 'fresh-scan: 0 new row(s)\nfresh scan: LinkedIn page not read (getaddrinfo ENOTFOUND www.linkedin.com)\n';
// What plugins.mjs prints with exit 0 when the github-lists plugin caught every list fetch failure and returned [].
const LISTS_ALL_FAILED = 'github-lists ingest: 0 found, 0 new.\n';
const PIPELINE = join('data', 'pipeline.md');
const OLD_ROW = line('https://boards.greenhouse.io/acme/jobs/1', 'Acme', 'Data Intern');

test('all offline: fresh-scan reads no search, so it is failed and data/student-backfill.json is not written', async (t) => {
  const r = makeRoot({ config: 'presets: []\nchrome_in_schedule: "yes"\nlinkedin_searches:\n  - data intern\n  - analyst intern\n' });
  t.after(r.cleanup);
  const calls = [];
  const runner = (cmd, args) => {
    const name = basename(args[0]);
    calls.push(name);
    if (name === 'fresh-scan.mjs') return OFFLINE_FRESH;
    throw new Error('getaddrinfo ENOTFOUND');
  };
  const out = [];
  // The read gate is open (a read-probe pass), so each saved search is tried.
  const { sources } = await backfill({ paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT }, today: TODAY, deps: { runner, probe: { result: 'pass' }, sweep: () => null, out: (l) => out.push(l) } });
  assert.equal(sources['fresh-scan'], 'failed');
  assert.equal(calls.filter((c) => c === 'fresh-scan.mjs').length, 2);
  assert.ok(!Object.entries(sources).some(([name, s]) => s === 'staged' && !['merge-post', 'ats-sweep'].includes(name)), JSON.stringify(sources));
  assert.equal(r.exists(join('data', BACKFILL_MARKER)), false);
  assert.equal(r.exists(join('data', BACKFILL_PROGRESS)), true);
  assert.match(out.join('\n'), /no finding source staged/);
});

test('every child exits 0 but Pending gains no row: data/student-backfill.json is not written', async (t) => {
  const r = makeRoot({ config: 'presets: []\n' });
  t.after(r.cleanup);
  r.write(PIPELINE, pipelineText({ pending: [OLD_ROW] }));
  const runner = (cmd, args) => (basename(args[0]) === 'plugins.mjs' ? LISTS_ALL_FAILED : '');
  const out = [];
  const res = await backfill({ paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT }, today: TODAY, deps: { runner, sweep: () => null, out: (l) => out.push(l) } });
  // The labels still say staged, since each child exited 0; they are information, not the marker gate.
  assert.equal(res.sources['github-lists'], 'staged');
  assert.deepEqual([res.pendingBefore, res.pendingAfter], [1, 1]);
  assert.equal(r.exists(join('data', BACKFILL_MARKER)), false);
  assert.equal(r.exists(join('data', BACKFILL_PROGRESS)), true);
  assert.match(out.join('\n'), /no finding source staged.*node student\/scripts\/backfill\.mjs/);
});

test('the merge adds Pending rows: data/student-backfill.json is written and the progress file removed', async (t) => {
  const r = makeRoot({ config: 'presets: []\n' });
  t.after(r.cleanup);
  r.write(PIPELINE, pipelineText({ pending: [OLD_ROW] }));
  const runner = (cmd, args) => {
    const name = basename(args[0]);
    if (name === 'plugins.mjs') return LISTS_ALL_FAILED;
    if (name === 'merge-post.mjs') r.write(PIPELINE, pipelineText({ pending: [OLD_ROW, line('https://jobs.lever.co/beta/2', 'Beta', 'Analyst Intern')] }));
    return '';
  };
  const res = await backfill({ paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT }, today: TODAY, deps: { runner, sweep: () => null, out: () => {} } });
  assert.deepEqual([res.pendingBefore, res.pendingAfter], [1, 2]);
  const marker = JSON.parse(r.read(join('data', BACKFILL_MARKER)));
  assert.equal(marker.date, TODAY);
  assert.equal(marker.sources['merge-post'], 'staged');
  assert.equal(r.exists(join('data', BACKFILL_PROGRESS)), false);
});

test('a resumed run counts the rows an earlier attempt merged (found in the progress file)', async (t) => {
  const r = makeRoot({ config: 'presets: []\n' });
  t.after(r.cleanup);
  r.write(PIPELINE, pipelineText({ pending: [OLD_ROW] }));
  r.write(join('data', BACKFILL_PROGRESS), JSON.stringify({ date: TODAY, found: true, sources: { 'github-lists': 'staged', 'merge-post': 'staged' } }));
  const res = await backfill({ paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT }, today: TODAY, deps: { runner: () => '', sweep: () => null, out: () => {} } });
  assert.deepEqual([res.pendingBefore, res.pendingAfter], [1, 1]);
  assert.equal(r.exists(join('data', BACKFILL_MARKER)), true);
});

test('freshScanOutcome: a read search or added rows is a read; a stop or a refusal is not', () => {
  assert.equal(freshScanOutcome('fresh-scan: 0 new row(s)\nfresh scan: LinkedIn search "data intern" read (past week)\n').read, true);
  assert.equal(freshScanOutcome('fresh-scan: 3 new row(s)\n').read, true);
  assert.equal(freshScanOutcome(OFFLINE_FRESH).read, false);
  const stopped = freshScanOutcome('fresh-scan: stopped (fetch failed)\n');
  assert.deepEqual([stopped.read, stopped.stopped], [false, 'fresh-scan: stopped (fetch failed)']);
  const refused = freshScanOutcome('fresh-scan: 0 new row(s)\nfresh scan: LinkedIn read paused (budget)\n');
  assert.deepEqual([refused.read, refused.refused], [false, 'fresh scan: LinkedIn read paused (budget)']);
});

test('a scan whose boards all fail: the scan line names the failed boards, not only the first progress line', async (t) => {
  const r = makeRoot({ config: 'presets: []\n' });
  t.after(r.cleanup);
  const RUNS_HEAD = 'timestamp\tstatus\tcompanies\tboards\tfound\terrors\n';
  const runner = (cmd, args) => {
    const name = basename(args[0]);
    if (name === 'plugins.mjs') return LISTS_ALL_FAILED;
    if (name === 'scan.mjs') {
      // What upstream scan.mjs leaves when every board fetch fails: the counts and the per-board reasons, then a
      // non-zero exit whose stderr starts with a progress line.
      r.write(join('data', 'scan-runs.tsv'), `${RUNS_HEAD}2026-12-04T19:01:13Z\tcompleted\t2\t0\t0\t2\n`);
      r.write(join('data', 'portal-health.tsv'), 'timestamp\tcompany\tstatus\n2026-12-04T19:01:13Z\tStripe\tnetwork\n2026-12-04T19:01:13Z\tAirbnb\tnetwork\n');
      throw Object.assign(new Error('Command failed: scan.mjs'), { status: 1, stderr: '[19:01:13] scan: 1/2 sources done\n[19:01:13] scan: 2/2 sources done\n' });
    }
    return '';
  };
  const out = [];
  const res = await backfill({ paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT }, today: TODAY, deps: { runner, sweep: () => null, out: (l) => out.push(l) } });
  assert.equal(res.sources.scan, 'failed');
  const scanLine = out.find((l) => l.startsWith('backfill: scan failed'));
  assert.match(scanLine, /scan: 2 boards failed: Stripe \(network\), Airbnb \(network\)/);
  // The flag belongs to the scan only: the big-tech line carries none of it.
  assert.doesNotMatch(out.find((l) => l.startsWith('backfill: bigtech-feed')) ?? '', /boards failed/);
});

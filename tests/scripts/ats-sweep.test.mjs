// scripts/ats-sweep.mjs: the weekly full ATS sweep as board proposals. scan-ats-full and audit-portals are stand-ins
// answering JSON shaped like their --json output; no network, no upstream checkout needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { resolvePaths } from '../../lib/paths.mjs';
import { REPORT_FILE, STATE_FILE, SWEEP_EVERY_MS, runSweep, startSweepIfDue, sweepDue } from '../../scripts/ats-sweep.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-05';
const PORTALS = 'tracked_companies:\n  - name: Tracked Co\n    careers_url: https://jobs.ashbyhq.com/trackedco\n    enabled: false\n';
const SWEEP = {
  date: TODAY, companiesScanned: 120, postingsKept: 4, stoppedByOutage: false,
  offers: [
    { company: 'Kestrel Data', title: 'Software Engineer, New Grad', url: 'https://job-boards.greenhouse.io/kestreldata/jobs/1', location: 'Remote', source: 'greenhouse-api' },
    { company: 'Kestrel Data', title: 'QA Engineer I', url: 'https://job-boards.greenhouse.io/kestreldata/jobs/2', location: 'Remote', source: 'greenhouse-api' },
    { company: 'Lumen Freight', title: 'Associate Software Engineer', url: 'https://jobs.lever.co/lumenfreight/a', location: 'Chicago, IL', source: 'lever-api' },
    { company: 'Tracked Co', title: 'SDET', url: 'https://jobs.ashbyhq.com/trackedco/x', source: 'ashby-api' },
  ],
};

function fakeRunner({ sweep = SWEEP, code = 0 } = {}) {
  const calls = [];
  const runner = async (cmd, args) => {
    const script = basename(args[0]);
    calls.push({ script, args });
    if (script === 'scan-ats-full.mjs') return { code, stdout: sweep ? `Reverse ATS scan\n${JSON.stringify(sweep)}\n` : 'partial output', stderr: '' };
    if (script === 'audit-portals.mjs') return { code: 0, stdout: JSON.stringify([{ name: 'Kestrel Data', verdict: 'ok', count: 31, detail: '31 postings' }, { name: 'Lumen Freight', verdict: 'small', count: 2, detail: 'small' }]), stderr: '' };
    throw new Error(`unexpected ${script}`);
  };
  return { runner, calls };
}

test('P6 normal: a sweep runs scan-ats-full as a JSON dry run, proposes untracked boards, audits them and writes the report', async () => {
  const r = makeRoot();
  try {
    r.write('portals.yml', PORTALS);
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const run = fakeRunner();
    const res = await runSweep({ paths, today: TODAY, runner: run.runner, say: () => {} });
    assert.deepEqual(res.proposals.map((p) => [p.company, p.matches, p.audit.verdict]), [['Kestrel Data', 2, 'ok'], ['Lumen Freight', 1, 'small']]);
    const sweepArgs = run.calls[0].args;
    assert.ok(sweepArgs.includes('--json') && sweepArgs.includes('--dry-run'), 'the sweep writes nothing to the pipeline');
    assert.deepEqual(run.calls[1].args.slice(1, 2), ['--file']);
    assert.match(r.read('data/board-proposals.portals.yml'), /name: "Kestrel Data"/);
    const report = r.read(`data/${REPORT_FILE}`);
    assert.match(report, /\| 1 \| Kestrel Data \| greenhouse \| 2 \| ok \(31\) \|/);
    assert.equal(r.read('portals.yml'), PORTALS, 'portals.yml is never edited');
    assert.equal(JSON.parse(r.read(`data/${STATE_FILE}`)).proposals, 2);
  } finally {
    r.cleanup();
  }
});

test('P6 error: a sweep that dies without its JSON writes a report saying so and proposes nothing', async () => {
  const r = makeRoot();
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const run = fakeRunner({ sweep: null, code: 1 });
    const res = await runSweep({ paths, today: TODAY, runner: run.runner, say: () => {} });
    assert.equal(res.ok, false);
    assert.equal(run.calls.length, 1, 'no audit without proposals');
    assert.match(r.read(`data/${REPORT_FILE}`), /did not finish \(exit 1\); no proposals this week/);
  } finally {
    r.cleanup();
  }
});

test('P6 normal: the hourly entry starts a detached sweep only when 7 days have passed, and records the start', () => {
  const r = makeRoot();
  try {
    const spawned = [];
    const spawnFn = (cmd, args, opts) => {
      spawned.push({ args, opts });
      return { pid: 4242, unref: () => {} };
    };
    const now = Date.parse(`${TODAY}T03:00:00Z`);
    assert.equal(startSweepIfDue({ root: r.root, packRoot: '/pack', dataDir: r.data, nowMs: now, spawnFn }), null, 'nothing to start without scan-ats-full.mjs');
    r.write('scan-ats-full.mjs', '');
    assert.equal(sweepDue(r.data, now), true);
    assert.equal(startSweepIfDue({ root: r.root, packRoot: '/pack', dataDir: r.data, nowMs: now, spawnFn }), 4242);
    assert.equal(spawned[0].opts.detached, true);
    assert.ok(spawned[0].args[0].endsWith('ats-sweep.mjs'));
    assert.equal(startSweepIfDue({ root: r.root, packRoot: '/pack', dataDir: r.data, nowMs: now + 3600000, spawnFn }), null, 'not again an hour later');
    assert.equal(sweepDue(r.data, now + SWEEP_EVERY_MS), true, 'due again a week later');
    r.write('data/.ats-sweep.lock', `${JSON.stringify({ pid: process.pid })}\n`);
    assert.equal(sweepDue(r.data, now + SWEEP_EVERY_MS), false, 'not while a live sweep holds the lock');
  } finally {
    r.cleanup();
  }
});

// Review fix 4: scan-ats-full prints a partial JSON (stoppedEarly) when the time limit stops it, and its dry run keeps
// no checkpoint, so a cut-short sweep must read as partial, never promise a resume, and start elsewhere next week.
test('P6 error: a sweep stopped at the time limit is reported as partial, with no resume promise, and the state records how far it got', async () => {
  const r = makeRoot();
  try {
    r.write('portals.yml', PORTALS);
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const run = fakeRunner({ sweep: { ...SWEEP, stoppedEarly: true, companiesAvailable: 500 } });
    const said = [];
    const res = await runSweep({ paths, today: TODAY, runner: run.runner, sources: ['greenhouse', 'lever', 'ashby'], say: (l) => said.push(l) });
    assert.equal(res.ok, true);
    assert.equal(res.partial, true);
    const report = r.read(`data/${REPORT_FILE}`);
    assert.match(report, /Partial sweep: it stopped after 120 of 500 boards/);
    assert.doesNotMatch(report, /resumes/);
    const state = JSON.parse(r.read(`data/${STATE_FILE}`));
    assert.deepEqual([state.partial, state.companiesScanned, state.companiesAvailable], [true, 120, 500]);
    assert.match(said.join('\n'), /partial/);
    const outage = fakeRunner({ sweep: { ...SWEEP, stoppedByOutage: true, companiesAvailable: 500 } });
    assert.equal((await runSweep({ paths, today: TODAY, runner: outage.runner, sources: ['greenhouse'], say: () => {} })).partial, true);
  } finally {
    r.cleanup();
  }
});

test('P6 normal: the board families start at a different one each week, so a sweep cut short does not always skip the same boards', async () => {
  const r = makeRoot();
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const firsts = [];
    for (const day of ['2026-12-05', '2026-12-12', '2026-12-19']) {
      const run = fakeRunner();
      await runSweep({ paths, today: day, runner: run.runner, sources: ['greenhouse', 'lever', 'ashby'], say: () => {} });
      const args = run.calls[0].args;
      const order = args[args.indexOf('--ats') + 1].split(',');
      assert.deepEqual([...order].sort(), ['ashby', 'greenhouse', 'lever'], 'every family each week');
      firsts.push(order[0]);
    }
    assert.equal(new Set(firsts).size, 3, firsts.join(' '));
    const explicit = fakeRunner();
    await runSweep({ paths, today: TODAY, runner: explicit.runner, sources: ['greenhouse', 'lever'], ats: 'lever', say: () => {} });
    assert.equal(explicit.calls[0].args[explicit.calls[0].args.indexOf('--ats') + 1], 'lever', 'an explicit --ats is kept');
  } finally {
    r.cleanup();
  }
});

// Review fix 6: the lock is created exclusively, and a lock older than the time limit is stale even when its pid now
// belongs to another process.
test('P6 error: two sweeps in one process cannot both take the lock, and a lock older than the time limit is taken over', async () => {
  const r = makeRoot();
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    let release;
    const gate = new Promise((res) => { release = res; });
    const slow = async (cmd, args) => { await gate; return fakeRunner().runner(cmd, args); };
    const first = runSweep({ paths, today: TODAY, runner: slow, sources: [], say: () => {} });
    const second = await runSweep({ paths, today: TODAY, runner: fakeRunner().runner, sources: [], say: () => {} });
    assert.equal(second.locked, true);
    release();
    assert.equal((await first).locked, undefined);
    r.write('data/.ats-sweep.lock', `${JSON.stringify({ pid: process.pid, started: new Date(Date.now() - 10 * 3600000).toISOString() })}\n`);
    assert.equal(sweepDue(r.data, Date.now() + SWEEP_EVERY_MS), true, 'a live pid on a lock older than the time limit does not block');
    const taken = await runSweep({ paths, today: TODAY, runner: fakeRunner().runner, sources: [], say: () => {} });
    assert.equal(taken.locked, undefined);
  } finally {
    r.cleanup();
  }
});

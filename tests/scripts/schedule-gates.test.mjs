// SYNTHETIC FIXTURE: placeholder searches only.
// Three schedule gates: the triage budget is never raised on its own (the backlog line names the student's own budget
// and, for a long backlog, the commands that price and raise it); the backfill's explicit LinkedIn search reads nothing
// unless the read gate is open (chrome_in_schedule yes and a read-probe pass); and with an unreadable config the hourly
// entry says the weekly sweep only proposes. Children, fetches and the read runner are stand-ins; no network, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { resolvePaths } from '../../lib/paths.mjs';
import { BACKLOG_HINT_DAYS, DEFAULT_DAILY, backlogLines } from '../../lib/triage-budget.mjs';
import { backfill } from '../../scripts/backfill.mjs';
import { freshScan } from '../../scripts/fresh-scan.mjs';
import { freshRun } from '../../scripts/scheduled.mjs';
import * as triageBudget from '../../lib/triage-budget.mjs';
import { PACK_ROOT, TODAY, makeRoot, pipelineText } from '../helpers/script-harness.mjs';

test('triage budget: the backlog line shows the real daily budget and nothing raises it on its own', () => {
  assert.equal(triageBudget.dailyBudget, undefined, 'no automatic backlog raise is exported');
  assert.equal(triageBudget.BACKLOG_CAP, undefined);
  assert.deepEqual(backlogLines(2000, {}), [
    `backlog: 2000 rows wait for triage (daily triage budget ${DEFAULT_DAILY})`,
    `backlog: at ${DEFAULT_DAILY} rows a day that is about 20 days of triage; to raise the budget, see the cost with node student/scripts/triage-budget.mjs cost <n>, then node student/scripts/triage-budget.mjs set <n> --confirm`,
  ]);
  assert.deepEqual(backlogLines(DEFAULT_DAILY * BACKLOG_HINT_DAYS, {}), [`backlog: ${DEFAULT_DAILY * BACKLOG_HINT_DAYS} rows wait for triage (daily triage budget ${DEFAULT_DAILY})`], 'a week of rows or less needs no hint');
  assert.deepEqual(backlogLines(2000, { triage_budget: { daily: 'all' } }), ['backlog: 2000 rows wait for triage (daily triage budget all)']);
  assert.deepEqual(backlogLines(2000, { triage_budget: { daily: 0 } }), ['backlog: 2000 rows wait for triage (daily triage budget 0)']);
  assert.equal(backlogLines(2000, { limits: { triage_daily: 500 } })[0], 'backlog: 2000 rows wait for triage (daily triage budget 500)');
});

test('backfill: the line it ends with names the student budget, and its hint when the backlog is long', async () => {
  const rows = Array.from({ length: 800 }, (_, i) => `- [ ] https://example.com/jobs/${i} | Example Co | Data Intern ${i} | Remote`);
  const r = makeRoot({ config: 'presets: []\n' });
  try {
    r.write('data/pipeline.md', pipelineText({ pending: rows }));
    const out = [];
    await backfill({ paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT }, today: TODAY, deps: { runner: () => '', sweep: () => null, out: (l) => out.push(l) } });
    const backlog = out.filter((l) => l.startsWith('backlog: '));
    assert.equal(backlog[0], `backlog: 800 rows wait for triage (daily triage budget ${DEFAULT_DAILY})`, out.join('\n'));
    assert.match(backlog[1] ?? '', /triage-budget\.mjs set <n> --confirm/);
  } finally {
    r.cleanup();
  }
});

test('backfill: with the read gate closed no LinkedIn search runs; one fresh-scan run reads the boards alone', async () => {
  const r = makeRoot({ config: 'presets: []\nlinkedin_searches:\n  - data intern\n  - analyst intern\n' });
  try {
    const fresh = [];
    const runner = (cmd, args) => {
      if (basename(String(args[0])) === 'fresh-scan.mjs') fresh.push(args.slice(1).map(String));
      return '';
    };
    const out = [];
    const { sources } = await backfill({ paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT }, today: TODAY, deps: { runner, probe: null, sweep: () => null, out: (l) => out.push(l) } });
    assert.equal(fresh.length, 1, JSON.stringify(fresh));
    assert.ok(!fresh[0].includes('--search') && !fresh[0].includes('--linkedin-window'), JSON.stringify(fresh[0]));
    assert.ok(fresh[0].includes('--first-scan'));
    assert.equal(sources['fresh-scan'], 'skipped');
    assert.match(out.join('\n'), /fresh-scan.*LinkedIn searches skipped: scheduled reads off; run my browser queue/);
  } finally {
    r.cleanup();
  }
});

test('fresh-scan: an explicit search with the read gate closed opens no LinkedIn page and asks no budget', async () => {
  const gated = 'chrome_in_schedule: "yes"\nlinkedin_searches:\n  - data intern\n';
  for (const [config, probe, read] of [['linkedin_searches:\n  - data intern\n', { result: 'pass' }, false], [gated, null, false], [gated, { result: 'pass' }, true]]) {
    const r = makeRoot({ config });
    try {
      r.write('portals.yml', 'tracked_companies: []\n');
      r.write('data/pipeline.md', pipelineText());
      const calls = [];
      const runner = (cmd, args = []) => {
        const script = basename(String(args[0] ?? ''));
        calls.push(script);
        if (script === 'budget.mjs') return '';
        throw new Error(`unexpected child process: ${script}`);
      };
      const readPage = async () => (calls.push('readPage'), { ok: false, reason: 'timeout' });
      const res = await freshScan({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: TODAY, linkedinSearch: { keywords: 'data intern', windowS: 604800 }, deps: { runner, probe, readPage, sleep: async () => {}, fetchFn: async () => { throw new Error('no fetch'); } } });
      if (read) assert.ok(calls.includes('readPage'), `${config}: ${calls.join(', ')}`);
      else {
        assert.deepEqual(calls.filter((c) => c === 'readPage' || c === 'budget.mjs'), [], calls.join(', '));
        assert.ok(res.notes.includes('fresh scan: LinkedIn search "data intern" skipped: scheduled reads off; run my browser queue'), res.notes.join('\n'));
      }
    } finally {
      r.cleanup();
    }
  }
});

test('scheduled: with config/student.yml unreadable the hourly entry says the weekly sweep only proposes boards', async () => {
  const r = makeRoot({ config: 'timezone: [unclosed\n' });
  try {
    const out = [];
    await freshRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], dataDir: r.data, runner: () => '', out: (l) => out.push(String(l)), sweep: () => 4242 });
    const line = out.find((l) => l.startsWith('scheduled: weekly ATS sweep started'));
    assert.match(line, /only proposes boards/);
    assert.doesNotMatch(line, /go into portals\.yml/);
  } finally {
    r.cleanup();
  }
});

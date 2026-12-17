// rank-queue's fast lane: the eligible rows posted in the last 24 hours go first with lane fast24 inside the daily cap,
// the normal ranking fills the rest, held 24-hour rows are reported with their reason, and the 'LinkedIn last 24h' digest
// block lists picks, hand-apply Easy Apply cards and held rows. With the lane off, or with card notes on LinkedIn rows,
// the normal ranking is unchanged. Fixture pipeline, tracker and config; the clock is pinned. Fake companies only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadStudentConfig } from '../../lib/config.mjs';
import { parsePipeline } from '../../lib/pipeline-md.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { fastLaneSettings } from '../../lib/shared/fast-lane.mjs';
import { fastLaneReport } from '../../lib/fast-lane-report.mjs';
import { rankQueue } from '../../scripts/rank-queue.mjs';
import { line, makeRoot, pipelineText } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-16';
const NOW = new Date('2026-12-16T18:00:00Z');
const ago = (h) => new Date(NOW.getTime() - h * 3600000).toISOString();
const GH = (n) => `https://boards.greenhouse.io/co${n}/jobs/${n}`;
const LI = (id) => `https://www.linkedin.com/jobs/view/${id}/`;
const TRACKER_HEAD = ['# Applications Tracker', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|------|---------|------|-------|--------|-----|--------|-------|'];
const tracker = (rows) => [...TRACKER_HEAD, ...rows.map(([n, company, status]) => `| ${n} | 2026-12-01 | ${company} | Data Intern | 4.0/5 | ${status} | ❌ | - | |`), ''].join('\n');

async function ranked({ config = 'daily_target: 10\n', pending, applications = '', n = 10, lane = true }) {
  const r = makeRoot({ config });
  try {
    const cfg = await loadStudentConfig({ root: r.root });
    const pipeline = pipelineText({ pending });
    const res = rankQueue({ doc: parsePipeline(pipeline), config: cfg, today: TODAY, n, applicationsText: applications, fastLane: lane ? fastLaneSettings(cfg.fast_lane) : null, now: NOW });
    return { res, cfg, pipeline };
  } finally {
    r.cleanup();
  }
}

const BASE = [
  line(GH(1), 'Alpha Co', 'Data Intern 1', 'Remote', `triage=4.2; posted_at=${ago(3)}`),
  line(GH(2), 'Beta Co', 'Data Intern 2', 'Remote', `triage=3.8; posted_at=${ago(1)}`),
  line(LI(4434210024), 'Gamma Co', 'Data Intern 3', 'Remote', `triage=4.0; posted_at=${ago(2)}; easy_apply=1`),
  line(GH(4), 'Delta Co', 'Data Intern 4', 'Remote', 'triage=3.9'),
  line(GH(5), 'Epsilon Co', 'Data Intern 5', 'Remote', `triage=3.5; posted_at=${ago(30)}`),
];

// M-002-S3
test('M-002-S3 normal: eligible 24-hour rows come first with lane fast24 and a posted-ago why, then the normal picks inside the daily cap', async () => {
  const { res } = await ranked({ pending: BASE, n: 4 });
  assert.equal(res.picks.length, 4, 'inside the daily cap');
  assert.deepEqual(res.picks.slice(0, 2).map((p) => [p.url, p.lane]), [[GH(1), 'fast24'], [GH(2), 'fast24']]);
  assert.match(res.picks[0].why, /^posted 3h ago \(last 24h\)/);
  assert.match(res.picks[1].why, /^posted 1h ago \(last 24h\)/);
  assert.ok(res.picks.slice(2).every((p) => p.lane === undefined), 'the normal picks carry no lane');
  assert.deepEqual(res.picks.slice(2).map((p) => p.url), [GH(4), GH(5)]);
  assert.deepEqual(res.fastLane.picks.map((p) => p.url), [GH(1), GH(2)]);
});

// M-002-S4
test('M-002-S4 normal: --fast-lane-digest appends a LinkedIn last 24h block naming picks and the hand-apply Easy Apply card, which is not also held', async () => {
  const r = makeRoot({ config: 'daily_target: 10\n' });
  try {
    const cfg = await loadStudentConfig({ root: r.root });
    const pipeline = pipelineText({ pending: BASE });
    const res = rankQueue({ doc: parsePipeline(pipeline), config: cfg, today: TODAY, n: 10, fastLane: fastLaneSettings(cfg.fast_lane), now: NOW });
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    const fetchFn = async () => { throw new Error('no push expected'); };
    const out = await fastLaneReport({ paths, today: TODAY, now: NOW, result: res, pipelineText: pipeline, config: cfg, deps: { fetchFn } });
    assert.equal(out.written, true);
    const text = r.read(`data/digest/fresh-${TODAY}.md`);
    assert.match(text, /LinkedIn last 24h:/);
    assert.match(text, /Alpha Co \| Data Intern 1 \| posted 3h ago/);
    assert.match(text, /Beta Co \| Data Intern 2 \| posted 1h ago/);
    assert.match(text, /apply by hand on LinkedIn \(not confirmed at the employer\): Gamma Co \| Data Intern 3/);
    assert.doesNotMatch(text, /held: Gamma Co \| Data Intern 3/, 'a card on the hand list is not also listed as held');
    const again = await fastLaneReport({ paths, today: TODAY, now: NOW, result: res, pipelineText: pipeline, config: cfg, deps: { fetchFn } });
    assert.equal(again.written, false, 'the same block is not written twice in a day');
    assert.equal(r.read(`data/digest/fresh-${TODAY}.md`).split('LinkedIn last 24h:').length, 2);
  } finally {
    r.cleanup();
  }
});

// M-002-S9
test('M-002-S9 edge: with the lane off the output equals the output with no fast_lane block, and LinkedIn card notes change no normal pick', async () => {
  const off = await ranked({ config: 'daily_target: 10\nfast_lane:\n  enabled: off\n', pending: BASE });
  const none = await ranked({ pending: BASE, lane: false });
  assert.deepEqual(off.res, none.res);
  assert.equal(off.res.fastLane, undefined);

  const bare = [
    line(LI(4100000001), 'Alpha Co', 'Data Intern 1', 'Remote', 'triage=4.2'),
    line(LI(4100000002), 'Beta Co', 'Data Intern 2', 'Remote', 'triage=3.6'),
    line(GH(3), 'Gamma Co', 'Data Intern 3', 'Remote', 'triage=3.9'),
  ];
  const noted = [
    line(LI(4100000001), 'Alpha Co', 'Data Intern 1', 'Remote', `triage=4.2; posted_at=${ago(2)}; easy_apply=1`),
    line(LI(4100000002), 'Beta Co', 'Data Intern 2', 'Remote', `triage=3.6; posted_at=${ago(20)}`),
    line(GH(3), 'Gamma Co', 'Data Intern 3', 'Remote', 'triage=3.9'),
  ];
  const view = (res) => res.picks.map((p) => [p.url, p.score, p.likelihood, p.lane ?? null]);
  for (const lane of [false, true]) {
    const a = await ranked({ pending: bare, lane });
    const b = await ranked({ pending: noted, lane });
    assert.deepEqual(view(b.res), view(a.res), `lane ${lane}: same order and scores`);
  }
});

// M-002-S12
test('M-002-S12 error: LinkedIn-hosted, ANOMALY, in-process and third-of-a-company 24-hour rows stay out of the fast picks', async () => {
  const pending = [
    line(LI(4434210024), 'Gamma Co', 'Data Intern 3', 'Remote', `triage=4.4; posted_at=${ago(2)}`),
    line(GH(11), 'Anomaly Co', 'Data Intern 11', 'Remote', `triage=4.3; posted_at=${ago(2)}; reason=ANOMALY posting addressed the AI`),
    line(GH(12), 'Zeta Co', 'Data Intern 12', 'Remote', `triage=4.3; posted_at=${ago(2)}`),
    line(GH(13), 'Alpha Co', 'Data Intern 13', 'Remote', `triage=4.2; posted_at=${ago(3)}`),
    line(GH(14), 'Alpha Co', 'Data Intern 14', 'Remote', `triage=4.1; posted_at=${ago(4)}`),
    line(GH(15), 'Alpha Co', 'Data Intern 15', 'Remote', `triage=4.0; posted_at=${ago(5)}`),
  ];
  const { res } = await ranked({ pending, applications: tracker([[1, 'Zeta Co', 'Interview']]) });
  const fast = res.picks.filter((p) => p.lane === 'fast24').map((p) => p.url);
  assert.deepEqual(fast, [GH(13), GH(14)]);
  const held = Object.fromEntries(res.fastLane.held.map((h) => [h.url, h.reason]));
  assert.equal(held[LI(4434210024)], 'not-at-employer');
  assert.equal(held[GH(11)], 'anomaly');
  assert.equal(held[GH(12)], 'company in process');
  assert.equal(held[GH(15)], 'company cap reached');
  assert.ok(!res.picks.some((p) => [GH(11), GH(12), GH(15)].includes(p.url)), 'held rows are not picked anywhere');
});

test('M-002-S12 error: with per_day 3 and a cap of 10, the 7 normal picks come from the 9 cap-reached rows and the 2.9 row by normal score, untagged', async () => {
  const names = 'Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu'.split(' ');
  const rows = names.map((c, i) => line(GH(i + 1), `${c} Co`, `Data Intern ${i + 1}`, 'Remote', `triage=${i === 12 ? '2.2' : (4.4 - i * 0.1).toFixed(1)}; posted_at=${ago(1 + i)}`));
  const config = 'daily_target: 10\nfast_lane:\n  per_day: 3\n';
  const { res } = await ranked({ config, pending: rows });
  assert.equal(res.picks.length, 10);
  assert.deepEqual(res.picks.slice(0, 3).map((p) => p.lane), ['fast24', 'fast24', 'fast24']);
  const reasons = res.fastLane.held.map((h) => h.reason);
  assert.equal(reasons.filter((x) => x === 'cap reached').length, 9);
  assert.deepEqual(res.fastLane.held.filter((h) => h.reason === 'below-floor').map((h) => [h.url, h.likelihood]), [[GH(13), 2.9]]);
  const normal = res.picks.slice(3);
  assert.ok(normal.every((p) => p.lane === undefined), 'no normal pick carries lane fast24');
  const rest = rows.slice(3);
  const expected = await ranked({ config: 'daily_target: 10\n', pending: rest, n: 7, lane: false });
  assert.deepEqual(normal.map((p) => [p.url, p.score]), expected.res.picks.map((p) => [p.url, p.score]));
});

// Assumed CLI: node scripts/rank-queue.mjs --json --root R --data-dir D --today T [--n N]. Output is a JSON array
// (or an object with rows) of rows with url, best first. Config rank.weights keys: triage (multiplies the triage
// score) and marquee (added when the company is in rank.marquee). data/contacts.tsv columns: date, company, name,
// stage (connect | referral-ask). Posting age comes from a posted~<N>d token. Connections.csv is optional.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRoot, runScript, line, pipelineText, jobUrl, TODAY } from '../helpers/script-harness.mjs';
import { shiftDate } from '../helpers/budget-harness.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { parsePipeline } from '../../lib/pipeline-md.mjs';
import { rankQueue } from '../../scripts/rank-queue.mjs';

const CONFIG = 'daily_target: 10\nscore_floor: 3.0\nrank:\n  weights:\n    triage: 1\n    marquee: 5\n  marquee:\n    - Marquee Co\n';
const row = (n, company, score, extra = '') => line(jobUrl(n), company, `Intern ${n}`, 'Remote', `triage=${score}${extra ? `; ${extra}` : ''}`);
const contact = (date, company, stage) => ({ date, company, name: 'Pat Example', stage });
const CONTACT_HEADER = ['date', 'company', 'name', 'stage'];

function setup(pending, contacts = []) {
  const r = makeRoot({ config: CONFIG });
  r.write('data/pipeline.md', pipelineText({ pending }));
  if (contacts.length) r.write('data/contacts.tsv', serializeTsv(CONTACT_HEADER, contacts));
  return r;
}
const rank = (r, extra = []) => {
  const out = runScript('rank-queue', ['--json', ...extra], r);
  assert.equal(out.code, 0, out.stderr);
  const v = JSON.parse(out.stdout);
  return (Array.isArray(v) ? v : v.rows).map((x) => x.url);
};

// M-004-S11
// Rework phase 2: no score floor, so the 3.2 row ranks last instead of being cut.
test('M-004-S11 orders by configured weights, at most 2 per company, no score floor', () => {
  const r = setup([
    row(1, 'Alpha Co', '4.9'),
    row(2, 'Alpha Co', '4.8'),
    row(3, 'Alpha Co', '4.7'),
    row(4, 'Beta Co', '4.0'),
    row(5, 'Marquee Co', '3.6'),
    row(6, 'Delta Co', '3.2'),
  ]);
  try {
    assert.deepEqual(rank(r), [jobUrl(5), jobUrl(1), jobUrl(2), jobUrl(4), jobUrl(6)]);
  } finally {
    r.cleanup();
  }
});

// M-004-S11
test('M-004-S11 ties break by url and --n caps the list', () => {
  const r = setup([row(12, 'Beta Co', '4.0'), row(11, 'Gamma Co', '4.0'), row(13, 'Delta Co', '4.0')]);
  try {
    assert.deepEqual(rank(r), [jobUrl(11), jobUrl(12), jobUrl(13)]);
    assert.deepEqual(rank(r, ['--n', '2']), [jobUrl(11), jobUrl(12)]);
  } finally {
    r.cleanup();
  }
});

// M-004-S12
// Phase 4 (owner decision in the plan, "Apply now or wait"): a connection request holds the company for at most three
// days, and a posting a week old with no warm contact is applied to now. This used to be five days and 14 days.
test('M-002-S10 M-004-S12 a connect under 3 days old holds the company unless the posting is a week old', () => {
  const r = setup(
    [
      row(1, 'Hold Co', '4.5', 'posted~3d'),
      row(2, 'Late Co', '4.4', 'posted~7d'),
      row(3, 'Free Co', '4.0', 'posted~3d'),
      row(4, 'Aged Co', '4.2', 'posted~3d'),
      row(5, 'Ask Co', '4.6', 'posted~3d'),
    ],
    [
      contact('2026-10-25', 'Hold Co', 'connect'),
      contact('2026-10-26', 'Late Co', 'connect'),
      contact('2026-10-24', 'Aged Co', 'connect'),
      contact('2026-10-26', 'Ask Co', 'referral-ask'),
    ],
  );
  try {
    // PD-003 freshness (0.25): the 3-day-old Aged Co posting (freshness 5) now ranks above the 7-day-old Late Co (4.5).
    assert.deepEqual(rank(r), [jobUrl(4), jobUrl(2), jobUrl(3)]);
  } finally {
    r.cleanup();
  }
});

// M-004-S11
test('M-004-S11 rank-queue is read-only', () => {
  const r = setup([row(1, 'Alpha Co', '4.9')]);
  try {
    const before = r.read('data/pipeline.md');
    rank(r);
    assert.equal(r.read('data/pipeline.md'), before);
    assert.deepEqual(r.list('data'), ['pipeline.md']);
  } finally {
    r.cleanup();
  }
});

// M-002-S7: the row score is the interview likelihood (the triage fit plus freshness, network and history at rank
// time); pay and location only break ties; job_prefs.soft reaches the shared ranker.
const rankIn = (pending, config, extra = {}) => rankQueue({ doc: parsePipeline(pipelineText({ pending })), config: { daily_target: 10, ...config }, today: TODAY, ...extra });
const picked = (res) => res.picks.map((p) => p.url);

test('M-002-S7 normal: a fresh posting outranks a higher fit that is reposted, and the score is the likelihood', () => {
  const res = rankIn([row(1, 'Alpha Co', '4.4', 'reposts=3'), row(2, 'Beta Co', '4.0', `posted=${shiftDate(TODAY, -1)}`), row(3, 'Gamma Co', '4.2')], {});
  assert.deepEqual(picked(res), [jobUrl(2), jobUrl(3), jobUrl(1)]);
  const byUrl = new Map(res.picks.map((p) => [p.url, p]));
  // PD-003 weights: fit 0.50, early 0.15 (an "Intern" title scores 5), freshness 0.25; network 0, history unknown.
  // fit 4.0 with freshness 5 (posted a day ago): (0.5 x 4 + 0.15 x 5 + 0.25 x 5) / 0.9 = 4.4
  assert.equal(byUrl.get(jobUrl(2)).likelihood, 4.4);
  assert.equal(byUrl.get(jobUrl(2)).score, 4.4);
  assert.equal(byUrl.get(jobUrl(2)).triage, 4, 'triage stays the 0-5 fit');
  // No posted date and no reposts: freshness 3, (0.5 x 4.2 + 0.15 x 5 + 0.25 x 3) / 0.9 = 4.0
  assert.equal(byUrl.get(jobUrl(3)).likelihood, 4);
  // Three reposts (-1.5) and a likely ghost (-1) from an undated 3: freshness 0.5, (0.5 x 4.4 + 0.15 x 5 + 0.25 x 0.5) / 0.9 = 3.4
  assert.equal(byUrl.get(jobUrl(1)).likelihood, 3.4);
});

test('M-002-S7 normal: pay and location only break ties between equal likelihoods', () => {
  const jd = { [jobUrl(1)]: 'Pay: $18 - $20 per hour.', [jobUrl(2)]: 'Pay: $30 - $34 per hour.' };
  const config = { job_prefs: { target_hourly: 25 }, locations: ['Austin, TX'] };
  const tied = [line(jobUrl(1), 'Alpha Co', 'Intern 1', 'Austin, TX', 'triage=4.0'), line(jobUrl(2), 'Beta Co', 'Intern 2', 'Austin, TX', 'triage=4.0')];
  assert.deepEqual(picked(rankIn(tied, config, { jdText: (u) => jd[u] ?? '' })), [jobUrl(2), jobUrl(1)], 'better pay first at equal likelihood');
  const place = [line(jobUrl(3), 'Alpha Co', 'Intern 3', 'Boston, MA', 'triage=4.0'), line(jobUrl(4), 'Beta Co', 'Intern 4', 'Austin, TX', 'triage=4.0')];
  assert.deepEqual(picked(rankIn(place, config)), [jobUrl(4), jobUrl(3)], 'a listed location first at equal likelihood');
  const higher = [line(jobUrl(5), 'Alpha Co', 'Intern 5', 'Austin, TX', 'triage=3.9'), line(jobUrl(6), 'Beta Co', 'Intern 6', 'Boston, MA', 'triage=4.0')];
  const res = rankIn(higher, config, { jdText: (u) => (u === jobUrl(5) ? 'Pay: $40 per hour.' : '') });
  assert.deepEqual(picked(res), [jobUrl(6), jobUrl(5)], 'pay and location never lift a lower likelihood');
  assert.deepEqual(res.picks.map((p) => p.score), [3.9, 3.8]);
});

test('M-002-S7 normal: job_prefs.soft reaches the shared ranker', () => {
  const pending = [row(1, 'Alpha Co', '4.0'), line(jobUrl(2), 'Beta Co', 'Data Intern', 'Remote', 'triage=3.9')];
  assert.deepEqual(picked(rankIn(pending, {})), [jobUrl(1), jobUrl(2)]);
  const res = rankIn(pending, { job_prefs: { soft: [{ match: 'data', weight: 0.3, label: 'data roles' }] } });
  assert.deepEqual(picked(res), [jobUrl(2), jobUrl(1)]);
  assert.match(res.picks[0].why, /prefers data roles/);
});

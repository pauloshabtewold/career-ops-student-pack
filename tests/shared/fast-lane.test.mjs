// lib/shared/fast-lane.mjs: LinkedIn card age / Easy Apply / Reposted lines, the 24-hour eligibility with its reasons,
// band-then-age selection under the per-day and daily caps, the push pick and the once-a-day catch-up state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FAST_LANE_DEFAULTS, ageHours, band, cardSignals, catchUpDue, eligibility, fastLaneSettings, markCatchUp,
  postedAtIso, pushPicks, selectFastLane, unchecked, whyFast,
} from '../../lib/shared/fast-lane.mjs';

const NOW = new Date('2026-12-16T18:00:00Z');
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3600000).toISOString();
const row = (over = {}) => ({ url: `https://boards.greenhouse.io/acme/jobs/${over.id ?? 1}`, triage: 3.5, anomaly: false, fitUnknown: false, aggregator: false, reposted: false, postedAt: hoursAgo(2), likelihood: 3.5, ...over });
const SETTINGS = fastLaneSettings();

// M-001-S1
test('M-001-S1 normal: cardSignals reads minutes, hours and the Easy Apply and Promoted lines', () => {
  assert.deepEqual(cardSignals(['Acme', 'Remote', '18 minutes ago', 'Easy Apply']), { ageMinutes: 18, reposted: false, easyApply: true, promoted: false });
  assert.deepEqual(cardSignals(['Promoted', '3 hours ago']), { ageMinutes: 180, reposted: false, easyApply: false, promoted: true });
  assert.equal(cardSignals(['2 days ago', '5 hours ago']).ageMinutes, 2880, 'the first age line wins');
  assert.equal(postedAtIso(18, new Date('2026-12-16T18:00:30Z')), '2026-12-16T17:42:00.000Z');
  assert.equal(ageHours(hoursAgo(3), NOW), 3);
});

// M-001-S2
test('M-001-S2 normal: selectFastLane orders by likelihood band, then age, then likelihood', () => {
  const strongOld = row({ id: 1, likelihood: 3.6, postedAt: hoursAgo(20) });
  const midNew = row({ id: 2, likelihood: 3.4, postedAt: hoursAgo(1) });
  const midOld = row({ id: 3, likelihood: 3.4, postedAt: hoursAgo(9) });
  const { picks, held } = selectFastLane([midOld, midNew, strongOld], { now: NOW, settings: SETTINGS, cap: 10 });
  assert.deepEqual(picks.map((p) => p.url), [strongOld.url, midNew.url, midOld.url]);
  assert.equal(picks[1].ageHours, 1);
  assert.deepEqual(held, []);
  assert.equal(band(3.4), 3.0);
  assert.equal(band(3.6), 3.5);
  assert.equal(whyFast(3.7), 'posted 3h ago (last 24h)');
  assert.equal(whyFast(0.5), 'posted 30m ago (last 24h)');
});

// M-001-S3
test('M-001-S3 edge: Reposted, Just now, a week, and lines with no age', () => {
  assert.deepEqual(cardSignals(['Reposted 2 hours ago']), { ageMinutes: null, reposted: true, easyApply: false, promoted: false });
  assert.equal(cardSignals(['Just now']).ageMinutes, 0);
  assert.equal(cardSignals(['1 week ago']).ageMinutes, 10080);
  assert.equal(cardSignals(['Austin, TX · 3 hours ago']).ageMinutes, 180);
  assert.deepEqual(cardSignals(['Milpitas, CA · Reposted 17 minutes ago']), { ageMinutes: null, reposted: true, easyApply: false, promoted: false });
  assert.equal(cardSignals(['Acme', 'Viewed', 'Medical benefit']).ageMinutes, null);
  assert.equal(cardSignals(undefined).ageMinutes, null);
  assert.equal(postedAtIso(null, NOW), null);
  assert.equal(ageHours('not a date', NOW), null);
  assert.equal(ageHours('2026-12-17T00:00:00Z', NOW), 0, 'a stamp in the future reads 0');
});

// M-001-S4
test('M-001-S4 edge: the 24 h, floor and push boundaries', () => {
  assert.equal(eligibility(row({ postedAt: hoursAgo(24) }), { now: NOW, settings: SETTINGS }).ok, true);
  assert.equal(eligibility(row({ postedAt: hoursAgo(24 + 1 / 60) }), { now: NOW, settings: SETTINGS }).reason, 'not-24h');
  assert.equal(eligibility(row({ likelihood: 3.0 }), { now: NOW, settings: SETTINGS }).ok, true);
  assert.equal(eligibility(row({ likelihood: 2.95 }), { now: NOW, settings: SETTINGS }).reason, 'below-floor');
  const picks = [
    { url: 'a', likelihood: 4.0, ageHours: 1 + 59 / 60 },
    { url: 'b', likelihood: 3.95, ageHours: 1 },
    { url: 'c', likelihood: 4.5, ageHours: 2 },
  ];
  assert.deepEqual(pushPicks(picks, SETTINGS).map((p) => p.url), ['a']);
});

// M-001-S5
test('M-001-S5 edge: picks stop at min(per day, cap) and the rest are held cap reached; settings clamp and read on/off', () => {
  const rows = Array.from({ length: 6 }, (_, i) => row({ id: i + 1, postedAt: hoursAgo(i + 1) }));
  const { picks, held } = selectFastLane(rows, { now: NOW, settings: { ...SETTINGS, perDay: 4 }, cap: 3 });
  assert.equal(picks.length, 3);
  assert.deepEqual(held.map((h) => h.reason), ['cap reached', 'cap reached', 'cap reached']);
  assert.equal(fastLaneSettings({ per_day: 25 }).perDay, 10);
  assert.equal(fastLaneSettings({ per_day: -3 }).perDay, 0);
  assert.equal(fastLaneSettings({ min_score: 9 }).minScore, 5);
  assert.equal(fastLaneSettings({ enabled: 'off' }).enabled, false);
  assert.equal(fastLaneSettings({ enabled: false }).enabled, false);
  assert.equal(fastLaneSettings({ enabled: 'on' }).enabled, true);
  assert.equal(fastLaneSettings({ enabled: true }).enabled, true);
  const defaults = fastLaneSettings(undefined);
  for (const [key, value] of Object.entries({ enabled: true, windowHours: 24, minScore: 3, perDay: 10, pushMinScore: 4, pushMaxAgeHours: 2 })) assert.equal(defaults[key], value, key);
  assert.ok(Object.isFrozen(FAST_LANE_DEFAULTS));
});

// M-001-S6
test('M-001-S6 error: eligibility names the first failing reason and never throws on missing fields', () => {
  const cases = [
    [{ triage: null }, 'not-pass'],
    [{ triage: 'FAIL' }, 'not-pass'],
    [{ anomaly: true }, 'anomaly'],
    [{ fitUnknown: true }, 'fit-unknown'],
    [{ reposted: true }, 'reposted'],
    [{ postedAt: '' }, 'no-age'],
    [{ aggregator: true }, 'not-at-employer'],
    [{ likelihood: 2.9 }, 'below-floor'],
  ];
  for (const [over, reason] of cases) assert.equal(eligibility(row(over), { now: NOW, settings: SETTINGS }).reason, reason, JSON.stringify(over));
  assert.equal(eligibility(undefined, { now: NOW }).reason, 'not-pass');
  assert.equal(eligibility({}, { now: NOW }).reason, 'not-pass');
  const { picks, held } = selectFastLane([row({ id: 1, aggregator: true }), row({ id: 2, postedAt: hoursAgo(30) }), row({ id: 3, postedAt: null })], { now: NOW, settings: SETTINGS });
  assert.deepEqual(picks, []);
  assert.deepEqual(held.map((h) => h.reason), ['not-at-employer'], 'rows older than a day or with no age are not listed');
});

// M-001-S7
test('M-001-S7 error: catch-up state resets on a new day, keeps one entry per key and reads a malformed state as empty', () => {
  const searches = [{ key: 'a|x|1' }, { key: 'b|x|1' }, { key: 'c|x|1' }];
  assert.deepEqual(catchUpDue(searches, { day: '2026-12-15', done: ['a|x|1'] }, '2026-12-16'), searches);
  let state = markCatchUp(null, searches[0], '2026-12-16');
  state = markCatchUp(state, searches[0], '2026-12-16');
  assert.deepEqual(state, { day: '2026-12-16', done: ['a|x|1'] });
  assert.deepEqual(catchUpDue(searches, state, '2026-12-16').map((s) => s.key), ['b|x|1', 'c|x|1']);
  assert.deepEqual(markCatchUp(state, searches[1], '2026-12-17'), { day: '2026-12-17', done: ['b|x|1'] });
  for (const bad of [null, 'x', { day: 5 }, { day: '2026-12-16', done: 'a' }]) assert.deepEqual(catchUpDue(searches, bad, '2026-12-16'), searches);
});

// M-001-S8
test('M-001-S8 edge: "1 day ago" reads past 24 h and never enters the lane; a Promoted card with no age line has no posted_at', () => {
  assert.equal(cardSignals(['1 day ago']).ageMinutes, 1441);
  assert.equal(cardSignals(['Remote · 1 day ago', 'Easy Apply']).ageMinutes, 1441);
  assert.equal(cardSignals(['2 days ago']).ageMinutes, 2880);
  const pinned = new Date('2026-12-16T18:00:00Z');
  const dayOld = row({ postedAt: postedAtIso(cardSignals(['1 day ago']).ageMinutes, pinned) });
  assert.equal(eligibility(dayOld, { now: pinned, settings: SETTINGS }).reason, 'not-24h');
  const lane = selectFastLane([dayOld], { now: pinned, settings: SETTINGS });
  assert.deepEqual([lane.picks, lane.held], [[], []], 'out of the lane and not listed as held');
  const promoted = cardSignals(['Example Robotics', 'Austin, TX', 'Promoted', 'Easy Apply']);
  assert.deepEqual(promoted, { ageMinutes: null, reposted: false, easyApply: true, promoted: true });
  assert.equal(postedAtIso(promoted.ageMinutes, pinned), null);
  assert.deepEqual(['', ' ', undefined, 'x', 'X'].map(unchecked), [true, true, true, false, false]);
});

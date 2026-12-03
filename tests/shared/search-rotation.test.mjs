// lib/shared/search-rotation.mjs: rotation over 3 to 5 LinkedIn saved searches; the hourly budget stays in budget.mjs.
//
// Run:  node --test --test-concurrency=1 tests/shared/search-rotation.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SEARCHES, linkedinSearchUrl, markOk, markRead, normalizeSearches, pickSearch } from '../../lib/shared/search-rotation.mjs';

const five = normalizeSearches(['software engineer new grad', 'sdet', { keywords: 'qa automation', level: 2 }, 'backend engineer', 'test engineer'], { location: 'United States' });

test('P6 normal: the URL keeps the past-hour filter, the level and skipRedirect', () => {
  const url = linkedinSearchUrl({ keywords: 'qa automation', location: 'United States', level: 2 });
  assert.equal(url, 'https://www.linkedin.com/jobs/search/?keywords=qa%20automation&location=United%20States&f_E=2&f_TPR=r3600&sortBy=DD&skipRedirect=true');
  assert.match(linkedinSearchUrl({ keywords: 'x', level: 7 }), /f_E=1&/);
});

test('P6 normal: five searches across ten simulated hours are each read twice, in turn, one per hour', () => {
  let state = {};
  const order = [];
  for (let h = 0; h < 10; h++) {
    const pick = pickSearch(five, state);
    order.push(pick.index);
    state = markRead(state, pick.search, new Date(Date.UTC(2026, 11, 3, 8 + h)), five);
  }
  assert.deepEqual(order, [0, 1, 2, 3, 4, 0, 1, 2, 3, 4]);
});

test('P6 edge: duplicates are kept once, blanks dropped, at most MAX_SEARCHES kept; an added search is read next', () => {
  const list = normalizeSearches(['a', 'A', '', { keywords: '  ' }, 'b', 'c', 'd', 'e', 'f']);
  assert.equal(list.length, MAX_SEARCHES);
  assert.deepEqual(list.map((s) => s.keywords), ['a', 'b', 'c', 'd', 'e']);
  let state = {};
  for (const s of list.slice(0, 3)) state = markRead(state, s, '2026-12-03T08:00:00.000Z', list.slice(0, 3));
  assert.equal(pickSearch(list, state).search.keywords, 'd');
});

test('P6 error: no searches gives null, and the state drops searches no longer configured', () => {
  assert.equal(pickSearch([], {}), null);
  const state = markRead({ lastRead: { gone: '2026-01-01T00:00:00.000Z' } }, five[0], '2026-12-03T09:00:00.000Z', five);
  assert.deepEqual(Object.keys(state.lastRead), [five[0].key]);
});

// Review fix 1: a fixed past-hour window would leave each of N rotating searches blind for N-1 hours out of N.
test('P6 normal: each pick looks back to that search\'s last read, so five rotating searches together miss no hour', () => {
  let state = {};
  for (let h = 0; h < 15; h++) {
    const now = new Date(Date.UTC(2026, 11, 3, 8 + h, 7));
    const pick = pickSearch(five, state, now);
    const windowS = Number(new URL(pick.url).searchParams.get('f_TPR').slice(1));
    assert.equal(pick.windowS, windowS);
    const prev = state.lastRead?.[pick.search.key];
    if (prev) {
      assert.ok(now - windowS * 1000 <= Date.parse(prev), `hour ${h}: the window reaches back to the last read of "${pick.search.keywords}"`);
      assert.ok(windowS <= 5 * 3600 + 600, `hour ${h}: no wider than the gap plus the overlap`);
    } else {
      assert.equal(windowS, 5 * 3600, 'a search never read looks back one full rotation');
    }
    state = markOk(state, pick.search, now, five);
  }
});

test('P6 edge: the window never drops below an hour and is capped at a day', () => {
  const now = new Date('2026-12-03T12:00:00.000Z');
  const recent = markOk({}, five[0], '2026-12-03T11:59:00.000Z', five);
  assert.equal(pickSearch([five[0]], recent, now).windowS, 3600);
  const old = markOk({}, five[0], '2026-11-20T00:00:00.000Z', five);
  assert.equal(pickSearch([five[0]], old, now).windowS, 86400);
  assert.equal(pickSearch([five[0]], { lastRead: { [five[0].key]: 'garbage' } }, now).windowS, 3600, 'one search, unreadable time: one rotation is one hour');
  assert.match(linkedinSearchUrl({ keywords: 'x', windowS: 7200 }), /f_TPR=r7200&/);
  assert.match(linkedinSearchUrl({ keywords: 'x', windowS: 10 ** 9 }), /f_TPR=r86400&/);
});

// Re-review R1: a logged read whose page failed spends the hour and moves the turn, but the window must still reach back
// to the last read that worked, or the postings between that read and the failed one are never seen.
test('P6 error: a failed read moves the turn but not the window start, which stays at the last good read', () => {
  const one = [five[0]];
  let state = markOk(markRead({}, five[0], '2026-12-03T08:00:00.000Z', one), five[0], '2026-12-03T08:00:00.000Z', one);
  state = markRead(state, five[0], '2026-12-03T13:00:00.000Z', one);
  assert.equal(state.lastRead[five[0].key], '2026-12-03T13:00:00.000Z', 'the turn moves with the failed read');
  assert.equal(pickSearch(one, state, new Date('2026-12-03T18:00:00.000Z')).windowS, 10 * 3600 + 600);
  state = markOk(markRead(state, five[0], '2026-12-03T18:00:00.000Z', one), five[0], '2026-12-03T18:00:00.000Z', one);
  assert.equal(pickSearch(one, state, new Date('2026-12-03T19:00:00.000Z')).windowS, 3600 + 600);
  assert.equal(pickSearch(one, { lastRead: { [five[0].key]: '2026-12-03T17:00:00.000Z' } }, new Date('2026-12-03T19:00:00.000Z')).windowS, 2 * 3600 + 600,
    'a state saved before lastOk existed reads its lastRead as the last good read');
  const pruned = markRead({ lastRead: {}, lastOk: { gone: '2026-01-01T00:00:00.000Z' } }, five[0], '2026-12-03T09:00:00.000Z', five);
  assert.deepEqual(pruned.lastOk, {}, 'good-read times of searches no longer configured are dropped');
});

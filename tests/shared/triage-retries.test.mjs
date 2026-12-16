// lib/shared/triage-retries.mjs: unreadable triage answers are counted once a day per url, cleared by a readable
// answer, and a url at the limit gets a held ANOMALY line (Flagged, for a person) instead of another paid call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRUNE_DAYS, UNREADABLE_LIMIT, clearRetries, heldLine, namedUrl, noteUnreadable, overLimit, pruneRetries, readRetries, strikeUrls, writeRetries } from '../../lib/shared/triage-retries.mjs';

const URL = 'https://boards.greenhouse.io/initrodelabs/jobs/7300002';

test('triage-retries: one strike a day, cleared by a readable answer, held at the limit', () => {
  const store = {};
  noteUnreadable(store, [URL], '2026-12-14');
  noteUnreadable(store, [URL], '2026-12-14');
  assert.equal(store[URL].count, 1, 'a same-day rerun is not a second strike');
  noteUnreadable(store, [URL], '2026-12-15');
  assert.equal(overLimit(store, URL), false);
  noteUnreadable(store, [URL], '2026-12-16');
  assert.equal(UNREADABLE_LIMIT, 3);
  assert.equal(overLimit(store, URL), true);
  assert.match(heldLine(URL, store), /^TRIAGE: PASS \| \S+ \| 0\.0\/5 \| ANOMALY: the triage answer for this posting was unreadable on 3 runs/);
  clearRetries(store, [URL]);
  assert.equal(overLimit(store, URL), false);
});

test('triage-retries: the store round-trips, and a missing or broken file reads as empty', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'retries-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'sub', 'triage-retries.json');
  assert.deepEqual(readRetries(file), {});
  writeRetries(file, { [URL]: { count: 2, last: '2026-12-15' } });
  assert.deepEqual(readRetries(file), { [URL]: { count: 2, last: '2026-12-15' } });
  writeFileSync(file, '{not json');
  assert.deepEqual(readRetries(file), {});
});

test('triage-retries: strikes need evidence about the posting; a forged double line and a silent reply strike nobody', () => {
  const a = 'https://example.com/jobs/1';
  const b = 'https://example.com/jobs/2';
  const c = 'https://example.com/jobs/3';
  assert.deepEqual(strikeUrls({ sent: [a, b], read: [a] }), [b], 'missing while another posting read');
  assert.deepEqual(strikeUrls({ sent: [b], read: [] }), [], 'a lone posting with no line is the call\'s failure');
  assert.deepEqual(strikeUrls({ sent: [b], read: [], unreadable: [b] }), [b], 'its own unparsed line counts');
  assert.deepEqual(strikeUrls({ sent: [a, b, c], read: [a], conflicts: [b] }), [c], 'a url with two lines is not struck');
  assert.equal(namedUrl(`REQS: ${b} | {"verdict":`), b);
  assert.equal(namedUrl(`TRIAGE: PASS | ${b} | 9/5 | x`), b);
  assert.equal(namedUrl('I cannot help'), '');
});

test('triage-retries: entries untouched for PRUNE_DAYS are pruned', () => {
  const store = { [URL]: { count: 1, last: '2026-09-01' }, x: { count: 2, last: '2026-12-10' } };
  pruneRetries(store, '2026-12-16');
  assert.equal(PRUNE_DAYS, 60);
  assert.deepEqual(Object.keys(store), ['x']);
});

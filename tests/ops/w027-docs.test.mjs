// W-027: the docs name the new keys, notes and scripts, apply-loop wires the reviewer and interview prep the cache.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDoc } from '../helpers/doc-contract.mjs';

test('W-027-D1 usage.md documents closes=, reviewer, research_cache_days and the cache commands', () => {
  const usage = readDoc('docs/usage.md');
  for (const needle of ['closes=YYYY-MM-DD', 'closes in N days', '`reviewer`', '`research_cache_days`', 'review-app.mjs prompt', 'research-cache.mjs get', 'usage-cost.md#what-one-review-costs']) assert.ok(usage.includes(needle), needle);
});

test('W-027-D2 apply-loop wires the review for every planned application and closes=; interview prep holds the cache check', () => {
  const loop = readDoc('modes/apply-loop.md');
  assert.match(loop, /every planned application.*`modes\/review\.md`.*before the batch is shown/);
  assert.doesNotMatch(loop, /`reviewer` is `on`/);
  assert.doesNotMatch(loop, /reviewer: off/);
  assert.doesNotMatch(loop, /4\.0 and up/);
  // RES-07: letters and answers are written by code from the posting, so no row of the loop researches the company;
  // the cache check and the re-verify rule moved to interview prep in inbox.md.
  assert.doesNotMatch(loop, /research-cache\.mjs/);
  const inbox = readDoc('modes/inbox.md');
  assert.match(inbox, /research-cache\.mjs get "<company>"/);
  assert.match(inbox, /re-verify every claim you reuse/);
  assert.match(loop, /closes=YYYY-MM-DD/);
});

test('W-027-D3 the AGENTS.student.md mode table lists review.md and usage-cost.md has the review cost section', () => {
  assert.match(readDoc('AGENTS.student.md'), /\| `modes\/review\.md` \|/);
  const cost = readDoc('docs/usage-cost.md');
  assert.match(cost, /## What one review costs/);
  assert.match(cost, /runs for every planned application/);
  assert.match(cost, /measured/);
});

test('W-027-D4 review.md restricts the reviewer to four inputs and keeps the fact gate', () => {
  const doc = readDoc('modes/review.md');
  assert.match(doc, /Only these four things/);
  assert.match(doc, /fact gate in `modes\/apply-loop\.md` still rules/);
  assert.match(doc, /review-app\.mjs run/);
});

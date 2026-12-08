// lib/shared/health-line.mjs: the one-line daily health report, read back from the day's digest (both layouts) plus
// usage against the usage cap.
//
// Run:  node --test --test-concurrency=1 tests/shared/health-line.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digestHealth, healthLine, usageText } from '../../lib/shared/health-line.mjs';
import { DEFAULT_CAP } from '../../lib/shared/usage-cap.mjs';

const usage = (calls, tokens) => ({ date: '2026-12-03', calls, tokens, callShare: calls / 180, tokenShare: tokens / 2400000, cap: DEFAULT_CAP, ping: calls / 180 >= 0.8, stop: calls >= 180 });
const PERSONAL = ['## v2 (2026-12-03)', '', '- applied since the last digest: 3', '- replies to answer: 1', '- missed runs: none', '- waiting for Chrome: none', '- estimated tokens: not estimated yet', ''].join('\n');
const PACK = ['# Student daily run 2026-12-03', '', '## Steps', '- scan: ok', '', '## Failures', '- none', '', '## Today', '- applied: 2', '- replies to answer: 0', ''].join('\n');

test('a clean personal digest is OK and carries usage against the cap on one line', () => {
  const line = healthLine({ date: '2026-12-03', digestText: PERSONAL, usage: usage(42, 510000) });
  assert.equal(line, 'health 2026-12-03: OK | applied 3 | replies 1 | failed steps 0 | missed runs none | blocked 0 | Chrome waiting none | usage 42/180 calls (23%), 0.51M/2.40M tokens (21%)');
  assert.ok(!line.includes('\n'));
});

test('a clean pack digest is OK (absent missed/Chrome lines mean none there)', () => {
  assert.match(healthLine({ date: '2026-12-03', digestText: PACK, usage: usage(10, 1000) }), /^health 2026-12-03: OK \| applied 2 \| replies 0 \| failed steps 0 \| missed runs none/);
});

test('failed steps or the usage net make FAIL; blocked, the ping or a missing label make WARN; no digest is FAIL', () => {
  const failed = PERSONAL.replace('- estimated', '- failed steps: scan (exit 1), merge (exit 2); the run went on with the rest\n- estimated');
  assert.equal(digestHealth(failed).failed, 2);
  assert.match(healthLine({ date: 'd', digestText: failed, usage: usage(1, 1) }), /: FAIL \|.*failed steps 2/);
  assert.match(healthLine({ date: 'd', digestText: PACK.replace('## Failures\n- none', '## Failures\n- scan\n- merge'), usage: usage(1, 1) }), /: FAIL .*failed steps 2/);
  assert.match(healthLine({ date: 'd', digestText: PERSONAL, usage: usage(180, 1) }), /: FAIL .*model calls stopped for today/);
  assert.match(healthLine({ date: 'd', digestText: PERSONAL, usage: usage(150, 1) }), /: WARN .*past the 80% ping/);
  assert.match(healthLine({ date: 'd', digestText: `blocked-on-user: sign in to LinkedIn\n${PERSONAL}`, usage: usage(1, 1) }), /: WARN .*blocked 1/);
  assert.match(healthLine({ date: 'd', digestText: PERSONAL.replace('- replies to answer: 1\n', ''), usage: usage(1, 1) }), /: WARN .*replies missing.*digest lacks: replies/);
  assert.match(healthLine({ date: 'd', digestText: '', usage: usage(1, 1) }), /^health d: FAIL \| no digest for d/);
  assert.equal(usageText(null), 'usage not read');
});

// M-001-S22 and M-001-S25: the optional '- expected run: HH:MM' label.
test('M-001-S22 a digest with "- expected run: 05:30" shows "expected run 05:30" after Chrome waiting and stays OK', () => {
  const digest = PERSONAL.replace('- estimated tokens', '- expected run: 05:30\n- estimated tokens');
  assert.equal(digestHealth(digest).expectedRun, '05:30');
  assert.equal(healthLine({ date: '2026-12-03', digestText: digest, usage: usage(42, 510000) }), 'health 2026-12-03: OK | applied 3 | replies 1 | failed steps 0 | missed runs none | blocked 0 | Chrome waiting none | expected run 05:30 | usage 42/180 calls (23%), 0.51M/2.40M tokens (21%)');
});

test('M-001-S25 a digest without the label gets no expected-run part, no digest lacks entry and keeps its OK, WARN or FAIL word', () => {
  for (const digest of [PERSONAL, PACK]) {
    const line = healthLine({ date: 'd', digestText: digest, usage: usage(1, 1) });
    assert.match(line, /^health d: OK \|/);
    assert.ok(!line.includes('expected run'), line);
    assert.ok(!line.includes('digest lacks'), line);
  }
  assert.equal(digestHealth(PACK).expectedRun, null);
  assert.match(healthLine({ date: 'd', digestText: PERSONAL.replace('- replies to answer: 1\n', ''), usage: usage(1, 1) }), /: WARN .*digest lacks: replies$/);
});

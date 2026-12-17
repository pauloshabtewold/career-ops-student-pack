// AGENTS.student.md: the pack block built from it stays under 8192 bytes, with the Browser row (Claude in Chrome through
// the browser queue), the modes/run.md row and the approval phrases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACK_BLOCK_LIMIT, packBlock } from '../../lib/agents-override.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

// M-002-S16-osdr
test('M-002-S16-osdr M-003-S10 the AGENTS.student.md pack block stays under 8192 bytes', () => {
  const text = readFileSync(join(PACK_ROOT, 'AGENTS.student.md'), 'utf8');
  assert.equal(PACK_BLOCK_LIMIT, 8192);
  const size = Buffer.byteLength(packBlock(text), 'utf8');
  assert.ok(size < 8192, `pack block is ${size} bytes`);
  const browser = text.split('\n').find((l) => /^\|\s*Browser\s*\|/.test(l));
  assert.ok(browser && browser.includes('Claude in Chrome') && browser.includes('browser-queue.mjs'), `Browser row names Claude in Chrome and browser-queue.mjs: ${browser}`);
  assert.ok(!browser.includes('chrome.mjs'), `Browser row names no chrome.mjs: ${browser}`);
  assert.match(text, /^\| `modes\/run\.md` \|/m);
  assert.doesNotMatch(text, /chrome\.mjs|automation Chrome|schedule-probe/);
  assert.match(text, /approve all/);
  assert.match(text, /all except/);
  assert.match(text, /^- Exit 4: wait until the printed time, then check again; waiting is not a refusal\.$/m, 'a budget wait is not a refusal');
});

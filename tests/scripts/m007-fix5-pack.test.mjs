// M-007 fix round 5, N5-4: the finish-yourself reply the digest offers is mapped in AGENTS.student.md, docs/commands.md
// and apply-loop.md. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ap from '../../scripts/autopilot.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const FINISH_REPLY = 'read my finish-yourself list';

// M-007-fix5-N5-4b
test('M-007-fix5-N5-4b the finish-yourself reply is mapped in AGENTS.student.md (under its cap), docs/commands.md and apply-loop.md', () => {
  assert.equal(ap.FINISH_REPLY, FINISH_REPLY, 'autopilot.mjs exports the reply its digest offers');
  const agents = readFileSync(join(PACK_ROOT, 'AGENTS.student.md'), 'utf8');
  const row = agents.split('\n').find((l) => l.includes('`modes/apply-loop.md`'));
  assert.ok(row && row.includes(`"${FINISH_REPLY}"`), row);
  assert.ok(Buffer.byteLength(agents, 'utf8') < 8192);
  assert.ok(readFileSync(join(PACK_ROOT, 'docs', 'commands.md'), 'utf8').includes(`"${FINISH_REPLY}"`));
  assert.match(readFileSync(join(PACK_ROOT, 'modes', 'apply-loop.md'), 'utf8'), new RegExp(`${FINISH_REPLY}[^\\n]*batch\\.mjs`));
});

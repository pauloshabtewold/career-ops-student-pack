// scripts/fill-plan.mjs factGate: each rewrite that passed the locked-fact check is read once more with lib/fact-gate.mjs
// against the cv with its bank bullets; a word the cv does not back fails the rewrite onto the same repair-then-restore
// path a locked-fact failure takes. A bullet's opening past-tense verb is not read as a name.
//
// Run:  node --test tests/scripts/fill-plan-fact-gate.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factGate } from '../../scripts/fill-plan.mjs';

const SOURCE = 'Wrote 40 SQL queries for the weekly robot fleet report';
const CV = `# Sam Example\n\n## Experience\n\n### Example Robotics\n\n- ${SOURCE}\n\n## Skills\n\nPython, SQL\n`;
const BANK = new Map([['b1', { id: 'b1', text: SOURCE }]]);
const gate = (rewrite) => factGate(new Map([['b1', rewrite]]), BANK, CV);

for (const [what, rewrite, token] of [
  ['an employer name in the first word', 'Globex adopted 40 SQL queries for the weekly robot fleet report', 'Globex'],
  ['a tool the cv never names, in a compound', 'Kubernetes-hosted 40 SQL queries for the weekly robot fleet report', 'Kubernetes-hosted'],
]) {
  test(`the fact gate fails ${what}, naming the token for the repair prompt`, () => {
    const { passed, failed } = gate(rewrite);
    assert.equal(passed.size, 0);
    assert.equal(failed.length, 1);
    assert.equal(failed[0].id, 'b1');
    assert.equal(failed[0].source, SOURCE);
    assert.equal(failed[0].attempt, rewrite);
    assert.deepEqual(failed[0].problems, [`fact-gate: "${token}" is not in cv.md`]);
  });
}

test('a rewrite that only swaps the opening verb passes the fact gate', () => {
  const rewrite = 'Authored 40 SQL queries for the weekly robot fleet report';
  const { passed, failed } = gate(rewrite);
  assert.deepEqual(failed, []);
  assert.equal(passed.get('b1'), rewrite);
});

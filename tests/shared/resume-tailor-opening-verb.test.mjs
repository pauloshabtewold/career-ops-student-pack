// The render's fact gate blocks a bullet whose opening verb its source bullet never uses. The tailoring prompt now asks
// to keep the opening verb, and checkRewrites reports a new one (verb-changed) so the tailoring repair call fixes it
// before the render. Synthetic bullets only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRewrites, repairPrompt, tailorPrompt } from '../../lib/shared/resume-tailor.mjs';

const BANK = new Map([
  ['b1', { text: 'Built a Python ETL pipeline that loads 2M rows a day into Postgres' }],
  ['b2', { text: 'Led the migration of billing jobs to Airflow' }],
  ['b3', { text: 'Wrote unit tests for the payments service' }],
]);

test('the tailoring prompt asks to keep each opening verb, not for strong new ones', () => {
  const prompt = tailorPrompt({ bullets: [{ id: 'b1', entry: 'Example Robotics', text: BANK.get('b1').text }], posting: 'Data intern' });
  assert.doesNotMatch(prompt, /strong opening verbs/);
  assert.match(prompt, /Keep each bullet's opening verb from its original wording/);
});

test('a rewrite that opens with a verb the source never uses fails as verb-changed', () => {
  const { passed, failed } = checkRewrites([{ id: 'b1', text: 'Engineered a Python ETL pipeline that loads 2M rows a day into Postgres' }], BANK);
  assert.equal(passed.size, 0);
  assert.deepEqual(failed[0].problems, [{ id: 'b1', kind: 'verb-changed', value: 'engineered' }]);
  const repair = repairPrompt({ failures: failed, posting: 'Data intern' });
  assert.match(repair, /verb-changed \(opens with "engineered", which the source bullet never uses; keep the source's opening verb\)/);
});

test('another tense of the source verb, a reorder that opens with a source verb, and a non-verb opener all pass', () => {
  const picks = [
    { id: 'b2', text: 'Leads the migration of billing jobs to Airflow' },
    { id: 'b3', text: 'Payments service: wrote unit tests for the service' },
    { id: 'b1', text: 'Python ETL pipeline that loads 2M rows a day into Postgres, built from scratch' },
  ];
  const { passed, failed } = checkRewrites(picks.slice(0, 2), BANK);
  assert.deepEqual(failed, []);
  assert.equal(passed.size, 2);
  // "Python" opens no verb: the check leaves it to the render gate, which only warns there.
  assert.ok(!checkRewrites([picks[2]], BANK).failed.some((f) => f.problems.some((p) => p.kind === 'verb-changed')));
});

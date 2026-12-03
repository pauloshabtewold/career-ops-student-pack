// SYNTHETIC FIXTURE data only.
// lib/shared/bank-suggest.mjs: after the user adds a bullet, AI suggestions that only reword banked facts go in active;
// any suggestion that adds a number, tool, name or scope word, or names an unknown entry, stays pending for an OK.
//
// Run:  node --test --test-concurrency=1 tests/shared/bank-suggest.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeBullets, bankFromCv, insertBankBullets } from '../../lib/shared/bullet-bank.mjs';
import { NEW_FACT, REWORD, classifySuggestion, storeSuggestions } from '../../lib/shared/bank-suggest.mjs';

const CV = ['# Riley Sample', '', '## Experience', '', '### Example Labs', '- Built a Python service that cut load time by 30%.', '- Wrote SQL reports for the support team.', ''].join('\n');
const bank = bankFromCv(CV);
const vocabulary = ['Python', 'SQL', 'Kubernetes'];

test('classifySuggestion: a reword of banked facts is REWORD; added number, tool, scope or entry is NEW_FACT', () => {
  assert.equal(classifySuggestion(bank, { entry: 'Example Labs', text: 'Cut load time 30% by building a Python service.' }, { vocabulary }).kind, REWORD);
  assert.equal(classifySuggestion(bank, { entry: 'Example Labs', text: 'Built a Python service that cut load time by 45%.' }, { vocabulary }).kind, NEW_FACT);
  assert.equal(classifySuggestion(bank, { entry: 'Example Labs', text: 'Deployed the Python service on Kubernetes.' }, { vocabulary }).kind, NEW_FACT);
  assert.equal(classifySuggestion(bank, { entry: 'Example Labs', text: 'Led the SQL reports for the support team.' }, { vocabulary }).kind, NEW_FACT);
  assert.equal(classifySuggestion(bank, { entry: 'Nowhere Inc', text: 'Wrote SQL reports.' }, { vocabulary }).problems[0].kind, 'entry-unknown');
  assert.equal(classifySuggestion(bank, { entry: 'Example Labs', text: 'Wrote SQL reports.', basis: 'a line the bank does not hold' }, { vocabulary }).kind, NEW_FACT);
});

test('storeSuggestions: rewords active as ai-approved auto reword (tailoring may use them), new facts pending', () => {
  const r = storeSuggestions(bank, [
    { entry: 'Example Labs', text: 'Produced SQL reports used by the support team.', basis: 'Wrote SQL reports for the support team.' },
    { entry: 'Example Labs', text: 'Wrote SQL reports for 12 support agents.' },
    { entry: 'Example Labs', text: 'Wrote SQL reports for the support team.' },
  ], { today: '2026-12-03', vocabulary });
  assert.equal(r.active.length, 1);
  assert.equal(r.pending.length, 1);
  const a = r.bank.bullets.find((b) => b.id === r.active[0]);
  assert.deepEqual([a.status, a.source.kind, a.source.auto], ['active', 'ai-approved', 'reword']);
  const p = r.bank.bullets.find((b) => b.id === r.pending[0]);
  assert.deepEqual([p.status, p.source.kind], ['pending', 'ai-suggested']);
  assert.equal(activeBullets(r.bank).length, 3);
  assert.ok(insertBankBullets(CV, r.bank).includes('- Produced SQL reports used by the support team.'));
  assert.ok(!insertBankBullets(CV, r.bank).includes('12 support agents'), 'a pending suggestion never reaches the resume');
});

// lib/shared/locked-facts.mjs: checkBullet compares a reworded bullet with its source and reports every number, tool,
// capitalized name or scope word that changed. Pure module: strings in, a verdict out.
//
// Run:  node --test --test-concurrency=1 tests/shared/locked-facts.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBullet, problemText } from '../../lib/shared/locked-facts.mjs';

const VOCAB = ['Python', 'PostgreSQL', 'Kubernetes', 'Docker'];
const SOURCE = 'Helped build a Python pipeline that cut report time by 30% for 4 teams using PostgreSQL.';
const ID = 'b0123456789';
const check = (rewrite, source = SOURCE) => checkBullet(source, rewrite, { vocabulary: VOCAB, id: ID });
const kinds = (r) => (r?.problems ?? []).map((p) => p.kind);
const find = (r, kind) => (r?.problems ?? []).find((p) => p.kind === kind);

// M-002-S6-vuak
test('M-002-S6-vuak normal: a rewrite that keeps every number, tool and scope word and changes only wording passes', () => {
  const r = check('Helped build a Python pipeline using PostgreSQL that cut report time by 30% for 4 teams.');
  assert.equal(r?.ok, true, JSON.stringify(r));
  assert.deepEqual(r?.problems, []);
  assert.equal(r?.id, ID);
});

// M-002-S7-vuak
test('M-002-S7-vuak error: turning 30% into 40% is a number-changed problem naming 40', () => {
  const r = check('Helped build a Python pipeline that cut report time by 40% for 4 teams using PostgreSQL.');
  assert.equal(r?.ok, false);
  const p = find(r, 'number-changed');
  assert.ok(p, `number-changed reported: ${JSON.stringify(r)}`);
  assert.match(String(p.value), /40/);
});

// M-002-S7-vuak
test('M-002-S7-vuak error: adding Kubernetes is a tool-added problem naming Kubernetes', () => {
  const r = check('Helped build a Python pipeline on Kubernetes that cut report time by 30% for 4 teams using PostgreSQL.');
  assert.equal(r?.ok, false);
  assert.ok((r?.problems ?? []).some((p) => p.kind === 'tool-added' && p.value === 'Kubernetes'), JSON.stringify(r));
});

// M-002-S7-vuak
test('M-002-S7-vuak error: adding an employer name is a name-added problem naming it', () => {
  const r = check('Helped build a Python pipeline at Globex that cut report time by 30% for 4 teams using PostgreSQL.');
  assert.equal(r?.ok, false);
  assert.ok((r?.problems ?? []).some((p) => p.kind === 'name-added' && p.value === 'Globex'), JSON.stringify(r));
});

// M-002-S7-vuak
test('M-002-S7-vuak error: turning helped into led is a scope-added problem naming led, and the first-word capital is not a name', () => {
  const r = check('Led a Python pipeline build that cut report time by 30% for 4 teams using PostgreSQL.');
  assert.equal(r?.ok, false);
  const p = find(r, 'scope-added');
  assert.ok(p, `scope-added reported: ${JSON.stringify(r)}`);
  assert.equal(String(p.value).toLowerCase(), 'led');
  assert.ok(!(r?.problems ?? []).some((x) => x.kind === 'name-added'), `no name-added for the first word: ${JSON.stringify(r)}`);
});

// M-002-S7-vuak
test('M-002-S7-vuak problemText is one line naming the bullet id, the kind and the value', () => {
  const r = check('Helped build a Python pipeline at Globex that cut report time by 30% for 4 teams using PostgreSQL.');
  const p = (r?.problems ?? []).find((x) => x.kind === 'name-added');
  assert.ok(p, JSON.stringify(r));
  const line = problemText(p);
  assert.equal(line.split('\n').length, 1, 'one line');
  for (const part of [ID, 'name-added', 'Globex']) assert.ok(line.includes(part), `${JSON.stringify(line)} names ${part}`);
});

// M-002-S8-vuak
test('M-002-S8-vuak edge: 1,200 and 1200, and three and 3, count as the same number', () => {
  const r = check('Processed 1200 records a day for 3 teams.', 'Processed 1,200 records a day for three teams.');
  assert.equal(r?.ok, true, JSON.stringify(r));
  assert.deepEqual(r?.problems, []);
  const back = check('Processed 1,200 records a day for three teams.', 'Processed 1200 records a day for 3 teams.');
  assert.equal(back?.ok, true, JSON.stringify(back));
});

// M-002-S8-vuak
test('M-002-S8-vuak edge: a source number missing from the rewrite is number-dropped', () => {
  const r = check('Processed records a day for 3 teams.', 'Processed 1,200 records a day for 3 teams.');
  assert.equal(r?.ok, false);
  assert.deepEqual(kinds(r), ['number-dropped'], JSON.stringify(r));
  assert.match(String(find(r, 'number-dropped').value).replace(/,/g, ''), /1200/);
});

// lib/shared/likelihood.mjs: the six-part interview likelihood on 0-5 with the one WEIGHTS constant, coverage tied to real
// bank ids (required twice a preferred one), unknown parts dropped with the rest renormalized, the aggregator penalty in
// the freshness part and the fit with no known part.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as likelihood from '../../lib/shared/likelihood.mjs';
import { readAnswer, scorePosting } from '../../lib/shared/job-score.mjs';

const { WEIGHTS, coveragePart, evidencePart, fitScore, freshnessPart, historyPart, isAggregator, levelPart, networkPart } = likelihood;
const part = (value) => ({ value, known: true });
const UNKNOWN = { value: null, known: false };
const round1 = (n) => Math.round(n * 10) / 10;

// M-002-S1
// PD-003 weights: early-career wording is its own part, freshness weighs 0.25 and network 0.
test('M-002-S1 normal: all seven parts known give the WEIGHTS-weighted mean on 0-5, rounded to one decimal', () => {
  assert.deepEqual({ ...WEIGHTS }, { coverage: 0.3, evidence: 0.1, level: 0.1, early: 0.15, freshness: 0.25, history: 0.1, network: 0 });
  assert.ok(Object.isFrozen(WEIGHTS));
  const values = { coverage: 4, evidence: 3, level: 5, early: 5, freshness: 2, network: 3.5, history: 1 };
  const parts = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, part(v)]));
  const expected = round1(Object.entries(values).reduce((n, [k, v]) => n + WEIGHTS[k] * v, 0));
  assert.deepEqual(likelihood.likelihood(parts), { value: expected, known: true });
  assert.equal(expected, 3.4);
  const top = Object.fromEntries(Object.keys(values).map((k) => [k, part(5)]));
  assert.equal(likelihood.likelihood(top).value, 5);
});

// M-002-S2
test('M-002-S2 edge: met or partly without an id in the active bank counts missing, and a required requirement weighs twice', () => {
  const bank = ['b1', 'b2'];
  const c = coveragePart([
    { text: 'Python', required: true, status: 'met', bullet: 'b1' },
    { text: 'SQL', required: true, status: 'met' },
    { text: 'Go', required: true, status: 'partly', bullet: 'b404' },
    { text: 'Docker', required: false, status: 'partly', bullet: 'b2' },
  ], bank);
  // (2 x 1 + 2 x 0 + 2 x 0 + 1 x 0.5) / (2 + 2 + 2 + 1) x 5 = 1.79
  assert.equal(round1(c.value), 1.8);
  assert.deepEqual(c.missing, ['SQL', 'Go']);
  assert.deepEqual(c.cited, ['b1', 'b2']);
  const one = (required) => coveragePart([{ text: 'A', required, status: 'met', bullet: 'b1' }, { text: 'B', required: !required, status: 'missing' }], bank).value;
  assert.equal(round1(one(true)), round1((2 / 3) * 5), 'required met, preferred missing');
  assert.equal(round1(one(false)), round1((1 / 3) * 5), 'preferred met, required missing');
  assert.deepEqual(coveragePart([{ text: 'A', required: false, status: 'missing' }, { text: 'B', required: true, status: 'missing' }], bank).missing, ['B', 'A'], 'required first');
});

// M-002-S3
test('M-002-S3 edge: parts with no data drop out and the rest renormalize on 0-5', () => {
  assert.deepEqual(networkPart(null), UNKNOWN, 'no contacts file');
  assert.deepEqual(historyPart({ rate: 0.4, baseRate: 0.2, n: 4 }), UNKNOWN, 'fewer than 5 applications in the group');
  assert.deepEqual(freshnessPart({ ageDays: null }), { value: 3, known: true }, 'no posted date scores the fixed unknown-age value (PD-003)');
  const parts = { coverage: part(4), evidence: part(2), level: part(5), freshness: freshnessPart({ ageDays: null }), network: networkPart(null), history: historyPart({ rate: 0.4, baseRate: 0.2, n: 4 }) };
  const W = WEIGHTS;
  assert.equal(likelihood.likelihood(parts).value, round1((W.coverage * 4 + W.evidence * 2 + W.level * 5 + W.freshness * 3) / (W.coverage + W.evidence + W.level + W.freshness)));
  assert.equal(likelihood.likelihood({ coverage: part(5), network: networkPart(null) }).value, 5, 'one known part is that part');
  assert.deepEqual(historyPart({ rate: 0.4, baseRate: 0.2, n: 5 }), { value: 5, known: true });
  assert.deepEqual(networkPart('referral'), { value: 5, known: true });
  assert.deepEqual(networkPart('warm'), { value: 3.5, known: true });
  assert.deepEqual(networkPart('none'), { value: 2, known: true });
});

test('the cached fit stands for coverage, evidence and level at rank time with their summed weight', () => {
  const lh = likelihood.likelihood({ fit: part(4), freshness: part(5), network: networkPart(null), history: historyPart({}) });
  const fitWeight = WEIGHTS.coverage + WEIGHTS.evidence + WEIGHTS.level;
  assert.equal(lh.value, round1((fitWeight * 4 + WEIGHTS.freshness * 5) / (fitWeight + WEIGHTS.freshness)));
});

test('evidence reads numbers, shipped results and recency of the cited bullets; level reads years, degree and title', () => {
  assert.deepEqual(evidencePart([]), UNKNOWN);
  assert.equal(evidencePart([{ text: 'Led a club' }]).value, 2);
  assert.equal(evidencePart([{ text: 'Shipped a tool used by 40 people', current: true }]).value, 5);
  assert.deepEqual(levelPart(null), UNKNOWN);
  assert.equal(levelPart({ ownYears: 1 }).value, 5, 'no stated years or degree scores 5');
  assert.equal(levelPart({ ownYears: 1, requiredYears: 3 }).value, 2);
  assert.equal(levelPart({ ownYears: 0, requiredDegree: 'master', degree: 'bachelor', seniorityAbove: true }).value, 1);
});

// M-002-S19
test('M-002-S19 normal: the same posting scores lower freshness on an aggregator than on the employer board at equal age and reposts', () => {
  assert.equal(isAggregator('https://www.linkedin.com/jobs/view/123'), true);
  assert.equal(isAggregator('https://job-boards.greenhouse.io/acme/jobs/1'), false);
  for (const [ageDays, reposts] of [[2, 0], [20, 1], [60, 0]]) {
    const board = freshnessPart({ ageDays, reposts, aggregator: isAggregator('https://job-boards.greenhouse.io/acme/jobs/1') });
    const agg = freshnessPart({ ageDays, reposts, aggregator: isAggregator('https://www.indeed.com/viewjob?jk=1') });
    assert.ok(agg.value < board.value, `age ${ageDays}, reposts ${reposts}: ${agg.value} < ${board.value}`);
  }
});

// M-002-S20
test('M-002-S20 edge: reqs [] or no bank leave coverage and evidence unknown; with no fit part fitScore is null and the line is 2.5/5 fit unknown', () => {
  assert.deepEqual(coveragePart([], ['b1']), { value: null, known: false, missing: [], cited: [] });
  assert.deepEqual(coveragePart([{ text: 'A', status: 'met', bullet: 'b1' }], []), { value: null, known: false, missing: [], cited: [] });
  assert.deepEqual(fitScore({ coverage: coveragePart([], ['b1']), evidence: evidencePart([]), level: levelPart({ ownYears: 0, requiredYears: 1 }) }), { value: 3.5, known: true });
  assert.deepEqual(fitScore({ coverage: coveragePart([], []), evidence: evidencePart([]), level: levelPart(null) }), { value: null, known: false });
  const answer = readAnswer('REQS: https://x.example/1 | {"verdict":"PASS","reqs":[],"reason":"no requirements found","pay":null}');
  const r = scorePosting({ url: 'https://x.example/1', text: '' }, answer, { likelihood, bank: [] });
  assert.equal(r.line, 'TRIAGE: PASS | https://x.example/1 | 2.5/5 | fit unknown: no requirements found');
  assert.ok(Number.isFinite(r.score));
});

test('a legacy fit stands in for coverage in fitScore with evidence unknown', () => {
  assert.deepEqual(fitScore({ coverage: { value: 4, known: true, standIn: true }, evidence: UNKNOWN, level: UNKNOWN }), { value: 4, known: true });
  assert.equal(fitScore({ coverage: { value: 4, known: true, standIn: true }, evidence: UNKNOWN, level: part(2) }).value, round1((WEIGHTS.coverage * 4 + WEIGHTS.level * 2) / (WEIGHTS.coverage + WEIGHTS.level)));
});

// "university" alone is in nearly every degree line, so it no longer marks a posting early-career; a university hiring
// program still does.
test('earlyPart: a bare "university" in a degree line is not early-career; university grad, recruiting and recent grads are', () => {
  assert.equal(likelihood.earlyPart({ title: 'Software Engineer', text: 'Bachelor degree from an accredited university.' }).value, 3);
  assert.equal(likelihood.earlyPart({ title: 'Software Engineer, University Grad', text: '' }).value, 5);
  assert.equal(likelihood.earlyPart({ title: 'Software Engineer', text: 'Part of our University Recruiting program.' }).value, 5);
  assert.equal(likelihood.earlyPart({ title: 'Software Engineer', text: 'Recent graduates are welcome to apply.' }).value, 5);
});

// lib/shared/email-address.mjs: pattern detection and learning (two real matches needed), the free MX check with a stub
// resolver, the per-pattern bounce watch, address choice (sourced first, pattern only when proven safe, unclear skipped)
// and the optional finder calls with a stub fetch. Example domains and fake people only.
//
// Run:  node --test tests/shared/email-address.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyPattern, chooseAddress, finderSamples, finderVerify, learnPattern, mxCheck, patternOf, patternWatch } from '../../lib/shared/email-address.mjs';

const D = 'example.com';
const s = (email, first, last) => ({ email, first, last });

test('patterns are read from real addresses and applied to a name', () => {
  assert.equal(patternOf('jordan.fixture@example.com', { first: 'Jordan', last: 'Fixture' }), 'first.last');
  assert.equal(patternOf('jfixture@example.com', { first: 'Jordan', last: 'Fixture' }), 'flast');
  assert.equal(patternOf('jf@example.com', { first: 'Jordan', last: 'Fixture' }), null);
  assert.equal(patternOf('jose.nunez@example.com', { first: 'José', last: 'Núñez' }), 'first.last', 'accents fold');
  assert.equal(applyPattern('first.last', { first: 'Riley', last: 'Sample' }, D), 'riley.sample@example.com');
  assert.equal(applyPattern('nope', { first: 'Riley', last: 'Sample' }, D), null);
});

test('a pattern is learned only from two or more real addresses on the domain that agree', () => {
  assert.deepEqual(learnPattern([s('ada.one@example.com', 'Ada', 'One'), s('bo.two@example.com', 'Bo', 'Two')], D), { pattern: 'first.last', count: 2 });
  assert.equal(learnPattern([s('ada.one@example.com', 'Ada', 'One')], D).pattern, null, 'one address is not enough');
  assert.equal(learnPattern([s('ada.one@example.com', 'Ada', 'One'), s('ada.one@example.com', 'Ada', 'One')], D).pattern, null, 'the same address twice is one');
  assert.equal(learnPattern([s('ada.one@example.com', 'Ada', 'One'), s('bo.two@other.example.com', 'Bo', 'Two')], D).pattern, null, 'other domains do not count');
  assert.match(learnPattern([s('ada.one@example.com', 'Ada', 'One'), s('bo.two@example.com', 'Bo', 'Two'), s('cone@example.com', 'Cy', 'One'), s('dtwo@example.com', 'Di', 'Two')], D).reason, /split/);
});

test('MX check: a mail server, none, a failed lookup and a non-domain', async () => {
  const resolveMx = async (d) => {
    if (d === 'example.com') return [{ exchange: 'mx2.example.com', priority: 20 }, { exchange: 'mx1.example.com', priority: 10 }];
    if (d === 'nomail.example') return [];
    const e = new Error('queryMx ENOTFOUND');
    e.code = 'ENOTFOUND';
    throw e;
  };
  assert.deepEqual(await mxCheck('Example.com', { resolveMx }), { ok: true, hosts: ['mx1.example.com', 'mx2.example.com'], reason: 'mail server found' });
  assert.equal((await mxCheck('nomail.example', { resolveMx })).ok, false);
  assert.match((await mxCheck('missing.example', { resolveMx })).reason, /ENOTFOUND/);
  assert.match((await mxCheck('not a domain', { resolveMx })).reason, /not a domain/);
});

test('bounce watch: unproven, watching for two days, proven, bounced forever', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');
  const sends = [{ email: 'ada.one@example.com', pattern: 'first.last', ms: now - 86400000 }];
  assert.equal(patternWatch({ domain: D, pattern: 'first.last', sends: [], nowMs: now }), 'unproven');
  assert.equal(patternWatch({ domain: D, pattern: 'first.last', sends, nowMs: now }), 'watching');
  assert.equal(patternWatch({ domain: D, pattern: 'first.last', sends, nowMs: now + 86400000 }), 'proven');
  assert.equal(patternWatch({ domain: D, pattern: 'first.last', sends, bounces: [{ email: 'ADA.one@example.com' }], nowMs: now + 9e9 }), 'bounced');
});

test('address choice: sourced first, pattern only with proof, unclear skipped, never without a mail server', () => {
  const contact = { first: 'Riley', last: 'Sample' };
  const mx = { ok: true, hosts: ['mx1.example.com'] };
  const samples = [s('ada.one@example.com', 'Ada', 'One'), s('bo.two@example.com', 'Bo', 'Two')];
  assert.deepEqual(chooseAddress({ contact, domain: D, mx, sourced: [{ email: 'Riley@example.com', source: 'posting' }] }), { email: 'riley@example.com', source: 'posting' });
  assert.deepEqual(chooseAddress({ contact, domain: D, mx, samples }), { email: 'riley.sample@example.com', source: 'pattern', pattern: 'first.last' });
  assert.match(chooseAddress({ contact, domain: D, mx, sourced: [{ email: 'riley@example.com', source: 'web-sample' }] }).skip, /fewer than 2/, 'a web sample teaches a pattern, it is not a sourced address');
  assert.match(chooseAddress({ contact, domain: D, mx: { ok: false, reason: 'example.com has no mail server' }, sourced: [{ email: 'riley@example.com', source: 'posting' }] }).skip, /no mail server/);
  assert.match(chooseAddress({ contact, domain: D, mx, samples, watch: 'watching' }).skip, /being watched/);
  assert.match(chooseAddress({ contact, domain: D, mx, samples, watch: 'bounced' }).skip, /bounced/);
  assert.match(chooseAddress({ contact, domain: D, mx, samples, verify: 'accept_all' }).skip, /accept_all/);
  assert.equal(chooseAddress({ contact, domain: D, mx, samples, verify: 'valid' }).email, 'riley.sample@example.com');
  assert.match(chooseAddress({ contact: { first: 'Riley' }, domain: D, mx, samples }).skip, /first and last name/);
});

test('finder calls need a key and degrade to null on any failure', async () => {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    if (url.includes('email-verifier')) return { ok: true, json: async () => ({ data: { status: 'valid' } }) };
    return { ok: true, json: async () => ({ data: { emails: [{ value: 'ada.one@example.com', first_name: 'Ada', last_name: 'One' }, { value: 'info@example.com' }] } }) };
  };
  assert.equal(await finderVerify('a@example.com', { key: '', fetchFn }), null);
  assert.equal(calls.length, 0, 'no key, no request');
  assert.equal(await finderVerify('a@example.com', { key: 'k', fetchFn }), 'valid');
  assert.deepEqual(await finderSamples(D, { key: 'k', fetchFn }), [{ email: 'ada.one@example.com', first: 'Ada', last: 'One', source: 'finder' }]);
  assert.equal(await finderVerify('a@example.com', { key: 'k', fetchFn: async () => ({ ok: false }) }), null);
  assert.equal(await finderSamples(D, { key: 'k', fetchFn: async () => { throw new Error('offline'); } }), null);
});

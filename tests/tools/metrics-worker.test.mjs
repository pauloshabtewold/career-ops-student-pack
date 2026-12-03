// tools/metrics-worker/worker.mjs: the Worker's fetch handler, called with real Request objects and a stand-in D1, the
// way `wrangler dev` would call it. It stores valid counts and refuses every other shape, method, size and type.
//
// Run:  node --test --test-concurrency=1 tests/tools/metrics-worker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { createHandler, createLimiter } from '../../tools/metrics-worker/worker.mjs';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const URL_BASE = 'https://metrics.example.workers.dev';
function fakeDb() {
  const calls = [];
  return {
    calls,
    prepare: (sql) => ({ bind: (...args) => ({ sql, args }) }),
    batch: async (stmts) => {
      calls.push(...stmts);
      return stmts.map(() => ({ success: true }));
    },
  };
}
const post = (body, headers = {}) => new Request(`${URL_BASE}/v1/counts`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('valid counts are stored as one upsert per count name and answered 204; nothing about the sender is stored', async () => {
  const db = fakeDb();
  const handle = createHandler({ now: () => NOW });
  const res = await handle(post({ v: 1, day: '2026-12-03', counts: { status_applied: 3, drop_location: 2 } }, { 'cf-connecting-ip': '203.0.113.9' }), { DB: db });
  assert.equal(res.status, 204);
  assert.deepEqual(db.calls.map((c) => c.args), [['2026-12-03', 'status_applied', 3], ['2026-12-03', 'drop_location', 2]]);
  assert.ok(db.calls.every((c) => /^INSERT INTO daily_counts \(day, key, total, reports\)/.test(c.sql)));
  assert.ok(!JSON.stringify(db.calls).includes('203.0.113.9'), 'no address stored');
  assert.equal(typeof worker.fetch, 'function', 'default export is a Worker module');
});

test('bad payloads, methods, paths, types and sizes are refused and nothing is stored', async () => {
  const db = fakeDb();
  const handle = createHandler({ now: () => NOW });
  const status = async (req) => (await handle(req, { DB: db })).status;
  assert.equal(await status(post({ v: 1, day: '2026-12-03', counts: { status_applied: 1 }, company: 'Northwind' })), 400);
  assert.equal(await status(post({ v: 1, day: '2026-12-03', counts: { resume_text: 1 } })), 400);
  assert.equal(await status(post({ v: 1, day: '2026-12-03', counts: { status_applied: 'Riley' } })), 400);
  assert.equal(await status(post('{not json')), 400);
  assert.equal(await status(post('x'.repeat(5000))), 413);
  assert.equal(await status(new Request(`${URL_BASE}/v1/counts`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })), 415);
  assert.equal(await status(new Request(`${URL_BASE}/v1/counts`)), 405);
  assert.equal(await status(new Request(`${URL_BASE}/other`, { method: 'POST' })), 404);
  assert.equal(db.calls.length, 0);
  const body = await (await handle(post({ v: 1, day: '2026-12-03', counts: { nope: 1 } }), { DB: db })).json();
  assert.deepEqual(body, { error: 'rejected', errors: ['unknown count nope'] });
  assert.equal((await handle(new Request(`${URL_BASE}/health`), {})).status, 200);
  assert.equal(await (await handle(post({ v: 1, day: '2026-12-03', counts: { status_applied: 1 } }), {})).status, 503, 'no D1 binding: nothing stored');
});

test('the per-isolate limiter answers 429 past the hourly limit and forgets after the window', async () => {
  let t = NOW;
  const limiter = createLimiter({ perWindow: 2, windowMs: 1000 }, () => t);
  const handle = createHandler({ limiter, now: () => NOW });
  const ok = { v: 1, day: '2026-12-03', counts: { status_applied: 1 } };
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await handle(post(ok, { 'cf-connecting-ip': '198.51.100.1' }), { DB: fakeDb() })).status);
  assert.deepEqual(codes, [204, 204, 429]);
  t += 1001;
  assert.equal((await handle(post(ok, { 'cf-connecting-ip': '198.51.100.1' }), { DB: fakeDb() })).status, 204);
});

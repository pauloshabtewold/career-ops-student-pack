// Live: the metrics Worker's fetch handler served on a local port (node:http), backed by a real SQLite database made from
// schema.sql (a D1 stand-in with the same prepare/bind/batch calls), then the pack's own sender posting to it.
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import worker from '../../../tools/metrics-worker/worker.mjs';
import { sendDay } from '../../../scripts/metrics.mjs';
const PACK = fileURLToPath(new URL('../../../', import.meta.url));
const sqlite = new DatabaseSync(':memory:');
sqlite.exec(readFileSync(join(PACK, 'tools/metrics-worker/schema.sql'), 'utf8'));
const DB = { prepare: (sql) => ({ bind: (...a) => ({ run: () => sqlite.prepare(sql).run(...a) }) }), batch: async (stmts) => stmts.map((s) => s.run()) };
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks);
  const r = await worker.fetch(new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers, body }), { DB });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;
const send = async (label, init) => {
  const r = await fetch(`${base}/v1/counts`, { method: 'POST', headers: { 'content-type': 'application/json' }, ...init });
  console.log(`${label}: HTTP ${r.status} ${(await r.text()).slice(0, 160)}`);
};
const today = new Date().toISOString().slice(0, 10);
console.log(`GET /health: ${(await fetch(`${base}/health`)).status}`);
await send('valid counts', { body: JSON.stringify({ v: 1, day: today, counts: { status_applied: 3, drop_location: 2, oa_open: 1 } }) });
await send('valid counts again', { body: JSON.stringify({ v: 1, day: today, counts: { status_applied: 1 } }) });
await send('extra field (a company name)', { body: JSON.stringify({ v: 1, day: today, counts: { status_applied: 1 }, company: 'Northwind Robotics' }) });
await send('unknown count name', { body: JSON.stringify({ v: 1, day: today, counts: { resume_text: 1 } }) });
await send('negative and fractional numbers', { body: JSON.stringify({ v: 1, day: today, counts: { status_applied: -1, drop_pay: 1.5 } }) });
await send('text smuggled as a value', { body: JSON.stringify({ v: 1, day: today, counts: { status_applied: 'Jane Doe' } }) });
await send('a day a month back (review 7)', { body: JSON.stringify({ v: 1, day: '2026-11-01', counts: { status_applied: 1 } }) });
await send('a count over the per-key max (review 7)', { body: JSON.stringify({ v: 1, day: today, counts: { status_applied: 5001 } }) });
await send('not JSON', { body: '{oops' });
await send('wrong content type', { headers: { 'content-type': 'text/plain' }, body: '{}' });
await send('oversized body', { body: JSON.stringify({ v: 1, day: today, counts: { status_applied: 1 }, pad: 'x'.repeat(5000) }) });
console.log(`GET /v1/counts: ${(await fetch(`${base}/v1/counts`)).status}`);
// The pack sender, pointed at the local Worker through the env override (https only, so a stand-in fetch maps it).
const dataDir = mkdtempSync(join(tmpdir(), 'p5-metrics-'));
mkdirSync(join(dataDir, 'metrics'), { recursive: true });
const env = { CAREER_OPS_METRICS_URL: 'https://metrics.example.workers.dev/v1/counts' };
const localFetch = (url, init) => fetch(`${base}${new URL(url).pathname}`, init);
const payload = { v: 1, day: today, counts: { applications_new: 2, score_4: 2 } };
// Review 4: with no notice-shown marker the first send shows the whole notice, writes the marker and sends nothing.
const shown = [];
console.log('first send, notice not yet shown:', JSON.stringify(await sendDay({ dataDir, config: {}, payload, today, env, fetchFn: () => { throw new Error('must not fetch'); }, say: (l) => shown.push(String(l)) })));
console.log(`notice lines shown: ${shown.length}; first: ${shown[0]}`);
console.log('sender:', JSON.stringify(await sendDay({ dataDir, config: {}, payload, today, env, fetchFn: localFetch, say: () => {} })));
console.log('sender again same day:', JSON.stringify(await sendDay({ dataDir, config: {}, payload, today, env, fetchFn: localFetch, say: () => {} })));
console.log('sender with CAREER_OPS_METRICS=off:', JSON.stringify(await sendDay({ dataDir, config: {}, payload, today, env: { ...env, CAREER_OPS_METRICS: 'off' }, fetchFn: localFetch })));
console.log('sender with no URL set:', JSON.stringify(await sendDay({ dataDir, config: {}, payload, today, env: {}, fetchFn: () => { throw new Error('must not fetch'); } })));
console.log('--- daily_counts ---');
for (const r of sqlite.prepare('SELECT day, key, total, reports FROM daily_counts ORDER BY key').all()) console.log(`${r.key}\t${r.total}\t${r.reports}`);
server.close();

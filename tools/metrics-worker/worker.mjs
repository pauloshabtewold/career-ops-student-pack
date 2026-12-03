// The pack's metrics Worker (Cloudflare Workers, free plan). It accepts one thing: POST /v1/counts with a JSON body that
// passes lib/shared/metrics-counts.mjs validateCounts, the same check the sender runs before sending, so only fixed
// count names and whole numbers are ever stored. Each accepted payload adds its counts to one row per day and count
// name in the D1 table daily_counts (schema.sql); nothing about the sender is stored: no IP address, no headers, no id.
// The rate limit is per isolate and kept only in memory, so it holds no address after the isolate ends.
// Not deployed by this repo: the maintainer creates a free Cloudflare account and runs the steps in README.md.
import { MAX_BYTES, validateCounts } from '../../lib/shared/metrics-counts.mjs';

export const PATH = '/v1/counts';
export const RATE_LIMIT = Object.freeze({ perWindow: 30, windowMs: 60 * 60 * 1000 });

const json = (status, body) => new Response(body === null ? null : JSON.stringify(body), { status, headers: body === null ? {} : { 'content-type': 'application/json' } });

// Per-isolate sliding counter keyed by the connecting address; entries expire with the window and are never written out.
export function createLimiter({ perWindow, windowMs } = RATE_LIMIT, now = () => Date.now()) {
  const hits = new Map();
  return (key) => {
    const t = now();
    for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
    const entry = hits.get(key) ?? { start: t, n: 0 };
    entry.n += 1;
    hits.set(key, entry);
    return entry.n <= perWindow;
  };
}

// Adds each count to its (day, key) row in one batch.
export async function store(db, payload) {
  const sql = 'INSERT INTO daily_counts (day, key, total, reports) VALUES (?1, ?2, ?3, 1) ON CONFLICT (day, key) DO UPDATE SET total = total + excluded.total, reports = reports + 1';
  await db.batch(Object.entries(payload.counts).map(([k, n]) => db.prepare(sql).bind(payload.day, k, n)));
}

export function createHandler({ limiter = createLimiter(), now = () => Date.now() } = {}) {
  return async function handle(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET') return json(200, { ok: true });
    if (url.pathname !== PATH) return json(404, { error: 'not found' });
    if (request.method !== 'POST') return json(405, { error: 'POST only' });
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return json(415, { error: 'content-type must be application/json' });
    const declared = Number(request.headers.get('content-length') ?? 0);
    if (declared > MAX_BYTES) return json(413, { error: `body over ${MAX_BYTES} bytes` });
    if (!limiter(request.headers.get('cf-connecting-ip') ?? 'unknown')) return json(429, { error: 'too many reports; try tomorrow' });
    const text = await request.text();
    if (new TextEncoder().encode(text).length > MAX_BYTES) return json(413, { error: `body over ${MAX_BYTES} bytes` });
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      return json(400, { error: 'body is not JSON' });
    }
    const check = validateCounts(payload, { nowMs: now() });
    if (!check.ok) return json(400, { error: 'rejected', errors: check.errors.slice(0, 10) });
    if (!env?.DB) return json(503, { error: 'storage not configured' });
    await store(env.DB, payload);
    return json(204, null);
  };
}

export default { fetch: createHandler() };

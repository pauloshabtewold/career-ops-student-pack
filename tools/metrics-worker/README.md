# Pack metrics Worker

A small Cloudflare Worker that receives the pack's anonymous daily counts (`scripts/metrics.mjs send`). It stores
only what passes `lib/shared/metrics-counts.mjs` `validateCounts`, the same check the sender runs before it sends:
the fields `v`, `day` and `counts`, where `counts` maps fixed count names (`METRIC_KEYS`) to whole numbers. Anything
else gets HTTP 400 and is not stored. Each accepted report adds its numbers to one row per day and count name; no IP
address, header, id or text is stored.

## What it answers

| Request | Answer |
| --- | --- |
| `GET /health` | 200 `{ "ok": true }` |
| `POST /v1/counts` with a valid payload | 204, counts added to `daily_counts` |
| invalid JSON or a payload that fails the check (unknown field or count name, a count over 5000, a day more than 2 days before or 1 day after today) | 400 with the reasons |
| body over 4096 bytes | 413 |
| not `application/json` | 415 |
| more than 30 reports an hour from one address in one isolate | 429 |
| no D1 binding | 503, nothing stored |

## Deploy (maintainer only, once)

This repo never deploys it. The steps need a free Cloudflare account:

1. Create a free account at cloudflare.com and sign in once with `npx wrangler login`.
2. In this folder: `npx wrangler d1 create career-ops-metrics`, then put the printed `database_id` in `wrangler.toml`.
3. `npx wrangler d1 execute career-ops-metrics --remote --file schema.sql`
4. `npx wrangler deploy`, then set the printed `https://...workers.dev/v1/counts` URL as `DEFAULT_METRICS_URL` in
   `scripts/metrics.mjs` in a reviewed commit. Until that URL is set, the pack sends nothing.

Read the totals with `npx wrangler d1 execute career-ops-metrics --remote --command "SELECT * FROM daily_counts ORDER BY day DESC"`.

## Test locally

`node --test tests/tools/metrics-worker.test.mjs` calls the handler with real `Request` objects and a stand-in D1, no
account needed.

# Parity report

Date: 2026-10-29
Upstream version: 1.38.0
Pack commit: 3605bce
Prefilter input rows: 200

| Stage | Baseline | Pack | Added | Missing | Explained | Verdict |
|---|---|---|---|---|---|---|
| cycle | 8 | 8 | 0 | 0 | 0 | pass |
| prefilter | 1 | 40 | 40 | 1 | 41 | explained |
| apply-triage | 3405 | 3405 | 0 | 0 | 0 | pass |
| merge-staging | 3405 | 3393 | 30 | 42 | 72 | explained |
| rank-queue | 562 | 560 | 16 | 18 | 34 | explained |
| fail-audit | 1246 | 1246 | 0 | 0 | 0 | pass |
| handshake-import | - | - | - | - | - | skipped |
| feed | 0 | 0 | 0 | 0 | 0 | pass |

Warnings:
- handshake-import: no TSV input
- feed: no input rows on either side

Overall: explained

## Personal vs pack features

Written by hand; the pack's `tools/parity.mjs` keeps this section when it rewrites the harness counts. The same section, byte for byte, is in the pack's `docs/parity-report.md` and career-ops-personal `local/v2/docs/parity-report.md`. Verdicts: same, differs-on-purpose, gap; every row that is not same gives its reason or follow-up.

| Area | Feature | Personal | Pack | Verdict | Reason or follow-up |
|---|---|---|---|---|---|
| Finding | GitHub job lists | `github-feed.mjs` runs the github-lists plugin copy daily | github-lists plugin in the daily and first runs | same | - |
| Finding | New GitHub lists | `discover-github-lists.mjs`, monthly, the pack's limits | `discover-github-lists.mjs`, monthly | same | - |
| Finding | Company boards | hourly `fresh-scan.mjs` and the daily `scan.mjs` | hourly `fresh-scan.mjs` and the daily scan | same | - |
| Finding | LinkedIn saved searches | one page an hour, up to 5 searches in turn | one page an hour, up to 5 searches in turn | same | - |
| Finding | Job alert mail | `alert-mail.mjs` when the schedule reaches Chrome | `alert-mail.mjs` when the schedule reaches Chrome | same | - |
| Finding | Weekly ATS sweep | audited boards with 2 or more matches added on their own, 25 a week, switch `ats_sweep.auto_add` | the same, through the shared board-proposals module | same | - |
| Finding | Big-tech careers sites | Apple, TikTok and AMD; software titles only | Apple and AMD; TikTok off until `bigtech_feed.tiktok`; the preset's fields | differs-on-purpose | TikTok stays off in the pack until the robots.txt reading of its API host is recorded; the pack serves many fields, the personal search one |
| Finding | NYC Jobs | `gov-feed.mjs`, on by default | plugin step when the preset asks and the student enabled it | differs-on-purpose | the pack turns a feed on per field preset; the personal config turns it on directly |
| Finding | USAJOBS | `gov-feed.mjs`, off until `gov_feeds.usajobs` and a key | plugin, off by default, needs the student's own key | same | - |
| Finding | Source research | robots.txt through upstream robots-check, Crawl-delay capped at 5 s | robots.txt through `lib/robots.mjs`, Crawl-delay capped at 5 s | differs-on-purpose | personal fails closed on a 401 or 403 robots.txt, as upstream's checker does; the pack reads any 4xx as no rules (RFC 9309) |
| Finding | Backfill | `backfill.mjs`, run by hand | `backfill.mjs`, run once by the first plain first run | differs-on-purpose | the personal repo has no first run |
| Finding | Look-alike companies | Sundays, suggestions only | Sundays, suggestions only | same | - |
| Finding | Feed health and pipeline check | `local/feed-health.mjs --probe` and `verify-pipeline.mjs` in the daily run | feed health from files in the digest; no verify-pipeline step | gap | follow-up: decide whether the pack adds a verify-pipeline step and whether both share one feed-health check |
| Schedule | Daily run | the steps of `shared/schedule-parity.mjs` | the steps of `lib/shared/schedule-parity.mjs` | same | - |
| Schedule | Hourly run | fresh scan, reply watch and the daily contact search, read through the read runner behind the read gate; no sends or submits (a live session sends and submits from the browser queue) | fresh scan, reply watch and the daily contact search, read through the read runner behind the read gate; no sends or submits (a live session sends and submits from the browser queue) | same | - |
| Schedule | Run ledger | daily and fresh rows in `data/v2/runs.tsv` | daily and fresh rows in `data/student-runs.tsv` | same | - |
| Schedule | Run health | `run-health.mjs` writes a file and keeps a GitHub issue | a Run health section in the daily digest | differs-on-purpose | both judge with the shared run-health-core; a student's pack has no issue to publish to |
| Other | Apply, outreach and after-apply | - | - | gap | follow-up: a feature-by-feature pass of these areas; this table covers finding and schedule only |

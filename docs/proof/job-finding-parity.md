# Job-finding parity, live acceptance (student)

The automation Chrome was retired on 2026-12-07: `scripts/chrome.mjs`, `lib/cdp.mjs`, `lib/gmail-chrome.mjs`, `scripts/gmail.mjs` and `tools/schedule-probe.mjs` are gone, and browser work runs in the student's own Chrome through Claude in Chrome (`docs/browser.md`). This record is kept as it was run.

Status: run on 2026-12-04 in a cloud container, pack at main 91998e2 plus the two fixes on this branch (ceebf36 cap line,
d60ef9e backfill scan line; the run itself used ceebf36). Upstream career-ops release 1.40.0 (the release `setup.mjs`
checks out).

The run is a brand-new student's: a fresh upstream career-ops clone, the pack cloned into its `student/` folder and set
up with `setup.mjs` (which runs `install.mjs`), the interview applied from a scripted answers file built from
`tests/fixtures/answers/cs.json` (fixture student "Test Student", an example.edu address, presets `software-cs` and
`finance-economics` together, sign-ins all `skipped`, inbox schedule off, outreach and Handshake off), then the first
plain first run (which ran the backfill), the daily entry, the hourly entry and the daily entry once more. No personal
data goes into this file: counts, command lines and digest excerpts from the fixture student only.

## Commands

```
git clone --depth 1 https://github.com/career-ops-hq/career-ops <clone>
git clone <pack> <clone>/student            # the branch under test
cd <clone>
node student/setup.mjs --skip-playwright     # fetches tag career-ops-v1.40.0, checks it out, npm installs, runs install.mjs
node student/scripts/session-start.mjs       # INTERVIEW: run student/interview/interview.md before anything else
node student/interview/apply-answers.mjs data/interview-answers.json --stage queue
node plugins.mjs enable github-lists && node plugins.mjs enable github-lists --confirm
node plugins.mjs enable nyc-jobs && node plugins.mjs enable nyc-jobs --confirm
node student/interview/apply-answers.mjs data/interview-answers.json
node student/scripts/metrics.mjs off         # a test student sends no counts to the maintainer
node student/scripts/schedule.mjs install --dry-run   # recorded only; no scheduler was touched
node student/scripts/first-run.mjs --dry-run
node student/scripts/first-run.mjs                    # 28 min, ran the backfill
NODE_USE_ENV_PROXY=1 node student/scripts/ats-sweep.mjs --limit 60 --ats greenhouse,lever,ashby   # twice
NODE_USE_ENV_PROXY=1 node student/scripts/scheduled.mjs           # daily entry, 10 min 41 s
NODE_USE_ENV_PROXY=1 node student/scripts/scheduled.mjs --fresh   # hourly entry, 1 min 43 s
NODE_USE_ENV_PROXY=1 node student/scripts/scheduled.mjs           # daily entry again, for the Run health section
node --test --test-concurrency=1 student/tests/shared/schedule-parity.test.mjs
```

`NODE_USE_ENV_PROXY=1` is a property of the cloud container, not of the pack: its egress goes through a proxy that
Node's built-in fetch ignores unless told. The first run went without it, so upstream `scan.mjs` failed every board
with `ENOTFOUND` (see the scan row); the later runs set it. A student's own computer has no such proxy. The installed
schedule was not registered: `schedule.mjs install --dry-run` printed the two launchd agents it would write
(`com.career-ops.student.daily.plist`, and `com.career-ops.student.daily.fresh.plist` with `StartInterval 3600`).

## Acceptance

| Check | Preset | Must pass | Result | Evidence |
|---|---|---|---|---|
| Zero submits and sends: the action log has no submit or send row | both | yes | PASS | `ls data/action-log.tsv`: no such file, so no budgeted action of any kind was logged. Hourly: `autopilot: waiting: chrome_in_schedule is not yes, so replies are not read, and approved emails and approved applications wait for a session`. Daily digest: `outreach sent this week: 0 (connects 0 of 80, messages 0, emails 0)`, `applied: 0`. |
| Schedule parity test | - | yes | PASS | `node --test --test-concurrency=1 tests/shared/schedule-parity.test.mjs`: `# tests 5 # pass 5 # fail 0` (daily, sunday/monthly, hourly and weekly names equal the real step lists). The live daily dry run listed the same steps: `snapshot, cycle, discover-github-lists, audit-portals, github-lists, bigtech-feed, scan, merge-post, prefilter+triage, after-apply, metrics`. |
| Backfill completes, run by the first plain first run | both | yes | PASS | `first-run --dry-run`: `2 step(s) would run: backfill (first time), prefilter+triage`. Plain run: `first-run: backfill backfill: Pending has 561 row(s), 0 when this run started`, `backlog: 561 rows wait for triage (daily triage budget 100)`; `data/student-backfill.json` written (`github-lists staged, fresh-scan skipped, bigtech-feed staged, scan failed, alert-mail skipped, merge-post staged, ats-sweep staged`) and the progress file removed. |
| At least one finding source stages more than 0 rows | both | yes | PASS | github-lists: `14 list(s) read in 4 runs, 7803 eligible postings, 6872 new rows`; daily scan: `scan-runs.tsv` row `164 companies, found 19698, new_added 3057`; hourly: `fresh-scan: 1744 new row(s)`. |
| Triage rows used vs the first-run budget | both | no | SKIP (model call) | The free title filter ran (`prefilter+triage ok ({"FAIL":30,...})` in the first run, `FAIL 2933` in the daily). Model triage needs an agent call, so it was not run: `First-run triage budget: 60 rows (0 scored so far, batches of 20)`; `triage-budget.mjs cost 20`: `estimate: 20 rows in 1 call; 38,020 input and 1,500 output tokens; about $0.09`. |
| github-lists | both | no (network) | PASS | See above; in the daily runs `0 new rows, 471 waiting for the next run (time budget)` then `367 waiting`: the deferred rows shrink run by run (643 after the backfill). |
| fresh-scan boards | both | no (network) | PASS | Hourly `fresh-scan: 1744 new row(s)`; `fresh scan: Cursor board failed (ashby board cursor answered 404); the other boards still scanned`. LinkedIn searches: needs a real student's Chrome sign-in (`LinkedIn searches skipped: chrome_in_schedule is not yes`). |
| scan | both | no (network) | PASS (daily) / FAIL (first run, environment) | First run: `scan failed` with all 160 boards `network` in `portal-health.tsv` (Node fetch ignored the container proxy, `ENOTFOUND`). Daily with the proxy env: `scan: ok (Scanning 164 companies ...)`, 3057 new; 55 boards failed, 54 of them `network` (Workday and bank career hosts: blocked by network policy) and `Cursor (slug_gone)`. |
| bigtech-feed (Apple, AMD; TikTok off) | both | no (network) | PASS (filters), 0 rows | `bigtech-feed: tiktok off (bigtech_feed.tiktok is false)`; `amd 35 read, 0 match your fields (US, early career), 0 new` (checked by hand: 9 US postings, none early career); `apple skipped (robots.txt: robots.txt unreachable)`: jobs.apple.com/robots.txt answers 301 to apple.com, which the proxy refuses (`apple.com:443 connect_rejected, HTTP 403`), so blocked by network policy and the feed failed closed. `--sources tiktok --dry-run` (explicit opt-in) staged early-career rows such as `TikTok | Software Engineer Intern ... - 2027 Summer`. |
| nyc-jobs | finance-economics | no (network) | SKIP (by design) / blocked | The daily and backfill run the feed only for a preset that carries `sources.nyc_jobs` (policy-government), so with software-cs plus finance-economics it is not in the step list even when enabled. By hand, `node plugins.mjs run nyc-jobs`: `plugin egress: cannot resolve data.cityofnewyork.us (dash) getaddrinfo ENOTFOUND`: the plugin's egress guard resolves the host locally and the container has no DNS outside the proxy, so blocked by network policy. |
| usajobs (off by default) | both | no (key-gated) | SKIP | Not enabled; no `USAJOBS_API_KEY` in `.env`, and the presets carry no `sources.usajobs`. |
| alert-mail | both | no (Chrome) | SKIP | Needs a real student's Chrome sign-in: `alert-mail skipped (chrome_in_schedule is not yes)`. |
| ats-sweep started | both | no (network) | PASS | Backfill: `ats-sweep staged (started (pid ...); it runs for hours on its own)`. That detached sweep had no proxy env, so it was stopped and run again small, below. |
| ATS sweep auto-add, run twice (`--limit 60 --ats greenhouse,lever,ashby`) | both | no (network) | PASS | Run 1: `ats-sweep: 4 board(s) added to portals.yml (student-pack sweep_companies block)`, `180 boards read, 21 matching postings, 10 board proposal(s)`; `diff` shows only the marked block added (`# student-pack:start sweep_companies` ... `:end`), 4 rows in `data/sweep-added.tsv`. Run 2: `no board passed the audit with 2 or more matches this week`, portals.yml byte-identical, ledger still 4 rows, 0 duplicate keys, 0 duplicate careers_url in tracked_companies. |
| Run-health lines in the digest | both | no | PASS | First daily digest: `## Run health` / `- no scheduled run recorded yet`; second: `## Run health` / `- no problem found` after `data/student-runs.tsv` held `daily ok`, `fresh ok`. Health line: `health 2026-12-04: FAIL | applied 0 | replies 0 | failed steps 1 | ...` (the step is the scan's network-blocked boards). |
| Hourly job holds submits with no approved items | both | no | PASS | `scheduled.mjs --fresh`: `autopilot: waiting: chrome_in_schedule is not yes, so ... approved applications wait for a session`; the daily autopilot: `prepare applications: no ranked rows today; no apply batch`. |
| Gmail, LinkedIn, Handshake sign-ins | both | no (Chrome) | SKIP | Needs a real student's Chrome sign-in (`setup automation Chrome: not yet`, `setup sign-in LinkedIn: not yet`). |

Only a network-blocked source row, a key-gated feed or a Chrome row is FAIL or SKIP, each with its evidence. Quoted output keeps its words; an em dash in it is written `(dash)` for the typography lint.

## Counts and digest excerpts

| Preset | Source | Staged | Digest excerpt |
|---|---|---|---|
| both | github-lists (backfill) | 6872 new rows | `14 list(s) read in 4 runs, 7803 eligible postings, 6872 new rows, 287 already in queue from another list` |
| both | scan (daily) | 3057 new | `scan: ok (Scanning 164 companies; 0 local parser; 5 skipped (dash) no provider matched via providers)` |
| both | fresh-scan (hourly) | 1744 new | `fresh-scan: 1744 new row(s)` |
| both | bigtech-feed | 0 | `amd 35 read, 0 match your fields (US, early career), 0 new` |
| both | ats-sweep (auto-add) | 4 boards | `Weekly ATS sweep added 4 board(s) to portals.yml (sweep_companies block)` |
| both | Pending after the second daily | 664 rows | `- Pending rows: 664`, `- backlog: 664 rows wait for triage (daily triage budget 100)`; by source: github lists 542, scan 71, fresh-scan 51 |

## Findings

- Fixed (ceebf36): with the 25-a-week cap used up, `addSweepBoards` said `no board passed the audit`; it now says
  `weekly cap of 25 reached (N added in the last 7 days); M board(s) passed the audit and were held by the cap`.
- Fixed (d60ef9e): the backfill ran the scan without ingestSteps' flag, so a failed scan's line showed only its first
  stderr line (`[19:01:13] scan: 25/160 sources done`) and dropped the board-error line; it now carries
  `scan: N boards failed: ...`.
- Not changed, for a decision: the weekly sweep counts matches with the portals.yml title filter, which has no
  seniority or early-career term, so boards can be auto-added on senior postings (sample titles in the proposals:
  `Senior Data Scientist`, `Senior Software Engineer`); prefilter drops those rows later, but the board stays in the scan.
- Not changed, for a decision: the digest's `tokens today (an estimate): about 233,002 tokens` is a projected day
  (triage, covers, outreach drafts) shown on a day with no model call and outreach off, next to `usage 0/180 calls`.

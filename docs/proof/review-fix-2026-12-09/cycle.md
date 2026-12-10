# Review fix 2026-12-09, F-03 recruiting cycle (owner decision 2026-12-10)

Decision: a company+title applied to or rejected in an earlier recruiting cycle no longer blocks the same company+title
posted in the current cycle. A cycle is 12 months from `recruiting_cycle_start` (MM-DD, default `"08-01"`). A tracker
row blocks a company+title only when its Date falls in the current cycle; a row with no parseable date keeps blocking;
the tracker row's own URL still blocks its exact posting.

All runs below use fixture data in temp folders, fake companies and hosts, no network.

## Ledger

| id | repo | status | commit | test | proof line |
| --- | --- | --- | --- | --- | --- |
| F-03 | both | fixed (owner decision 2026-12-10) | K a7bf564, P 9b6e14c0 | K `tests/scripts/review-fix-2026-12-10-cycle.test.mjs` (7/7), P `local/v2/tests/scripts/review-fix-cycle.p16.mjs` via `alert-plan.test.mjs` (5/5) | K merge-post `"dupUrl":1,"dupCT":2,...,"added":2` (was `"dupCT":4,"added":0`); P merge-staging `duplicate company+title=2` / `added to Pending: 2` (was `=4`) |

## Where it lives

- Shared (byte-identical in pack `lib/shared/` and personal `local/v2/shared/`, SHA256SUMS regenerated):
  `job-filters.mjs` adds `DEFAULT_CYCLE_START`, `CYCLE_START_RE`, `cycleStart(today, start)`, `inCycle(date, from)`, and a
  `cycleFrom` option on `trackerIndex` that keeps earlier-cycle rows out of `applied` (company+title) while
  `appliedUrls` keeps every applied row. `CYCLE_START_RE` accepts only days the month has (`02-29` allowed).
  `applied-row.mjs` `recordApplied({ cycleFrom })` returns `failed` with `earlierCycle: true` when merge-tracker.mjs
  matches the submit to a row dated before the cycle, instead of `kept` (or moving that row with set-status).
- Pack: `recruiting_cycle_start` in `templates/student.defaults.yml` and the `lib/config.mjs` schema;
  `scripts/merge-post.mjs` (plan/mergePost `cycleStart`; main reads `recruiting_cycle_start` on every run, `--today`
  included, falling back to `"08-01"` with a warning when the config cannot be read there; `--cycle-start MM-DD`
  overrides it). Every merge caller passes only `--today` and gets the configured value that way: `lib/ingest.mjs`
  ingestSteps (used by `scripts/daily.mjs`, `scripts/first-run.mjs` and `scripts/backfill.mjs`), backfill's own
  merge-post step, and `scripts/inbox-pass.mjs`. `scripts/applied.mjs` passes the cycle's first day to the shared
  `recordApplied`. `scripts/daily-triage.mjs` freeFilters and knownPostings; docs `docs/usage.md`, `CHANGELOG.md`.
- Personal: `recruiting_cycle_start` in `local/v2/templates/v2.defaults.yml` and `lib/personal-config.mjs` VALIDATORS;
  `scripts/merge-staging.mjs` (plan/mergeStaging `cycleStart`; main reads `--root`'s config through
  `configuredCycleStart`, which falls back to `"08-01"` with a warning when the config fails to load);
  `scripts/applied.mjs` passes the cycle's first day to the shared `recordApplied`;
  `scripts/daily-triage.mjs` dailyTriage and knownPostings; `local/v2/README.md`.

## Fixture

`data/applications.md` (today 2026-12-10, so the cycle starts 2026-08-01):

```
| 1 | 2026-02-15 | Globex | Software Engineering Intern | Applied  | .../globex/jobs/100 |   last cycle
| 2 | 2025-11-03 | Globex | Data Intern                 | Rejected | .../globex/jobs/101 |   last cycle
| 3 | 2026-09-20 | Globex | QA Intern                   | Applied  | .../globex/jobs/102 |   this cycle
| 4 |            | Globex | ML Intern                   | Applied  | .../globex/jobs/103 |   no date
```

Staged: Greenhouse /200 Software Engineering Intern, /201 Data Intern, /202 QA Intern, /203 ML Intern, and /100
(the tracker row 1 URL itself).

## Live runs (real merge scripts)

Pack, `node scripts/merge-post.mjs --root $T --data-dir $T/data --today 2026-12-10`:

```
before (origin/main, --dry-run): {"staged":5,"dupUrl":1,"dupCT":4,"workdayRepost":0,"blacklisted":0,"malformed":0,"joined":0,"flagged":0,"added":0}
after:                           {"staged":5,"dupUrl":1,"dupCT":2,"workdayRepost":0,"blacklisted":0,"malformed":0,"joined":0,"flagged":0,"added":2}
## Pending
- [ ] https://job-boards.greenhouse.io/globex/jobs/200 | Globex | Software Engineering Intern | Remote | note: src=github-lists
- [ ] https://job-boards.greenhouse.io/globex/jobs/201 | Globex | Data Intern | Remote | note: src=github-lists
```

Personal, `node local/v2/scripts/merge-staging.mjs --root $T` (local day 2026-12-10):

```
before (main, --dry-run): dropped: duplicate url=1, duplicate company+title=4, duplicate workday req=0, blacklisted=0, malformed=0
after:                    dropped: duplicate url=1, duplicate company+title=2, duplicate workday req=0, blacklisted=0, malformed=0
                          added to Pending: 2   (/200 and /201, as above)
with data/v2/config.yml recruiting_cycle_start: "01-01" (--dry-run, fresh copy):
                          dropped: duplicate url=1, duplicate company+title=3, ...   (the February row is in that cycle)
```

Last-cycle titles (/200, /201) queue; this-cycle QA Intern and undated ML Intern stay blocked (dupCT 2); the exact
URL /100 stays blocked (dupUrl 1).

## Triage (regression tests on the real code paths)

- K `freeFilters` (fixture above, Lever copies of the four titles): keep `jobs.lever.co/globex/1`, `/2`; FAIL `/3`
  (`duplicate of .../globex/jobs/102`) and `/4` (`duplicate of .../globex/jobs/103`); a Pending row at the Rejected row's
  own URL `/101` FAILs `rule applied: already applied (#2)`.
- P `daily-triage main` with a fake runner: `TRIAGE: PASS` for `jobs.lever.co/globex/1` and `/2`;
  `TRIAGE: FAIL | https://jobs.lever.co/globex/3 | 0.0/5 | duplicate of https://job-boards.greenhouse.io/globex/jobs/102`;
  `TRIAGE: FAIL | https://jobs.lever.co/globex/4 | 0.0/5 | duplicate of https://job-boards.greenhouse.io/globex/jobs/103`;
  `/101` FAILs `rule applied: already applied (#2)`.
- With the cycle check disabled (inCycle forced true), 5 of 7 K tests and 4 of 5 P tests fail, so they guard the change.

## Tests and checks

- K `node --test --test-concurrency=1 tests/scripts/review-fix-2026-12-10-cycle.test.mjs tests/scripts/review-fix-2026-12-09-g2.test.mjs tests/shared/job-filters.test.mjs tests/scripts/merge-post*.test.mjs tests/lib/config*.test.mjs tests/scripts/backfill.test.mjs tests/scripts/settings.test.mjs`: 94 pass, 0 fail.
- K `tests/ops/daily-triage*.test.mjs tests/scripts/fix-all-2026-12-08-g3.test.mjs`: 103 pass, 0 fail. K `npm run lint`: clean.
- P `alert-plan.test.mjs daily-triage.test.mjs m003-review-fixes*.test.mjs personal-config*.test.mjs` (with the
  merge-staging and backfill p-files): 222 pass, 0 fail. P `npm run lint`: 2678 files pass the syntax check.
- `node local/v2/tools/sync-shared.mjs --from <pack> --check`: identical.

## Left as is

- A submit of a reopened title whose last-cycle tracker row has no URL or only an aggregator URL is not recorded
  automatically: merge-tracker.mjs (upstream) cannot tell the two applications apart without different req ids, so
  `applied.mjs` stops with the instructions above rather than filing it under the old row.

- A Skipped or Processed pipeline.md row has no date, so a last-cycle posting still sitting there can still FAIL this
  cycle's same-title posting on another employer board at triage (same board is a different opening and passes).
  The decision covers tracker rows; pipeline rows are not cycle-aware.
- pack preset `recruiting_calendar.rollover_month` was not reused: it is a month only, lives in the presets, which
  personal does not have, and decides which internship terms are in play, not when a title reopens.

## Round 2 (QR 2026-12-10)

| QR item | repo | status | test | proof line |
| --- | --- | --- | --- | --- |
| MUST 1: daily/first-run/backfill (ingestSteps) and inbox-pass ignored `recruiting_cycle_start` | K | fixed: merge-post reads the key with `--today` | K cycle test `daily ingest merge-post ...` (fails on the round-1 merge-post: actual dupCT 0) | `--today`, config `01-01`: before `"dupCT":0,...,"added":1`, after `"dupCT":1,...,"added":0` |
| SHOULD 2: unreadable config stops the merge | P (and K merge-post with `--today`) | fixed: default `08-01` with a warning, merge runs | P p16 `cycle merge-staging CLI: a config.yml that fails to load ...`; K same ingest test | P `merge-staging: config not read (config usage_cap.calls_per_day: must be a whole number of 1 or more); using recruiting_cycle_start 08-01` then `added to Pending: 1`; K `merge-post: config not read (config usage_cap: expected a map); using recruiting_cycle_start 08-01` then `"added":1` |
| SHOULD 3: submit filed under an earlier-cycle row reported "kept" | both (shared `applied-row.mjs`) | fixed: `failed`, exit 1, names the row and what to do; upstream merge-tracker.mjs untouched | K cycle test `applied row: ...` (scripted dry run); P p16 `cycle applied: ...` (real merge-tracker.mjs; fails on the round-1 code with `kept at Rejected`) | see below |
| SHOULD 4: "Where it lives" missed ingest and inbox-pass | both proofs | fixed | - | section above |
| COULD: impossible MM-DD | both (shared `job-filters.mjs`) | fixed | K cycle test `config: recruiting_cycle_start rejects a day the month does not have`; P p16 same name | K `02-30` in config: `config recruiting_cycle_start: value has the wrong format` |

Fixture for the applied runs: `| 1 | 2025-11-03 | Globex | Data Intern | ... | Rejected | ... | |` (no URL) and
`| 2 | 2025-10-01 | Globex | QA Intern | ... | Rejected | ... | https://www.linkedin.com/jobs/view/9 |`, submit of
Greenhouse `/201` and `/202`, today 2026-12-10, real merge-tracker.mjs (the output's em dash is written `-` here).

```
before: tracker: #1 Globex - Data Intern kept at Rejected (already Applied or later)          exit 0
after:  tracker: the Applied row for Globex - Data Intern was not written (merge-tracker.mjs matches it to #1 dated
        2025-11-03, an application from an earlier recruiting cycle, which is left as is; give #1 and this posting
        different req or job ids in Notes, which merge-tracker.mjs keeps apart); then add it with a tracker-additions
        TSV and merge-tracker.mjs, not set-status.mjs                                         exit 1
        (same for #2, the aggregator-URL row; the tracker file is unchanged)
old row with an employer URL instead: tracker: added #3 Globex - Data Intern as Applied      exit 0
advice checked: old row Notes `req R-111`, TSV notes `req R-222` -> merge-tracker.mjs --dry-run `➕ Add #9: Globex - Data Intern (N/A)`
```

Round-2 checks: K `node --test --test-concurrency=1` on the cycle, merge-post*, backfill, config*, g2/g7 and
applied-row test files: 138 pass, 2 skipped (real-upstream cases, which pass 10/10 with
`CAREER_OPS_UPSTREAM_DIR` set to a personal checkout), 0 fail; daily, first-run, inbox-pass, ingest and related test
files: 346 pass, 0 fail. P `alert-plan.test.mjs` (p16 included) and the other test files importing applied, merge-staging
or the shared modules: 312 pass, 0 fail. `npm run lint` clean in both; `sync-shared --check`: identical.

## Owner Mac checks

- None needed: the change is pure file logic. The next scheduled daily merge on the Mac uses the default `"08-01"`
  unless `recruiting_cycle_start` is set in `data/v2/config.yml`.

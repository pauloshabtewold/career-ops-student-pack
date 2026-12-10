# Review fix 2026-12-10, group g1-finding (pack)

Items: FD-01, FD-02, FD-03 with the difference FD-D1, FD-04. Drivers are in `/tmp/g1-finding/` (not committed); each
runs the real pack code from the main worktree (origin/main 26d6b36) and from the branch fix-r4-g1-finding, on temp data
under `/tmp/g1-finding/`, with fetch stubbed. No network, no account, nothing sent.

## FD-01: the github-lists first-run cap counts only rows the host admits

Fix: `plugins/github-lists/_admit.mjs` runs upstream's own admission gate (`lib/admission-gate.mjs` with the data
root's `portals.yml`, the same gate `plugins.mjs admitPluginJobs` applies after the hook returns) in a child process in
the upstream checkout. `index.mjs` counts `firstRunMax` only over the first-read rows the gate admits; the rows it would
drop are returned unseeded, so the host drops them now and judges them again on a later run.

Run: `CAREER_OPS_ROOT=/tmp/g1-finding/k-live/<v> node /tmp/g1-finding/k-lists.mjs <pack worktree> <upstream> <data root>`.
The driver copies the plugin into `<upstream>/plugins.local/github-lists` as `install.mjs` does (upstream: a clean
career-ops 1.40.0 worktree, inside compat.json), runs `ingest` twice with `firstRunMax: 3` over a stub list of 9 rows
(6 newest in Seattle, 3 older in Austin), and passes each result to upstream's real `admitPluginJobs` with
`portals.yml` `location_filter.allow: [Austin]`. The driver removes the copy afterwards.

Before:

```
plugin: github-lists: first read of list-a, 6 older row(s) marked seen and not queued (at most 3 new rows from first reads per run)
run 1: plugin returned 3, host admitted 0 {"admitted":0,"seen":0,"blacklisted":0,"title":0,"location":3}
run 2: plugin returned 3, host admitted 0 {"admitted":0,"seen":0,"blacklisted":0,"title":0,"location":3}
seeded forever: .../seattleco0/jobs/400 .../seattleco1/jobs/401 .../seattleco2/jobs/402 .../austinco0/jobs/500 .../austinco1/jobs/501 .../austinco2/jobs/502
```

After:

```
run 1: plugin returned 9, host admitted 3 {"admitted":3,"seen":0,"blacklisted":0,"title":0,"location":6}
  admitted: Austin Co 0 | Austin, TX
  admitted: Austin Co 1 | Austin, TX
  admitted: Austin Co 2 | Austin, TX
run 2: plugin returned 9, host admitted 3 ...
seeded forever: none
```

(Run 2 admits the same three because the driver does not append to the pipeline; the real host appends them to
pipeline.md and scan-history, so its seen check drops them on the next run.)

## FD-03 / FD-D1: the backfill raises the github-lists first-run cap

Fix: the plugin reads `STUDENT_FIRST_RUN_MAX` when `ctx.firstRunMax` is not given (the host passes no option to a
hook). `lib/ingest.mjs ingestSteps` sets it from a new `firstRunMax` option, and `scripts/backfill.mjs` passes
`backfill.first_run` (2000 by default, the personal value; `backfillFirstRun` refuses a bad value naming the key). The
wrong comment ("has no per-run row cap") is replaced.

Run 1: `node /tmp/g1-finding/k-backfill.mjs <pack worktree> <temp root>` runs the real `backfill()` with a runner that
records each child and the env it would get (no child started). Run 2:
`STUDENT_FIRST_RUN_MAX=2000 node /tmp/g1-finding/k-first-run-env.mjs <pack worktree> <dir>` runs the plugin over a
stub list of 250 new rows with no `ctx.firstRunMax`.

Before: `run 1 children: plugins.mjs(STUDENT_FIRST_RUN_MAX=unset), ...` and
`plugin returned 200 of 250 new rows` / `50 older row(s) marked seen and not queued`.

After: `run 1 children: plugins.mjs(STUDENT_FIRST_RUN_MAX=2000), ...` and `plugin returned 250 of 250 new rows`.

## FD-02: a rerun after a complete attempt that found nothing runs every source

Fix: a backfill that reaches the end without new Pending rows writes its progress file with `complete: true`; a
progress file marked complete is not resumed. The file is still kept (FD-10 in review-deferred.md is untouched).

Run: the same `k-backfill.mjs` driver, two runs on one day; every child exits 0 and stages nothing.

Before:

```
run 1 children: plugins.mjs(...), fresh-scan.mjs, bigtech-feed.mjs, scan.mjs, merge-post.mjs
  backfill: ... no finding source staged, ...; the next plain first-run.mjs runs the backfill again, ...
run 2 children: fresh-scan.mjs, merge-post.mjs
  backfill: resuming; staged by an earlier run: github-lists, bigtech-feed, scan
```

After:

```
run 2 children: plugins.mjs(STUDENT_FIRST_RUN_MAX=2000), fresh-scan.mjs, bigtech-feed.mjs, scan.mjs, merge-post.mjs
```

## FD-04: a Handshake search row noted check=url is held until it has its own link

Fix: `lib/handshake-links.mjs awaitsHandshakeLink` (check=url and the URL is still the Handshake search) and
`scripts/daily-triage.mjs freeFilters` leave such a row untriaged and out of the day's selection, with a digest line.
Untriaged rows never reach rank-queue, batch or fill-plan. `modes/handshake.md` says so. Once the student puts the
`joinhandshake.com/jobs/<id>` link on the row, it is triaged even with the old note left on it.

Run: `node /tmp/g1-finding/k-handshake.mjs <pack worktree> <temp root>` stages the exact row `scripts/inbox.mjs`
writes for an alert job without an id, runs the real `merge-post.mjs` CLI, then calls `freeFilters` (the step before
any fetch or model call).

Before: `triage would fetch and score: https://app.joinhandshake.com/stu/postings?query=Data%20Intern%20Globex, https://jobs.lever.co/hooli/1`

After: `triage would fetch and score: https://jobs.lever.co/hooli/1` and `waiting for a posting link: 1`

A full `daily-triage.mjs` run was not used for this proof: on main it would fetch the Handshake page and call the
agent.

## Tests

`tests/scripts/review-fix-2026-12-10-g1.test.mjs`, 6 tests. Written first: with only `_admit.mjs` added, all 6
failed at their target assertions; with the `index.mjs` change reverted, the 3 plugin tests fail again. All 6 pass on
the branch.

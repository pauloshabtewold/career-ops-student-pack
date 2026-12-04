# Job-finding parity, live acceptance (student)

Status: not run yet. The live run fills in the Result and Evidence cells below, the counts and the digest excerpts;
until then every row reads `not run`.

The run is a student's: a fresh upstream career-ops clone, the pack installed into it with `install.mjs`, the interview
answers from the fixture files, two presets run one after the other (software-cs, then finance-economics). No personal
data goes into this file: counts, command lines and digest excerpts from the fixture student only.

## Commands

```
git clone https://github.com/santifer/career-ops <temp clone>
# copy the pack into <temp clone>/student, then from <temp clone>:
node student/install.mjs --yes
node student/scripts/first-run.mjs --dry-run
node student/scripts/first-run.mjs
node student/scripts/daily.mjs
node student/scripts/scheduled.mjs --fresh
node --test tests/shared/schedule-parity.test.mjs tests/scripts/schedule-parity-pack.test.mjs
```

The first plain first run runs the backfill once; the backfill marker in the student data folder is written at its end only when Pending gained rows, otherwise the next plain run runs it again.

## Acceptance

| Check | Preset | Must pass | Result | Evidence |
|---|---|---|---|---|
| Zero submits and sends: the action log has no submit or send row | both | yes | not run | |
| Schedule parity test | - | yes | not run | |
| Backfill completes, run by the first plain first run | both | yes | not run | |
| At least one finding source stages more than 0 rows | both | yes | not run | |
| Triage rows used vs the first-run budget | both | no | not run | |
| github-lists | both | no (network) | not run | |
| fresh-scan boards | both | no (network) | not run | |
| scan | both | no (network) | not run | |
| bigtech-feed (Apple, AMD; TikTok off) | both | no (network) | not run | |
| nyc-jobs | finance-economics | no (network) | not run | |
| usajobs (off by default) | both | no (key-gated) | not run | |
| alert-mail | both | no (Chrome) | not run | |
| ats-sweep started | both | no (network) | not run | |

Only a network-blocked source row or a key-gated feed may be FAIL or SKIP, each with its evidence (the blocked host and
the proxy's refusal line, or the missing key).

## Counts and digest excerpts

| Preset | Source | Staged | Digest excerpt |
|---|---|---|---|
| (filled in by the live run) | | | |

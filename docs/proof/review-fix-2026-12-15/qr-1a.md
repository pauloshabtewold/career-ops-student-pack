# Review fix 2026-12-15, gate qr-1a (pack)

Live proof for QR1A-1, QR1A-2, QR1A-3, QR1A-5 and QR1A-6 (QR1A-4 is personal only: the pack has no judge command).
Each block runs the real scripts on fixture data in temp dirs (invented companies and URLs). No network: merge-post
gets a stubbed fetch (a robots.txt that refuses everything for QR1A-2, a fetch that throws for QR1A-3), fail-audit
reads saved job text only. "Before" is 39357a2 (the g1/g5 fix head, archived at /tmp/qr8a/k); "after" is branch qr8-a.

## QR1A-1: recheck over three months, student-cycle.json rewritten before each run (`fail-audit.mjs recheck --n 2`)

```
node /tmp/qr8a/scripts/k-starve.mjs <tree>
```

Before (the version changes with every cycle rewrite, so the same two rows are read each time):

```
2026-12-01 {"rechecked":2,"reopened":0,"kept":2} rows read: 5702,5703
2026-12-08 {"rechecked":2,"reopened":0,"kept":2} rows read: 5702,5703
2026-12-15 {"rechecked":2,"reopened":0,"kept":2} rows read: 5702,5703
```

After:

```
2026-12-01 {"rechecked":2,"reopened":0,"kept":2} rows read: 5702,5703
2026-12-08 {"rechecked":1,"reopened":0,"kept":1} rows read: 5701
2026-12-15 {"rechecked":0,"reopened":0,"kept":0} rows read:
```

## QR1A-2: two short links on a host whose robots.txt refuses (mergePost)

```
node /tmp/qr8a/scripts/k-twin-short.mjs <tree>
```

Before:

```
{"staged":2,"dupUrl":0,"dupCT":1,...,"added":1,...}
Pending: https://go.vansh.nyc/aus Austin, TX
```

After:

```
{"staged":2,"dupUrl":0,"dupCT":0,...,"added":2,...}
Pending: https://go.vansh.nyc/aus Austin, TX ; https://go.vansh.nyc/sea Seattle, WA
```

## QR1A-3: needs-url alert jobs on two days, extid 4001 Menlo Park then extid 4002 Seattle (mergePost)

```
node /tmp/qr8a/scripts/k-flag-cities.mjs <tree>
```

Before: `"dupCT":1,...,"flagged":0`, Flagged holds `Menlo Park, CA` only.

After: `"dupCT":0,...,"flagged":1`, Flagged holds `Menlo Park, CA ; Seattle, WA`. A repeat of extid 4001 is still
dropped (test `QR1A-3` in tests/scripts/review-fix-2026-12-15-qr1a.test.mjs).

## QR1A-5: `fail-audit.mjs recheck --weekly --dry-run`

```
node /tmp/qr8a/scripts/k-weekly-dry.mjs <tree>
```

Before:

```
stdout: {"rechecked":1,"reopened":1,"kept":0} code 0
pipeline changed by --dry-run: true
mark written: true audit log written: true
```

After:

```
stdout: {"rechecked":1,"reopened":1,"kept":0} code 0
pipeline changed by --dry-run: false
mark written: false audit log written: false
```

## QR1A-6

RULE_FILES now lists lib/shared/metros.mjs, lib/presets.mjs, lib/job-prefs.mjs and scripts/daily-triage.mjs beside the
earlier five; checked by test `QR1A-6`.

# Phase 6 proof: job finding

The automation Chrome was retired on 2026-12-07: `scripts/chrome.mjs`, `lib/cdp.mjs`, `lib/gmail-chrome.mjs`, `scripts/gmail.mjs` and `tools/schedule-probe.mjs` are gone, and browser work runs in the student's own Chrome through Claude in Chrome (`docs/browser.md`). This record is kept as it was run.

Run on 2026-12-03 in a cloud container (Linux, no Chrome, no Gmail sign-in). Every run used a temp root and the
synthetic fixtures in `tests/fixtures/alerts/` and `tests/fixtures/lookalike/`; no real student data.

## Alert parsers, all four senders

`parseAlertEmail` from `lib/shared/alert-parsers.mjs` on each fixture:

```
linkedin   linkedin   3 jobs  Northwind Robotics / Blue Heron Analytics / Cedar Grid Systems, ids 4100000001-3
indeed     indeed     2 jobs  Gamma Ledger LLC (jk 1a2b3c4d5e6f7a8b), Harbor Point Health (jk 9f8e7d6c5b4a3f2e)
handshake  handshake  2 jobs  Delta Fieldworks (9100001), Echo Valley Instruments (9100002, from a base64 tracked link)
glassdoor  glassdoor  2 jobs  Foxglove Labs (1009500000001), Granite Peak Software (1009500000002)
linkedin-text-only    2 jobs  Ironwood Payments (4200000011), Juniper Ridge Media (4200000012), no anchors
```

The same fixtures through the inbox step (connector backend) and through `scripts/alert-mail.mjs` with a fake Chrome
are covered by `tests/ops/inbox-alerts.test.mjs` and `tests/scripts/alert-mail.test.mjs`; `readAlerts` runs the real
Gmail page scripts against fake pages in `tests/lib/gmail-chrome-alerts.test.mjs`. The live Gmail read is an owner step.

## LinkedIn rotation over 5 searches

`tests/ops/fresh-scan-rotation.test.mjs` runs `freshScan` for seven simulated hours with five `linkedin_searches`: one
page an hour, the searches read in turn 1-5 then 1-2, and a guard that says no stops the read before `budget.mjs` and
leaves the rotation where it was. Each read looks back to that search's own last read (`lib/shared/search-rotation.mjs`
`searchWindow`: one rotation for a first read, else the gap plus 10 minutes, at least an hour and at most a day), so five
rotating searches miss no hour: the test checks `f_TPR` r18000 for the first five reads and r18600 after. The personal
repo ran the same rotation for eight hours from a script (career-ops-personal `local/v2/proof/phase6/rotation.txt`).

## GitHub list feed

The pack's `plugins/github-lists/` is unchanged in this phase. Its copy in career-ops-personal ran against the real public
lists on raw.githubusercontent.com: 8 lists read, 0 failed, 12077 eligible rows (career-ops-personal
`local/v2/proof/phase6/github-feed.txt`).

## Weekly ATS sweep

The personal port of `scripts/ats-sweep.mjs` ran the real upstream `scan-ats-full.mjs` on a 60-board Greenhouse subset:
the dataset was read, every board API was refused by the container's egress proxy, and the report said no proposals. A
second run with a saved sweep JSON and the real `audit-portals.mjs` gave 2 proposals with audit verdict `error` (same
proxy), so the portals.yml paste block stayed empty. Here the flow is covered by `tests/scripts/ats-sweep.test.mjs`, which also checks that a sweep the time limit stops
(scan-ats-full's partial JSON, `stoppedEarly`) is reported as partial with how many boards it read and no resume promise
(the dry run keeps no checkpoint), that the board families (`SWEEP_FAMILIES`) start at a different one each week, and
that the lock is exclusive and goes stale after the time limit plus an hour.

## Look-alike companies

`node scripts/lookalike.mjs --root <tmp> --data-dir <tmp>/data --today 2026-12-06` on the lookalike fixtures:

```
lookalike: 2 suggestion(s) from 3 liked companies; data/lookalike-suggestions.md
1. Kite Automation: like Northwind Robotics (shared: robotics, firmware, fresh-greenhouse)
2. Granary Data: like Larkspur Payments and Blue Heron Analytics (shared: backend, platform, data)
```

Since the review, a company in `data/blacklist.md` (merge-post's matcher) or a scan-history row skipped as blacklisted is
never suggested (`tests/scripts/lookalike.test.mjs`).

## Review fixes (2026-12-03)

Each has a test that failed before the fix: the rotation window (`tests/shared/search-rotation.test.mjs`,
`tests/ops/fresh-scan-rotation.test.mjs`); twenty LinkedIn invitations and messages before an alert, a reached read cap
of 50 and the count of messages with no parsed job (`tests/scripts/alert-mail.test.mjs`); a Gmail sign-in page reported
instead of read as no mail (`tests/lib/gmail-chrome-alerts.test.mjs`); a partial sweep, the weekly family rotation and
the lock (`tests/scripts/ats-sweep.test.mjs`); two proposals for one company on two boards each keeping their own audit
row (`tests/shared/board-proposals.test.mjs`); a blacklisted look-alike (`tests/scripts/lookalike.test.mjs`). A job link
on a foreign host still stages only the canonical LinkedIn URL (`tests/shared/alert-parsers.test.mjs`).

Re-review R1 (2026-12-03): the rotation state keeps `lastOk` beside `lastRead`, so a logged read whose page fails moves
the turn while that search's next window still starts at its last good read (`tests/shared/search-rotation.test.mjs`,
`tests/ops/fresh-scan-rotation.test.mjs`: windows `r3600`, `r4200`, then `r7800` after a failed hour). Left as
documented limits: R2 (one page per read, so a broad search with more than a page of cards in its window misses the
older ones), R3 (the non-alert LinkedIn sender list is fixed; the cap-reached line shows when it matters) and R4 (two
sweeps finding the same stale lock at the same moment can both remove it).

## Greenhouse first_published (phase 1)

`lib/ats-boards.mjs` line 42 reads `iso(j.first_published ?? j.updated_at)`; `tests/lib/ats-boards-posted.test.mjs` covers it (personal: `local/v2/tests/scripts/fresh-scan.test.mjs`).
A live board read could not run here (board APIs refused by the proxy), so the live check stays an owner step.

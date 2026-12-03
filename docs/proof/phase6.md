# Phase 6 proof: job finding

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
leaves the rotation where it was. The personal repo ran the same rotation for eight hours from a script
(career-ops-personal `local/v2/proof/phase6/rotation.txt`).

## GitHub list feed

The pack's `plugins/github-lists/` is unchanged in this phase. Its copy in career-ops-personal ran against the real public
lists on raw.githubusercontent.com: 8 lists read, 0 failed, 12077 eligible rows (career-ops-personal
`local/v2/proof/phase6/github-feed.txt`).

## Weekly ATS sweep

The personal port of `scripts/ats-sweep.mjs` ran the real upstream `scan-ats-full.mjs` on a 60-board Greenhouse subset:
the dataset was read, every board API was refused by the container's egress proxy, and the report said no proposals. A
second run with a saved sweep JSON and the real `audit-portals.mjs` gave 2 proposals with audit verdict `error` (same
proxy), so the portals.yml paste block stayed empty. Here the flow is covered by `tests/scripts/ats-sweep.test.mjs`.

## Look-alike companies

`node scripts/lookalike.mjs --root <tmp> --data-dir <tmp>/data --today 2026-12-06` on the lookalike fixtures:

```
lookalike: 2 suggestion(s) from 3 liked companies; data/lookalike-suggestions.md
1. Kite Automation: like Northwind Robotics (shared: robotics, firmware, fresh-greenhouse)
2. Granary Data: like Larkspur Payments and Blue Heron Analytics (shared: backend, platform, data)
```

## Greenhouse first_published (phase 1)

`lib/ats-boards.mjs` line 42 reads `iso(j.first_published ?? j.updated_at)`; `tests/lib/ats-boards-posted.test.mjs` covers it (personal: `local/v2/tests/scripts/fresh-scan.test.mjs`).
A live board read could not run here (board APIs refused by the proxy), so the live check stays an owner step.

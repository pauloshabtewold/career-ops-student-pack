# Preset audit

Counts only. No company rows, no URLs. The counts come from a manual authoritative audit run of upstream `audit-portals` against each preset's seed list (procedure in `docs/maintenance.md`). The monthly workflow opens issues and does not edit this file.

Audit date: 2026-11-16
Upstream version: 1.40.0

Every named preset was audited in this run. The education, healthcare and trades-operations presets were added after it and show `-` until the next audit. Seeds added after it carry `unverified: true` and ship disabled until that audit checks their robots.txt and sign-in: 2 in software-cs and 4 in nursing, which their rows count in Seeds but not in the audit columns. The 18 big-employer seeds added to software-cs after it are also counted in Seeds and not yet in the audit columns.

| Preset | Seeds | ok | small | empty | error | no-provider | removed |
|---|---|---|---|---|---|---|---|
| software-cs | 121 | 99 | 2 | 0 | 0 | 0 | 0 |
| mis-business-analytics | 72 | 61 | 1 | 0 | 0 | 10 | 0 |
| finance-economics | 75 | 68 | 2 | 0 | 0 | 5 | 0 |
| accounting | 97 | 88 | 0 | 0 | 0 | 9 | 0 |
| engineering-mech-elec | 96 | 83 | 1 | 0 | 0 | 12 | 0 |
| policy-government | 97 | 40 | 14 | 0 | 0 | 43 | 0 |
| supply-chain-operations | 74 | 67 | 2 | 0 | 0 | 5 | 0 |
| statistics-math-actuarial | 96 | 95 | 0 | 0 | 0 | 1 | 0 |
| marketing-business | 82 | 76 | 6 | 0 | 0 | 0 | 0 |
| consulting | 50 | 39 | 2 | 0 | 0 | 9 | 0 |
| cybersecurity | 82 | 80 | 2 | 0 | 0 | 0 | 0 |
| nursing | 80 | 76 | 0 | 0 | 0 | 0 | 0 |
| education | 50 | - | - | - | - | - | - |
| healthcare | 87 | - | - | - | - | - | - |
| trades-operations | 56 | - | - | - | - | - | - |
| byo-employer-list | 0 | - | - | - | - | - | - |

Meaning of the columns: `ok` returned postings, `small` returned very few, `empty` returned none, `error` failed to load, `no-provider` has a careers page upstream cannot read, `removed` was dropped from the preset during this audit because no readable board exists. Seeds with no provider are kept as manual-watch entries and carry `watch_only: true`; in every re-audited preset the no-provider count equals its watch-only count. Four boards that timed out in the 2026-10-30 batch run were audited again on their own and are counted as `ok`; one policy-government board that returned an intermittent 404 in the 2026-11-02 batch run returned postings on its own and is counted as `small`. The policy-government seed removed in the 2026-11-02 audit was an agency that has shut down. In the 2026-10-30 audit, 12 policy-government seeds pointed at a host whose robots.txt disallows bots and 2 accounting seeds were firms that merged into firms already listed; those were removed then. In the 2026-11-09 audit against 1.39.0, six boards returned more than upstream's new 10 MB response limit; their seeds carry `max_response_mb`, which `audit-portals.mjs` does not read, so they still audit as errors. A dry-run scan read all six without an error and they are counted as `ok`. Two boards that timed out in the batch run returned postings on their own and are counted as `ok`. Three seeds whose boards moved got their new board URL, and one watch-only seed became readable through a provider new in 1.39.0. In the 2026-11-16 audit against 1.40.0, two boards that timed out and one that returned a 502 in the batch run returned postings on their own and are counted as `ok`. One policy-government board read correctly but listed zero openings that day, confirmed at its API with and without the locale parameters 1.40.0 adds; it is counted as `small`. One employer that left its board in three presets is now watch-only, and one employer in two presets moved to a new board. Since 1.40.0 `audit-portals.mjs` applies `max_response_mb`, so capped boards audit with their raised limit.

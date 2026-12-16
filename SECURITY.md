# Security policy

Report a vulnerability privately with GitHub private vulnerability reporting: open the Security tab of this repository and choose Report a vulnerability. Never describe a vulnerability in a public issue or a pull request.

Say what you found, the steps to reproduce it and the version you ran. You will get an answer in a few days, and a fix is released as a new version.

The latest release is the supported version. Fixes are not backported to older releases, so run `node student/update.mjs` to get the current one.

The pack never asks for a password, a token or a card number, never sends mail the student did not approve (an approved outreach email goes out only as the exact item on an approved batch page, through its own send gate in a live session), and never submits an application without the student's yes. A report that shows one of those guarantees can be broken is the most useful kind.

The pack sends one thing on its own: once a day, anonymous counts (fixed count names and whole numbers, no names, companies, titles, links, text or ids) to the maintainer's metrics Worker. The whole notice comes first, in the first-run report or in the daily digest of the run that shows it, and that run sends nothing. `node student/scripts/metrics.mjs off` stops it, as does `CAREER_OPS_METRICS=off` in the `.env` file in the career-ops folder (the scheduled run that sends starts without a shell profile, so a shell export alone does not reach it). Both the sender and the Worker run the same check (`lib/shared/metrics-counts.mjs` `validateCounts`) and refuse any other shape. A way to make the pack send more than those counts is a vulnerability; please report it as above.

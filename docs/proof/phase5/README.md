# Phase 5 proof: after applying, and the anonymous metrics Worker

Run on 2026-12-03 in the cloud worktree `rework/p5`, on fake fixture companies in a temp data folder. Nothing was sent,
booked, submitted or deployed. The Worker ran on this computer only; no Cloudflare account exists for it yet.

## 1. Metrics Worker, run locally

`node --no-warnings docs/proof/phase5/worker-live.mjs` serves `tools/metrics-worker/worker.mjs`'s fetch handler on a
local port (node:http), backed by a real SQLite database built from `schema.sql` (a D1 stand-in with the same
`prepare`/`bind`/`batch` calls), then points the pack's own sender (`scripts/metrics.mjs` `sendDay`) at it.

```
GET /health: 200
valid counts: HTTP 204
valid counts again: HTTP 204
extra field (a company name): HTTP 400 {"error":"rejected","errors":["unknown field company"]}
unknown count name: HTTP 400 {"error":"rejected","errors":["unknown count resume_text"]}
negative and fractional numbers: HTTP 400 {"error":"rejected","errors":["count status_applied must be a whole number from 0 to 5000","count drop_pay must be a whole number from 0 to 5000"]}
text smuggled as a value: HTTP 400 {"error":"rejected","errors":["count status_applied must be a whole number from 0 to 5000"]}
a day a month back (review 7): HTTP 400 {"error":"rejected","errors":["day must be within 2 days before and 1 day after today"]}
a count over the per-key max (review 7): HTTP 400 {"error":"rejected","errors":["count status_applied must be a whole number from 0 to 5000"]}
not JSON: HTTP 400 {"error":"body is not JSON"}
wrong content type: HTTP 415 {"error":"content-type must be application/json"}
oversized body: HTTP 413 {"error":"body over 4096 bytes"}
GET /v1/counts: 405
first send, notice not yet shown: {"status":"notice"}
notice lines shown: 1; first: Metrics notice: once a day the pack sends anonymous counts (...) Sending starts on the next run.
sender: {"status":"sent"}
sender again same day: {"status":"already-sent"}
sender with CAREER_OPS_METRICS=off: {"status":"off","reason":"CAREER_OPS_METRICS is off"}
sender with no URL set: {"status":"off","reason":"no Worker URL is set"}
--- daily_counts ---
applications_new	2	1
drop_location	2	1
oa_open	1	1
score_4	2	1
status_applied	4	2
```

The table holds one row per day and count name (`total`, `reports`); no address, header or text is stored.
When this proof ran, `DEFAULT_METRICS_URL` in `scripts/metrics.mjs` was empty, so the pack sent nothing (the
"no URL set" line above). Since 2026-12-04 it points at the deployed Worker (`tools/metrics-worker/README.md`). The first `send` only shows the whole notice, writes
the marker and sends nothing (the first run of this proof wrote the marker by hand; the rerun after the review shows the notice path).

## 2. OA reminders, deadlines and the workload plan

`node scripts/after-apply.mjs ... --today 2026-12-03` with `after_apply.oa_hours: ["18:00-20:00"]`:

```
oa: Fabrikam Systems, SDET Intern due 2026-12-10 (read "within 7 days"); reminders arrival 2026-12-03, 3d 2026-12-07, 1d 2026-12-09. No help is given during an OA: answers, hints and code review wait until it is submitted.
oa: Contoso Analytics, Data Intern due 2026-12-06 (read "by December 6"); reminders arrival 2026-12-03, 1d 2026-12-05. ...
oa: Initrode Labs, QA Intern due 2026-12-06 (read "within 3 days"); reminders arrival 2026-12-03, 1d 2026-12-05. ...
ask: Northwind Robotics OA has no deadline in the mail. When is it due? Answer with: after-apply.mjs oa --company "Northwind Robotics" --role "Software Engineer Intern" --deadline YYYY-MM-DD
```

The ask comes once; a second `oa` for the same OA prints the OA line without it. "my OA plan":

```
oa plan: Initrode Labs, QA Intern (due 2026-12-06): prep Thursday, December 3, 6:00 PM to 6:30 PM PST, work Thursday, December 3, 6:30 PM to 8:00 PM PST
oa plan: Contoso Analytics, Data Intern (due 2026-12-06): prep Friday, December 4, 6:00 PM to 6:30 PM PST, work Friday, December 4, 6:30 PM to 8:00 PM PST
oa plan: Fabrikam Systems, SDET Intern (due 2026-12-10): prep Saturday, December 5, 6:00 PM to 6:30 PM PST, work Saturday, December 5, 6:30 PM to 8:00 PM PST
```

Deadline first; at the same deadline the higher tracker score goes first (Initrode 4.1 before Contoso 3.9). This run
followed the fix that made the plan read the score; the first run kept tracker order for the tie. With an OA due tonight and tonight busy:

```
oa plan: Northwind Robotics due 2026-12-03: no 120-minute opening in your OA hours before the deadline; an extension request is drafted
```

`due` on 2026-12-07: `reminder: Fabrikam Systems OA due 2026-12-10 (3 days left)` and a passed-deadline line for the two
OAs due 2026-12-06.

## 3. Interview invite: 3 slots checked against a busy list

Busy Tuesday 2026-12-08 9:00 to 11:30 PST; no scheduling link in the mail:

```
interview: Northwind Robotics reply drafted offering 3 slot(s): Wednesday, December 9, 9:30 AM to 10:15 AM PST; Thursday, December 10, 9:30 AM to 10:15 AM PST; Tuesday, December 15, 9:30 AM to 10:15 AM PST
```

The draft ends with "(Times checked against your calendar busy list. Draft only: nothing is sent without your OK.)".
A mail with a Calendly, Google booking or similar link gets a booking prepared for the student's OK instead.

## 4. Interview event, prep pack and .ics

```
interview: Northwind Robotics on Wednesday, December 9, 10:00 AM to 10:45 AM PST; reminders 1 day and 1 hour before; prep pack written; thank-you due 2026-12-10
```

Every `.ics` written in the run, parsed back with `lib/shared/calendar-ics.mjs` `parseIcs` (alarms in minutes):

```
interview.northwind-robotics.software-engineer-intern.ics {"allDay":false,"alarms":[1440,60]}
oa-block.contoso-analytics.data-intern.ics {"allDay":false,"alarms":[30]}
oa.fabrikam-systems.sdet-intern.ics {"allDay":true,"alarms":[4320,1440]}
oa.contoso-analytics.data-intern.ics {"allDay":true,"alarms":[1440]}
```

The interview file carries `DTSTART:20261209T180000Z`, `TRIGGER:-P1D` and `TRIGGER:-PT1H`. The prep pack lists what was
sent (resume, letter, archived posting), the research note or a pointer to the deep mode, questions to ask, stories
matched to the posting's skills, and the interview/practice, interview/plan and interview/debrief modes.

## 4b. Stale close-outs after the review

`main(['due', ...])` from `scripts/after-apply.mjs` on temp trackers, with a recording runner in place of `set-status.mjs`
(the scratch script is not committed; the same cases are pinned in `tests/shared/after-apply.test.mjs` and
`tests/scripts/after-apply.test.mjs`):

```
## one stale row, no status history
stale: Company A, Intern looks stale (Applied 93 days); proposed Discarded, not changed: no status history for this row
set-status calls: []
## one stale row, status-log shows Applied on 2026-09-01
stale: Company A, Intern closed as Discarded (Applied 93 days)
set: #1 Discarded
notice: #1 marked Discarded (stale)
set-status calls: ["set-status.mjs 1 Discarded"]
## five stale rows with history (cap 3)
stale: Company A, Intern looks stale (Applied 93 days); proposed Discarded, not changed: 5 rows look stale at once (limit 3 a run)
... (B to E the same)
set-status calls: []
```

A row with a scheduled interview on or after today, an invite not yet booked, an open OA or an offer deadline still
ahead is never stale; the newest stored event date counts as activity otherwise.

## 5. The October-style misread

`tests/ops/inbox-bulk-guard.test.mjs`: a talent-community newsletter from the company's own domain with interview
wording stays a proposal even when the agent agrees, and gets no slot reply draft; the real invite from the same domain
sets Interview with a notice and drafts 3 slots. The personal repo runs the same case against the real classifier
(`local/v2/proof/phase5/README.md` there).

## 6. Tests

New: `tests/shared/after-apply.test.mjs`, `calendar-ics.test.mjs`, `metrics-counts.test.mjs`,
`tests/tools/metrics-worker.test.mjs`, `tests/scripts/after-apply.test.mjs`, `tests/scripts/metrics.test.mjs`,
`tests/ops/inbox-bulk-guard.test.mjs`. Full `npm test` and `npm run lint` results are in the phase 5 report.

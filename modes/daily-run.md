# Daily run, model half

Read this when the user says "what ran today" or "daily run".

`scripts/daily.mjs` in the student folder does the zero-token half on its own. When `mailbox.schedule` is `on`, the installed schedule then runs `scripts/inbox-pass.mjs`, one headless agent call with Gmail read tools only that stages alert jobs and reads company replies. When `automation` is `scheduled-discovery-plus-triage`, the schedule then runs `scripts/daily-triage.mjs`: one agent call per chunk of 20 rows, each with no tools (a `claude -p` call, or a read-only `codex exec` call, by the `agent` key in config), that scores up to the student's daily triage budget of untriaged Pending rows (default 100, or "all") and applies the verdicts through `apply-triage.mjs`. It appends its triaged, passed and ignored counts and a cost line (an estimate) to the digest, and a missing agent, a timeout or a sign-in problem becomes a digest note and changes nothing. This file covers what stays in a session the user opens: the fail audit and the inbox, plus any triage the scheduled run could not do. Each step below runs only when its switch allows it.

## Switches

| Step | Runs when |
| --- | --- |
| Triage of new rows | `automation` is `scheduled-discovery-plus-triage`; `daily-triage.mjs` does it, and a session also does it when the digest says the scheduled triage was skipped |
| Triage on request | the student asks for triage in a session, under any `automation` value; `node student/scripts/daily-triage.mjs --on-request` sends at most the rows left from `node student/scripts/triage-budget.mjs status` and logs them itself, so no `triage-budget.mjs log` follows it |
| Inbox | `mailbox.schedule` is `on`; `inbox-pass.mjs` does it between the daily run and triage, and a session does it only when the schedule is `off` or the digest has an `inbox pass skipped:` line (the pass failed or did not run) |
| Weekly free-rule recheck | always, once a week, with no model call: `daily.mjs` runs it on its own (its digest line says how many rows came back), and session start runs it for a `manual` student |
| Weekly fail audit | `automation` is `scheduled-discovery-plus-triage` and today is a Sunday |
| Digest additions | always, after the steps above |

## Steps

1. Read the digest. If it lists failed steps, add them to the final report and do not retry them.
2. Triage: run `node student/scripts/triage-budget.mjs status` to see the rows left today, then `node student/scripts/daily-triage.mjs --on-request`. It runs the posting guard and the free filters (only a clear rule hit fails a row with no model call: an explicit closed notice; an explicit fee or money ask in a sentence with no negation or reassurance ("never", "not", "no", "free to apply"); a location cell that names no listed place on its own, without the job text; a work-mode cell; the posting's own pay for the role stated as one figure or range with its unit, below the minimum, with no comparison word (minimum wage, above, tips, training, bonus, commission, up to, starting); a blanket no-sponsorship sentence in a posting that names no student visa route (CPT, OPT, STEM OPT, F-1, J-1) and limits the refusal to no one visa type; a must-have word the text never names; any other rule hit goes to the model with the rule's name as a hint, and the model's verdict stands. The title pre-filter before triage fails a row with no model call only on your dealbreaker words, an explicit top-level title word (Senior, Sr., Staff before an engineering title, Principal, Director, Head of, VP, Chief) and its cycle, early-career, excluded-title and location-cell rules; a manager, lead, level-ladder (II, III, 2, 3) or PhD title goes to triage with the title level as a hint), scores at most the rows left on the standard model tier with the same requirements-based score as the scheduled run, applies the verdicts through `node student/scripts/apply-triage.mjs` and logs the rows sent to the budget, so do not run `node student/scripts/triage-budget.mjs log <n>` after it. Do not score rows in the chat with the triage mode: its lines name the company where apply-triage needs the url, and its weighted score with a 3.5 pass mark is a different scale from the one the ranker compares, so those rows would stay untriaged or rank against scores they cannot be compared with. Report the triaged and passed counts it prints.
3. Weekly fail audit: the free-rule recheck already ran this week (`daily.mjs` or session start runs `node student/scripts/fail-audit.mjs recheck --weekly`: today's clear free rules on the saved job text of the other free-rule FAILs, a FAIL from a rule that is never clear going back to triage, and the prefilter's own rule on its title drops, with no model call and at most 100 rows a run); report the reopened count from its digest line if there is one. On Sundays run `node student/scripts/fail-audit.mjs pick` (the newest unaudited judgment FAILs, 20 by default) and re-read the rows it lists, skipping a linkedin.com row because this run opens no browser. Write one line per row you re-read to a results file under `data/`, nothing else in it: `AUDIT: KEEP | <url> | <score>/5 | <reason>` when the FAIL was right, `AUDIT: WRONG | <url> | <score>/5 | <reason>` when it was wrong (the url exactly as `pick` printed it, your score 0.0 to 5.0). Record them with `node student/scripts/fail-audit.mjs apply <results.txt>`, which returns the WRONG rows to Pending (a row whose saved job text still fails a clear rule, such as a location cell or the posting's own stated pay below the minimum, stays in Skipped as a KEEP) and prints `{"audited":N,"returned":M}`; it refuses a file with any other line (exit 2, pipeline unchanged), so fix the lines it names and run it again. Then report the rows returned.
4. Inbox: follow `modes/inbox.md` only when `mailbox.schedule` is `off` or the digest has an `inbox pass skipped:` line, and the mail backend is `connector` or `paste`.
5. Append to the digest: rows triaged, rows passed, the audit result and the inbox summary. Counts only; no mail text.

## Limits

- Do not open a browser for discovery. The liveness sweep already ran API-only.
- Do not send messages or submit applications from this run. Outreach and the apply loop have their own modes and their own approval rules.
- Never write `cv.md`, `config/profile.yml`, `config/student.yml`, `modes/_custom.md`, `modes/_brief.md`, `portals.yml` or other files the student owns from this run; the student changes them by hand or in a session.

## Autopilot

When setup has recorded `chrome_in_schedule`, each scheduled run ends with `scripts/autopilot.mjs`: it prepares fill plans, cover letters, outreach drafts and due follow-ups as one-page batches, and nothing is submitted or sent until the student approves a batch. Rows and contacts already on a batch that waits for approval are not prepared again; the digest says how many wait. It never fills, submits or sends: approved items, form reads and any read the schedule skipped wait in the browser queue, the digest lists them under "browser steps waiting" and its footer offers "run my browser queue" for a session in the student's own Chrome (`modes/browser-queue.md`). With `chrome_in_schedule` `yes` and a passing `tools/read-probe.mjs` check it also reads ranked postings' forms and outcome mail through Claude in Chrome (reads only, `docs/browser.md`). On Sundays (or the first run after a missed Sunday) it also writes the weekly outreach lessons: reply and referral rates per opener and follow-up kind by plain code, then one short model call over only the threads that are new or changed since last week, at most 12. The drafter reads those lessons as style guidance only, never as facts.

## Pause and catch-up

`node student/scripts/schedule.mjs pause` stops scheduled runs without removing the installed jobs; `node student/scripts/schedule.mjs resume` turns them back on (and says so when no schedule is installed). Runs missed while the computer slept are not replayed one by one: the next run runs once and the digest names the missed dates (at most 7, then a count). Days paused on purpose are not missed runs, and a run whose every step failed counts as missed.

## Calendar

The daily run writes data/calendar/pending.json and one `.ics` file per event: OA deadlines, interviews, thank-you and follow-up due days, offer decisions and the closing dates of postings you have not applied to yet. In a session with the Google Calendar connector connected, take each event in pending.json and look for an existing calendar event with the same iCalUID: update that event when it exists, otherwise add it, with its reminders exactly as listed. Then run `node student/scripts/after-apply.mjs calendar --mark-added <iCalUID>` for each one; an event already added is not offered again until it changes. When data/calendar/remove.json lists iCalUIDs (events that no longer apply, such as a closing date after you applied), delete the event with that iCalUID and run `node student/scripts/after-apply.mjs calendar --mark-removed <iCalUID>` for each one. Without the connector, point the user to the `.ics` files. Never send an invite to anyone.

## Digest

The digest's Today section is built by code. It opens with a `due today:` block when anything is due today (an OA deadline, an interview, a thank-you, a follow-up, an offer decision, a closing posting, a stale process or replies waiting), and when `outreach.ping` is `push` one push says how many items are due, with no names; a failed push is recorded in data/outreach/pings.md and the run still ends cleanly. Then: applications sent, outreach sent this week, replies waiting, missed runs, steps waiting for Chrome and the day's token estimate. On Sundays it adds the skill gaps: requirements seen in 3 or more matched postings this week that your resume does not show, with what to learn or build.

Next: read today's digest
Type: what ran today
Why: it lists what was applied, sent and found, and anything waiting for you.
You can always ask me for more. Just ask and approve.

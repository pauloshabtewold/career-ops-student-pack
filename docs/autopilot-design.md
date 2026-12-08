# Autopilot design

Why the daily pipeline is built the way it is. The code shows what each step does; this page records the rules behind it.

## Flow

scheduled.mjs (daily) -> daily.mjs (zero-token ingest: feeds, scan, merge, prefilter, jd-rules, posting-risk, triage-cache, digest) -> inbox-pass.mjs when `mailbox.schedule` is on -> daily-triage.mjs (model only for survivors) when `automation` is `scheduled-discovery-plus-triage` -> autopilot.mjs once setup has recorded `chrome_in_schedule` (rank, fill plans, cover letters, tailored resumes, outreach drafts, follow-ups, weekly outreach lessons) -> one-page batches -> student reply -> batch.mjs approve -> a session fills approved items in the student's own Chrome (modes/run.md); the student clicks Submit, or the session clicks after apply-gate.mjs record --submit -> digest.

scheduled.mjs --fresh (hourly) -> fresh-scan.mjs -> autopilot.mjs --hourly: when the read gate is open (`chrome_in_schedule` yes and a `tools/read-probe.mjs` pass), one preflight, then reply-watch.mjs gmail and linkedin (drafts into batches only) and, once a day inside the LinkedIn window and after the LinkedIn notice, the contact search for queued companies with no contact (contact-search.mjs due). Every read goes through lib/read-runner.mjs; a closed gate or a failed preflight records a skip for the browser queue. Nothing is filled, submitted or sent by a scheduled run.

The hourly entry (`scheduled.mjs --fresh`) runs only fresh-scan.mjs, which makes no model call.

The autopilot's reads need `chrome_in_schedule` yes and a pass record in `data/read-probe.json`, which only `tools/read-probe.mjs` writes (per task: page, form, gmail). Setup records `no` until the student turns scheduled reads on, so the batches are always prepared and the reads (forms, outcome mail, replies) wait in the browser queue.

## Invariants

- Script first, model last. Fetching, filtering, dedupe, known-ATS field mapping, ranking, reply-rate stats and tracker writes are plain code. A model runs only for fit judgment, the tailored resume and the one tailored cover paragraph, outreach personal lines, unknown form questions, outcome-mail classification and reply sorting, the weekly outreach lessons (one call over new or changed threads only), and the pre-submit reviewer, which runs on every planned application.
- Nothing is submitted or sent outside a batch the student approved. Every submit and send first asks budget.mjs, which refuses an item with no unused logged approval (exit 3); one approval item is spent once. Filling never asks for approval; the two asks are unknown questions (saved to the answer bank) and "submit this batch?". The approval is the submit decision: once it is logged the approved items go out with no third ask.
- A CAPTCHA or bot check is never solved or bypassed. The job goes to a "finish these yourself" list with a direct link.
- Passwords, card numbers and API keys are never typed. Sign-ins are the student's.
- Browser work runs in the student's own Chrome through Claude in Chrome. A scheduled run only reads: its tools are the extension's read tools, the write tools are denied by name, a PreToolUse hook blocks any other call before it runs, and a stream audit discards a run that tried one (`docs/browser.md`).
- Every headless PDF render asks the browser-slot command first (`BROWSER_SLOT_CMD`, else `browser.slot_cmd`); any non-zero answer means wait (exit 4) and nothing is launched.
- Every model call appends a row to data/usage-ledger.tsv, and the daily run adds zero-token rows for its code-only steps (digest, catch-up, reply rates, the skill list every 50 submits).
- Every student-facing message ends with Next, Type and Why lines, says the student can ask for more, and offers "I'll do X, approve?" before asking the student to do anything by hand.

## Token levers and the quality gate

A token lever ships only after an A/B against the frozen baseline on the same fixture sample. Bars are fixed before the run (docs/quality-gate.md). A lever that fails ships off or milder. After each lever passes alone, all passing levers run together; if the stacked run fails a bar, the lever costing the most quality is dropped or softened until it passes.

docs/lever-verdicts.json is the only thing that turns a lever on; `config/levers.yml` can turn a lever off, never on. The shipped verdicts turn on T1, T3, T4 (at 0.85), T7, T8, T13, T15 and T16, and T17 at its milder setting (12000); the stacked run passed with those together. Every other lever (T2, T5, T6, T9 to T12, T14, economy_tier, jd_trim, batch_size) failed a bar and stays on its off path.

## Rejected

- A browser automation package: the student's Chrome is used instead, with no new dependency. The only other browser is upstream's PDF render, behind the browser slot.
- A hard daily token cap: rejected; the pipeline lowers usage per step and the digest shows a daily estimate. The one spend limit is the student's own triage budget (`triage-budget.mjs`).
- A second LinkedIn account: terms-of-service risk to the student's real account.

## Outreach pacing

Defaults are 15 connection requests per day and 80 per rolling 7 days; the student can raise them up to the budget.mjs ceilings (20 and 100), never past them. A person gets one first message and one follow-up, one contact per company per channel is active at a time (a recruiter by email and one engineer on LinkedIn), and a no, no reply after the follow-up, or an invite with no accept after 21 days stops the thread.

## Scripted LinkedIn reads (owner decision 2026-11-30)

This replaces the earlier rejection of scripted LinkedIn reads. The owner accepted the terms-of-service risk for reads in the student's own Chrome, with guards:

- Every automated LinkedIn read (the hourly fresh-jobs search, people search for contacts, the messaging page, accepted invitations, the sign-in probe) waits for a one-time acknowledgement of the risk notice (`linkedin-guard.mjs notice`, then `ack --yes`, stored as `outreach.linkedin_risk_ack` in `config/student.yml`). `budget.mjs` refuses `linkedin.fresh_search`, `linkedin.contact_search` and `linkedin.inbox_read` until then (plan reading, lead decision 2026-12-03: the fresh-jobs read too; the owner accepted the LinkedIn account risk 2026-12-03), and the digest and setup say so while it is missing.
- Stop wording (checkpoint, captcha, restriction) counts only in the page frame: the final address after redirects, the title, and the top of the page; result lists and message bodies are other people's words.
- Every reply reply-watch matches is logged as `linkedin.reply` and a stop request also as `linkedin.declined`, so the send checks and the draft steps honor it. A second referral ask to one person waits for a new reply. A person with a draft waiting for approval gets no second draft.
- The email cap of 10 a day counts outreach emails: application follow-ups and answers to someone who already wrote back are not counted. A morning email carries a two-hour window (`not_before` to `not_after`); outside it the send waits for the next weekday window.
- With `outreach.ping: email-self` the ping stays in `pings.md` and the digest; career-ops has no sender for it and never sends it by code.
- Each read type has its own hourly limit (3 people searches, 2 inbox reads an hour); a full hour is a wait, not a refusal.
- The LinkedIn guard reads every LinkedIn page first. Signed out pauses every LinkedIn job, pings the student, and resumes after a later signed-in read: while paused, the hourly fresh-jobs run starts the guard's probe, which reads the feed at most every 30 minutes and only after the risk notice is acknowledged. The agent records a stop page it sees itself while driving LinkedIn in Chrome with `linkedin-guard.mjs stop --state captcha|checkpoint|restricted`. A checkpoint, captcha or restricted page stops every LinkedIn job with no retries, pings the student, and stays stopped until the student resolves it in Chrome and runs `linkedin-guard.mjs clear --yes`.
- Sending stays behind the batch approval: connection requests (no note by default), messages and emails go out only as approved batch items, at or after each item's `not_before` time. Approved emails and LinkedIn items are sent in a session from the browser queue, each through its own send gate (`mail-send`, `linkedin-send`).
- When LinkedIn cannot be read, contact search falls back to web-search queries and LinkedIn notification emails in Gmail are the backup for replies.


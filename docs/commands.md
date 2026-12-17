# What to say to career-ops

Everything career-ops itself does works when asked in plain words. Say any phrase below in a session opened in your career-ops folder. Each line ends with the file the agent reads to do it. This is the one list of phrases, and saying help any time shows it again.

## Daily use

- "help" or "what can you do": shows this guide (`AGENTS.student.md`).
- "what ran today" or "daily run": reads the morning digest and what the schedule ran (`modes/daily-run.md`); "fast lane", "last 24 hours" or "jobs posted today on LinkedIn": reads today's `LinkedIn last 24h` block; the schedule reads each saved search over the last 24 hours once a day (`node student/scripts/fresh-scan.mjs --fast-lane`) and writes the block (`node student/scripts/rank-queue.mjs --fast-lane-digest`), and with scheduled reads off "run my browser queue" works the `linkedin-fast-lane` item (`modes/fast-lane.md`). "turn on easy apply filling" (`fast_lane.easy_apply`, off by default, against LinkedIn's terms) and "easy apply per day 3" (`fast_lane.easy_apply_per_day`, at most 12) set the Easy Apply filler; "fill my easy apply" checks each posting with `node student/scripts/easy-apply-gate.mjs check --batch-id B --item N --text FILE`, and you click Submit application.

## Applying

- "apply" or "start applying": picks today's list and fills the forms in batches of 3, never submitting on its own (`modes/apply-loop.md`).
- "read my kept-out postings": reads the application form of each posting the digest kept out, so the next run can plan it (`modes/apply-loop.md`).
- "read my finish-yourself list": lists every job left for you to finish by hand, with its reason and link (`modes/apply-loop.md`).
- "fill my applications": fills the waiting batch in your session, records each answer with its source and stops before Submit; "show my answer rules" lists your saved general answers; each form ends at a summary with "Submit?", and the session clicks Submit only after you say submit ("submit it") for that one form; a click the site refuses is recorded as blocked and you click it yourself or come back later (`modes/apply-loop.md`). "run my browser queue", "apply to N", "change X to Y", "submit it", "submitted" or "drop it": works the browser steps waiting for you in your own Chrome through Claude in Chrome, fills batch item N, fixes one read-back value, clicks Submit only after the submit gate passes, records a form you submitted yourself, or takes an application you will not submit off the list (`modes/run.md`); "drop it" about an approved LinkedIn message or email withdraws it before it is sent (`batch.mjs withdraw`).
- "show my question matches": lists reworded questions the plan matched to a saved answer, then confirms or rejects the one you name, once (`scripts/profile-answers.mjs`).
- "change a saved answer": changes one saved answer, such as work authorization or an EEO item (`AGENTS.student.md`).
- "rebuild my resume": rebuilds the base resume when cv.md or the code that renders it changed since it was built, and leaves a fresh one alone (`scripts/refresh-resumes.mjs`). Resume bullets: each tailored resume rewords bullets from `data/bullet-bank.yml`, which holds only cv.md bullets and ones you state yourself. The agent runs `node student/scripts/bank.mjs` with `sync` (refresh from cv.md), `list`, `add --entry E --text T`, `questions` (asked once each), `suggest` (one model call; every suggestion stays pending) or `approve <id>` (makes one suggestion usable).

## Outreach

- "outreach": drafts today's outreach batch for you to approve: connection requests, warm first messages, replies, follow-ups and the one email per application (`modes/outreach.md`).
- "find contacts at <Company>": reads the LinkedIn people search for that company, or prints web-search queries when LinkedIn cannot be read (`modes/outreach.md`).
- "linkedin notice" or "acknowledge the LinkedIn risk": shows the LinkedIn risk notice once and records your yes; "linkedin status" or "clear the LinkedIn stop": shows whether LinkedIn jobs run, are paused or are stopped, and clears a stop after you resolved it in Chrome (`modes/outreach.md`).
- "my follow-ups": lists the application follow-ups due, each with the address it goes to or the words that give one (`scripts/outreach-state.mjs`); "follow up with <Company> at <email>": gives the address for an application follow-up that is waiting for one, and adds it to today's batch (`modes/outreach.md`).
- "send all" or "send 1,4,7": sends only the numbered messages you name (`modes/outreach.md`).
- "drafts only": switches outreach from `on` to drafts, so nothing is sent (`AGENTS.student.md`). It only lowers the switch: from `off`, edit `switches.outreach: drafts` in `config/student.yml` yourself.
- "stop outreach": turns outreach off until you edit the file (`AGENTS.student.md`).

## Inbox

- "check my inbox" or "check my mail": reads alert emails and company replies now; "turn off the inbox pass" stops the scheduled inbox pass (`modes/inbox.md`).
- "my OA plan": lists open online assessments by deadline and rank in your OA hours, with reminders and any extension request drafted (`scripts/after-apply.mjs`).
- "interview prep pack": builds the prep pack for a scheduled interview and puts the interview on your calendar with reminders 1 day and 1 hour before (`scripts/after-apply.mjs`).
- "turn off metrics": stops the anonymous daily counts the pack sends (`scripts/metrics.mjs`); "metrics summary" prints the counts logged on this computer over the last 30 days and sends nothing (`scripts/metrics.mjs`).

## Settings

- "redo my setup", "set me up" or "personalize": runs the four-part interview again (`interview/interview.md`).
- "find more job sources": researches job lists and boards for your field again (`AGENTS.student.md`).
- "change my schedule" or "check my schedule": changes the time, or proves the schedule works (`AGENTS.student.md`).
- "check my scheduled reads": runs the read check that lets the schedule read through Claude in Chrome (`AGENTS.student.md`).
- "pause my schedule" or "resume my schedule": stops scheduled runs and keeps the schedule, then turns them back on; "remove my schedule" uninstalls it (`AGENTS.student.md`).
- "change my triage budget": shows the cost estimate before changing the number of rows scored (`AGENTS.student.md`).
- "update the pack": updates the pack and career-ops together (`AGENTS.student.md`).
- "resume settings" or "change a setting": shows or changes a setting from your own words, for example "make my bullets more technical" or "10 applications a day is too many" (`modes/settings.md`). Safety limits only go down this way.
- "skill list": skills to learn, things to build and resume additions from the jobs in your queue (`scripts/skill-list.mjs`). It also comes on its own every 50 applications.
- "health check": today's one-line health report with model usage against the daily cap (`scripts/health-line.mjs`).
- "Handshake pass": runs the Handshake saved-search pass (`modes/handshake.md`).
- "stop handshake": turns the Handshake pass off (`AGENTS.student.md`).

## Help

If a phrase does nothing, say "what ran today" to see what failed (`modes/daily-run.md`), or read docs/usage.md. Passwords, sign-ins and CAPTCHAs always stay with you.

## What runs on its own

At the schedule time each day the daily run reads job lists and employer boards and scans for new postings, reads LinkedIn, Indeed, Handshake and Glassdoor job alert emails through Claude in Chrome when scheduled reads are on (`scripts/alert-mail.mjs`; set each LinkedIn alert to Instant, not Daily, as `scripts/alert-plan.mjs` says, so fresh postings arrive the same hour), then the inbox pass reads alert emails and company replies, then triage scores new rows. The results are in the morning digest. Each hour the fresh scan reads your tracked boards and one LinkedIn page, taking your saved searches in turn (`linkedin_searches` in `config/student.yml`, up to 5; empty uses one per track); each search looks back to its own last read that loaded, up to a day, so no hour goes unread even after a failed read. When scheduled reads are on, the same hourly run also reads replies to your outreach (Gmail, and LinkedIn messages once the LinkedIn risk notice is acknowledged), which only drafts answers for your approval, and once a day inside the LinkedIn window (08:00 to 22:00) looks for people to contact at queued companies that have none yet. Reads it skipped and approved sends wait in the browser queue. Once a week a full sweep of public job boards adds the boards that pass the audit with 2 or more matches to `portals.yml` on their own (at most 25 a week; `ats_sweep.auto_add: false` turns it off) and lists the rest in `data/board-proposals.md`, and on Sundays `data/lookalike-suggestions.md` lists companies like the ones you liked; those look-alike suggestions still wait for you. The first plain first run also runs `node student/scripts/backfill.mjs` once, which reads every job source with larger first-run limits and starts the weekly sweep at once; run it again yourself to refill the queue. Nothing is applied for you, nothing is sent without your "send all" or "send 1,4,7" (`modes/outreach.md`), and the Gmail connector stays read-only. Finding and triage settings in `config/student.yml`: `must_have` lists keywords of which a job text must name at least one, as a whole word (a row naming none fails triage; empty turns the rule off), `dealbreakers` match as whole words (`java` never matches JavaScript), `fresh_multi_page_boards` caps the Workday and SmartRecruiters boards the hourly scan reads per run (15 when unset), and `ats_sweep.auto_add` is on unless set to `false`. Run by hand: `scripts/liveness-sweep.mjs --skip-days N` skips rows checked in the last N days, and `scripts/discover-github-lists.mjs --max-add N` takes a positive whole number.

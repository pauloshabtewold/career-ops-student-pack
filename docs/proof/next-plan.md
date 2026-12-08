# Next plan proof: find to applied, through the one gate (fixture data), 2026-12-08

Cloud run on fake fixture data only (M-001 to M-004 in the pack). A temp student root with a fake CV and two fake postings
at a fake company goes through every step with the real scripts: daily triage (`scripts/daily-triage.mjs`
`dailyTriage()` with a fake model reply, so no model call), the real `rank-queue.mjs` CLI, `fill-plan.mjs` `fillPlans()`
with fake resume render and writing steps, then the one gate with the real CLIs: `session-fill.mjs` (resume, leftovers,
answer, handle), `apply-gate.mjs record` (table and summary), `record --submit` on the student's reply as judged by the session (`--go`), `applied.mjs`
(budget rows and the Applied tracker row through upstream `merge-tracker.mjs`), the blocked-click path
(`apply-gate.mjs blocked`), a scheduled-run refusal and `after-apply.mjs due`. No browser, no site, no model call and no
network: the read-back of each filled form is a fixture JSON file, and nothing is sent.

Rerun it with a career-ops checkout for the tracker scripts:

```bash
CAREER_OPS_UPSTREAM_DIR=<career-ops checkout> node docs/proof/next-plan/fixture-run.mjs
```

What the run shows:

- Triage writes `triage=` and `missing=Kubernetes / Go / Rust` on each Pending row; rank-queue picks both; fill-plan puts
  both into one batch, and each batch line shows `missing: Kubernetes / Go / Rust`. A required field the code cannot answer
  is a note ("asked in the session before the summary"), not a reason to keep the item out.
- `batch.mjs approve` on the application batch exits 3 with one line and logs nothing: applications need no batch approval.
- `leftovers` lists only the blank required fields (the optional Nickname stays blank) with what happens to each answer.
  The stable answer is saved on its own (`next: saved`); the start date asks once how to handle that kind, `handle` saves
  the reply, and on the second form the same kind is `this-only`.
- `apply-gate record` prints the table and the summary: company, role, resume file, letter, answers from saved files and
  from the student, unusual items, the consent box ticked, uploads and the top 3 missing requirements, ending "Submit?".
- The session judges the reply: `record --submit --words 'should I submit?'` with no `--go` (a question, not a
  go-ahead) exits 3 telling the session to judge the reply; `--words "don't submit" --go` exits 3 on the code backstop
  for a go the words contradict; `--words 'go ahead' --go` exits 0 and logs `apply.pending` with the reply verbatim as
  its approval and `go=1` in its detail; `applied.mjs` logs `apply.submit` and adds the Applied row.
- Item 2: the click is refused, `apply-gate blocked` logs `apply.blocked` and tells the student to check first whether
  the application went through (a confirmation page or email), and only if it did not, to click Submit in that tab or
  come back later; a second `record --submit ... --go` exits 3; `batch.mjs status` shows "blocked, user clicks or comes
  back"; after the student's own click `applied.mjs` logs a fresh `apply.pending` ("user clicked submit") and
  `apply.submit` and adds the second Applied row.
- With `CAREER_OPS_SCHEDULED=1` the gate refuses and records nothing. `after-apply.mjs due` 46 days later proposes the
  stale close-out without changing the row.
- The pack lint bans the em dash, so the runner shows the one in tool output as a colon between words and a hyphen in an
  empty tracker cell.

## Transcript

```text
## 1. Find: two fixture postings in data/pipeline.md Pending (as a scan writes them)
# Pipeline

## Pending

- [ ] https://example.com/jobs/1 | Example Robotics | Software Engineer Intern | Remote | note: src=fixture
- [ ] https://example.com/jobs/2 | Example Robotics | Data Intern | Remote | note: src=fixture

## Flagged


## Skipped


## Processed

## 2. Triage: scripts/daily-triage.mjs dailyTriage() with a fake model reply (REQS lines; no model call)
fake model reply:
REQS: https://example.com/jobs/1 | {"verdict":"PASS","reqs":[{"text":"Python","required":true,"status":"met","bullet":"b32ef3440a2"},{"text":"Kubernetes","required":false,"status":"missing"},{"text":"Go","required":false,"status":"missing"},{"text":"Rust","required":false,"status":"missing"}],"reason":"fixture fit 0","pay":null}
REQS: https://example.com/jobs/2 | {"verdict":"PASS","reqs":[{"text":"Python","required":true,"status":"met","bullet":"b32ef3440a2"},{"text":"Kubernetes","required":false,"status":"missing"},{"text":"Go","required":false,"status":"missing"},{"text":"Rust","required":false,"status":"missing"}],"reason":"fixture fit 1","pay":null}
daily triage chunk 1 of 1: triaged 2, passed 2, ignored 0
daily triage: triaged 2, passed 2, ignored 0
daily triage cost: 2 rows sent today (counted against the budget of 100); estimate: 2 rows in 1 call; 6,952 input and 150 output tokens; about $0.02 API-equivalent at Claude Sonnet 5.5 base rates, no cache discount; plan not set; read your share in /usage (Claude Code) or /status (Codex)

data/pipeline.md Pending after triage:
- [ ] https://example.com/jobs/1 | Example Robotics | Software Engineer Intern | Remote | note: src=fixture; triage=3.5; reason=fixture fit 0; missing=Kubernetes / Go / Rust
- [ ] https://example.com/jobs/2 | Example Robotics | Data Intern | Remote | note: src=fixture; triage=3.5; reason=fixture fit 1; missing=Kubernetes / Go / Rust

## 3. Rank: the real rank-queue CLI
$ node scripts/rank-queue.mjs --json --n 2
[
  {
    "url": "https://example.com/jobs/1",
    "company": "Example Robotics",
    "title": "Software Engineer Intern",
    "location": "Remote",
    "triage": 3.5,
    "likelihood": 3.5,
    "score": 3.5,
    "closesIn": null,
    "key": "example robotics",
    "applied": false,
    "track": "intern",
    "why": ""
  },
  {
    "url": "https://example.com/jobs/2",
    "company": "Example Robotics",
    "title": "Data Intern",
    "location": "Remote",
    "triage": 3.5,
    "likelihood": 3.5,
    "score": 3.5,
    "closesIn": null,
    "key": "example robotics",
    "applied": false,
    "track": "intern",
    "why": ""
  }
]
[exit 0]

## 4. Fill plans: scripts/fill-plan.mjs fillPlans() on the ranked rows (fake resume render and writing; no model call)
fill-plan: Example Robotics | Software Engineer Intern: note: required field empty: Which programming language do you like best?; asked in the session before the summary
fill-plan: Example Robotics | Software Engineer Intern: note: required field empty: Earliest start date; asked in the session before the summary
fill-plan: Example Robotics | Software Engineer Intern: note: resume shares 7% of the job's keywords (below 15%; reported only)
fill-plan: Example Robotics | Software Engineer Intern: note: "Which programming language do you like best?" not drafted (answer q1: no answer written); you answer it
fill-plan: Example Robotics | Software Engineer Intern: one of your first 3 applications; read it in full before you say submit: <root>/data/packages/2026-10-27-3fbd7ba759842c42/full.md
fill-plan: Example Robotics | Data Intern: note: required field empty: Which programming language do you like best?; asked in the session before the summary
fill-plan: Example Robotics | Data Intern: note: required field empty: Earliest start date; asked in the session before the summary
fill-plan: Example Robotics | Data Intern: note: "Which programming language do you like best?" not drafted (answer q1: no answer written); you answer it
fill-plan: Example Robotics | Data Intern: one of your first 3 applications; read it in full before you say submit: <root>/data/packages/2026-10-27-85a48b894d01e92c/full.md
fill-plan: 2 of 2 ready in 1 batch(es): 2026-10-27-apply-1
fill-plan: questions to answer once: Which programming language do you like best? | Earliest start date | Nickname

batch page data/batches/2026-10-27-apply-1.md:
# Batch 2026-10-27-apply-1 (apply)

1. Example Robotics | Software Engineer Intern | fit 3.5 | "no cover letter slot" | https://example.com/jobs/1
   missing: Kubernetes / Go / Rust
   read in full before you say submit: <root>/data/packages/2026-10-27-3fbd7ba759842c42/full.md
2. Example Robotics | Data Intern | fit 3.5 | "no cover letter slot" | https://example.com/jobs/2
   missing: Kubernetes / Go / Rust
   read in full before you say submit: <root>/data/packages/2026-10-27-85a48b894d01e92c/full.md

Next: fill these in a session; nothing is submitted until you say submit after the summary
Type: fill my applications
Why: I'll fill each form in your own Chrome, ask only what is blank, and show you a summary; each one goes only after you say submit.
You can always ask me for more.
Just ask and approve.

$ node scripts/batch.mjs approve 2026-10-27-apply-1 'approve all'
batch: 2026-10-27-apply-1: applications need no batch approval: each is filled in a session and goes only after you say submit at its summary; nothing was logged
[exit 3]

## 5. Fill item 1 in a session: rename the resume, ask the blank required fields in one message, record the answers
$ node scripts/session-fill.mjs resume --batch-id 2026-10-27-apply-1 --item 1
session-fill: item 1: the resume upload is already Jordan_Testwell_resume.pdf
[exit 0]

$ node scripts/session-fill.mjs leftovers --batch-id 2026-10-27-apply-1 --item 1
session-fill: ask the student every blank required field below in one message; optional fields stay blank
item 1 (Example Robotics | Software Engineer Intern): 2 required field(s) to answer
  "Which programming language do you like best?" [#language]: text, required; answer: saved when you answer (a stable answer)
  "Earliest start date" [#start]: text, required; handling start_date not saved; answer: I ask once how to handle this kind of question, then save that (start_date)
[exit 0]

$ node scripts/session-fill.mjs answer --batch-id 2026-10-27-apply-1 --item 1 --field #language --value Python --source user
session-fill: item 1: "Which programming language do you like best?" recorded from user
session-fill: next: saved: a stable answer is saved as the exact answer to this question
session-fill: saved the answer for "which programming language do you like best"
[exit 0]

$ node scripts/session-fill.mjs answer --batch-id 2026-10-27-apply-1 --item 1 --field #start --value 'May 2027' --source user
session-fill: item 1: "Earliest start date" recorded from user
session-fill: next: ask-handling: ask once how to handle start_date questions; ask the student how they want start_date questions (start date, start term and availability to start) handled from now on and save the reply with session-fill.mjs handle start_date (--value V | --how H) --yes; this answer is for this application only
[exit 0]

(the student says start dates are always "May 2027"; the session saves that handling after their yes)
$ node scripts/session-fill.mjs handle start_date --input <root>/handling.json --yes
session-fill: saved handling start_date
[exit 0]

## 6. Summary: apply-gate record prints the table and the summary, ending "Submit?"
$ node scripts/apply-gate.mjs record --batch-id 2026-10-27-apply-1 --item 1 --read <root>/read-1.json
apply-gate: item 1 of 2026-10-27-apply-1: Example Robotics Software Engineer Intern
| Field | Status | Plan | Page |
|---|---|---|---|
| First Name | ok | Jordan | Jordan |
| Last Name | ok | Testwell | Testwell |
| Email | ok | jordan.testwell@example.com | jordan.testwell@example.com |
| Which programming language do you like best? | ok | Python | Python |
| Earliest start date | ok | May 2027 | May 2027 |
| upload Jordan_Testwell_resume.pdf | ok | Jordan_Testwell_resume.pdf | Jordan_Testwell_resume.pdf |
| I agree to the privacy policy | not in plan |  | Yes |
apply-gate: the tab is ready: show the student this table and the summary below, then wait for their answer
apply-gate: when their reply is a clear, unconditional go-ahead for this application (judge it; a question, a condition or a no is not): read the form again, then node student/scripts/apply-gate.mjs record --batch-id '2026-10-27-apply-1' --item 1 --read FILE --submit --words '<their reply verbatim, single-quoted>' --go
apply-gate: when they say "submitted" (they clicked Submit themselves): node student/scripts/applied.mjs --batch-id '2026-10-27-apply-1' --item 1
Summary:
- company: Example Robotics
- role: Software Engineer Intern
- resume: Jordan_Testwell_resume.pdf
- letter: not attached
- answers from rules or your saved files: First Name; Last Name; Email
- answers from you: Which programming language do you like best?; Earliest start date
- unusual: none
- consent boxes ticked: I agree to the privacy policy
- uploads: Jordan_Testwell_resume.pdf
- missing requirements: Kubernetes / Go / Rust
Submit?
[exit 0]

## 7. The session judges the student's reply: a question gets no --go, a go the words contradict is refused, then "go ahead" with --go; the click, then applied.mjs writes the budget rows and the Applied row
(the student asks "should I submit?": a question, not a go-ahead, so the session answers it and passes no --go)
$ node scripts/apply-gate.mjs record --batch-id 2026-10-27-apply-1 --item 1 --read <root>/read-1.json --submit --words 'should I submit?'
apply-gate: item 1 of 2026-10-27-apply-1: Example Robotics Software Engineer Intern
| Field | Status | Plan | Page |
|---|---|---|---|
| First Name | ok | Jordan | Jordan |
| Last Name | ok | Testwell | Testwell |
| Email | ok | jordan.testwell@example.com | jordan.testwell@example.com |
| Which programming language do you like best? | ok | Python | Python |
| Earliest start date | ok | May 2027 | May 2027 |
| upload Jordan_Testwell_resume.pdf | ok | Jordan_Testwell_resume.pdf | Jordan_Testwell_resume.pdf |
| I agree to the privacy policy | not in plan |  | Yes |
apply-gate: --submit needs the student's reply (--words) judged a clear go-ahead (--go): the reply "should I submit?" was not judged a go-ahead (no --go); judge the user's reply in context and pass --go only when it is a clear, unconditional go-ahead for this application, otherwise answer them or ask again; do not click Submit
[exit 3]

(a misjudged go: the reply says "don't submit" and the code backstop refuses the --go)
$ node scripts/apply-gate.mjs record --batch-id 2026-10-27-apply-1 --item 1 --read <root>/read-1.json --submit --words 'don'\''t submit' --go
apply-gate: item 1 of 2026-10-27-apply-1: Example Robotics Software Engineer Intern
| Field | Status | Plan | Page |
|---|---|---|---|
| First Name | ok | Jordan | Jordan |
| Last Name | ok | Testwell | Testwell |
| Email | ok | jordan.testwell@example.com | jordan.testwell@example.com |
| Which programming language do you like best? | ok | Python | Python |
| Earliest start date | ok | May 2027 | May 2027 |
| upload Jordan_Testwell_resume.pdf | ok | Jordan_Testwell_resume.pdf | Jordan_Testwell_resume.pdf |
| I agree to the privacy policy | not in plan |  | Yes |
apply-gate: --submit needs the student's reply (--words) judged a clear go-ahead (--go): the reply "don't submit" says not to submit now ("don't submit") even though --go was passed; ask again after the summary; do not click Submit
[exit 3]

(the student says "go ahead": the session judges it a clear go-ahead for this application)
$ node scripts/apply-gate.mjs record --batch-id 2026-10-27-apply-1 --item 1 --read <root>/read-1.json --submit --words 'go ahead' --go
apply-gate: item 1 of 2026-10-27-apply-1: Example Robotics Software Engineer Intern
| Field | Status | Plan | Page |
|---|---|---|---|
| First Name | ok | Jordan | Jordan |
| Last Name | ok | Testwell | Testwell |
| Email | ok | jordan.testwell@example.com | jordan.testwell@example.com |
| Which programming language do you like best? | ok | Python | Python |
| Earliest start date | ok | May 2027 | May 2027 |
| upload Jordan_Testwell_resume.pdf | ok | Jordan_Testwell_resume.pdf | Jordan_Testwell_resume.pdf |
| I agree to the privacy policy | not in plan |  | Yes |
apply-gate: click Submit now on item 1 of 2026-10-27-apply-1 in this tab, then read the page that follows; on a confirmation page: node student/scripts/applied.mjs --batch-id '2026-10-27-apply-1' --item 1; if the site refuses the click or no confirmation shows: node student/scripts/apply-gate.mjs blocked --batch-id '2026-10-27-apply-1' --item 1 --reason '<what the page showed>', then tell the student to check first whether the application went through (a confirmation page in that tab or a confirmation email) and say "submitted" if it did, otherwise to click Submit themselves in that tab or come back to it later (the item is spent, so the session never clicks it again)
[exit 0]

(the session clicks Submit here; the fixture form shows its confirmation page)
$ node scripts/applied.mjs --batch-id 2026-10-27-apply-1 --item 1
budget: logged apply.submit for item 1 of 2026-10-27-apply-1
tracker: added #1 Example Robotics: Software Engineer Intern as Applied
[exit 0]

## 8. Blocked click on item 2: the site refuses the click, the item goes back to the student
$ node scripts/session-fill.mjs resume --batch-id 2026-10-27-apply-1 --item 2
session-fill: item 2: the resume upload is already Jordan_Testwell_resume.pdf
[exit 0]

$ node scripts/session-fill.mjs answer --batch-id 2026-10-27-apply-1 --item 2 --field #language --value Python --source user
session-fill: item 2: "Which programming language do you like best?" recorded from user
session-fill: next: saved: a stable answer is saved as the exact answer to this question
session-fill: saved the answer for "which programming language do you like best"
[exit 0]

$ node scripts/session-fill.mjs answer --batch-id 2026-10-27-apply-1 --item 2 --field #start --value 'May 2027' --source user
session-fill: item 2: "Earliest start date" recorded from user
session-fill: next: this-only: this application only; the start date, start term and availability to start are answered for each application; its saved handling applies, so this answer is for this form only
[exit 0]

$ node scripts/apply-gate.mjs record --batch-id 2026-10-27-apply-1 --item 2 --read <root>/read-2.json
apply-gate: item 2 of 2026-10-27-apply-1: Example Robotics Data Intern
| Field | Status | Plan | Page |
|---|---|---|---|
| First Name | ok | Jordan | Jordan |
| Last Name | ok | Testwell | Testwell |
| Email | ok | jordan.testwell@example.com | jordan.testwell@example.com |
| Which programming language do you like best? | ok | Python | Python |
| Earliest start date | ok | May 2027 | May 2027 |
| upload Jordan_Testwell_resume.pdf | ok | Jordan_Testwell_resume.pdf | Jordan_Testwell_resume.pdf |
| I agree to the privacy policy | not in plan |  | Yes |
apply-gate: the tab is ready: show the student this table and the summary below, then wait for their answer
apply-gate: when their reply is a clear, unconditional go-ahead for this application (judge it; a question, a condition or a no is not): read the form again, then node student/scripts/apply-gate.mjs record --batch-id '2026-10-27-apply-1' --item 2 --read FILE --submit --words '<their reply verbatim, single-quoted>' --go
apply-gate: when they say "submitted" (they clicked Submit themselves): node student/scripts/applied.mjs --batch-id '2026-10-27-apply-1' --item 2
Summary:
- company: Example Robotics
- role: Data Intern
- resume: Jordan_Testwell_resume.pdf
- letter: not attached
- answers from rules or your saved files: First Name; Last Name; Email
- answers from you: Which programming language do you like best?; Earliest start date
- unusual: none
- consent boxes ticked: I agree to the privacy policy
- uploads: Jordan_Testwell_resume.pdf
- missing requirements: Kubernetes / Go / Rust
Submit?
[exit 0]

$ node scripts/apply-gate.mjs record --batch-id 2026-10-27-apply-1 --item 2 --read <root>/read-2.json --submit --words 'send it' --go
apply-gate: item 2 of 2026-10-27-apply-1: Example Robotics Data Intern
| Field | Status | Plan | Page |
|---|---|---|---|
| First Name | ok | Jordan | Jordan |
| Last Name | ok | Testwell | Testwell |
| Email | ok | jordan.testwell@example.com | jordan.testwell@example.com |
| Which programming language do you like best? | ok | Python | Python |
| Earliest start date | ok | May 2027 | May 2027 |
| upload Jordan_Testwell_resume.pdf | ok | Jordan_Testwell_resume.pdf | Jordan_Testwell_resume.pdf |
| I agree to the privacy policy | not in plan |  | Yes |
apply-gate: click Submit now on item 2 of 2026-10-27-apply-1 in this tab, then read the page that follows; on a confirmation page: node student/scripts/applied.mjs --batch-id '2026-10-27-apply-1' --item 2; if the site refuses the click or no confirmation shows: node student/scripts/apply-gate.mjs blocked --batch-id '2026-10-27-apply-1' --item 2 --reason '<what the page showed>', then tell the student to check first whether the application went through (a confirmation page in that tab or a confirmation email) and say "submitted" if it did, otherwise to click Submit themselves in that tab or come back to it later (the item is spent, so the session never clicks it again)
[exit 0]

(the session clicks Submit; the fixture page shows an error and no confirmation)
$ node scripts/apply-gate.mjs blocked --batch-id 2026-10-27-apply-1 --item 2 --reason 'the page showed "Something went wrong" after the click'
apply-gate: item 2 of 2026-10-27-apply-1 (Example Robotics) is marked blocked: the page showed "Something went wrong" after the click
apply-gate: tell the student: check first whether the application went through (a confirmation page in that tab or a confirmation email) and say "submitted" if it did; otherwise click Submit yourself in that tab, or come back to it later; when you have clicked it, say "submitted" (node student/scripts/applied.mjs --batch-id '2026-10-27-apply-1' --item 2)
[exit 0]

$ node scripts/apply-gate.mjs record --batch-id 2026-10-27-apply-1 --item 2 --read <root>/read-2.json --submit --words 'submit it' --go
apply-gate: item 2 of 2026-10-27-apply-1 is blocked: the site refused the submit click, so the session does not click it again; the student checks first whether the application went through (a confirmation page in that tab or a confirmation email) and says "submitted" if it did; otherwise the student clicks Submit themselves in that tab and says "submitted" (node student/scripts/applied.mjs --batch-id '2026-10-27-apply-1' --item 2); do not click Submit
[exit 3]

$ node scripts/batch.mjs status 2026-10-27-apply-1
1. Example Robotics | Software Engineer Intern | submitted
2. Example Robotics | Data Intern | blocked, user clicks or comes back
[exit 0]

(the student clicks Submit in that tab themselves and says "submitted")
$ node scripts/applied.mjs --batch-id 2026-10-27-apply-1 --item 2
budget: logged apply.pending for item 2 of 2026-10-27-apply-1
budget: logged apply.submit for item 2 of 2026-10-27-apply-1
tracker: added #2 Example Robotics: Data Intern as Applied
[exit 0]

## 9. In a scheduled run the gate refuses
$ CAREER_OPS_SCHEDULED=1 node scripts/apply-gate.mjs record --batch-id 2026-10-27-apply-1 --item 1 --read <root>/read-1.json --submit --words 'submit it' --go
apply-gate: refused: apply-gate.mjs record never runs inside the scheduled run or a headless batch; applications are submitted only in your own session after you say submit; nothing was recorded
[exit 3]

## 10. After applying: after-apply.mjs due on the day, and 46 days later (past the 45-day Applied close-out)
$ node scripts/after-apply.mjs due --today 2026-12-08
after-apply: nothing due today
[exit 0]

$ node scripts/after-apply.mjs due --today 2027-01-23
stale: Example Robotics, Software Engineer Intern looks stale (Applied 46 days); proposed Discarded, not changed: no status history for this row
stale: Example Robotics, Data Intern looks stale (Applied 46 days); proposed Discarded, not changed: no status history for this row
today: stale Example Robotics Applied 46 days
today: stale Example Robotics Applied 46 days
[exit 0]

data/action-log.tsv (action, company, approval, detail):
action	company	approval	detail
apply.pending	Example Robotics	go ahead	track=intern;batch=2026-10-27-apply-1;item=1;kind=apply.submit;go=1
apply.submit	Example Robotics		track=intern;batch=2026-10-27-apply-1;item=1
apply.pending	Example Robotics	send it	track=intern;batch=2026-10-27-apply-1;item=2;kind=apply.submit;go=1
apply.blocked	Example Robotics	the page showed "Something went wrong" after the click	batch=2026-10-27-apply-1;item=2
apply.pending	Example Robotics	user clicked submit	batch=2026-10-27-apply-1;item=2;kind=apply.submit
apply.submit	Example Robotics		track=intern;batch=2026-10-27-apply-1;item=2

data/applications.md:
# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-12-08 | Example Robotics | Software Engineer Intern | N/A | Applied | ✅ | - | submitted, batch 2026-10-27-apply-1 item 1, fit 3.5 |
| 2 | 2026-12-08 | Example Robotics | Data Intern | N/A | Applied | ✅ | - | submitted, batch 2026-10-27-apply-1 item 2, fit 3.5 |
```

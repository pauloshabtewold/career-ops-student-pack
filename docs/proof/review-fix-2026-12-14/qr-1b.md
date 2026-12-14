# Live proof, quality review qr-1b fixes (review 2026-12-14), pack

Fixture data only (fake companies and people, temp roots under /tmp/qr7-b/), no network, no browser, no model call, no
send or submit. "Before" is the thread branch head the review read (075c89f) in a detached
worktree; "after" is branch qr7-b. The driver scripts live in /tmp/qr7-b-tools/ (outside the fixture roots):
`setup.mjs` writes one apply batch of three fake items (item 3 already submitted) and a package manifest per item;
`proof.sh` runs the real CLIs (scripts/apply-gate.mjs, budget.mjs, batch.mjs) and the fill-plan --again target lookup;
`shared-probe.mjs` calls the real shared modules (lib/shared/reply-watch.mjs, form-answers.mjs, alert-parsers.mjs) and
outreach-day planDay. The shared files are byte-identical in both repos.

## QR1B-4, QR1B-5, QR1B-6: real CLIs

Command: `/tmp/qr7-b-tools/proof.sh <tree> K /tmp/qr7-b/root-K-<before|after>`

Before:

```
## QR1B-4: drop item 1 (never blocked), then a session apply.pending on it
$ node scripts/apply-gate.mjs drop --batch-id 2026-12-14-apply-1 --item 1 --reason posting closed --root ROOT --data-dir ROOT/data
apply-gate: item 1 of 2026-12-14-apply-1 (Example Co 1) is dropped: posting closed; it leaves the fill list and the blocked list
exit 0
$ node scripts/budget.mjs log apply.pending --kind apply.submit --batch-id 2026-12-14-apply-1 --item 1 --target https://boards.greenhouse.io/examplerobotics/jobs/9801 --company Example Co 1 --approval submit it --go --root ROOT --data-dir ROOT/data
logged apply.pending
exit 0
## QR1B-5: finish item 2 (CAPTCHA), drop it, then finish the dropped item 1
$ node scripts/apply-gate.mjs finish --batch-id 2026-12-14-apply-1 --item 2 --reason CAPTCHA --root ROOT --data-dir ROOT/data
apply-gate: item 2 of 2026-12-14-apply-1 (Example Co 2) moves to finish these yourself: CAPTCHA; it leaves the fill list, and the student finishes it in their own browser at the link on the batch page
exit 0
$ node scripts/apply-gate.mjs drop --batch-id 2026-12-14-apply-1 --item 2 --reason changed my mind --root ROOT --data-dir ROOT/data
apply-gate: item 2 of 2026-12-14-apply-1 (Example Co 2) is dropped: changed my mind; it leaves the fill list and the blocked list
exit 0
$ node scripts/apply-gate.mjs finish --batch-id 2026-12-14-apply-1 --item 1 --reason CAPTCHA --root ROOT --data-dir ROOT/data
apply-gate: item 1 of 2026-12-14-apply-1 already had a submit click: a CAPTCHA after the click is a blocked click (node student/scripts/apply-gate.mjs blocked --batch-id '2026-12-14-apply-1' --item 1 --reason CAPTCHA); nothing was recorded
exit 3
$ node scripts/batch.mjs status 2026-12-14-apply-1 --root ROOT --data-dir ROOT/data
1. Example Co 1 | SWE Intern | clicked, not confirmed: check https://boards.greenhouse.io/examplerobotics/jobs/9801
2. Example Co 2 | SWE Intern | on finish these yourself: CAPTCHA
3. Example Co 3 | SWE Intern | submitted
Finish these yourself:
  Example Co 2 | SWE Intern | https://boards.greenhouse.io/examplerobotics/jobs/9802 (CAPTCHA)
exit 0
## QR1B-6: fill-plan --again on the submitted item 3 (the target lookup alone; no model call is made here)
againTarget -> {"batchId":"2026-12-14-apply-1","item":3}
```

After:

```
## QR1B-4: drop item 1 (never blocked), then a session apply.pending on it
$ node scripts/apply-gate.mjs drop --batch-id 2026-12-14-apply-1 --item 1 --reason posting closed --root ROOT --data-dir ROOT/data
apply-gate: item 1 of 2026-12-14-apply-1 (Example Co 1) is dropped: posting closed; it leaves the fill list and the blocked list
exit 0
$ node scripts/budget.mjs log apply.pending --kind apply.submit --batch-id 2026-12-14-apply-1 --item 1 --target https://boards.greenhouse.io/examplerobotics/jobs/9801 --company Example Co 1 --approval submit it --go --root ROOT --data-dir ROOT/data
refused: item 1 of batch 2026-12-14-apply-1 is dropped (posting closed): the student is not applying, so the session neither fills nor submits it; if they submit it themselves after all, they say "submitted" (applied.mjs); do not click Submit
exit 3
## QR1B-5: finish item 2 (CAPTCHA), drop it, then finish the dropped item 1
$ node scripts/apply-gate.mjs finish --batch-id 2026-12-14-apply-1 --item 2 --reason CAPTCHA --root ROOT --data-dir ROOT/data
apply-gate: item 2 of 2026-12-14-apply-1 (Example Co 2) moves to finish these yourself: CAPTCHA; it leaves the fill list, and the student finishes it in their own browser at the link on the batch page
exit 0
$ node scripts/apply-gate.mjs drop --batch-id 2026-12-14-apply-1 --item 2 --reason changed my mind --root ROOT --data-dir ROOT/data
apply-gate: item 2 of 2026-12-14-apply-1 (Example Co 2) is dropped: changed my mind; it leaves the fill list and the blocked list, and finish these yourself
exit 0
$ node scripts/apply-gate.mjs finish --batch-id 2026-12-14-apply-1 --item 1 --reason CAPTCHA --root ROOT --data-dir ROOT/data
apply-gate: item 1 of 2026-12-14-apply-1 is dropped (posting closed): the student is not applying, so it does not go on finish these yourself; nothing was recorded
exit 3
$ node scripts/batch.mjs status 2026-12-14-apply-1 --root ROOT --data-dir ROOT/data
1. Example Co 1 | SWE Intern | dropped (not applying)
2. Example Co 2 | SWE Intern | dropped (not applying)
3. Example Co 3 | SWE Intern | submitted
exit 0
## QR1B-6: fill-plan --again on the submitted item 3 (the target lookup alone; no model call is made here)
againTarget refused: --again: item 3 of 2026-12-14-apply-1 is already submitted, so it is not prepared again; a new package now would not be the one that was sent
```

The --again CLI itself, after (before, it would go on to rebuild the submitted item's package with model calls, so it
was not run):

```
$ node scripts/fill-plan.mjs --again ROOT/data/packages/2026-12-14-item3/Test_resume.pdf --root ROOT --data-dir ROOT/data
--again: item 3 of 2026-12-14-apply-1 is already submitted, so it is not prepared again; a new package now would not be the one that was sent
exit 2
```

## QR1B-1, QR1B-2, QR1B-3, QR1B-7, QR1B-8: shared rules and outreach-day

Command: `node /tmp/qr7-b-tools/shared-probe.mjs <tree>/lib/shared <tree>/scripts/outreach-day.mjs`

Before:

```
## QR1B-1 replyEvent
other         | Unfortunately, we are moving forward with other candidates for this role.
other         | Unfortunately, we will not be able to offer you a position at this time.
other         | Unfortunately, we have selected another candidate.
question      | Unfortunately, we're slammed this week. Can we talk next week?
## QR1B-2 replyEvent
question      | I just referred you, can you let me know if you get the email?
question      | Hi Casey, I submitted a referral for you, let me know if you hear anything?
question      | Is your referral in? Let me know which role.
## QR1B-3 salaryAnswer (target $120K - $140K, label "Desired compensation")
null             answer "$120K - $140K" | The salary budget for this position is $90,000 - $110,000.
null             answer "$120K - $140K" | Compensation: $70,000 - $85,000 per year, non-exempt (overtime pay applies).
null             answer "$120K - $140K" | Home office budget: $10,000 - $12,000 per year
null             answer "$120K - $140K" | Overtime rate: $60 - $70 per hour
## QR1B-7 indeedRelayed (true = relayed reply, routed to outcomes)
relay with reader-filled jobs: false
real alert with jobs: false
## QR1B-8 planDay, a peer later named on a recorded interview
jobs for Pat Example: ["same-day"]
```

After:

```
## QR1B-1 replyEvent
rejection     | Unfortunately, we are moving forward with other candidates for this role.
rejection     | Unfortunately, we will not be able to offer you a position at this time.
rejection     | Unfortunately, we have selected another candidate.
question      | Unfortunately, we're slammed this week. Can we talk next week?
## QR1B-2 replyEvent
referral-made | I just referred you, can you let me know if you get the email?
referral-made | Hi Casey, I submitted a referral for you, let me know if you hear anything?
question      | Is your referral in? Let me know which role.
## QR1B-3 salaryAnswer (target $120K - $140K, label "Desired compensation")
[90000,110000]   answer "$110,000" | The salary budget for this position is $90,000 - $110,000.
[70000,85000]    answer "$85,000" | Compensation: $70,000 - $85,000 per year, non-exempt (overtime pay applies).
null             answer "$120K - $140K" | Home office budget: $10,000 - $12,000 per year
null             answer "$120K - $140K" | Overtime rate: $60 - $70 per hour
## QR1B-7 indeedRelayed (true = relayed reply, routed to outcomes)
relay with reader-filled jobs: true
real alert with jobs: false
## QR1B-8 planDay, a peer later named on a recorded interview
jobs for Pat Example: []
```

QR1B-7 also changes the inbox-pass prompt: mail from indeedemail.com that reads as a message about the application is to
get no jobs and no links from the reader. The real Gmail read is not verified here (it needs the owner's Gmail); the
routing is covered by the qr-1b tests, which classify the relay with classifyMail and check the prompt text.

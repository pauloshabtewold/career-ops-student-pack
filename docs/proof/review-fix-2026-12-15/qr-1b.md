# Quality gate 1b fixes of the eighth review (2026-12-15): live proof, pack

Before = thread head 39357a2 (a `git archive` copy under /tmp/qr1b-proof); after = this branch. Every run used fake
people, companies and links in temp roots. Nothing was sent, submitted or fetched: the LinkedIn page is a saved text
file, and the one fetch hook linkedin-send takes is stubbed.

## QR1B-1, QR1B-3 to QR1B-8: the real modules on the review's sentences

Command: `node /tmp/qr1b-proof/drivers/units.mjs <lib dir> <shared dir>` (the driver imports the real fact-gate.mjs and shared modules of the tree under test).

Before:

```text
## QR1B-1 fact gate (flagged items)
[] <= I interned at U.S. Express last summer.
[] <= I won the U.S. Open last year.
[] <= My B.S. Award came from the dean.
[] <= I am authorized to work in the U.S. My weekly shipment report taught me a lot.
[] <= I am finishing my B.S. Building a weekly shipment report in SQL taught me a lot.
## QR1B-3 postedRange
null <= Base salary $100,000 - $120,000, OTE $150,000 - $180,000.
null <= Base salary: $100,000 - $120,000 | OTE: $150,000 - $180,000
null <= Base salary range: $100,000 - $120,000 (OTE $150,000 - $180,000).
null <= Base salary $100,000 - $120,000, on-call pay $5,000 - $8,000.
null <= OTE $150,000 - $180,000.
## QR1B-4 replyEvent
question <= Thanks for reaching out. The position has been filled, but would you like to hear about other roles?
question <= Unfortunately the internship has been filled, so I cannot refer you, but want to chat anyway?
question <= We are no longer hiring for that team, are you open to other teams?
question <= Sadly the job was closed last week, does that make sense?
question <= The intern role has been filled? I thought it was open
## QR1B-5 indeedRelayed (from a1b2c3 at indeedemail.com, no jobs, no links)
false <= Acme wants to schedule an instant interview with you | Pick a time that works for you for your Data Analyst application.
false <= Acme Corp - Data Analyst | Hi Casey, we reviewed your application and are hiring for this role now. When are you free to talk?
false <= Next steps for Data Analyst at Acme | Acme is hiring and moved you to the next step. Please complete the assessment.
false <= Schedule an interview directly from Indeed | Acme is hiring a Data Analyst in Austin, TX. Book a call with the hiring team.
## QR1B-6 ruleCategoryOf about
this <= Have you ever worked for a firm hired by us?
this <= Have you ever worked for a company owned by us?
this <= Have you ever worked for a firm retained by us?
this <= Have you ever worked for a company contracted by us?
this <= Have you ever worked for a firm engaged by us to provide audit services?
this <= Have you ever worked for Acme Corp?
## QR1B-7 hasFirstMessageAsk
false <= Would it be possible to send my resume to the hiring team?
false <= Do you think you could share my profile with the recruiter?
false <= Would you be up for sharing my profile with your manager?
false <= I would love it if you could send my resume to the hiring manager.
false <= Would you mind taking a look at my resume and passing it on?
true <= I would consider getting my resume reviewed by a mentor first.
true <= I noticed you mentor students; would you be open to sharing advice on my profile?
## QR1B-8 otherPostingForm
true <= https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/3f2c9a10-1b2c-4d5e-8f90-123456789abc?dcr_ci=Acme
true <= https://jobs.smartrecruiters.com/oneclick-ui/company/Globex/publication/3f2c9a10-1b2c-4d5e-8f90-123456789abc
true <= https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&reqNo=456789
true <= https://globex.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&reqNo=456789
```

After:

```text
## QR1B-1 fact gate (flagged items)
["U.S. Express"] <= I interned at U.S. Express last summer.
["U.S. Open"] <= I won the U.S. Open last year.
["B.S. Award"] <= My B.S. Award came from the dean.
[] <= I am authorized to work in the U.S. My weekly shipment report taught me a lot.
[] <= I am finishing my B.S. Building a weekly shipment report in SQL taught me a lot.
## QR1B-3 postedRange
{"min":100000,"max":120000,"unit":"year","hourly":false} <= Base salary $100,000 - $120,000, OTE $150,000 - $180,000.
{"min":100000,"max":120000,"unit":"year","hourly":false} <= Base salary: $100,000 - $120,000 | OTE: $150,000 - $180,000
{"min":100000,"max":120000,"unit":"year","hourly":false} <= Base salary range: $100,000 - $120,000 (OTE $150,000 - $180,000).
{"min":100000,"max":120000,"unit":"year","hourly":false} <= Base salary $100,000 - $120,000, on-call pay $5,000 - $8,000.
null <= OTE $150,000 - $180,000.
## QR1B-4 replyEvent
posting-closed <= Thanks for reaching out. The position has been filled, but would you like to hear about other roles?
posting-closed <= Unfortunately the internship has been filled, so I cannot refer you, but want to chat anyway?
posting-closed <= We are no longer hiring for that team, are you open to other teams?
posting-closed <= Sadly the job was closed last week, does that make sense?
question <= The intern role has been filled? I thought it was open
## QR1B-5 indeedRelayed (from a1b2c3 at indeedemail.com, no jobs, no links)
true <= Acme wants to schedule an instant interview with you | Pick a time that works for you for your Data Analyst application.
true <= Acme Corp - Data Analyst | Hi Casey, we reviewed your application and are hiring for this role now. When are you free to talk?
true <= Next steps for Data Analyst at Acme | Acme is hiring and moved you to the next step. Please complete the assessment.
false <= Schedule an interview directly from Indeed | Acme is hiring a Data Analyst in Austin, TX. Book a call with the hiring team.
## QR1B-6 ruleCategoryOf about
other <= Have you ever worked for a firm hired by us?
other <= Have you ever worked for a company owned by us?
other <= Have you ever worked for a firm retained by us?
other <= Have you ever worked for a company contracted by us?
other <= Have you ever worked for a firm engaged by us to provide audit services?
this <= Have you ever worked for Acme Corp?
## QR1B-7 hasFirstMessageAsk
true <= Would it be possible to send my resume to the hiring team?
true <= Do you think you could share my profile with the recruiter?
true <= Would you be up for sharing my profile with your manager?
true <= I would love it if you could send my resume to the hiring manager.
true <= Would you mind taking a look at my resume and passing it on?
false <= I would consider getting my resume reviewed by a mentor first.
false <= I noticed you mentor students; would you be open to sharing advice on my profile?
## QR1B-8 otherPostingForm
false <= https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/3f2c9a10-1b2c-4d5e-8f90-123456789abc?dcr_ci=Acme
true <= https://jobs.smartrecruiters.com/oneclick-ui/company/Globex/publication/3f2c9a10-1b2c-4d5e-8f90-123456789abc
false <= https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&reqNo=456789
true <= https://globex.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&reqNo=456789
```

## QR1B-2: linkedin-send pending on a saved 1st-degree profile page

Command: `node /tmp/qr1b-proof/drivers/ou1-k.mjs <tree>` (linkedin-send.mjs main with the stubbed fetch, then the action log, outreach-drafts knownTrueFacts and the real `scripts/pilot-report.mjs` CLI)

Before:

```text
linkedin-send pending exit 3: linkedin-send: item 1 of 2026-03-10-outreach-1 (Contact Alpha at Acme Example, linkedin.connect) refused: Contact Alpha is already a 1st-degree connection, so this connection request is closed and next moves on; recorded as connected, so the next round drafts a warm opener; click nothing
action rows: linkedin.closed, linkedin.accept
warm-opener known facts: ["On March 10, 2026, the reader accepted the student's LinkedIn connection request."]
pilot-report: 2026-W11 requests=0 accepts=1 accept_rate=n/a messages=0 warnings=0 submits=0 responses=0 assessments=0 interviews=0 offers=0
```

After:

```text
linkedin-send pending exit 3: linkedin-send: item 1 of 2026-03-10-outreach-1 (Contact Alpha at Acme Example, linkedin.connect) refused: Contact Alpha is already a 1st-degree connection, so this connection request is closed and next moves on; recorded as connected, so the next round drafts a warm opener; click nothing
action rows: linkedin.closed, linkedin.connected
warm-opener known facts: ["On March 10, 2026, the reader was already a LinkedIn connection of the student (no connection request was sent)."]
pilot-report: no activity recorded yet
```

QR1B-9 is personal only: the pack already frees a withdrawn item at once (waitingKeys reads approvedItem, whose CLOSED list holds outreach.withdrawn), so nothing changed here.

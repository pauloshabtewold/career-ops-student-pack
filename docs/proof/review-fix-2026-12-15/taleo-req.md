# QR2-4 finished: a Taleo reqNo recorded at the first form visit (live proof, pack)

Date: 2026-12-15. Fixture data only: a temp root, a fake Acme Taleo tenant (acme.taleo.net), posting job=2400123, this posting's login step reqNo=456789, another posting's login step reqNo=999111. No network, no model, nothing submitted.

What is recorded where: session-fill import-read saves the tab address of the first form visit as pageUrl in the form read file (data form-fields file of the posting URL). apply-gate record and a later import-read now pass that address to otherPostingForm as seen addresses. A Taleo reqNo seen there (or in a plan URL) on the same tenant must match the read's reqNo; with none seen, a tenant login step stays this posting's form as before (QR1B-8).

Probe: /tmp/tal-proof/probe.mjs <repo> <pack|personal> (kept outside the repo). Steps: 1 import-read reqNo=456789, 2 import-read reqNo=999111, 3 apply-gate record reqNo=999111, 4 apply-gate record reqNo=456789. Before = a detached worktree of origin/main, after = the taleo-req branch.

Before: step 2 overwrote the recorded first visit and step 3 accepted the other posting's login tab (exit 0, ready to show for submit). After: step 2 and step 3 refuse it (exit 3) and step 4, this posting's own step, passes.

```
=== pack before (<repo>)
otherPostingForm(posting, reqNo=999111)             false
otherPostingForm(posting, reqNo=999111, seen 456789) false
otherPostingForm(posting, reqNo=456789, seen 456789) false
1 import-read reqNo=456789 (first form visit): exit 0
  session-fill: saved the page read of 1 field(s) as the form read of https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=2400123&lang=en (no submit button found); fill-plan builds the plan's fields from it; a plan already in a batch is filled in the session from the page (session-fill.mjs answer)
2 import-read reqNo=999111 (later tab): exit 0
  session-fill: saved the page read of 1 field(s) as the form read of https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=2400123&lang=en (no submit button found); fill-plan builds the plan's fields from it; a plan already in a batch is filled in the session from the page (session-fill.mjs answer)
3 record reqNo=999111: exit 0
  apply-gate: item 1 of 2026-12-15-apply-1: Acme Data Intern
  | Field | Status | Plan | Page |
  |---|---|---|---|
  | Full name | ok | Jordan Testwell | Jordan Testwell |
  apply-gate: the tab is ready: show the student this table and the summary below, then wait for their answer
  apply-gate: when their reply is a clear, unconditional go-ahead for this application (judge it; a question, a condition or a no is not): read the form again, then node student/scripts/apply-gate.mjs record --batch-id '2026-12-15-apply-1' --item 1 --read FILE --submit --words '<their reply verbatim, single-quoted>' --go
  apply-gate: when they say "submitted" (they clicked Submit themselves): node student/scripts/applied.mjs --batch-id '2026-12-15-apply-1' --item 1
  Summary:
  - company: Acme
  - role: Data Intern
  - resume: none in the plan
  - letter: not attached
  - answers from rules or your saved files: Full name
  - answers from you: none
  - unusual: none
  - consent boxes ticked: none
  - uploads: none
  - missing requirements: none listed
  Submit?
4 record reqNo=456789: exit 3
  apply-gate: the read is from https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&redirectionURI=https%3A%2F%2Facme.taleo.net%2Fcareersection%2Fex%2Fapplication.ftl&reqNo=456789, not the form of this item (expected https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=2400123&lang=en); read the right tab. If this tab is the item's form at another address (a login step, a redirect or an embedded form) and the student confirms that address, save that read with node student/scripts/session-fill.mjs import-read --read <file> --batch-id '2026-12-15-apply-1' --item 1 (it refuses another posting's form on the same site), then run record again
=== pack after (<repo>)
otherPostingForm(posting, reqNo=999111)             false
otherPostingForm(posting, reqNo=999111, seen 456789) true
otherPostingForm(posting, reqNo=456789, seen 456789) false
1 import-read reqNo=456789 (first form visit): exit 0
  session-fill: saved the page read of 1 field(s) as the form read of https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=2400123&lang=en (no submit button found); fill-plan builds the plan's fields from it; a plan already in a batch is filled in the session from the page (session-fill.mjs answer)
2 import-read reqNo=999111 (later tab): exit 3
  session-fill: the read is from https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&redirectionURI=https%3A%2F%2Facme.taleo.net%2Fcareersection%2Fex%2Fapplication.ftl&reqNo=999111, which names none of the job ids of https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=2400123&lang=en: it looks like another posting's form on the same site, so nothing was saved. Read the tab of this posting's form; only if the student confirms https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&redirectionURI=https%3A%2F%2Facme.taleo.net%2Fcareersection%2Fex%2Fapplication.ftl&reqNo=999111 is this posting's form, rerun with --yes
3 record reqNo=999111: exit 3
  apply-gate: the read is from https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&redirectionURI=https%3A%2F%2Facme.taleo.net%2Fcareersection%2Fex%2Fapplication.ftl&reqNo=999111, not the form of this item: it is another posting's form on the same site and names none of this item's job ids (expected https://acme.taleo.net/careersection/ex/jobdetail.ftl?job=2400123&lang=en). Read the tab of this item's form; do not save this read with import-read
4 record reqNo=456789: exit 0
  apply-gate: item 1 of 2026-12-15-apply-1: Acme Data Intern
  | Field | Status | Plan | Page |
  |---|---|---|---|
  | Full name | ok | Jordan Testwell | Jordan Testwell |
  apply-gate: the tab is ready: show the student this table and the summary below, then wait for their answer
  apply-gate: when their reply is a clear, unconditional go-ahead for this application (judge it; a question, a condition or a no is not): read the form again, then node student/scripts/apply-gate.mjs record --batch-id '2026-12-15-apply-1' --item 1 --read FILE --submit --words '<their reply verbatim, single-quoted>' --go
  apply-gate: when they say "submitted" (they clicked Submit themselves): node student/scripts/applied.mjs --batch-id '2026-12-15-apply-1' --item 1
  Summary:
  - company: Acme
  - role: Data Intern
  - resume: none in the plan
  - letter: not attached
  - answers from rules or your saved files: Full name
  - answers from you: none
  - unusual: none
  - consent boxes ticked: none
  - uploads: none
  - missing requirements: none listed
  Submit?
```

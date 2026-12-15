# Quality gate qr-2 fixes: live proof (2026-12-15)

The reviewer's probes (/tmp/qr8c/probes/, from the qr-2 report) were run against the real modules of both repos: a
`git archive` of the thread heads (personal fef77cd, pack be5dda7) for "before", and the qr8-c worktrees for "after".
fact-gate.mjs, the shared modules (form-answers, form-url, outreach-text, reply-watch, answer-rules, alert-parsers),
personal merge-staging.mjs `plan` and pack merge-post.mjs `mergePost` on a temp root. Fetch is stubbed to throw; no
network, no model, nothing sent or submitted. The shared modules are byte-identical in the two repos
(`node local/v2/tools/sync-shared.mjs --check`: identical), so the shared probes ran once, on the pack copy.

What changed, per finding:
- QR2-1: "I interned at U.S. Express" is flagged when the posting names U.S. Express only as a client.
- QR2-2: the three OTE / "including ..." ranges are null, so the salary answer is the target, not a non-base max.
- QR2-3: "U.S. However,", "U.S. Happy", "U.S. Data work", "B.S. Recently" stay clean; "U.S. Express" is still flagged.
- QR2-4: a Taleo login step whose redirectionURI names job=999111 is another posting's form.
- QR2-5, QR2-7: "possible for you to share my resume" is an ask; "it was possible to submit" and "I ... will pass it
  on" are not.
- QR2-6: closures the contact asks about read as a question.
- QR2-8: "Acme Corp, a company founded by / backed by / owned by ..." is about this company.
- QR2-9: the LinkedIn-then-Indeed twin in the same city is one job (dupCT 1) in both repos.
- QR2-10: an Indeed alert with jobs whose snippet names a recent application or an assessment stays an alert.

Not changed: the Taleo `login.jsf?reqNo=999111` row stays false (this posting's form). reqNo is Taleo's internal
requisition number, which the posting URL never shows; the QR1B-8 table row (posting job=2400123, login reqNo=456789)
must stay "its form", so a differing reqNo cannot be read as another posting.

## Before

```
### before (P fef77cd, K be5dda7)
$ POSTING=... node probes/fg2.mjs <pack> (QR2-1)
[] <= I interned at U.S. Express last summer.
["Initech Logistics"] <= I interned at Initech Logistics last summer.
$ node probes/fg2.mjs <personal local/v2> (QR2-3)
["U.S. However"] <= I am authorized to work in the U.S. However, I would need a start date after May.
["U.S. Happy"] <= I am authorized to work in the U.S. Happy to share more.
["U.S. Data"] <= I am authorized to work in the U.S. Data work is what I enjoy.
["B.S. Recently"] <= I am finishing my B.S. Recently I built dashboards.
["U.S. Express"] <= I interned at U.S. Express last summer.
$ node probes/sal4.mjs <shared> (QR2-2)
{"min":100000,"max":120000,"unit":"year","hourly":false} | $120,000 <= The range is $100,000 - $120,000, OTE with a base of $70,000.
{"min":100000,"max":120000,"unit":"year","hourly":false} | $120,000 <= Pay: $100,000 - $120,000, including a $20,000 signing bonus.
{"min":100000,"max":120000,"unit":"year","hourly":false} | $120,000 <= Compensation: $100,000 - $120,000, including on-call pay of $5,000.
null | $130K - $150K <= Compensation: $100,000 - $120,000, including on-call pay.
{"min":100000,"max":120000,"unit":"year","hourly":false} | $120,000 <= Total compensation $100,000 - $120,000, OTE $150,000.
$ node probes/furl.mjs <shared> (QR2-4)
false | https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&redirectionURI=https%3A%2F%2Facme.taleo.net%2Fcareersection%2F2%2Fjobapply.ftl%3Fjob%3D456789
false | https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&redirectionURI=https%3A%2F%2Facme.taleo.net%2Fcareersection%2F2%2Fjobapply.ftl%3Fjob%3D999111
false | https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&reqNo=999111
true | https://acme.taleo.net/careersection/2/jobapply.ftl?job=999111&lang=en
false | https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/3f2c0000-aaaa-bbbb-cccc-111122223333?dcr_ci=Acme
true | https://jobs.smartrecruiters.com/Acme/744000000000001-sales-intern
true | https://jobs.smartrecruiters.com/oneclick-ui/company/Globex/publication/3f2c?dcr_ci=Globex
$ node probes/ask3.mjs <shared> (QR2-5, QR2-7)
true | I was glad it was possible to submit my application before the deadline.
true | I am happy to send my resume over if useful, but mostly I would love to hear about your work.
true | I just updated my profile and will pass it on to my career advisor.
true | Is it possible to get my profile in front of your recruiter?
false | Would you mind forwarding it on? It is my resume for the Data role.
true | Could you, if you have time, pass along my resume?
true | Would you be able to send my resume along to the team?
false | Would it be possible for you to share my resume with the team?
true | Do you think you might be able to forward my resume?
true | If you could please send my resume to the hiring manager, I would be grateful.
true | Would you be up for passing my name along to the team?
$ node probes/rw2.mjs <shared> (QR2-6)
"posting-closed" | Could you check whether the role is closed on your end before I reach out?
"posting-closed" | Can you confirm the position was filled already? I can ask the recruiter.
"posting-closed" | Would it help if I told you the job is no longer available for referrals?
"question" | Do you know if the role was closed last week?
"posting-closed" | Not sure, the role was closed I think? Let me check with the recruiter and get back to you.
"question" | Hmm, the role is closed? Let me check and get back to you.
"posting-closed" | I wonder if the position has been filled already. I can check.
"question" | Why do you think the job was closed? It still shows on our site.
"question" | Who told you the position has been filled? It is still open.
"question" | Are we sure the role has been filled, or is it still open?
$ node probes/rules2.mjs <shared> (QR2-8)
{"category":"previously_employed","shape":"yes-no","about":"other"} <= Have you ever worked for Acme Corp, a company founded by engineers?
{"category":"previously_employed","shape":"yes-no","about":"other"} <= Have you ever worked for Acme Corp, a firm trusted by 500 hospitals?
{"category":"previously_employed","shape":"yes-no","about":"other"} <= Have you ever worked for Acme Corp, a company backed by Sequoia?
{"category":"previously_employed","shape":"yes-no","about":"other"} <= Have you previously been employed by Acme Corp, a company owned by Globex Holdings?
{"category":"previously_employed","shape":"yes-no","about":"other"} <= Have you ever worked for a company acquired by us?
{"category":"previously_employed","shape":"yes-no","about":"other"} <= Have you ever worked for a company run by us?
{"category":"previously_employed","shape":"yes-no","about":"other"} <= Have you ever worked for an agency funded by us?
$ node probes/p-cross.mjs <personal> (QR2-9)
cross-aggregator same job: {"staged":1,"dupUrl":0,"dupCT":0,"dupReq":0,"blacklisted":0,"pending":1,"flagged":0,"malformed":0}
cross-aggregator same job, no extid: {"staged":1,"dupUrl":0,"dupCT":1,"dupReq":0,"blacklisted":0,"pending":0,"flagged":0,"malformed":0}
linkedin slug vs id same job: {"staged":1,"dupUrl":0,"dupCT":1,"dupReq":0,"blacklisted":0,"pending":0,"flagged":0,"malformed":0}
$ node probes/k-cross.mjs <pack> (QR2-9)
{"staged":1,"dupUrl":0,"dupCT":0,"workdayRepost":0,"blacklisted":0,"malformed":0,"joined":0,"flagged":1,"added":0,"replaced":0,"expanded":0}
2 needs-url rows in Flagged
$ node probes/indeed2.mjs <shared> (QR2-10)
true | jobs 1 | Data Analyst at Globex | Because of your recent application to Data Analyst, Globex and 5 others are hiring.
true | jobs 1 | Data Analyst at Globex | Stand out: complete an Excel assessment before you apply.
true | jobs 1 | Data Analyst at Globex | Finish your Indeed application profile to apply faster.
false | jobs 1 | Jobs picked for Casey | Your next step: apply to Data Analyst at Globex in Austin, TX.
true | jobs 0 | Data Analyst at Globex | Globex is hiring a Data Analyst in Austin, TX. Apply now.
true | jobs 0 | Globex is hiring | Data Analyst - Austin, TX. Easily apply.
false | jobs 1 | Data Analyst at Globex | Globex is hiring a Data Analyst in Austin, TX. Apply now.
```

## After

```
### after (branch qr8-c)
$ POSTING=... node probes/fg2.mjs <pack> (QR2-1)
["U.S. Express"] <= I interned at U.S. Express last summer.
["Initech Logistics"] <= I interned at Initech Logistics last summer.
$ node probes/fg2.mjs <personal local/v2> (QR2-3)
[] <= I am authorized to work in the U.S. However, I would need a start date after May.
[] <= I am authorized to work in the U.S. Happy to share more.
[] <= I am authorized to work in the U.S. Data work is what I enjoy.
[] <= I am finishing my B.S. Recently I built dashboards.
["U.S. Express"] <= I interned at U.S. Express last summer.
$ node probes/sal4.mjs <shared> (QR2-2)
null | $130K - $150K <= The range is $100,000 - $120,000, OTE with a base of $70,000.
null | $130K - $150K <= Pay: $100,000 - $120,000, including a $20,000 signing bonus.
null | $130K - $150K <= Compensation: $100,000 - $120,000, including on-call pay of $5,000.
null | $130K - $150K <= Compensation: $100,000 - $120,000, including on-call pay.
{"min":100000,"max":120000,"unit":"year","hourly":false} | $120,000 <= Total compensation $100,000 - $120,000, OTE $150,000.
$ node probes/furl.mjs <shared> (QR2-4)
false | https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&redirectionURI=https%3A%2F%2Facme.taleo.net%2Fcareersection%2F2%2Fjobapply.ftl%3Fjob%3D456789
true | https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&redirectionURI=https%3A%2F%2Facme.taleo.net%2Fcareersection%2F2%2Fjobapply.ftl%3Fjob%3D999111
false | https://acme.taleo.net/careersection/iam/accessmanagement/login.jsf?lang=en&reqNo=999111
true | https://acme.taleo.net/careersection/2/jobapply.ftl?job=999111&lang=en
false | https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/3f2c0000-aaaa-bbbb-cccc-111122223333?dcr_ci=Acme
true | https://jobs.smartrecruiters.com/Acme/744000000000001-sales-intern
true | https://jobs.smartrecruiters.com/oneclick-ui/company/Globex/publication/3f2c?dcr_ci=Globex
$ node probes/ask3.mjs <shared> (QR2-5, QR2-7)
false | I was glad it was possible to submit my application before the deadline.
true | I am happy to send my resume over if useful, but mostly I would love to hear about your work.
false | I just updated my profile and will pass it on to my career advisor.
true | Is it possible to get my profile in front of your recruiter?
false | Would you mind forwarding it on? It is my resume for the Data role.
true | Could you, if you have time, pass along my resume?
true | Would you be able to send my resume along to the team?
true | Would it be possible for you to share my resume with the team?
true | Do you think you might be able to forward my resume?
true | If you could please send my resume to the hiring manager, I would be grateful.
true | Would you be up for passing my name along to the team?
$ node probes/rw2.mjs <shared> (QR2-6)
"question" | Could you check whether the role is closed on your end before I reach out?
"question" | Can you confirm the position was filled already? I can ask the recruiter.
"question" | Would it help if I told you the job is no longer available for referrals?
"question" | Do you know if the role was closed last week?
"question" | Not sure, the role was closed I think? Let me check with the recruiter and get back to you.
"question" | Hmm, the role is closed? Let me check and get back to you.
"other" | I wonder if the position has been filled already. I can check.
"question" | Why do you think the job was closed? It still shows on our site.
"question" | Who told you the position has been filled? It is still open.
"question" | Are we sure the role has been filled, or is it still open?
$ node probes/rules2.mjs <shared> (QR2-8)
{"category":"previously_employed","shape":"yes-no","about":"this"} <= Have you ever worked for Acme Corp, a company founded by engineers?
{"category":"previously_employed","shape":"yes-no","about":"other"} <= Have you ever worked for Acme Corp, a firm trusted by 500 hospitals?
{"category":"previously_employed","shape":"yes-no","about":"this"} <= Have you ever worked for Acme Corp, a company backed by Sequoia?
{"category":"previously_employed","shape":"yes-no","about":"this"} <= Have you previously been employed by Acme Corp, a company owned by Globex Holdings?
{"category":"previously_employed","shape":"yes-no","about":"other"} <= Have you ever worked for a company acquired by us?
{"category":"previously_employed","shape":"yes-no","about":"other"} <= Have you ever worked for a company run by us?
{"category":"previously_employed","shape":"yes-no","about":"other"} <= Have you ever worked for an agency funded by us?
$ node probes/p-cross.mjs <personal> (QR2-9)
cross-aggregator same job: {"staged":1,"dupUrl":0,"dupCT":1,"dupReq":0,"blacklisted":0,"pending":0,"flagged":0,"malformed":0}
cross-aggregator same job, no extid: {"staged":1,"dupUrl":0,"dupCT":1,"dupReq":0,"blacklisted":0,"pending":0,"flagged":0,"malformed":0}
linkedin slug vs id same job: {"staged":1,"dupUrl":0,"dupCT":1,"dupReq":0,"blacklisted":0,"pending":0,"flagged":0,"malformed":0}
$ node probes/k-cross.mjs <pack> (QR2-9)
{"staged":1,"dupUrl":0,"dupCT":1,"workdayRepost":0,"blacklisted":0,"malformed":0,"joined":0,"flagged":0,"added":0,"replaced":0,"expanded":0}
1 needs-url rows in Flagged
$ node probes/indeed2.mjs <shared> (QR2-10)
false | jobs 1 | Data Analyst at Globex | Because of your recent application to Data Analyst, Globex and 5 others are hiring.
false | jobs 1 | Data Analyst at Globex | Stand out: complete an Excel assessment before you apply.
false | jobs 1 | Data Analyst at Globex | Finish your Indeed application profile to apply faster.
false | jobs 1 | Jobs picked for Casey | Your next step: apply to Data Analyst at Globex in Austin, TX.
true | jobs 0 | Data Analyst at Globex | Globex is hiring a Data Analyst in Austin, TX. Apply now.
true | jobs 0 | Globex is hiring | Data Analyst - Austin, TX. Easily apply.
false | jobs 1 | Data Analyst at Globex | Globex is hiring a Data Analyst in Austin, TX. Apply now.
```

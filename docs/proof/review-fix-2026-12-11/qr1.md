# QR-1 fixes: live proof (pack)

## Live proof, before and after on fixtures

Before = the branch head before this fix (`git worktree add --detach /tmp/qr1-before-{p,k} HEAD`); after = the working tree with the fix. Fixture data under /tmp/qr1/ only; nothing sent, submitted or fetched. Drivers: /tmp/qr1/rules.mjs, fd2-live.sh, fd2-pack-live.sh, prefilter-live.sh, prefilter-pack-live.sh, ou5.mjs, fd5.sh.

### TR-2, TR-1, TR-4, AP-2, OU-2, OU-3 (`node /tmp/qr1/rules.mjs <checkout> pack`)

Before:

```
## TR-2 riskRules
-             You must pay for the company-issued equipment.
-             Candidates must pay the company training fee.
-             You must purchase the company laptop through our store.
-             You must pay the vendor for your onboarding kit.
-             You must buy the business starter kit for $129.
-             New hires are required to pay a one-time account activation fee of $60.
-             Interns must purchase a company-branded uniform.
-             Trainees must pay for company training materials.
-             You must pay 49.99 to activate your account.
-             You must deposit customer checks daily.
-             You must pay vendor invoices on time.
-             Interns will purchase orders in SAP.
-             You will need to wire funds between company accounts.
## TR-1 jdRule
-             This position is closed until further notice.
-             Unfortunately this job is closed until spring.
closed        The position will remain open until a candidate is selected or this position has been filled.
-             Open until this position is filled.
## TR-4 requiredYears
0             Qualifications: Software engineers with 4+ years of professional experience.
0             Applicants should be engineers with 5+ years of experience.
0             Ideal candidates are software engineers with 3+ years of experience.
0             Data scientists with 3+ years of industry experience are encouraged to apply.
0             As an intern you will be mentored by engineers with 10+ years of experience.
## AP-2 checkSessionAnswer (saved:work_authorization)
accepted      "Will you now or in the future require visa sponsorship?" key=none saved="US citizen"
accepted      "Are you a US citizen?" key=none saved="permanent resident"
accepted      "Are you legally authorized to work in the US?" key=work_authorization saved="US citizen"
## OU-2 contactKind
null                   Acme   Software Engineer at Acme | ex-Google
null                   Acme   Software Engineer at Acme, formerly Meta
null                   Acme   Building reliable systems at scale | SWE @ Acme
null                   Acme   University Recruiter for Intern and New Grad roles
null                   Acme   Campus Recruiter | Intern & Co-op Hiring
null                   Amazon Software Engineer at AWS
null                   Acme   Former SWE at Acme
null                   Acme   Software Engineer at Beta Corp / ex-Acme
null                   Acme   Software Engineer Intern at Acme
## OU-3 profileProblem(linkedin.message)
null (may send)                                                          card: · 3rd | Engineer | Follow Message More
null (may send)                                                          card: · 1st | Engineer | Message More
```

After (personal prints the same lines: `diff` of the two after outputs is empty):

```
## TR-2 riskRules
scam-payment  You must pay for the company-issued equipment.
scam-payment  Candidates must pay the company training fee.
scam-payment  You must purchase the company laptop through our store.
scam-payment  You must pay the vendor for your onboarding kit.
scam-payment  You must buy the business starter kit for $129.
scam-payment  New hires are required to pay a one-time account activation fee of $60.
scam-payment  Interns must purchase a company-branded uniform.
scam-payment  Trainees must pay for company training materials.
scam-payment  You must pay 49.99 to activate your account.
-             You must deposit customer checks daily.
-             You must pay vendor invoices on time.
-             Interns will purchase orders in SAP.
-             You will need to wire funds between company accounts.
## TR-1 jdRule
closed        This position is closed until further notice.
closed        Unfortunately this job is closed until spring.
-             The position will remain open until a candidate is selected or this position has been filled.
-             Open until this position is filled.
## TR-4 requiredYears
4             Qualifications: Software engineers with 4+ years of professional experience.
5             Applicants should be engineers with 5+ years of experience.
3             Ideal candidates are software engineers with 3+ years of experience.
3             Data scientists with 3+ years of industry experience are encouraged to apply.
0             As an intern you will be mentored by engineers with 10+ years of experience.
## AP-2 checkSessionAnswer (saved:work_authorization)
refused       "Will you now or in the future require visa sponsorship?" key=none saved="US citizen"
refused       "Are you a US citizen?" key=none saved="permanent resident"
accepted      "Are you legally authorized to work in the US?" key=work_authorization saved="US citizen"
## OU-2 contactKind
early-career-engineer  Acme   Software Engineer at Acme | ex-Google
early-career-engineer  Acme   Software Engineer at Acme, formerly Meta
early-career-engineer  Acme   Building reliable systems at scale | SWE @ Acme
university-recruiter   Acme   University Recruiter for Intern and New Grad roles
university-recruiter   Acme   Campus Recruiter | Intern & Co-op Hiring
early-career-engineer  Amazon Software Engineer at AWS
null                   Acme   Former SWE at Acme
null                   Acme   Software Engineer at Beta Corp / ex-Acme
null                   Acme   Software Engineer Intern at Acme
## OU-3 profileProblem(linkedin.message)
the profile card does not mark this person as a 1st-degree connection    card: · 3rd | Engineer | Follow Message More
null (may send)                                                          card: · 1st | Engineer | Message More
```

### TR-3 (`/tmp/qr1/prefilter-pack-live.sh <checkout>`, the real `scripts/prefilter.mjs` CLI on a temp root with the parity fixture config)

Before: the senior tech titles fail only as "not an early-career title" from the preset include list; the level rule reads none of them:

```
TRIAGE: FAIL | https://example.com/jobs/1 | 0.0/5 | Title pre-filter: not an early-career title (SDE III)
TRIAGE: FAIL | https://example.com/jobs/3 | 0.0/5 | Title pre-filter: not an early-career title (Software Engineer, III)
TRIAGE: FAIL | https://example.com/jobs/4 | 0.0/5 | Title pre-filter: not an early-career title (Software Engineer - II)
TRIAGE: FAIL | https://example.com/jobs/5 | 0.0/5 | Title pre-filter: not an early-career title (Member of Technical Staff III)
```

After: the level rule names them; Grade 4 Teacher, Staff Nurse III and Level 3 NICU keep their non-level reasons, and "Software Engineer II (New Grad)" passes in both runs:

```
TRIAGE: FAIL | https://example.com/jobs/1 | 0.0/5 | Title pre-filter: level III+ (SDE III)
TRIAGE: FAIL | https://example.com/jobs/2 | 0.0/5 | Title pre-filter: level III+ (SWE III)
TRIAGE: FAIL | https://example.com/jobs/3 | 0.0/5 | Title pre-filter: level III+ (Software Engineer, III)
TRIAGE: FAIL | https://example.com/jobs/4 | 0.0/5 | Title pre-filter: level II without new-grad wording (Software Engineer - II)
TRIAGE: FAIL | https://example.com/jobs/5 | 0.0/5 | Title pre-filter: level III+ (Member of Technical Staff III)
TRIAGE: FAIL | https://example.com/jobs/6 | 0.0/5 | Title pre-filter: not an early-career title (Grade 4 Teacher)
TRIAGE: FAIL | https://example.com/jobs/7 | 0.0/5 | Title pre-filter: excluded title (Staff Nurse III)
TRIAGE: FAIL | https://example.com/jobs/8 | 0.0/5 | Title pre-filter: excluded title (Nurse Resident - Level 3 NICU)
```

### FD-2 (`/tmp/qr1/fd2-pack-live.sh <checkout>`: the real `student/scripts/applied.mjs --company --role --url` in a fake upstream root that links the real merge-tracker.mjs, set-status.mjs and tracker-utils.mjs; submit date 2026-12-11, cycle start 08-01)

Before:

```
== nine tracker, submit https://job-boards.greenhouse.io/initech/jobs/9999
tracker: #5 Initech - Software Engineer Intern set to Applied (was Discarded)
| 5 | 2025-09-10 | Initech | Software Engineer Intern | 2.1/5 | Applied | ... | low fit; submitted by hand |
== url tracker, submit https://job-boards.greenhouse.io/initech/jobs/7005
tracker: #5 Initech - Software Engineer Intern set to Applied (was Discarded)
| 5 | 2025-09-10 | Initech | Software Engineer Intern | 2.1/5 | Applied | ... | https://job-boards.greenhouse.io/initech/jobs/7005 |
```

After: last year's row with no URL is refused and left as is (exit 1); the same posting's row is moved and takes the submit date through the locked child writer:

```
== nine tracker, submit https://job-boards.greenhouse.io/initech/jobs/9999
tracker: the Applied row for Initech - Software Engineer Intern was not written (merge-tracker.mjs matches it to #5 dated 2025-09-10, a row (Discarded) from an earlier recruiting cycle with no posting URL, which is left as is; ...)
exit 1
| 5 | 2025-09-10 | Initech | Software Engineer Intern | 2.1/5 | Discarded | ... | low fit |
== url tracker, submit https://job-boards.greenhouse.io/initech/jobs/7005
tracker: #5 Initech - Software Engineer Intern set to Applied (was Discarded)
| 5 | 2026-12-11 | Initech | Software Engineer Intern | 2.1/5 | Applied | ... | https://job-boards.greenhouse.io/initech/jobs/7005 |
```

### Not verified

OU-3 on a real LinkedIn page needs the owner's Chrome; the card text above is a fixture.

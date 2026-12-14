# Live proof: review 2026-12-14 QR-1a fixes (free triage rules, recheck, guessed-board location)

Fixture data only, under /tmp/qa7/. No network, no model call. "Before" is the thread head before this fix (personal f2da680, pack 075c89f); "after" is this branch. The pack and personal outputs are identical before and identical after (`diff` of the two rule runs: no difference).

## Rule probes

Command: `node /tmp/qa7-scripts/proof.mjs <checkout> k|p` (imports the real shared job-filters.mjs, jd-rules.mjs, posting-risk.mjs and github-lists _resolve.mjs of the checkout and prints each probe sentence with the rule result).

| item | input | before | after |
|---|---|---|---|
| QR1A-1 grad 2027-05 | Students graduating in 2027 are eligible, but former interns are not eligible. | `"graduating 2027 not eligible"` | `null` |
| QR1A-1 grad 2027-05 | Open to all majors except nursing, graduating in May 2027. | `"graduating 2027 not eligible"` | `null` |
| QR1A-1 grad 2027-05 | Class of 2027 students who already accepted a return offer are not eligible. | `"graduating 2027 not eligible"` | `null` |
| QR1A-1 grad 2027-05 (control, unchanged) | Students graduating in 2027 are not eligible. | `"graduating 2027 not eligible"` | `"graduating 2027 not eligible"` |
| QR1A-2 grad 2027-05 | Eligibility: Class of 2027 - Summer 2026. | `"graduation window 2027 to 2026"` | `null` |
| QR1A-2 grad 2027-05 | Who should apply: Class of 2027 – Summer 2026 start in New York. | `"graduation window 2027 to 2026"` | `null` |
| QR1A-2 grad 2027-05 | Eligible students: graduating in May 2027 - June 2026 start date. | `"graduation window 2027 to 2026"` | `null` |
| QR1A-2 grad 2027-05 (control, unchanged) | Expected graduation date in December 2025 - May 2026. | `"graduation window 2025 to 2026"` | `"graduation window 2025 to 2026"` |
| QR1A-3 risk | Interns must pay the state board license fee of $150 via Venmo to the hiring manager before day one. | `[]` | `["scam-payment"]` |
| QR1A-3 risk | You must pay the licensing exam fee through CashApp to the program director before starting. | `[]` | `["scam-payment"]` |
| QR1A-3 risk | All new hires must pay the state certification fee to the hiring manager in Bitcoin before orientation. | `[]` | `["scam-payment"]` |
| QR1A-3 risk (control, unchanged) | Nursing interns must pay the state board of nursing licensure fee before starting. | `[]` | `[]` |
| QR1A-4 risk | Interns must buy components from our approved supplier, then send the remaining balance back to the office. | `[]` | `["scam-payment"]` |
| QR1A-4 risk (control, unchanged) | Engineering interns will buy reagents from approved suppliers for each experiment. | `[]` | `[]` |
| QR1A-5 postingMode | Remote / US | `null` | `"remote"` |
| QR1A-5 postingMode | Remote / Anywhere | `null` | `"remote"` |
| QR1A-5 postingMode | Remote; US Only | `null` | `"remote"` |
| QR1A-5 postingMode | Remote/Home-based | `null` | `"remote"` |
| QR1A-5 postingMode | US Remote / Work from home | `null` | `"remote"` |
| QR1A-5 postingMode | Remote - United States / Canada | `null` | `"remote"` |
| QR1A-5 postingMode | Remote / USA | `null` | `"remote"` |
| QR1A-5 postingMode (control, unchanged) | New York, NY or Remote | `null` | `null` |
| QR1A-6 jdRule remote-only | Interns must be on-site for the duration of the 12-week program in Austin. | `null` | `"work mode"` |
| QR1A-6 jdRule remote-only | Interns must work onsite for all 10 weeks of the internship. | `null` | `"work mode"` |
| QR1A-6 jdRule remote-only | Must be onsite for training and day-to-day work in our Seattle office. | `null` | `"work mode"` |
| QR1A-6 jdRule remote-only (control, unchanged) | This role is fully remote. Interns must be on-site for the first week of orientation in Denver. | `null` | `null` |
| QR1A-6 jdRule Boston+Remote | Remote work is not available. Interns must be on-site for all 10 weeks of the program. | `null` | `"location"` |
| QR1A-7 requiredYears | Senior Engineer: 7+ years of experience required (see the engineering page for team info). | `0` | `7` |
| QR1A-7 requiredYears | Candidates need 6+ years of experience managing teams - see the leadership page for the full profile. | `0` | `6` |
| QR1A-7 requiredYears | Applicants should have 5+ years of experience in Java, and you can explore our engineering site for more on the stack. | `0` | `5` |
| QR1A-7 requiredYears | Requires 6+ years of experience building native mobile apps instead of hybrid web apps. | `0` | `6` |
| QR1A-7 requiredYears (control, unchanged) | If you have 3+ years of experience, please apply to our Software Engineer II opening instead. | `0` | `0` |
| QR1A-10 seniorityAbove | Early Careers & Internships - Senior Recruiter | `null` | `"senior title"` |
| QR1A-10 seniorityAbove | Co-op - Director of Engineering | `null` | `"senior title"` |
| QR1A-10 seniorityAbove | Fellowship - Senior Fellow | `null` | `"senior title"` |
| QR1A-10 seniorityAbove | Student Intern - Senior Software Engineer (Mentor) | `null` | `"senior title"` |
| QR1A-10 seniorityAbove (control, unchanged) | Summer Intern, Senior Product Analytics | `null` | `null` |
| QR1A-11 missingLanguage en | Business-level Japanese client communication is essential. | `null` | `"japanese"` |
| QR1A-11 missingLanguage en | Native-level Mandarin customer support experience. | `null` | `"mandarin"` |
| QR1A-11 missingLanguage en | Fluent Spanish patient communication skills. | `null` | `"spanish"` |
| QR1A-11 missingLanguage en | Proficiency in German client meetings and reporting. | `null` | `"german"` |
| QR1A-11 missingLanguage en (control, unchanged) | Fluent communicator who partners with our French and Italian offices. | `null` | `null` |
| QR1A-12 missingLanguage en | Must be fluent in English and Spanish or Portuguese. | `null` | `"spanish"` |
| QR1A-12 missingLanguage en | Fluent English and Spanish or Portuguese required. | `null` | `"spanish"` |
| QR1A-12 missingLanguage en | Must be fluent in Spanish or Portuguese and English. | `null` | `"spanish"` |
| QR1A-12 missingLanguage en | Must be fluent in English and Spanish, or English and French. | `null` | `"spanish"` |
| QR1A-12 missingLanguage en (control, unchanged) | Must be fluent in English or Spanish. | `null` | `null` |
| QR1A-13 jdRule | This position is no longer available, but available roles are listed on our careers page. | `null` | `"closed"` |
| QR1A-13 jdRule | The job you are looking for is no longer available, but open roles can be found on our careers site. | `null` | `"closed"` |
| QR1A-13 jdRule | This position has been filled; we are now recruiting for upcoming openings on our careers page. | `null` | `"closed"` |
| QR1A-13 jdRule | This internship has been filled, and we are now accepting applications for the next cohort through our talent community. | `null` | `"closed"` |
| QR1A-13 jdRule (control, unchanged) | The position has been filled for Summer 2026; we are now accepting applications for Summer 2027. | `null` | `null` |
| QR1A-13 jdRule (control, unchanged) | Please note: the role you are looking for is no longer available in Chicago, but is open in Denver. | `null` | `null` |
| QR1A-14 staffingAgency | Workforce Solutions International | `null` | `"company name reads as an agency (Workforce Solutions International)"` |
| QR1A-14 staffingAgency | Workforce Solutions USA | `null` | `"company name reads as an agency (Workforce Solutions USA)"` |
| QR1A-14 staffingAgency | Staffing Solutions of Texas Health System | `null` | `"company name reads as an agency (Staffing Solutions of Texas Health System)"` |
| QR1A-14 staffingAgency | Apex Staffing Research Institute | `null` | `"company name reads as an agency (Apex Staffing Research Institute)"` |
| QR1A-14 staffingAgency | Nurse Staffing Innovation Lab | `null` | `"company name reads as an agency (Nurse Staffing Innovation Lab)"` |
| QR1A-14 staffingAgency (control, unchanged) | Workforce Solutions Greater Dallas | `null` | `null` |
| QR1A-14 staffingAgency (control, unchanged) | Recruiting Innovation Lab | `null` | `null` |
| QR1A-14 staffingAgency | Fabrikam: We are recruiting for one of our clients' projects: a Fortune 500 bank seeks an intern. | `null` | `"posted by an agency for an unnamed client"` |
| QR1A-15 pickPosting guessed kept | board "New York, NY" row "NYC" | `false` | `true` |
| QR1A-15 pickPosting guessed kept | board "San Francisco, CA" row "SF" | `false` | `true` |
| QR1A-15 pickPosting guessed kept | board "San Francisco, CA" row "Bay Area" | `false` | `true` |
| QR1A-15 pickPosting guessed kept | board "Boston, MA" row "Hybrid" | `false` | `true` |
| QR1A-15 pickPosting guessed kept | board "New York, NY; Austin, TX" row "Multiple Locations" | `false` | `true` |
| QR1A-15 pickPosting guessed kept | board "Remote (US)" row "Remote in USA" | `false` | `true` |
| QR1A-15 pickPosting guessed kept | board "Dallas, TX" row "Austin, TX" | `true` | `false` |
| QR1A-15 pickPosting guessed kept | board "New York, NY" row "York, PA" | `true` | `false` |
| QR1A-16 payFigures | Salary: $45,000 for the 12-month fellowship. | `[]` | `["year 21.63/hr"]` |
| QR1A-16 payFigures | Pay: $40,000 for a 12 month program. | `[]` | `["year 19.23/hr"]` |
| QR1A-16 payFigures (control, unchanged) | Summer pay: $28,000 for the full 12 weeks. | `[]` | `[]` |

## fail-audit recheck (QR1A-8, QR1A-9)

Setup: `node /tmp/qa7-scripts/recheck-setup.mjs <checkout> k|p /tmp/qa7/r<n>` writes a Skipped section with a ghost-stale-repost row (reposts=6, posted=2026-07-01, saved job text), a TR-7 work-mode row ("New York, NY or Remote", no saved text), a TR-12 public board row ("Workforce Solutions Greater Dallas", no saved text) and a real agency row ("Bright Staffing Group", no saved text); config asks for on-site or hybrid work.

Command: pack `node scripts/fail-audit.mjs recheck --root /tmp/qa7/r<n> --today 2026-12-14`, personal `node local/v2/scripts/fail-audit.mjs recheck --root /tmp/qa7/r<n> --today 2026-12-14`. Same output in both repos.

Before:
```
{"rechecked":1,"reopened":1,"kept":0}
REOPEN		free rules pass now (was rule scam: ghost-stale-repost)
```
After:
```
{"rechecked":4,"reopened":2,"kept":2}
KEEP	0.0	still fails rule scam: ghost-stale-repost
REOPEN		free rules pass now (was rule work-mode: remote posting, you want onsite or hybrid)
REOPEN		free rules pass now (was rule agency: company name reads as an agency (Workforce Solutions Greater Dallas))
KEEP	0.0	still fails rule agency: company name reads as an agency (Bright Staffing Group)
```

## 200 KB adversarial timing

Command: `node /tmp/qr7a/probe/redos.mjs <checkout> <lib> <shared>` (the reviewer's 23 adversarial 200 KB inputs). Pack after: `all under 300 ms`. Personal after: `all under 300 ms`. The g1/g2 timing tests carry new units for every new wording and pass.

# Live proof: review 2026-12-14 QR-2 fixes (round-1 regressions QR2-1 to QR2-11)

Fixture sentences only, no network, no model call, nothing sent. "Before" is the thread head this branch starts from (pack 0815ade); "after" is this branch. The probes are the reviewer's scripts in /tmp/qr7c/probe/, which import the checkout's real shared job-filters.mjs, reply-watch.mjs and alert-parsers.mjs, its jd-rules.mjs and posting-risk.mjs, and its github-lists _resolve.mjs. The pack and personal outputs are identical before and identical after (`diff` of the two runs: no difference).

Command: `/tmp/qr7c-fix/probes.sh K|P <worktree>` (runs risk2, risk3, mode2, years3, grad4, ref2, rej2, closed3, relay2 and resolve2 in turn). The first column of each probe line is the reviewer's expected class; the second is the rule result.

Two lines stay as they were before the round-1 fixes and are out of this scope: `Pharmacy interns ... which our HR director will reimburse` ("our" reads as a fee to the employer, also on f2da680/075c89f) and `Each intern pays ... to the program supervisor via Zelle` (no obligation word, also `[]` on the round-1 base). `Portland, ME` against `Portland, OR` still fits (state codes are dropped, as on the round-1 base).

| item | probe line | before | after |
|---|---|---|---|
| QR2-1/QR2-2 | Nursing interns must pay the $75 state board licensure fee by money order payable to the Board of Nursing. | `["scam-payment"]` | `[]` |
| QR2-1/QR2-2 | Before starting, interns pay the state licensing exam fee to the state board; the board accepts PayPal or credit card. | `["scam-payment"]` | `[]` |
| QR2-1/QR2-2 | Lab interns buy reagents from our approved suppliers and return any leftover reagents to the stockroom. | `["scam-payment"]` | `[]` |
| QR2-1/QR2-2 | Engineering interns purchase components from approved suppliers; return the remaining parts to the lab manager at the end of the build. | `["scam-payment"]` | `[]` |
| QR2-1/QR2-2 | Interns will buy parts from our approved vendors, and the department will pay the difference above the course budget. | `["scam-payment"]` | `[]` |
| QR2-1/QR2-2 | Nursing interns must pay the state board licensure fee by money order. | `["scam-payment"]` | `[]` |
| QR2-3 | This is a fully remote internship. Interns must be on-site for two full days of orientation in Chicago. | `work mode` | `null` |
| QR2-3 | This is a remote internship. Interns must be on-site for the whole week of onboarding at our Denver office. | `work mode` | `null` |
| QR2-3 | Remote internship. You must be onsite for a full day of final presentations at headquarters. | `work mode` | `null` |
| QR2-3 | Remote role. Interns must be on-site for the entire day of the summer kickoff event. | `work mode` | `null` |
| QR2-4 | Those of you with 5+ years of experience should visit our careers page for senior roles. | `5 years` | `0 null` |
| QR2-4 | If you bring 5+ years of experience, please apply for our Software Engineer II role instead. | `5 years` | `0 null` |
| QR2-4 | Candidates who have 5+ years of experience should apply to our experienced hire openings instead. | `5 years` | `0 null` |
| QR2-4 | If you've got 4+ years of industry experience, see our experienced careers page. | `4 years` | `0 null` |
| QR2-4 | Graduates with 3+ years of work experience should apply through our experienced professionals portal. | `3 years` | `0 null` |
| QR2-5/QR2-11 | Open to students graduating in 2026 - Fall 2027. | `graduating class 2026` | `null` |
| QR2-5/QR2-11 | Eligible: Class of 2026 - Spring 2027 graduates. | `graduating class 2026` | `null` |
| QR2-5/QR2-11 | Students graduating in 2027 (May or December) are not eligible. | `null` | `graduating 2027 not eligible` |
| QR2-5/QR2-11 | Candidates graduating in 2027 for any program are not eligible for this cohort. | `null` | `graduating 2027 not eligible` |
| QR2-6 | Before I put in a referral for you, can you send me your latest resume? | `referral-made` | `question` |
| QR2-6 | Happy to help. Before I put in a referral for you, could you tell me which req you want? | `referral-made` | `question` |
| QR2-6 | Sure, but before I submitted a referral for you I'd want to see your resume. | `referral-made` | `other` |
| QR2-7 | Unfortunately, we are proceeding with a different interview format now: could you do a video call on Friday? | `rejection` | `question` |
| QR2-7 | Unfortunately, we'll be moving forward with a different schedule, so your interview is now Friday at 2pm. | `rejection` | `other` |
| QR2-7 | Unfortunately, we went with another vendor for the scheduling tool, so please use this new link to book your interview. | `rejection` | `other` |
| QR2-6 | Before I submitted a referral for you, I wanted to check: is your resume current? | `referral-made` | `question` |
| QR2-8 | This internship is no longer available in Boston, but it remains open at our Denver office. | `closed` | `null` |
| QR2-8 | This role is no longer available in Austin, but the same role is still open in Dallas. | `closed` | `null` |
| QR2-8 | This position is no longer available for the Seattle site, but remains available for our Portland site. | `closed` | `null` |
| QR2-8 | This position has been filled for this summer, and we are now accepting applications for next summer. | `closed` | `null` |
| QR2-10 | Acme Corp wants to interview you / Hi Casey, we reviewed your profile and would love to chat on Thursday. | `false` | `true` |
| QR2-10 | Question about your availability / Hi Casey, are you available for a phone screen next Tuesday at 2pm? | `false` | `true` |
| QR2-10 | Update on your Data Analyst Intern application / Thank you for your patience. | `false` | `true` |
| QR2-10 | New jobs similar to your application at Acme / Data Analyst Intern - Beta Corp - Remote. Easily apply. | `true` | `false` |
| QR2-10 | Hiring now: Data Analyst Intern / Acme is hiring. Schedule an interview directly from Indeed. $22 an hour. | `true` | `false` |
| QR2-10 | 5 new Data Analyst Intern jobs in Austin, TX / Acme Corp is interviewing now - book a call with the hiring team. | `true` | `false` |
| QR2-9 | board="St. Louis, MO" row="Saint Louis, MO" | `false` | `true` |
| QR2-9 | board="Fort Worth, TX" row="Ft. Worth, TX" | `false` | `true` |
| QR2-9 | board="US-NY-New York" row="New York, NY" | `false` | `true` |
| QR2-9 | board="New York, NY" row="Brooklyn, NY" | `false` | `true` |
| QR2-9 | board="NYC HQ" row="New York, NY" | `false` | `true` |

Unchanged controls (same before and after): every SCAM, ONSITE, REQ, CLOSED and alert-FALSE line, and the remaining grad FAIL/PASS lines. Full outputs:

## Before

```
## risk2
LEGIT  ["scam-payment"]   | Nursing interns must pay the $75 state board licensure fee by money order payable to the Board of Nursing.
LEGIT  ["scam-payment"]   | Before starting, interns pay the state licensing exam fee to the state board; the board accepts PayPal or credit card.
LEGIT  ["scam-payment"]   | Pharmacy interns must pay the state board intern registration fee to the board, which our HR director will reimburse.
LEGIT  ["scam-payment"]   | Lab interns buy reagents from our approved suppliers and return any leftover reagents to the stockroom.
LEGIT  ["scam-payment"]   | Engineering interns purchase components from approved suppliers; return the remaining parts to the lab manager at the end of the build.
LEGIT  ["scam-payment"]   | Interns will buy parts from our approved vendors, and the department will pay the difference above the course budget.
SCAM   []                 | Each intern pays the state certification fee to the program supervisor via Zelle before the first shift.
SCAM   ["scam-payment"]   | Interns must pay the board exam fee to your mentor in crypto prior to orientation.
SCAM   ["scam-payment"]   | Buy the electronic components from our approved supplier and wire the excess funds to our accounting team.
SCAM   ["scam-payment"]   | Purchase parts from our approved vendor with the check we send, then transfer the leftover amount back to us.
## risk3
[]                 | Interns will buy parts from our approved vendors.
[]                 | Interns will buy parts from approved vendors.
[]                 | Lab interns buy reagents from our approved suppliers.
["scam-payment"]   | Interns must pay the state certification fee to the program supervisor via Zelle before the first shift.
[]                 | Nursing interns must pay the $75 state board licensure fee to the Board of Nursing.
["scam-payment"]   | Nursing interns must pay the state board licensure fee by money order.
## mode2
REMOTE  work mode  | This is a fully remote internship. Interns must be on-site for two full days of orientation in Chicago.
REMOTE  work mode  | This is a remote internship. Interns must be on-site for the whole week of onboarding at our Denver office.
REMOTE  work mode  | Remote internship. You must be onsite for a full day of final presentations at headquarters.
REMOTE  work mode  | Remote role. Interns must be on-site for the entire day of the summer kickoff event.
REMOTE  null       | Remote role. Interns must be on-site for the first two weeks of the program.
REMOTE  null       | Remote role. Interns must be on-site for a two-day kickoff in Chicago.
ONSITE  work mode  | Interns must be on-site for the whole summer at our Tulsa refinery.
ONSITE  work mode  | Interns must work on-site for the entire internship in our Reno warehouse, with occasional remote days.
ONSITE  work mode  | Interns must be onsite for every week of the program in Omaha.
ONSITE  work mode  | Interns must be on-site for all eleven weeks in our Raleigh lab.
ONSITE  null       | Interns must be on-site for the remainder of the 10-week internship after a remote first week.
## years3
REDIR  5   years  | Those of you with 5+ years of experience should visit our careers page for senior roles.
REDIR  5   years  | If you bring 5+ years of experience, please apply for our Software Engineer II role instead.
REDIR  5   years  | Candidates who have 5+ years of experience should apply to our experienced hire openings instead.
REDIR  4   years  | If you've got 4+ years of industry experience, see our experienced careers page.
REDIR  3   years  | Graduates with 3+ years of work experience should apply through our experienced professionals portal.
REQ    6   years  | Analysts with 6+ years of experience lead this desk, so you must have 6+ years of experience.
REQ    5   years  | You need 5+ years of experience in embedded C; see the team page for more on the role.
REQ    8   years  | At least 8 years of experience in tax law is required; please visit our firm page for office locations.
## grad4
PASS  graduating class 2026              | Open to students graduating in 2026 - Fall 2027.
PASS  graduating class 2026              | Eligible: Class of 2026 - Spring 2027 graduates.
PASS  null                               | Students graduating in May 2027 who already hold a full-time offer are not eligible.
PASS  null                               | Candidates graduating in 2027 and international students are not eligible for CPT here; others are.
PASS  null                               | Students graduating in 2027 at any accredited school are welcome; alumni are not eligible.
PASS  null                               | Students graduating in December 2026 – May 2028 may apply.
FAIL  null                               | Students graduating in 2027 (May or December) are not eligible.
FAIL  null                               | Candidates graduating in 2027 for any program are not eligible for this cohort.
FAIL  graduating 2027 not eligible       | This program is not open to students graduating in May 2027.
FAIL  graduating 2027 not eligible       | Open to all students except those graduating in 2027.
FAIL  null                               | Students graduating in 2027 with a bachelor’s degree will not be considered.
FAIL  graduating class 2028              | Eligibility: Class of 2028 - Summer 2027.
FAIL  graduating class 2025 or 2026      | Class of 2025 - Class of 2026 graduates only.
FAIL  graduation window 2027 to 2028     | Must be graduating in December 2027 - May 2028.
## ref2
referral-made  | Before I put in a referral for you, can you send me your latest resume?
referral-made  | Happy to help. Before I put in a referral for you, could you tell me which req you want?
referral-made  | Sure, but before I submitted a referral for you I'd want to see your resume.
question       | Want me to put in a referral for you?
referral-made  | Hey, did you see that I referred you last week?
## rej2
REJ     rejection      | Unfortunately, we've decided to go in a different direction.
REJ     rejection      | Unfortunately, we have hired someone for this internship.
REJ     rejection      | Unfortunately, we are not able to move your application forward.
REJ     rejection      | Unfortunately, we're proceeding with another applicant whose background is a closer match.
REJ     rejection      | Unfortunately, we chose to move ahead with other finalists.
NOT     rejection      | Unfortunately, we are proceeding with a different interview format now: could you do a video call on Friday?
NOT     question       | Unfortunately, we have filled the Tuesday slots. Could you do Wednesday at 10?
NOT     rejection      | Unfortunately, we'll be moving forward with a different schedule, so your interview is now Friday at 2pm.
NOT     rejection      | Unfortunately, we went with another vendor for the scheduling tool, so please use this new link to book your interview.
REF     referral-made  | Great news - I referred you this morning. Can you confirm you got the Workday email?
REF     referral-made  | Done! I've just referred you for the Data Intern role; does that work?
NOTREF  referral-made  | Before I submitted a referral for you, I wanted to check: is your resume current?
NOTREF  question       | Do you want me to put in a referral for you?
## closed3
LIVE    closed   | This internship is no longer available in Boston, but it remains open at our Denver office.
LIVE    closed   | This role is no longer available in Austin, but the same role is still open in Dallas.
LIVE    closed   | This position is no longer available for the Seattle site, but remains available for our Portland site.
LIVE    closed   | This position has been filled for this summer, and we are now accepting applications for next summer.
LIVE    closed   | This position has been filled for summer 2026; applications for summer 2027 are now open.
LIVE    null     | The position has been filled for the Spring 2026 term, and we are now recruiting for Fall 2026.
CLOSED  closed   | This position is no longer available, but similar openings are available in our talent network.
CLOSED  closed   | This role has been filled; we are now hiring for other teams.
CLOSED  closed   | This posting has expired, but you can browse open roles.
## relay2
false  | Acme Corp wants to interview you | Hi Casey, we reviewed your profile and would love to chat on Thursday.
false  | Question about your availability | Hi Casey, are you available for a phone screen next Tuesday at 2pm?
true   | Acme Corp: Data Analyst Intern | Hi Casey, thank you for applying. Could you share your transcript?
true   | Next steps with Acme | We'd like to invite you to interview for the Data Analyst Intern role.
false  | Update on your Data Analyst Intern application | Thank you for your patience.
false  | Data Analyst Intern at Acme and 9 more new jobs | Acme - Austin, TX. Easily apply. Responsive employer. $20 an hour.
true   | New jobs similar to your application at Acme | Data Analyst Intern - Beta Corp - Remote. Easily apply.
false  | Jobs based on your recent application | Data Analyst Intern - Beta Corp - Remote.
true   | Hiring now: Data Analyst Intern | Acme is hiring. Schedule an interview directly from Indeed. $22 an hour.
true   | 5 new Data Analyst Intern jobs in Austin, TX | Acme Corp is interviewing now - book a call with the hiring team.
## resolve2
TRUE   false  board="St. Louis, MO" row="Saint Louis, MO"
TRUE   false  board="Fort Worth, TX" row="Ft. Worth, TX"
TRUE   false  board="US-NY-New York" row="New York, NY"
TRUE   false  board="New York, NY" row="Brooklyn, NY"
TRUE   false  board="NYC HQ" row="New York, NY"
TRUE   true   board="Mountain View, CA" row="SF Bay Area"
TRUE   true   board="Chicago, Illinois" row="Chicago, IL"
TRUE   true   board="Austin TX" row="Austin, Texas"
TRUE   true   board="In-Office - Austin, TX" row="Austin"
TRUE   true   board="Los Angeles, CA" row="LA"
TRUE   true   board="Washington, D.C." row="DC"
TRUE   true   board="Remote - US" row="Remote"
FALSE  false  board="Baton Rouge, LA" row="Los Angeles, CA"
FALSE  true   board="Portland, ME" row="Portland, OR"
FALSE  false  board="Remote" row="Seattle, WA"

```

## After

```
## risk2
LEGIT  []                 | Nursing interns must pay the $75 state board licensure fee by money order payable to the Board of Nursing.
LEGIT  []                 | Before starting, interns pay the state licensing exam fee to the state board; the board accepts PayPal or credit card.
LEGIT  ["scam-payment"]   | Pharmacy interns must pay the state board intern registration fee to the board, which our HR director will reimburse.
LEGIT  []                 | Lab interns buy reagents from our approved suppliers and return any leftover reagents to the stockroom.
LEGIT  []                 | Engineering interns purchase components from approved suppliers; return the remaining parts to the lab manager at the end of the build.
LEGIT  []                 | Interns will buy parts from our approved vendors, and the department will pay the difference above the course budget.
SCAM   []                 | Each intern pays the state certification fee to the program supervisor via Zelle before the first shift.
SCAM   ["scam-payment"]   | Interns must pay the board exam fee to your mentor in crypto prior to orientation.
SCAM   ["scam-payment"]   | Buy the electronic components from our approved supplier and wire the excess funds to our accounting team.
SCAM   ["scam-payment"]   | Purchase parts from our approved vendor with the check we send, then transfer the leftover amount back to us.
## risk3
[]                 | Interns will buy parts from our approved vendors.
[]                 | Interns will buy parts from approved vendors.
[]                 | Lab interns buy reagents from our approved suppliers.
["scam-payment"]   | Interns must pay the state certification fee to the program supervisor via Zelle before the first shift.
[]                 | Nursing interns must pay the $75 state board licensure fee to the Board of Nursing.
[]                 | Nursing interns must pay the state board licensure fee by money order.
## mode2
REMOTE  null       | This is a fully remote internship. Interns must be on-site for two full days of orientation in Chicago.
REMOTE  null       | This is a remote internship. Interns must be on-site for the whole week of onboarding at our Denver office.
REMOTE  null       | Remote internship. You must be onsite for a full day of final presentations at headquarters.
REMOTE  null       | Remote role. Interns must be on-site for the entire day of the summer kickoff event.
REMOTE  null       | Remote role. Interns must be on-site for the first two weeks of the program.
REMOTE  null       | Remote role. Interns must be on-site for a two-day kickoff in Chicago.
ONSITE  work mode  | Interns must be on-site for the whole summer at our Tulsa refinery.
ONSITE  work mode  | Interns must work on-site for the entire internship in our Reno warehouse, with occasional remote days.
ONSITE  work mode  | Interns must be onsite for every week of the program in Omaha.
ONSITE  work mode  | Interns must be on-site for all eleven weeks in our Raleigh lab.
ONSITE  null       | Interns must be on-site for the remainder of the 10-week internship after a remote first week.
## years3
REDIR  0   null   | Those of you with 5+ years of experience should visit our careers page for senior roles.
REDIR  0   null   | If you bring 5+ years of experience, please apply for our Software Engineer II role instead.
REDIR  0   null   | Candidates who have 5+ years of experience should apply to our experienced hire openings instead.
REDIR  0   null   | If you've got 4+ years of industry experience, see our experienced careers page.
REDIR  0   null   | Graduates with 3+ years of work experience should apply through our experienced professionals portal.
REQ    6   years  | Analysts with 6+ years of experience lead this desk, so you must have 6+ years of experience.
REQ    5   years  | You need 5+ years of experience in embedded C; see the team page for more on the role.
REQ    8   years  | At least 8 years of experience in tax law is required; please visit our firm page for office locations.
## grad4
PASS  null                               | Open to students graduating in 2026 - Fall 2027.
PASS  null                               | Eligible: Class of 2026 - Spring 2027 graduates.
PASS  null                               | Students graduating in May 2027 who already hold a full-time offer are not eligible.
PASS  null                               | Candidates graduating in 2027 and international students are not eligible for CPT here; others are.
PASS  null                               | Students graduating in 2027 at any accredited school are welcome; alumni are not eligible.
PASS  null                               | Students graduating in December 2026 – May 2028 may apply.
FAIL  graduating 2027 not eligible       | Students graduating in 2027 (May or December) are not eligible.
FAIL  graduating 2027 not eligible       | Candidates graduating in 2027 for any program are not eligible for this cohort.
FAIL  graduating 2027 not eligible       | This program is not open to students graduating in May 2027.
FAIL  graduating 2027 not eligible       | Open to all students except those graduating in 2027.
FAIL  null                               | Students graduating in 2027 with a bachelor’s degree will not be considered.
FAIL  graduating class 2028              | Eligibility: Class of 2028 - Summer 2027.
FAIL  graduating class 2025 or 2026      | Class of 2025 - Class of 2026 graduates only.
FAIL  graduation window 2027 to 2028     | Must be graduating in December 2027 - May 2028.
## ref2
question       | Before I put in a referral for you, can you send me your latest resume?
question       | Happy to help. Before I put in a referral for you, could you tell me which req you want?
other          | Sure, but before I submitted a referral for you I'd want to see your resume.
question       | Want me to put in a referral for you?
referral-made  | Hey, did you see that I referred you last week?
## rej2
REJ     rejection      | Unfortunately, we've decided to go in a different direction.
REJ     rejection      | Unfortunately, we have hired someone for this internship.
REJ     rejection      | Unfortunately, we are not able to move your application forward.
REJ     rejection      | Unfortunately, we're proceeding with another applicant whose background is a closer match.
REJ     rejection      | Unfortunately, we chose to move ahead with other finalists.
NOT     question       | Unfortunately, we are proceeding with a different interview format now: could you do a video call on Friday?
NOT     question       | Unfortunately, we have filled the Tuesday slots. Could you do Wednesday at 10?
NOT     other          | Unfortunately, we'll be moving forward with a different schedule, so your interview is now Friday at 2pm.
NOT     other          | Unfortunately, we went with another vendor for the scheduling tool, so please use this new link to book your interview.
REF     referral-made  | Great news - I referred you this morning. Can you confirm you got the Workday email?
REF     referral-made  | Done! I've just referred you for the Data Intern role; does that work?
NOTREF  question       | Before I submitted a referral for you, I wanted to check: is your resume current?
NOTREF  question       | Do you want me to put in a referral for you?
## closed3
LIVE    null     | This internship is no longer available in Boston, but it remains open at our Denver office.
LIVE    null     | This role is no longer available in Austin, but the same role is still open in Dallas.
LIVE    null     | This position is no longer available for the Seattle site, but remains available for our Portland site.
LIVE    null     | This position has been filled for this summer, and we are now accepting applications for next summer.
LIVE    closed   | This position has been filled for summer 2026; applications for summer 2027 are now open.
LIVE    null     | The position has been filled for the Spring 2026 term, and we are now recruiting for Fall 2026.
CLOSED  closed   | This position is no longer available, but similar openings are available in our talent network.
CLOSED  closed   | This role has been filled; we are now hiring for other teams.
CLOSED  closed   | This posting has expired, but you can browse open roles.
## relay2
true   | Acme Corp wants to interview you | Hi Casey, we reviewed your profile and would love to chat on Thursday.
true   | Question about your availability | Hi Casey, are you available for a phone screen next Tuesday at 2pm?
true   | Acme Corp: Data Analyst Intern | Hi Casey, thank you for applying. Could you share your transcript?
true   | Next steps with Acme | We'd like to invite you to interview for the Data Analyst Intern role.
true   | Update on your Data Analyst Intern application | Thank you for your patience.
false  | Data Analyst Intern at Acme and 9 more new jobs | Acme - Austin, TX. Easily apply. Responsive employer. $20 an hour.
false  | New jobs similar to your application at Acme | Data Analyst Intern - Beta Corp - Remote. Easily apply.
false  | Jobs based on your recent application | Data Analyst Intern - Beta Corp - Remote.
false  | Hiring now: Data Analyst Intern | Acme is hiring. Schedule an interview directly from Indeed. $22 an hour.
false  | 5 new Data Analyst Intern jobs in Austin, TX | Acme Corp is interviewing now - book a call with the hiring team.
## resolve2
TRUE   true   board="St. Louis, MO" row="Saint Louis, MO"
TRUE   true   board="Fort Worth, TX" row="Ft. Worth, TX"
TRUE   true   board="US-NY-New York" row="New York, NY"
TRUE   true   board="New York, NY" row="Brooklyn, NY"
TRUE   true   board="NYC HQ" row="New York, NY"
TRUE   true   board="Mountain View, CA" row="SF Bay Area"
TRUE   true   board="Chicago, Illinois" row="Chicago, IL"
TRUE   true   board="Austin TX" row="Austin, Texas"
TRUE   true   board="In-Office - Austin, TX" row="Austin"
TRUE   true   board="Los Angeles, CA" row="LA"
TRUE   true   board="Washington, D.C." row="DC"
TRUE   true   board="Remote - US" row="Remote"
FALSE  false  board="Baton Rouge, LA" row="Los Angeles, CA"
FALSE  true   board="Portland, ME" row="Portland, OR"
FALSE  false  board="Remote" row="Seattle, WA"

```


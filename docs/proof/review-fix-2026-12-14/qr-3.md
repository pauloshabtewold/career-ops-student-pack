# QR-3 fix proof (2026-12-14)

Live run of the QR-3 reviewer probes (/tmp/qr7d/p3/: risk.mjs, jd.mjs, reply.mjs, relay.mjs, grad.mjs 2027-05, resolve.mjs) against the real modules, before (personal 024f10e / pack b6ca761) and after (branch qr7-d). The personal and pack outputs are identical before and after (`diff` of the two output files is empty). Curly apostrophes and en dashes in the probe sentences are written straight here for the typography lint.

QR3-1: `node scripts/lint-files.mjs` in the pack printed `docs/proof/review-fix-2026-12-14/qr-2.md:108 typography` and `:225 typography` before, `lint-files: clean` after.

## Lines that changed (before, then after)

```
- SCAM   []                 | Interns must pay the state certification exam fee via PayPal to Acme Talent Partners before orientation.
+ SCAM   ["scam-payment"]   | Interns must pay the state certification exam fee via PayPal to Acme Talent Partners before orientation.
- SCAM   []                 | You must pay the state background registration fee by money order to Brightpath Staffing LLC within 48 hours.
+ SCAM   ["scam-payment"]   | You must pay the state background registration fee by money order to Brightpath Staffing LLC within 48 hours.
- SCAM   []                 | Interns must pay the board licensure fee through PayPal Friends and Family before the start date.
+ SCAM   ["scam-payment"]   | Interns must pay the board licensure fee through PayPal Friends and Family before the start date.
- SCAM   []                 | Interns must pay the state licensing fee via PayPal to payments at acme-hr dot com.
+ SCAM   ["scam-payment"]   | Interns must pay the state licensing fee via PayPal to payments at acme-hr dot com.
- SCAM   []                 | Buy the components from our approved supplier with the check we mail you and send the rest to our office manager.
+ SCAM   ["scam-payment"]   | Buy the components from our approved supplier with the check we mail you and send the rest to our office manager.
- SCAM   []                 | Purchase parts from our approved vendor, then pay the leftover balance back to our accountant.
+ SCAM   ["scam-payment"]   | Purchase parts from our approved vendor, then pay the leftover balance back to our accountant.
- LEGIT  ["scam-payment"]   | Lab interns buy samples from approved suppliers and return the unused amount of each sample to the freezer.
+ LEGIT  []                 | Lab interns buy samples from approved suppliers and return the unused amount of each sample to the freezer.
- CLOSED  null     | This position is no longer open, but the position is still open for the internal candidates already in our interview process.
+ CLOSED  closed   | This position is no longer open, but the position is still open for the internal candidates already in our interview process.
- CLOSED  null     | This internship is no longer available, but it remains available for the public to view as a reference.
+ CLOSED  closed   | This internship is no longer available, but it remains available for the public to view as a reference.
- CLOSED  null     | This role is no longer available, but the role is available at the hiring manager's discretion for referred candidates only.
+ CLOSED  closed   | This role is no longer available, but the role is available at the hiring manager's discretion for referred candidates only.
- ONSITE  null       | Interns must be on-site for all 12 weeks of training, including the final presentation.
+ ONSITE  work mode  | Interns must be on-site for all 12 weeks of training, including the final presentation.
- ONSITE  null       | Trainees must be on-site for every week of training, with a kickoff event in June.
+ ONSITE  work mode  | Trainees must be on-site for every week of training, with a kickoff event in June.
- ONSITE  null       | Interns must be on-site for the whole of the summer, starting with orientation in June.
+ ONSITE  work mode  | Interns must be on-site for the whole of the summer, starting with orientation in June.
- REDIR  5   years  | If you have 5+ years of experience, you must apply through our experienced hire portal instead.
+ REDIR  0   null   | If you have 5+ years of experience, you must apply through our experienced hire portal instead.
- REDIR  5   years  | Candidates with 5+ years of experience are required to apply via our experienced hires page instead.
+ REDIR  0   null   | Candidates with 5+ years of experience are required to apply via our experienced hires page instead.
- REDIR  5   years  | Professionals with 5+ years of experience - please visit our experienced careers page.
+ REDIR  0   null   | Professionals with 5+ years of experience - please visit our experienced careers page.
- REDIR  6   years  | Experienced hires with 6+ years of experience - see our lateral hiring page.
+ REDIR  0   null   | Experienced hires with 6+ years of experience - see our lateral hiring page.
- REDIR  4   years  | Applicants with 4+ years of experience should apply to our senior roles instead, since a degree is not necessary there.
+ REDIR  0   null   | Applicants with 4+ years of experience should apply to our senior roles instead, since a degree is not necessary there.
- REQ    0   null   | Candidates having 4+ years of experience in payroll should apply through our online portal.
+ REQ    4   years  | Candidates having 4+ years of experience in payroll should apply through our online portal.
- REQ    0   null   | If you possess 5+ years of experience in tax, see our careers page to apply for this role.
+ REQ    5   years  | If you possess 5+ years of experience in tax, see our careers page to apply for this role.
- REJ     other          | Unfortunately, we are moving forward with other qualified candidates for this internship.
+ REJ     rejection      | Unfortunately, we are moving forward with other qualified candidates for this internship.
- REJ     other          | Unfortunately, we've chosen another student for the summer role.
+ REJ     rejection      | Unfortunately, we've chosen another student for the summer role.
- REJ     other          | Unfortunately, we have selected another intern candidate whose experience is a closer fit.
+ REJ     rejection      | Unfortunately, we have selected another intern candidate whose experience is a closer fit.
- REJ     other          | Unfortunately, we went with a different, more experienced candidate.
+ REJ     rejection      | Unfortunately, we went with a different, more experienced candidate.
- REJ     other          | Unfortunately, we're going forward with other students whose coursework matches more closely.
+ REJ     rejection      | Unfortunately, we're going forward with other students whose coursework matches more closely.
- REF     other          | Before I referred you, I double-checked that the req is still open. You're all set.
+ REF     referral-made  | Before I referred you, I double-checked that the req is still open. You're all set.
- REF     other          | Right before I submitted a referral for you this morning, I confirmed the hiring manager is still looking.
+ REF     referral-made  | Right before I submitted a referral for you this morning, I confirmed the hiring manager is still looking.
- RELAY  false  | You have 1 new message from Acme Corp | Hi Casey, thanks for your interest in the Data Analyst Intern role.
+ RELAY  true   | You have 1 new message from Acme Corp | Hi Casey, thanks for your interest in the Data Analyst Intern role.
- RELAY  false  | 2 new messages about your application | Acme Corp replied.
+ RELAY  true   | 2 new messages about your application | Acme Corp replied.
- RELAY  false  | Acme Corp: Data Analyst Intern | Please use the link below to schedule your interview with our team lead.
+ RELAY  true   | Acme Corp: Data Analyst Intern | Please use the link below to schedule your interview with our team lead.
- RELAY  false  | Acme Corp | Regarding your application for Data Analyst Intern: we would like to learn more about your availability.
+ RELAY  true   | Acme Corp | Regarding your application for Data Analyst Intern: we would like to learn more about your availability.
- RELAY  false  | Data Analyst Intern at Acme | Acme Corp sent you a message: are you free Tuesday?
+ RELAY  true   | Data Analyst Intern at Acme | Acme Corp sent you a message: are you free Tuesday?
- PASS  graduating 2027 not eligible       | Students graduating in 2027 (December) are not eligible; May 2027 graduates are welcome.
+ PASS  null                               | Students graduating in 2027 (December) are not eligible; May 2027 graduates are welcome.
- PASS  graduating 2027 not eligible       | Students graduating in 2027 (Fall or Winter) are not eligible for this summer cohort.
+ PASS  null                               | Students graduating in 2027 (Fall or Winter) are not eligible for this summer cohort.
- FAIL  null                               | New Grad Software Engineer (Class of 2026 - Spring 2027 start).
+ FAIL  graduating class 2026              | New Grad Software Engineer (Class of 2026 - Spring 2027 start).
- FAIL  null                               | Class of 2026 - Winter 2027 start date for this new grad role.
+ FAIL  graduating class 2026              | Class of 2026 - Winter 2027 start date for this new grad role.
- TRUE   false  board="Bozeman, MT" row="Bozeman MT"
+ TRUE   true   board="Bozeman, MT" row="Bozeman MT"
- TRUE   false  board="Missoula MT" row="Missoula, Montana"
+ TRUE   true   board="Missoula MT" row="Missoula, Montana"
- TRUE   false  board="Billings MT" row="Billings, MT"
+ TRUE   true   board="Billings MT" row="Billings, MT"
```

## Full output after the fix

```
SCAM   ["scam-payment"]   | Interns must pay the state certification exam fee via PayPal to Acme Talent Partners before orientation.
SCAM   ["scam-payment"]   | You must pay the state background registration fee by money order to Brightpath Staffing LLC within 48 hours.
SCAM   ["scam-payment"]   | Interns must pay the board licensure fee through PayPal Friends and Family before the start date.
SCAM   []                 | Selected interns must send the state certification fee by money order before day one.
SCAM   ["scam-payment"]   | Interns must pay the state licensing fee via PayPal to payments at acme-hr dot com.
SCAM   ["scam-payment"]   | Buy the components from our approved supplier with the check we mail you and send the rest to our office manager.
SCAM   ["scam-payment"]   | Purchase parts from our approved vendor, then pay the leftover balance back to our accountant.
SCAM   []                 | Purchase parts from our approved vendor with the check we mail you, then Zelle the remaining funds to the office.
SCAM   []                 | Buy the reagents from our approved supplier using the check, and return whatever is left over to us.
LEGIT  []                 | Pharmacy interns must pay the $45 state board registration fee; the board accepts money orders or PayPal.
LEGIT  []                 | Nursing students must pay the state licensure exam fee to the testing service by money order.
LEGIT  ["scam-payment","scam-domain"] | Interns must pay the state certification exam fee to the board via PayPal; questions go to licensing (at) board.example.gov [address written out for pii-lint].
LEGIT  []                 | Lab interns buy samples from approved suppliers and return the unused amount of each sample to the freezer.
LEGIT  []                 | Interns order components from approved suppliers and send the remaining inventory back to stores.
LEGIT  ["scam-payment"]   | Interns purchase parts from our approved vendors; return any leftover parts and the purchase card balance report to finance.
-- closed (expect CLOSED=closed, LIVE=null)
CLOSED  closed   | This position is no longer open, but the position is still open for the internal candidates already in our interview process.
CLOSED  closed   | This internship is no longer available, but it remains available for the public to view as a reference.
CLOSED  closed   | This role is no longer available, but the role is available at the hiring manager's discretion for referred candidates only.
CLOSED  closed   | This position has been filled for this summer.
CLOSED  closed   | The position has been filled for the current spring term; we are now hiring for other departments.
LIVE    null     | This role is no longer available in Austin, but the role remains open at our Houston plant.
LIVE    null     | This position has been filled for the current summer, and we are now accepting applications for summer 2027.
LIVE    null     | The internship is no longer available in Ohio, but the internship is still available for the Columbus site.
-- on-site (remote-only user; expect ONSITE=work mode, REMOTE=null)
ONSITE  work mode  | Interns must be on-site for all 12 weeks of training, including the final presentation.
ONSITE  work mode  | Trainees must be on-site for every week of training, with a kickoff event in June.
ONSITE  work mode  | Interns must be on-site for the whole of the summer, starting with orientation in June.
ONSITE  null       | Interns must work on-site for the entire length of the program, including the final presentation.
ONSITE  null       | Interns must be on-site for the full ten weeks, including orientation.
ONSITE  work mode  | Interns must be on-site for the entire 10-week program, beginning with a two-day orientation.
ONSITE  work mode  | Co-op students must be on-site for the whole co-op, including the onboarding week.
REMOTE  work mode  | This remote internship requires that interns must be on-site for one full week of training in Atlanta.
REMOTE  null       | Remote internship; interns must be on-site for the entire week of orientation in Boston.
REMOTE  null       | Remote. Interns must be onsite for a whole day of onboarding at our Austin office.
-- years (maxYears 2; expect REDIR=0/null, REQ=years)
REDIR  0   null   | If you have 5+ years of experience, you must apply through our experienced hire portal instead.
REDIR  0   null   | Candidates with 5+ years of experience are required to apply via our experienced hires page instead.
REDIR  0   null   | Professionals with 5+ years of experience - please visit our experienced careers page.
REDIR  0   null   | Experienced hires with 6+ years of experience - see our lateral hiring page.
REDIR  0   null   | Applicants with 4+ years of experience should apply to our senior roles instead, since a degree is not necessary there.
REDIR  5   years  | If you have 5+ years of experience; please visit our experienced careers page instead.
REDIR  0   null   | Those of you with 6+ years of experience will be considered for our senior program instead.
REQ    4   years  | Candidates having 4+ years of experience in payroll should apply through our online portal.
REQ    3   years  | We are looking for graduates with 3+ years of experience in audit; apply through our careers page.
REQ    0   null   | Candidates who have 4+ years of experience in SQL are preferred; see the team page for details.
REQ    5   years  | This role needs candidates who bring 5+ years of experience in Java - visit our careers page to apply.
REQ    5   years  | If you possess 5+ years of experience in tax, see our careers page to apply for this role.
REJ     rejection      | Unfortunately, we are moving forward with other qualified candidates for this internship.
REJ     rejection      | Unfortunately, we've chosen another student for the summer role.
REJ     rejection      | Unfortunately, we have selected another intern candidate whose experience is a closer fit.
REJ     rejection      | Unfortunately, we will be proceeding with other applicants at this time.
REJ     rejection      | Unfortunately, we went with a different, more experienced candidate.
REJ     rejection      | Unfortunately, we have hired someone else for the position.
REJ     rejection      | Unfortunately, we're going forward with other students whose coursework matches more closely.
NOT     other          | Unfortunately, we are moving forward with a different room for your onsite, details below.
NOT     question       | Unfortunately, we have chosen another date for the panel: does Thursday work?
REF     referral-made  | Before I referred you, I double-checked that the req is still open. You're all set.
REF     referral-made  | Right before I submitted a referral for you this morning, I confirmed the hiring manager is still looking.
NOTREF  question       | Unless I put in a referral for you by Friday, the req will close. Want me to?
NOTREF  other          | Before your referral is submitted, please send me your resume.
REF     referral-made  | I held off until the team reopened the req, and before the deadline your referral is in.
RELAY  true   | You have 1 new message from Acme Corp | Hi Casey, thanks for your interest in the Data Analyst Intern role.
RELAY  true   | 2 new messages about your application | Acme Corp replied.
RELAY  true   | Acme Corp: Data Analyst Intern | Please use the link below to schedule your interview with our team lead.
RELAY  true   | Acme Corp | Regarding your application for Data Analyst Intern: we would like to learn more about your availability.
RELAY  true   | Data Analyst Intern at Acme | Acme Corp sent you a message: are you free Tuesday?
RELAY  false  | Hiring now? A quick question about your application | Hi Casey, can you confirm your graduation date?
ALERT  false  | Data Analyst Intern - Acme Corp - Austin, TX | Acme Corp is hiring. Apply now. Your application could be next.
ALERT  false  | Jobs for Data Analyst Intern in Austin | Regarding your saved search: 12 new matches.
ALERT  true   | Acme is hiring a Data Analyst Intern | We invite you to interview-ready roles near you. Easily apply.
PASS  null                               | Students graduating in 2027 (December) are not eligible; May 2027 graduates are welcome.
PASS  null                               | Students graduating in 2027 (Fall or Winter) are not eligible for this summer cohort.
?     graduating 2027 not eligible       | Students graduating in December 2027 are not eligible.
FAIL  graduating class 2026              | New Grad Software Engineer (Class of 2026 - Spring 2027 start).
FAIL  graduating class 2026              | Class of 2026 - Winter 2027 start date for this new grad role.
PASS  null                               | Students graduating in 2027 (May) who already hold a return offer are not eligible.
FAIL  graduating 2027 not eligible       | Students graduating in 2027 (May, August & December) will not be considered.
FAIL  graduating 2027 not eligible       | Candidates graduating in 2027 for all majors are not eligible this cycle.
PASS  null                               | Students graduating in 2027 for each program listed below are eligible, though seniors in 2026 are not eligible.
TRUE   true   board="Bozeman, MT" row="Bozeman MT"
TRUE   true   board="Missoula MT" row="Missoula, Montana"
TRUE   true   board="Billings MT" row="Billings, MT"
FALSE  false  board="Remote - MT" row="Helena, MT"
TRUE   true   board="Remote - MT" row="Remote"
TRUE   true   board="US-MT-Bozeman" row="Bozeman, MT"
TRUE   true   board="USA-TX-Fort Worth" row="Fort Worth"
TRUE   true   board="Fort Wayne, IN" row="Ft Wayne, IN"
TRUE   true   board="Port St. Lucie, FL" row="Port Saint Lucie, FL"
TRUE   true   board="Saint Paul, MN" row="St Paul MN"
TRUE   true   board="Mount Pleasant, SC" row="Mt Pleasant SC"
TRUE   true   board="New York, NY" row="Staten Island, NY"
TRUE   true   board="Brooklyn, NY" row="Manhattan, NY"
FALSE  false  board="Queens, NY" row="Albany, NY"
FALSE  false  board="Mt. Vernon, WA" row="Vernon, CT"
TRUE   false  board="CA-ON-Toronto" row="Toronto, ON"
TRUE   false  board="IN-KA-Bengaluru" row="Bengaluru, India"
```

## Not changed by this round (same result as before the QR-2 diff)

- "If you have 5+ years of experience; please visit our experienced careers page instead." gives 5 (the semicolon closes the clause, as on 1b5e37c).
- "...for the entire length of the program..." and "...for the full ten weeks..." give null, "...one full week of training in Atlanta." gives work mode, "Students graduating in December 2027 are not eligible." fails a May 2027 student: all as on 1b5e37c.
- "Hiring now? A quick question about your application" stays an alert (a "Hiring now" subject is alert copy by QR2-10), and "Acme is hiring a Data Analyst Intern" / "We invite you to interview-ready roles" stays a relay, as on 1b5e37c.
- "CA-ON-Toronto" and "IN-KA-Bengaluru" give false, as on 0815ade.

## 200 KB timing

`node /tmp/qd7/tools/redos3.mjs <tree> ...` (the reviewer's redos.mjs plus one 200 KB input per new pattern: PayPal to, send the rest / pay back / unused amount of, a dash after the years, must apply, open for the, the whole of the, other qualified, before I referred, new messages, a bracketed month list, a season start, bozeman mt; the known-slow email and us-ny- inputs left out): every input under 110 ms except `nts` (952 ms, about 0.9 s before this round too). The g1 and g2 timing tests carry the new units.

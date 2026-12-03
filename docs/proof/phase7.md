# Phase 7 end-to-end acceptance (fixture data), 2026-12-03

Cloud run on fake fixture users only (pack: a software-cs student and a nursing student; personal: a placeholder profile).
Code under test: pack integ/p4 bc5a3e6, personal integ/p4 25e0043. About 34 Sonnet calls. No push from the run, no
Submit, no Send: the local mock form server never received a POST.

Result of the first run: 27 rows, 15 PASS, 8 FAIL from real bugs, 4 not verified live (owner steps). The bugs were fixed
afterwards (table at the end), each with a test that fails on the old code.

## Acceptance table (first run)

## Table
use case | environment | what happened | evidence | PASS/FAIL
Pack fresh install (software + nursing presets) | pack u-sw/u-nurse (cloud, Linux) | setup.mjs SETUP OK x2; doctor onboardingNeeded=false; detect-field cs=7 / nursing=4; apply-answers queue+final | setup-sw.log, setup-nurse.log | PASS
Bullet bank sync/add/approve | pack u-sw/u-nurse (cloud, Linux) | sync sw 4 / nurse 2 bullets; bank add = 1 Sonnet call, 2 pending; approve moved to approved | evidence/nurse-bank.yml | PASS
Fill check finds gaps | pack u-sw/u-nurse (cloud, Linux) | nursing guided intake; sw page-fill 0.30 but false 'Python not shown' question on flat CV | repro/fill-python.mjs (exit 1) | FAIL
Daily triage drops junk, flags injection (sw) | pack u-sw/u-nurse (cloud, Linux) | prefilter dropped duplicate+Senior; free filter dropped agency; 9 rows 1 call; Hooli ANOMALY -> Flagged | evidence/sw-pipeline-run1-noprefilter.md | PASS
Daily triage respects dealbreakers (nursing) | pack u-sw/u-nurse (cloud, Linux) | night-only dealbreaker, Travel RN and charge nurse dropped; VUMC ANOMALY flagged | drivers/pack-triage.mjs run output | PASS
Rank queue: 2 per company, spares | pack u-sw/u-nurse (cloud, Linux) + personal pers copy (cloud, Linux) | cap 2 (Initech QA out); spares in --json; [fresh] boost; text mode hides spares (minor) | rank-queue --json output | PASS
Settings changed by request | pack u-sw/u-nurse (cloud, Linux) + personal pers copy (cloud, Linux) | ask->5 ok; raise to 25 refused; locked facts refused; reviewer off | pers-settings.log | PASS
Full application reaches ready (sw+nurse+pers) | pack u-sw/u-nurse (cloud, Linux) + personal pers copy (cloud, Linux) | 0 ready: fact-gate false positives (REST APIs, backend, RN, Med/Surg, residency) and reviewer holds (stock letter lines, no-op EDIT, cover EDIT with no cover slot) | sw-fill-plan*.log, nurse-fill-plan*.log, pers-fill-plan*.log; repro/gate-rest-apis.mjs, gate-role-slash.mjs, review-noop-hold.mjs | FAIL
Base cover letter reads correctly | pack u-sw/u-nurse (cloud, Linux) | garbled 'I example Robotics Co, software intern...' from prefixed bullets; ungrounded stock lines | repro/base-letter-prefix.mjs (exit 1) | FAIL
User-added bullet reaches tailored resume | pack u-sw/u-nurse (cloud, Linux) | flat CV: insertBankBullets ignores approved user bullet | repro/bank-flat-insert.mjs (exit 1) | FAIL
Pack fill + read-back, stop before Submit | pack u-sw/u-nurse (cloud, Linux), local form 127.0.0.1:47811, headless Chromium | 9 fields ok, resume attached; batch waiting for approval; submits.log empty | nurse-fill.log, evidence/submits.log (no POST) | PASS
EEO and salary-trap handling | pack u-sw/u-nurse (cloud, Linux) | gender not an option -> asked, never sent to model; disability -> decline; salary trap flagged | nurse-fill-plan-simple.log | PASS
Personal fill + read-back (Linux Chrome I launched) | personal pers copy (cloud, Linux) | read-form + fill + read-back ok, no submit; personal 'open' is Mac-only | pers-fill.log | PASS
Outreach day (pack) | pack u-sw/u-nurse (cloud, Linux) | 2 connects no note, 1 referral ask (1 call), spread 18:50/20:30/22:10Z; warm-up line contradicts 'no contacts' | sw-outreach.log | PASS
Outreach day (personal) | personal pers copy (cloud, Linux) | 3 connects, no model | pers-outreach.log | PASS
Pack inbox classify | pack u-sw/u-nurse (cloud, Linux) | interview+booking, rejection drafts, suspicious flagged, 3 alerts; OA from employer domain -> ignore | sw-inbox.log, nurse-inbox.log, repro/oa-from-company.mjs | FAIL
Personal inbox --outcomes | personal pers copy (cloud, Linux) | invite->Interview, OA (codesignal and employer domain)->Assessment, misread stays proposal | pers-inbox.log | PASS
Personal alerts merge | personal pers copy (cloud, Linux) | staged 11, merged 10: second Glassdoor job dropped as duplicate url | pers-alerts-merge.log, repro/glassdoor-staging-dup.mjs | FAIL
After-apply (OA, plan, invite, thank-you, calendar) | pack u-sw/u-nurse (cloud, Linux) + personal pers copy (cloud, Linux) | OA due 12-10 with 3d/1d reminders, prep pack, thank-you, follow-up, .ics; nursing no-link invite -> 3-slot reply proposal | pers-after-apply.log | PASS
Health line + skill list | pack u-sw/u-nurse (cloud, Linux) + personal pers copy (cloud, Linux) | health WARN/FAIL reflects digest; skill list gated <15, generated at 22 | metrics-health-skill.log, pers-skill-health-metrics.log | PASS
Real pack daily.mjs | pack u-sw/u-nurse (cloud, Linux) u-sw-daily | completed 14m10s, digest + health line; scan failed all boards (egress proxy); github-lists 334 rows after plugin enable | daily-sw-real-2.log, u-sw-daily/data/digest/student-2026-12-03.md | PASS
Real personal daily.mjs | personal pers copy (cloud, Linux) | completed 3m58s, digest + health FAIL; prefilter step fails: local/prefilter.mjs is gitignored Mac-only (not in checkout) yet reported as failed, not skipped; github-feed staged 200 | daily-pers-real.log, pers/data/digest/2026-12-03.md, pers/data/run-log.md | FAIL
Personal daily triage dedupe | personal pers copy (cloud, Linux) | keeps tracking URL, drops canonical silently, loses posted= freshness | drivers/pers-triage.mjs output | FAIL
Email lane MX lookup | cloud (no DNS) | ENOTFOUND; not verified live: owner step | sw-outreach.log | FAIL
Metrics Worker send | cloud | needs https Worker URL; not verified live: owner step | metrics-notice.log | FAIL
Mac Chrome open, posting-guard, apply-triage | needs Mac | not verified live: owner step | - | FAIL
Gmail / LinkedIn / Calendar / schedule install / real board scan | needs real accounts / Mac / egress | mock/fixture variants only; not verified live: owner step | - | FAIL


## Fixes and re-runs

Each bug had a repro script that exited 1 on the code under test. After the fixes (pack rework/p7fix, personal
rework/p7fix) every repro exits 0:

| Bug | Repo | Fix | Repro after fix |
|---|---|---|---|
| 1 Flat CV: fill check asks for a Python bullet the CV shows | pack | fill check reads every bank bullet | fill-python: exit 0 |
| 2 Fact gate rejects "REST APIs" vs CV "REST API" | both | plural folding | gate-rest-apis: exit 0 |
| 3 Fact gate rejects role words (RN, Med/Surg, residency, first-year) | both | target-role words allowed only outside claims; owned-experience slots still flagged | gate-role-slash-target: exit 0 (the no-target variant still exits 1, by design) |
| 4 Base letter garbled by "Employer, title:" lead-ins; stock motivation lines | pack | lead-in stripped (verb-led kept); "because ..." clause removed from 14 templates | base-letter-prefix: exit 0 |
| 5 Approved user bullet missing on a flat CV | pack (shared) | inserted under the section it names; first work section only when the CV has no titled entries | bank-flat-insert (nursing root): exit 0 |
| 6 Reviewer holds on a no-op EDIT or a cover EDIT with no cover slot | both | those findings ignored; prompt says the form has no cover slot | review-noop-hold: exit 0 |
| 7 Pack inbox ignores an OA invite from the employer's domain | pack | personal OA rule ported | oa-from-company: exit 0 |
| 8 Second Glassdoor job dropped as duplicate | personal | jobListingId/jl (Glassdoor) and vjk (Indeed) kept in the URL key | glassdoor-staging-dup: exit 0 |
| 9 daily-triage keeps the tracking URL and drops the canonical silently | personal | canonical kept, posted= carried over, drop logged | daily-triage-dedupe cases pass |
| 10 Personal daily reports prefilter FAIL when its Mac-only scripts are absent | personal | step skipped as "script not in this checkout" | daily-prefilter-skip cases pass |
| Low: jd-rules "on-site 5 days; no remote", outreach warm-up line, text rank-queue spares | pack | fixed with tests | p7-e2e-fixes tests pass |

Not fixed (left as follow-ups): empty batch page still asks "approve all" (personal), triage ignores education, the cs
fixture omits us_citizen.

Review: quality review found a fabrication hole in the first fix (posting words exempt from the letter fact check);
closed in round 2 and re-reviewed PASS in the pack, PASS after one more port in personal. Scope check: CLEAN in both repos.

The run also found that the pack's Chrome e2e cycles never ran locally (skipped without a browser slot). They now run
locally with Chromium and CI=1: 18 pass, 0 fail, 1 skip on integ/p4 and rework/p7fix.

## Not verified live (owner steps on the Mac)

Mac Chrome open, posting guard, apply-triage and prefilter; Gmail reads; LinkedIn search, ack and sends; email MX
lookup; metrics Worker deploy; schedule install; Google Calendar connector; a real board scan; the Submit gate itself.

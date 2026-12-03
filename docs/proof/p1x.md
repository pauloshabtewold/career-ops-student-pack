# Phase 1 leftovers (p1x): live proof

Date: 2026-12-03. Fake student only (Jordan Fixture, example.com email, 555-01xx phone, invented school and employer). The fixture career-ops folder was a temp folder; nothing in it is committed. The commands ran from this pack checkout against that folder with `--root` and `--data-dir`.

## 1. Fill check on a short resume (real PDF)

`cv.md` had one internship with 2 bullets. `scripts/build-resume.mjs` rendered a real one-page PDF through upstream `generate-pdf.mjs`, and `bank.mjs fill --pdf` measured it.

```
$ bank.mjs sync
bank: 2 bullets; 2 added, 0 marked removed-from-cv
$ bank.mjs fill --pdf output/resume.pdf
bank fill: the bullet bank is nearly empty (about 24 more bullet(s) needed), so start with the guided intake. Answer each in your own words:
1. Education: which 4-6 courses fit the jobs you want, and any honors, GPA (if 3.0 or higher) or study abroad?
2. Data Intern, Example Analytics Co | Jun 2025 - Aug 2025: list 2-3 things you did there. ...
3. Projects: 1-3 class, club, hackathon or personal projects. ...
4. Skills: which tools, languages, lab methods or certifications have you actually used, and where?
5. Activities: clubs, leadership roles, competitions or volunteering worth a line, with your role and dates?
```

After two `bank.mjs add ... --no-suggest` bullets (4 in the bank), the same PDF gets targeted questions, not the intake:

```
bank fill: page fill 0.25 is under 0.90; about 24 more bullet(s) would fill it. Answer what you can; a bullet only goes in from your answer:
1. Data Intern, ...: "Cleaned survey data in Python for two projects" has no number. How many, how much, how fast or how often? Say none if there is no figure you can stand behind.
2. Data Intern, ...: "Automated a monthly Excel dashboard with Python for the sales team" has no number. ...
3. Data Intern, ...: "Documented the SQL report queries in a shared team wiki" has no number. ...
4. No Projects section. Any class, club, hackathon or personal project worth a line?
$ bank.mjs coursework --text "Regression Analysis, Database Systems"
bank: coursework added: Regression Analysis, Database Systems
$ bank.mjs fill --pdf output/resume.pdf   (last line)
bank fill: your own courses can fill the gap: Relevant Coursework: Regression Analysis, Database Systems (the next tailored resume adds this line when its page is short)
```

No bullet was written by the check. The first run of this proof also found a bug: the questions counted only cv.md bullets, so they asked again about an entry and a skill (Excel) that the user's own bank bullets already covered. Fixed in `lib/shared/fill-check.mjs` with a test (`fillQuestions: bullets the user added to the bank count ...`); the output above is after the fix.

## 2. Skill list at 50 submitted applications

Fixture queue: 16 Pending rows with triage 4.0 to 4.9 and saved job text, plus one row at 3.1 (not counted). `data/action-log.tsv` held 50 `apply.submit` rows, 4 of them for queue postings.

```
auto at 50 submits, made=true
Skill list (50 submitted applications): from 16 posting(s) ranked into the queue, 4 applied (counted double).
Skills to learn:
  - tableau (weight 13: 10 posting(s), 3 applied)
  - docker (weight 8: 4 posting(s), 4 applied)
  - power bi (weight 4: 3 posting(s), 1 applied)
Things to build:
  - publish one dashboard on Tableau Public from a public dataset
  - containerize one of your projects
  - build one Power BI report from a public dataset
Resume additions (a bullet in your bank already shows these; add them to your Skills line):
  - none
auto again right after: made=false (waits for 50 more)
data/skill-list.json: {"submitted_at_list":50,"last_list_date":"2026-12-03"}
```

SQL and Python are on the resume, so they are not listed. The 49-submit and 14-posting cases are in `tests/scripts/skill-list-health.test.mjs` and `tests/lib/usage-cost-per-day.test.mjs`.

## 3. Settings by plain request

`config/student.yml` before: `timezone: America/Chicago`.

```
> request "10 applications a day is too many"
settings: applications_per_day is 10 (applications planned and submitted per day). Lower it to what? Then: node student/scripts/settings.mjs set applications_per_day <value>   (exit 5)
> request "make it 6 applications a day"
settings: applications_per_day: 10 -> 6   (exit 0)
> request "raise applications a day to 9"
settings: applications_per_day is a safety limit: lowering it works by request, but raising it from 6 to 9 is a deliberate config edit. If you mean it, edit daily_target and limits.submit_per_day in config/student.yml yourself (at most 10).   (exit 3)
> request "make my bullets less technical"
settings: resume_wording: "technical" -> "balanced"   (exit 0)
> request "make my bullets more technical"
settings: resume_wording: "balanced" -> "technical"   (exit 0)
> request "turn off the locked facts check"
settings: The locked-facts check is not a setting. ...   (exit 3)
> set applications_per_day 15
settings: applications_per_day cannot go above its safety ceiling 10; that ceiling is in code, not in config   (exit 3)
```

After:

```
timezone: America/Chicago
daily_target: 6
limits:
  submit_per_day: 6
resume:
  wording: technical
```

## 4. Health line

The real `scripts/daily.mjs` ran in the fixture folder (no `--via-scheduled`, so no triage and no model call). Its upstream steps fail there because the folder is not a career-ops checkout, which the line reports. Two fixture usage-ledger rows stood in for the day's model use.

```
student-daily: 3 step(s) ok, 5 failed; digest at data/digest/student-2026-12-03.md
health 2026-12-03: FAIL | applied 16 | replies 0 | failed steps 5 | missed runs none | blocked 0 | Chrome waiting none | usage 2/180 calls (1%), 0.52M/2.40M tokens (22%)
```

The same line closes the digest under `## Health` and is in `data/run-log.md`. `node student/scripts/health-line.mjs` prints it on request (exit 1 on FAIL).

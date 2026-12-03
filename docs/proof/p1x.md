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

## 5. Rerun after review

Same fake student in a fresh temp folder.

Suggestions after `bank.mjs add`, under the lead's rule (locked facts must trace, wording is free), one real suggest
call through the headless helper, 6.5 s:

```
$ bank.mjs add --entry "Data Intern, Example Analytics Co | Jun 2025 - Aug 2025" --text "Documented the SQL report queries in a shared team wiki"
bc227ef2fb3  active  ai-reword     ...: Prepared survey data for analysis by cleaning it in Python across two projects
becf12bda15  active  ai-reword     ...: Wrote documentation for SQL report queries so teammates could reference them in a shared wiki
bfef2c98959  pending  ai-suggested ...: Wrote SQL queries to produce weekly reports used by a 12-person sales team
bd2bedf89e4  pending  ai-suggested ...: Used Python to automate a recurring monthly Excel dashboard, replacing manual updates for the sales team
bank: 2 reword(s) of your own facts kept as alternate wordings (never added next to their bullet); 2 suggestion(s) that add a fact stored pending; approve one with: node student/scripts/bank.mjs approve <id>
```

A suggestion counts as a reword when every locked fact in it (number, tool, title, employer or other name, date,
scope word) traces to that entry's cv or user bullets (never to earlier AI bullets) and every other new word is common
English; a lowercase word off `lib/common-words.mjs` may be a tool, so it needs `approve`. The two rewords only add
common words ("analysis", "documentation", "teammates"). The first pending one turns "a team of 12" into "12-person",
which the locked-facts check reads as a new token; the second adds "recurring" and "updates". A reword is stored as
`ai-reword`, an alternate wording of the bullet it shares most words with, never shown next to it, and the fill check
does not count it as a new fact. The prompt carries the entry's cv and user bullets, the new one included. A job name
the model shortens is filed under the one bank entry it matches; one matching none or several stays pending and is
printed as unattached (`tests/scripts/bank.test.mjs`).

Skill list on request, twice:

```
Skill list (on request): from 16 posting(s) ranked into the queue, 0 applied (counted double).
Skills to learn:
  - tableau (weight 16: 16 posting(s), 0 applied)
  - docker (weight 5: 5 posting(s), 0 applied)
...
on request right after: made=false; Skill list (on request): not made: only 0 posting(s) ranked into the queue since the last list; the list needs at least 15.
data/skill-list.json: submitted_at_list 0, last_list_date 2026-12-03, counted 16 posting key(s)
```

The state line was captured again after the skill-list trim (counted keys only, no time field). A posting is counted once. In the daily run the list has its own guard, so a list that throws is one "Skill list not
built (...)" line and Today is still written (`tests/lib/usage-cost-per-day.test.mjs`).

Settings:

```
> request "cut the usage cap to 170"
settings: model_calls_per_day: 180 -> 170   (exit 0)
> request "raise the usage cap to 175"
settings: model_calls_per_day is a safety limit: lowering it works by request, but raising it from 170 to 175 is a deliberate config edit. If you mean it, edit usage_cap.calls_per_day in config/student.yml yourself (at most 180).   (exit 3)
> request "don't make my bullets more technical"
settings: resume_wording is "technical" (how technical the tailored bullets read). What should it be? Then: node student/scripts/settings.mjs set resume_wording <value>   (exit 5)
> set reviewer off
settings: reviewer: "on" -> "off"
settings: with the reviewer off, each application skips the fresh-context review before it goes in your batch; turn it back on with: node student/scripts/settings.mjs set reviewer on   (exit 0)
```

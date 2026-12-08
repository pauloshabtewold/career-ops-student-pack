# Fix-all G5/G6 real CLI run (pack), 2026-12-08

The real pack commands, run from the repo root in a cloud session on a fresh temp student root (no student data, no
network, no browser, nothing sent). Mail, LinkedIn and the scheduled task need the student's own accounts and Chrome,
so those steps are proven on fixtures only (g5.md, g6.md) and stay as live checks for a real install.

```
$ node scripts/daily.mjs --root <tmp> --dry-run
student-daily dry run: 9 step(s) would run: snapshot, github-lists, bigtech-feed, scan, merge-post, prefilter+triage, verify-pipeline, after-apply, metrics
exit 0

$ node scripts/settings.mjs show --root <tmp>
applications_per_day = 10  (applications planned and submitted per day; daily_target, limits.submit_per_day; safety limit, lower by request, at most 10)
connects_per_day = 15  (LinkedIn connection requests per day; limits.connect_per_day; safety limit, lower by request, at most 20)
connects_per_week = 80  (LinkedIn connection requests per rolling 7 days; limits.connect_per_rolling_7d; safety limit, lower by request, at most 100)
messages_per_day = 10  (LinkedIn messages per day; limits.message_per_day; safety limit, lower by request, at most 10)
model_calls_per_day = 180  (daily safety net on model calls; usage_cap.calls_per_day; safety limit, lower by request, at most 180)
model_tokens_per_day = 2400000  (daily safety net on model tokens; usage_cap.tokens_per_day; safety limit, lower by request, at most 2400000)
resume_wording = "technical"  (how technical the tailored bullets read; resume.wording)
verb_repeat_max = 2  (times one opening verb may repeat; resume.verb_repeat_max)
gpa_min = 3  (a GPA below this is noted as worth leaving off; resume.gpa_min)
max_drops = 6  (most bullets the page fit may leave out; resume.max_drops)
resume_links = ["linkedin"]  (hosts the contact line should show; resume.links)
easy_apply_per_day = 12  (LinkedIn Easy Apply submissions per day; limits.easy_apply_per_day; safety limit, lower by request, at most 12)
contacts_per_company = 3  (outreach contacts per company; limits.contacts_per_company; safety limit, lower by request, at most 3)
locked facts: always on; not a setting

$ node scripts/settings.mjs set contacts_per_company 99 --root <tmp>
settings: contacts_per_company cannot go above its safety ceiling 3; that ceiling is in code, not in config

$ node scripts/metrics.mjs summary --root <tmp>
metrics: 0 day(s) from 2026-11-09 to 2026-12-08

$ node scripts/refresh-resumes.mjs --check --root <tmp>
refresh-resumes: data/resume/resume.pdf missing
```

What it shows: the daily plan now has verify-pipeline before after-apply (DIF-027); settings list the Easy Apply and
contacts-per-company limits and refuse a raise above the code ceiling (DIF-106); metrics summary totals logged days
(DIF-098); refresh-resumes --check reports a missing base resume and builds nothing (DIF-100).

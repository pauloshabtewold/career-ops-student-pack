# Next plan M-002 proof: interview likelihood triage (fixture data), 2026-12-08

Cloud run on fake fixture data only: a temp student root with a fake CV (one bullet) and four fake Pending rows. The real
`scripts/daily-triage.mjs` scored them from a fake model reply, with no model call and no job site contacted (the runner
answers fetch-jd from fixture text). Then the real CLI was asked for an Opus re-check inside a scheduled run.

Rerun it with:

```bash
node docs/proof/next-plan-m002/run-proof.mjs
```

What the run shows:

- Row 1 got only a REQS line that does not parse, so it stays untriaged in Pending with no score.
- Row 2 got only a TRIAGE line. It is accepted, and its 4.0 fit stands in for coverage.
- Row 3 got both lines, and the REQS line decides. Python is met by the bank bullet and Tableau is missing, and the
  posting states no years, degree or senior title (level 5), so the score is 4.2 and the row gets a `missing=Tableau`
  note.
- Row 4 got a legacy FAIL line, which passes through unchanged and moves the row to Skipped.
- The one call ran on Sonnet.
- The Opus re-check under `CAREER_OPS_SCHEDULED=1` was refused before any call.

## Transcript

```text
dailyTriage({ root: <root>, today: 2026-10-27 })  (scripts/daily-triage.mjs, fake model)
fake model reply:
REQS: https://example.com/jobs/1 | {"verdict":"PASS","reqs":[
TRIAGE: PASS | https://example.com/jobs/2 | 4.0/5 | solid data fit
TRIAGE: PASS | https://example.com/jobs/3 | 4.9/5 | the legacy line loses
REQS: https://example.com/jobs/3 | {"verdict":"PASS","reqs":[{"text":"Python","required":true,"status":"met","bullet":"b32ef3440a2"},{"text":"Tableau","required":false,"status":"missing"}],"reason":"strong Python fit","pay":null}
TRIAGE: FAIL | https://example.com/jobs/4 | 1.0/5 | needs a security clearance

daily triage chunk 1 of 1: triaged 3, passed 2, ignored 1
daily triage: triaged 3, passed 2, ignored 1
daily triage cost: 4 rows sent today (counted against the budget of 100); estimate: 4 rows in 1 call; 10,404 input and 300 output tokens; about $0.02 API-equivalent at Claude Sonnet 5.5 base rates, no cache discount; plan not set; read your share in /usage (Claude Code) or /status (Codex)

model calls: 1; model flag: sonnet
prompt bank lines:
- [b32ef3440a2] Built a Python tool used by 40 people

data/pipeline.md after:
# Pipeline

## Pending

- [ ] https://example.com/jobs/1 | Example Robotics | Data Intern | Remote | note: src=fixture
- [ ] https://example.com/jobs/2 | Example Robotics | Analytics Intern | Remote | note: src=fixture; triage=4.0; reason=solid data fit
- [ ] https://example.com/jobs/3 | Example Robotics | Software Engineer Intern | Remote | note: src=fixture; triage=4.2; reason=strong Python fit; missing=Tableau

## Flagged


## Skipped

- https://example.com/jobs/4 | Example Robotics | Platform Intern | Remote | note: src=fixture; triage=1.0; reason=needs a security clearance

## Processed

$ CAREER_OPS_SCHEDULED=1 node scripts/daily-triage.mjs --root <root> --recheck https://example.com/jobs/3 --model opus
daily-triage --recheck runs only when you ask for it in a session, never inside the scheduled run or a headless batch; nothing was sent
[exit 0]
```

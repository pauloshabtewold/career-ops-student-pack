# Fresh LinkedIn jobs

Read this when the user asks for fresh jobs or new LinkedIn jobs (for the fast lane, last 24 hours, jobs posted today on LinkedIn or the Easy Apply filler ("fill my easy apply"), read `modes/fast-lane.md` instead), or when the fresh digest (`data/digest/fresh-<today>.md`) has a `fresh LinkedIn page:` line with new rows or a board failure.

Postings that are an hour old get far fewer applicants. The hourly scan reads seven kinds of public boards with no model call (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable and Recruitee; a Workday board is searched for early-career titles first); this mode adds the student's own LinkedIn past-hour saved search, read in the student's own Chrome through Claude in Chrome.

## Rules

- One page, one tab, the student's own signed-in LinkedIn in their own Chrome, through Claude in Chrome. Never search LinkedIn any other way and never fetch linkedin.com over HTTP.
- The past-hour page (the "Fresh LinkedIn jobs" line of `node student/scripts/alert-plan.mjs`, filter `f_TPR=r3600`) is read only through `node student/scripts/fresh-scan.mjs`: hourly by the schedule when scheduled reads are on (`docs/browser.md`), or in a session through `node student/scripts/browser-queue.mjs begin linkedin-fresh`. It runs `node student/scripts/budget.mjs check linkedin.fresh_search` and then `log` before the read (a read that fails still uses the hour), reads the page as text with its links, and takes the job cards out by code. No screenshots.
- A LinkedIn CAPTCHA, security checkpoint or restricted-account page stops all LinkedIn work until the student clears it: run `node student/scripts/linkedin-guard.mjs stop --state captcha` (or `checkpoint`, `restricted`). A weekly-limit or other warning notice stops LinkedIn work for the day: run `node student/scripts/budget.mjs warning linkedin`.

## Steps

1. When today's fresh digest (`data/digest/fresh-<today>.md`) has a `fresh LinkedIn page:` line, the hourly scan already read the page and put only the new postings in Pending, noted `src=fresh-linkedin` with today's `imported=` date. Work only on those rows; do not read the search page again.
2. Otherwise run `node student/scripts/browser-queue.mjs begin linkedin-fresh`. It runs the `linkedin.fresh_search` check and log first and prints the past-hour URL and a single-use token. Open the URL in a Claude tab, run the output of `node student/scripts/browser-queue.mjs script jobs` there with javascript_tool, unchanged, again and again until the part whose `part` equals its `of` (it returns `{"pending":true}` while it reads, then the page in numbered parts), save every result to a file, one per line, then run `node student/scripts/browser-queue.mjs done linkedin-fresh --token T --page FILE`, which dedupes the job cards against `data/fresh-seen.tsv` and the pipeline by code and adds only the new ones to Pending. Then work on the rows it added. When begin refuses or prints a wait, no page was read: tell the student the reason as printed (a wait gives the earliest time; a warning stop means no LinkedIn today) and do not try again until then. `fresh-scan.mjs --linkedin` only prints that a session read goes through the browser queue.
3. For each new row, run `node student/scripts/budget.mjs check apply.jd_browser --target <posting URL>` before you open that one LinkedIn posting and `node student/scripts/budget.mjs log apply.jd_browser --target <posting URL>` after it (a linkedin.com target is a LinkedIn action, so a guard stop or pause refuses it) (10 a session); stop opening postings at its refusal. Open one posting at a time in the same tab and wait a human pace (at least 45 seconds) between opens. Skip it when it is marked closed or no longer accepting. When the post links out to the employer's own site, add the employer's link to Pending: the employer ATS goes first.
4. An Easy Apply post goes into the next one-page apply batch like any other item. It waits in the browser queue and is filled in a session in the student's own Chrome with no batch approval; at its summary the student clicks Submit, or gives a go-ahead ("submit it") and the session clicks only after `apply-gate.mjs record --submit --words '<their words>' --go` exits 0, then runs `applied.mjs`. Easy Apply counts inside the 10-a-day submit cap, with LinkedIn's 45 to 120 second gap between actions, in one tab. An Easy Apply item from the fast-lane filler is submitted only by the student's own click and is spaced by the fixed 5-minute `easy_apply_gap_s` instead (`modes/fast-lane.md`). Its dialog is read, filled and recorded one step at a time, and its resume goes through the upload hook, as steps 3 to 5 there say.

End every message to the student with the guided lines:

Next: read the past-hour LinkedIn search
Type: check new LinkedIn jobs
Why: postings an hour old have the fewest applicants, and new items are filled in your next session.
You can always ask me for more. Just ask and approve.

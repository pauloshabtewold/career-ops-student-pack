# Phase 4 proof: outreach on LinkedIn and email

The automation Chrome was retired on 2026-12-07: `scripts/chrome.mjs`, `lib/cdp.mjs`, `lib/gmail-chrome.mjs`, `scripts/gmail.mjs` and `tools/schedule-probe.mjs` are gone, and browser work runs in the student's own Chrome through Claude in Chrome (`docs/browser.md`). This record is kept as it was run.

Run 2026-12-03 on fixture data only (fake student "Sam Placeholder", fake contacts and companies under example.com). Nothing was sent; every item went into a batch waiting for approval.

## Live drafting run

`scripts/outreach-day.mjs` through `outreachDay()` with the real headless helper (`lib/headless.mjs`, the mid model tier, usage cap and ledger as in a daily run). Only the MX lookup was stubbed, because the fixture domains have no mail servers. Fixture: 15 queue rows (daily target 2), three found contacts, one accepted contact at a company applied to today, one contact who replied after a warm-up message.

Result: 5 items in batch `2026-12-03-outreach-1`, 0 held, 4 drafting calls (one per company with a written message; usage-ledger rows step `outreach-day`, feature P4). Every drafted body passed the shape checks (lib/shared/outreach-text.mjs) and the locked-fact check against cv.md on the first call.

1. `connect` (linkedin) to Morgan Mock at Co1 Example, not before 2026-12-03T16:00:00.000Z

    (connection request, no note)

2. `connect` (linkedin) to Jordan Fixture at Co12 Example, not before 2026-12-03T18:00:00.000Z

    (connection request, no note)

3. `same-day` (linkedin) to Avery Example at Co2 Example, not before 2026-12-03T20:00:00.000Z

    Hi Avery, I'm applying today for the Software Engineering Intern role (job id 4000102) at Co2 Example. I built a Python service and pytest suite during my internship at Example Labs, so it feels like a strong fit. Would you be open to referring me?

4. `referral-ask` (linkedin) to Quinn Example at Co13 Example, not before 2026-12-03T22:00:00.000Z

    Hi Quinn, Thank you so much for getting back to me and sharing your thoughts, I really appreciate it. Would you be comfortable referring me for the Software Engineering Intern role, job id 4000113? Happy to send anything that would help.

5. `intro` (email) to Riley Sample at Co1 Example, not before 2026-12-03T14:00:00.000Z, subject "State University student, Software Engineering Intern"

    Hi Riley,
    
    I am a computer science student at State University graduating in May 2027, and I am interested in the Software Engineering Intern role, job id 4000101. Most recently, as a software engineering intern at Example Labs, I built a Python service that cut weekly report time by 40 percent for a team of 6 analysts. Is there a good time for a short conversation about what the team looks for in interns?
    
    Best,
    Sam Placeholder
    State University
    https://www.linkedin.com/in/sam-placeholder

Items 1 and 2 are connection requests with no note (one engineer per company: Co1 is today's company, Co12 a warm-up company ranked 12). Item 3 is the same-day message with the job id; item 4 the referral ask by job id after a reply; item 5 the recruiter email (within 50 to 100 words, short subject, no link in the body, LinkedIn URL in the signature) at 09:00 in the recipient's zone (America/New_York). LinkedIn items are spread through the day.

## LinkedIn guard against saved pages

`scripts/linkedin-guard.mjs check --file` on `tests/fixtures/linkedin-guard/*.html`, in order:

```
## check feed.html
linkedin-guard: page is ok ("My Network"); guard run
exit 0
## check logged-out.html
linkedin-guard: page is logged-out ("New to LinkedIn? Join now"); guard paused
ping: LinkedIn is signed out in the automation Chrome. LinkedIn jobs are paused; sign in there and they resume on their own.
exit 3
## check feed.html
linkedin-guard: page is ok ("My Network"); guard run
exit 0
## check checkpoint.html
linkedin-guard: page is checkpoint ("Security Verification"); guard stopped
ping: LinkedIn showed a checkpoint page. Every LinkedIn job has stopped and will not retry. Open the automation Chrome, resolve it yourself, then run the guard clear command.
exit 3
## check feed.html
linkedin-guard: page is ok ("My Network"); guard stopped
exit 3
## clear
linkedin-guard: cleared; LinkedIn jobs may run again under their limits
## check captcha.html
linkedin-guard: page is captcha ("quick security check"); guard stopped
ping: LinkedIn showed a captcha page. Every LinkedIn job has stopped and will not retry. Open the automation Chrome, resolve it yourself, then run the guard clear command.
exit 3
## check restricted.html
linkedin-guard: page is restricted ("Account restricted"); guard stopped
ping: LinkedIn showed a restricted page. Every LinkedIn job has stopped and will not retry. Open the automation Chrome, resolve it yourself, then run the guard clear command.
exit 3
## status
linkedin guard: stopped (restricted since 2026-12-03T18:00:00.000Z); risk notice not acknowledged
```

Signed out paused and a signed-in page resumed it; checkpoint, captcha and restricted stopped every LinkedIn job, a signed-in page did not lift the stop, and only `clear --yes` did.

## MX check


```
## MX example.com
email-address: skipped: example.com MX lookup failed (ENOTFOUND)
exit 3
## MX co1.example.com
email-address: skipped: co1.example.com MX lookup failed (ENOTFOUND)
exit 3
## DNS probe: resolveMx(gmail.com) -> ENOTFOUND (container has no direct DNS; outbound is an HTTPS proxy only)
```

This container has no direct DNS (outbound traffic goes through an HTTPS proxy only), so every MX lookup fails and every address is skipped, which is the safe direction. The MX path is covered by unit tests with injected resolvers. Owner step: run `node scripts/email-address.mjs resolve --name "Riley Sample" --domain example.com --email riley.sample@example.com --source posting` on a machine with DNS; example.com publishes a null MX, so the expected answer is a skip.

## Owner steps (live)

- `linkedin-guard.mjs notice`, then `ack --yes`, in the real pack.
- `contact-search.mjs search --company "<company>"` in the signed-in automation Chrome (the people-search page text shape is parsed from a saved fixture; check it against a live read).
- `reply-watch.mjs linkedin` in the automation Chrome, and a 15-minute schedule entry for `reply-watch.mjs poll --input <connector export>`.
- Approve and send one batch item of each kind through the existing send path, watching `not_before`.


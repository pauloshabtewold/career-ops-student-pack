# Parity pass proof (2026-12-04)

Fixture data only (placeholder names, example.com addresses, temp folders). `run-proof.mjs` writes `output.txt`.

| Case | How it ran | Result |
|---|---|---|
| Hourly entry with `chrome_in_schedule: no` | real `scripts/scheduled.mjs --fresh` process | no reply read, no send, one waiting line |
| Hourly entry, Chrome not running | real `scripts/scheduled.mjs --fresh` process | waits for the next hourly run, no send |
| Approved item 1 of 2 | `autopilot.mjs` `hourly()` with a fake Chrome and a fake compose page; real `batch.mjs approve` and `budget.mjs` | held while the daily run marker is set; then item 1 sent once (`gmail.pending`, `gmail.send` for item 1 only); item 2 never; a second hourly run sends nothing |
| No approval | same | nothing sent |
| Reply watch by email | `reply-watch.mjs gmail` with a fake Gmail read | the search names only the address the outreach email went to; a stop request is logged as `linkedin.reply` and `linkedin.declined`; no draft, no send |
| Contact search (`contact-search.mjs due`) | the command with a fake people page at noon local time | Alpha, Beta, Gamma searched in queue order, Delta waits for the hourly limit; without the LinkedIn acknowledgement it refuses (exit 3) with no read |
| Contact search from the hourly job | `autopilot.mjs` `hourly()` with a fake Chrome and the acknowledgement, at 05:00, 08:00, 09:00 and 21:00 local | not at 05:00 (outside the 08:00 to 22:00 LinkedIn window); once at 08:00, after the reply watch and before the sends; not again that day. The daily run no longer searches contacts (it starts around 05:00, before the window) |
| A send that fails in Chrome; a signed-out Gmail | `hourly()` with a fake browser that finds no Send button, and a sign-in check that reports signed out | signed out: both approved emails wait and nothing is logged; no Send button: one compose attempt, item 1 spent (`gmail.pending`), the run stops and item 2 stays unspent for the next run |

Not proven here: a real Gmail send, a real Gmail or LinkedIn read, and the live automation Chrome. Those stay owner steps.

automation Chrome retired 2026-12-07; run-proof.mjs removed, output.txt is the record

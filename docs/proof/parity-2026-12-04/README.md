# Parity pass proof (2026-12-04)

Fixture data only (placeholder names, example.com addresses, temp folders). `run-proof.mjs` writes `output.txt`.

| Case | How it ran | Result |
|---|---|---|
| Hourly entry with `chrome_in_schedule: no` | real `scripts/scheduled.mjs --fresh` process | no reply read, no send, one waiting line |
| Hourly entry, Chrome not running | real `scripts/scheduled.mjs --fresh` process | waits for the next hourly run, no send |
| Approved item 1 of 2 | `autopilot.mjs` `hourly()` with a fake Chrome and a fake compose page; real `batch.mjs approve` and `budget.mjs` | held while the daily run marker is set; then item 1 sent once (`gmail.pending`, `gmail.send` for item 1 only); item 2 never; a second hourly run sends nothing |
| No approval | same | nothing sent |
| Reply watch by email | `reply-watch.mjs gmail` with a fake Gmail read | the search names only the address the outreach email went to; a stop request is logged as `linkedin.reply` and `linkedin.declined`; no draft, no send |
| Daily contact search | `contact-search.mjs due` with a fake people page at noon local time | Alpha, Beta, Gamma searched in queue order, Delta waits for the hourly limit; without the LinkedIn acknowledgement it refuses (exit 3) with no read |

Not proven here: a real Gmail send, a real Gmail or LinkedIn read, and the live automation Chrome. Those stay owner steps.

# Fix-all G3/G4 live run (pack), 2026-12-08

A real run, not a fixture: pack board readers, the robots.txt checker, the scam rules and the job-text rules on the real
public Stripe (Greenhouse) and Palantir (Lever) boards and one real Stripe posting. Read-only; nothing is applied to or
sent. Command: `node docs/proof/fix-all-2026-12-08/g34-live.mjs` from the repo root (cloud session, 2026-12-08 ~20:45 UTC).

```
date 2026-12-08 (UTC)
greenhouse stripe: 737 postings read through the robots.txt gate; 38 intern/new-grad titles; first: Account Executive, AI Sales | https://stripe.com/jobs/search?gh_jid=8332467
lever palantir: 305 postings read through the robots.txt gate; 81 intern/new-grad titles; first: Administrative Business Partner | https://jobs.lever.co/palantir/6ed76ce8-4156-4b60-b120-403538bd66cd
```

The first run of this script answered `lever palantir: ERROR lever board palantir: body over the 5 MB cap; not read`:
Palantir's one-shot Lever answer is 5.9 MB. Lever boards are now read in pages of 100 (LEVER_PAGE, at most 20 pages),
and the rerun above reads all 305 postings. The real posting names Java as a whole word, so the dealbreaker 'java' fails
it with the never-keyword rule, and the scam rules find nothing in a real posting.

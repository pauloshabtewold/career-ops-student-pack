# Providers for big-tech careers sites

Status: draft, not posted

## Problem

Several large employers publish software roles on their own careers sites, and none of them runs on an applicant tracking system that upstream's scanner reads. Apple, AMD and TikTok are examples. Students targeting those employers have to watch each site by hand.

## Proposal

Add upstream providers for big-tech careers sites, one per site, each reading the public listing endpoint the site itself uses. A provider needs a stable public endpoint, a posting date, a location and a role family so the cycle filter can apply.

## Pack decision

The pack reads the Apple and AMD careers sites directly. `scripts/bigtech-feed.mjs` runs in every daily ingest after the preset feeds, with the fetchers and parsers the personal repo uses (`lib/shared/bigtech-sources.mjs`), and keeps the rows that match the student's preset title rules and early-career pattern. TikTok is off by default: it runs only when config `bigtech_feed.tiktok` is true, and then only after the api.lifeattiktok.com robots.txt allows the request.

No GitHub list feeds big-tech roles. A survey on 2026-10-29 found no established list: only three small repositories, each under 5 stars and created this cycle, which are not named here.

Vetting criteria for any list that is added later:

- Receives commits at least weekly through one full recruiting cycle (August to May).
- At least 100 stars.
- A format the github-lists plugin parses.
- Roles that are not already in the six software-cs lists.

Revisit when a list meets all four criteria, or when upstream merges providers; the pack feed is then no longer needed.

## What the pack has

`scripts/bigtech-feed.mjs` and its step in `lib/ingest.mjs`. The parsers are in `lib/shared/bigtech-sources.mjs`, which the personal repo also reads.

## Pack follow-up once merged

Delete `scripts/bigtech-feed.mjs` and its ingest step, as the table in [README.md](README.md) lists. Keep `lib/shared/bigtech-sources.mjs` while the personal repo reads it.

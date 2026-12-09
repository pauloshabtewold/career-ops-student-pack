# Maintenance runbook

For the maintainer. Placeholders: the pack lives at `<pack-url>`; upstream is career-ops.

## Weekly slot (about 2 hours)

1. Open the canary pull request or issue from Monday's run.
2. Green canary: a pull request raises `compat.json` `upstream.max`. Read the upstream changelog link in it, merge if nothing in `cliContracts` changed. The monthly release workflow then cuts the next tag (see Releases).
3. Red canary: an issue names the failing job and links the changelog. Fix the pack or leave `upstream.max` where it is; students stay on the last supported version because `update.mjs` enforces the range.
4. Answer pilot feedback and review any preset audit issues.

## Releases

`release.yml` cuts the monthly release train. It runs at 07:11 UTC on the 2nd of each month and on `workflow_dispatch`, where the bump input is minor by default and a maintainer may choose patch or major.

- It skips the month when nothing has merged since the last `v<major>.<minor>.<patch>` tag.
- It releases only when `ci.yml` succeeded on the target commit, which covers the macOS and Windows jobs. The target is the newest commit on main that is not a changelog sync commit.
- It tags that commit, publishes notes from the first-parent commit subjects (a pull request merge is shown by its title), then commits the `CHANGELOG.md` section to main. The lines a pull request wrote under `## Unreleased` move into that section as `### Details`, and an empty `## Unreleased` stays on top. CI does not run on that sync commit.
- The first release is `v` plus the `package.json` version; each later release raises the minor of the highest `v` tag. `package.json` is never rewritten.
- A plugin change needs a plugin manifest version bump in the same pull request. `scripts/check-plugin-versions.mjs` fails the pull request otherwise.

A commit subject that fails the pii-lint personal-data check cannot be edited once it is on main, so the notes show "(subject withheld: failed the personal-data check)" in its place and the release goes ahead. Review each withheld line in the published release and the `CHANGELOG.md` section; nothing needs rewording. If the generated notes still fail pii-lint after that substitution, the plan step stops and names the notes line number, never the matched text; fix the cause and rerun the release by `workflow_dispatch`.

When the gate reports `CI is not green` on the target commit, rerun `ci.yml` on main from the Actions tab, then dispatch the release.

## Safety tags

A `safety-*` tag is for a change that makes the pack safer for students: it may only tighten a limit in `scripts/budget.mjs` (lower a maximum, raise a minimum) or switch a default off. `safety-tag.yml` runs `scripts/check-safety-tag.mjs <tag>`, which compares the tag with its nearest earlier release or safety tag and fails on anything looser. When no earlier tag exists the check falls back to the first v tag, and it fails with a message to cut the first release when no v tag exists yet. Cut safety tags from the newest release tag so the diff holds only allowed files. Cut one when a platform changes its rules, a warning rate rises, or a limit proves too high. Students receive it on their next `node student/update.mjs`, which runs the same check before applying it.

What a safety tag may change in `scripts/budget.mjs`: only the entries inside the `export const CEILINGS = deepFreeze({ ... });` block, and only by tightening them. The check cuts that block out of the base and head files (it ends at the first line that is exactly `});`, and CRLF counts as LF) and requires everything else to be byte-identical, so a change to any other line, such as how `effectiveLimits` clamps, fails with `budget.mjs changed outside CEILINGS`. A head that fails this is never loaded. The head block must also hold only plain entries (a blank line, a `//` comment, or `name: down(...)`, `up(...)` or `entry(...)` with a number, a quoted string or a list of quoted strings), so the only code that runs when the head is loaded is the literal itself; anything else fails with `CEILINGS holds more than plain entries` and the head is not loaded. Only after both checks does the gate load the two files in a child process and compare ceilings.

When `compat.json` changes, its `budgetSha256` must equal the SHA-256 of the head `scripts/budget.mjs`, so the pin can only follow a file that passed the gate; otherwise the check fails with `compat.json budgetSha256 does not match budget.mjs`.

The check applies to `safety-*` tags only. `v*` release tags are maintainer releases that students take with `node student/update.mjs`; they are not gated by it, which is why loosening a limit is a normal release.

Order of release:

- Cut a v release that carries `isMain` (`lib/args.mjs`) and the argv-clearing ceilings loader before any safety tag that edits `scripts/budget.mjs`. `update.mjs` loads a ref's `budget.mjs` only when a pending safety tag changes it, and a v0.1.0 checkout's loader cannot load any `budget.mjs`.
- A student still on v0.1.0 who is blocked runs `git -C student fetch --tags` then `git -C student merge --ff-only <newest v tag>`.
- `scripts/budget.mjs` imports only names that `lib/` has exported since the release that added `isMain`; v0.1.0 clients are covered by the fast-forward step above. `check-safety-tag` evaluates a ref's `budget.mjs` against the student's own `lib/`.

## Changing `budget.mjs`

`CEILINGS` stays in `budget.mjs`: the file is hash-pinned in `compat.json` and `check-safety-tag` loads `CEILINGS` from it at older refs.

Any edit to `scripts/budget.mjs` needs `compat.json` `budgetSha256` updated in the same commit:

```
node scripts/compat-hash.mjs --write
node scripts/compat-hash.mjs --check
```

CI runs the check on both operating systems. Loosening a limit is a normal release, never a safety tag.

## Preset audits

On the first of each month `audit-presets.yml` audits every preset seed list with upstream's `audit-portals.mjs` and files one issue per preset that has boards with no provider, errors, empty results or a halved posting count. A preset that already has an open audit issue gets a comment on it (and the title takes this month's count) instead of a second issue. When `audit-portals.mjs` itself fails for a preset, the job still files the other issues, then fails. `docs/preset-audit.md` holds the counts from the last manual authoritative audit; the monthly job never edits it. Owners and review dates are in `presets/OWNERS.yml`.

Resolving a preset's seeds: run `discover-ats.mjs` in preview mode against the preset's seed names, then research the enterprise ATS board URL (Workday, SuccessFactors, Oracle Cloud, iCIMS, Phenom, Eightfold, Taleo, Avature, SmartRecruiters) for each seed still unclaimed, and audit again. Keep a URL only when `audit-portals.mjs` then claims it.

Unverified seeds: a seed naming `taleo`, `successfactors`, `icims`, `neogov`, `schoolspring`, `applitrack`, `higheredjobs`, `hackernews` or `builtin` carries `unverified: true` and ships disabled. Before removing the key, check robots.txt for the address upstream's provider requests, not the careers page: the `api` URL first for Taleo, iCIMS and SuccessFactors, `api.schoolspring.com` for SchoolSpring, `www.applitrack.com/<slug>/onlineapp/jobpostings/` for AppliTrack, the category feed for HigherEdJobs, `hn.algolia.com` for Hacker News and the Built In host's `/jobs` paths (`lib/portals-gate.mjs` `gateTargets` lists them), as both `career-ops` and `*`, and that the board reads without a sign-in. For NEOGOV, check `www.schooljobs.com` first: it is the same platform as `governmentjobs.com`, whose robots.txt disallows bots (which is why no policy-government seed points there, W-017); if schooljobs.com carries the same rule, drop the NEOGOV education seeds. A seed that fails is dropped.

A board upstream cannot detect from its URL can still be read by naming the provider on the seed: add `provider: phenom|radancy|jibeapply|ibm|apple` and, only where that provider needs it, `phenom: {lang, country, urlPrefix}`, `ibm: {country, categories}`, `apple: {location, queries, teams}` or `api: <https URL>` (`jibeapply` and `radancy` read `api`). Check the host's robots.txt for the exact paths the provider fetches (Phenom `/widgets`, Radancy `/<lang>/search-jobs/results`, Jibe the `api` URL, IBM `/search/api/v2`), run the upstream provider on the entry, and keep it only when it returns postings. Read the intent of a rule, not only its prefix: a Disallow on `/search-jobs/` also covers a localized `/en/search-jobs/` path, and a crawl delay the provider does not honor keeps the seed watch-only. Since career-ops 1.39.0 the scanner refuses a board response over 10 MB. A seed whose board is bigger (an audit error reading `HTTP body exceeded maxBytes`) gets `max_response_mb: <about twice the measured size, at most 100>` on any seed that is not watch-only; `update.mjs` adds the same key to a matching entry already in a student's `portals.yml`. `audit-portals.mjs` ignores the key, so that board keeps auditing as the same error: the monthly issue counts it in one line instead of listing it, and the manual audit confirms it with a scan and counts it as `ok` or `small`. Anything else on a seed is rejected by `lib/presets.mjs`; apply the same provider and config in every preset that lists the employer, because `seed-consistency.test.mjs` compares them.

Student research (`scripts/research-sources.mjs`) applies RFC 9309 and the 5 s Crawl-delay cap to every board and list it adds, automatically, through `lib/robots.mjs`. Preset seeds keep the manual robots check above.

Alert resolution recheck, each release: read the robots.txt of boards-api.greenhouse.io, api.lever.co and api.ashbyhq.com again. The github-lists resolver's 1200 ms same-host gap must stay at or above every Crawl-delay found (checked 2026-11-10: Greenhouse disallows only /embed/, Lever has a Crawl-delay of 1, Ashby answers 401 and so has no rules). `inbox.mjs --resolve` reads robots.txt live on every run.

Pass rule per named preset: no `error` and no `empty` board, 50 to 150 seeds, and `ok` plus `small` at least the preset's target share of its seeds. `TARGETS` in `tests/presets/preset-catalog.test.mjs` holds the targets: 70% by default, 40% for policy-government, and a documented lower entry (never below 50%) for a preset whose coverage note carries a watch-only sentence. A preset that cannot reach 50% is escalated to the maintainer. A seed edit updates the Seeds cell in the same change; the other cells wait for the next manual audit.

The 70% default clears every preset's baseline yet leaves room, about 30%, for marquee employers on custom portals no provider reads; 80% would leave consulting no room, and 60% would let 4 in 10 seeds automate nothing.

No-provider seeds stay because many employers, such as federal agencies and firms on an ATS the upstream scanner does not support, have no board it can read, and dropping them would cut the list below what students need to watch by hand. policy-government has the lower 40% target because most federal hiring runs through USAJOBS, the keyed source, and not through employer boards.

The same employer can appear in several presets, so a URL fix must be applied to every preset that lists it (grep by name); `tests/presets/seed-consistency.test.mjs` fails and names the employer and preset files when two presets disagree.

A seed with no readable board, or one the pack's robots and crawl-delay rules keep it off, carries `watch_only: true` and nothing else besides `name` and `careers_url`. Students still get it to check by hand; the monthly issue counts these seeds in one line instead of listing them, and still lists one that turns `error` or `empty`. A no-provider seed without `watch_only` is listed every month until it gets a readable board, the flag or is removed. Act on every listed board: `error`, `empty`, halved postings and unmarked no-provider seeds.

A preset not reviewed for 60 days is shown to students as unmaintained by the interview's coverage line. `mark-unmaintained.yml` makes that durable each Wednesday: when a preset's `last_reviewed` is more than 60 days old, or its open audit issue has had no maintainer comment for 60 days, it sets that preset's owner to `""` through a Mark presets unmaintained pull request. Only comments from the repository owner, members and collaborators count as a maintainer comment. After a review, restore the role and `last_reviewed` in `presets/OWNERS.yml`. Pull requests opened by the workflow token start no CI, so rerun CI from the pull request.

## Parity run

Before a release that changes triage, merge or ranking, run the harness on copies of a career-ops checkout:

1. Copy `tests/fixtures/parity/student.yml` to a directory outside this repository and set tracks and graduation dates to match the baseline clone's cycle. Mirror the baseline clone's local rules in the copied config: `judgment_keywords`, `audit.exclude_reasons`, `audit.require_triage`, `audit.keyword_match`, `audit.duplicate_reason`, `rank.company_caps`, `rank.intern_only`, `rank.one_track_per_company`, `rank.ignore_words`, `rank.contacts_format`, `rank.metro_match`, `rank.hold_on_pending_connect` and `parent_companies`. `audit.require_triage` is not part of the explanation; it only removes pack picks. Keep that copy outside this repository and delete it after the run. The harness refuses a config with no preset or no track.
2. Bring the source copy up to the pack's minimum upstream version. Copy your career-ops checkout to a directory outside this repository and, inside the copy, run `node update-system.mjs apply --confirm`; if that refuses, run `git fetch --tags` and `git checkout career-ops-v<version>` instead. Only upstream's system files change; your data files stay as they were. Use the copy as `--source` and delete it after the run.
3. Run `node tools/parity.mjs` with `--source`, `--scratch` and `--student-config` pointing outside this repository, plus `--with-feeds` and `--untriage <N>`. `--untriage N` strips the triage verdict from the first N Pending rows of both copies, because the prefilter stage only reads rows with no verdict and a fully triaged pipeline gives it nothing to compare; the report's `Prefilter input rows` line shows how many rows it read, and a prefilter stage over zero rows proves nothing. It works on copies, deletes them when it finishes, and writes counts only to `docs/parity-report.md`; the hand-written `Personal vs pack features` section at the end of that file is kept as it was. It exits 0 on pass or explained, 1 on a failed stage, stage error or crashed run, 2 on a usage error (nothing is created), 130 on SIGINT and 143 on SIGTERM, and removes the copies every time.

Some differences are by design. The harness derives an allowance for each from the run's own outputs and fails on any residual:

- merge-staging: the pack merge-post reviews Pending rows. The allowance is 2 x (flagged + joined) from its stats; merge-post never removes a Pending row.
- prefilter: the pack prefilter has three rules the baseline lacks, and pack-only lines carrying their reason are explained: a full-time new-grad title for a student with no new-grad track (`new-grad role and no new-grad track`), a title the preset's early-career pattern does not match (`not an early-career title`), and a vice president, VP, chief, professor or general counsel title (`senior title`). A baseline line about a posting the pack dropped for one of them is explained with it, and a baseline-only line whose reason names a `rank.intern_only` company followed by full-time is explained because the pack applies that knob at ranking. Any other prefilter difference is residual.
- rank-queue: both sides cap picks per company with different caps and weights, so the allowance covers swaps of postings inside companies that both sides pick. It also covers the carry-over: a baseline-only pick of a row that the pack merge-post moved out of Pending (to Flagged) is explained, keyed to the rows that left the pack Pending section during the merge-staging stage. A pick that only the pack lists is never explained this way, and a row that apply-triage moved out of Pending stays residual.
- fail-audit: the allowance applies the same reason predicate as the pick (`judgment_keywords`, `audit.keyword_match` and `audit.exclude_reasons`) to baseline-only rows, and covers title pre-filter rows.

The maintainer reviews the residual. It comes from rank-queue companies present on one side only, fail-audit pack-only rows from baseline exclusions not yet mirrored in `audit.exclude_reasons` and baseline-only rows the pack keywords match. With the knobs mirrored, the differences left to expect come from the score formula, marquee matching and the effort weight; metro matching agrees once `rank.metro_match` is mirrored.

Before reading prefilter counts, align the copied fixture's tracks and graduation dates with the baseline clone's cycle. The baseline prefilter computes its own cycle for the run date, while the pack reads the cycle file the harness writes. Otherwise the baseline and pack apply the term-not-in-cycle rule to different terms and prefilter shows residual that is not a pack bug.

## Goal check

`node tools/goal-check.mjs --upstream <career-ops checkout> --scratch <new empty directory> [--feeds fixtures|live] [--report <file>]` runs the five synthetic students in `tests/fixtures` through the whole path and decides each design-goal row with one named check (the list is in [goal-check.md](goal-check.md)). `--feeds fixtures` seeds the posting rows from `tests/fixtures/goal-check`, needs no network and is what CI runs against the fake upstream. `--feeds live` turns on the real GitHub-list feed and the scan, and is the maintainer's check against a real career-ops checkout at 1.38.0 or newer. It prints counts and verdicts only, deletes its scratch copy on every exit including SIGINT and SIGTERM (the run hands control back to the event loop between steps, so a signal is handled mid-run, not after the last step), and exits 0 when every row is met, 1 when any is not and 2 on a usage error.

Record the live run in `docs/goal-check.md` as the tool prints it. A not-met row caused by pack code is a bug: fix the code and run again. Never edit the checker, its fixtures or its thresholds to turn a verdict into met. A row that fails only because a live list returned nothing that day is recorded with that cause and is not fixed in code.

## Upstream setup in CI

`scripts/ci/upstream-setup.mjs` builds the throwaway career-ops checkout. Pass `--resume <file>` to continue an interrupted setup.

## Weekly ATS sweep families

`scripts/ats-sweep.mjs` passes upstream `scan-ats-full.mjs` an explicit `--ats` list, `SWEEP_FAMILIES`, rotated one place each week so a sweep the 8-hour limit cuts short does not skip the same boards every week. When a career-ops release adds a family to `scan-ats-full.mjs` `SOURCES` (its `--ats bogus` error lists the valid names, history-only vendors included), add it to `SWEEP_FAMILIES`; a family missing there is never swept.

## Upstream offers

Generic pieces of the pack are offered to career-ops issue-first. The draft issue bodies and the list of pack files to delete once upstream merges each piece are in [upstream/README.md](upstream/README.md). Drafts are posted by hand only; delete the listed files when upstream merges.

The big-tech feed (`scripts/bigtech-feed.mjs`) reads the Apple and AMD careers sites directly; TikTok is off by default. No vetted public GitHub list for big-tech roles exists; the criteria for adding one and the trigger to revisit are in [upstream/bigtech-providers.md](upstream/bigtech-providers.md).

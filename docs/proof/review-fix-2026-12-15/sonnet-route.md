# Proof: sonnet route for unclear free-rule hits (review 2026-12-15 follow-up, item 1)

Only a clear free-rule hit fails a posting with no model call. Any other hit goes to the normal Sonnet triage call, with the rule's name and reason as a hint placed outside the posting fence, and the model's verdict stands. fail-audit recheck reopens a stored FAIL that came from an unclear rule.

The driver runs the real triage stage of scripts/daily-triage.mjs (preModel) on invented fixture postings (no network, no model call). It then runs the real `fail-audit.mjs recheck` CLI on a fixture root with three stored FAILs. The same driver ran first in a worktree at the base commit (104b206) and then on the change branch.

Driver: the script under "Driver source" below, run as `node driver.mjs <worktree>` from outside the repo.

## Before (base 104b206)

```text
## preModel on fixture postings
closed notice            -> TRIAGE: FAIL | <url> | 0.0 | rule closed
fee ask                  -> TRIAGE: FAIL | <url> | 0.0 | rule scam: scam-payment
pay with unit            -> TRIAGE: FAIL | <url> | 0.0 | rule pay: pays up to $18/hr, below your minimum $30/hr
closed TR-1 past fills   -> TRIAGE: FAIL | <url> | 0.0 | rule closed
scam TR-2 shop tools     -> TRIAGE: FAIL | <url> | 0.0 | rule scam: scam-payment
language TR-5            -> TRIAGE: FAIL | <url> | 0.0 | rule language: asks for spanish
grad TR-4                -> TRIAGE: FAIL | <url> | 0.0 | rule grad-window: graduating class 2026
years                    -> TRIAGE: FAIL | <url> | 0.0 | rule years
pay TR-9 no unit         -> TRIAGE: FAIL | <url> | 0.0 | rule pay: pays up to $19.23/hr, below your minimum $30/hr

## fail-audit recheck on 3 stored FAILs (years, language, closed)
exit 0
{"rechecked":3,"reopened":0,"kept":3}
date	url	verdict	score	reason
2026-12-15	jobs/1	KEEP	0.0	still fails rule years
2026-12-15	jobs/2	KEEP	0.0	still fails rule language: asks for spanish
2026-12-15	jobs/3	KEEP	0.0	still fails rule closed
```

## After (branch sonnet-route)

```text
## preModel on fixture postings
closed notice            -> TRIAGE: FAIL | <url> | 0.0 | rule closed
fee ask                  -> TRIAGE: FAIL | <url> | 0.0 | rule scam: scam-payment
pay with unit            -> TRIAGE: FAIL | <url> | 0.0 | rule pay: pays up to $18/hr, below your minimum $30/hr
closed TR-1 past fills   -> SENT to model with hint: A free rule flagged: closed: the text may say the posting is closed. Check whether this really applies; if it does, FAIL with that reason.
scam TR-2 shop tools     -> SENT to model with hint: A free rule flagged: scam-payment: it may ask the applicant to pay, buy something or send money. Check whether this really applies; if it does, FAIL with that reason.
language TR-5            -> SENT to model with hint: A free rule flagged: language: asks for spanish. Check whether this really applies; if it does, FAIL with that reason.
grad TR-4                -> SENT to model with hint: A free rule flagged: grad-window: graduating class 2026. Check whether this really applies; if it does, FAIL with that reason.
years                    -> SENT to model with hint: A free rule flagged: years: it may ask for more years of experience than the job seeker has. Check whether this really applies; if it does, FAIL with that reason.
pay TR-9 no unit         -> SENT to model with hint: A free rule flagged: pay: pays up to $19.23/hr, below your minimum $30/hr. Check whether this really applies; if it does, FAIL with that reason.

## fail-audit recheck on 3 stored FAILs (years, language, closed)
exit 0
{"rechecked":3,"reopened":2,"kept":1}
date	url	verdict	score	reason
2026-12-15	jobs/1	REOPEN		free rules pass now (was rule years)
2026-12-15	jobs/2	REOPEN		free rules pass now (was rule language: requires Spanish)
2026-12-15	jobs/3	KEEP	0.0	still fails rule closed
```

Clear rows (closed notice, fee ask, pay with its unit) fail free both before and after. The unclear rows change from a free FAIL to a model call carrying the hint. The recheck keeps the clear closed FAIL and reopens the years and language FAILs, which go to triage.

## Driver source

```js
// Usage: node pack-proof.mjs <pack worktree>. Fixture postings through the pack's real preModel, then the real
// fail-audit recheck CLI on a fixture root. Invented companies and urls; no network, no model.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const repo = process.argv[2];
const { preModel } = await import(pathToFileURL(join(repo, 'scripts/daily-triage.mjs')));
const { save } = await import(pathToFileURL(join(repo, 'lib/jd-store.mjs')));
const ROWS = [
  ['closed notice', 'Data Intern. Build dashboards in Python.\nThis position has been filled.', {}, {}, {}],
  ['fee ask', 'Data Intern. You must pay a $50 application fee to be considered.', {}, {}, {}],
  ['pay with unit', 'Data Intern. Pay: $18/hr.', {}, {}, { minHourly: 30 }],
  ['closed TR-1 past fills', 'Data Intern. The internship has been filled every summer within two weeks of posting.', {}, {}, {}],
  ['scam TR-2 shop tools', 'Shop Intern. Interns must buy their own tools for the shop.', {}, {}, {}],
  ['language TR-5', 'Data Intern. Fluency in Spanish required for client-facing work.', {}, {}, { languages: ['english'] }],
  ['grad TR-4', 'Data Intern. Open to the Class of 2026 only.', {}, {}, { gradDate: '2027-05' }],
  ['years', 'ML Intern. Requires 6+ years of professional machine learning experience.', {}, { experienceYears: 0 }, {}],
  ['pay TR-9 no unit', 'Data Intern. Salary: $40,000.', {}, {}, { minHourly: 30 }],
];
console.log('## preModel on fixture postings');
for (const [label, text, row, student, profile] of ROWS) {
  const url = 'https://example.com/jobs/8801';
  const res = preModel([{ row: { url, company: 'Example Robotics', title: 'Data Intern', location: 'Remote', notes: new Map(), ...row }, text, removed: {}, flagged: [] }], { student, cache: new Map(), t1On: false, t16On: true, profile, today: '2026-12-15' });
  const out = res.decided.length ? res.decided[0].replace(url, '<url>') : `SENT to model${res.send[0]?.hint ? ` with hint: ${res.send[0].hint}` : ' (no hint)'}`;
  console.log(`${label.padEnd(24)} -> ${out}`);
}
const root = mkdtempSync(join(tmpdir(), 'pack-proof-'));
try {
  for (const d of ['config', 'data', 'modes']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\n');
  const u = (n) => `https://example.com/jobs/${n}`;
  const rows = [
    [u(1), 'rule years', 'ML Intern. Requires 6+ years of professional machine learning experience.'],
    [u(2), 'rule language: requires Spanish', 'Data Intern. Fluency in Spanish required for client-facing work.'],
    [u(3), 'rule closed', 'Data Intern. Build dashboards in Python.\nThis position has been filled.'],
  ];
  writeFileSync(join(root, 'data', 'pipeline.md'), ['# Pipeline', '', '## Pending', '', '## Flagged', '', '## Skipped', '', ...rows.map(([url, reason]) => `- [ ] ${url} | Example Robotics | Data Intern | Remote | note: triage=0.0; reason=${reason}; triaged=2026-12-01`), '', '## Processed', ''].join('\n'));
  for (const [url, , text] of rows) save(join(root, 'data'), url, text);
  const r = spawnSync(process.execPath, [join(repo, 'scripts/fail-audit.mjs'), 'recheck', '--root', root, '--data-dir', join(root, 'data'), '--today', '2026-12-15'], { cwd: repo, encoding: 'utf8' });
  console.log('\n## fail-audit recheck on 3 stored FAILs (years, language, closed)');
  console.log(`exit ${r.status}\n${r.stdout.trim()}`);
  console.log(readFileSync(join(root, 'data', 'triage-audit.tsv'), 'utf8').trim().replace(/https:\/\/example\.com\/jobs\//g, 'jobs/'));
} finally {
  rmSync(root, { recursive: true, force: true });
}
```

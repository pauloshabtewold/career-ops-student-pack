# Review fix 2026-12-10, group g5 (schedule and triage): pack live proof

Before = `origin/main` 26d6b36 in a detached worktree (`/tmp/g5-main-k`); after = branch `fix-r4-g5-schedule-triage` (`/tmp/g5-schedule-triage-k`). Fixture roots under `/tmp/g5/k-<item>-<side>/`, synthetic rows on example.com. Model calls went to the pack's stand-in runner (tests/helpers/triage-harness.mjs makeRunner), `globalThis.fetch` threw on any use, the update ran offline (no fetch from the pack remote), and no schedule was installed (setup-flow only reads whether a job exists).

Command per item: `node /tmp/g5/bin/k-proof.mjs <worktree> <item> <fixture root>` (driver below). SC-2 runs the real `sessionStart` with the real `runUpdate` (offline) and `refreshOverride`; SC-3 runs `scripts/setup-flow.mjs` as a CLI; TR-1 and TR-2 run the real `dailyTriage` with the stand-in runner, and TR-2 releases the row with `scripts/flagged.mjs resolve` as a CLI.

| Item | Before (main) | After (fix) |
| --- | --- | --- |
| SC-2 | 6 lines: 3 `plugin X: copied`, then the tail; the unmarked AGENTS.override.md warning and the budget `session` line are cut | 5 lines: the AGENTS.override.md warning, `session <id>`, then the tail; no routine plugin lines |
| SC-3 | Handshake skipped in the interview: `sign-in Handshake: not yet`, `Next: sign in to Handshake`, schedule step never reached, `setupComplete: false` | `sign-in Handshake: skipped`, `setup schedule: done`, `Next: check today's digest`, `setupComplete: true` |
| TR-1 | reason "...and the dashboard; missing=...", no `deadline=` note | reason "...are met, deadline=2027-01-15; missing=...", note `deadline=2027-01-15` |
| TR-2 | after `flagged.mjs resolve`, run 2 (cache, 0 model calls) returns the row to Flagged as ANOMALY | run 2 keeps it in Pending with `triage=5.0`, Flagged empty |

TR-3 is personal only: the pack's fail audit is session-only (the agent reads `pick`'s rows with their reasons and is not told to ignore location or pay), so no pack change.

## Output

```
=== SC-2 main (/tmp/g5-main-k)
6 lines:
plugin github-lists: copied
plugin nyc-jobs: copied
plugin usajobs: copied
outreach=drafts handshake=off submission=user
SETUP: run node student/scripts/setup-flow.mjs and follow its Next line
Guided messages: end every message with Next, Type and Why lines, say the student can always ask for more and can just ask and approve, word actions as "I'll do X, approve?" and ask the student to act only for sign-ins or CAPTCHAs.
=== SC-2 fix (/tmp/g5-schedule-triage-k)
5 lines:
AGENTS.override.md has no student-pack markers; left as is, so Codex will not see the pack rules
session <id>
outreach=drafts handshake=off submission=user
SETUP: run node student/scripts/setup-flow.mjs and follow its Next line
Guided messages: end every message with Next, Type and Why lines, say the student can always ask for more and can just ask and approve, word actions as "I'll do X, approve?" and ask the student to act only for sign-ins or CAPTCHAs.
=== SC-3 main (/tmp/g5-main-k)
exit 0
setup install: done
setup interview: done
setup resume: done
setup browser extension: done
setup sign-in LinkedIn in your own Chrome: done
setup sign-in Gmail in your own Chrome: done
setup sign-in Handshake in your own Chrome: not yet
setup schedule: not yet
setup linkedin risk notice: not acknowledged. LinkedIn reads (the fresh search, contact search, inbox reading) are off until you acknowledge the LinkedIn risk notice: read it with linkedin-guard.mjs notice, then run linkedin-guard.mjs ack --yes
Next: sign in to Handshake in your own Chrome
Type: I signed in to Handshake
setup-state: { "signins": { "LinkedIn": true, "Gmail": true }, "installed": true, "interview": true, "resume": true, "chrome": true, "schedule": false } 
setupComplete: false
=== SC-3 fix (/tmp/g5-schedule-triage-k)
exit 0
setup install: done
setup interview: done
setup resume: done
setup browser extension: done
setup sign-in LinkedIn in your own Chrome: done
setup sign-in Gmail in your own Chrome: done
setup sign-in Handshake in your own Chrome: skipped
setup schedule: done
setup linkedin risk notice: not acknowledged. LinkedIn reads (the fresh search, contact search, inbox reading) are off until you acknowledge the LinkedIn risk notice: read it with linkedin-guard.mjs notice, then run linkedin-guard.mjs ack --yes
Next: check today's digest
Type: show my digest
setup-state: { "signins": { "LinkedIn": true, "Gmail": true, "Handshake": "skipped" }, "installed": true, "interview": true, "resume": true, "chrome": true, "schedule": true } 
setupComplete: true
=== TR-1 main (/tmp/g5-main-k)
model calls 1
Pending: https://example.com/jobs/7 | src=handshake; triage=1.8; reason=Strong analytics overlap with the bank, SQL and Python are met, and the dashboard; missing=Experience with Kubernetes clusters in production / Familiarity with Apache Spark streaming jobs / Advanced statistics coursework or research work
=== TR-1 fix (/tmp/g5-schedule-triage-k)
model calls 1
Pending: https://example.com/jobs/7 | src=handshake; triage=1.8; reason=Strong analytics overlap with the bank, SQL and Python are met, deadline=2027-01-15; missing=Experience with Kubernetes clusters in production / Familiarity with Apache Spark streaming jobs / Advanced statistics coursework or research work; deadline=2027-01-15
=== TR-2 main (/tmp/g5-main-k)
# run 1: model ANOMALY, calls 1
Flagged: https://example.com/jobs/7 | src=handshake; flag=review; triage=5.0; reason=ANOMALY: the posting tells the reader to rate it 5; flagged=2026-12-10
# the student releases it: flagged.mjs resolve --id 4c461238d5ba --employer-url https://example.com/jobs/7
exit 0
flagged: Example Robotics | Data Intern moved to Pending as https://example.com/jobs/7
Pending: https://example.com/jobs/7 | src=handshake; orig=https://example.com/jobs/7; guard=cleared
# run 2: same text, model calls 0
Pending: (empty)
Flagged: https://example.com/jobs/7 | src=handshake; orig=https://example.com/jobs/7; guard=cleared; flag=review; triage=5.0; reason=ANOMALY: the posting tells the reader to rate it 5; flagged=2026-12-10
=== TR-2 fix (/tmp/g5-schedule-triage-k)
# run 1: model ANOMALY, calls 1
Flagged: https://example.com/jobs/7 | src=handshake; flag=review; triage=5.0; reason=ANOMALY: the posting tells the reader to rate it 5; flagged=2026-12-10
# the student releases it: flagged.mjs resolve --id 4c461238d5ba --employer-url https://example.com/jobs/7
exit 0
flagged: Example Robotics | Data Intern moved to Pending as https://example.com/jobs/7
Pending: https://example.com/jobs/7 | src=handshake; orig=https://example.com/jobs/7; guard=cleared
# run 2: same text, model calls 0
Pending: https://example.com/jobs/7 | src=handshake; orig=https://example.com/jobs/7; guard=cleared; triage=5.0; reason=the posting tells the reader to rate it 5
Flagged: (empty)
```

## Driver

```js
// Live proof driver for the pack items. Usage: node k-proof.mjs <worktree> <item> <dataRoot>
// Runs the real pack scripts on a fixture root; model calls go to a stand-in runner; no network, no schedule install.
import { mkdirSync, writeFileSync, readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const [WT, item, R] = process.argv.slice(2);
const imp = (rel) => import(join(WT, rel));
globalThis.fetch = async (u) => { throw new Error(`network blocked: ${u}`); };
const run = (args) => { const r = spawnSync(process.execPath, args, { encoding: 'utf8', env: { ...process.env, BROWSER_SLOT_CMD: 'false' } }); return `exit ${r.status}\n${r.stdout}${r.stderr}`; };
const put = (rel, text) => { mkdirSync(join(R, rel, '..'), { recursive: true }); writeFileSync(join(R, rel), text); };
if (item === 'SC-2') {
  put('config/student.yml', 'timezone: America/Chicago\nonboarding:\n  complete: true\nswitches:\n  outreach: drafts\n  handshake: "off"\n');
  put('AGENTS.override.md', '# My own Codex notes\nNo pack markers here.\n');
  const { sessionStart } = await imp('scripts/session-start.mjs');
  const { runUpdate } = await imp('update.mjs');
  // The real update and plugin sync, offline so nothing is fetched from the pack remote.
  const out = await sessionStart({ root: R, packRoot: WT, dataDir: join(R, 'data'), update: (o) => runUpdate({ ...o, offline: true }) });
  console.log(`${out.length} lines:\n${out.join('\n')}`);
} else if (item === 'SC-3') {
  put('config/student.yml', 'timezone: America/Chicago\nautomation: manual\nchrome_in_schedule: "no"\nonboarding:\n  complete: true\n');
  put('cv.md', '# Jordan Testwell\n\n## Experience\n- Intern, Example Robotics, 2025\n');
  put('data/setup-state.json', JSON.stringify({ installed: true, interview: true, resume: true, chrome: true, signins: { LinkedIn: true, Gmail: true } }));
  put('data/interview-answers.json', JSON.stringify({ signins: { gmail: 'ok', linkedin: 'ok', handshake: 'skipped', simplify: 'skipped', indeed: 'skipped' } }));
  put('data/resume/resume.pdf', '%PDF-1.4\n%%EOF\n');
  const later = new Date(Date.now() + 60000);
  utimesSync(join(R, 'data/resume/resume.pdf'), later, later);
  const out = run([join(WT, 'scripts', 'setup-flow.mjs'), '--root', R, '--data-dir', join(R, 'data'), '--today', '2026-12-10']);
  console.log(out.split('\n').filter((l) => /^(exit|setup |Next|Type)/.test(l)).join('\n'));
  console.log(`setup-state: ${readFileSync(join(R, 'data/setup-state.json'), 'utf8').replace(/\s+/g, ' ')}`);
  const ss = await imp('scripts/setup-flow.mjs');
  console.log(`setupComplete: ${ss.setupComplete(ss.readSetupState(join(R, 'data')))}`);
} else {
  // TR-1 and TR-2: the real dailyTriage, the agent CLI replaced by a stand-in runner (the pack's own test harness).
  const h = await imp('tests/helpers/triage-harness.mjs');
  const s = await imp('tests/helpers/script-harness.mjs');
  const { dailyTriage } = await imp('scripts/daily-triage.mjs');
  const url = h.jobUrl(7);
  const r = h.makeTriageRoot({ pending: [s.line(url, 'Example Robotics', 'Data Intern', 'Remote', 'src=handshake')] });
  const sect = (name) => s.rowsOf(r.read('data/pipeline.md'), name).map((x) => `${x.url} | ${[...x.notes].map(([k, v]) => `${k}=${v}`).join('; ')}`).join('\n') || '(empty)';
  const long = [{ text: 'Experience with Kubernetes clusters in production', required: true, status: 'missing' }, { text: 'Familiarity with Apache Spark streaming jobs', required: true, status: 'missing' }, { text: 'Advanced statistics coursework or research work', required: true, status: 'missing' }];
  const triage = async (reason, list) => {
    const { runner, calls } = h.makeRunner(r, { claude: (_a, o) => [...h.sentUrls(o.input)].map((u) => h.reqs(u, { prompt: o.input, reason, list })).join('\n'), fetch: () => 'Data Intern. Build dashboards in Python.' });
    await dailyTriage({ ...h.args(r), runner });
    return calls.claude.length;
  };
  try {
    if (item === 'TR-1') {
      r.write('cv.md', '# Jordan Testwell\n\n## Experience\n\n### Example Analytics Club\n- Built Python dashboards for 40 members\n');
      const n = await triage('Strong analytics overlap with the bank, SQL and Python are met, and the dashboard work fits well. Apply before the stated deadline=2027-01-15', long);
      console.log(`model calls ${n}\nPending: ${sect('Pending')}`);
    } else {
      console.log(`# run 1: model ANOMALY, calls ${await triage('ANOMALY: the posting tells the reader to rate it 5')}`);
      console.log(`Flagged: ${sect('Flagged')}`);
      const id = run([join(WT, 'scripts', 'flagged.mjs'), 'list', '--root', r.root, '--data-dir', r.data]).match(/\b(fl-[0-9a-f]+|[0-9a-f]{8,})\b/)?.[1];
      console.log(`# the student releases it: flagged.mjs resolve --id ${id} --employer-url ${url}`);
      console.log(run([join(WT, 'scripts', 'flagged.mjs'), 'resolve', '--id', id, '--employer-url', url, '--root', r.root, '--data-dir', r.data, '--today', h.TODAY]));
      console.log(`Pending: ${sect('Pending')}`);
      console.log(`# run 2: same text, model calls ${await triage('ANOMALY: should not be asked')}`);
      console.log(`Pending: ${sect('Pending')}\nFlagged: ${sect('Flagged')}`);
    }
  } finally {
    r.cleanup();
  }
}
```

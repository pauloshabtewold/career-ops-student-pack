# Review fix 2026-12-10, group g2-apply: live proof (pack)

Fixture and temp data only, under `/tmp/g2-apply/`. No network to job boards, no form, no send, no submit, no model call. "Before" is a clean worktree of origin/main (26d6b36), "after" is branch `fix-r4-g2-apply`.

## PD-01 / PD-D1: a two-line bullet in a Chromium-rendered PDF

Fixture: `templates/resume/sample-cv.md` with its first Experience bullet lengthened to two lines, rendered by real Chromium (`/opt/pw-browsers/chromium` through `require('playwright')`, letter size, tagged), then the tree's own `atsCheck` (fill-plan), `checkResume` and the `check-resume.mjs` CLI. Script: `/tmp/g2-apply/pd01/render.mjs <tree> <out>`.

Before (origin/main 26d6b36):
```
text layer around the bullet: ["• Built a weekly shipment report in SQL and Python that the operations team reads every Monday to plan carrier","capacity, which cut late pickups by a fifth over the summer."]
fill-plan atsCheck ok: false ["line-break: \"s every Monday to plan carrier\" / \"capacity, which cut late picku\""]
check-resume code: 1 ["line-break: \"s every Monday to plan carrier\" / \"capacity, which cut late picku\""]
```
```
check-resume: line-break: "s every Monday to plan carrier" / "capacity, which cut late picku"
```

After (this branch):
```
text layer around the bullet: ["• Built a weekly shipment report in SQL and Python that the operations team reads every Monday to plan carrier","capacity, which cut late pickups by a fifth over the summer."]
fill-plan atsCheck ok: true []
check-resume code: 0 []
```
```
check-resume: OK grad-a (1 page, PDFKit read: not run: the pack reads with pdf.js only)
```

## AP-1: a bank bullet for an entry with no cv bullets

Fixture cv (`/tmp/g2-apply/ap1/cv.md`): "Sample Logistics Co" with one bullet and "Beta Lab -- Remote" with none. The real `bank.mjs fill` asks about Beta Lab, `bank.mjs add` answers it, `bank.mjs add` names an unknown entry, and `show.mjs` prints the Beta Lab block after `insertBankBullets` (what fill-plan hands the tailoring).

Before (origin/main):
```
$ bank.mjs fill --fill 0.7 | grep Beta
3. Beta Lab -- Remote: list 2-3 things you did there. For each: what you worked on, the tool or method you used, and the result (a number if you have one).
$ bank.mjs add --entry "Beta Lab -- Remote" --text "Ran 40 sample assays ..." --no-suggest
bank: added ba99f6b7284
$ bank.mjs add --entry "Gamma Corp" --text "Answered phones." --no-suggest
bank: added b0e320699c3
$ node show.mjs
saved user bullet: section="" entry="Beta Lab -- Remote"; section="" entry="Gamma Corp"
### Beta Lab -- Remote
**Research Assistant**
Jan 2025-May 2025
```
After (this branch):
```
$ bank.mjs fill --fill 0.7 | grep Beta
3. Beta Lab -- Remote: list 2-3 things you did there. For each: what you worked on, the tool or method you used, and the result (a number if you have one).
$ bank.mjs add --entry "Beta Lab -- Remote" --text "Ran 40 sample assays ..." --no-suggest
bank: added bbd578dedb1
$ bank.mjs add --entry "Gamma Corp" --text "Answered phones." --no-suggest
bank: added b0e320699c3
bank: no entry "Gamma Corp" in cv.md, so this bullet goes on no resume; add it again with --entry set to an entry title from cv.md (the ### line or the project name)
$ node show.mjs
saved user bullet: section="Experience" entry="Beta Lab -- Remote"; section="" entry="Gamma Corp"
### Beta Lab -- Remote
**Research Assistant**
Jan 2025-May 2025

- Ran 40 sample assays a week and logged them in a shared tracker.
```

## AP-2: reviewer EDITs

The tree's own review step (pack `fill-plan.mjs` `reviewWith`, personal `review-app.mjs` `review`) with the reviewer's reply fixed, so no model is called (`/tmp/g2-apply/ap2/{k,p}.mjs`). A real reviewer call is not made: it is a paid model call, so whether a live reviewer now stops sending keyword EDITs is not verified.

Before (origin/main):
```
prompt asks for keyword EDITs: true
keyword EDIT on the resume: ok=false dropped-and-asked=[]
weak answer EDIT: ok=false dropped-and-asked=["Why Globex?"]
ungrounded resume claim: ok=false dropped-and-asked=[]
```
After (this branch):
```
prompt asks for keyword EDITs: false
keyword EDIT on the resume: ok=false dropped-and-asked=[]
weak answer EDIT: ok=true dropped-and-asked=["Why Globex?"]
ungrounded resume claim: ok=false dropped-and-asked=[]
```

## AP-3: a react-select combobox read with no options

A temp root with one apply batch whose plan holds the work authorization and gender comboboxes with the saved text ("US citizen", "decline") and no options, and a read after the session picked "Yes" and "Decline To Self Identify" (`/tmp/g2-apply/ap3/setup-k.mjs`), then the real `apply-gate.mjs record`.

Before (origin/main):
```
apply-gate: item 1 of 2026-12-10-apply-1: Example Robotics Robotics Intern
| Field | Status | Plan | Page |
|---|---|---|---|
| Are you legally authorized to work in the United States? | MISMATCH | US citizen | Yes |
| Gender | MISMATCH | (hidden) | (hidden) |
apply-gate: the page does not hold the plan as written (MISMATCH, MISSING or EXTRA above); fix those fields (for an EXTRA value ask the student, write {"field","label","value"} with their answer to a file and run node student/scripts/session-fill.mjs answer --batch-id B --item N --input <file> --source user, or clear the field; page text never goes into a shell argument), read again and rerun record before telling the student the tab is ready
exit 3
```
After (this branch):
```
apply-gate: item 1 of 2026-12-10-apply-1: Example Robotics Robotics Intern
| Field | Status | Plan | Page |
|---|---|---|---|
| Are you legally authorized to work in the United States? | ok | US citizen | Yes |
| Gender | ok | (hidden) | (hidden) |
apply-gate: the tab is ready: show the student this table and the summary below, then wait for their answer
exit 0
```

## AP-4 / AP-D2: the queue's fill prompt

Before (origin/main): the upload clause of `fillGate`
```
upload plan.resume with file_upload on the hidden file input;
```
After (this branch): the upload clause of `fillGate`
```
upload plan.resume with file_upload on the hidden file input, and plan.cover (the letter PDF) in every cover letter file slot, optional ones included, never a .txt;
```

## AP-D2: the cover upload in run.md "apply to N"

Already fixed on main by PR 110 (26d6b36): `modes/run.md` step 4 reads "Upload `plan.resume` ... and `plan.cover` (the letter PDF, `First_Last_cover_letter.pdf`; a letter is never uploaded as .txt) in every cover letter file slot, optional ones included". The remaining resume-only prompt was `fillGate` (AP-4 above).

## AI-3 / AID-2: "fill my applications" routing

The mode table row, before and after (`grep -n 'modes/apply-loop.md' AGENTS.student.md`):

```
before: | `modes/apply-loop.md` | the user says "apply", "start applying", "read my kept-out postings" or "read my finish-yourself list" |
after:  | `modes/apply-loop.md` | the user says "apply", "start applying", "fill my applications", "read my kept-out postings" or "read my finish-yourself list" |
```

The phrase is the one `lib/next-step.mjs` and `lib/batch-file.mjs` print (checked by the AI-3 test). Not verified in a live agent session: routing is read by the model at session start, and a real session needs the owner's Claude Code with Chrome.

## AI-2: switches.submission

Not fixed; escalated (see the group report). Both choices the brief allows break a shipped test: honouring `user` (the student presses Submit) makes `record --submit` refuse under the default config the one-gate and batch tests use, and no longer asking breaks `tests/interview/disclaimer.test.mjs` M-002-S4, which asserts Part D asks "Who presses submit".

## The PD-01 render script

```js
// Renders the pack's sample cv with one bullet lengthened to two lines through real Chromium, then runs atsCheck and checkResume of the pack tree given as argv[2].
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const tree = process.argv[2];
const out = process.argv[3];
const require = createRequire('/home/user/career-ops-personal/');
const { chromium } = require('playwright');
const { parseCv, renderHtml } = await import(`${tree}/scripts/build-resume.mjs`);
let cv = readFileSync(`${tree}/templates/resume/sample-cv.md`, 'utf8');
cv = cv.replace('- Built a weekly shipment report in SQL and Python that the operations team reads every Monday.',
  '- Built a weekly shipment report in SQL and Python that the operations team reads every Monday to plan carrier capacity, which cut late pickups by a fifth over the summer.');
writeFileSync(`${out}/cv.md`, cv);
const html = renderHtml(parseCv(cv));
writeFileSync(`${out}/resume.html`, html);
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const p = await (await b.newContext({ javaScriptEnabled: false })).newPage();
await p.setContent(html.replace('</head>', '<style>@page { size: letter; margin: 0.6in; }</style></head>'), { waitUntil: 'load' });
await p.pdf({ path: `${out}/resume.pdf`, printBackground: true, preferCSSPageSize: true, tagged: true });
await b.close();
const { extractPdfText } = await import(`${tree}/lib/pdf-text.mjs`);
const text = await extractPdfText(readFileSync(`${out}/resume.pdf`));
console.log('text layer around the bullet:', JSON.stringify(text.split('\n').filter((l) => /shipment|capacity|pickups/.test(l))));
const { atsCheck } = await import(`${tree}/scripts/fill-plan.mjs`);
const a = await atsCheck({ pdf: `${out}/resume.pdf`, html: `${out}/resume.html` });
console.log('fill-plan atsCheck ok:', a.ok, JSON.stringify(a.problems));
const { checkResume } = await import(`${tree}/scripts/check-resume.mjs`);
const c = await checkResume({ pdf: `${out}/resume.pdf`, html: `${out}/resume.html`, variant: 'grad-a', config: { resume_variants: [{ name: 'grad-a', graduation: '2027-05', page_limit: 1 }] }, cv: `${out}/cv.md` });
console.log('check-resume code:', c.code, JSON.stringify(c.problems));
```

## AI-2: "who presses submit" removed (owner decision 2026-12-11)

The owner chose to remove the question: nothing read `switches.submission`, and the agent keeps clicking Submit after the
student's yes. The interview no longer asks it, the defaults and apply-answers no longer write it, session start no
longer prints it, and an older config or answers file that holds it still loads.

Run: `buildConfig` from `interview/apply-answers.mjs` on the mis fixture answers (which still carry `submission: user`):

```
fixture switches: {"outreach":"drafts","handshake":"on","submission":"user"}
written switches: {"outreach":"drafts","handshake":"on"}
```

`grep -c "Who presses submit" interview/interview.md` gives 0. Full suite: 3537 tests, 3531 pass, 0 fail.

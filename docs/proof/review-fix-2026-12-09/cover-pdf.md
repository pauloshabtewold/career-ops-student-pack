# Review fix 2026-12-09: cover letters always attached as PDF

Branch r6-cover. Maintainer decision 2026-12-10: a cover letter is always attached as a PDF, never a .txt. This
supersedes review item R-06 ("cover letter uploaded as .txt with no check of the slot's accepted types").
Pack commit 08afbd0 (the personal repo carries the same change and a byte-identical lib/shared copy).
Fixture data and temp folders only; no network, no real board or account, nothing submitted.

## Ledger

| id | repo | status | commit | test | proof line |
|---|---|---|---|---|---|
| R-06 | both | fixed per maintainer decision: every letter file upload is a PDF rendered from the final letter text (scripts/build-resume.mjs renderLetter, generate-pdf --kind=cover behind the browser slot gate); savePackage attaches only a PDF and names a .txt as a problem; session-fill letter renders or holds; apply-gate record refuses a non-PDF letter upload | K 08afbd0 | tests/shared/app-package.test.mjs, tests/scripts/pdf-slot.test.mjs "renderLetter", fill-plan.test.mjs "letter PDF rendered", fill-plan-writing.test.mjs "P3-W1", session-fill-letter.test.mjs (S19, render failure, leftover .txt), one-gate.test.mjs "not a PDF" | `package copy: Casey_Sample_cover_letter.pdf exists=true head="%PDF-" text==letter: true` |
| QR-S1 | both | fixed: apply-gate letterNotPdf counts plan.cover and plan.sent.cover only when the plan has a cover file slot, so a plan prepared before this change with a text-box letter and a .txt copy can be recorded; a .txt copy beside a cover file slot is still refused | this commit | one-gate.test.mjs "letterNotPdf lets an older text-box plan" (fails with the fix reverted) | `K text-box in-flight: null` |
| QR-S2 | personal only | not applicable here: plan.cover is the rendered PDF or null in the pack | - | - | - |
| QR-S3 | both | needs owner / deferred: not simple. The slot check is a probe, not a held lock, so checking it before the letter call only narrows the window; keeping the vetted letter, review and tailored resume across a waiting return needs a resume-from-pending path in the prepare loop | - | - | - |

lib/shared/app-package.mjs changed (coverFileName, letterHtml, PDF-only savePackage); lib/shared/SHA256SUMS updated.

The letter text file (data/covers/<name>.txt) stays the source: the previous-letter repetition check and the review read
it, plan.letter carries it (the batch preview reads it), and a cover text box gets the text. Only file uploads changed.

## Live proof

Command: a proof script (outside the repo) that runs the real `renderLetter` with an upstream career-ops checkout as
root (real generate-pdf.mjs and Chromium) on a fixture letter in a temp data root, then the real `savePackage`, and
reads each PDF back with unpdf, comparing its text (whitespace folded) with the letter text.

```
renderLetter code=0 pdf=example-robotics.pdf error=null
rendered letter: example-robotics.pdf exists=true head="%PDF-" text==letter: true
savePackage cover=Casey_Sample_cover_letter.pdf problems=[]
package copy: Casey_Sample_cover_letter.pdf exists=true head="%PDF-" text==letter: true
savePackage with the .txt: cover=null problems=["cover letter example-robotics.txt is not a rendered PDF, so it is not attached"]
```

## Live proof (QR follow-up)

- S1: a repro script on the real `letterNotPdf` with a text-box plan holding an old .txt package copy:
  `K text-box in-flight: null` (before the fix it returned `A_B_cover_letter.txt`).

## Tests

- `npm run lint`: pii-lint, lint-imports, lint-files clean.
- Touched test files (`node --test --test-concurrency=1` app-package, fill-plan, fill-plan-writing, fill-plan-rework,
  p2-pack-wiring, apply-fixes, m007-fix1-forms, session-fill-letter, one-gate, pdf-slot): 85/85 pass.
- Consumer test files (the 42 that cite apply-loop.md, review.md, usage.md, session-fill, apply-gate, build-resume or
  app-package, plus the files that stub the resume build): 363 tests; the 2 that failed (they reach session-fill letter
  without a render stub) were given the stub and pass, 10/10 on rerun.
- Full `npm test` not run (per dispatch: touched tests and lint only).
- QR follow-up: `node --test --test-concurrency=1 tests/scripts/one-gate.test.mjs`: 15/15 pass; `npm run lint`: clean.

## Manual checks on a real machine

- Run one real application prepare with a cover upload and confirm the browser's file upload attaches
  `First_Last_cover_letter.pdf` and the site accepts it.

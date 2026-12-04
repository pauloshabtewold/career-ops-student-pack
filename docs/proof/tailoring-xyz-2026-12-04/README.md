# Per-listing tailoring and tagged PDFs, 2026-12-04

## Tagged PDF (dates beside school and role)
macOS PDFKit (`PDFDocument.string`) on a Mac, reading the same one-page resume rendered several ways. For each build: is the right-aligned date read on the same line as its degree?

| Build | Date read on the degree line | Where the date was read |
|---|---|---|
| flex (the layout before) | no | about 34 lines later, after the whole experience section |
| grid | no | same as flex |
| absolute | no | same as flex |
| justified single line | no | same as flex |
| tagged (`page.pdf({ tagged: true })`) | yes | on the degree line |

Only the tagged build keeps each date on its row, so personal generate-pdf.mjs passes `tagged: true` (guarded by the personal repo test; the pack re-renders tagged in scripts/build-resume.mjs because it cannot patch upstream generate-pdf.mjs).

## Per-listing tailoring
`run.mjs.txt` drives the pack's per-job path (tailorPrompt with the X-Y-Z rules, a sonnet call through `claude -p`, checkRewrites, orderAndDrop, orderSkills, applyRewrites, buildResume) on a synthetic cv (`fixture-cv.md`) for two postings. Result:

- qa: 6 picks, 5 rewrites passed; 1 rewrite refused by the locked-facts check because it added "CI/CD", which that bullet does not say, so that bullet kept its source wording.
- web: 6 picks, 6 passed.
- Each PDF was built and tagged (`tagged: true` in the build result; 2 `StructTreeRoot` hits each).
- Skills differ per posting (qa: "Python, SQL, JavaScript, Java" and Tools led by "Docker, Jenkins"; web: Frameworks line first, "React, Node.js, pytest"). Bullet wording uses each posting's words where the bullet shows the skill ("data validation checks", "Docker containers", "automated testing with pytest").
- No number was added: every figure in both texts (2,000, 3 seconds, 1 second) is in the fixture cv.

Files: `qa-text.txt`, `web-text.txt` (pdftotext of each PDF), `reply-*.txt` (model replies), `side-by-side.png`.

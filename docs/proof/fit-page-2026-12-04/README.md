# Page fit, 2026-12-04

The tailoring call ranks every bullet for the posting and leaves none out. A resume that renders over one page drops its
lowest-ranked bullet and renders again, up to `resume.max_drops` (6), never emptying an entry.

## Command

`run.mjs.txt` drives the pack's real per-job path, `scripts/fill-plan.mjs` `planRow`: tailorPrompt, checkRewrites, the
fact gate, orderAndDrop with the fit's drop count, orderSkills, applyRewrites, `scripts/build-resume.mjs` through upstream
`generate-pdf.mjs --max-pages=1 --strict-pages` in headless Chromium, and the default ATS check. The cv is synthetic
(`fixture-cv.md`, 38 bullets) and the model reply is a fixture: every bullet id in the order of `ranking.json`, source
wording kept (`fixture-reply.json`). Only the model call is replaced.

```
PROOF_DIR=docs/proof/fit-page-2026-12-04 PACK_DIR=<pack checkout> UPSTREAM_ROOT=<career-ops checkout> \
  OUT=<UPSTREAM_ROOT>/output/fit-proof-pack node run.mjs
```

## Result (`run-output.txt`)

| Render | Bullets | Result (pdfinfo) |
|---|---|---|
| 1 | 38 | overflow: 2 pages (strict page budget refused it) |
| 2 | 37 | overflow: 2 pages |
| 3 | 36 | overflow: 2 pages |
| 4 | 35 | 1 page, passes the ATS check |

Left out, lowest-ranked first (the last three entries of `ranking.json` that are not the last bullet of their entry):

1. Helped move the course quizzes from paper to the online learning system.
2. Kept a change log of every catalog fix so the head librarian could review the work each Friday.
3. Collected student feedback each month and summed it up for the instructor.

The plan is batch-ready (`inBatch: true`) and lists the three in `tailoring.dropped` and in a `page fit:` note.
`resume-text.txt` is pdftotext of the final one-page PDF. The two bullets ranked just above them stay, because the page
fits once three are gone.

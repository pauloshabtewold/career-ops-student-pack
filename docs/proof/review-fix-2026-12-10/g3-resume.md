# Review fix 2026-12-10, group g3-resume (pack)

Items: RS-1, RS-2, RS-7 (shared lib/shared/application-writing.mjs and form-answers.mjs, byte-identical in personal) and RS-3 / RSD-3 (scripts/fill-plan.mjs page fit). Before = origin/main 26d6b36 in a clean worktree, after = branch fix-r4-g3-resume. Fixture data only (templates/resume/sample-cv.md and invented rows). No model call: the letter runs use a stub draft with callsLeft 0 and a headless stand-in that throws if called. No Chromium in this environment, so the page-fit run uses a stand-in render that reports generate-pdf's overflow text while the Interests section is on the page.

## RS-1 and RS-7: the shared check on ordinary prose and unit-first limits

Command: `node /tmp/g3-resume/proof-shared.mjs <repo>/lib/shared` (main, then fix).

```
== kmain
factProblems "It is one of the reasons I applied." -> ["number 1 is in no source"]
factProblems "From June to August 2025, I built a weekly shipment report." -> ["name June is in no source","name August is in no source"]
factProblems "For the first time, I took a report end to end." -> ["number 1st is in no source"]
factProblems "I double-check every query." -> ["number 2x is in no source"]
factProblems "I am applying for the Software Engineer Intern, Summer 2027 role at Two Sigma." -> ["number 2 is in no source","number 2027 is in no source"]
factProblems "I spent two years on reports." -> ["number 2 is in no source"]
factProblems "I cut the report time in half." -> ["number 1/2 is in no source"]
readLimit "Why us (Character limit: 500)" -> {"words":null,"chars":null}
readLimit "Maximum characters: 1000" -> {"words":null,"chars":null}
readLimit "Why Globex? Word limit: 150" -> {"words":null,"chars":null}
readLimit "Describe it in your own words: 3 examples" -> {"words":null,"chars":null}
== k
factProblems "It is one of the reasons I applied." -> []
factProblems "From June to August 2025, I built a weekly shipment report." -> []
factProblems "For the first time, I took a report end to end." -> []
factProblems "I double-check every query." -> []
factProblems "I am applying for the Software Engineer Intern, Summer 2027 role at Two Sigma." -> []
factProblems "I spent two years on reports." -> ["number 2 is in no source"]
factProblems "I cut the report time in half." -> ["number 1/2 is in no source"]
readLimit "Why us (Character limit: 500)" -> {"words":null,"chars":500}
readLimit "Maximum characters: 1000" -> {"words":null,"chars":1000}
readLimit "Why Globex? Word limit: 150" -> {"words":150,"chars":null}
readLimit "Describe it in your own words: 3 examples" -> {"words":null,"chars":null}
```

Ordinary prose ("one of", a full month name when cv.md says "Jun 2025", "for the first time", "double-check") and the company and role named verbatim now pass; "two years" and "half" with no source still fail. "Character limit: 500", "Maximum characters: 1000" and "Word limit: 150" are read; "in your own words: 3 examples" is still no limit.

## RS-1 and RS-2: the real letter path (scripts/cover.mjs writeCover)

Command: `node /tmp/g3-resume/proof-letter.mjs <repo> K`. The draft is three paragraphs of about 200 words about the candidate, opening with the mandated sentence "I am applying for the <role> role at <company>." Flags are cut to three by writeCover.

```
== main
Two Sigma | Software Engineer Intern: ok=false flags=["letter: number 1 is in no source","letter: number 1st is in no source","letter: number 2 is in no source"]
3M | Data Analyst Intern: ok=false flags=["letter: number 1 is in no source","letter: number 1st is in no source","letter: number 2x is in no source"]
23andMe | Data Analyst Intern: ok=false flags=["letter: number 1 is in no source","letter: number 1st is in no source","letter: number 23 is in no source"]
1Password | Data Analyst Intern: ok=false flags=["letter: number 1 is in no source","letter: number 1st is in no source","letter: number 2x is in no source"]
Globex | Data Intern, Summer 2027: ok=false flags=["letter: number 1 is in no source","letter: number 1st is in no source","letter: number 2x is in no source"]
invented 5,000: ok=false flags=["cover letter named facts absent from cv.md: 5,000","letter: number 1 is in no source","letter: number 1st is in no source"]
== fix
Two Sigma | Software Engineer Intern: ok=true flags=[]
3M | Data Analyst Intern: ok=true flags=[]
23andMe | Data Analyst Intern: ok=true flags=[]
1Password | Data Analyst Intern: ok=true flags=[]
Globex | Data Intern, Summer 2027: ok=true flags=[]
invented 5,000: ok=false flags=["cover letter named facts absent from cv.md: 5,000","letter: number 5000 is in no source"]
```

After the fix every letter passes both the shared check and lib/fact-gate.mjs, and an invented 5,000 (cv says 2,000) is still refused by both.

## RS-3 / RSD-3: page fit with no bullet left to drop

Command: `node /tmp/g3-resume/proof-fit.mjs <repo>`.

```
== main
{"inBatch":false,"held":true,"reason":"resume still 2 pages after the page fit left out 0 bullet(s) (resume.max_drops 6)","dropped":null,"renders":3}
== fix
{"inBatch":true,"held":false,"reason":null,"dropped":["project: Habit Tracker","section: Interests"],"renders":2}
```

Before: held with 0 bullets left out although the unranked Habit Tracker project and the Interests section could go. After: the second render drops them and the page fits; no ranked bullet is cut.

## Proof scripts

proof-shared.mjs:

```js
// Live proof RS-1 / RS-2 / RS-7 on the repo's shared modules. Usage: node proof-shared.mjs <shared dir>
import { join } from 'node:path';
const dir = process.argv[2];
const { factProblems } = await import(join(dir, 'application-writing.mjs'));
const { readLimit } = await import(join(dir, 'form-answers.mjs'));
const cv = '### Sample Logistics Co\n**Data Intern**\nJun 2025 - Aug 2025\n- Built a weekly shipment report in SQL and Python that the operations team reads every Monday.';
const names = ['Two Sigma', 'Software Engineer Intern, Summer 2027'];
for (const s of ['It is one of the reasons I applied.', 'From June to August 2025, I built a weekly shipment report.', 'For the first time, I took a report end to end.', 'I double-check every query.', 'I am applying for the Software Engineer Intern, Summer 2027 role at Two Sigma.', 'I spent two years on reports.', 'I cut the report time in half.']) {
  console.log(`factProblems ${JSON.stringify(s)} -> ${JSON.stringify(factProblems(s, { sources: [cv], names, vocabulary: ['SQL', 'Python'] }))}`);
}
for (const label of ['Why us (Character limit: 500)', 'Maximum characters: 1000', 'Why Globex? Word limit: 150', 'Describe it in your own words: 3 examples']) console.log(`readLimit ${JSON.stringify(label)} -> ${JSON.stringify(readLimit({ label }))}`);
```

proof-letter.mjs:

```js
// Live proof RS-1 / RS-2: the repo's real letter path (pack scripts/cover.mjs writeCover, personal local/v2/scripts/
// cover.mjs writeLetter) on a stub draft, no model call (callsLeft 0; the headless stand-in throws if called).
// Usage: node proof-letter.mjs <repo root> <K|P>
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const [repo, kind] = process.argv.slice(2);
const mod = await import(join(repo, kind === 'K' ? 'scripts/cover.mjs' : 'local/v2/scripts/cover.mjs'));
const cv = readFileSync(join(repo, kind === 'K' ? 'templates/resume/sample-cv.md' : 'local/v2/templates/resume/sample-cv.md'), 'utf8');
const headless = async () => { throw new Error('no model call expected'); };
const letter = (company, role) => [
  `I am applying for the ${role} role at ${company}. It is one of the reasons I study information systems: I like turning messy data into something a team can read and act on every week, and I want to keep doing that work with people who care about getting the details right.`,
  'From June to August 2025, I was a data intern at Sample Logistics Co. I built a weekly shipment report in SQL and Python that the operations team reads every Monday. I also cleaned 2,000 supplier records and wrote the checks that keep new records consistent. For the first time, I took a report from a rough query to the version people used, and I learned to ask what each reader needed before I wrote anything.',
  'One thing I would bring to your team is that care for clean data. I double-check every query before it runs, I write down what I changed and why, and I ask for feedback early. I would be glad to talk about how I could help your team with the reports and checks it depends on.',
];
const cases = [['Two Sigma', 'Software Engineer Intern'], ['3M', 'Data Analyst Intern'], ['23andMe', 'Data Analyst Intern'], ['1Password', 'Data Analyst Intern'], ['Globex', 'Data Intern, Summer 2027']];
for (const [company, role] of cases) {
  const root = mkdtempSync(join(tmpdir(), 'g3-letter-'));
  const posting = `${company} is hiring a ${role} to build reports.`;
  const draft = letter(company, role);
  const res = kind === 'K'
    ? await mod.writeCover({ cv, posting, answers: {}, company, role, presets: [], dataDir: join(root, 'data'), date: '2026-12-10', headless, root, draft, callsLeft: 0, out: join(root, 'letter.txt') })
    : await mod.writeLetter({ root, cv, posting, answers: {}, company, role, date: '2026-12-10', url: `https://example.com/jobs/${company}`, headless, draft, callsLeft: 0, out: join(root, 'letter.txt'), target: [] });
  console.log(`${company} | ${role}: ok=${res.ok} flags=${JSON.stringify(res.flags ?? [])}`);
}
// An invented number still fails.
const root = mkdtempSync(join(tmpdir(), 'g3-letter-'));
const bad = letter('Two Sigma', 'Software Engineer Intern');
bad[1] = bad[1].replace('2,000 supplier records', '5,000 supplier records');
const res = kind === 'K'
  ? await mod.writeCover({ cv, posting: 'x', answers: {}, company: 'Two Sigma', role: 'Software Engineer Intern', presets: [], dataDir: join(root, 'data'), date: '2026-12-10', headless, root, draft: bad, callsLeft: 0, out: join(root, 'letter.txt') })
  : await mod.writeLetter({ root, cv, posting: 'x', answers: {}, company: 'Two Sigma', role: 'Software Engineer Intern', date: '2026-12-10', url: 'https://example.com/jobs/x', headless, draft: bad, callsLeft: 0, out: join(root, 'letter.txt'), target: [] });
console.log(`invented 5,000: ok=${res.ok} flags=${JSON.stringify(res.flags ?? [])}`);
```

proof-fit.mjs:

```js
// Live proof RS-3: pack fill-plan planRow on a cv whose entries are all one bullet, with two one-bullet projects (the
// writing call ranks one) and an Interests section. Stand-in model and render (no Chromium here): a render overflows one
// page while the Interests section is on it. Usage: node proof-fit.mjs <pack repo root>
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const repo = process.argv[2];
const { planRow } = await import(join(repo, 'scripts/fill-plan.mjs'));
const { bulletLines, tailorStubs } = await import(join(repo, 'tests/helpers/tailor-stubs.mjs'));
const P2 = 'Built a habit tracker for a class project';
const CV = `# Jordan Testwell\n\njordan.testwell@example.com | 555-0100\n\n## Education\n\n### Example State University | May 2027\n- B.S. Computer Science\n\n## Experience\n\n### Software Intern, Example Robotics | Jun 2025 - Aug 2025\n- Built a Python scheduling tool used by 3 teams\n\n### Lab Assistant, Example State University | Jan 2025 - May 2025\n- Graded 60 lab reports each week for an intro programming course\n\n## Projects\n\n### Fleet Planner | Python\n- Built a route planner that picks the shortest robot path\n\n### Habit Tracker | Python\n- ${P2}\n\n## Interests\n\nChess, trail running\n\n## Skills\n\nPython, SQL\n`;
const OVER = 'PDF generation failed: CV is 2 pages; the allowed maximum is 1 page.';
const root = mkdtempSync(join(tmpdir(), 'g3-fit-'));
const dataDir = join(root, 'data');
mkdirSync(dataDir);
mkdirSync(join(root, 'config'));
writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
writeFileSync(join(root, 'cv.md'), CV);
const s = tailorStubs();
let renders = 0;
const headless = async (opts) => (opts.step === 'review' ? { text: 'VERDICT: CLEAN' } : { text: JSON.stringify({ bullets: bulletLines(opts.prompt).filter((b) => b.text !== P2) }) });
const buildResume = async (opts) => {
  renders += 1;
  const built = await s.buildResume(opts);
  return readFileSync(opts.cvFile, 'utf8').includes('## Interests') ? { ...built, code: 1, error: OVER } : built;
};
const FIELDS = [{ label: 'Email', name: 'email', type: 'email', required: true }, { label: 'Resume/CV', name: 'resume', type: 'file', required: true }];
const row = { url: 'https://boards.greenhouse.io/examplerobotics/jobs/8201', company: 'Example Robotics', role: 'Software Engineering Intern', score: 3.8, track: 'swe-intern', jobText: 'Example Robotics is hiring a Software Engineering Intern to build Python tools and SQL reports.' };
const plan = await planRow(row, { fieldsFor: () => FIELDS, headless, buildResume, atsCheck: s.atsCheck, root, dataDir, today: '2026-12-10', batchId: '2026-12-10-apply-1', item: 1, answers: {}, candidate: { full_name: 'Jordan Testwell', email: 'jordan.testwell@example.com', phone: '555-0100' }, cv: CV, presets: [], config: { reviewer: 'on', resume: {} }, outDir: join(dataDir, 'work', '1'), form: { url: row.url, fields: FIELDS } });
console.log(JSON.stringify({ inBatch: plan.inBatch ?? false, held: plan.held ?? false, reason: plan.reason ?? null, dropped: plan.tailoring?.dropped ?? null, renders }));
```

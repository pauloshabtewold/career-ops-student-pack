// Sixth review fixes, group g5 (2026-12-13, resume and letters). Each test names the review item it guards. RS-1 (with
// FX-3): check-resume compares the PDF and its HTML through the one shared atsChars, which covers the euro and pound
// signs, the middle dot, the bullet glyph and the up and down arrows too. RS-2: a why-us or open answer naming a title
// with an en or em dash is drafted. RS-3: a package resume is not stale for a render-code change. RS-4: a bank bullet the
// render's fact gate refuses is left out with a note instead of holding the job. RS-6: upload names keep letters that do
// not decompose to ASCII and skip a name suffix. Fake people and companies only; temp roots, no model, no network.
//
// Run:  node --test --test-concurrency=1 tests/scripts/review-fix-2026-12-13-g5.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkResume, isPackageResume, reflowWraps } from '../../scripts/check-resume.mjs';
import { atsCheck, draftAnswers, gateBank } from '../../scripts/fill-plan.mjs';
import { summaryLines } from '../../scripts/apply-gate.mjs';
import { atsChars } from '../../lib/shared/resume-checks.mjs';
import { resumeFileName } from '../../lib/shared/form-answers.mjs';
import { coverFileName } from '../../lib/shared/app-package.mjs';
import { answerShape } from '../../lib/shared/application-writing.mjs';
import { RESUME_CODE } from '../../lib/ats-read.mjs';
import { makePdf } from '../helpers/mini-pdf.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const ch = (code) => String.fromCodePoint(code);
const [EN, EM, EURO, POUND, MIDDOT, BULLET, UP, DOWN] = [0x2013, 0x2014, 0x20ac, 0xa3, 0xb7, 0x2022, 0x2191, 0x2193].map(ch);
const VARIANTS = { resume_variants: [{ name: 'grad-a', track: 'newgrad', graduation: '2027-05', page_limit: 1 }] };

// RS-1: the strings generate-pdf prints for these characters (root generate-pdf.mjs sanitizeText); personal's case file
// review-fix-r6-g5.p19.mjs compares the same shared atsChars with generate-pdf itself.
test('RS-1 atsChars spells out the euro and pound signs and turns the middle dot, bullet glyph and up/down arrows as generate-pdf does', () => {
  assert.equal(atsChars(`${EURO}5k and ${POUND}40k`), 'EUR 5k and GBP 40k');
  assert.equal(atsChars(`Python ${MIDDOT} SQL ${BULLET} Airflow`), 'Python | SQL | Airflow');
  assert.equal(atsChars(`rate ${UP} 30% and ${DOWN} 12%`), 'rate 30% and 12%');
  assert.equal(atsChars(`intel${MIDDOT}ligencia`), `intel${MIDDOT}ligencia`, 'a Catalan l.l stays');
  assert.equal(atsChars(`a ${EM} b ${EN} c`), 'a - b - c');
});

const RS1_CASES = [
  [`Cut cloud spend by ${POUND}40k a year for the operations team by moving the nightly batch jobs to spot instances.`, ['Cut cloud spend by GBP 40k a year for the operations', 'team by moving the nightly batch jobs to spot instances.']],
  [`Built dashboards in Python ${MIDDOT} SQL and Tableau that the support leads read every morning before standup.`, ['Built dashboards in Python | SQL and', 'Tableau that the support leads read every morning before standup.']],
  [`Raised the test pass rate ${UP} 30% across the checkout and payments services in one quarter.`, ['Raised the test pass rate 30% across the checkout', 'and payments services in one quarter.']],
  [`Wrote the cost report, which cut spend by ${EURO}5k a month across three sites and two shifts.`, ['Wrote the cost report, which cut spend by EUR 5k a', 'month across three sites and two shifts.']],
];

test('RS-1 reflowWraps joins a wrap near a pound, euro, middle dot or up arrow the PDF prints spelled out', () => {
  for (const [html, pdf] of RS1_CASES) assert.equal(reflowWraps(pdf.join('\n'), `<li>${html}</li>`), pdf.join(' '), html);
});

test('RS-1 check-resume and fill-plan atsCheck pass those wrapped bullets', async () => {
  const r = makeRoot({ config: 'resume_variants: []\n' });
  try {
    const html = '<html><body><h1>Casey Sample</h1><p>B.S. Computer Science, May 2027</p><h2>Experience</h2>' +
      `<p>Fake Intern, Example Corp, 2023-2025</p><ul>${RS1_CASES.map(([h]) => `<li>${h}</li>`).join('')}</ul></body></html>`;
    writeFileSync(r.file('data/resume.pdf'), makePdf([['Casey Sample', 'B.S. Computer Science, May 2027', 'Experience', 'Fake Intern, Example Corp, 2023-2025', ...RS1_CASES.flatMap(([, p]) => p)]]));
    writeFileSync(r.file('data/resume.html'), html);
    const res = await checkResume({ pdf: r.file('data/resume.pdf'), html: r.file('data/resume.html'), variant: 'grad-a', config: VARIANTS });
    assert.deepEqual(res.problems.filter((p) => p.includes('line-break')), [], res.problems.join('|'));
    const ats = await atsCheck({ pdf: r.file('data/resume.pdf'), html: r.file('data/resume.html') });
    assert.deepEqual(ats.problems.filter((p) => p.includes('line-break')), [], ats.problems.join('|'));
  } finally {
    r.cleanup();
  }
});

// RS-2
const CV = '# Casey Placeholder\n\ncasey.placeholder@example.edu | 415-555-0177\n\n## Experience\n\n### Data Intern, Example Shop | Jun 2025-Aug 2025\n- Built a Python scheduling tool for the shop\n- Wrote SQL reports for the store teams every week\n';
const POSTING = 'Initrode is hiring a Data Intern to build Python tools with SQL.';

test('RS-2 an open answer naming a posting title with an en or em dash is drafted, cleaned', async () => {
  const q = { id: 'q1', label: 'Why this role?', kind: 'open', shape: answerShape({ words: 85 }) };
  for (const role of [`Data Intern ${EN} Summer 2026`, `Data Intern ${EM} Summer 2026`]) {
    const text = `I want the ${role} role because I built a Python scheduling tool for the shop and wrote SQL reports for the store teams every week. That work taught me to check each result with the people who use it, and to keep the tool small enough that anyone on the team can fix it. I would bring the same care to the data work on your team, and I would ask early when a number looks wrong.`;
    const res = await draftAnswers({ cv: CV, ties: [], candidate: { full_name: 'Casey Placeholder' } }, { needs: { questions: [q] }, draft: { answers: new Map([['q1', { text }]]) }, counter: { calls: 2, answerRepairs: 1 }, jobText: POSTING, row: { company: 'Initrode' }, role, facts: [] });
    assert.ok(res.answers.has('q1'), `${role}: ${res.notes.join('|')}`);
    assert.match(res.answers.get('q1'), /the Data Intern, Summer 2026 role/);
  }
});

// RS-3
test('RS-3 a package resume is not stale when only the render code is newer; a newer cv.md still is', async () => {
  const r = makeRoot();
  try {
    const dir = r.file('data/packages/2026-12-13-example');
    mkdirSync(dir, { recursive: true });
    const lines = [['Casey Sample', 'B.S. Computer Science, May 2027']];
    const html = r.file('data/resume.html');
    writeFileSync(html, '<html><body><h1>Casey Sample</h1><p>B.S. Computer Science, May 2027</p></body></html>');
    const pdf = join(dir, 'Casey_Sample_resume.pdf');
    writeFileSync(pdf, makePdf(lines));
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ files: { resume: pdf } }));
    const cv = r.file('cv.md');
    writeFileSync(cv, '# Casey Sample\n');
    utimesSync(cv, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
    utimesSync(pdf, new Date('2021-01-01T00:00:00Z'), new Date('2021-01-01T00:00:00Z'));
    assert.equal(isPackageResume(pdf), true);
    const stale = async (file) => (await checkResume({ pdf: file, html, variant: 'grad-a', config: VARIANTS, root: r.root })).problems.filter((p) => p.startsWith('stale'));
    assert.deepEqual(await stale(pdf), [], 'render code is newer than the package copy, yet it is not stale');
    // The same file outside a package is stale for the render code.
    const loose = r.file('data/resume.pdf');
    writeFileSync(loose, makePdf(lines));
    utimesSync(loose, new Date('2021-01-01T00:00:00Z'), new Date('2021-01-01T00:00:00Z'));
    assert.equal(isPackageResume(loose), false);
    assert.equal((await stale(loose)).length, RESUME_CODE.length);
    // A cv.md newer than the package copy is stale, and the fix named is a fresh prepare, not build-resume.
    utimesSync(cv, new Date(), new Date());
    const cvStale = await stale(pdf);
    assert.equal(cvStale.length, 1, cvStale.join('|'));
    assert.match(cvStale[0], /prepare this job again \(fill-plan\.mjs\)/);
  } finally {
    r.cleanup();
  }
});

// RS-4: the gate's JSON as upstream verify-cv-facts --json prints it for this bank (a stub: the pack tests run without
// upstream); the real script's run is in docs/proof/review-fix-2026-12-13/g5.md.
test('RS-4 a bank bullet the render fact gate refuses is left out with the finding; others stay', () => {
  const r = makeRoot();
  try {
    r.write('cv.md', '# Casey Sample\n\n## Experience\n- Built a weekly shipment report in SQL and Python that the operations team reads every Monday.\n');
    r.write('verify-cv-facts.mjs', '// stand-in: the test passes run\n');
    const entry = 'Data Intern, Example Shop';
    const bank = { bullets: [
      { id: 'u1', status: 'active', source: { kind: 'user' }, section: 'Experience', entry, text: 'Presented the weekly shipment report to the operations team every Monday.' },
      { id: 'u2', status: 'active', source: { kind: 'ai-approved' }, section: 'Experience', entry, text: 'Built a weekly shipment report that the operations team reads every Monday.' },
      { id: 'c1', status: 'active', source: { kind: 'cv' }, section: 'Experience', entry, text: 'Built a weekly shipment report in SQL and Python that the operations team reads every Monday.' },
    ] };
    const calls = [];
    const run = (cmd, args, opts) => {
      calls.push({ args, opts });
      return { code: 1, stdout: `${JSON.stringify({ verdict: 'block', unsupportedFacts: [{ kind: 'drift', value: 'presented the weekly shipment report to the operations team every monday', line: 'Presented the weekly shipment report to the operations team every Monday', added: ['presented'], blocking: true }] })}\n` };
    };
    const { bank: kept, leftOut } = gateBank(bank, { root: r.root, run });
    assert.deepEqual(kept.bullets.map((b) => b.id), ['u2', 'c1']);
    assert.deepEqual(leftOut, [{ id: 'u1', text: 'Presented the weekly shipment report to the operations team every Monday.', gate: 'drift', missing: ['presented'] }]);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args.slice(2, 4), ['--source', r.file('cv.md')], 'the same cv.md the render gate reads');
    assert.equal(calls[0].opts.cwd, r.root);
    // No upstream script: no gate to ask, the bank is unchanged and nothing runs.
    const none = makeRoot();
    try {
      none.write('cv.md', '# Casey Sample\n');
      assert.deepEqual(gateBank(bank, { root: none.root, run: () => assert.fail('no gate to run') }).leftOut, []);
    } finally {
      none.cleanup();
    }
    // An unreadable reply leaves the bank as it is; the render gate still runs.
    assert.deepEqual(gateBank(bank, { root: r.root, run: () => ({ code: 1, stdout: 'not json' }) }).leftOut, []);
  } finally {
    r.cleanup();
  }
});

// RS-6
test('RS-6 upload names keep letters that do not decompose to ASCII and skip a name suffix', () => {
  const cases = [
    ['Łukasz Żółć', 'Lukasz_Zolc_resume.pdf'],
    ['Đặng Thu Hà', 'Dang_Ha_resume.pdf'],
    ['Ahmet Yılmaz', 'Ahmet_Yilmaz_resume.pdf'],
    ['Søren Kierkegaard', 'Soren_Kierkegaard_resume.pdf'],
    ['Casey Placeholder Jr.', 'Casey_Placeholder_resume.pdf'],
    ['Casey Placeholder, III', 'Casey_Placeholder_resume.pdf'],
    ['王小明', '王小明_resume.pdf'],
    ['김 민준', '김_민준_resume.pdf'],
    ['José María de la Cruz', 'Jose_de_la_Cruz_resume.pdf'],
    ['', 'resume.pdf'],
  ];
  for (const [name, file] of cases) assert.equal(resumeFileName(name), file, name);
  assert.equal(coverFileName(resumeFileName('Łukasz Żółć')), 'Lukasz_Zolc_cover_letter.pdf');
  for (const name of ['Łukasz Żółć', '王小明']) {
    const line = summaryLines({ plan: { sent: { resume: `/tmp/p/${resumeFileName(name)}` }, fields: [] }, read: { fields: [] } }).find((l) => l.startsWith('- resume:'));
    assert.ok(!line.includes('not named'), line);
  }
});

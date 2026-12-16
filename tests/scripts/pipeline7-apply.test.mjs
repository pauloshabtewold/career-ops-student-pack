// Pipeline 7, pack apply (M-010): the session fills plan values only (page-script carries the plan's values, an ARIA
// combobox included, and apply-loop.md has no by-meaning matching step), cv.md Education gives read-only gpa, grad_date
// and degree keys, a session draft goes through review-app runReview before it is recorded, a REVISE or failed review
// holds the box with exit 4, a Handshake row goes to "finish these yourself", leftovers --merged asks a batch question
// once, record --page combines pages, a reworded question is filled at plan time from the saved question with the same
// canonical key, and a picker with no equal option is printed as left for the student. Fake data and stubs only.
//
// Run:  node --test tests/scripts/pipeline7-apply.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBatch } from '../../lib/batch-file.mjs';
import { save as saveJd } from '../../lib/jd-store.mjs';
import { CV_EDUCATION_KEYS, cvEducation } from '../../lib/profile-answers.mjs';
import { CEILINGS } from '../../scripts/budget.mjs';
import { recordPage, summaryLines } from '../../scripts/apply-gate.mjs';
import { fillPlans, isHandshakeUrl, planRow, resolveFields } from '../../scripts/fill-plan.mjs';
import { main as profileAnswers } from '../../scripts/profile-answers.mjs';
import { BATCH, PLAN, URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';
import { bulletLines, echoReply, tailorStubs } from '../helpers/tailor-stubs.mjs';

const COMPANY = 'Example Robotics';
const FACT = 'route planning software used by delivery fleets';
const POSTING = `${COMPANY} builds ${FACT} across the Midwest. Interns write Python services and SQL reports with the dispatch team.`;
const TIE = 'I grew up helping at my family delivery business on weekends';
const WHY = `Why do you want to work at ${COMPANY}?`;
const FILL = ['and', 'the', 'work', 'team', 'with', 'every', 'day', 'so', 'that', 'it', 'helps', 'people', 'plan', 'better', 'routes', 'for', 'each', 'week'];
const words = (n) => Array.from({ length: n }, (_, i) => FILL[i % FILL.length]).join(' ');
const ANSWER = `${COMPANY} builds ${FACT}, and that matters to me because ${TIE.toLowerCase()}. I would bring the Python scheduling tool work I did for 3 teams to your dispatch team. ${words(75)}.`;
const DRAFT_CV = '# Jordan Testwell\n\n## Education\n\nB.S. Computer Science, Example State University, May 2027\n\n## Experience\n\n- Software Intern, Example Robotics, Jun 2025 - Aug 2025: built a Python scheduling tool used by 3 teams\n\n## Skills\n\nPython, SQL\n';
const DRAFT_PROFILE = `candidate:\n  full_name: "Jordan Testwell"\npersonal_ties:\n  - "${TIE}"\napplication_answers:\n  work_authorization: "Yes"\n`;
const draftArgv = ['draft', '--batch-id', BATCH, '--item', '1', '--today', '2026-12-07'];
const cap = async () => ({ calls: 0, stop: false, cap: { callsPerDay: 10 } });
const writer = async (opts) => ({ text: JSON.stringify({ answers: [{ id: 'q1', text: ANSWER, company_fact: FACT, tie: TIE }] }), usage: null, model: 'sonnet', step: opts.step });

const whyPlan = (dir) => {
  const p = PLAN(dir);
  const field = { selector: '#why', label: WHY, type: 'textarea' };
  return { ...p, fields: [...p.fields.filter((f) => f.slot || f.value !== undefined), field], unknown: [WHY] };
};
const draftRoot = () => {
  const r = sessionRoot({ plan: whyPlan, profile: DRAFT_PROFILE, cv: DRAFT_CV });
  saveJd(r.dataDir, URL, POSTING);
  return r;
};

// M-010-S1 / AC1
test('M-010-AC1 page-script carries only the plan values, and apply-loop.md step 5.4 holds no by-meaning matching line', async () => {
  const plan = (dir) => {
    const p = PLAN(dir);
    return { ...p, fields: [
      ...p.fields,
      { selector: '#city', label: 'City', type: 'text', value: 'Example City' },
      { selector: '#school_pick', label: 'School picker', type: 'combobox', value: 'Example State University' },
    ] };
  };
  const r = sessionRoot({ plan });
  try {
    assert.equal(await r.run(['page-script', BATCH, '1']), 0);
    const script = r.lines.join('\n');
    // Every planned value is in the script; values the plan does not hold (a blank question, the resume file) are not.
    for (const v of ['Jordan', 'Example City', 'Example State University']) assert.ok(script.includes(JSON.stringify(v)), `plan value ${v}`);
    for (const label of ['Which programming language do you like best?', 'Resume']) assert.ok(!script.includes(JSON.stringify(label)), `${label} has no plan value, so it is not in the fill`);
    assert.ok(!script.includes('resume.pdf'), 'a file input is never filled by the script');
  } finally {
    r.cleanup();
  }
  const md = readFileSync(join(PACK_ROOT, 'modes', 'apply-loop.md'), 'utf8');
  assert.doesNotMatch(md, /Match each form field to a saved answer by the question it asks/);
  assert.match(md, /write a value only when it equals the plan's value for that field/);
  assert.match(md, /the session never matches a field to a saved answer by what it means/);
});

// M-010-S2 / AC2
test('M-010-AC2 profile-answers show lists gpa, grad_date and degree read from cv.md Education as read-only keys', async () => {
  const cv = '# Jordan Testwell\n\n## Education\n\nExample State University, B.S. Computer Science, GPA: 3.72, May 2027\n\n## Skills\n\nPython\n';
  const r = sessionRoot({ cv });
  try {
    assert.deepEqual(CV_EDUCATION_KEYS, ['gpa', 'grad_date', 'degree', 'major', 'school']);
    const edu = cvEducation(cv);
    assert.equal(edu.gpa, '3.72');
    assert.equal(edu.grad_date, 'May 2027');
    assert.equal(edu.degree, 'B.S.');
    const out = [];
    assert.equal(await profileAnswers(['show', '--root', r.root], { out: (l) => out.push(l) }), 0);
    assert.ok(out.includes('gpa: 3.72 (from cv.md, read-only)'), out.join('\n'));
    assert.ok(out.includes('grad_date: May 2027 (from cv.md, read-only)'));
    assert.ok(out.some((l) => /^degree: B\.S\. \(from cv\.md, read-only\)$/.test(l)));
    const json = [];
    await profileAnswers(['show', '--json', '--root', r.root], { out: (l) => json.push(l) });
    assert.equal(JSON.parse(json[0]).cv.gpa, '3.72');
    // Read, never written: profile.yml holds no gpa.
    assert.doesNotMatch(readFileSync(join(r.root, 'config', 'profile.yml'), 'utf8'), /gpa/);
  } finally {
    r.cleanup();
  }
});

// M-010-S3 / AC3
test('M-010-AC3 a cv.md with no GPA leaves the gpa key absent rather than empty', async () => {
  const cv = '# Jordan Testwell\n\n## Education\n\nExample State University, B.S. Computer Science, May 2027\n';
  const edu = cvEducation(cv);
  assert.ok(!('gpa' in edu), JSON.stringify(edu));
  assert.equal(edu.grad_date, 'May 2027');
  const r = sessionRoot({ cv });
  try {
    const out = [];
    await profileAnswers(['show', '--root', r.root], { out: (l) => out.push(l) });
    assert.ok(!out.some((l) => l.startsWith('gpa:')), out.join('\n'));
  } finally {
    r.cleanup();
  }
});

// M-010-S4 / AC4
test('M-010-AC4 session-fill draft sends the drafted why-us answer through runReview before recording it with source drafted', async () => {
  const r = draftRoot();
  try {
    const seen = [];
    const runReview = async (input) => {
      // At review time nothing has been recorded yet.
      seen.push({ drafts: input.drafts, recorded: r.read().fields.find((f) => f.selector === '#why').value });
      return { verdict: 'CLEAN', reply: 'VERDICT: CLEAN', flagged: [] };
    };
    assert.equal(await r.run(draftArgv, { headless: writer, usageCapStatus: cap, runReview }), 0);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].drafts.length, 1);
    assert.equal(seen[0].drafts[0].label, WHY);
    assert.equal(seen[0].recorded, undefined, 'the box is still empty while the review reads the draft');
    const field = r.read().fields.find((f) => f.selector === '#why');
    assert.equal(field.source, 'drafted');
    assert.equal(field.value, seen[0].drafts[0].text);
  } finally {
    r.cleanup();
  }
  // Without an injected runReview the real one runs on the same headless runner as step 'review'.
  const r2 = draftRoot();
  try {
    const steps = [];
    const headless = async (opts) => {
      steps.push(opts.step);
      return opts.step === 'review' ? { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' } : writer(opts);
    };
    assert.equal(await r2.run(draftArgv, { headless, usageCapStatus: cap, resolveAgentPath: () => '/bin/true' }), 0);
    assert.deepEqual(steps, ['write', 'review']);
  } finally {
    r2.cleanup();
  }
});

// M-010-S5 / AC5
test('M-010-AC5 a REVISE review or a failed review call leaves the box empty in plan.unknown with the reason and exits 4', async () => {
  for (const [name, runReview, reason] of [
    ['revise', async () => ({ verdict: 'REVISE', reply: 'VERDICT: REVISE', flagged: [WHY] }), /the fresh-context review returned REVISE/],
    ['throws', async () => { throw new Error('review agent offline'); }, /the fresh-context review failed \(review agent offline\)/],
  ]) {
    const r = draftRoot();
    try {
      assert.equal(await r.run(draftArgv, { headless: writer, usageCapStatus: cap, runReview }), 4, name);
      const plan = r.read();
      const field = plan.fields.find((f) => f.selector === '#why');
      assert.equal(field.value, undefined, `${name}: no draft text recorded`);
      assert.notEqual(field.source, 'drafted');
      assert.ok(plan.unknown.includes(WHY), `${name}: the box is in plan.unknown`);
      assert.ok(plan.notes.some((n) => n.includes(JSON.stringify(WHY)) && reason.test(n)), `${name}: ${JSON.stringify(plan.notes)}`);
      assert.ok(r.lines.some((l) => /held: item 1 .*draft not written/.test(l)));
    } finally {
      r.cleanup();
    }
  }
});

// M-010-S6 / AC6
const tailorAware = async (opts) => (opts.step === 'tailor-resume' ? { text: echoReply(opts.prompt), usage: null, model: 'sonnet' } : opts.step === 'review' ? { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' } : { text: '' });
test("M-010-AC6 a Handshake row goes to 'finish these yourself' with its link at prepare and takes no fill slot", async () => {
  const root = mkdtempSync(join(tmpdir(), 'pack-p7-handshake-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Experience\n- Software Intern, Example Robotics: built a Python tool\n\n## Skills\nPython, SQL\n');
  const HS = 'https://app.joinhandshake.com/stu/jobs/9100001';
  const GH = 'https://boards.greenhouse.io/examplerobotics/jobs/7301';
  const posting = 'Example Robotics hires a Software Engineering Intern. Requirements: Python, SQL and testing for robot tools.';
  const rows = [
    { url: HS, company: 'Example Logistics', title: 'Data Analyst Intern', score: 44, triage: 4, track: 'intern', jobText: posting },
    { url: GH, company: 'Example Robotics', title: 'Software Engineering Intern', score: 41, triage: 3.8, track: 'intern', jobText: posting },
  ];
  const deps = {
    fieldsFor: () => null,
    headless: tailorAware,
    writeCover: async () => {
      const path = join(dataDir, 'letter.txt');
      writeFileSync(path, 'Dear hiring team,\n\nI am applying.\n\nJordan Testwell\n');
      return path;
    },
    buildResume: async (o) => {
      mkdirSync(o.outDir, { recursive: true });
      writeFileSync(join(o.outDir, 'resume.html'), '<html><body>Jordan Testwell</body></html>');
      writeFileSync(join(o.outDir, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
      return { code: 0, html: join(o.outDir, 'resume.html'), pdf: join(o.outDir, 'resume.pdf') };
    },
    atsCheck: async () => ({ ok: true, problems: [] }),
  };
  try {
    assert.equal(isHandshakeUrl(HS), true);
    assert.equal(isHandshakeUrl('https://school.joinhandshake.com/jobs/1'), true);
    assert.equal(isHandshakeUrl(GH), false);
    const said = [];
    const res = await fillPlans({ paths: { root, dataDir, packRoot: PACK_ROOT }, rows, today: '2026-11-03', limit: 1, deps, say: (l) => said.push(l) });
    const batch = readBatch(dataDir, res.ids[0]);
    assert.deepEqual(batch.finishYourself.map((f) => f.link), [HS]);
    assert.match(batch.finishYourself[0].reason, /Handshake/);
    // The Handshake row took no slot: the one slot (limit 1) went to the Greenhouse row.
    assert.deepEqual(batch.items.map((i) => i.link), [GH]);
    const page = readFileSync(join(dataDir, 'batches', `${res.ids[0]}.md`), 'utf8');
    assert.match(page, /finish these yourself/i);
    assert.ok(page.includes(HS), 'the batch page lists the Handshake link');
    assert.ok(said.some((l) => l.includes('finish these yourself') && l.includes(HS)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// M-010-S7 / AC7
test('M-010-AC7 leftovers --merged asks a blank question once for the batch, and record --page combines page reads', async () => {
  const r = sessionRoot();
  try {
    // A second item with the same blank required work-authorization question.
    const p2 = { ...JSON.parse(readFileSync(r.planFile, 'utf8')), item: 2, url: `${URL}2`, link: `${URL}2` };
    const plan2 = join(r.dataDir, 'fill-plans', BATCH, '2.json');
    writeFileSync(plan2, `${JSON.stringify(p2, null, 2)}\n`);
    const batchFile = join(r.dataDir, 'batches', `${BATCH}.json`);
    const b = JSON.parse(readFileSync(batchFile, 'utf8'));
    b.items.push({ company: COMPANY, role: 'Software Engineering Intern', link: `${URL}2`, plan: plan2 });
    writeFileSync(batchFile, `${JSON.stringify(b, null, 2)}\n`);
    assert.equal(await r.run(['leftovers', '--batch-id', BATCH, '--merged']), 0);
    const auth = r.lines.filter((l) => l.includes('"Are you authorized to work in the US?"'));
    assert.equal(auth.length, 1, r.lines.join('\n'));
    assert.match(auth[0], /items 1, 2/);
    assert.match(auth[0], /--all-items/);
  } finally {
    r.cleanup();
  }
  const dir = mkdtempSync(join(tmpdir(), 'pack-p7-pages-'));
  try {
    const shownFile = join(dir, '1.shown.json');
    const f1 = [{ label: 'First Name', selector: '#first_name', value: 'Jordan' }];
    const f2 = [{ label: 'School', selector: '#school', value: 'Example State University' }];
    assert.deepEqual(recordPage({ shownFile, read: { url: 'https://example.com/apply/1', fields: f1 }, page: 1 }), { last: false });
    const last = recordPage({ shownFile, read: { url: 'https://example.com/apply/2', fields: f2, submit: { selector: '#submit' } }, page: 2 });
    assert.equal(last.last, true);
    assert.deepEqual(last.read.fields, [...f1, ...f2]);
    // A page recorded again with other content drops the summary the student was shown.
    writeFileSync(shownFile, '{}\n');
    recordPage({ shownFile, read: { url: 'https://example.com/apply/1', fields: [{ ...f1[0], value: 'Jordan T' }] }, page: 1 });
    assert.equal(existsSync(shownFile), false);
    // A page 3 with Submit and no page read before it on another run reports the missing page.
    const fresh = join(dir, 'other.shown.json');
    assert.deepEqual(recordPage({ shownFile: fresh, read: { url: 'https://example.com/apply/2', fields: f2, submit: { selector: '#submit' } }, page: 2 }), { missing: 1 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// M-010-S8 / AC8
test('M-010-AC8 a reworded work-authorization label is filled at plan time from the saved question with the same canonical key; an EEO label is not', () => {
  const answers = { questions: { 'are you legally authorized to work in the us': 'Yes' } };
  const form = { url: 'https://boards.greenhouse.io/examplerobotics/jobs/7301', fields: [
    { name: 'q1', label: 'Do you have the right to work in the United States?', type: 'text', key: null },
    { name: 'q2', label: 'Are you Hispanic or Latino?', type: 'text', key: null },
  ] };
  const { fields, unknown } = resolveFields(form, { answers });
  const auth = fields.find((f) => f.name === 'q1');
  assert.equal(auth.value, 'Yes');
  assert.match(auth.source, /^saved:/);
  const eeo = fields.find((f) => f.name === 'q2');
  assert.equal(eeo.value, undefined);
  assert.deepEqual(unknown, ['Are you Hispanic or Latino?']);
});

// M-010-S9 / AC9
test('M-010-AC9 page-script fills an ARIA combobox plan field, and fill-summary prints a picker with no equal option as left for the student', async () => {
  const plan = (dir) => {
    const p = PLAN(dir);
    return { ...p, fields: [...p.fields, { selector: '#location', label: 'Location', type: 'combobox', value: 'Example City' }] };
  };
  const r = sessionRoot({ plan });
  try {
    assert.equal(await r.run(['page-script', BATCH, '1']), 0);
    const script = r.lines.join('\n');
    assert.ok(script.includes('"kind":"combobox"') || script.includes('"kind": "combobox"'), 'the combobox field is in the fill');
    assert.match(script, /picker-no-match/);
    const res = join(r.root, 'fill-result.json');
    writeFileSync(res, JSON.stringify({ filled: ['First Name'], skipped: [{ label: 'Location', reason: 'picker-no-match' }] }));
    r.lines.length = 0;
    assert.equal(await r.run(['fill-summary', BATCH, '1', '--read', res]), 0);
    assert.ok(r.lines.includes('left for you: Location'), r.lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

// M-010-S10 / AC10
test('M-010-AC10 CEILINGS.first_week_submit_per_session stays 3 under its name', () => {
  const c = CEILINGS.first_week_submit_per_session;
  assert.equal(c.value, 3);
  assert.equal(c.period, 'session');
});

// Round 4 apply: the producer/consumer contract. A why-us answer planRow drafts at prepare time is model text; the summary
// built from the real planRow output lists it as drafted, never as "from rules or your saved files", and prints it in
// full under "Drafted text" before "Submit?".
test('M-010-AC11 a why-us answer drafted by planRow is printed in full in the summary and not labelled as saved', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pack-p7-drafted-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\npresets: [software-cs]\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), DRAFT_PROFILE);
  writeFileSync(join(root, 'cv.md'), DRAFT_CV);
  const WHY100 = `${WHY} (100 words max)`;
  const answer100 = `${COMPANY} builds ${FACT}, and that matters to me because ${TIE.toLowerCase()}. I would bring the Python scheduling tool work I did for 3 teams to your dispatch team. ${words(52)}.`;
  const LETTER = [
    `I am applying for the Software Engineering Intern role at ${COMPANY}. Your team writes Python services for real dispatch work, and I want to help. ${words(47)}.`,
    `In my internship I built a Python scheduling tool used by 3 teams, and I want to keep building tools like it. ${words(50)}.`,
    `I would bring that same care to your dispatch team and to each report it needs. ${words(54)}.`,
  ];
  const s = tailorStubs({ text: '' });
  const headless = async (opts) => {
    s.calls.push(opts);
    if (opts.step === 'review') return { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' };
    if (opts.step === 'cover') return { text: JSON.stringify({ letter: LETTER }), usage: null, model: 'sonnet' };
    return { text: JSON.stringify({ bullets: bulletLines(opts.prompt).map((b) => ({ ...b, talk: 'Walk through the tool.' })), answers: [{ id: 'q1', text: answer100, company_fact: FACT, tie: TIE }] }), usage: null, model: 'sonnet' };
  };
  const url = 'https://boards.greenhouse.io/examplerobotics/jobs/9301';
  const fields = [
    { label: 'First Name', name: 'first_name', type: 'text', required: true },
    { label: 'Resume/CV', name: 'resume', type: 'file', required: true },
    { label: WHY100, name: 'why', type: 'textarea' },
  ];
  try {
    const plan = await planRow({ url, company: COMPANY, role: 'Software Engineering Intern', score: 4.1, track: 'swe-intern', jobText: POSTING }, {
      headless, buildResume: s.buildResume, atsCheck: s.atsCheck, renderLetter: s.renderLetter, root, dataDir, today: '2026-12-03', batchId: '2026-12-03-apply-1', item: 1, answers: {},
      candidate: { full_name: 'Jordan Testwell' }, cv: DRAFT_CV, presets: ['software-cs'], config: { reviewer: 'on' }, ties: [TIE], comp: {}, outDir: join(dataDir, 'work', '1'), form: { url, fields },
    });
    const why = plan.fields.find((f) => f.label === WHY100);
    assert.ok(why?.value, JSON.stringify({ flags: plan.flags, notes: plan.notes }));
    assert.equal(why.drafted, 'why-us');
    assert.equal(why.source, 'drafted', 'the producer marks a prepare-time draft as drafted');
    const lines = summaryLines({ plan, read: { fields: [] } });
    const saved = lines.find((l) => l.startsWith('- answers from rules or your saved files:'));
    assert.ok(!saved.includes('Why do you want'), saved);
    assert.match(lines.find((l) => l.startsWith('- answers drafted for you')), /Why do you want to work at Example Robotics/);
    assert.ok(!lines.includes('Drafted text: none'), lines.join('\n'));
    const at = (x) => lines.findIndex((l) => l.includes(x));
    assert.ok(at(`- ${WHY100}:`) > at('Drafted text:') && at(`- ${WHY100}:`) < lines.indexOf('Submit?'), lines.join('\n'));
    assert.ok(lines.includes(`    ${why.value.trim()}`), 'the whole answer is printed, not a 60-character cell');
    // A plan written before the source mark (drafted kind only) is still read as drafted.
    const legacy = summaryLines({ plan: { fields: [{ label: 'Why us?', value: 'Model text here.', drafted: 'why-us', selector: '#w' }] }, read: { fields: [] } });
    assert.match(legacy.find((l) => l.startsWith('- answers from rules')), /: none$/);
    assert.ok(legacy.includes('    Model text here.'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

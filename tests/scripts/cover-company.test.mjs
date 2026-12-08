// scripts/cover.mjs writeCover: when the fact gate's only hard problem is the target company named outside the allowed
// frames, the repair call gets the failing sentences quoted and is asked to rewrite them with no reference to the company
// or its people, or to delete them. The code never edits or drops a sentence: a clean repair is written; a repair still
// naming the company, with a new sentence that refers to the employer (you, your, there, the company) or uses words absent
// from the CV, or with a kept sentence moved out of draft order, is refused. [Company] and [Role] placeholders
// are filled from the args; any other bracket fails the letter. The headless call is a fake; fake person and company.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, companyOutsideSentences, repairEmployerProblems } from '../../lib/fact-gate.mjs';

// The scheduler bullet holds the words of the honest rewrite REWRITE, which the repair check looks up in the CV.
const CV = '# Jordan Testwell\n\n## Experience\n### Example Robotics\n- Built a Python scheduling tool for the robotics lab\n- Wrote SQL reports for 3 lab teams\n- Built a scheduler in Python\n\n## Skills\nPython, SQL\n';
const COMPANY = 'Initrode Labs';
const ROLE = 'Software Engineering Intern';
const POSTING = `${COMPANY} is hiring a ${ROLE} to build Python tools with SQL.`;
const filler = (n) => Array.from({ length: n }, () => 'work').join(' ');
// DIF-053: the opening sentence is the honest frame alone; a clause after the name would fail closed.
const P0 = `I am applying for the ${ROLE} role at ${COMPANY}. I want to build tools. ${filler(60)}.`;
const P1 = `I built a Python scheduling tool for the robotics lab and wrote SQL reports for 3 lab teams. ${filler(55)}.`;
const P2 = `Thank you for reading. ${filler(70)}.`;
const REWRITE = 'I built a scheduler in Python.';
const CLEAN = [P0, P1, `${P2} ${REWRITE}`];
const BAD = `${COMPANY} has a strong engineering culture.`;
const NAMED = [P0, `${P1} ${BAD}`, P2];
const QUOTE = 'rewrite each one with no reference to the company or its people at all';

// Replies in turn (the last one repeats); every prompt is kept.
const stub = (replies, prompts = []) => async ({ prompt }) => {
  prompts.push(prompt);
  return { text: JSON.stringify({ letter: replies[Math.min(prompts.length, replies.length) - 1] }) };
};

async function run(t, replies, extra = {}) {
  const { writeCover } = await import('../../scripts/cover.mjs');
  const dataDir = mkdtempSync(join(tmpdir(), 'pack-cover-company-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const prompts = [];
  const res = await writeCover({ cv: CV, posting: POSTING, answers: {}, company: COMPANY, role: ROLE, presets: [], dataDir, date: '2026-12-07', headless: stub(replies, prompts), ...extra });
  return { res, prompts, dataDir };
}

test('companyOutsideSentences lists only the sentences naming the company outside a frame', () => {
  const letter = `I am applying for the ${ROLE} role at ${COMPANY}. I wrote SQL reports. ${BAD}`;
  assert.deepEqual(companyOutsideSentences(letter, COMPANY), [BAD]);
  assert.deepEqual(companyOutsideSentences(letter, ''), []);
  assert.deepEqual(companyOutsideSentences('Initrode Laboratories has a strong engineering culture.', COMPANY), []);
});

test('companyOutsideSentences matches the company in any case and with any whitespace, as the gate does', () => {
  const sources = { cv: CV, company: COMPANY, role: ROLE, posting: POSTING };
  for (const line of ['initrode labs has a strong engineering culture.', 'INITRODE LABS has a strong engineering culture.', 'Initrode   Labs has a strong engineering culture.', 'Initrode\tLabs has a strong engineering culture.']) {
    assert.deepEqual(companyOutsideSentences(`I am applying for the ${ROLE} role at initrode labs. ${line}`, COMPANY), [line], line);
  }
  assert.deepEqual(companyOutsideSentences('Dear INITRODE  LABS hiring team,', COMPANY), []);
  assert.deepEqual(companyOutsideSentences(BAD, '  Initrode   Labs '), [BAD]);
  assert.ok(check('initrode labs has a strong engineering culture.', sources).length > 0);
});

test('the repair prompt quotes the failing sentence and asks for no reference to the company; a clean repair is written', async (t) => {
  const { res, prompts } = await run(t, [NAMED, CLEAN]);
  assert.equal(prompts.length, 2, 'one writing call and one repair call');
  assert.ok(prompts[1].includes(QUOTE) && prompts[1].includes(JSON.stringify(BAD)), prompts[1]);
  assert.ok(res.ok && existsSync(res.path), JSON.stringify(res));
  const letter = readFileSync(res.path, 'utf8');
  assert.ok(letter.includes(REWRITE) && !letter.includes(BAD));
});

test('a repair that still names the company outside the frame is refused, never written', async (t) => {
  const { res, prompts, dataDir } = await run(t, [NAMED]);
  assert.equal(prompts.length, 2);
  assert.equal(res.ok, false);
  assert.equal(res.path, null);
  assert.ok(res.flags.some((f) => f.endsWith(`absent from cv.md: ${COMPANY}`)), JSON.stringify(res.flags));
  assert.ok(!existsSync(join(dataDir, 'covers')));
});

test('a non-company problem beside the company mention gets no quote line and is refused', async (t) => {
  const bad = [P0, `${P1.replace('Python', 'Kubernetes')} ${BAD}`, P2];
  const { res, prompts } = await run(t, [bad]);
  assert.equal(prompts.length, 2);
  assert.ok(!prompts[1].includes(QUOTE), 'the quote line is only for a company-only failure');
  assert.equal(res.ok, false);
  assert.match(res.flags.join('; '), /Kubernetes/);
});

test('[Company] and [Role] are filled from the args; [Hiring Manager] fails the letter', async (t) => {
  const slotted = [P0.replace(ROLE, '[Role]').replace(COMPANY, '[Company]'), P1, P2];
  const filled = await run(t, [slotted], { callsLeft: 1 });
  assert.ok(filled.res.ok, JSON.stringify(filled.res.flags));
  assert.ok(readFileSync(filled.res.path, 'utf8').startsWith(`I am applying for the ${ROLE} role at ${COMPANY}.`));
  assert.deepEqual(companyOutsideSentences(`I am applying for the ${ROLE} role at ${COMPANY}, where I want to build tools.`, COMPANY).length, 1, 'a clause after the name fails closed');

  const flagged = await run(t, [[P0, P1, `${P2} I hope to meet [Hiring Manager] soon.`]], { callsLeft: 1 });
  assert.equal(flagged.res.ok, false);
  assert.ok(flagged.res.flags.some((f) => f.includes('unfilled placeholder [Hiring Manager]')), JSON.stringify(flagged.res.flags));
});

test('work claims at the company left in the repair reply are refused', async (t) => {
  const sources = { cv: CV, company: COMPANY, role: ROLE, posting: POSTING };
  for (const line of [`I interned at ${COMPANY}. I received a return offer.`, `${COMPANY} hired me. He promoted me.`]) {
    assert.ok(check(line, sources).includes(COMPANY), line);
    const { res, prompts } = await run(t, [[P0, `${P1} ${line}`, P2]]);
    assert.ok(prompts[1].includes(QUOTE), `${line}: company-only failure gets the quote line`);
    assert.equal(res.ok, false, line);
    assert.ok(res.flags.some((f) => f.includes(COMPANY)), `${line}: ${JSON.stringify(res.flags)}`);
  }
});

test('"your team" work claims are flagged by the gate; honest "your team" lines stay clean', () => {
  const sources = { cv: 'Built a scheduler in Python.', company: COMPANY, role: ROLE };
  for (const line of [
    'I interned with your team. I received a return offer.',
    'I worked with your team on the scheduler.',
    'I was an intern on your team.',
    'Your team hired me last summer.',
    'Your team brought me on as an intern.',
    'Your team gave me a return offer.',
    'I received a return offer from your team.',
    'Your engineers mentored me last summer.',
  ]) assert.ok(check(line, sources).some((f) => /your|you/.test(f)), `${line}: ${JSON.stringify(check(line, sources))}`);
  for (const line of [
    'I would love to join your team.',
    'I want to help your team ship a scheduler.',
    "Your team's work on Python caught my eye.",
    `I am applying for the ${ROLE} role at ${COMPANY}.`,
  ]) assert.deepEqual(check(line, sources), [], line);
});

test('a "your team" rewrite in the repair reply that claims work there is refused and nothing is written', async (t) => {
  for (const line of ['I interned with your team. I received a return offer.', 'Your team hired me last summer.']) {
    const { res, prompts, dataDir } = await run(t, [NAMED, [P0, `${P1} ${line}`, P2]]);
    assert.equal(prompts.length, 2, line);
    assert.ok(prompts[1].includes(QUOTE), `${line}: the repair call got the quote line`);
    assert.equal(res.ok, false, line);
    assert.equal(res.path, null, line);
    assert.ok(res.flags.some((f) => /your team/i.test(f)), `${line}: ${JSON.stringify(res.flags)}`);
    assert.ok(!existsSync(join(dataDir, 'covers')), line);
  }
});

// A review found "your team" rewrites that claim work at the employer in ways no gate rule catches, so a company-only
// repair whose new sentences refer to the employer at all is refused in code.
const LAUNDERED = [
  'I interned with your org last summer.',
  'I worked with you all last summer.',
  'My time on your team taught me a lot.',
  'I am returning to your team.',
  'I was hired by your team.',
  'I was mentored by your engineers.',
  'Your team extended me a return offer.',
  'Your team taught me SQL.',
  'I accepted your return offer.',
  'Your team and I shipped the scheduler.',
  'I am part of your team.',
  'I interned there last summer.',
  'I interned at the company last summer.',
  'They hired me last summer.',
  'I interned here last summer.',
  'I interned at this company last summer.',
  'The hiring team brought me back.',
  'I interned with the engineering team last summer.',
  'I interned at the organisation.',
  "Y'all hired me.",
  'Y\u2019all hired me.',
  'My time with u taught me a lot.',
  'I spent a summer in Labs.',
];
// The flag quotes the sentence after curly quotes are made straight.
const quotedAs = (line) => JSON.stringify(line.replace(/\u2019/g, "'"));

test('a company-only repair whose new sentence refers to the employer is refused and nothing is written', async (t) => {
  for (const line of LAUNDERED) {
    const { res, prompts, dataDir } = await run(t, [NAMED, [P0, P1, `${P2} ${line}`]]);
    assert.equal(prompts.length, 2, line);
    assert.ok(prompts[1].includes(QUOTE), `${line}: the repair call got the quote line`);
    assert.equal(res.ok, false, line);
    assert.equal(res.path, null, line);
    assert.ok(res.flags.some((f) => f.startsWith('cover repair:') && f.includes(quotedAs(line))), `${line}: ${JSON.stringify(res.flags)}`);
    assert.ok(!existsSync(join(dataDir, 'covers')), line);
  }
});

// A kept sentence moved out of its draft order is new and checked; here the moved "Thank you" refers to the employer.
// A rewrite whose words are not in the CV or the draft's passing sentences is refused too.
test('a moved draft sentence or an out-of-CV rewrite in a company-only repair is refused and nothing is written', async (t) => {
  const moved = [P0, `Thank you for reading. ${P1}`, `${filler(70)}.`];
  const cases = [
    { reply: moved, line: 'Thank you for reading.', why: 'refers to the employer' },
    { reply: [P0, P1, `${P2} I interned last summer.`], line: 'I interned last summer.', why: 'absent from the CV (interned, last, summer)' },
    { reply: [P0, P1, `${P2} I built a scheduler in Rust.`], line: 'I built a scheduler in Rust.', why: 'absent from the CV (rust)' },
  ];
  for (const { reply, line, why } of cases) {
    const { res, dataDir } = await run(t, [NAMED, reply]);
    assert.equal(res.ok, false, line);
    assert.equal(res.path, null, line);
    assert.ok(res.flags.some((f) => f.startsWith('cover repair:') && f.includes(why) && f.includes(JSON.stringify(line))), `${line}: ${JSON.stringify(res.flags)}`);
    assert.ok(!existsSync(join(dataDir, 'covers')), line);
  }
});

test('repairEmployerProblems: each listed employer reference is refused; the honest rewrite in CV words passes', () => {
  const sources = { cv: CV };
  const draft = `${P1} ${BAD}`;
  for (const line of LAUNDERED) {
    const flags = repairEmployerProblems(draft, `${P1} ${line}`, COMPANY, sources);
    assert.equal(flags.length, 1, `${line}: ${JSON.stringify(flags)}`);
    assert.ok(flags[0].includes('still refers to the employer') && flags[0].includes(quotedAs(line)), flags[0]);
  }
  assert.deepEqual(repairEmployerProblems(draft, `${P1} ${REWRITE}`, COMPANY, sources), []);
  assert.match(repairEmployerProblems(draft, `${P1} ${REWRITE}`, COMPANY, {}).join(' '), /absent from the CV \(scheduler\)/, 'no CV, only the draft vocabulary');
});

test('the repair prompt asks for no "you", "your", "there" or "the company" and keeps the no-work line', async (t) => {
  const { prompts } = await run(t, [NAMED, CLEAN]);
  for (const part of ['no "you" or "your"', 'no "there", "the company" or "the team"', 'or delete it', 'claim no work for or with them']) assert.ok(prompts[1].includes(part), part);
});

test('compliments, comparisons and an interview invitation are not work claims', () => {
  const sources = { cv: CV, company: COMPANY, role: ROLE, posting: POSTING };
  for (const line of [
    'You offered me an interview.',
    'I built a scheduler similar to your product.',
    'I built Python tools like the ones your team ships.',
    'I received an interview invitation from your team.',
    REWRITE,
  ]) assert.deepEqual(check(line, sources), [], line);
  assert.ok(check('You offered me an internship last summer.', sources).length > 0, 'an offered internship still flags');
});

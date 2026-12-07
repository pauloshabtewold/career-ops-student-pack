// scripts/cover.mjs writeCover: when the fact gate's only hard problem is the target company named outside the allowed
// frames, the repair call gets the failing sentences quoted and is asked for "your team". The code never edits or drops a
// sentence: a clean repair is written, a repair still naming the company is refused. [Company] and [Role] placeholders
// are filled from the args; any other bracket fails the letter. The headless call is a fake; fake person and company.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, companyOutsideSentences } from '../../lib/fact-gate.mjs';

const CV = '# Jordan Testwell\n\n## Experience\n### Example Robotics\n- Built a Python scheduling tool for the robotics lab\n- Wrote SQL reports for 3 lab teams\n\n## Skills\nPython, SQL\n';
const COMPANY = 'Initrode Labs';
const ROLE = 'Software Engineering Intern';
const POSTING = `${COMPANY} is hiring a ${ROLE} to build Python tools with SQL.`;
const filler = (n) => Array.from({ length: n }, () => 'work').join(' ');
const P0 = `I am applying for the ${ROLE} role at ${COMPANY}, where I want to build tools. ${filler(60)}.`;
const P1 = `I built a Python scheduling tool for the robotics lab and wrote SQL reports for 3 lab teams. ${filler(55)}.`;
const P2 = `Thank you for reading. ${filler(70)}.`;
const CLEAN = [P0, P1, `${P2} I would be glad to help your team.`];
const BAD = `${COMPANY} has a strong engineering culture.`;
const NAMED = [P0, `${P1} ${BAD}`, P2];
const QUOTE = 'rewrite each one with "your team"';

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

test('companyOutsideSentences lists only the sentences naming the company outside a frame, exact and case-sensitive', () => {
  const letter = `I am applying for the ${ROLE} role at ${COMPANY}. I wrote SQL reports. ${BAD}`;
  assert.deepEqual(companyOutsideSentences(letter, COMPANY), [BAD]);
  assert.deepEqual(companyOutsideSentences('initrode labs has a strong engineering culture.', COMPANY), []);
  assert.deepEqual(companyOutsideSentences(letter, ''), []);
});

test('the repair prompt quotes the failing sentence and asks for "your team"; a clean repair is written', async (t) => {
  const { res, prompts } = await run(t, [NAMED, CLEAN]);
  assert.equal(prompts.length, 2, 'one writing call and one repair call');
  assert.ok(prompts[1].includes(QUOTE) && prompts[1].includes(JSON.stringify(BAD)), prompts[1]);
  assert.ok(res.ok && existsSync(res.path), JSON.stringify(res));
  const letter = readFileSync(res.path, 'utf8');
  assert.ok(letter.includes('help your team') && !letter.includes(BAD));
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
  assert.ok(readFileSync(filled.res.path, 'utf8').startsWith(`I am applying for the ${ROLE} role at ${COMPANY},`));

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

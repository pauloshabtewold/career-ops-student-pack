// scripts/cover.mjs writeCover: the body-only letter (three paragraphs, 200 to 250 words) in the tone of the student's
// base letter for their field, checked with the shared locked facts, the fact gate and clean-text; one repair call at
// most. The headless call is a fake (no agent runs); fake person and companies only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const CV = '# Jordan Testwell\n\n## Experience\n### Example Robotics\n- Built a Python scheduling tool for the robotics lab\n- Wrote SQL reports for 3 lab teams\n\n## Skills\nPython, SQL\n';
const POSTING = 'Example Robotics is hiring a Software Engineering Intern to build Python tools with SQL.';
const filler = (n) => Array.from({ length: n }, () => 'work').join(' ');
const LETTER = [
  `I am applying for the Software Engineering Intern role at Example Robotics, where I want to build tools \u2014 the \u201cfast\u201d kind. ${filler(60)}.`,
  `I built a Python scheduling tool for the robotics lab and wrote SQL reports for 3 lab teams. ${filler(55)}.`,
  `Thank you for reading. ${filler(70)}.`,
];
const reply = (paragraphs) => JSON.stringify({ letter: paragraphs });

// M-002-S4-osdr (body-only letter in the base letter's tone)
test('M-002-S4-osdr cover.mjs writes a three-paragraph body-only letter that passes the locked facts, the fact gate and clean-text', async () => {
  const { familyFor, writeCover } = await import('../../scripts/cover.mjs');
  assert.equal(familyFor(['software-cs']), 'software-cs');
  assert.equal(familyFor(['no-such-preset']), 'general');
  const dataDir = mkdtempSync(join(tmpdir(), 'pack-cover-'));
  try {
    const calls = [];
    const headless = async (opts) => (calls.push(opts), { text: reply(LETTER), usage: null, model: 'sonnet' });
    const res = await writeCover({ cv: CV, posting: POSTING, answers: {}, company: 'Example Robotics', role: 'Software Engineering Intern', presets: ['software-cs'], signature: 'Jordan Testwell', dataDir, date: '2026-11-03', headless });
    assert.equal(calls.length, 1, 'one writing call when the letter passes');
    assert.match(calls[0].prompt, /exactly 3 paragraphs, 200 to 250 words/);
    assert.match(calls[0].prompt, /BASE LETTER/);
    assert.ok(res.ok && existsSync(res.path), JSON.stringify(res));
    const letter = readFileSync(res.path, 'utf8');
    assert.equal(letter.trim().split('\n\n').length, 3);
    assert.ok(!/^Dear|Jordan Testwell\s*$/.test(letter.trim()), 'body only: no greeting or signature');
    assert.ok(letter.includes('Example Robotics') && letter.includes('Software Engineering Intern'));
    assert.ok(!/[\u2014\u2013\u2018\u2019\u201c\u201d]/.test(letter), 'clean-text removed curly quotes and long dashes');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a letter naming a fact the cv lacks gets one repair call, then is flagged, never written', async () => {
  const { writeCover } = await import('../../scripts/cover.mjs');
  const dataDir = mkdtempSync(join(tmpdir(), 'pack-cover-'));
  try {
    const bad = [LETTER[0], `I led a Kubernetes migration for 40 teams. ${filler(55)}.`, LETTER[2]];
    const calls = [];
    const headless = async (opts) => (calls.push(opts), { text: reply(bad) });
    const res = await writeCover({ cv: CV, posting: POSTING, answers: {}, company: 'Example Robotics', role: 'Software Engineering Intern', presets: [], dataDir, date: '2026-11-03', headless });
    assert.equal(calls.length, 2, 'the writing call and one repair');
    assert.match(calls[1].prompt, /PARTS TO FIX/);
    assert.equal(res.ok, false);
    assert.match(res.flags.join('; '), /Kubernetes|40|led/);
    assert.ok(!existsSync(join(dataDir, 'covers')) || readdirSync(join(dataDir, 'covers')).length === 0);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a draft from the job\'s writing call is checked and written with no call; a short form limit gets two paragraphs', async () => {
  const { writeCover } = await import('../../scripts/cover.mjs');
  const dataDir = mkdtempSync(join(tmpdir(), 'pack-cover-'));
  try {
    const headless = async () => assert.fail('no call for a passing draft');
    const two = [`I want the Software Engineering Intern role at Example Robotics because I built a Python scheduling tool for the robotics lab. ${filler(50)}.`, `Thank you. ${filler(60)}.`];
    const res = await writeCover({ cv: CV, posting: POSTING, answers: {}, company: 'Example Robotics', role: 'Software Engineering Intern', dataDir, date: '2026-11-03', headless, draft: two, callsLeft: 0, limit: { words: 140 } });
    assert.ok(res.ok, JSON.stringify(res));
    assert.equal(res.calls, 0);
    const failing = await writeCover({ cv: CV, posting: POSTING, answers: {}, company: 'Example Robotics', role: 'Software Engineering Intern', dataDir, date: '2026-11-03', headless, draft: LETTER, callsLeft: 0, limit: { words: 140 } });
    assert.equal(failing.ok, false, 'three paragraphs over a 140-word limit fail and no call is left');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('every preset has its own base letter, body only, three paragraphs; the student copy counts as shown only once it is printed', async () => {
  const { ensureBaseLetter, familyFor, markBaseShown } = await import('../../scripts/cover.mjs');
  const presets = readdirSync(join(PACK_ROOT, 'presets')).filter((f) => f.endsWith('.yml') && f !== 'OWNERS.yml').map((f) => f.slice(0, -4));
  assert.equal(presets.length, 13);
  const bodies = new Set();
  for (const p of presets) {
    assert.equal(familyFor([p]), p, `${p} has its own base letter`);
    const body = readFileSync(join(PACK_ROOT, 'templates', 'cover', `${p}.md`), 'utf8').replace(/<!--[\s\S]*?-->\s*/, '').trim();
    assert.equal(body.split(/\n\n/).length, 3, `${p}: three paragraphs`);
    assert.ok(!/^Dear|\{signature\}/.test(body), `${p}: body only`);
    bodies.add(body);
  }
  assert.equal(bodies.size, presets.length, 'no two presets share a letter');
  assert.notEqual(familyFor(['engineering-mech-elec']), familyFor(['software-cs']));
  const dataDir = mkdtempSync(join(tmpdir(), 'pack-cover-base-'));
  try {
    const first = ensureBaseLetter({ dataDir, presets: ['nursing'], cv: CV, today: '2026-12-03' });
    assert.equal(first.shownNow, true);
    assert.match(first.text, /I built a Python scheduling tool for the robotics lab/);
    assert.match(first.text, /\[Company\]/);
    assert.equal(ensureBaseLetter({ dataDir, presets: ['nursing'], cv: CV }).shownNow, true, 'not printed yet (an unattended run), so still to show');
    markBaseShown(dataDir, '2026-12-03');
    assert.equal(ensureBaseLetter({ dataDir, presets: ['nursing'], cv: CV }).shownNow, false, 'shown once');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

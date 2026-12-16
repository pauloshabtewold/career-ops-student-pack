// scripts/session-fill.mjs letter: a cover slot with no letter gets one through a stubbed writeCover (the same arguments
// fill-plan passes), rendered to PDF (a stubbed renderLetter; the real one needs a browser) and copied into the package
// folder as First_Last_cover_letter.pdf, or pasted into a cover text box; a held letter keeps the label in plan.unknown
// with its reason. Fake data only.
//
// Run:  node --test tests/scripts/session-fill-letter.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { save as saveJd } from '../../lib/jd-store.mjs';
import { BATCH, PLAN, URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const LETTER = 'Dear hiring team at Example Robotics,\n\nI am applying for the Software Engineering Intern role.\n\nJordan Testwell';
const withCoverUpload = (dir) => {
  const p = PLAN(dir);
  return { ...p, fields: [...p.fields, { selector: '#cover_letter', label: 'Cover Letter', type: 'file', slot: 'cover', required: false }] };
};
const withCoverBox = (limit) => (dir) => {
  const p = PLAN(dir);
  return { ...p, fields: [...p.fields, { selector: '#cover_text', label: 'Cover letter', type: 'textarea', maxlength: limit }] };
};
const stubCover = (calls, text = LETTER, extra = {}) => async (opts) => {
  calls.push(opts);
  mkdirSync(join(opts.dataDir, 'covers'), { recursive: true });
  const path = join(opts.dataDir, 'covers', 'example-robotics.txt');
  writeFileSync(path, text);
  return { path, ...extra };
};
// The letter PDF stand-in: records the call and writes '%PDF-1.4' plus the letter text at pdf, or returns opts.render.
const stubRender = (renders, result = null) => async (opts) => {
  renders.push(opts);
  if (result) return result;
  writeFileSync(opts.pdf, `%PDF-1.4\n${readFileSync(opts.letter, 'utf8')}`);
  return { code: 0, pdf: opts.pdf, error: null };
};
const deps = (calls, opts = {}) => ({ writeCover: stubCover(calls, opts.text, opts.extra), renderLetter: stubRender(opts.renders ?? [], opts.render), usageCapStatus: async () => ({ calls: opts.used ?? 0, stop: false, cap: { callsPerDay: 10 } }), ensureBaseLetter: () => ({ text: 'base' }), runReview: async () => ({ verdict: 'CLEAN', reply: 'VERDICT: CLEAN', flagged: [] }) });
const letter = ['letter', '--batch-id', BATCH, '--item', '1', '--today', '2026-12-07'];

// M-002-S19
test('M-002-S19 normal: an optional cover upload with no letter gets First_Last_cover_letter.pdf (rendered from the letter text) in the package folder, set as the upload, and plan.session is marked', async () => {
  const r = sessionRoot({ plan: withCoverUpload });
  try {
    saveJd(r.dataDir, URL, 'Example Robotics builds warehouse robots and hires interns.');
    const calls = [];
    const renders = [];
    assert.equal(await r.run(letter, deps(calls, { renders })), 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].company, 'Example Robotics');
    assert.equal(calls[0].callsLeft, 2);
    assert.deepEqual(calls[0].limit, {});
    assert.equal(renders.length, 1, 'the letter text file is rendered once');
    assert.equal(basename(renders[0].letter), 'example-robotics.txt');
    const plan = r.read();
    const dest = join(r.work, 'Jordan_Testwell_cover_letter.pdf');
    assert.equal(plan.cover, dest);
    assert.equal(readFileSync(dest, 'utf8'), `%PDF-1.4\n${LETTER}`, 'the upload is the PDF of the same letter text');
    assert.ok(!existsSync(join(r.work, 'Jordan_Testwell_cover_letter.txt')), 'no plain-text letter is put up for upload');
    assert.equal(plan.letter, LETTER);
    assert.deepEqual(plan.uploads.find((u) => u.selector === '#cover_letter'), { selector: '#cover_letter', path: dest });
    assert.equal(plan.fields.find((f) => f.selector === '#cover_letter').value, dest);
    assert.deepEqual(plan.session.fields, ['First Name', 'Cover Letter']);
    assert.equal('commit' in plan.session, false);
    assert.ok(!JSON.stringify(plan.session).includes('Dear hiring team'));
    assert.ok(!r.lines.some((l) => l.includes('Dear hiring team')), 'the letter is never printed');
    assert.ok(existsSync(`${r.planFile}.bak-session`));
  } finally {
    r.cleanup();
  }
});

// M-002-S20
test('M-002-S20 normal: a cover text box gets the letter as its value with letter true, sized by the box limit', async () => {
  const r = sessionRoot({ plan: withCoverBox(1500) });
  try {
    saveJd(r.dataDir, URL, 'Example Robotics builds warehouse robots.');
    const calls = [];
    assert.equal(await r.run(letter, deps(calls)), 0);
    assert.deepEqual(calls[0].limit, { words: null, chars: 1500 });
    const field = r.read().fields.find((f) => f.selector === '#cover_text');
    assert.equal(field.value, LETTER);
    assert.equal(field.letter, true);
    assert.equal(r.read().letter, LETTER);
  } finally {
    r.cleanup();
  }
});

// M-002-S22
test('M-002-S22 edge: no cover slot, or a slot that already holds the letter, writes nothing and makes no call', async () => {
  const r = sessionRoot();
  try {
    const calls = [];
    const before = r.text();
    assert.equal(await r.run(letter, deps(calls)), 0);
    assert.ok(r.lines.includes('session-fill: item 1: no cover letter slot'));
    assert.equal(r.text(), before);
    assert.equal(calls.length, 0);
  } finally {
    r.cleanup();
  }
  const filled = sessionRoot({ plan: (dir) => ({ ...withCoverBox(0)(dir), fields: withCoverBox(0)(dir).fields.map((f) => (f.selector === '#cover_text' ? { ...f, value: LETTER } : f)) }) });
  try {
    const calls = [];
    const before = filled.text();
    assert.equal(await filled.run(letter, deps(calls)), 0);
    assert.equal(filled.text(), before);
    assert.equal(calls.length, 0);
  } finally {
    filled.cleanup();
  }
});

// M-002-S23
test('M-002-S23 error: no posting text, a usage cap, a flagged letter and a letter over the box limit each hold with exit 4 and the label in unknown', async () => {
  const cases = [
    ['no posting text for the letter', withCoverUpload, {}, false],
    ['usage cap: 1 call(s) left today', withCoverUpload, { used: 9 }, true],
    ['letter names a fact cv.md does not back', withCoverUpload, { extra: { flags: ['letter names a fact cv.md does not back'] } }, true],
    ['letter longer than the box limit of 40 characters', withCoverBox(40), {}, true],
  ];
  for (const [reason, plan, opts, posting] of cases) {
    const r = sessionRoot({ plan });
    try {
      if (posting) saveJd(r.dataDir, URL, 'Example Robotics builds warehouse robots.');
      assert.equal(await r.run(letter, deps([], opts)), 4, reason);
      const after = r.read();
      const label = plan === withCoverUpload ? 'Cover Letter' : 'Cover letter';
      assert.ok(after.unknown.includes(label), reason);
      assert.ok(after.notes.includes(`cover letter not written: ${reason}`), after.notes.join('\n'));
      assert.ok(r.lines.includes(`session-fill: held: item 1 (Example Robotics | Software Engineering Intern): cover letter not written: ${reason}`), r.lines.join('\n'));
      assert.equal(after.cover, undefined);
      assert.ok(!existsSync(join(r.work, 'Jordan_Testwell_cover_letter.txt')));
      assert.ok(!existsSync(join(r.work, 'Jordan_Testwell_cover_letter.pdf')));
      assert.equal(basename(r.planFile), '1.json');
    } finally {
      r.cleanup();
    }
  }
});

test('a letter whose PDF cannot be rendered is held, and a busy browser slot holds it too; no letter of any kind is set as the upload', async () => {
  const cases = [
    ['cover letter PDF not rendered: generate-pdf failed', { code: 1, pdf: null, error: 'generate-pdf failed' }],
    ['waiting for a browser slot to render the letter PDF; run session-fill letter again', { code: 4, pdf: null, error: 'waiting for a browser slot' }],
  ];
  for (const [reason, render] of cases) {
    const r = sessionRoot({ plan: withCoverUpload });
    try {
      saveJd(r.dataDir, URL, 'Example Robotics builds warehouse robots.');
      assert.equal(await r.run(letter, deps([], { render })), 4, reason);
      const after = r.read();
      assert.ok(after.unknown.includes('Cover Letter'), reason);
      assert.ok(after.notes.includes(`cover letter not written: ${reason}`), after.notes.join('\n'));
      assert.equal(after.cover, undefined);
      assert.ok(!(after.uploads ?? []).some((u) => u.selector === '#cover_letter'));
      assert.ok(!existsSync(join(r.work, 'Jordan_Testwell_cover_letter.txt')) && !existsSync(join(r.work, 'Jordan_Testwell_cover_letter.pdf')));
    } finally {
      r.cleanup();
    }
  }
});

test('a plain-text letter left in the cover upload by an older plan does not count as the letter in place: the PDF replaces it', async () => {
  const r = sessionRoot({ plan: (dir) => {
    const p = withCoverUpload(dir);
    const old = join(dir, 'Jordan_Testwell_cover_letter.txt');
    writeFileSync(old, LETTER);
    return { ...p, cover: old, uploads: [...(p.uploads ?? []), { selector: '#cover_letter', path: old }], fields: p.fields.map((f) => (f.selector === '#cover_letter' ? { ...f, value: old } : f)) };
  } });
  try {
    saveJd(r.dataDir, URL, 'Example Robotics builds warehouse robots.');
    const calls = [];
    assert.equal(await r.run(letter, deps(calls)), 0);
    assert.equal(calls.length, 1);
    const plan = r.read();
    assert.equal(basename(plan.cover), 'Jordan_Testwell_cover_letter.pdf');
    assert.deepEqual(plan.uploads.filter((u) => u.selector === '#cover_letter').map((u) => basename(u.path)), ['Jordan_Testwell_cover_letter.pdf']);
  } finally {
    r.cleanup();
  }
});

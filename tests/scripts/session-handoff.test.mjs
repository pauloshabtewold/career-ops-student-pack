// The plan.session handoff to the submit flow: every session-fill write that changes a value (answer, letter, resume)
// sets changed, at and the ordered union of field labels with no values and drops an earlier session.commit; a no-op
// leaves the plan byte-identical, commit included. resume copies the upload to First_Last_resume.pdf. Fake data only.
//
// Run:  node --test tests/scripts/session-handoff.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { save as saveJd } from '../../lib/jd-store.mjs';
import { BATCH, PLAN, URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';
import { fakeLetterPdf } from '../helpers/tailor-stubs.mjs';

const item = ['--batch-id', BATCH, '--item', '1'];
const withCover = (dir) => {
  const p = PLAN(dir);
  return { ...p, fields: [...p.fields, { selector: '#cover_letter', label: 'Cover Letter', type: 'file', slot: 'cover' }] };
};
const coverDeps = {
  renderLetter: fakeLetterPdf,
  usageCapStatus: async () => ({ calls: 0, stop: false, cap: { callsPerDay: 10 } }),
  ensureBaseLetter: () => ({ text: 'base' }),
  runReview: async () => ({ verdict: 'CLEAN', reply: 'VERDICT: CLEAN', flagged: [] }),
  writeCover: async (opts) => {
    mkdirSync(join(opts.dataDir, 'covers'), { recursive: true });
    writeFileSync(join(opts.dataDir, 'covers', 'c.txt'), 'Dear team,\n\nA letter.\n\nJordan Testwell');
    return join(opts.dataDir, 'covers', 'c.txt');
  },
};

// M-002-S25
test('M-002-S25 normal: answer, letter and resume each mark plan.session with the ordered label union and no values, and drop session.commit', async () => {
  const r = sessionRoot({ plan: withCover });
  try {
    saveJd(r.dataDir, URL, 'Example Robotics builds robots.');
    assert.equal(await r.run(['answer', ...item, '--field', '#question_1', '--value', 'Yes', '--source', 'saved:work_authorization']), 0);
    assert.equal('commit' in r.read().session, false);
    assert.equal(await r.run(['letter', ...item, '--today', '2026-12-07'], coverDeps), 0);
    assert.equal(await r.run(['resume', ...item]), 0);
    const { session } = r.read();
    assert.deepEqual(session.fields, ['First Name', 'Are you authorized to work in the US?', 'Cover Letter', 'Resume']);
    assert.equal(session.changed, true);
    assert.equal(session.at, '2026-12-07T12:00:02.000Z');
    assert.ok(!/Dear team|Jordan_Testwell|Yes"/.test(JSON.stringify(session)), JSON.stringify(session));
  } finally {
    r.cleanup();
  }
});

// M-002-S29
test('M-002-S29 normal: resume copies the upload to First_Last_resume.pdf, keeps the original and points upload, field and plan.resume at the copy', async () => {
  const r = sessionRoot();
  try {
    assert.equal(await r.run(['resume', ...item]), 0);
    const plan = r.read();
    const dest = join(r.work, 'Jordan_Testwell_resume.pdf');
    assert.ok(existsSync(dest));
    assert.ok(existsSync(join(r.work, 'resume.pdf')), 'the original stays');
    assert.equal(plan.resume, dest);
    assert.equal(plan.uploads[0].path, dest);
    assert.equal(plan.fields.find((f) => f.slot === 'resume').value, dest);
    const once = r.text();
    assert.equal(await r.run(['resume', ...item]), 0);
    assert.equal(r.text(), once, 'already named: nothing written');
  } finally {
    r.cleanup();
  }
});

// M-002-S31
test('M-002-S31 error: a missing resume file exits 3 and no-op calls leave the plan byte-identical, session.commit included', async () => {
  const r = sessionRoot();
  try {
    rmSync(join(r.work, 'resume.pdf'));
    const before = r.text();
    assert.equal(await r.run(['resume', ...item]), 3);
    assert.ok(r.lines.at(-1).endsWith('the resume file resume.pdf is missing'), r.lines.at(-1));
    assert.equal(r.text(), before);
    assert.equal(await r.run(['letter', ...item, '--today', '2026-12-07'], coverDeps), 0, 'no cover slot');
    assert.equal(r.text(), before);
    assert.deepEqual(JSON.parse(readFileSync(r.planFile, 'utf8')).session.commit, { approvedAt: '2026-12-06T11:00:00.000Z' });
    assert.equal(existsSync(`${r.planFile}.bak-session`), false);
  } finally {
    r.cleanup();
  }
});

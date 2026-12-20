// session-fill upload-hook prints the resume upload hook of an application dialog tagged for one item, and --remove the
// script that undoes it. A confirmed resume choice (its file name as the answer) stays with this application: it is never
// saved to config/profile.yml as the answer to a question. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { uploadHookScript, uploadRemoveScript, uploadTag } from '../../lib/upload-hook.mjs';
import { BATCH, PROFILE, sessionRoot } from '../helpers/session-fill-fixture.mjs';

test('session-fill upload-hook prints the hook tagged for the item, and --remove the script that undoes it', async (t) => {
  const s = sessionRoot();
  t.after(s.cleanup);
  assert.equal(await s.run(['upload-hook', '--batch-id', BATCH, '--item', '1']), 0);
  assert.equal(await s.run(['upload-hook', '--remove']), 0);
  assert.deepEqual(s.lines, [uploadHookScript(uploadTag(BATCH, 1)), uploadRemoveScript()]);
  assert.match(s.lines[0], new RegExp(`"${BATCH}#1"`));
  assert.equal(await s.run(['upload-hook', '--batch-id', BATCH, '--item', '9']), 1, 'an item with no plan gets no hook');
  await assert.rejects(s.run(['upload-hook']), /upload-hook needs --batch-id ID --item N, or --remove/);
});

test('session-fill answer: the resume the student confirmed is for this application only, by radio or by file', async (t) => {
  const s = sessionRoot();
  t.after(s.cleanup);
  for (const [field, kind] of [['#r-new', 'radio'], ['input[type=file][data-co-parked]', 'file']]) {
    assert.equal(await s.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', field, '--label', 'resume.pdf', '--kind', kind, '--value', 'resume.pdf', '--source', 'user']), 0, s.lines.join('\n'));
    const added = s.read().fields.find((f) => f.selector === field);
    assert.deepEqual([added.value, added.source, added.type], ['resume.pdf', 'user', kind]);
  }
  assert.equal(readFileSync(join(s.root, 'config', 'profile.yml'), 'utf8'), PROFILE, 'nothing is saved for later forms');
  assert.equal(s.lines.filter((l) => /this application only/.test(l)).length, 2);
  await s.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#q', '--label', 'Favorite editor?', '--value', 'vim', '--source', 'user']);
  assert.match(readFileSync(join(s.root, 'config', 'profile.yml'), 'utf8'), /vim/, 'any other stable answer is still saved');
});

test('session-fill upload-hook: a new upload drops the earlier confirmation of the resume and nothing else', async (t) => {
  const s = sessionRoot();
  t.after(s.cleanup);
  const before = s.read().fields;
  assert.equal(await s.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#r-new', '--label', 'resume.pdf', '--kind', 'radio', '--value', 'resume.pdf', '--source', 'user']), 0);
  assert.equal(s.read().fields.length, before.length + 1);
  assert.equal(await s.run(['upload-hook', '--batch-id', BATCH, '--item', '1']), 0);
  assert.deepEqual(s.read().fields, before);
  const text = s.text();
  assert.equal(await s.run(['upload-hook', '--batch-id', BATCH, '--item', '1']), 0);
  assert.equal(s.text(), text, 'with nothing confirmed the plan file is not written');
});

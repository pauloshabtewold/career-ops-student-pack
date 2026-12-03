// A batch page with nothing left to approve (its only job hit a CAPTCHA before approval) never asks for "approve all":
// the footer points at the finish-yourself list, list says "nothing to approve", and approve logs nothing. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../../scripts/batch.mjs';
import { addFinishYourself, approvable, readBatch, renderBatch, writeBatches } from '../../lib/batch-file.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const link = (n) => `https://boards.greenhouse.io/examplerobotics/jobs/${7000 + n}`;
const item = (n) => ({ company: `Example Co ${n}`, role: 'Data Intern', score: 4.0, preview: 'Fake.', link: link(n) });

test('an emptied batch page has no approve prompt, list says nothing to approve, approve logs nothing', async () => {
  const r = makeRoot();
  try {
    const [id] = writeBatches(r.data, { date: '2026-12-03', kind: 'apply', items: [item(1)] });
    addFinishYourself(r.data, id, { company: 'Example Co 1', role: 'Data Intern', link: link(1), reason: 'CAPTCHA' });
    const batch = readBatch(r.data, id);
    assert.deepEqual(approvable(batch), []);
    const page = renderBatch(batch);
    assert.doesNotMatch(page, /approve all/);
    assert.match(page, /Next: nothing to approve in this batch/);
    assert.match(page, /Type: done, check again/);
    const lines = [];
    await main(['list', '--root', r.root, '--data-dir', r.data], { say: (l) => lines.push(l) });
    assert.match(lines.join('\n'), new RegExp(`${id}: 0 item\\(s\\), nothing to approve`));
    const said = [];
    const runner = () => assert.fail('budget.mjs must not be called for an empty batch');
    assert.equal(await main(['approve', id, 'approve all', '--root', r.root, '--data-dir', r.data], { say: (l) => said.push(l), runner }), 0);
    assert.match(said.join('\n'), /has nothing to approve; nothing was logged/);
    assert.equal(readBatch(r.data, id).approved, null);
  } finally {
    r.cleanup();
  }
});

test('a page with an item to approve keeps its approve prompt', () => {
  const r = makeRoot();
  try {
    const [id] = writeBatches(r.data, { date: '2026-12-03', kind: 'apply', items: [item(1), item(2)] });
    addFinishYourself(r.data, id, { company: 'Example Co 1', role: 'Data Intern', link: link(1), reason: 'CAPTCHA' });
    assert.match(renderBatch(readBatch(r.data, id)), /Type: approve all, or all except 3, 7/);
  } finally {
    r.cleanup();
  }
});

// A batch page with nothing left open (its only job hit a CAPTCHA) never asks for "approve all" or a fill: the footer
// points at the finish-yourself list, list says "nothing to fill", and approve logs nothing (an application batch is never
// approved, M-004). Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../../scripts/batch.mjs';
import { addFinishYourself, approvable, readBatch, renderBatch, writeBatches } from '../../lib/batch-file.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const link = (n) => `https://boards.greenhouse.io/examplerobotics/jobs/${7000 + n}`;
const item = (n) => ({ company: `Example Co ${n}`, role: 'Data Intern', score: 4.0, preview: 'Fake.', link: link(n) });

test('an emptied batch page has no approve prompt, list says nothing to fill, approve logs nothing', async () => {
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
    // DIF-062: the CAPTCHA job keeps its number on the page, marked finish yourself, so list counts it and still has
    // nothing to fill.
    assert.match(page, /^1\. Example Co 1 \| Data Intern/m);
    assert.match(page, /finish yourself \(CAPTCHA\); never submitted for you/);
    assert.match(lines.join('\n'), new RegExp(`${id}: 1 item\\(s\\), nothing to fill`));
    const said = [];
    const runner = () => assert.fail('budget.mjs must not be called for an empty batch');
    assert.equal(await main(['approve', id, 'approve all', '--root', r.root, '--data-dir', r.data], { say: (l) => said.push(l), runner }), 3);
    assert.match(said.join('\n'), /applications need no batch approval[^\n]*nothing was logged/);
    assert.equal(readBatch(r.data, id).approved, null);
  } finally {
    r.cleanup();
  }
});

test('an application page with an item open shows the fill prompt, and an outreach page keeps its approve prompt', () => {
  const r = makeRoot();
  try {
    const [id] = writeBatches(r.data, { date: '2026-12-03', kind: 'apply', items: [item(1), item(2)] });
    addFinishYourself(r.data, id, { company: 'Example Co 1', role: 'Data Intern', link: link(1), reason: 'CAPTCHA' });
    const page = renderBatch(readBatch(r.data, id));
    assert.match(page, /Type: fill my applications/);
    assert.doesNotMatch(page, /approve all/);
    const [out] = writeBatches(r.data, { date: '2026-12-03', kind: 'outreach', items: [item(3)] });
    assert.match(renderBatch(readBatch(r.data, out)), /Type: send all, or all except 3, 7/);
  } finally {
    r.cleanup();
  }
});

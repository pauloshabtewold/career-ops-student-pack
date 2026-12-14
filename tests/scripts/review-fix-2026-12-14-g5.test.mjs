// Seventh review fixes, group g5 (2026-12-14), pack side. AP-4 / AI-1: apply-gate.mjs drop ends any unsubmitted
// application, not only a blocked one, so a closed posting leaves the fill list. AP-5: record refuses a dropped item and
// the rank line does not count it as waiting. AP-3: apply-gate.mjs finish moves a CAPTCHA-stopped item to finish these
// yourself. Fake companies and links only; temp roots, no network, no browser, no model call.
//
// Run:  node --test tests/scripts/review-fix-2026-12-14-g5.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serializeTsv } from '../../lib/tsv.mjs';
import { readBatch, writeBatches } from '../../lib/batch-file.mjs';
import { readActionLog } from '../../lib/action-log.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { main as gateMain } from '../../scripts/apply-gate.mjs';
import { main as batchMain } from '../../scripts/batch.mjs';
import { droppedLinks, linkKey, unsubmittedApply, waitingLinks } from '../../scripts/autopilot.mjs';

const TODAY = '2026-12-14';
const HEADER = ['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'];
const LINK = (n) => `https://boards.greenhouse.io/examplerobotics/jobs/${9700 + n}`;
const ENV = { ...process.env, CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '', CLAUDE_CODE_ENTRYPOINT: 'cli' };

// Three untouched application items; item 3 has a submit row, so it is spent.
function applyRoot(t, extraRows = []) {
  const r = makeRoot();
  t.after(r.cleanup);
  const items = [1, 2, 3].map((n) => ({ company: `Example Co ${n}`, role: 'Software Engineering Intern', link: LINK(n), plan: '' }));
  const [id] = writeBatches(r.data, { date: TODAY, kind: 'apply', items });
  const row = (action, n, approval = '') => ({ ts: `${TODAY}T15:00:00.000Z`, date: TODAY, session: 's', action, target: LINK(n), company: `Example Co ${n}`, approval, detail: `batch=${id};item=${n}` });
  writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(HEADER, [row('apply.pending', 3, 'submit it'), row('apply.submit', 3, 'submit it'), ...extraRows.map(([a, n, ap]) => row(a, n, ap))]));
  const gate = async (argv, env = ENV) => {
    const lines = [];
    const code = await gateMain([...argv, '--root', r.root, '--data-dir', r.data], { say: (l) => lines.push(l), env });
    return { code, out: lines.join('\n') };
  };
  const rows = () => readActionLog(join(r.data, 'action-log.tsv'));
  return { r, id, gate, rows };
}

test('R7 AP-4 drop ends an application that was never blocked: it leaves the fill list and batch status says dropped', async (t) => {
  const { r, id, gate, rows } = applyRoot(t);
  assert.deepEqual((await unsubmittedApply(r.data)).map((q) => q.item), [1, 2]);
  const res = await gate(['drop', '--batch-id', id, '--item', '1', '--reason', 'posting closed']);
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /item 1 of .* \(Example Co 1\) is dropped: posting closed; it leaves the fill list and the blocked list/);
  assert.ok((await rows()).some((row) => row.action === 'apply.dropped' && row.approval === 'posting closed' && row.detail === `batch=${id};item=1`));
  assert.deepEqual((await unsubmittedApply(r.data)).map((q) => q.item), [2], 'the dropped item is no longer offered for a fill');
  const status = [];
  await batchMain(['status', id, '--root', r.root, '--data-dir', r.data], { say: (l) => status.push(l) });
  assert.ok(status.some((l) => /^1\. Example Co 1 \| .* \| dropped \(not applying\)$/.test(l)), status.join('\n'));
  // A submitted item and a second drop are still refused.
  const submitted = await gate(['drop', '--batch-id', id, '--item', '3', '--reason', 'x']);
  assert.equal(submitted.code, 3, submitted.out);
  assert.match(submitted.out, /already logged as submitted/);
  assert.equal((await gate(['drop', '--batch-id', id, '--item', '1', '--reason', 'again'])).code, 3);
});

test('R7 AP-4 drop refuses an item whose submit click is still unconfirmed', async (t) => {
  const { id, gate } = applyRoot(t, [['apply.pending', 2, 'submit it']]);
  const res = await gate(['drop', '--batch-id', id, '--item', '2', '--reason', 'changed my mind']);
  assert.equal(res.code, 3, res.out);
  assert.match(res.out, /never confirmed or marked blocked; check whether it went through first/);
});

test('R7 AP-5 record refuses a dropped item and the rank line does not count it as waiting', async (t) => {
  const { r, id, gate, rows } = applyRoot(t, [['apply.dropped', 1, 'posting closed']]);
  mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
  writeFileSync(join(r.data, 'fill-plans', id, '1.json'), JSON.stringify({ link: LINK(1), company: 'Example Co 1', fields: [] }));
  const read = join(r.root, 'read.json');
  writeFileSync(read, JSON.stringify({ url: LINK(1), fields: [] }));
  const res = await gate(['record', '--batch-id', id, '--item', '1', '--read', read]);
  assert.equal(res.code, 3, res.out);
  assert.match(res.out, /item 1 of .* is dropped \(posting closed\): the student is not applying/);
  assert.doesNotMatch(res.out, /clicks Submit themselves/);
  const all = await rows();
  assert.equal(waitingLinks(r.data, all).has(linkKey(LINK(1))), true, 'the dropped posting is still not prepared again');
  assert.deepEqual([...droppedLinks(r.data, all)], [linkKey(LINK(1))]);
});

test('R7 AP-3 finish refuses an item past its submit click and names the blocked command instead', async (t) => {
  const { id, gate } = applyRoot(t, [['apply.pending', 1, 'submit it']]);
  const res = await gate(['finish', '--batch-id', id, '--item', '1', '--reason', 'CAPTCHA']);
  assert.equal(res.code, 3, res.out);
  assert.match(res.out, /a CAPTCHA after the click is a blocked click \(node student\/scripts\/apply-gate\.mjs blocked --batch-id .* --item 1 --reason CAPTCHA\)/);
});

test('R7 AP-3 finish moves a CAPTCHA-stopped item to finish these yourself and off the fill list', async (t) => {
  const { r, id, gate, rows } = applyRoot(t);
  const res = await gate(['finish', '--batch-id', id, '--item', '2', '--reason', 'CAPTCHA']);
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /item 2 of .* \(Example Co 2\) moves to finish these yourself: CAPTCHA; it leaves the fill list/);
  assert.deepEqual(readBatch(r.data, id).finishYourself.map((f) => [f.link, f.reason]), [[LINK(2), 'CAPTCHA']]);
  assert.deepEqual((await unsubmittedApply(r.data)).map((q) => q.item), [1]);
  assert.match(readFileSync(join(r.data, 'batches', `${id}.md`), 'utf8'), /## Finish these yourself\n\n- Example Co 2 \| .* \(CAPTCHA\)/);
  assert.equal((await rows()).filter((row) => row.action.startsWith('apply.') && /item=2$/.test(row.detail)).length, 0, 'nothing goes to the action log');
  const submitted = await gate(['finish', '--batch-id', id, '--item', '3', '--reason', 'CAPTCHA']);
  assert.equal(submitted.code, 3, submitted.out);
  assert.match(submitted.out, /is already submitted/);
  assert.equal((await gate(['finish', '--batch-id', id, '--item', '1', '--reason', 'CAPTCHA'], { ...ENV, CAREER_OPS_SCHEDULED: '1' })).code, 3);
  assert.deepEqual(readBatch(r.data, id).finishYourself.map((f) => f.link), [LINK(2)]);
});

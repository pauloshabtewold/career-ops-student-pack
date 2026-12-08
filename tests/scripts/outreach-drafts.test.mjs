// scripts/outreach-drafts.mjs: drafts go through an injected headless runner (never a real model), a draft naming a
// fact absent from cv.md and the contact data is flagged and kept out of the outreach batch, and with T6 off every
// incoming reply gets an AI reply suggestion. Scratch roots with a synthetic cv.md and placeholder contacts only.
// Rulings: deps.headless replaces lib/headless.mjs runHeadless and returns { text, model, usage }; the flag shows in
// the say() output or the returned value with the word "flag" and the contact or company; batches are read back
// through lib/batch-file.mjs; a reply is { name, company, text }.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftItems, draftJobs, outreachDrafts, queueInterviewerItems } from '../../scripts/outreach-drafts.mjs';
import { listBatches, readBatch } from '../../lib/batch-file.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { appendTsv, serializeTsv } from '../../lib/tsv.mjs';
import { LOG_HEADER, at, shiftDate, liRow } from '../helpers/budget-harness.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';
import { A, B, C, ACME, GLOBEX, CONTACT_HEADER, contact } from '../helpers/outreach-harness.mjs';

const DAY = '2026-03-10';
const CV = '# Sample Student\n\nSynthetic fixture resume.\n\nB.S. in Information Systems, expected May 2027.\n\nSkills: Python, SQL, Excel.\n';
const CLEAN = 'Thanks for connecting. I would like to hear how you chose your field when you have time.';
const INVENTED = 'Thanks for connecting. I have built Kubernetes clusters for your platform team.';
// fix 10 RULING: every draft is checked by a separate verifier call (step 'outreach-verify') that returns
// {"unsupported": [claims about the student not backed by cv.md]}; this fake flags the invented claim.
const VERDICT = (prompt) => JSON.stringify({ unsupported: String(prompt).includes('Kubernetes') ? ['built Kubernetes clusters for your platform team'] : [] });

// M-004-S9-osdr
test('M-004-S9-osdr a drafted message that names a fact absent from cv.md is flagged', async () => {
  const r = makeRoot();
  try {
    r.write('cv.md', CV);
    r.write('data/contacts.tsv', serializeTsv(CONTACT_HEADER, [contact(shiftDate(DAY, -3), ACME, A, 'accepted'), contact(shiftDate(DAY, -3), GLOBEX, C, 'accepted')]));
    const ago = (days, action, target, company) => liRow({ ts: at(shiftDate(DAY, -days), 12, 0), action, target, company });
    await appendTsv(r.file('data/action-log.tsv'), LOG_HEADER, [
      ago(6, 'linkedin.connect', A, ACME),
      ago(6, 'linkedin.connect', C, GLOBEX),
      ago(3, 'linkedin.accept', A, ACME),
      ago(3, 'linkedin.accept', C, GLOBEX),
    ]);
    const headless = async (opts) => ({ text: opts.step === 'outreach-verify' ? VERDICT(opts.prompt) : String(opts.prompt).includes(ACME) ? INVENTED : CLEAN, model: 'sonnet', usage: null });
    const said = [];
    const result = await outreachDrafts({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: DAY, replies: [], deps: { headless }, say: (s) => said.push(String(s)) });

    const batches = JSON.stringify(listBatches(r.data).map((id) => readBatch(r.data, id)));
    assert.ok(batches.includes(GLOBEX), `the clean draft is in the outreach batch: ${batches}`);
    assert.ok(!batches.includes(ACME), `the flagged draft is kept out of the batch: ${batches}`);
    const report = [...said, JSON.stringify(result ?? null)].join('\n');
    assert.match(report, /flag/i, `the draft is flagged: ${report}`);
    assert.ok(report.includes(A) || report.includes(ACME), `the flag names the contact: ${report}`);
  } finally {
    r.cleanup();
  }
});

// M-004-S14-osdr
test('M-004-S14-osdr with T6 off every incoming reply including thanks and no replies gets an AI reply suggestion', () => {
  const replies = [
    { name: A, company: ACME, text: 'Thanks so much!' },
    { name: B, company: GLOBEX, text: 'No, we are not hiring right now.' },
    { name: C, company: 'Initech Example', text: 'Could you send your resume and tell me which team interests you?' },
  ];
  const off = draftJobs({ due: [], followups: [], replies, t6On: false });
  assert.equal(off.length, 3, 'T6 off: one suggestion per reply');
  const json = JSON.stringify(off);
  for (const reply of replies) assert.ok(json.includes(reply.name), `${reply.name} gets a suggestion`);

  const on = draftJobs({ due: [], followups: [], replies, t6On: true });
  assert.equal(on.length, 1, 'T6 on: only the reply that needs an answer gets a suggestion');
  assert.ok(JSON.stringify(on).includes(C));
});

test('M-003 interviewer requests become outreach items marked interviewer=1, each queued once', () => {
  const requests = [
    { kind: 'intro', company: 'Acme Example', target: 'Ana Ruiz', text: 'Hi Ana,\n\nI am looking forward to meeting you at my interview. Thank you for making the time.\n\nSam', notBefore: '2026-03-10T15:00:00Z' },
    { kind: 'thanks', company: 'Acme Example', target: 'Ana Ruiz', subject: 'Thank you: interview at Acme Example', text: 'Hi Ana,\n\nThank you for your time today and for walking me through how the data team plans its quarter. I enjoyed the conversation.\n\nSam', notBefore: '2026-03-12T15:00:00Z', dueBy: '2026-03-13T17:00:00Z' },
    { kind: 'connect', company: 'Acme Example', target: 'Ana Ruiz', text: '', notBefore: '2026-03-12T17:00:00Z' },
    { kind: 'thanks', company: 'Acme Example', target: 'Li Wei', subject: 'Thank you: interview at Acme Example', text: 'Hi Li,\n\nThank you for your time today and for walking me through how the data team plans its quarter. I enjoyed the conversation.\n\nSam' },
  ];
  const contactRows = [{ name: 'Ana Ruiz', company: 'Acme Example', email: 'ana.ruiz@example.com', type: 'interviewer' }];
  const { items, needsAddress, flagged } = draftItems(requests, { contactRows });
  assert.deepEqual(items.map((it) => [it.action, it.channel, it.interviewer, it.target]), [['intro', 'linkedin', 1, 'Ana Ruiz'], ['thanks', 'email', 1, 'Ana Ruiz'], ['connect', 'linkedin', 1, 'Ana Ruiz']]);
  assert.equal(items[1].to, 'ana.ruiz@example.com');
  assert.equal(items[1].due_by, '2026-03-13T17:00:00Z');
  assert.equal(items[2].message, '');
  assert.deepEqual(needsAddress, [{ target: 'Li Wei', company: 'Acme Example' }]);
  assert.deepEqual(flagged, []);
  const asking = draftItems([{ ...requests[0], text: 'Hi Ana, could you refer me to the team?' }]);
  assert.equal(asking.items.length, 0);
  assert.equal(asking.flagged.length, 1);

  const r = makeRoot();
  try {
    const dataDir = r.data;
    const first = queueInterviewerItems(dataDir, { today: DAY, requests, contactRows });
    assert.equal(first.items.length, 3);
    assert.equal(readBatch(dataDir, first.ids[0]).items.every((it) => String(it.interviewer) === '1'), true);
    const again = queueInterviewerItems(dataDir, { today: DAY, requests, contactRows });
    assert.deepEqual([again.ids, again.skipped], [[], 3]);
    const off = queueInterviewerItems(dataDir, { today: DAY, requests: [{ ...requests[0], target: 'Kim Lee' }], mode: 'off' });
    assert.deepEqual(off.ids, []);
  } finally {
    r.cleanup();
  }
});

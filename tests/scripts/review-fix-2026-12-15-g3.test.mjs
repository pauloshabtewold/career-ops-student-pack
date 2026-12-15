// Eighth review (2026-12-15), group g3, pack side. AP-1 rows live in the QR2-6 salary table
// (review-fix-2026-12-13-qr2.test.mjs); the hourly-target answers are checked here. AP-2: a saved previously_employed
// answer leaves a question about a firm that does something for "us" unknown. AP-3: import-read refuses another posting's
// form on the same ATS, and the gate's wrong-tab refusal shows the full address. AP-4: the finish-yourself count drops a
// job once it is submitted or dropped, and counts a job once. AI-3: apply-gate drop refuses an outreach item, and
// batch.mjs withdraw takes one back so the send loops pass over it. Fake people, companies and links only; temp roots,
// no model, no network.
//
// Run:  node --test --test-concurrency=1 tests/scripts/review-fix-2026-12-15-g3.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIELDS_DIR, formFieldsFile } from '../../lib/ats-fields.mjs';
import { addFinishYourself, openFinishYourself, readBatch, writeBatches } from '../../lib/batch-file.mjs';
import { ruleAnswer } from '../../lib/shared/answer-rules.mjs';
import { postedRange, salaryAnswer } from '../../lib/shared/form-answers.mjs';
import { otherPostingForm } from '../../lib/shared/form-url.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { main as gateMain } from '../../scripts/apply-gate.mjs';
import { main as batchMain } from '../../scripts/batch.mjs';
import { approvedItem } from '../../scripts/budget.mjs';
import { approvedEmails } from '../../scripts/mail-send.mjs';
import { approvedLinkedIn } from '../../scripts/linkedin-send.mjs';
import { main as sessionFillMain } from '../../scripts/session-fill.mjs';
import { pipelineState } from '../../scripts/setup-flow.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { readActionLog } from '../../lib/action-log.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-15';
const HEADER = ['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'];
const ENV = { ...process.env, CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '', CLAUDE_CODE_ENTRYPOINT: 'cli' };
const say = () => {
  const lines = [];
  return { lines, say: (l) => lines.push(String(l)), text: () => lines.join('\n') };
};

// ---- AP-1 ----

test('AP-1 an hourly target is answered from the base hourly range, not on-call pay or a shift differential', () => {
  const field = { label: 'Desired compensation', type: 'text' };
  const answer = (target, s) => salaryAnswer({ target_range: target }, field, { posted: postedRange(s) });
  assert.equal(answer('$45/hr', 'Shift differential of $2 - $4 per hour applies to night shifts. Hourly pay: $25 - $30 per hour.'), '$30/hr');
  assert.equal(answer('$45/hr', 'On-call pay of $50 - $80 per hour. Intern hourly rate: $30 - $40 per hour.'), '$40/hr');
  assert.equal(answer('$120K - $140K', 'OTE of $150,000 - $180,000 per year (50/50 split). Base salary $75,000 - $90,000.'), '$90,000');
});

// ---- AP-2 ----

test('AP-2 a saved previously_employed No leaves a question about a firm that does something for us unknown', () => {
  const rules = { previously_employed: 'No' };
  const ctx = { company: 'Acme Corp' };
  const yesNo = { type: 'select', options: ['Yes', 'No'] };
  for (const label of [
    'Have you ever worked for a public accounting firm that audits us?',
    'Have you ever worked for an organization that does business with us?',
    'Have you ever worked for a firm that provides services to us?',
    'Have you ever worked for a law firm that represents us?',
    'Have you ever worked for a bank that lends to us?',
    'Have you ever worked for a company that sells to us?',
    'Have you ever worked for a joint venture with us?',
  ]) {
    const res = ruleAnswer({ label, ...yesNo }, rules, ctx);
    assert.equal(res?.unknown, true, label);
    assert.match(res.reason, /another organization/, label);
  }
  for (const label of ['Have you ever worked for Acme Corp?', 'Have you ever worked for us?', 'Have you previously been employed by this company?']) {
    assert.equal(ruleAnswer({ label, ...yesNo }, rules, ctx)?.value, 'No', label);
  }
});

// ---- AP-3 ----

const POSTING = 'https://boards.greenhouse.io/exampleco/jobs/4001001';
const OTHER = 'https://boards.greenhouse.io/othercorp/jobs/5002002';

test('AP-3 otherPostingForm tells another posting on the same ATS from this posting at another address', () => {
  assert.equal(otherPostingForm([POSTING], OTHER), true);
  assert.equal(otherPostingForm([POSTING], 'https://job-boards.greenhouse.io/othercorp/jobs/5002002'), true);
  assert.equal(otherPostingForm([POSTING], 'https://boards.greenhouse.io/embed/job_app?for=exampleco&token=4001001'), false);
  assert.equal(otherPostingForm(['https://careers-acme.icims.com/jobs/12345/intern/job'], 'https://careers-acme.icims.com/jobs/12345/intern/candidate?from=login'), false);
  assert.equal(otherPostingForm(['https://acme.wd5.myworkdayjobs.com/External/job/Austin/SWE-Intern_R12345'], 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Austin/SWE-Intern_R12345/apply'), false);
  assert.equal(otherPostingForm(['https://acme.com/careers?gh_jid=4001001'], 'https://boards.greenhouse.io/embed/job_app?for=acme&token=4001001'), false, 'another site cannot be told apart');
});

function wrongTabRoot(t) {
  const r = makeRoot();
  t.after(r.cleanup);
  const [id] = writeBatches(r.data, { date: TODAY, kind: 'apply', items: [{ company: 'Example Co', role: 'Software Intern', score: 4.1, link: POSTING }] });
  mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
  writeFileSync(join(r.data, 'fill-plans', id, '1.json'), JSON.stringify({ batchId: id, item: 1, url: POSTING, link: POSTING, company: 'Example Co', role: 'Software Intern', fields: [{ selector: '#name', label: 'Full name', type: 'text', value: 'Jordan Testwell' }] }));
  const readFile = join(r.root, 'read.json');
  writeFileSync(readFile, JSON.stringify({ url: OTHER, form: '#application_form', submit: '#submit_app', fields: [{ selector: '#name', label: 'Full name', type: 'text', value: 'Jordan Testwell' }] }));
  const record = async () => {
    const o = say();
    const code = await gateMain(['record', '--batch-id', id, '--item', '1', '--read', readFile, '--root', r.root, '--data-dir', r.data], { say: o.say, env: {} });
    return { code, text: o.text() };
  };
  const importRead = async (extra = []) => {
    const o = say();
    const code = await sessionFillMain(['import-read', '--read', readFile, '--batch-id', id, '--item', '1', ...extra, '--root', r.root, '--data-dir', r.data], { say: o.say });
    return { code, text: o.text() };
  };
  return { r, id, record, importRead };
}

test('AP-3 record names the full address of another posting\'s form and offers no import-read; import-read refuses it', async (t) => {
  const { r, record, importRead } = wrongTabRoot(t);
  const first = await record();
  assert.equal(first.code, 3, first.text);
  assert.match(first.text, /the read is from https:\/\/boards\.greenhouse\.io\/othercorp\/jobs\/5002002, not the form of this item: it is another posting's form on the same site/);
  assert.match(first.text, /do not save this read with import-read/);
  const imported = await importRead();
  assert.equal(imported.code, 3, imported.text);
  assert.match(imported.text, /names none of the job ids of https:\/\/boards\.greenhouse\.io\/exampleco\/jobs\/4001001: it looks like another posting's form on the same site, so nothing was saved/);
  assert.equal(existsSync(formFieldsFile(join(r.data, FIELDS_DIR), POSTING)), false, 'no form read was saved');
  const second = await record();
  assert.equal(second.code, 3, 'the wrong tab is still refused');
});

test('AP-3 import-read with --yes (the student confirmed the address) saves it, as before', async (t) => {
  const { r, importRead } = wrongTabRoot(t);
  const imported = await importRead(['--yes']);
  assert.equal(imported.code, 0, imported.text);
  assert.equal(JSON.parse(readFileSync(formFieldsFile(join(r.data, FIELDS_DIR), POSTING), 'utf8')).pageUrl, OTHER);
});

// ---- AP-4 ----

const LINK = (n) => `https://boards.greenhouse.io/examplerobotics/jobs/${9800 + n}`;

test('AP-4 the finish-yourself count drops a job once it is submitted or dropped, and counts each job once', (t) => {
  const r = makeRoot();
  t.after(r.cleanup);
  const items = [1, 2, 3].map((n) => ({ company: `Example Co ${n}`, role: 'Software Intern', link: LINK(n), plan: '' }));
  const [id] = writeBatches(r.data, { date: TODAY, kind: 'apply', items });
  for (const n of [1, 2, 3]) addFinishYourself(r.data, id, { company: `Example Co ${n}`, role: 'Software Intern', link: LINK(n), reason: 'CAPTCHA', added: TODAY });
  // A kept-out job that is no batch item, put on the list in two batches a week apart: one job, counted once while recent.
  const [id2] = writeBatches(r.data, { date: TODAY, kind: 'apply', items: [], finishYourself: [{ company: 'Example Co 9', role: 'Intern', link: LINK(9), reason: 'no submit button', added: '2026-12-07' }] });
  const [id3] = writeBatches(r.data, { date: TODAY, kind: 'apply', items: [], finishYourself: [{ company: 'Example Co 9', role: 'Intern', link: LINK(9), reason: 'no submit button', added: TODAY }] });
  const row = (action, n) => ({ ts: `${TODAY}T15:00:00.000Z`, date: TODAY, session: 's', action, target: LINK(n), company: `Example Co ${n}`, approval: 'user clicked submit', detail: `batch=${id};item=${n}` });
  const log = (rows) => writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(HEADER, rows));
  log([]);
  assert.equal(pipelineState(r.data).finishYourself, 4);
  // What applied.mjs logs for item 1, and what apply-gate drop logs for item 2.
  log([row('apply.pending', 1), row('apply.submit', 1), row('apply.dropped', 2)]);
  assert.equal(pipelineState(r.data).finishYourself, 2);
  const open = openFinishYourself([id, id2, id3].map((b) => readBatch(r.data, b)), [row('apply.pending', 1), row('apply.submit', 1), row('apply.dropped', 2)], TODAY);
  assert.deepEqual(open.map((f) => [f.company, f.item]), [['Example Co 3', 3], ['Example Co 9', null]]);
  // A week on, the kept-out entry has aged out unless fill-plan put it on the list again.
  assert.deepEqual(openFinishYourself([id3].map((b) => readBatch(r.data, b)), [], '2026-12-30').map((f) => f.company), []);
});

// ---- AI-3 ----

function outreachRoot(t) {
  const r = makeRoot();
  t.after(r.cleanup);
  const items = [
    { company: 'Example Co 1', role: 'Software Intern', target: 'Riley Sample', channel: 'linkedin', kind: 'connect', link: 'https://www.linkedin.com/in/riley-sample-000', text: 'Hi Riley, I enjoyed your post on robot arms.' },
    { company: 'Example Co 2', role: 'Software Intern', target: 'Casey Sample', channel: 'email', email: 'casey.sample@example.com', subject: 'Hello', text: 'Hi Casey, I enjoyed your talk.' },
  ];
  const [id] = writeBatches(r.data, { date: TODAY, kind: 'outreach', items });
  const approve = { ts: `${TODAY}T15:00:00.000Z`, date: TODAY, session: 's', action: 'batch.approve', target: '', company: '', approval: 'send all', detail: `batch=${id};items=1,2` };
  writeFileSync(join(r.data, 'action-log.tsv'), serializeTsv(HEADER, [approve]));
  const gate = async (argv) => {
    const o = say();
    const code = await gateMain([...argv, '--root', r.root, '--data-dir', r.data], { say: o.say, env: ENV });
    return { code, text: o.text() };
  };
  const batch = async (argv) => {
    const o = say();
    const code = await batchMain([...argv, '--root', r.root, '--data-dir', r.data], { say: o.say, env: ENV });
    return { code, text: o.text() };
  };
  const rows = () => readActionLog(join(r.data, 'action-log.tsv'));
  return { r, id, gate, batch, rows, paths: resolvePaths({ root: r.root, dataDir: r.data }) };
}

test('AI-3 apply-gate drop refuses an outreach item, logs nothing and names batch.mjs withdraw', async (t) => {
  const { id, gate, rows } = outreachRoot(t);
  const res = await gate(['drop', '--batch-id', id, '--item', '1', '--reason', 'dont send this one']);
  assert.equal(res.code, 3, res.text);
  assert.match(res.text, /is an outreach batch, not applications: drop gives up an application only\. To stop item 1 \(Example Co 1\) before it is sent, run node student\/scripts\/batch\.mjs withdraw '[^']+' 1; nothing was recorded/);
  assert.deepEqual((await rows()).map((r) => r.action), ['batch.approve']);
});

test('AI-3 batch.mjs withdraw takes an approved message back: linkedin-send and mail-send pass over it, status says so', async (t) => {
  const { id, batch, rows, paths } = outreachRoot(t);
  assert.equal(approvedItem(await rows(), id, 1), true);
  const res = await batch(['withdraw', id, '1']);
  assert.equal(res.code, 0, res.text);
  assert.match(res.text, /item 1 of .* \(Example Co 1\) is withdrawn: it is never sent/);
  assert.equal(approvedItem(await rows(), id, 1), false);
  assert.deepEqual((await approvedLinkedIn(paths, id)).map((q) => q.n), []);
  assert.equal((await batch(['withdraw', id, '2'])).code, 0);
  assert.deepEqual((await approvedEmails(paths, id)).map((q) => q.n), []);
  const again = await batch(['withdraw', id, '1']);
  assert.equal(again.code, 3, again.text);
  assert.match(again.text, /already withdrawn/);
  const status = await batch(['status', id]);
  assert.match(status.text, /^1\. Example Co 1 \| .* \| withdrawn \(not sent\)$/m, status.text);
});

test('AI-3 withdraw refuses an application batch and an item already sent or mid-click', async (t) => {
  const { r, id, batch } = outreachRoot(t);
  const sent = { ts: `${TODAY}T16:00:00.000Z`, date: TODAY, session: 's', action: 'linkedin.pending', target: 'Riley Sample', company: 'Example Co 1', approval: 'send all', detail: `batch=${id};item=1` };
  const log = readFileSync(join(r.data, 'action-log.tsv'), 'utf8');
  writeFileSync(join(r.data, 'action-log.tsv'), log + serializeTsv(HEADER, [sent]).split('\n').slice(1).join('\n'));
  const mid = await batch(['withdraw', id, '1']);
  assert.equal(mid.code, 3, mid.text);
  assert.match(mid.text, /send click that was never confirmed; check whether it went out first/);
  const [applyId] = writeBatches(r.data, { date: TODAY, kind: 'apply', items: [{ company: 'Example Co 5', role: 'Intern', link: LINK(5) }] });
  const apply = await batch(['withdraw', applyId, '1']);
  assert.equal(apply.code, 3, apply.text);
  assert.match(apply.text, /is an application batch: give an application up with node student\/scripts\/apply-gate\.mjs drop/);
});

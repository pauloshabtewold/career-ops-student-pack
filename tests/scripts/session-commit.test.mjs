// chrome.mjs commit and ok without a browser: the merge of a live form into a plan, the commit hash, the apply.form_ok
// log row and the autopilot hold. The browser path runs in tests/e2e/chrome-session-commit.test.mjs. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { PACK_ROOT as W, makeRoot } from '../helpers/script-harness.mjs';
import { readActionLog } from '../../lib/action-log.mjs';
import { commitHash, formOkRow, liveAnswer, mergeLive, withSubmitRead } from '../../scripts/chrome.mjs';
import { planWait } from '../../scripts/autopilot.mjs';

const text = (selector, label, value, required = false) => ({ field: { selector, label, name: selector.slice(1), type: 'text', required }, got: { type: 'text', value, files: [] } });

test('mergeLive keeps plan values the page holds, writes new and changed answers as session, and lists empty required fields', () => {
  const plan = { fields: [{ selector: '#first', label: 'First', type: 'text', value: 'Jordan' }, { selector: '#why', label: 'Why', type: 'text', value: 'old' }], uploads: [{ selector: '#resume', path: '/x/resume.pdf' }] };
  const live = [
    text('#first', 'First', 'Jordan', true),
    text('#why', 'Why', 'new answer'),
    { field: { selector: '#auth', label: 'Authorized?', name: 'auth', type: 'select-one', required: true }, got: { type: 'select', value: 'Yes', text: 'Yes', files: [] } },
    { field: { selector: '#resume', label: 'Resume', name: 'resume', type: 'file', required: true }, got: { type: 'file', value: '', files: ['Jordan_Testwell_resume.pdf'] } },
    { field: { selector: '#pw', label: 'Password', name: 'pw', type: 'password' }, got: { type: 'password', value: 'fake', files: [] } },
    { field: { selector: '#ssn', label: 'Social Security Number', name: 'ssn', type: 'text' }, got: { type: 'text', value: '000-00-0000', files: [] } },
    text('#city', 'City', '', true),
  ];
  const { plan: out, changed, empty } = mergeLive(plan, live);
  assert.deepEqual(changed, ['Why', 'Authorized?', 'Resume']);
  assert.deepEqual(empty, ['City']);
  assert.deepEqual(out.fields.find((f) => f.selector === '#why'), { selector: '#why', label: 'Why', type: 'text', value: 'new answer', source: 'session' });
  assert.equal(out.fields.find((f) => f.selector === '#auth').value, 'Yes');
  assert.deepEqual(out.uploads, []);
  assert.deepEqual(out.sessionUploads, [{ selector: '#resume', label: 'Resume', name: 'Jordan_Testwell_resume.pdf' }]);
  assert.ok(!out.fields.some((f) => f.selector === '#pw' || f.selector === '#ssn'), 'password and SSN values are never stored');
});

test('liveAnswer reads boxes, choices and placeholders as answers or none', () => {
  assert.equal(liveAnswer({ type: 'checkbox', checked: true }), 'Yes');
  assert.equal(liveAnswer({ type: 'checkbox', checked: false }), null);
  assert.equal(liveAnswer({ type: 'select', value: '', text: 'Select...' }), null);
  assert.equal(liveAnswer({ type: 'radio', checked: true, text: 'No', value: 'n' }), 'No');
});

test('commitHash changes with a value, a file or the submit read, not with field order', () => {
  const plan = { fields: [{ selector: '#a', value: '1' }, { selector: '#b', value: '2' }], tab: { url: 'https://x/apply' }, formSelector: '#f', submitSelector: '#go' };
  const h = commitHash(plan);
  assert.equal(commitHash({ ...plan, fields: [...plan.fields].reverse() }), h);
  assert.notEqual(commitHash({ ...plan, fields: [{ selector: '#a', value: '1' }, { selector: '#b', value: '3' }] }), h);
  assert.notEqual(commitHash({ ...plan, sessionUploads: [{ selector: '#c', name: 'c.pdf' }] }), h);
  assert.notEqual(commitHash({ ...plan, submitSignature: { v: 7 } }), h);
});

test('withSubmitRead writes the fill-plan form keys and keeps a whole-page read as a null form', () => {
  assert.deepEqual(withSubmitRead({ formSelector: '#old', submitSelector: '#o', submitText: 'x' }, { form: '#f', submit: '#go', submitText: 'submit application', submitSignature: { v: 7 } }), { formSelector: '#f', submitSelector: '#go', submitText: 'submit application', submitSignature: { v: 7 } });
  assert.deepEqual(withSubmitRead({ formSelector: '#old' }, { form: null, submit: null }), { formSelector: null, submitSelector: null });
});

test('budget.mjs logs apply.form_ok only for an approved item, with its commit hash, and never spends the item', async () => {
  const r = makeRoot();
  const id = '2026-12-07-apply-1';
  const budget = (args) => spawnSync(process.execPath, [join(W, 'scripts', 'budget.mjs'), ...args, '--root', r.root, '--data-dir', r.data], { cwd: W, encoding: 'utf8' });
  assert.equal(budget(['log', 'apply.form_ok', '--batch-id', id, '--item', '1', '--commit', 'abc123', '--approval', 'ok']).status, 3);
  assert.equal(budget(['log', 'batch.approve', '--batch-id', id, '--items', '1', '--approval', 'approve all']).status, 0);
  assert.notEqual(budget(['log', 'apply.form_ok', '--batch-id', id, '--item', '1', '--approval', 'ok']).status, 0, 'no commit hash, nothing logged');
  const logged = budget(['log', 'apply.form_ok', '--batch-id', id, '--item', '1', '--commit', 'abc123', '--approval', 'looks good']);
  assert.equal(logged.status, 0, logged.stdout + logged.stderr);
  const rows = await readActionLog(join(r.data, 'action-log.tsv'));
  const row = formOkRow(rows, id, 1, 'abc123');
  assert.equal(row.approval, 'looks good');
  assert.equal(formOkRow(rows, id, 1, 'other'), undefined);
  assert.deepEqual(rows.map((x) => x.action), ['batch.approve', 'apply.form_ok']);
});

test('autopilot never fills or submits a plan finished in a session', () => {
  assert.match(planWait({ session: { changed: true }, fields: [{ selector: '#a', value: 'x' }] }), /^waits for you: it was finished in a session/);
});

test('mergeLive at submit: a committed form reads as unchanged, an answer added after the OK or a removed file reads as changed', () => {
  const plan = { fields: [{ selector: '#first', label: 'First', type: 'text', value: 'Jordan' }, { selector: '#notes', label: 'Notes', type: 'text', value: '' }], uploads: [{ selector: '#cover', path: '/x/cover.pdf' }], sessionUploads: [{ selector: '#resume', label: 'Resume', name: 'Jordan_Testwell_resume.pdf' }], consents: [{ selector: '#agree', label: 'I agree' }] };
  const file = (selector, label, files, required = false) => ({ field: { selector, label, name: selector.slice(1), type: 'file', required }, got: { type: 'file', value: '', files } });
  const box = { field: { selector: '#agree', label: 'I agree', name: 'agree', type: 'checkbox', required: true }, got: { type: 'checkbox', checked: false, files: [] } };
  const same = [text('#first', 'First', 'Jordan'), text('#notes', 'Notes', ''), file('#cover', 'Cover', ['cover.pdf']), file('#resume', 'Resume', ['Jordan_Testwell_resume.pdf'], true), box];
  const quiet = mergeLive(plan, same);
  assert.deepEqual([quiet.changed, quiet.empty], [[], []]);
  assert.deepEqual(quiet.plan.sessionUploads, plan.sessionUploads);
  assert.deepEqual(mergeLive(plan, [...same.slice(0, 1), text('#notes', 'Notes', 'typed after the OK'), ...same.slice(2)]).changed, ['Notes']);
  const removed = mergeLive(plan, [...same.slice(0, 2), file('#cover', 'Cover', []), ...same.slice(3)]);
  assert.deepEqual(removed.changed, ['Cover']);
  assert.deepEqual(removed.plan.uploads, []);
});

test('commit refuses a job on finish these yourself once a submit was clicked for it; only commit may take one back', async () => {
  const { writeBatches, addFinishYourself, updateBatch } = await import('../../lib/batch-file.mjs');
  const { resolveSubmitPlan } = await import('../../scripts/chrome.mjs');
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const r = makeRoot();
  try {
    const url = 'https://jobs.lever.co/exampleco/0000-fake/apply';
    const [id] = writeBatches(r.data, { date: '2026-12-07', kind: 'apply', items: [{ company: 'Example Co', role: 'Intern', link: url }] });
    const file = join(r.data, 'fill-plans', id, '1.json');
    mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
    writeFileSync(file, JSON.stringify({ url, link: url, fields: [] }));
    updateBatch(r.data, id, (b) => ({ ...b, approved: { items: [1] }, items: b.items.map((it) => ({ ...it, plan: file })) }));
    addFinishYourself(r.data, id, { company: 'Example Co', role: 'Intern', link: url, reason: 'no submit button found in the form read' });
    assert.match(resolveSubmitPlan(r.data, id, 1).problem, /is on finish these yourself/);
    assert.equal(resolveSubmitPlan(r.data, id, 1, { allowFinish: true }).finish.reason, 'no submit button found in the form read');
    writeFileSync(join(r.data, 'action-log.tsv'), `ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail\n2026-12-07T05:00:00Z\t2026-12-07\t\tapply.pending\t${url}\tExample Co\t\tbatch=${id};item=1\n`);
    const res = spawnSync(process.execPath, [join(W, 'scripts', 'chrome.mjs'), 'commit', '--batch-id', id, '--item', '1', '--root', r.root, '--data-dir', r.data], { cwd: W, encoding: 'utf8' });
    assert.equal(res.status, 3, res.stdout + res.stderr);
    assert.match(res.stdout + res.stderr, /a submit was already clicked for it, so it stays the student's; nothing was committed/);
  } finally {
    r.cleanup();
  }
});

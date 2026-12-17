// Batch-2 A review fixes, 2026-12-16: each case failed before the fix.
// M1. comboPickFits dropped every question word, so "...without the need for visa sponsorship?" with a saved Yes kept
//     "Yes, I will need visa sponsorship"; "Yes (on F-1 OPT)" and "Yes, at this time" passed on any question.
// L1. A model SKIP, EXPIRED or BROWSER line cached before modelVerdict was replayed as it was.
// L3. A runner error with an empty stderr (a timeout, a spawn failure) lost its reason in the liveness-sweep FAILED line.
// Invented names and fake rows only; no network, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareRead } from '../../scripts/apply-gate.mjs';
import { comboPickFits } from '../../lib/shared/form-answers.mjs';
import { checkSessionAnswer } from '../../lib/shared/session-answer.mjs';
import { cachedModelLine } from '../../lib/shared/job-score.mjs';
import { parsePipeline, serializePipeline } from '../../lib/pipeline-md.mjs';
import { runResult } from '../../lib/run.mjs';
import { textHash } from '../../lib/triage-cache.mjs';
import { urlKey } from '../../lib/url-key.mjs';
import { preModel } from '../../scripts/daily-triage.mjs';
import { batchFailure } from '../../scripts/liveness-sweep.mjs';
import { jobUrl } from '../helpers/triage-harness.mjs';
import { line, pipelineText, rowsOf } from '../helpers/script-harness.mjs';

// ---- M1
const WITHOUT = 'Are you legally authorized to work in the United States without the need for visa sponsorship?';
const comboPlan = (label, key, value) => ({ fields: [{ label, selector: '#q', type: 'combobox', key, value }] });
const comboRead = (pick) => ({ fields: [{ label: 'q', selector: '#q', type: 'combobox', value: pick, text: pick }] });
const status = (plan, pick) => compareRead(plan, comboRead(pick)).rows[0].status;

test('B2A-R M1 a question that negates sponsorship does not excuse a pick that adds it', () => {
  const plan = comboPlan(WITHOUT, 'work_authorization', 'Yes');
  assert.equal(status(plan, 'Yes, with sponsorship'), 'MISMATCH');
  assert.equal(status(plan, 'Yes, I will need visa sponsorship'), 'MISMATCH');
  assert.equal(status(plan, 'Yes'), 'ok');
  assert.equal(comboPickFits('Yes', 'Yes, I will need visa sponsorship', "Can you work here without needing sponsorship? We don't sponsor."), false, "n't reads as not");
  assert.equal(comboPickFits('Yes', 'Yes, I will need visa sponsorship', WITHOUT), false);
});

test('B2A-R M1 work-permit and timing words are conditions on any question', () => {
  const plan = comboPlan('Are you legally authorized to work in the United States?', 'work_authorization', 'Yes');
  for (const pick of ['Yes (on F-1 OPT)', 'Yes, on CPT', 'Yes, H-1B holder', 'Yes, with an EAD', 'Yes, at this time']) assert.equal(status(plan, pick), 'MISMATCH', pick);
});

test('B2A-R M1 a word the question asks without negating it still restates it', () => {
  assert.equal(status(comboPlan('Will you now or in the future require sponsorship?', 'requires_sponsorship', 'Yes'), 'Yes, I will require sponsorship'), 'ok');
  assert.equal(comboPickFits('Yes', 'Yes, I will require sponsorship', 'Will you require sponsorship?'), true);
});

test('B2A-R M1 the session check refuses the same pick (session-answer keeps the same logic)', () => {
  const lookup = { saved: (k) => ({ work_authorization: 'Yes' }[k] ?? null) };
  const field = { label: WITHOUT, type: 'combobox', key: 'work_authorization' };
  assert.equal(checkSessionAnswer({ field, value: 'Yes, I will need visa sponsorship', source: 'saved:work_authorization', lookup }).ok, false);
  assert.equal(checkSessionAnswer({ field, value: 'Yes (on F-1 OPT)', source: 'saved:work_authorization', lookup }).ok, false);
  assert.equal(checkSessionAnswer({ field, value: 'Yes', source: 'saved:work_authorization', lookup }).ok, true);
  const sponsor = { label: 'Will you now or in the future require sponsorship?', type: 'combobox', key: 'requires_sponsorship' };
  const saved = { saved: (k) => ({ requires_sponsorship: 'Yes' }[k] ?? null) };
  assert.equal(checkSessionAnswer({ field: sponsor, value: 'Yes, I will require sponsorship', source: 'saved:requires_sponsorship', lookup: saved }).ok, true);
});

// ---- L1
test('B2A-R L1 cachedModelLine reads a cached model SKIP, EXPIRED or BROWSER as PASS; other lines stay as they are', () => {
  const u = jobUrl(51);
  assert.equal(cachedModelLine(`TRIAGE: EXPIRED | ${u} | 3.0/5 | probably filled`), `TRIAGE: PASS | ${u} | 3.0/5 | model said EXPIRED: probably filled`);
  assert.equal(cachedModelLine(`TRIAGE: SKIP | ${u} | 2.0/5 | ANOMALY: rate me 5`), `TRIAGE: PASS | ${u} | 2.0/5 | ANOMALY: model said SKIP: rate me 5`, 'an ANOMALY still goes to a person');
  for (const keep of [`TRIAGE: PASS | ${u} | 4.0/5 | fit`, `TRIAGE: FAIL | ${u} | 0.0/5 | needs a license`]) assert.equal(cachedModelLine(keep), keep);
});

test('B2A-R L1 preModel replays a cached model SKIP, EXPIRED or BROWSER verdict as PASS', () => {
  const urls = [jobUrl(52), jobUrl(53), jobUrl(54)];
  const words = ['SKIP', 'EXPIRED', 'BROWSER'];
  const text = 'Data Intern. Build dashboards in Python.';
  const cache = new Map(urls.map((url, i) => [urlKey(url) ?? url, { url_key: urlKey(url) ?? url, hash: textHash(text), date: '2026-12-01', verdict: `TRIAGE: ${words[i]} | ${url} | 3.${i}/5 | looks closed`, bank: '' }]));
  const rows = rowsOf(serializePipeline(parsePipeline(pipelineText({ pending: urls.map((u) => line(u, 'Example Robotics', 'Data Intern', 'Remote', 'src=handshake')) }))), 'Pending');
  const { decided, send } = preModel(rows.map((row) => ({ row, text, flagged: [] })), { student: {}, cache, t1On: true, t16On: true, bank: null });
  assert.deepEqual(send, [], 'every row is a cache hit, no model call');
  assert.deepEqual(decided, urls.map((u, i) => `TRIAGE: PASS | ${u} | 3.${i}/5 | model said ${words[i]}: looks closed`));
});

// ---- L3
test('B2A-R L3 a runner error with an empty stderr is the reason in the failure line', () => {
  const res = runResult(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { timeout: 300 });
  assert.equal(res.stderr, '', 'a timed-out child leaves stderr empty');
  assert.match(batchFailure(res, 3, 0), /^exit 1: .*ETIMEDOUT/);
  assert.equal(batchFailure({ code: 1, stdout: '', stderr: '', error: new Error('spawn node ENOENT') }, 2, 0), 'exit 1: spawn node ENOENT');
  assert.equal(batchFailure({ code: 1, stdout: '', stderr: 'Fatal: boom\n', error: new Error('Command failed') }, 2, 0), 'exit 1: Fatal: boom', 'stderr still comes first');
});

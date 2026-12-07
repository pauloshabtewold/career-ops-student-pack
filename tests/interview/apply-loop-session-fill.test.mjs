// modes/apply-loop.md step 5 (session fill): names the plan fields a pack plan has, keeps page text out of shell
// arguments through --input files, says how EEO answers are saved, and hands off to the Submit section with the budget
// logs and tracker steps for a Submit the student clicks. Each assertion is a probe from the 2026-12-07 review.
//
// Run:  node --test tests/interview/apply-loop-session-fill.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const md = readFileSync(join(PACK_ROOT, 'modes', 'apply-loop.md'), 'utf8');
const step5 = md.slice(md.indexOf('5. Fill the form in a session'), md.indexOf('6. Employer policies'));

test('step 5 names the pack plan fields: plan.url, plan.resume and uploads, never plan.sent or tab.url', () => {
  assert.ok(step5.length > 0);
  assert.doesNotMatch(step5, /plan\.sent|tab\.url/);
  assert.match(step5, /`plan\.url`/);
  assert.match(step5, /`plan\.resume`/);
  assert.match(step5, /`uploads` list/);
});

test('step 5 keeps page text out of shell arguments: session-fill takes an --input file the session writes with its file tool', () => {
  assert.match(step5, /Page text \(a label, a question, an option, a selector\) never goes into a shell argument/);
  for (const cmd of ['answer', 'save', 'change']) assert.match(step5, new RegExp(`session-fill\\.mjs ${cmd} [^\`]*--input <file>`), cmd);
  assert.match(step5, /session-fill\.mjs rule <category> --input <file> --yes/);
  assert.doesNotMatch(step5, /--(label|question|value) "</, 'no double-quoted page placeholder');
});

test('step 5 says EEO answers are saved only as exact answers, never as rules, and matches what save does', () => {
  assert.match(step5, /EEO answers are saved only as exact answers, never as rules, and a rule never answers an EEO question/);
  assert.match(step5, /`session-fill\.mjs save` refuses an EEO question/);
  assert.match(step5, /profile-answers\.mjs set eeo\.<item>/);
  assert.match(step5, /export-control question/);
  assert.doesNotMatch(step5, /export control, health, accommodation\) are never saved/);
});

test('step 5 hands off to the Submit section and logs a Submit the student clicks: apply.pending, apply.submit, tracker TSV, merge-tracker', () => {
  assert.doesNotMatch(step5, /read-back, record and Submit steps below/);
  assert.match(step5, /hand off to the Submit section below and the submit gate \(`apply-gate`/);
  const pending = step5.indexOf('budget.mjs log apply.pending --company');
  const submit = step5.indexOf('budget.mjs log apply.submit --company');
  const merge = step5.indexOf('node merge-tracker.mjs');
  assert.ok(pending > 0 && submit > pending && merge > submit, 'pending, then submit, then merge');
  assert.match(step5.slice(pending, submit), /--batch-id <batch-id> --item <n>/);
  assert.match(step5, /batch\/tracker-additions\//);
  assert.doesNotMatch(step5, /budget\.mjs [^`]*--kind/, 'the pack budget has no --kind flag');
  assert.match(step5, /returns no URL/);
});

// modes/apply-loop.md reads saved application answers first, gathers unknown fields into one list and keeps EEO values out of text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const md = readFileSync(join(PACK_ROOT, 'modes', 'apply-loop.md'), 'utf8');

// M-003-S15-cdel
test('M-003-S15-cdel apply-loop lists saved keys with profile-answers show, fills plan values only, asks unknown fields per form, saves with set and keeps EEO out of reports', () => {
  const rowAt = md.indexOf('## For each row');
  const showAt = md.indexOf('node student/scripts/profile-answers.mjs show');
  const setAt = md.indexOf('node student/scripts/profile-answers.mjs set <key> "<value>"');
  assert.ok(rowAt >= 0, 'For each row section present');
  assert.ok(showAt > rowAt, 'show runs inside the For each row steps');
  assert.ok(setAt > showAt, 'set runs after show');
  // PD-009/PD-048: code maps the saved answers to the form's questions at plan time; the session fills plan values only.
  assert.match(md, /Code mapped the saved answers to the form's questions when it built the plan/);
  assert.match(md, /the session never matches a field to a saved answer by what it means/);
  const filling = md.slice(showAt, setAt);
  assert.match(filling, /decline/i, 'decline picks the form decline option');
  assert.match(filling, /needs_confirmation/, 'a field in needs_confirmation is left blank');
  // ISS-42: blank fields are asked per form in its one message, not gathered into a batch-wide list.
  assert.match(filling, /it is asked with the other blank required fields of this form in one message\./, 'one message per form');
  assert.match(filling, /Ask every blank required field in one message, never one at a time/, 'the one message is the leftovers step');
  assert.doesNotMatch(filling, /needs your answer/i, 'no batch-wide needs-your-answer list');
  assert.doesNotMatch(filling, /from the whole batch/i, 'not gathered across the batch');
  assert.match(md, /EEO values never go into reports, digests, logs, notes or messages/);
  assert.match(md, /application_answers/, 'fact gate names application_answers');
  assert.match(md, /Applications have one human gate/);
  assert.match(md, /An application batch is never approved: `batch\.mjs approve` refuses it with one line and logs nothing/);
});

test('apply-loop leaves field matching to code at plan time and never guesses an uncovered field', () => {
  // ISS-42: an uncovered field is asked in this form's one message. PD-009/PD-048: the match is made by code at plan time
  // (the exact saved question, then the same canonical key), never by the session reading a keyword.
  assert.match(md, /a field the plan left blank is asked in this form's one message \(below\), never guessed/);
  assert.match(md, /A `saved:<key>` source is refused \(exit 3\) when that saved answer asks something else than the field/);
  assert.doesNotMatch(md, /one list of unanswered fields shown with the batch/);
});

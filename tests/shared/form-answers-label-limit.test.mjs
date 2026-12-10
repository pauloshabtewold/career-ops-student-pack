// lib/shared/form-answers.mjs readLimit on labels that put the unit before the number (review 2026-12-10, RS-7):
// "Character limit: 500", "Maximum characters: 1000", "Word limit: 150". Pure functions; fake data only.
//
// Run:  node --test tests/shared/form-answers-label-limit.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readLimit } from '../../lib/shared/form-answers.mjs';

test('a limit worded unit first is read', () => {
  assert.deepEqual(readLimit({ label: 'Why us (Character limit: 500)' }), { words: null, chars: 500 });
  assert.deepEqual(readLimit({ label: 'Tell us about a project', hint: 'Maximum characters: 1000' }), { words: null, chars: 1000 });
  assert.deepEqual(readLimit({ label: 'Summary', hint: 'Max. characters 1,500' }), { words: null, chars: 1500 });
  assert.deepEqual(readLimit({ label: 'Why Globex? Word limit: 150' }), { words: 150, chars: null });
  assert.deepEqual(readLimit({ label: 'Essay (maximum words: 300)' }), { words: 300, chars: null });
  assert.deepEqual(readLimit({ label: 'Essay', hint: 'Word count limit of 250' }), { words: 250, chars: null });
});

test('the page maxlength still wins when it is smaller, and a unit with no limit word is not a limit', () => {
  assert.deepEqual(readLimit({ label: 'Why us (Character limit: 500)', maxlength: 400 }), { words: null, chars: 400 });
  assert.deepEqual(readLimit({ label: 'Describe it in your own words: 3 examples' }), { words: null, chars: null });
  assert.deepEqual(readLimit({ label: 'Special characters: 2 allowed in the username' }), { words: null, chars: null });
});

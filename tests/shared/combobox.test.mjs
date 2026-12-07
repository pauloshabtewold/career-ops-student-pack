// lib/shared/combobox.mjs: which option a value picks. Pure function; fake data only.
//
// Run:  node --test tests/shared/combobox.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickComboboxOption } from '../../lib/shared/combobox.mjs';

// M-001-S1
test('M-001-S1 normal: pickComboboxOption takes the exact label, else the single whole-word hit', () => {
  assert.equal(pickComboboxOption(['Yes', 'No'], ' yes '), 0);
  assert.equal(pickComboboxOption(['United States', 'Canada'], 'canada'), 1);
  assert.equal(pickComboboxOption(['I am a U.S. citizen', 'I am not a U.S. citizen', 'Other'], 'other'), 2);
  assert.equal(pickComboboxOption(['LinkedIn (social)', 'Indeed'], 'LinkedIn'), 0);
});

// M-001-S6
test('M-001-S6 edge: an empty value, two whole-word hits or a substring-only hit picks nothing', () => {
  assert.equal(pickComboboxOption(['Yes', 'No'], ''), -1);
  assert.equal(pickComboboxOption(['Yes', 'No'], '   '), -1);
  assert.equal(pickComboboxOption([], 'Yes'), -1);
  assert.equal(pickComboboxOption(['Yes, full time', 'Yes, part time'], 'yes'), -1);
  assert.equal(pickComboboxOption(['Female'], 'Male'), -1);
  assert.equal(pickComboboxOption(['Australia'], 'US'), -1);
});

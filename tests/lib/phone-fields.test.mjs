// The contact step of an Easy Apply form: "Mobile phone number" (phoneNumber) fills from candidate.phone, and "Phone
// country code" fills only from what the profile holds (an explicit country, a saved code, or the code the phone is
// written with); with none of those it is asked, never guessed. Synthetic form and profiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapField } from '../../lib/ats-fields.mjs';
import { answerFor, resolveFields } from '../../scripts/fill-plan.mjs';

const COUNTRIES = ['United States (+1)', 'Canada (+1)'];
const CONTACT = [
  { id: 'ea-email-1', name: 'email', label: 'Email address', type: 'email', required: true },
  { id: 'ea-phone-country-1', name: 'phoneCountryCode', label: 'Phone country code', type: 'select', required: true, options: COUNTRIES },
  { id: 'ea-phone-1', name: 'phoneNumber', label: 'Mobile phone number', type: 'tel', required: true },
];
const PAGE = 'http://127.0.0.1:4599/easy-apply/1';
const ctxOf = (candidate, extra = {}) => ({ candidate: { email: 'fixture@example.com', ...candidate }, answers: {}, ...extra });
const resolved = (ctx, fields = CONTACT) => {
  const out = resolveFields({ url: PAGE, fields }, ctx);
  return { values: Object.fromEntries(out.fields.map((f) => [f.name, f.value])), unknown: out.unknown };
};

test('the phone and country code fields map by label, and by name only when they have no label', () => {
  assert.equal(mapField({ label: 'Mobile phone number *', type: 'tel' }).key, 'candidate.phone');
  assert.equal(mapField({ name: 'phoneNumber', label: '', type: 'tel' }).key, 'candidate.phone');
  assert.equal(mapField({ label: 'Phone country code', type: 'select' }).key, 'candidate.phone_country_code');
  assert.equal(mapField({ name: 'phoneCountryCode', label: '', type: 'select' }).key, 'candidate.phone_country_code');
  assert.equal(mapField({ name: 'phoneNumber', label: 'Emergency contact phone', type: 'tel' }).key, null);
  const learned = { _any: { '': 'candidate.email' } };
  assert.equal(mapField({ name: 'phoneNumber', label: '', type: 'tel' }, { learned }).key, 'candidate.email');
});

test('the contact step fills the phone and picks the country from the explicit country', () => {
  const { values, unknown } = resolved(ctxOf({ phone: '+1 312 555 0100' }, { location: { country: 'United States' } }));
  assert.equal(values.phoneNumber, '+1 312 555 0100');
  assert.equal(values.phoneCountryCode, 'United States (+1)');
  assert.deepEqual(unknown, []);
});

test('with no explicit country the code is asked: +1 names two countries, and a bare phone names none', () => {
  for (const phone of ['+1 312 555 0100', '(312) 555-0100']) {
    const { values, unknown } = resolved(ctxOf({ phone }));
    assert.equal(values.phoneNumber, phone);
    assert.equal(values.phoneCountryCode, undefined);
    assert.deepEqual(unknown, ['Phone country code']);
  }
});

test('the code comes only from profile data: a saved answer, the explicit country, or the prefix of the phone', () => {
  const v = (candidate, extra) => answerFor('candidate.phone_country_code', ctxOf(candidate, extra));
  assert.equal(v({ phone: '+44 20 7946 0000' }), '+44');
  assert.equal(v({ phone: '+44-20-7946-0000' }), '+44');
  assert.equal(v({ phone: '+442079460000' }), undefined, 'no separator: where the code ends is unknown');
  assert.equal(v({ phone: '312 555 0100' }), undefined);
  assert.equal(v({}), undefined);
  assert.equal(v({ phone: '312 555 0100' }, { location: { country: 'Canada' } }), 'Canada');
  assert.equal(v({ phone: '+1 312 555 0100', country: 'Canada' }), 'Canada (+1)');
  assert.equal(v({ phone: '312 555 0100' }, { answers: { phone_country_code: '+1' } }), '+1');
  assert.equal(v({ phone: '+44 20 7946 0000' }, { answers: { questions: { 'phone country code': 'Canada (+1)' } } }), 'Canada (+1)');
});

test('an answer saved for the label of a labelled field wins over its name', () => {
  const ctx = ctxOf({ phone: '+1 312 555 0100' }, { location: { country: 'United States' }, answers: { questions: { 'country code': 'Canada (+1)' } } });
  const { values } = resolved(ctx, [{ id: 'cc', name: 'phoneCountryCode', label: 'Country code', type: 'select', required: true, options: COUNTRIES }]);
  assert.equal(values.phoneCountryCode, 'Canada (+1)');
});

test('a text box for the code takes the code alone, or is asked', () => {
  const box = (ctx) => resolved(ctx, [{ id: 'cc', name: 'cc', label: 'Phone country code', type: 'text', required: true }]);
  assert.equal(box(ctxOf({ phone: '+1 312 555 0100' }, { location: { country: 'United States' } })).values.cc, '+1');
  const asked = box(ctxOf({ phone: '312 555 0100' }, { location: { country: 'Canada' } }));
  assert.equal(asked.values.cc, undefined);
  assert.deepEqual(asked.unknown, ['Phone country code']);
});

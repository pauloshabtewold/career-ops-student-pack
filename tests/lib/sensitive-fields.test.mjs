// SSN, card and bank fields on the fill path: resolveFields gives them no value and lists them as blocked. Fake labels
// only.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const URL_GH = 'https://boards.greenhouse.io/examplerobotics/jobs/1001';
const SENSITIVE = [
  { label: 'Social Security Number', name: 'ssn', type: 'text' },
  { label: 'Card number', name: 'cardnumber', type: 'text' },
  { label: 'CVV', name: 'cvv', type: 'text' },
  { label: 'Expiry', name: 'exp', type: 'text' },
  { label: 'Bank account number', name: 'acct', type: 'text' },
  { label: 'Routing number', name: 'routing', type: 'text' },
  { label: 'Name on card', name: 'ccname', type: 'text', autocomplete: 'cc-name' },
];

test('M-002 resolveFields never fills a sensitive field and lists it as blocked, not as an unknown question', async () => {
  const { resolveFields } = await import('../../scripts/fill-plan.mjs');
  const answers = { questions: { 'social security number': '000-00-0000', 'card number': '4111' } };
  const res = resolveFields({ url: URL_GH, fields: [{ label: 'Email', name: 'email', type: 'email' }, ...SENSITIVE] }, { answers, candidate: { email: 'casey.sample@example.com' } });
  for (const f of SENSITIVE) assert.equal(res.fields.find((x) => x.name === f.name).value, undefined, f.label);
  assert.deepEqual(res.blocked, SENSITIVE.map((f) => f.label));
  assert.deepEqual(res.unknown, []);
  assert.equal(res.fields.find((x) => x.name === 'email').value, 'casey.sample@example.com');
});

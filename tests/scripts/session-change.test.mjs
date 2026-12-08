// scripts/session-fill.mjs change and page-script: a change the student texts updates the plan field with that label
// (source user, plan.session marked, session.commit dropped), and with --save rule also the saved rule; a protected
// question never becomes a rule and a refused save writes nothing. page-script prints the in-page fill for the plan's
// valued fields and leaves out the resume slot. Fake data only.
//
// Run:  node --test tests/scripts/session-change.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BATCH, sessionRoot } from '../helpers/session-fill-fixture.mjs';

const ITEM = [BATCH, '1'];
const profileOf = (r) => readFileSync(join(r.root, 'config', 'profile.yml'), 'utf8');

test('change updates the plan field, marks the session and drops the commit; --save rule also saves the rule', async () => {
  const r = sessionRoot();
  try {
    const label = 'Do you have relatives employed at Example Robotics?';
    assert.equal(await r.run(['change', ...ITEM, '--label', label, '--value', 'No', '--save', 'rule', '--category', 'relatives', '--yes']), 0, r.lines.join('\n'));
    const plan = r.read();
    const field = plan.fields.find((f) => f.label === label);
    assert.deepEqual([field.value, field.source], ['No', 'user']);
    assert.ok(plan.session.changed && plan.session.fields.includes(label));
    assert.equal(plan.session.commit, undefined);
    assert.match(profileOf(r), /relatives: ["']?No["']?\n/);
  } finally {
    r.cleanup();
  }
});

test('change refuses a rule for a protected question, an unknown label and a bad --save, writing nothing', async () => {
  const r = sessionRoot();
  try {
    const before = r.text();
    const profile = profileOf(r);
    assert.equal(await r.run(['change', ...ITEM, '--label', 'Citizenship Status', '--value', 'Other', '--save', 'rule', '--category', 'relatives', '--yes']), 2);
    assert.ok(r.lines.some((l) => /protected question; it never becomes a rule/.test(l)), r.lines.join('\n'));
    assert.equal(await r.run(['change', ...ITEM, '--label', 'Favorite color', '--value', 'Blue']), 3);
    await assert.rejects(r.run(['change', ...ITEM, '--label', 'School', '--value', 'X', '--save', 'maybe']), /--save takes exact, rule or handle/);
    assert.equal(r.text(), before);
    assert.equal(profileOf(r), profile);
  } finally {
    r.cleanup();
  }
});

test('page-script prints the in-page fill for valued fields and never the resume slot', async () => {
  const r = sessionRoot();
  try {
    assert.equal(await r.run(['page-script', ...ITEM]), 0);
    const script = r.lines.join('\n');
    assert.ok(script.startsWith('(() => {'));
    assert.ok(script.includes('"selector":"#first_name"'));
    assert.equal(script.includes('#resume'), false);
  } finally {
    r.cleanup();
  }
});

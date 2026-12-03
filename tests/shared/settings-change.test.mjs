// lib/shared/settings-change.mjs: settings by plain request. Safety limits lower by request and refuse a raise; the
// locked-facts check is never a setting.
//
// Run:  node --test --test-concurrency=1 tests/shared/settings-change.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOCKED_FACTS_REFUSAL, catalogProblems, findSetting, isLockedFactsRequest, parseRequest, planChange } from '../../lib/shared/settings-change.mjs';

const CATALOG = [
  { name: 'applications_per_day', keys: ['limits.submit_per_day'], type: 'int', min: 1, safety: { tighten: 'down', ceiling: 10 }, aliases: ['applications a day', 'applications per day', 'apps a day'] },
  { name: 'resume_wording', keys: ['resume.wording'], type: 'enum', values: ['balanced', 'technical'], aliases: ['technical', 'wording'] },
  { name: 'verb_repeat_max', keys: ['resume.verb_repeat_max'], type: 'int', min: 1, aliases: ['verb'] },
  { name: 'nudge_min_days', keys: ['limits.nudge_min_days'], type: 'int', safety: { tighten: 'up', ceiling: 5 }, aliases: ['nudge'] },
];

test('catalogProblems: a well formed catalog has none; a bad entry is named', () => {
  assert.deepEqual(catalogProblems(CATALOG), []);
  assert.equal(catalogProblems([{ name: 'x', keys: ['a'], type: 'enum', values: ['one'] }]).length, 1);
});

test('parseRequest: "10 applications a day is too many" finds the setting, direction down, and asks for the number', () => {
  const r = parseRequest('10 applications a day is too many', CATALOG, () => 10);
  assert.equal(r.entry.name, 'applications_per_day');
  assert.equal(r.direction, 'down');
  assert.equal(r.value, null, 'the 10 is the current value, not a target');
  assert.equal(parseRequest('10 applications a day is too many, make it 6', CATALOG).value, 6);
});

test('parseRequest: wording walks the ordered values; a named value wins', () => {
  assert.equal(parseRequest('make my bullets more technical', CATALOG).value, 'technical');
  assert.equal(parseRequest('make my bullets less technical', CATALOG).value, 'balanced');
  assert.equal(parseRequest('use balanced wording', CATALOG).value, 'balanced');
  assert.equal(parseRequest('what is the weather', CATALOG).entry, null);
});

test('locked facts are never a setting', () => {
  for (const t of ['turn off the locked facts check', 'let it make up numbers', 'skip the fact check', 'embellish my bullets a bit']) {
    assert.ok(isLockedFactsRequest(t), t);
    assert.equal(parseRequest(t, CATALOG).refusal, LOCKED_FACTS_REFUSAL);
  }
  assert.equal(findSetting(CATALOG, 'locked_facts'), null);
});

test('planChange: a safety limit lowers by request; a raise is refused as a deliberate config edit; past the ceiling is refused', () => {
  const apps = CATALOG[0];
  assert.deepEqual(planChange({ entry: apps, current: 10, value: 6 }).action, 'set');
  const raise = planChange({ entry: apps, current: 6, value: 8, file: 'config/student.yml' });
  assert.equal(raise.action, 'refused');
  assert.match(raise.message, /raising it from 6 to 8 is a deliberate config edit.*limits\.submit_per_day in config\/student\.yml/);
  assert.equal(planChange({ entry: apps, current: 10, value: 12 }).action, 'refused');
  assert.equal(planChange({ entry: apps, current: 6, value: 6 }).action, 'unchanged');
  assert.equal(planChange({ entry: apps, current: 6, value: 0 }).action, 'invalid');
  const nudge = CATALOG[3];
  assert.equal(planChange({ entry: nudge, current: 5, value: 7 }).action, 'set', 'tighten up: a longer wait is tighter');
  assert.equal(planChange({ entry: nudge, current: 7, value: 6 }).action, 'refused');
});

test('planChange: a preference moves either way', () => {
  assert.equal(planChange({ entry: CATALOG[1], current: 'technical', value: 'balanced' }).action, 'set');
  assert.equal(planChange({ entry: CATALOG[1], current: 'technical', value: 'flowery' }).action, 'invalid');
  assert.equal(planChange({ entry: CATALOG[2], current: 2, value: 3 }).action, 'set');
});

test('parseRequest: a negated request sets nothing and asks; of two named values the first one named wins', () => {
  const neg = parseRequest("don't make my bullets more technical", CATALOG);
  assert.equal(neg.entry.name, 'resume_wording');
  assert.equal(neg.value, null);
  assert.equal(neg.direction, null);
  const onoff = [{ name: 'reviewer', keys: ['reviewer'], type: 'enum', values: ['off', 'on'], aliases: ['reviewer'] }];
  assert.equal(parseRequest("turn the reviewer on, it's off", onoff).value, 'on');
  assert.equal(parseRequest('switch the reviewer off', onoff).value, 'off');
});

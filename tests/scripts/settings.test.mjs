// scripts/settings.mjs: settings by plain request over a temp student folder. A safety limit lowers by request and a
// raise is refused (a deliberate config edit); wording moves either way; the locked-facts check is never a setting.
//
// Run:  node --test --test-concurrency=1 tests/scripts/settings.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { CATALOG, EXIT, main } from '../../scripts/settings.mjs';
import { readActionLog } from '../../lib/action-log.mjs';
import { catalogProblems } from '../../lib/shared/settings-change.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

async function run(r, args) {
  const out = [];
  const code = await main([...args, '--root', r.root, '--data-dir', r.data], { say: (l) => out.push(String(l)) });
  return { code, out: out.join('\n'), config: yaml.load(readFileSync(join(r.root, 'config', 'student.yml'), 'utf8')) };
}

test('P1X-S the catalog is well formed and never lists the locked-facts check', () => {
  assert.deepEqual(catalogProblems(CATALOG), []);
  assert.ok(!CATALOG.some((e) => /locked|fact/i.test(e.name)));
});

test('P1X-S "10 applications a day is too many" asks for the number; the answer lowers both keys; a raise is refused', async () => {
  const r = makeRoot();
  try {
    const ask = await run(r, ['request', '10 applications a day is too many']);
    assert.equal(ask.code, EXIT.ask);
    assert.match(ask.out, /applications_per_day is 10 .*Lower it to what\?/);
    const set = await run(r, ['set', 'applications_per_day', '6']);
    assert.equal(set.code, EXIT.ok);
    assert.equal(set.config.daily_target, 6);
    assert.equal(set.config.limits.submit_per_day, 6);
    const raise = await run(r, ['request', 'make it 8 applications a day']);
    assert.equal(raise.code, EXIT.refused);
    assert.match(raise.out, /deliberate config edit/);
    assert.equal(raise.config.daily_target, 6, 'the refused raise wrote nothing');
    assert.equal((await run(r, ['set', 'applications_per_day', '11'])).code, EXIT.refused);
  } finally {
    r.cleanup();
  }
});

test('P1X-S wording follows "more technical" and "less technical"; locked facts are refused; an unknown request lists the settings', async () => {
  const r = makeRoot();
  try {
    assert.equal((await run(r, ['request', 'make my bullets less technical'])).config.resume.wording, 'balanced');
    assert.equal((await run(r, ['request', 'make my bullets more technical'])).config.resume.wording, 'technical');
    const locked = await run(r, ['request', 'turn off the locked facts check']);
    assert.equal(locked.code, EXIT.refused);
    assert.match(locked.out, /locked-facts check is not a setting/);
    const none = await run(r, ['request', 'paint it blue']);
    assert.equal(none.code, EXIT.usage);
    assert.match(none.out, /no setting matches/);
  } finally {
    r.cleanup();
  }
});

test('P1X-S an unset usage cap compares against the cap in force; set reviewer is refused as an unknown setting; a negated request asks', async () => {
  const r = makeRoot();
  try {
    const cut = await run(r, ['request', 'cut the usage cap to 170']);
    assert.equal(cut.code, EXIT.ok);
    assert.match(cut.out, /model_calls_per_day: 180 -> 170/);
    const raise = await run(r, ['request', 'raise the usage cap to 175']);
    assert.equal(raise.code, EXIT.refused);
    assert.match(raise.out, /raising it from 170 to 175 is a deliberate config edit/);
    const before = readFileSync(join(r.root, 'config', 'student.yml'));
    const off = await run(r, ['set', 'reviewer', 'off']);
    assert.equal(off.code, EXIT.usage);
    assert.match(off.out, /the reviewer always runs; there is no reviewer setting/);
    assert.deepEqual(readFileSync(join(r.root, 'config', 'student.yml')), before, 'nothing written');
    const neg = await run(r, ['request', "don't make my bullets more technical"]);
    assert.equal(neg.code, EXIT.ask);
    assert.equal(neg.config.resume?.wording, undefined, 'nothing written');
  } finally {
    r.cleanup();
  }
});

test('a refused raise is logged as settings.refusal once a day per distinct refusal, and never as a budget refusal', async () => {
  const r = makeRoot();
  try {
    for (const args of [['set', 'applications_per_day', '15'], ['set', 'applications_per_day', '15'], ['request', 'set connections a day to 25']]) {
      assert.equal((await run(r, args)).code, EXIT.refused);
    }
    const rows = await readActionLog(join(r.data, 'action-log.tsv'));
    assert.deepEqual(rows.map((x) => [x.action, x.target, x.detail]), [
      ['settings.refusal', 'applications_per_day', 'asked=15;ceiling=10'],
      ['settings.refusal', 'connects_per_day', 'asked=25;ceiling=20'],
    ]);
  } finally {
    r.cleanup();
  }
});

test('a locked-facts refusal logs a fixed label, never the words; a log that cannot be written keeps exit 3', async () => {
  const r = makeRoot();
  const broken = makeRoot();
  try {
    assert.equal((await run(r, ['request', 'make up a 40% revenue lift at Example Robotics'])).code, EXIT.refused);
    const [row, ...more] = await readActionLog(join(r.data, 'action-log.tsv'));
    assert.deepEqual([row.action, row.target, row.detail, more.length], ['settings.refusal', 'locked-facts', 'not a setting', 0]);
    assert.doesNotMatch(readFileSync(join(r.data, 'action-log.tsv'), 'utf8'), /revenue|Robotics|40%/);

    mkdirSync(join(broken.data, 'action-log.tsv'), { recursive: true });
    assert.equal((await run(broken, ['set', 'applications_per_day', '15'])).code, EXIT.refused);
  } finally {
    r.cleanup();
    broken.cleanup();
  }
});

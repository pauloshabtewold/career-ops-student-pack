// SYNTHETIC FIXTURE data only. Every field preset has a fake test resume under tests/fixtures/resumes/, so proof runs
// and tests can use a resume from the student's own field. Each is synthetic (header, example.edu address, 555 number)
// and parses into a bank the fill check can read: a thin one gets the guided intake, a fuller one targeted questions.
//
// Run:  node --test --test-concurrency=1 tests/presets/fixture-resumes.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { bankFromCv } from '../../lib/shared/bullet-bank.mjs';
import { fillCheck } from '../../lib/shared/fill-check.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

// Preset -> fake resume file(s). engineering-mech-elec covers two fields, so it has one of each.
export const FIXTURE_RESUMES = Object.freeze({
  accounting: ['accounting.md'],
  consulting: ['consulting.md'],
  cybersecurity: ['cybersecurity.md'],
  education: ['education.md'],
  'engineering-mech-elec': ['mechanical.md', 'electrical.md'],
  'finance-economics': ['finance.md'],
  healthcare: ['healthcare.md'],
  'marketing-business': ['marketing.md'],
  'mis-business-analytics': ['mis.md'],
  nursing: ['nursing.md'],
  'policy-government': ['policy.md'],
  'software-cs': ['cs.md'],
  'statistics-math-actuarial': ['statistics.md'],
  'supply-chain-operations': ['supply-chain.md'],
  'trades-operations': ['trades.md'],
});

const presets = readdirSync(join(PACK_ROOT, 'presets')).filter((f) => f.endsWith('.yml') && !['OWNERS.yml', 'byo-employer-list.yml'].includes(f)).map((f) => f.replace(/\.yml$/, ''));

test('P1X-F every field preset has a fake test resume', () => {
  assert.ok(presets.length >= 12, presets.join(', '));
  assert.deepEqual(presets.filter((p) => !FIXTURE_RESUMES[p]), []);
});

for (const [preset, files] of Object.entries(FIXTURE_RESUMES)) {
  for (const file of files) {
    test(`P1X-F ${preset}: ${file} is synthetic and gets fill questions on a short page`, () => {
      const path = join(PACK_ROOT, 'tests', 'fixtures', 'resumes', file);
      assert.ok(existsSync(path), path);
      const cv = readFileSync(path, 'utf8');
      assert.match(cv, /^<!-- SYNTHETIC FIXTURE/);
      assert.match(cv, /@example\.edu/);
      assert.match(cv, /\d{3}-555-01\d\d/);
      assert.match(cv, /^## Education$/m);
      const bank = bankFromCv(cv);
      assert.ok(bank.bullets.length >= 1, 'at least one banked bullet');
      const r = fillCheck({ fill: 0.5, pages: 1, cvText: cv, bank });
      assert.ok(['intake', 'short'].includes(r.status), r.status);
      assert.ok(r.questions.length >= 3, JSON.stringify(r.questions));
      if (bank.bullets.length < 4) assert.match(r.questions[0], /^Education:/);
    });
  }
}

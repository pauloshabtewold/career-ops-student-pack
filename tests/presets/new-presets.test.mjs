// M-001-S16: the education, healthcare and trades-operations presets validate with their seeds, title rules and
// sources, appear in the preset catalog (presets/ and the audit table) and have an OWNERS.yml row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { SEED_PROVIDER_IDS, UNVERIFIED_PROVIDERS, effectiveTitleRules, loadMerged, loadPreset, toUpstreamTerms } from '../../lib/presets.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const NEW = ['education', 'healthcare', 'trades-operations'];
const owners = () => yaml.load(readFileSync(join(PACK_ROOT, 'presets', 'OWNERS.yml'), 'utf8'));
const auditIds = () => readFileSync(join(PACK_ROOT, 'docs', 'preset-audit.md'), 'utf8').split('\n').filter((l) => l.startsWith('| ')).map((l) => l.split('|')[1].trim());

for (const id of NEW) {
  test(`M-001-S16 ${id} validates with 50 to 150 unique https seeds, title rules and sources`, () => {
    const p = loadPreset(id);
    assert.equal(p.id, id);
    assert.ok(p.seed_employers.length >= 50 && p.seed_employers.length <= 150, `${p.seed_employers.length} seeds`);
    const names = new Set();
    const urls = new Set();
    for (const e of p.seed_employers) {
      assert.match(e.careers_url, /^https:\/\//, e.name);
      assert.ok(!names.has(e.name.toLowerCase()), `duplicate name ${e.name}`);
      assert.ok(!urls.has(e.careers_url), `duplicate url ${e.careers_url}`);
      names.add(e.name.toLowerCase());
      urls.add(e.careers_url);
      if (e.provider) assert.ok(SEED_PROVIDER_IDS.includes(e.provider), `${e.name} provider ${e.provider}`);
      if (UNVERIFIED_PROVIDERS.includes(e.provider)) assert.equal(e.unverified, true, `${e.name} ships unverified`);
    }
    assert.ok(p.title_rules.include.length > 0, 'title_rules.include');
    assert.ok(p.sources && Object.keys(p.sources).length > 0, 'sources');
    for (const re of [...p.title_rules.include, ...(p.title_rules.exclude ?? [])]) assert.doesNotThrow(() => new RegExp(re, 'i'), re);
  });

  test(`M-001-S16 ${id} is in the catalog and has an OWNERS.yml row`, () => {
    const ids = readdirSync(join(PACK_ROOT, 'presets')).filter((f) => f.endsWith('.yml')).map((f) => f.slice(0, -4));
    assert.ok(ids.includes(id), 'presets/ file');
    const row = owners()[id];
    assert.ok(row?.owner && /^\d{4}-\d{2}-\d{2}$/.test(String(row.last_reviewed)), `OWNERS.yml row ${JSON.stringify(row)}`);
    assert.ok(auditIds().includes(id), 'preset-audit.md row');
  });
}

test('M-001-S16 the new presets merge with a named preset', () => {
  const merged = loadMerged(['nursing', 'healthcare']);
  assert.ok(merged.seed_employers.length >= loadPreset('healthcare').seed_employers.length);
});

// Review S5: with several presets chosen, one preset's exclude never drops a title another chosen preset includes.
test('nursing plus healthcare keeps RN and pharmacy-technician titles while each preset still drops its own excludes', () => {
  const rules = effectiveTitleRules(loadMerged(['nursing', 'healthcare']), {});
  const match = (patterns, title) => patterns.some((p) => new RegExp(p, 'i').test(title));
  const passes = (title) => match(rules.include, title) && !match(rules.exclude, title);
  assert.ok(passes('Graduate Nurse Residency Program - RN'));
  assert.ok(passes('Pharmacy Technician Intern'));
  assert.ok(passes('Clinical Laboratory Assistant'));
  assert.ok(!passes('Nurse Practitioner Fellowship'), "nursing's own exclude still applies");
  assert.ok(!passes('Travel RN'), 'an exclude no other preset includes still applies');
  assert.ok(!passes('Staff Pharmacist'), "healthcare's pharmacist exclude still applies");
  // Alone, each preset keeps its plain excludes, which the interview writes as upstream title_filter negatives.
  assert.ok(loadMerged(['healthcare']).title_rules.exclude.includes('nurse'));
  const terms = rules.exclude.flatMap((p) => toUpstreamTerms(p).terms);
  assert.ok(!terms.includes('nurse') && !terms.includes('pharmac'), 'no upstream negative drops the other preset\'s titles');
  assert.ok(terms.includes('travel'));
});

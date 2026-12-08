// Assumed: scripts/preset-portals.mjs exports presetPortals(id) -> YAML string, and as a CLI
// (`node scripts/preset-portals.mjs <id>`) prints that string to stdout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { presetPortals } from '../../scripts/preset-portals.mjs';
import { UNVERIFIED_NOTE, loadPreset } from '../../lib/presets.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const NAMED = readdirSync(join(PACK_ROOT, 'presets')).filter((f) => f.endsWith('.yml') && f !== 'OWNERS.yml').map((f) => f.slice(0, -4)).filter((id) => id !== 'byo-employer-list').sort();

function check(id, text) {
  const doc = yaml.load(text);
  const seeds = loadPreset(id).seed_employers;
  assert.ok(Array.isArray(doc.tracked_companies), id);
  assert.equal(doc.tracked_companies.length, seeds.length, id);
  doc.tracked_companies.forEach((e, i) => {
    const { watch_only: _w, unverified, ...seed } = seeds[i];
    assert.deepEqual(e, { ...seed, enabled: unverified !== true }, `${id} entry ${i}`);
  });
  const comments = text.split('\n').filter((l) => l.startsWith('#'));
  assert.deepEqual(comments, seeds.filter((s) => s.unverified === true).map((s) => `# ${s.name}: ${UNVERIFIED_NOTE}`), `${id} comment lines`);
}

// M-006-S10 (M-001-S8: NAMED follows the presets/ directory scan)
for (const id of NAMED) {
  test(`M-006-S10 CLI prints tracked_companies YAML for ${id}`, () => {
    const out = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'preset-portals.mjs'), id], { cwd: PACK_ROOT, encoding: 'utf8', timeout: 60000 });
    assert.equal(out.status, 0, out.stderr);
    check(id, out.stdout);
  });
}

test('M-006-S10 presetPortals(id) returns the same YAML', async () => {
  check('software-cs', String(await presetPortals('software-cs')));
});

// M-006-S11
test('M-006-S11 every resume fixture is marked SYNTHETIC FIXTURE with example emails and 555-01xx numbers', () => {
  const dir = join(PACK_ROOT, 'tests', 'fixtures', 'resumes');
  const files = readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
  assert.deepEqual(files, ['accounting.md', 'consulting.md', 'cs.md', 'cybersecurity.md', 'education.md', 'electrical.md', 'finance.md', 'healthcare.md', 'marketing.md', 'mechanical.md', 'mis.md', 'nursing.md', 'policy.md', 'statistics.md', 'supply-chain.md', 'trades.md']);
  for (const f of files) {
    const text = readFileSync(join(dir, f), 'utf8');
    assert.ok(text.split('\n').slice(0, 5).join('\n').includes('SYNTHETIC FIXTURE'), `${f} marker`);
    const emails = [...text.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)];
    assert.ok(emails.length > 0, `${f} has an email`);
    for (const m of emails) assert.match(m[1], /^(example\.(com|org|net|edu))$/i, `${f} email domain`);
    const phones = [...text.matchAll(/(?<![\w.-])(?:\+?1[ .-]?)?\(?([2-9]\d{2})\)?[ .-](\d{3})[ .-](\d{4})(?![\w-])/g)];
    assert.ok(phones.length > 0, `${f} has a phone`);
    for (const m of phones) assert.ok(m[2] === '555' && /^01\d\d$/.test(m[3]), `${f} phone ${m[0]}`);
  }
});

// W-019
test('W-019 presetPortals passes a seed provider and its config through to portals.yml', async () => {
  const doc = yaml.load(String(await presetPortals('accounting')));
  const crowe = doc.tracked_companies.find((e) => e.name === 'Crowe');
  assert.equal(crowe.provider, 'phenom');
  assert.deepEqual(crowe.phenom, { lang: 'en_us', country: 'us' });
  assert.equal(crowe.enabled, true);
  const mis = yaml.load(String(await presetPortals('mis-business-analytics')));
  const ibm = mis.tracked_companies.find((e) => e.name === 'IBM');
  assert.equal(ibm.provider, 'ibm');
  assert.equal(ibm.enabled, true);
  // A watch-only seed carries no provider key at all.
  assert.equal('provider' in doc.tracked_companies.find((e) => e.name === 'Eide Bailly'), false);
  // W-028: watch_only is pack metadata and never reaches portals.yml.
  assert.ok(doc.tracked_companies.every((e) => !('watch_only' in e)));
});

// W-029
test('W-029 presetPortals passes max_response_mb through to portals.yml as a number', async () => {
  const doc = yaml.load(String(await presetPortals('software-cs')));
  const openai = doc.tracked_companies.find((e) => e.name === 'OpenAI');
  assert.equal(typeof openai.max_response_mb, 'number');
  assert.ok(openai.max_response_mb > 10);
  assert.ok(doc.tracked_companies.filter((e) => !['OpenAI', 'Shield AI', 'Anduril'].includes(e.name)).every((e) => !('max_response_mb' in e)));
});

// M-001-S26
test('M-001-S26 an unverified seed prints enabled: false under its comment line and a verified seed prints enabled: true', async () => {
  const text = String(await presetPortals('nursing'));
  const doc = yaml.load(text);
  const seeds = loadPreset('nursing').seed_employers;
  const unverified = seeds.filter((s) => s.unverified === true);
  assert.ok(unverified.length > 0, 'nursing carries unverified seeds');
  const lines = text.split('\n');
  const firstEntry = lines.findIndex((l) => l.startsWith('tracked_companies:'));
  assert.deepEqual(lines.slice(0, firstEntry), unverified.map((s) => `# ${s.name}: unverified, verify robots + no sign-in before enabling`));
  for (const s of unverified) {
    const e = doc.tracked_companies.find((x) => x.name === s.name);
    assert.equal(e.enabled, false, s.name);
    assert.equal('unverified' in e, false, `${s.name} unverified key is pack-only`);
  }
  const verified = doc.tracked_companies.find((x) => x.name === seeds.find((s) => !s.unverified && !s.watch_only).name);
  assert.equal(verified.enabled, true);
});

test('M-001-S26 watch_only seeds still print without the watch_only key', async () => {
  const doc = yaml.load(String(await presetPortals('policy-government')));
  for (const e of doc.tracked_companies) assert.equal('watch_only' in e, false, e.name);
});

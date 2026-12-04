// lib/shared/portals-block.mjs: the marked tracked_companies block changes and nothing outside it does; a list at any
// indent (column 0 included) takes the block at its own indent; a validate hook that refuses leaves the file
// byte-identical.
//
// Run:  node --test --test-concurrency=1 tests/shared/portals-block.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { blockLines, upsertPortalsBlock, writePortalsBlockFile } from '../../lib/shared/portals-block.mjs';
import { portalsTextProblem } from '../../lib/portals-check.mjs';

const entry = (name, url) => [`  - name: ${JSON.stringify(name)}`, `    careers_url: ${url}`, '    enabled: true'];
const NEW = entry('Kestrel Data', 'https://job-boards.greenhouse.io/kestreldata');

function withFile(text, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'pack-portals-block-'));
  try {
    const file = join(dir, 'portals.yml');
    writeFileSync(file, text);
    return fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const names = (text) => yaml.load(text).tracked_companies.map((c) => c.name);

test('portals block: only the marked block changes; every line outside it stays byte-identical', () => {
  const head = '# my portals\ntitle_filter:\n  positive: ["intern"]  # keep this comment\n\ntracked_companies:\n  - name: Mine\n    careers_url: https://jobs.lever.co/mine\n';
  const tail = '  - name: Also Mine\n    careers_url: https://jobs.ashbyhq.com/alsomine\n\nlocation_filter:\n  allow: ["USA"]\n';
  const before = `${head}  # student-pack:start sweep_companies\n${entry('Old', 'https://jobs.lever.co/old').join('\n')}\n  # student-pack:end sweep_companies\n${tail}`;
  withFile(before, (file) => {
    const res = writePortalsBlockFile(file, 'sweep_companies', 'tracked_companies', (text) => [...blockLines(text, 'sweep_companies'), ...NEW]);
    assert.deepEqual(res, { kept: false, changed: true });
    const after = readFileSync(file, 'utf8');
    assert.ok(after.startsWith(head), 'everything above the block is unchanged');
    assert.ok(after.endsWith(tail), 'everything below the block is unchanged');
    assert.deepEqual(names(after), ['Mine', 'Old', 'Kestrel Data', 'Also Mine']);
  });
});

test('portals block: a list at column 0 takes the block at column 0 and round-trips through js-yaml', () => {
  const before = 'tracked_companies:\n- name: A\n  careers_url: https://jobs.lever.co/a\n- name: B\n  careers_url: https://jobs.lever.co/b\nlocation_filter:\n  allow: ["USA"]\n';
  withFile(before, (file) => {
    writePortalsBlockFile(file, 'sweep_companies', 'tracked_companies', NEW);
    const once = readFileSync(file, 'utf8');
    assert.deepEqual(names(once), ['Kestrel Data', 'A', 'B']);
    assert.match(once, /^# student-pack:start sweep_companies\n- name: "Kestrel Data"\n {2}careers_url:/m);
    // The second write reads the column-0 block back and adds to it at the same indent.
    writePortalsBlockFile(file, 'sweep_companies', 'tracked_companies', (text) => [...blockLines(text, 'sweep_companies'), ...entry('Lumen Freight', 'https://jobs.lever.co/lumenfreight')]);
    const twice = readFileSync(file, 'utf8');
    assert.deepEqual(names(twice), ['Kestrel Data', 'Lumen Freight', 'A', 'B']);
    assert.equal(yaml.load(twice).location_filter.allow[0], 'USA');
  });
});

test('portals block: a 2-space list keeps its 2-space form, and blockLines hands lines back at the 2-space indent', () => {
  const before = 'tracked_companies:\n  - name: A\n    careers_url: https://jobs.lever.co/a\n';
  const res = upsertPortalsBlock(before, 'sweep_companies', 'tracked_companies', NEW);
  assert.match(res.text, /^ {2}# student-pack:start sweep_companies\n {2}- name: "Kestrel Data"/m);
  const col0 = upsertPortalsBlock('tracked_companies:\n- name: A\n', 'sweep_companies', 'tracked_companies', NEW).text;
  assert.deepEqual(blockLines(col0, 'sweep_companies'), NEW);
});

test('portals block: a validate hook that refuses leaves the file byte-identical and says why', () => {
  const before = 'tracked_companies:\n  - name: A\n    careers_url: https://jobs.lever.co/a\n';
  withFile(before, (file) => {
    const res = writePortalsBlockFile(file, 'sweep_companies', 'tracked_companies', NEW, 'student-pack', () => 'refused for the test');
    assert.deepEqual(res, { kept: false, changed: false, refused: 'refused for the test' });
    assert.equal(readFileSync(file, 'utf8'), before);
  });
});

test('portals block: portalsTextProblem refuses a text that does not parse or whose entry count is not old plus added', () => {
  const before = 'tracked_companies:\n  - name: A\n    careers_url: https://jobs.lever.co/a\n';
  const good = upsertPortalsBlock(before, 'sweep_companies', 'tracked_companies', NEW).text;
  assert.equal(portalsTextProblem(good, before, 1), null);
  assert.match(portalsTextProblem(good, before, 2), /would hold 2 entries, not 1 \+ 2/);
  // The fixed 2-space insert this module used to make under a column-0 list: js-yaml cannot read it.
  const broken = 'tracked_companies:\n  # student-pack:start sweep_companies\n  - name: "K"\n  # student-pack:end sweep_companies\n- name: A\n';
  assert.match(portalsTextProblem(broken, before, 1), /would not parse as YAML/);
  withFile(before, (file) => {
    const res = writePortalsBlockFile(file, 'sweep_companies', 'tracked_companies', NEW, 'student-pack', (after, old) => portalsTextProblem(after, old, 5));
    assert.match(res.refused, /not 1 \+ 5/);
    assert.equal(readFileSync(file, 'utf8'), before);
  });
});

test('portals block: a flow-style tracked_companies is kept and reported, with nothing written', () => {
  const before = 'tracked_companies: [{ name: A, careers_url: "https://jobs.lever.co/a" }]\n';
  withFile(before, (file) => {
    assert.deepEqual(writePortalsBlockFile(file, 'sweep_companies', 'tracked_companies', NEW), { kept: true, changed: false });
    assert.equal(readFileSync(file, 'utf8'), before);
  });
});

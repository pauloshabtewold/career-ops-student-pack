// lib/shared/ drift check: SHA256SUMS holds one '<sha256>  <name>' line per shared file (SHA256SUMS itself excluded),
// every line names an existing file with a matching hash, and every shared .mjs imports only node: specifiers and
// starts with the shared-module header. The personal repo keeps a byte-identical copy in local/v2/shared/.
//
// Run:  node --test --test-concurrency=1 tests/shared/manifest.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACK_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHARED = join(PACK_ROOT, 'lib', 'shared');
const MANIFEST = 'SHA256SUMS';
const HEADER = 'Shared module. Source of truth: career-ops-student-pack lib/shared/';

const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

// One problem line per drifted file; each line names the file (and both hashes on a mismatch).
function manifestProblems(dir) {
  const file = join(dir, MANIFEST);
  if (!existsSync(file)) return [`${MANIFEST}: missing in ${dir}`];
  const text = readFileSync(file, 'utf8');
  const problems = [];
  if (!text.endsWith('\n')) problems.push(`${MANIFEST}: does not end with a newline`);
  const entries = text.split('\n').filter((l) => l.length).map((l) => {
    const m = /^([0-9a-f]{64}) {2}(\S+)$/.exec(l);
    if (!m) problems.push(`${MANIFEST}: malformed line ${JSON.stringify(l)}`);
    return m ? { hash: m[1], name: m[2] } : null;
  }).filter(Boolean);
  const names = entries.map((e) => e.name);
  if (JSON.stringify(names) !== JSON.stringify([...names].sort())) problems.push(`${MANIFEST}: lines are not sorted by name`);
  const files = readdirSync(dir).filter((n) => n !== MANIFEST);
  for (const name of files) {
    const count = names.filter((n) => n === name).length;
    if (count !== 1) problems.push(`${name}: ${count} manifest lines, expected 1`);
  }
  for (const { hash, name } of entries) {
    if (!files.includes(name)) problems.push(`${name}: listed in ${MANIFEST} but no such file`);
    else if (sha(join(dir, name)) !== hash) problems.push(`${name}: sha256 ${sha(join(dir, name))} differs from manifest ${hash}`);
  }
  return problems;
}

function withCopy(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'pack-shared-'));
  try {
    cpSync(SHARED, dir, { recursive: true });
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// M-001-S1-vuak
test('M-001-S1-vuak normal: every lib/shared file matches its SHA256SUMS line and each shared .mjs imports only node: and carries the shared-module header', () => {
  assert.ok(existsSync(join(SHARED, MANIFEST)), `lib/shared/${MANIFEST} exists`);
  assert.ok(existsSync(join(SHARED, 'usage-cap.mjs')), 'lib/shared/usage-cap.mjs exists');
  assert.deepEqual(manifestProblems(SHARED), []);
  const listed = readFileSync(join(SHARED, MANIFEST), 'utf8').split('\n').filter(Boolean).map((l) => l.split('  ')[1]);
  assert.ok(listed.includes('usage-cap.mjs'), `usage-cap.mjs is listed: ${JSON.stringify(listed)}`);
  for (const name of readdirSync(SHARED).filter((n) => n.endsWith('.mjs'))) {
    const src = readFileSync(join(SHARED, name), 'utf8');
    assert.ok(src.slice(0, 400).includes(HEADER), `${name} starts with the shared-module header`);
    const specs = [...src.matchAll(/(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] ?? m[2]);
    for (const s of specs) assert.ok(s.startsWith('node:'), `${name} imports only node: specifiers, found ${s}`);
  }
});

// M-001-S2-vuak
test('M-001-S2-vuak error: an edited shared file or a shared file without a manifest line fails the drift check naming that file', () => {
  assert.ok(existsSync(join(SHARED, MANIFEST)), `lib/shared/${MANIFEST} exists`);
  withCopy((dir) => {
    assert.deepEqual(manifestProblems(dir), [], 'the untouched copy is clean');
    appendFileSync(join(dir, 'usage-cap.mjs'), '\n// edited\n');
    const edited = manifestProblems(dir);
    assert.equal(edited.length, 1, JSON.stringify(edited));
    assert.match(edited[0], /^usage-cap\.mjs: sha256 [0-9a-f]{64} differs from manifest [0-9a-f]{64}$/);
  });
  withCopy((dir) => {
    writeFileSync(join(dir, 'extra-helper.mjs'), `// ${HEADER}\nexport const x = 1;\n`);
    const unlisted = manifestProblems(dir);
    assert.equal(unlisted.length, 1, JSON.stringify(unlisted));
    assert.match(unlisted[0], /^extra-helper\.mjs: 0 manifest lines/);
  });
});

// lib/shared/resume-checks.mjs, resume-tailor.mjs, fill-check.mjs, bank-suggest.mjs and application-writing.mjs carry verbatim
// copies of helpers from bullet-bank.mjs and locked-facts.mjs, and answer-rules.mjs, session-answer.mjs and
// protected-answer.mjs carry copies from form-answers.mjs, because a shared module imports only node: builtins. Each "---- Copied verbatim from <file>" region
// must hold, declaration by declaration, the same text as its source module with `export ` dropped; a copy may hold a
// subset. The personal local/v2/shared files are byte-identical (manifest test), so this covers both repos.
//
// Run:  node --test tests/shared/copied-blocks.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHARED = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'shared');
const read = (name) => readFileSync(join(SHARED, name), 'utf8');
const DECL = /^(?:export )?(?:async )?(?:const|let|function|class) ([A-Za-z_$][\w$]*)/;
const CLOSER = /^[}\])]/;

// Top-level declarations of a module text: name -> text (first line without `export `), through the closing line.
export function declarations(text) {
  const lines = text.split('\n');
  const out = new Map();
  lines.forEach((line, i) => {
    const m = DECL.exec(line);
    if (!m) return;
    let j = i;
    for (;;) {
      const cur = lines[j];
      const next = lines[j + 1];
      if (j === i && cur.endsWith(';')) break;
      if (j > i && CLOSER.test(cur)) break;
      if (j > i && cur.endsWith(';') && (next === undefined || next === '' || (/^\S/.test(next) && !CLOSER.test(next)))) break;
      j += 1;
    }
    out.set(m[1], lines.slice(i, j + 1).join('\n').replace(/^export /, ''));
  });
  return out;
}

// Every "---- Copied verbatim from <file>" ... "---- End of the copied block." region of a module: { source, text }.
export function copiedRegions(text) {
  return [...text.matchAll(/^\/\/ ---- Copied verbatim from ([\w.-]+\.mjs)[^\n]*\n([\s\S]*?)^\/\/ ---- End of the copied block\./gm)].map((m) => ({ source: m[1], text: m[2] }));
}

for (const file of ['resume-checks.mjs', 'resume-tailor.mjs', 'fill-check.mjs', 'bank-suggest.mjs', 'application-writing.mjs']) {
  test(`${file}: every copied declaration matches its source module text`, () => {
    const regions = copiedRegions(read(file));
    assert.ok(regions.length >= 1, `${file} has a copied region`);
    for (const { source, text } of regions) {
      const copied = declarations(text);
      const original = declarations(read(source));
      assert.ok(copied.size >= 1, `${file}: the region copied from ${source} holds declarations`);
      for (const [name, body] of copied) {
        assert.ok(original.has(name), `${file}: ${name} is not declared in ${source}`);
        assert.equal(body, original.get(name), `${file}: ${name} differs from ${source}`);
      }
    }
  });
}

// The form-answers.mjs copies: a module with no copied region (combobox.mjs) has nothing to drift and passes.
for (const file of ['combobox.mjs', 'answer-rules.mjs', 'session-answer.mjs', 'protected-answer.mjs']) {
  test(`${file}: every copied form-answers.mjs declaration matches its source module text`, () => {
    for (const { source, text } of copiedRegions(read(file))) {
      const copied = declarations(text);
      const original = declarations(read(source));
      assert.ok(copied.size >= 1, `${file}: the region copied from ${source} holds declarations`);
      for (const [name, body] of copied) {
        assert.ok(original.has(name), `${file}: ${name} is not declared in ${source}`);
        assert.equal(body, original.get(name), `${file}: ${name} differs from ${source}`);
      }
    }
  });
}

test('the check names a declaration that drifted from its source', () => {
  const source = 'export const A = 1;\n\nexport function f(x) {\n  return x + 1;\n}\n';
  const drifted = 'const A = 1;\n\nfunction f(x) {\n  return x + 2;\n}\n';
  const a = declarations(source);
  const b = declarations(drifted);
  assert.equal(b.get('A'), a.get('A'));
  assert.notEqual(b.get('f'), a.get('f'));
});

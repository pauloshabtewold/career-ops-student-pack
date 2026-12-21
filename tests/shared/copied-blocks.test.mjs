// lib/shared/resume-checks.mjs, resume-tailor.mjs, fill-check.mjs, bank-suggest.mjs and application-writing.mjs carry verbatim
// copies of helpers from bullet-bank.mjs and locked-facts.mjs, and answer-rules.mjs, session-answer.mjs,
// protected-answer.mjs and page-read-form.mjs carry copies from form-answers.mjs, because a shared module imports only node: builtins.
// session-answer.mjs and page-read-form.mjs also carry answer-rules.mjs's protected-family guard, and session-answer.mjs
// its questionNotRead and UNREAD_NAME: checkSessionAnswer refuses saved, rule and profile answers on a group whose
// question was not read only through that copy. Each "---- Copied verbatim from <file>" region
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

// The form-answers.mjs copies.
for (const file of ['answer-rules.mjs', 'session-answer.mjs', 'protected-answer.mjs', 'page-read-form.mjs']) {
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

test('session-answer.mjs carries answer-rules.mjs\'s UNREAD_NAME, questionNotRead and the protected-family guard', () => {
  const region = copiedRegions(read('session-answer.mjs')).find((r) => r.source === 'answer-rules.mjs');
  assert.ok(region, 'session-answer.mjs has a region copied from answer-rules.mjs');
  assert.deepEqual([...declarations(region.text).keys()].sort(), ['FAMILY_PATTERNS', 'NOT_PROTECTED', 'PROTECTED_FAMILIES', 'SELF_ID', 'UNREAD_NAME', 'compiledFamilies', 'familiesOf', 'familyClash', 'questionNotRead']);
});

test('page-read-form.mjs carries answer-rules.mjs\'s protected-family guard for its read script', () => {
  const region = copiedRegions(read('page-read-form.mjs')).find((r) => r.source === 'answer-rules.mjs');
  assert.ok(region, 'page-read-form.mjs has a region copied from answer-rules.mjs');
  assert.deepEqual([...declarations(region.text).keys()].sort(), ['FAMILY_PATTERNS', 'NOT_PROTECTED', 'PROTECTED_FAMILIES', 'SELF_ID', 'compiledFamilies', 'familiesOf', 'familyClash']);
});

test('the check names a declaration that drifted from its source', () => {
  const source = 'export const A = 1;\n\nexport function f(x) {\n  return x + 1;\n}\n';
  const drifted = 'const A = 1;\n\nfunction f(x) {\n  return x + 2;\n}\n';
  const a = declarations(source);
  const b = declarations(drifted);
  assert.equal(b.get('A'), a.get('A'));
  assert.notEqual(b.get('f'), a.get('f'));
  // A widened UNREAD_NAME in the source is caught in the copy.
  const rules = declarations(read('answer-rules.mjs'));
  const copy = declarations(copiedRegions(read('session-answer.mjs')).find((r) => r.source === 'answer-rules.mjs').text);
  assert.notEqual(copy.get('UNREAD_NAME'), rules.get('UNREAD_NAME').replace('question not read', 'question (not )?read'));
});

// The protected-topic word lists agree: every protected word of PROTECTED_Q (form-answers.mjs, copied into answer-rules.mjs
// and others) and of lib/ats-fields.mjs's EEO_PATTERNS names a family of answer-rules.mjs's PROTECTED_FAMILIES, so a
// question those lists treat as protected names its family in the read's and the plan's guard. SAMPLES holds a word for
// each alternative: an alternative with no sample, or a sample naming no family, fails.
const SAMPLES = ['gender', 'sex', 'sexual', 'sexuality', 'transgender', 'trans experience', 'lgbtq', 'queer', 'race', 'racial', 'ethnic', 'hispanic',
  'latino', 'disability', 'disabled', 'veteran', 'protected veteran', 'military status', 'accommodation', 'health', 'medical', 'pronouns', 'age',
  'religion', 'religious', 'faith', 'national origin', 'nationality', 'ancestry', 'caste', 'citizenship status', 'date of birth', 'birth date', 'dob',
  'itar', 'ear', 'export control', 'deemed export', 'u s person', 'us person', 'sexual orientation'];
// A regular expression source split at its top-level "|", so "disabilit(y|ies)" stays one alternative.
const alternatives = (source) => {
  const out = [''];
  let depth = 0;
  for (const ch of source) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === '|' && depth === 0) out.push('');
    else out[out.length - 1] += ch;
  }
  return out;
};
test('every protected word of PROTECTED_Q and EEO_PATTERNS names a protected family', async () => {
  const { familiesOf } = await import('../../lib/shared/answer-rules.mjs');
  const { EEO_PATTERNS } = await import('../../lib/ats-fields.mjs');
  const protectedQ = /^const PROTECTED_Q = \/\\b\((.*)\)\\b\/;$/m.exec(read('form-answers.mjs'))[1];
  const words = [...alternatives(protectedQ), ...EEO_PATTERNS.flatMap(([, re]) => alternatives(re.source))];
  assert.ok(words.length > 40, `${words.length} alternatives`);
  for (const word of words) {
    const re = new RegExp(`^(?:${word})$`);
    const sample = SAMPLES.find((w) => re.test(w));
    assert.ok(sample, `"${word}" has a sample word in SAMPLES`);
    assert.ok(familiesOf(sample).length > 0, `"${sample}" (from "${word}") names no protected family`);
  }
});

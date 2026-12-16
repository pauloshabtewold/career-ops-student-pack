// Round 2 (keyword gap): two spellings of one skill count as one. namesTerm finds a term under any alias, the posting-terms
// note never reports a term the resume names another way, and requirementTerms keeps one term per alias group.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aliasKey, namesTerm, softChecks, termAliases } from '../../lib/shared/resume-checks.mjs';
import { requirementTerms } from '../../lib/fact-gate.mjs';

test('namesTerm reads the alias groups both ways', () => {
  const pairs = [['JS', 'Built a JavaScript app'], ['JavaScript', 'Built a JS app'], ['TypeScript', 'Wrote TS services'], ['Postgres', 'Queried PostgreSQL'], ['PostgreSQL', 'Queried Postgres'], ['k8s', 'Deployed to Kubernetes'], ['Kubernetes', 'Deployed on k8s'], ['Golang', 'Wrote Go services'], ['Go', 'Wrote Golang services'], ['Node.js', 'Built a Node API'], ['Node', 'Built a Node.js API'], ['Amazon Web Services', 'Ran jobs on AWS'], ['AWS', 'Ran jobs on Amazon Web Services'], ['Google Cloud', 'Deployed on GCP'], ['GCP', 'Deployed on Google Cloud Platform'], ['CI/CD', 'Set up CICD pipelines'], ['CICD', 'Set up CI/CD pipelines']];
  for (const [term, text] of pairs) assert.equal(namesTerm(text, term), true, `${term} in "${text}"`);
  assert.equal(namesTerm('Let us go there', 'Golang'), false, 'a short alias keeps its case');
  assert.equal(namesTerm('Built a Python tool', 'JavaScript'), false);
  assert.equal(aliasKey('JS'), aliasKey('javascript'));
  assert.deepEqual(termAliases('Rust'), ['Rust']);
});

test('the posting-terms note leaves out a term the resume names under another spelling and counts aliases once', () => {
  const cv = '# A\n\n## Experience\n### Acme\n- Built a JavaScript app on PostgreSQL\n';
  const notes = softChecks(cv, '', {}, { postingTerms: ['JS', 'JavaScript', 'Postgres', 'Rust'] });
  const line = notes.find((n) => /^posting asks for/.test(n)) ?? '';
  assert.match(line, /posting asks for Rust;/, notes.join('\n'));
});

test('requirementTerms keeps one term per alias group', () => {
  const terms = requirementTerms('Requirements:\n- Experience with JavaScript and JS frameworks\n- Kubernetes or k8s experience required\n');
  assert.equal(terms.filter((t) => aliasKey(t) === 'javascript').length, 1, terms.join(','));
  assert.equal(terms.filter((t) => aliasKey(t) === 'kubernetes').length <= 1, true, terms.join(','));
});

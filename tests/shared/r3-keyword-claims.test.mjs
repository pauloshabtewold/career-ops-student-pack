// Round-3 resume checks. Keyword gap: required and nice-to-have terms are split, degree and generic words are never
// listed, "X or Y" is met by either, multiword software concepts are read, and every missing required term is listed
// (never cut) and asked as a question, never added. Claim checks: a rewrite keeps the source's participation word, adds
// no claim phrase the source lacks, and adds no word the posting uses and the cv never does. Letter fact: the letter's
// own company fact must be quoted from the posting. Three real-shaped postings, fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postingTermGroups, requirementTerms } from '../../lib/fact-gate.mjs';
import { keywordGap, keywordQuestions, softChecks, POSTING_TERMS_MAX } from '../../lib/shared/resume-checks.mjs';
import { checkClaims } from '../../lib/shared/locked-facts.mjs';
import { checkRewrites } from '../../lib/shared/resume-tailor.mjs';
import { letterFactCheck, openerFor, parseWritingReply, writingSection, letterShape } from '../../lib/shared/application-writing.mjs';

const NEW_GRAD = `Example Payments builds card processing for small shops.

Minimum Qualifications:
- BS in Computer Science or a related field
- Experience with Java or Go
- Familiarity with distributed systems, microservices and REST APIs
- Experience with CI/CD and unit testing
- Object-oriented programming in any language
- Kubernetes, AWS, Docker, Terraform, Kafka, Redis, PostgreSQL

Preferred Qualifications:
- GraphQL
- React experience is a plus`;
const DATA = `Requirements:
- Bachelor's degree in Statistics, Mathematics or Economics
- SQL and Python or R
- Tableau or Power BI

Nice to have:
- Snowflake, dbt`;
const SRE = `What you bring:
- Linux and Bash scripting
- AWS/GCP experience
- Strong understanding of data structures and algorithms

Bonus points:
- Terraform`;
const CV = '# A\n\n## Experience\n### Example Robotics\n- Built a Java service with unit tests\n- Set up CI/CD in GitHub Actions\n- Wrote SQL reports in Python\n\n## Skills\nJava, Python, SQL, Linux, GCP, Tableau\n';

test('r3 keyword gap: required split from preferred; degree and generic words dropped; SWE concepts read', () => {
  const g = postingTermGroups(NEW_GRAD);
  const terms = g.map((x) => x.term);
  for (const noise of ['BS', 'Computer', 'Science', 'APIs']) assert.ok(!terms.includes(noise), `${noise} in ${terms}`);
  for (const concept of ['distributed systems', 'microservices', 'REST', 'unit testing', 'object-oriented programming']) assert.ok(terms.includes(concept), `${concept} missing from ${terms}`);
  assert.deepEqual(g.filter((x) => !x.required).map((x) => x.term), ['GraphQL', 'React']);
  assert.ok(g.findIndex((x) => !x.required) > g.findLastIndex((x) => x.required), 'required terms come first');
  assert.deepEqual(g.find((x) => x.term === 'Java').alts, ['Go']);
  assert.deepEqual(requirementTerms(NEW_GRAD), terms);
  const data = postingTermGroups(DATA);
  for (const noise of ['Bachelor', 'Statistics', 'Mathematics', 'Economics']) assert.ok(!data.some((x) => x.term === noise), noise);
  assert.deepEqual(data.find((x) => x.term === 'Tableau').alts, ['Power BI']);
  const sre = postingTermGroups(SRE);
  assert.ok(sre.some((x) => x.term === 'data structures') && sre.some((x) => x.term === 'algorithms'));
  assert.deepEqual(sre.filter((x) => !x.required).map((x) => x.term), ['Terraform']);
});

test('r3 keyword gap: "X or Y" is met by either; required terms are never cut; each missing one is a question', () => {
  const gap = keywordGap(CV, postingTermGroups(NEW_GRAD));
  assert.ok(!gap.required.some((t) => /\bGo\b/.test(t)), `Java on the cv meets "Java or Go": ${gap.required}`);
  assert.ok(!gap.required.includes('unit testing') && !gap.required.includes('CI/CD'));
  for (const t of ['distributed systems', 'microservices', 'REST', 'Kubernetes', 'AWS', 'Docker', 'Terraform', 'Kafka', 'Redis', 'PostgreSQL']) assert.ok(gap.required.includes(t), `${t}: ${gap.required}`);
  assert.ok(gap.required.length > POSTING_TERMS_MAX, 'more required terms than the old cap, all kept');
  const notes = softChecks(CV, NEW_GRAD, {}, { postingTerms: postingTermGroups(NEW_GRAD) });
  const asks = notes.find((n) => n.startsWith('posting asks for '));
  assert.ok(asks.includes('PostgreSQL') && asks.includes('distributed systems'), asks);
  assert.ok(!notes.some((n) => /would also like/.test(n)), 'no room left for nice-to-have terms once required fill the cap');
  const qs = keywordQuestions(gap);
  assert.equal(qs.length, gap.required.length);
  assert.match(qs[0], /^The posting requires distributed systems\. .*If true, add .* to cv\.md/);
  // A posting whose cv names neither alternative lists the pair once.
  assert.deepEqual(keywordGap('# A\n', postingTermGroups(DATA)).required.filter((t) => / or /.test(t)), ['Python or R', 'Tableau or Power BI']);
  const sreGap = keywordGap(CV, postingTermGroups(SRE));
  assert.ok(!sreGap.required.some((t) => /GCP/.test(t)), 'AWS/GCP is met by GCP');
  assert.deepEqual(sreGap.preferred, ['Terraform']);
  // REST is matched in capitals only.
  assert.ok(keywordGap('# A\n- Fixed the rest of the build\n', [{ term: 'REST', required: true, alts: [] }]).required.includes('REST'));
  assert.deepEqual(keywordGap('# A\n- Built a RESTful API\n', [{ term: 'REST', required: true, alts: [] }]).required, []);
});

test('r3 claim checks: participation words, claim phrases and posting-only words (the round-2 probes)', () => {
  const posting = 'We run microservices at scale in production. Experience with distributed systems and microservices.';
  const cv = '- Helped the team migrate the billing service to Python 3\n- Wrote unit tests for the billing service\n- Built a REST API for orders\n';
  const kinds = (src, out) => checkClaims(src, out, { posting, cv }).map((p) => `${p.kind}:${p.value}`);
  assert.deepEqual(kinds('Helped the team migrate the billing service to Python 3', 'Migrated the billing service to Python 3'), ['qualifier-dropped:helped']);
  assert.deepEqual(kinds('Helped the team migrate the billing service to Python 3', 'Assisted the team in migrating the billing service to Python 3'), []);
  assert.ok(kinds('Wrote unit tests for the billing service', 'Wrote unit tests for the billing service in production').includes('claim-added:in production'));
  const scale = kinds('Built a REST API for orders', 'Built a REST API for orders as microservices at scale');
  assert.ok(scale.includes('claim-added:at scale') && scale.includes('posting-term-added:microservices'), scale.join(','));
  assert.deepEqual(kinds('Wrote unit tests for the billing service', 'Designed the test strategy for the billing service'), ['claim-added:designed the']);
  assert.deepEqual(kinds('Wrote unit tests for the billing service', 'Wrote unit tests for the billing service'), []);
  // Without a posting the posting-word check is skipped; the participation and claim checks still run.
  assert.deepEqual(checkClaims('Contributed to the orders API', 'Built the orders API end-to-end').map((p) => p.kind), ['qualifier-dropped', 'claim-added']);
  // checkRewrites applies them: the failing rewrite goes back to its source.
  const bank = new Map([['b1', { text: 'Helped the team migrate the billing service to Python 3' }], ['b2', { text: 'Wrote unit tests for the billing service' }]]);
  const res = checkRewrites([{ id: 'b1', text: 'Migrated the billing service to Python 3' }, { id: 'b2', text: 'Wrote unit tests for the billing service' }], bank, { posting, cv });
  assert.deepEqual([...res.passed.keys()], ['b2']);
  assert.equal(res.failed[0].problems[0].kind, 'qualifier-dropped');
});

test('r3 letter fact: the letter asks for its own company fact, which must be quoted from the posting', () => {
  const posting = 'Globex Logistics builds route planning software used by delivery fleets across the Midwest.';
  assert.deepEqual(letterFactCheck('route planning software used by delivery fleets', posting, 'Globex Logistics'), { fact: 'route planning software used by delivery fleets', problem: null });
  assert.equal(letterFactCheck('Route-planning software, used by delivery fleets', posting).fact, 'Route-planning software, used by delivery fleets', 'case and punctuation aside');
  assert.match(letterFactCheck('an award-winning culture loved by drivers', posting).problem, /not quoted from the posting/);
  assert.match(letterFactCheck('delivery fleets', posting).problem, /at least 4 words/);
  assert.match(letterFactCheck('Globex Logistics builds route planning software', posting, 'Globex Logistics').problem, /names Globex Logistics/);
  assert.deepEqual(letterFactCheck('', posting), { fact: '', problem: null });
  assert.equal(parseWritingReply(JSON.stringify({ letter: ['a'], letter_fact: 'x y z w' })).letterFact, 'x y z w');
  const ask = writingSection({ letter: letterShape(), company: 'Globex Logistics', role: 'Intern' });
  assert.match(ask.reply, /"letter_fact"/);
  // Round 4: the opener shape rotates by company (openerFor); the prompt asks for this company's shape in full.
  assert.ok(ask.extra.some((l) => l.includes(openerFor('Globex Logistics').text('Intern', 'Globex Logistics'))));
  assert.ok(ask.extra.some((l) => l.includes('I would like to bring <what the candidate offers, in plain words> to Globex Logistics.')));
  const given = writingSection({ letter: letterShape(), company: 'Globex Logistics', role: 'Intern', companyFact: 'route planning software used by delivery fleets' });
  assert.doesNotMatch(given.reply, /letter_fact/, 'a why-us fact is the letter fact; none is asked');
});

test('r3 fix: preferred terms come from preferred section headers and their own clause only', () => {
  const req = (text) => Object.fromEntries(postingTermGroups(text).map((g) => [g.term, g.required]));
  assert.deepEqual(req('Additional Requirements:\n- Python and Kubernetes\n'), { Python: true, Kubernetes: true }, 'an Additional Requirements header is required');
  assert.deepEqual(req('Requirements:\n- Java required; Terraform preferred\n'), { Java: true, Terraform: false }, 'only the clause with preferred wording is preferred');
  assert.deepEqual(req('Preferred Qualifications:\n- Kubernetes\n'), { Kubernetes: false });
  assert.deepEqual(req('Nice to have:\n- Terraform\n'), { Terraform: false });
  assert.deepEqual(req('Bonus points:\n- Terraform\n'), { Terraform: false });
});

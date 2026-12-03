// SYNTHETIC FIXTURE data only.
// lib/shared/bank-suggest.mjs: after the user adds a bullet, an AI suggestion counts as a reword only when every locked
// fact in it traces to its entry's cv or user bullets; common English wording is free, and any other new word may be a
// tool. A reword is kept as an ai-reword alternate of that bullet. An added tool, title, employer, number or scope word,
// an unknown entry or an unbanked basis stays pending; a shortened entry name is filed under the one entry it matches.
//
// Run:  node --test --test-concurrency=1 tests/shared/bank-suggest.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeBullets, bankFromCv, cvVocabulary, insertBankBullets } from '../../lib/shared/bullet-bank.mjs';
import { NEW_FACT, REWORD, REWORD_KIND, classifySuggestion, focusBlock, resolveEntry, storeSuggestions } from '../../lib/shared/bank-suggest.mjs';
import { COMMON_WORDS } from '../../lib/common-words.mjs';
import { KEYWORDS } from '../../lib/skill-gap.mjs';
import { fillCheck } from '../../lib/shared/fill-check.mjs';

const CV = ['# Riley Sample', '', '## Skills', '- Python, SQL', '', '## Experience', '', '### Example Labs', '- Built a Python service that cut load time by 30%.', '- Wrote SQL reports for the support team.', ''].join('\n');
const bank = bankFromCv(CV);
const vocabulary = cvVocabulary(CV);

test('classifySuggestion: a reword of banked words is REWORD; added number, tool, scope or entry is NEW_FACT (real cvVocabulary)', () => {
  assert.deepEqual(vocabulary, ['Python', 'SQL']);
  assert.equal(classifySuggestion(bank, { entry: 'Example Labs', text: 'Cut load time 30% by building a Python service.' }, { vocabulary }).kind, REWORD);
  assert.equal(classifySuggestion(bank, { entry: 'Example Labs', text: 'Built a Python service that cut load time by 45%.' }, { vocabulary }).kind, NEW_FACT);
  assert.equal(classifySuggestion(bank, { entry: 'Example Labs', text: 'Deployed the Python service on Kubernetes.' }, { vocabulary }).kind, NEW_FACT);
  assert.equal(classifySuggestion(bank, { entry: 'Example Labs', text: 'Led the SQL reports for the support team.' }, { vocabulary }).kind, NEW_FACT);
  assert.equal(classifySuggestion(bank, { entry: 'Nowhere Inc', text: 'Wrote SQL reports.' }, { vocabulary }).problems[0].kind, 'entry-unknown');
  assert.equal(classifySuggestion(bank, { entry: 'Example Labs', text: 'Wrote SQL reports.', basis: 'a line the bank does not hold' }, { vocabulary }).kind, NEW_FACT);
});

// The review's probes: each passed the locked-facts check alone (a first-word or lowercase tool, a title, an employer
// or client, scope and outcome claims) and must now stay pending.
const PROBE_CV = ['# Riley Sample', '', '## Skills', '- Python, SQL', '', '## Experience', '', '### Example Labs', '- Built an inventory service in Python that cut lookup time by 40%', '- Wrote unit tests for the billing module', ''].join('\n');
const probeBank = bankFromCv(PROBE_CV);
const probeVocabulary = cvVocabulary(PROBE_CV);
const PROBES = [
  'Kubernetes deployment of the inventory service in Python, cutting lookup time by 40%.',
  'Docker images for the billing module unit tests.',
  'Salesforce integration tests for the billing module.',
  'Deployed the inventory service on kubernetes and terraform.',
  'Worked as a senior engineer on the inventory service in Python.',
  'Built the inventory service for google cloud customers in Python.',
  'Built an inventory service in Python serving the whole company.',
  'Built the inventory service architecture end to end.',
  'Wrote integration and load tests for the billing module, catching critical bugs before release.',
];

test('classifySuggestion: every review probe is NEW_FACT with the real cvVocabulary, with and without the common-words list', () => {
  for (const common of [new Set(), COMMON_WORDS]) {
    for (const text of PROBES) {
      const r = classifySuggestion(probeBank, { entry: 'Example Labs', text }, { vocabulary: probeVocabulary, common });
      assert.equal(r.kind, NEW_FACT, `${text} -> ${JSON.stringify(r.problems)}`);
    }
  }
  const ok = classifySuggestion(probeBank, { entry: 'Example Labs', text: 'Cut lookup time by 40% with an inventory service built in Python.' }, { vocabulary: probeVocabulary });
  assert.equal(ok.kind, REWORD);
  assert.equal(ok.alternateOf, probeBank.bullets[0].id);
});

test('classifySuggestion: common English wording is free; a new lowercase non-common word may be a tool', () => {
  const opts = { vocabulary: probeVocabulary, common: COMMON_WORDS };
  for (const text of [
    'Wrote clear unit tests to check the billing module.',
    'Used Python to build an inventory service that made lookup time 40% faster.',
    'Wrote separate unit tests for the billing module so each part could be checked consistently.',
  ]) {
    const r = classifySuggestion(probeBank, { entry: 'Example Labs', text }, opts);
    assert.equal(r.kind, REWORD, `${text} -> ${JSON.stringify(r.problems)}`);
  }
  assert.equal(classifySuggestion(probeBank, { entry: 'Example Labs', text: 'Wrote separate unit tests for the billing module.' }, { vocabulary: probeVocabulary }).kind, NEW_FACT, 'without the list every new word may be a tool');
  for (const text of ['Wrote unit tests for the billing module with jest.', 'Wrote unit tests for the billing module as team lead.', 'Wrote unit tests for the billing module of the entire platform.']) {
    assert.equal(classifySuggestion(probeBank, { entry: 'Example Labs', text }, opts).kind, NEW_FACT, text);
  }
});

// The re-review's probes: a title reached through an agent noun, a reach or sole-work claim, lowercase go, and a field
// skill made of common words. Each must stay a new fact.
test('classifySuggestion: agent-noun titles, reach and sole-work claims, go and field skills are NEW_FACT', () => {
  const opts = { vocabulary: [...probeVocabulary, ...KEYWORDS], common: COMMON_WORDS };
  const base = 'Wrote unit tests for the billing module';
  for (const tail of ['as the developer', 'as the tester', 'as the programmer', 'as the analyst', 'as the researcher', 'as the designer',
    'as the organizer', 'as the reviewer', 'as the maintainer', 'as team leader', 'across the company', 'for the national team',
    'as the only developer', 'on my own', 'for key clients', 'for daily customer use', 'of a major service', 'of the core service', 'in go']) {
    const r = classifySuggestion(probeBank, { entry: 'Example Labs', text: `${base} ${tail}.` }, opts);
    assert.equal(r.kind, NEW_FACT, `${tail} -> ${JSON.stringify(r.problems)}`);
  }
  const office = bankFromCv(['# Riley Sample', '', '## Experience', '', '### City Office', '- Prepared weekly reports on program spending for the office.', ''].join('\n'));
  for (const text of ['Prepared weekly reports on program spending with data visualization for the office.', 'Prepared weekly policy analysis reports on program spending for the office.', 'Prepared weekly reports on program spending using statistics for the office.']) {
    assert.equal(classifySuggestion(office, { entry: 'City Office', text }, opts).kind, NEW_FACT, text);
  }
  assert.equal(classifySuggestion(office, { entry: 'City Office', text: 'Prepared clear weekly reports on program spending for the office.' }, opts).kind, REWORD);
});

test('resolveEntry and storeSuggestions: a shortened entry name is filed under the one entry it matches; none or several stay unattached', () => {
  const cv = ['# Riley Sample', '', '## Experience', '', '### Acme Widgets -- Remote', '- Wrote unit tests for the billing module', '', '### Acme Labs -- Austin', '- Cleaned survey data in Python', '', '### Beta Cafe', '- Trained 6 new staff members', ''].join('\n');
  const b = bankFromCv(cv);
  assert.equal(resolveEntry(b, 'Acme Widgets -- Remote'), 'Acme Widgets -- Remote');
  assert.equal(resolveEntry(b, 'Acme Widgets'), 'Acme Widgets -- Remote');
  assert.equal(resolveEntry(b, 'beta cafe, Sampletown'), 'Beta Cafe');
  assert.equal(resolveEntry(b, 'Acme'), null, 'two entries match');
  assert.equal(resolveEntry(b, 'Gamma Corp'), null);
  const r = storeSuggestions(b, [
    { entry: 'Acme Widgets', text: 'Wrote clear unit tests for the billing module.' },
    { entry: 'Acme', text: 'Cleaned survey data in Python and SQL.' },
  ], { today: '2026-12-03', vocabulary: cvVocabulary(cv), common: COMMON_WORDS });
  const a = r.bank.bullets.find((x) => x.id === r.active[0]);
  assert.equal(a.entry, 'Acme Widgets -- Remote');
  assert.equal(a.source.kind, REWORD_KIND);
  assert.equal(r.pending.length, 1);
  assert.deepEqual(r.unattached, r.pending);
  assert.equal(r.bank.bullets.find((x) => x.id === r.pending[0]).status, 'pending');
});

test('classifySuggestion: earlier AI bullets are never the source of a reword', () => {
  const loose = { ...probeBank, bullets: [...probeBank.bullets, { id: 'bx', section: probeBank.bullets[0].section, entry: 'Example Labs', text: 'Deployed the inventory service on Kubernetes', source: { kind: 'ai-reword', date: '2026-12-03' }, status: 'active' }] };
  assert.equal(classifySuggestion(loose, { entry: 'Example Labs', text: 'Deployed the inventory service on Kubernetes in Python.' }, { vocabulary: probeVocabulary }).kind, NEW_FACT);
});

test('storeSuggestions: a reword is an ai-reword alternate (never on the resume next to its bullet, never counted); new facts pending', () => {
  const r = storeSuggestions(bank, [
    { entry: 'Example Labs', text: 'Produced SQL reports used by the support team.', basis: 'Wrote SQL reports for the support team.' },
    { entry: 'Example Labs', text: 'Wrote SQL reports for 12 support agents.' },
    { entry: 'Example Labs', text: 'Wrote SQL reports for the support team.' },
  ], { today: '2026-12-03', vocabulary });
  assert.equal(r.active.length, 1);
  assert.equal(r.pending.length, 1);
  const a = r.bank.bullets.find((b) => b.id === r.active[0]);
  assert.deepEqual([a.status, a.source.kind], ['active', REWORD_KIND]);
  assert.equal(a.source.alternateOf, bank.bullets.find((b) => b.text.startsWith('Wrote SQL')).id);
  const p = r.bank.bullets.find((b) => b.id === r.pending[0]);
  assert.deepEqual([p.status, p.source.kind], ['pending', 'ai-suggested']);
  assert.equal(activeBullets(r.bank).length, 3);
  const resume = insertBankBullets(CV, r.bank);
  assert.ok(!resume.includes('Produced SQL reports'), 'an alternate wording is not added next to its source bullet');
  assert.ok(!resume.includes('12 support agents'), 'a pending suggestion never reaches the resume');
  assert.equal(fillCheck({ fill: 0.5, cvText: CV, bank: r.bank }).status, 'intake', 'an ai-reword does not count toward the intake minimum');
});

test('focusBlock: the suggest prompt carries the entry\'s cv and user bullets, the one just added included', () => {
  const withUser = { ...bank, bullets: [...bank.bullets, { id: 'bu', section: bank.bullets[0].section, entry: 'Example Labs', text: 'Paired with support on bug triage.', source: { kind: 'user', date: '2026-12-03' }, status: 'active' }] };
  const block = focusBlock(withUser, 'Example Labs');
  assert.match(block, /Paired with support on bug triage\./);
  assert.match(block, /Wrote SQL reports for the support team\./);
  assert.match(block, /<<<BULLETS[\s\S]*BULLETS>>>/);
});

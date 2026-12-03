// SYNTHETIC FIXTURE data only. lib/skill-gap.mjs: the requirement phrases of one posting and the suggestion map the
// skill list (scripts/skill-list.mjs) reads; the list itself is built in lib/shared/skill-list.mjs.
//
// Run:  node --test --test-concurrency=1 tests/lib/skill-gap.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as skillGap from '../../lib/skill-gap.mjs';

const posting = (company, skills) => [`Data Analyst Intern at ${company}`, '', 'Requirements:', ...skills.map((s) => `- Experience with ${s}`), ''].join('\n');

test('requirementPhrases names the keywords a posting asks for; SUGGESTIONS maps a phrase to something to build', () => {
  const phrases = skillGap.requirementPhrases(posting('Northwind Robotics', ['SQL', 'Tableau', 'Docker']));
  for (const p of ['sql', 'tableau', 'docker']) assert.ok(phrases.includes(p), `${p}: ${phrases.join(', ')}`);
  assert.match(skillGap.SUGGESTIONS.tableau, /Tableau Public/);
  assert.equal(skillGap.skillGaps, undefined, 'skill lists are built only by lib/shared/skill-list.mjs');
});

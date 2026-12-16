// A title with no early-career wording is a triage hint, never a free drop: the prefilter keeps it, daily-triage
// freeRuleSplit sends it to the model with the hint, a curated list's row gets no hint, the github-lists gate skips
// internship, co-op and new-grad list rows, and the software-cs pattern reads the common new-grad SWE titles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';
import { earlyCareerHint, prefilter } from '../../scripts/prefilter.mjs';
import { freeRuleSplit } from '../../scripts/daily-triage.mjs';
import { isEligible } from '../../plugins/github-lists/_eligibility.mjs';
import { freeRuleHint } from '../../lib/shared/job-filters.mjs';
import { line, pipelineText, jobUrl, PRESET } from '../helpers/script-harness.mjs';

const SWE = yaml.load(readFileSync(fileURLToPath(new URL('../../presets/software-cs.yml', import.meta.url)), 'utf8')).early_career;

test('prefilter keeps a plain "Software Engineer" title for triage', () => {
  const lines = prefilter({ pipelineText: pipelineText({ pending: [line(jobUrl(1), 'Example Robotics', 'Software Engineer'), line(jobUrl(2), 'Example Robotics', 'Senior Software Engineer')] }), config: {}, preset: { ...PRESET, early_career: SWE } });
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.ok(lines[0].includes(jobUrl(2)));
});

test('freeRuleSplit sends a title with no early-career wording to the model with a hint, not a fail', () => {
  const row = { url: jobUrl(3), company: 'Acme', title: 'Backend Engineer', location: 'Austin, TX', notes: new Map() };
  const split = freeRuleSplit(row, 'Build things.', { student: {}, profile: {}, earlyCareer: SWE });
  assert.equal(split.fail, null);
  assert.match(freeRuleHint(split.hints), /title level: no early-career wording in the title/);
  assert.deepEqual(freeRuleSplit({ ...row, title: 'Software Engineer, New Grad' }, 'Build things.', { student: {}, profile: {}, earlyCareer: SWE }).hints, []);
  // A row from a curated github list is early career by its list: no hint.
  assert.equal(earlyCareerHint({ ...row, notes: new Map([['src', 'github:newgrad-list']]) }, SWE), null);
  assert.equal(earlyCareerHint({ ...row, notes: new Map([['src', 'github-lists']]) }, SWE), null);
  // No pattern (no presets): no hint.
  assert.equal(earlyCareerHint(row, null), null);
});

test('github-lists: an internship, co-op or new-grad list row passes the title gate; another kind still meets it', () => {
  const row = { company: 'Example Robotics', title: 'Software Engineer', location: 'Austin, TX', date: '', url: 'https://boards.greenhouse.io/x/jobs/1' };
  const ctx = { cycle: { phase: 'student', terms: [], newgrad_years: [2027] }, titleRules: {}, earlyCareer: SWE };
  for (const kind of ['newgrad', 'internship', 'coop']) assert.equal(isEligible({ ...row, kind }, ctx).ok, true, kind);
  assert.deepEqual(isEligible({ ...row, kind: 'other' }, ctx), { ok: false, reason: 'not an early-career title' });
  // The seniority rule still applies on a list.
  assert.equal(isEligible({ ...row, kind: 'newgrad', title: 'Senior Software Engineer' }, ctx).ok, false);
});

test('software-cs early_career reads the common new-grad SWE titles and not level II', () => {
  const re = new RegExp(SWE, 'i');
  for (const t of ['Graduate Software Engineer', 'Software Engineer - 2026 Grads', 'Software Engineer 1', 'SDE I', 'Software Engineer (Recent Graduate)', 'Software Engineer, Early Talent', 'Software Developer I', 'Associate Software Engineer', 'Rotational Engineering Program', 'University Grad Software Engineer', 'Early Career Software Engineer']) assert.ok(re.test(t), t);
  for (const t of ['Software Engineer', 'Software Engineer II', 'SDE II', 'Backend Engineer', 'Engineer in Training']) assert.equal(re.test(t), false, t);
});

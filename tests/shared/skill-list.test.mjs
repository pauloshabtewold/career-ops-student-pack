// SYNTHETIC FIXTURE data only.
// lib/shared/skill-list.mjs: the skill, build and resume-addition list every 50 submitted applications and on request,
// from at least 15 postings ranked into the queue since the last list, applied postings counted double.
//
// Run:  node --test --test-concurrency=1 tests/shared/skill-list.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APPLIED_WEIGHT, EVERY_SUBMITTED, MIN_POSTINGS, buildSkillList, eligiblePostings, listDue, mentions, nextState, renderSkillList } from '../../lib/shared/skill-list.mjs';

const KEYS = ['python', 'sql', 'kubernetes', 'terraform', 'docker'];
const phrasesOf = (text) => KEYS.filter((k) => mentions(text, k));
const suggestionOf = (p) => ({ kubernetes: 'deploy one project on a local kind cluster' })[p] ?? null;
const posting = (skills, applied = false, date = '2026-12-01') => ({ text: `Requirements: ${skills.join(', ')}`, applied, date });

test('listDue: due after 50 more submitted applications than at the last list', () => {
  assert.equal(EVERY_SUBMITTED, 50);
  assert.equal(listDue({ submitted: 49 }).due, false);
  assert.equal(listDue({ submitted: 50 }).due, true);
  assert.equal(listDue({ submitted: 99, state: nextState({ submitted: 50, date: '2026-11-01' }) }).due, false);
  assert.deepEqual(listDue({ submitted: 100, state: { submitted_at_list: 50 } }), { due: true, since: 50, next: 100 });
});

test('eligiblePostings: only postings ranked after the last list date', () => {
  const ps = [posting(['python'], false, '2026-10-01'), posting(['python'], false, '2026-12-01')];
  assert.equal(eligiblePostings(ps, {}).length, 2);
  assert.equal(eligiblePostings(ps, { last_list_date: '2026-11-01' }).length, 1);
});

test('buildSkillList: fewer than 15 postings makes no list and says why', () => {
  const r = buildSkillList({ postings: Array.from({ length: MIN_POSTINGS - 1 }, () => posting(['kubernetes'])), phrasesOf });
  assert.equal(r.ok, false);
  assert.match(r.reason, /only 14 posting\(s\).*at least 15/);
  assert.match(renderSkillList(r)[0], /not made/);
});

test('buildSkillList: applied postings count double; learn, build and resume additions', () => {
  const postings = [
    ...Array.from({ length: 10 }, () => posting(['python', 'terraform'])),
    ...Array.from({ length: 4 }, () => posting(['kubernetes', 'docker'], true)),
    posting(['kubernetes']),
  ];
  const r = buildSkillList({ postings, resumeText: '## Skills\n- Python\n', bankText: 'Containerized the API with Docker.', skillsText: 'Python', phrasesOf, suggestionOf });
  assert.equal(r.ok, true);
  assert.equal(r.applied, 4);
  const k8s = r.learn.find((t) => t.phrase === 'kubernetes');
  assert.deepEqual([k8s.postings, k8s.applied, k8s.weight], [5, 4, 4 * APPLIED_WEIGHT + 1]);
  assert.equal(r.learn.find((t) => t.phrase === 'terraform').weight, 10);
  assert.ok(!r.learn.some((t) => t.phrase === 'python'), 'on the resume: not a skill to learn');
  assert.ok(!r.learn.some((t) => t.phrase === 'docker'), 'in the bank: not a skill to learn');
  assert.deepEqual(r.build, ['deploy one project on a local kind cluster']);
  assert.deepEqual(r.add.map((t) => t.phrase), ['docker'], 'docker: a banked bullet shows it, Skills does not list it');
  const lines = renderSkillList(r, { trigger: '50 submitted applications' });
  assert.match(lines[0], /^Skill list \(50 submitted applications\): from 15 posting\(s\).*4 applied/);
  assert.ok(lines.includes('  - kubernetes (weight 9: 5 posting(s), 4 applied)'), lines.join('\n'));
});

test('eligiblePostings: a posting counts once, by its key; an old state without keys and a keyless posting use the date', () => {
  const state = nextState({ submitted: 50, date: '2026-12-03', counted: ['k1'] });
  assert.deepEqual(state, { submitted_at_list: 50, last_list_date: '2026-12-03', counted: ['k1'] });
  const ps = [
    { text: 'a', date: '2026-12-03', key: 'k2' },
    { text: 'b', date: '2026-12-01', key: 'k3' },
    { text: 'c', date: '2026-12-04', key: 'k1' },
    { text: 'd', date: '2026-12-03' },
    { text: 'e', date: '2026-12-04' },
  ];
  assert.deepEqual(eligiblePostings(ps, state).map((p) => p.text), ['a', 'b', 'e'], 'k1 was counted; a keyless posting needs a later date');
  assert.deepEqual(eligiblePostings(ps, { submitted_at_list: 50, last_list_date: '2026-12-03' }).map((p) => p.text), ['c', 'e'], 'a state from before counted keys reads by date');
  assert.deepEqual(eligiblePostings(ps, {}).map((p) => p.text), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(nextState({ submitted: 100, date: '2026-12-09', counted: ['k2'], state }).counted, ['k1', 'k2']);
});

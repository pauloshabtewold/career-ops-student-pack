// lib/shared/lookalike.mjs: liked companies from the tracker and look-alike suggestions from shared posting words.
//
// Run:  node --test --test-concurrency=1 tests/shared/lookalike.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { companyProfiles, likedCompanies, suggestLookalikes, suggestionLines } from '../../lib/shared/lookalike.mjs';

const tracker = [
  { company: 'Northwind Robotics', status: 'Interview', score: '4.3/5' },
  { company: 'Blue Heron Analytics', status: 'Applied', score: '3.6/5' },
  { company: 'Quiet Co', status: 'Evaluated', score: '4.1/5' },
  { company: 'Nope Inc', status: 'Discarded', score: '2.0/5' },
  { company: '?', status: 'Applied', score: '4.5/5' },
];
const records = [
  { company: 'Northwind Robotics', title: 'Embedded Software Engineer, Robotics', source: 'github:simplify-newgrad' },
  { company: 'Northwind Robotics', title: 'Firmware Engineer New Grad', tags: ['robotics'] },
  { company: 'Blue Heron Analytics', title: 'Data Platform Engineer' },
  { company: 'Blue Heron Analytics', title: 'Analytics Backend Engineer, Python' },
  { company: 'Kite Automation', title: 'Robotics Firmware Engineer I', tags: ['robotics'] },
  { company: 'Kite Automation', title: 'Embedded Systems Intern' },
  { company: 'Granary Data', title: 'Backend Engineer, Data Platform' },
  { company: 'Shoe Store', title: 'Retail Sales Associate' },
  { company: 'Applied Before', title: 'Embedded Firmware Robotics Engineer' },
];

test('P6 normal: liked weights follow status and a high score; discarded and unknown companies are left out', () => {
  const liked = likedCompanies(tracker);
  assert.deepEqual(liked.map((l) => [l.company, l.weight]), [['Northwind Robotics', 4], ['Blue Heron Analytics', 1], ['Quiet Co', 1]]);
  assert.deepEqual(liked[0].reasons, ['interview', 'score 4.3']);
});

test('P6 normal: suggestions rank companies by overlap with liked ones and say why; excluded and unrelated ones are not suggested', () => {
  const liked = likedCompanies(tracker);
  const out = suggestLookalikes({ liked, profiles: companyProfiles(records), exclude: ['Applied Before'] });
  assert.deepEqual(out.map((s) => s.company), ['Kite Automation', 'Granary Data']);
  assert.deepEqual(out[0].like, ['Northwind Robotics']);
  assert.ok(out[0].shared.includes('robotics') && out[0].shared.includes('firmware'), out[0].shared.join(','));
  assert.match(suggestionLines(out)[0], /^1\. Kite Automation: like Northwind Robotics \(shared: /);
});

test('P6 edge: no liked companies, or no overlap of at least minShared words, gives no suggestions', () => {
  assert.deepEqual(suggestLookalikes({ liked: [], profiles: companyProfiles(records) }), []);
  const liked = likedCompanies(tracker);
  assert.deepEqual(suggestLookalikes({ liked, profiles: companyProfiles(records), minShared: 9 }), []);
});

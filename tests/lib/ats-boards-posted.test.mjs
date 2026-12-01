// lib/ats-boards.mjs parseBoard posted dates: Greenhouse takes first_published and falls back to updated_at; Lever
// (createdAt) and Ashby (publishedAt) keep their posted values. Fixture bodies only, no network.
//
// Run:  node --test --test-concurrency=1 tests/lib/ats-boards-posted.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBoard } from '../../lib/ats-boards.mjs';

const GH = 'https://job-boards.greenhouse.io/initrodelabs/jobs/8100001';
const ghJob = (dates) => ({ id: 8100001, title: 'Software Engineer Intern', absolute_url: GH, location: { name: 'Remote' }, ...dates });

// M-001-S7-vuak
test('M-001-S7-vuak normal: a Greenhouse job with first_published 2026-11-01 and updated_at 2026-11-28 is posted 2026-11-01', () => {
  const rows = parseBoard('greenhouse', { jobs: [ghJob({ first_published: '2026-11-01T09:00:00Z', updated_at: '2026-11-28T09:00:00Z' })] }, 'Initrode Labs');
  assert.deepEqual(rows, [{ company: 'Initrode Labs', title: 'Software Engineer Intern', location: 'Remote', url: GH, posted: '2026-11-01' }]);
});

// M-001-S8-vuak
test('M-001-S8-vuak edge: a Greenhouse job without first_published falls back to updated_at, and Lever and Ashby keep their posted values', () => {
  assert.equal(parseBoard('greenhouse', { jobs: [ghJob({ updated_at: '2026-11-28T09:00:00Z' })] }, 'Initrode Labs')[0].posted, '2026-11-28');
  const both = parseBoard('greenhouse', { jobs: [ghJob({ first_published: '2026-10-15T09:00:00Z', updated_at: '2026-11-28T09:00:00Z' })] }, 'Initrode Labs');
  assert.equal(both[0].posted, '2026-10-15');
  const LV = 'https://jobs.lever.co/globex/3c4d5e6f-0000-4000-8000-000000000001';
  const lever = parseBoard('lever', [{ id: '3c4d5e6f-0000-4000-8000-000000000001', text: 'Backend Engineer Intern', hostedUrl: LV, categories: { location: 'Remote' }, createdAt: Date.parse('2026-11-22T08:00:00Z') }], 'Globex');
  assert.equal(lever[0].posted, '2026-11-22');
  const ashby = parseBoard('ashby', { jobs: [{ id: 'a1', title: 'Platform Engineer Intern', jobUrl: 'https://jobs.ashbyhq.com/hooli/a1', location: 'Remote', publishedAt: '2026-11-21T08:00:00Z' }] }, 'Hooli');
  assert.equal(ashby[0].posted, '2026-11-21');
});

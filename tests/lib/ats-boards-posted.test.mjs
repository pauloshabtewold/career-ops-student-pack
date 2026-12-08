// lib/ats-boards.mjs parseBoard posted dates: Greenhouse takes first_published and falls back to updated_at; Lever
// (createdAt) and Ashby (publishedAt) keep their posted values. Fixture bodies only, no network.
//
// Run:  node --test --test-concurrency=1 tests/lib/ats-boards-posted.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBoard, readBoard, workdayLocation, workdayPosted } from '../../lib/ats-boards.mjs';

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

// CI-M-001-048: Workday lists carry only relative posted labels, counted back from the scan day.
test('Workday relative posted labels become dates counted back from today, and 30+ days dates 30 days back', () => {
  const today = '2026-12-08';
  assert.equal(workdayPosted('Posted Today', today), '2026-12-08');
  assert.equal(workdayPosted('Posted Yesterday', today), '2026-12-07');
  assert.equal(workdayPosted('Posted 3 Days Ago', today), '2026-12-05');
  assert.equal(workdayPosted('Posted 30+ Days Ago', today), '2026-11-08');
  assert.equal(workdayPosted('', today), '');
  const rows = parseBoard('workday', { total: 1, jobPostings: [{ title: 'Plant Intern', locationsText: 'Dayton, OH', externalPath: '/job/Dayton/Plant-Intern_R9', postedOn: 'Posted 2 Days Ago' }] }, 'Example Corp', { slug: 'examplecorp.wd5.myworkdayjobs.com/External', today });
  assert.deepEqual(rows, [{ company: 'Example Corp', title: 'Plant Intern', location: 'Dayton, OH', url: 'https://examplecorp.wd5.myworkdayjobs.com/External/job/Dayton/Plant-Intern_R9', posted: '2026-12-06' }]);
});

test('SmartRecruiters rows take releasedDate as posted and carry closes only when the row names a deadline', () => {
  const body = { totalFound: 2, content: [
    { id: '1001', name: 'Analyst Intern', location: { city: 'Austin', region: 'TX', country: 'us' }, releasedDate: '2026-11-30T15:00:00.000Z', applicationDeadline: '2027-01-15T00:00:00.000Z' },
    { id: '1002', name: 'Lab Intern', location: { fullLocation: 'Remote, US' }, releasedDate: '2026-12-01T15:00:00.000Z' },
  ] };
  const rows = parseBoard('smartrecruiters', body, 'Example Labs', { slug: 'ExampleLabs' });
  assert.deepEqual(rows, [
    { company: 'Example Labs', title: 'Analyst Intern', location: 'Austin, TX, us', url: 'https://jobs.smartrecruiters.com/ExampleLabs/1001', posted: '2026-11-30', closes: '2027-01-15' },
    { company: 'Example Labs', title: 'Lab Intern', location: 'Remote, US', url: 'https://jobs.smartrecruiters.com/ExampleLabs/1002', posted: '2026-12-01' },
  ]);
});

test('readBoard reads a second SmartRecruiters page only while the total says more postings remain, and stops at MAX_PAGES', async () => {
  const page = (offset, n, total) => ({ totalFound: total, content: Array.from({ length: n }, (_, i) => ({ id: String(offset + i), name: `Intern ${offset + i}`, location: {}, releasedDate: '2026-12-01' })) });
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    const offset = Number(new URL(url).searchParams.get('offset'));
    return new Response(JSON.stringify(page(offset, 100, 450)), { status: 200 });
  };
  const jobs = await readBoard({ kind: 'smartrecruiters', slug: 'ExampleLabs', company: 'Example Labs' }, fetchFn);
  assert.equal(urls.length, 2);
  assert.equal(jobs.length, 200);
});

// Review S6: Workday rows reach the location filter in upstream's shape.
test('Workday locations keep Fully Remote, treat an N Locations count as no place, and fall back to the job path', () => {
  assert.equal(workdayLocation({ locationsText: 'Boston, MA', remoteType: 'Fully Remote' }), 'Boston, MA · Remote');
  assert.equal(workdayLocation({ locationsText: 'Boston, MA', remoteType: 'Partially Remote' }), 'Boston, MA');
  assert.equal(workdayLocation({ locationsText: 'Remote - US', remoteType: 'Fully Remote' }), 'Remote - US');
  assert.equal(workdayLocation({ locationsText: '2 Locations' }), '');
  assert.equal(workdayLocation({ locationsText: '53 Locations', remoteType: 'Fully Remote' }), 'Remote');
  assert.equal(workdayLocation({ locationsText: '100 Locations Plaza' }), '100 Locations Plaza');
  assert.equal(workdayLocation({ locationsText: '', externalPath: '/job/Austin-TX/Plant-Intern_R9' }), 'Austin TX');
});

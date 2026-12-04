// SYNTHETIC FIXTURE: placeholder titles only.
// scripts/bigtech-feed.mjs: the field filter (preset include/exclude and early-career wording) and the robots.txt gate,
// which reads each planned source's host robots.txt once, as the User-agent the requests send, before any request to
// that host. Every fetch is injected; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRobotsChecker } from '../../lib/robots.mjs';
import { ROBOTS_PROBES, USER_AGENT } from '../../lib/shared/bigtech-sources.mjs';
import { bigtechFeed, fieldFilter, main, plannedSources } from '../../scripts/bigtech-feed.mjs';
import { makeRoot, TODAY } from '../helpers/script-harness.mjs';
import { resolvePaths } from '../../lib/paths.mjs';

test('bigtech-feed: the field filter keeps early-career titles of the preset fields and drops excluded or senior ones', () => {
  const keep = fieldFilter({ early_career: 'intern|new grad', title_rules: { include: ['software|data'], exclude: ['sales'] } }, {});
  assert.equal(keep({ title: 'Software Engineering Intern' }), true);
  assert.equal(keep({ title: 'Data Analyst, New Grad' }), true);
  assert.equal(keep({ title: 'Software Sales Intern' }), false, 'exclude rule');
  assert.equal(keep({ title: 'Marketing Intern' }), false, 'outside the include rules');
  assert.equal(keep({ title: 'Senior Software Engineer' }), false, 'not early career');
  assert.equal(keep({ title: 'Software Engineer', early: true }), true, "the source's own early-career flag");
  // No preset: no include rule, and the shared early-career wording keeps senior roles out.
  const any = fieldFilter({}, {});
  assert.equal(any({ title: 'Finance Intern' }), true);
  assert.equal(any({ title: 'Staff Engineer' }), false);
});

// A fetch that serves robots.txt per host and records every URL and User-agent it was asked for.
function robotsFetch(byHost) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ url: String(url), agent: init.headers?.['User-Agent'] ?? init.headers?.['user-agent'] });
    if (u.pathname !== '/robots.txt') throw new Error(`no page fetch expected in this test: ${url}`);
    const text = byHost[u.hostname];
    return text === undefined ? new Response('', { status: 404 }) : new Response(text, { status: 200 });
  };
  return { fetch, calls };
}

test('bigtech-feed: the robots gate checks every planned source host with the feed User-agent and skips a disallowed one', async () => {
  const { fetch, calls } = robotsFetch({
    'careers.amd.com': `User-agent: ${USER_AGENT}\nDisallow: /api/\n`,
    'api.lifeattiktok.com': 'User-agent: *\nCrawl-delay: 30\n',
  });
  const lines = [];
  const run = await plannedSources({ requested: ['apple', 'amd'], sourcesGiven: false, tiktokOn: true, checker: createRobotsChecker({ fetch, agent: USER_AGENT }), say: (l) => lines.push(l) });
  assert.deepEqual(run, ['apple']);
  assert.deepEqual(lines, ['bigtech-feed: amd skipped (robots.txt: robots.txt disallows /api/jobs)', 'bigtech-feed: tiktok skipped (robots.txt: crawl-delay 30 s above the 5 s cap)']);
  assert.deepEqual(calls.map((c) => c.url).sort(), ['https://api.lifeattiktok.com/robots.txt', 'https://careers.amd.com/robots.txt', 'https://jobs.apple.com/robots.txt']);
  assert.ok(calls.every((c) => c.agent === USER_AGENT), 'robots.txt is read as the agent the requests send');
});

test('bigtech-feed: a rule for another agent does not bind the feed, and AMD crawl-delay 5 stays within the cap', async () => {
  const { fetch } = robotsFetch({ 'careers.amd.com': 'User-agent: career-ops-student-pack\nDisallow: /\n\nUser-agent: *\nCrawl-delay: 5\n' });
  const run = await plannedSources({ requested: ['amd'], sourcesGiven: true, tiktokOn: false, checker: createRobotsChecker({ fetch, agent: USER_AGENT }), say: () => {} });
  assert.deepEqual(run, ['amd']);
});

test('bigtech-feed: tiktok is off unless asked for, and is not checked then', async () => {
  const { fetch, calls } = robotsFetch({});
  const lines = [];
  const run = await plannedSources({ requested: ['apple', 'amd'], sourcesGiven: false, tiktokOn: false, checker: createRobotsChecker({ fetch, agent: USER_AGENT }), say: (l) => lines.push(l) });
  assert.deepEqual(run, ['apple', 'amd']);
  assert.deepEqual(lines, ['bigtech-feed: tiktok off (bigtech_feed.tiktok is false)']);
  assert.ok(!calls.some((c) => c.url.includes('lifeattiktok')));
  assert.equal(Object.keys(ROBOTS_PROBES).sort().join(','), 'amd,apple,tiktok');
});

test('bigtech-feed: a run whose every source robots.txt refuses sends no page request and stages nothing', async () => {
  const r = makeRoot();
  try {
    const { fetch, calls } = robotsFetch({ 'jobs.apple.com': 'User-agent: *\nDisallow: /\n', 'careers.amd.com': 'User-agent: *\nDisallow: /\n' });
    const lines = [];
    const res = await bigtechFeed({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: TODAY, deps: { fetchFn: fetch, sleep: async () => {}, config: {}, preset: {}, say: (l) => lines.push(l) } });
    assert.deepEqual(res.rows, []);
    assert.equal(res.attempted, 0);
    assert.ok(calls.every((c) => c.url.endsWith('/robots.txt')), calls.map((c) => c.url).join(', '));
  } finally {
    r.cleanup();
  }
});

test('bigtech-feed: under the test runner main makes no request unless a fetch is given', async () => {
  const lines = [];
  assert.equal(await main([], { say: (l) => lines.push(l) }, { NODE_TEST_CONTEXT: 'child' }), 0);
  assert.deepEqual(lines, ['bigtech-feed: not run under the test runner (no fetch given)']);
});

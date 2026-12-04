// SYNTHETIC FIXTURE: placeholder companies only.
// scripts/ats-sweep.mjs auto-add: a board is added on its own only when its API host's robots.txt allows the read
// within the Crawl-delay cap, the same check research-sources runs; a disallowed board is dropped with one line that
// the state file carries to the digest. Blacklist domain rows match by host. robots.txt comes from an injected fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import * as yaml from 'js-yaml';
import { resolvePaths } from '../../lib/paths.mjs';
import { createRobotsChecker } from '../../lib/robots.mjs';
import { REPORT_FILE, STATE_FILE, robotsVetted, runSweep } from '../../scripts/ats-sweep.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-05';
const PORTALS = 'tracked_companies:\n  - name: Tracked Co\n    careers_url: https://jobs.ashbyhq.com/trackedco\n';
const offer = (company, url) => ({ company, title: 'Software Engineer, New Grad', url, location: 'Remote', source: 'x' });
const SWEEP = {
  date: TODAY, companiesScanned: 50, postingsKept: 4,
  offers: [
    offer('Kestrel Data', 'https://job-boards.greenhouse.io/kestreldata/jobs/1'),
    offer('Kestrel Data', 'https://job-boards.greenhouse.io/kestreldata/jobs/2'),
    offer('Lumen Freight', 'https://jobs.lever.co/lumenfreight/a'),
    offer('Lumen Freight', 'https://jobs.lever.co/lumenfreight/b'),
  ],
};

function fakeRunner() {
  return async (cmd, args) => {
    const script = basename(args[0]);
    if (script === 'scan-ats-full.mjs') return { code: 0, stdout: `${JSON.stringify(SWEEP)}\n`, stderr: '' };
    if (script === 'audit-portals.mjs') return { code: 0, stdout: JSON.stringify([{ name: 'Kestrel Data', verdict: 'ok', count: 9 }, { name: 'Lumen Freight', verdict: 'ok', count: 4 }]), stderr: '' };
    throw new Error(`unexpected ${script}`);
  };
}

function robotsFetch(byHost) {
  const calls = [];
  const fetch = async (url) => {
    const u = new URL(url);
    calls.push(String(url));
    const text = byHost[u.hostname];
    return text === undefined ? new Response('', { status: 404 }) : new Response(text, { status: 200 });
  };
  return { fetch, calls };
}

test('ats-sweep: a board whose API robots.txt disallows the read is not added, and the digest state names it', async () => {
  const r = makeRoot();
  try {
    r.write('portals.yml', PORTALS);
    const { fetch, calls } = robotsFetch({ 'api.lever.co': 'User-agent: *\nDisallow: /v0/\n' });
    const said = [];
    const res = await runSweep({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: TODAY, runner: fakeRunner(), autoAdd: true, robots: createRobotsChecker({ fetch }), say: (l) => said.push(l) });
    assert.deepEqual(res.added.map((p) => p.company), ['Kestrel Data']);
    assert.deepEqual(yaml.load(r.read('portals.yml')).tracked_companies.map((c) => c.name), ['Kestrel Data', 'Tracked Co']);
    assert.deepEqual(calls.sort(), ['https://api.lever.co/robots.txt', 'https://boards-api.greenhouse.io/robots.txt']);
    assert.ok(said.includes('ats-sweep: Lumen Freight (https://jobs.lever.co/lumenfreight) not added: robots.txt disallows /v0/postings/lumenfreight'), said.join('\n'));
    const state = JSON.parse(r.read(`data/${STATE_FILE}`));
    assert.deepEqual(state.robotsSkipped, ['Lumen Freight (https://jobs.lever.co/lumenfreight) not added: robots.txt disallows /v0/postings/lumenfreight']);
    assert.equal(state.robotsSkippedAt, TODAY);
    assert.match(r.read(`data/${REPORT_FILE}`), /- Lumen Freight \(https:\/\/jobs\.lever\.co\/lumenfreight\) not added: robots\.txt disallows/);
  } finally {
    r.cleanup();
  }
});

test('ats-sweep: a Crawl-delay above the 5 s cap drops the board; boards that cannot be added on their own are not checked', async () => {
  const { fetch, calls } = robotsFetch({ 'boards-api.greenhouse.io': 'User-agent: *\nCrawl-delay: 10\n' });
  const proposals = [
    { company: 'Kestrel Data', careers_url: 'https://job-boards.greenhouse.io/kestreldata', matches: 3, audit: { verdict: 'ok' } },
    { company: 'Empty Co', careers_url: 'https://jobs.lever.co/emptyco', matches: 3, audit: { verdict: 'empty' } },
    { company: 'One Match', careers_url: 'https://jobs.lever.co/onematch', matches: 1, audit: { verdict: 'ok' } },
  ];
  const res = await robotsVetted(proposals, createRobotsChecker({ fetch }));
  assert.deepEqual(res.proposals.map((p) => p.company), ['Empty Co', 'One Match']);
  assert.deepEqual(res.lines, ['ats-sweep: Kestrel Data (https://job-boards.greenhouse.io/kestreldata) not added: crawl-delay 10 s above the 5 s cap']);
  assert.deepEqual(calls, ['https://boards-api.greenhouse.io/robots.txt']);
});

test('ats-sweep: a blacklist domain row keeps boards on that host out of the proposals and the additions', async () => {
  const r = makeRoot();
  try {
    r.write('portals.yml', PORTALS);
    r.write('data/blacklist.md', '| Company | Since | Scope | Reason |\n|---|---|---|---|\n| lever.co | 2026-12-01 | domain | example |\n');
    const { fetch } = robotsFetch({});
    const res = await runSweep({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: TODAY, runner: fakeRunner(), autoAdd: true, robots: createRobotsChecker({ fetch }), say: () => {} });
    assert.deepEqual(res.proposals.map((p) => p.company), ['Kestrel Data']);
    assert.deepEqual(res.added.map((p) => p.company), ['Kestrel Data']);
  } finally {
    r.cleanup();
  }
});

test('ats-sweep: under the test runner with no checker given, no robots.txt is read and the sweep still adds', async () => {
  const r = makeRoot();
  try {
    r.write('portals.yml', PORTALS);
    const res = await runSweep({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: TODAY, runner: fakeRunner(), autoAdd: true, say: () => {} });
    assert.deepEqual(res.added.map((p) => p.company), ['Kestrel Data', 'Lumen Freight']);
  } finally {
    r.cleanup();
  }
});

// The fast lane's card signals at ingest: a classic LinkedIn search capture whose card lines carry an age, Easy Apply or
// Reposted line puts posted_at=, easy_apply=1 and li_reposted=1 notes on the new Pending rows and never a posted= note,
// so the normal ranking reads LinkedIn rows as before. The page comes from a fake read runner (deps.readPage) through
// fresh-scan --fast-lane's catch-up, the budget child process answers ok, and the clock is pinned. Fake companies and
// LinkedIn job ids only; no network, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { resolvePaths } from '../../lib/paths.mjs';
import { makeRoot, pipelineText, rowsOf } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-16';
// 10:00 in Chicago on TODAY, inside the LinkedIn window.
const READ_AT = new Date('2026-12-16T16:00:00.000Z');
const LI = (id) => `https://www.linkedin.com/jobs/view/${id}/`;
const CONFIG = ['chrome_in_schedule: "yes"', 'outreach:', '  linkedin_risk_ack: "2026-12-07"', 'linkedin_searches:', '  - data analyst intern', ''].join('\n');

// Classic search card shape: title, hidden copy with the badge, company, location, then the card's own lines.
const CAPTURE = [
  'data analyst intern in United States',
  '4 results',
  'Data Analyst Intern',
  'Data Analyst Intern with verification',
  'Example Robotics',
  'Austin, TX (On-site)',
  '3 hours ago',
  'Easy Apply',
  'Software Developer',
  'Software Developer',
  'Sample Labs',
  'Boone, NC (On-site)',
  'Viewed',
  'QA Intern',
  'QA Intern',
  'Demo Works',
  'Remote · 45 minutes ago',
  'ML Intern',
  'ML Intern with verification',
  'Example Analytics',
  'Milpitas, CA · Reposted 2 hours ago',
  '',
  '[1] Data Analyst Intern Data Analyst Intern with verification -> https://www.linkedin.com/jobs/view/4434210024/',
  '[2] Software Developer Software Developer -> https://www.linkedin.com/jobs/view/4484369864/',
  '[3] QA Intern QA Intern -> https://www.linkedin.com/jobs/view/4486804846/',
  '[4] ML Intern ML Intern with verification -> https://www.linkedin.com/jobs/view/4459777883/',
].join('\n');

function fakeRunner() {
  const calls = [];
  const runner = (cmd, args = []) => {
    const script = basename(String(args[0] ?? ''));
    calls.push({ script, args });
    if (script === 'budget.mjs') return 'ok';
    throw new Error(`unexpected child process: ${script}`);
  };
  return { runner, calls };
}


// M-002-S1
test('M-002-S1 normal: a classic capture with age and Easy Apply lines writes posted_at and easy_apply notes and no posted= note; an ageless card keeps none', async () => {
  const { fastLaneRun } = await import('../../scripts/fresh-scan.mjs');
  const r = makeRoot({ config: CONFIG });
  r.write('portals.yml', 'tracked_companies: []\n');
  r.write('data/pipeline.md', pipelineText());
  try {
    const run = fakeRunner();
    const res = await fastLaneRun({
      paths: resolvePaths({ root: r.root, dataDir: r.data }),
      today: TODAY,
      deps: { runner: run.runner, probe: { result: 'pass' }, readPage: async () => ({ ok: true, output: CAPTURE }), now: () => READ_AT, sleep: async () => {} },
    });
    assert.equal(res.added, 4);
    const text = r.read('data/pipeline.md');
    const pend = Object.fromEntries(rowsOf(text, 'Pending').map((x) => [x.url, x]));
    const line = (id) => text.split('\n').find((l) => l.includes(LI(id)));
    for (const id of [4434210024, 4484369864, 4486804846, 4459777883]) assert.doesNotMatch(line(id), /[;\s]posted=/, `no posted= note on ${id}`);

    assert.match(line(4434210024), /posted_at=2026-12-16T13:00:00\.000Z/, '3 hours before the read');
    assert.match(line(4434210024), /easy_apply=1/);
    assert.doesNotMatch(line(4484369864), /posted_at=|easy_apply=1/, 'the card with no age line has no signals');
    assert.match(line(4486804846), /posted_at=2026-12-16T15:15:00\.000Z/, 'the aged card after an ageless card gets its own age');
    assert.match(line(4459777883), /li_reposted=1/);
    assert.doesNotMatch(line(4459777883), /posted_at=/, 'a repost has no posting time');
    assert.ok(pend[LI(4434210024)], 'the row is in Pending');
  } finally {
    r.cleanup();
  }
});

test('M-002-S1 normal: an ATS board row is written exactly as before, with no card notes', async () => {
  const { rowLine, withPostedAt } = await import('../../scripts/fresh-scan.mjs');
  const board = { url: 'https://boards.greenhouse.io/examplerobotics/jobs/1001', company: 'Example Robotics', title: 'Software Engineering Intern', location: 'Remote', src: 'fresh-scan' };
  const [same] = withPostedAt([board], READ_AT);
  assert.equal(rowLine(same, TODAY), `- [ ] ${board.url} | Example Robotics | Software Engineering Intern | Remote | note: src=fresh-scan; imported=${TODAY}`);
});

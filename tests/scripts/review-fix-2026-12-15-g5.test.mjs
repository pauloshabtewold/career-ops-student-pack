// Review 2026-12-15 group g5, pack side. FD-1: the alert employer lookup answers per company, title and place, so a
// second city's job gets its own posting. FD-2: a robots.txt refusal for the short-link host is no failed request, marks
// no link tried= and is reported once. FD-3: a repeated alert job is not added to Flagged again. FD-4: an unexpanded list
// short link is no employer board in the company+title twin rule. SC-2: the stopped-daily digest line says what still
// runs. SC-3: every preset that turns on the usajobs feed gets the interview's offer to enable it. Invented companies and
// links; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { makeRoot, line, pipelineText, rowsOf, sectionText, PACK_ROOT } from '../helpers/script-harness.mjs';
import { runInbox } from '../../scripts/inbox.mjs';
import { mergePost } from '../../scripts/merge-post.mjs';
import { freeFilters } from '../../scripts/daily-triage.mjs';
import { politeFetch } from '../../lib/robots.mjs';

const TODAY = '2026-12-15';
const SHORT = (id) => `https://go.vansh.nyc/${id}`;
const GH = (n) => `https://boards.greenhouse.io/acme/jobs/${n}`;

// ---- FD-1 ----

test('FD-1 one alert title in three cities: each city gets its own lookup, so Seattle keeps its own posting', async () => {
  const r = makeRoot();
  try {
    writeFileSync(join(r.data, 'applications.md'), '# Applications\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n');
    const job = (location, id) => ({ title: 'Software Engineer Intern', company: 'Acme', location, job_id: id, jobId: id, site: 'linkedin' });
    const mail = { id: 'm-1', from: 'LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>', subject: 'New jobs for you', snippet: 'New jobs for you.', date: '2026-12-14T15:00:00.000Z', jobs: [job('Boston, MA', '4001'), job('Austin, TX', '4002'), job('Seattle, WA', '4003')] };
    const input = join(r.root, 'msgs.json');
    writeFileSync(input, JSON.stringify([mail]));
    const asked = [];
    // The board holds Austin and Seattle; a guessed board declines another city (FD-4 of 12-14).
    const board = { 'Austin, TX': GH(1), 'Seattle, WA': GH(2) };
    const findAtEmployer = async (row) => (asked.push(row.location), { url: board[row.location] ?? null, how: board[row.location] ? 'greenhouse' : 'none' });
    const argv = ['--backend', 'connector', '--input', input, '--root', r.root, '--data-dir', r.data, '--today', TODAY, '--resolve'];
    const res = await runInbox(argv, { runner: async () => ({ code: 0, stdout: '' }), assessmentDomains: [], out: () => {}, findAtEmployer });
    assert.equal(res.code, 0);
    assert.deepEqual(asked, ['Boston, MA', 'Austin, TX', 'Seattle, WA'], 'a declined Boston answer is not reused for the other cities');
    const staged = r.read('data/pipeline.staging.md').split('\n').filter((l) => l.startsWith('- [ ]'));
    assert.deepEqual(staged.map((l) => l.split(' | ')[0].slice(6)), ['needs-url', GH(1), GH(2)], staged.join('\n'));
  } finally {
    r.cleanup();
  }
});

// ---- FD-2 ----

// A short-link host whose robots.txt answers `status`/`body`; page requests are recorded and answer a redirect.
const robotsHost = (status, body) => {
  const calls = [];
  const fetch = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/robots.txt')) return new Response(body, { status });
    return new Response('', { status: 302, headers: { location: GH(String(url).split('/').pop()) } });
  };
  return { calls, fetchFn: politeFetch({ fetch, sleep: async () => {}, gapMs: 0 }) };
};
const shortRows = (n) => Array.from({ length: n }, (_, i) => line(SHORT(`s${i}`), `List Co ${i}`, 'Data Intern', 'Remote', 'src=github:list'));

test('FD-2 a robots.txt that disallows the short links sends no request, marks no link tried= and lets every row reach triage', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ pending: shortRows(6) }));
    const host = robotsHost(200, 'User-agent: *\nDisallow: /\n');
    const res = await mergePost({ dataDir: r.data, today: TODAY, fetchFn: host.fetchFn });
    assert.deepEqual(host.calls, ['https://go.vansh.nyc/robots.txt'], 'only robots.txt is read');
    const pending = rowsOf(r.read('data/pipeline.md'), 'Pending');
    assert.equal(pending.length, 6);
    for (const row of pending) {
      assert.ok(!row.notes.has('tried'), `no request was sent for ${row.url}`);
      assert.equal(row.notes.get('robots'), TODAY);
    }
    const free = freeFilters({ config: {}, root: r.root, dataDir: r.data, today: TODAY, left: 20 });
    assert.equal(free.keep.length, 6, 'no row is held for a later merge');
    assert.equal(res.notices.length, 1, 'reported once');
    assert.match(res.notices[0], /robots\.txt.*go\.vansh\.nyc.*6 short link/);
    // A later merge asks nothing more for them.
    const again = robotsHost(200, 'User-agent: *\nDisallow: /\n');
    await mergePost({ dataDir: r.data, today: '2026-12-16', fetchFn: again.fetchFn });
    assert.deepEqual(again.calls, []);
  } finally {
    r.cleanup();
  }
});

test('FD-2 an unreachable robots.txt marks nothing: the rows wait for the next merge, which expands them, and the run says so once', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ pending: shortRows(5) }));
    const down = robotsHost(503, '');
    const res = await mergePost({ dataDir: r.data, today: TODAY, fetchFn: down.fetchFn });
    assert.deepEqual(down.calls, ['https://go.vansh.nyc/robots.txt']);
    const pending = rowsOf(r.read('data/pipeline.md'), 'Pending');
    assert.ok(pending.every((row) => !row.notes.has('tried') && !row.notes.has('robots')), sectionText(r.read('data/pipeline.md'), 'Pending'));
    assert.equal(res.notices.length, 1);
    assert.match(res.notices[0], /next merge/);
    const up = robotsHost(200, 'User-agent: *\nAllow: /\n');
    await mergePost({ dataDir: r.data, today: '2026-12-16', fetchFn: up.fetchFn });
    assert.equal(rowsOf(r.read('data/pipeline.md'), 'Pending').filter((row) => row.url.startsWith(GH(''))).length, 5);
  } finally {
    r.cleanup();
  }
});

// ---- FD-3 / FD-D1 ----

test('FD-3 a needs-url alert job repeated by a later alert is not added again; the employer posting still queues', async () => {
  const r = makeRoot();
  try {
    const alertRow = (day) => line('needs-url', 'Meta', 'Software Engineer Intern', 'Menlo Park, CA', `src=linkedin-alert; extid=4001; imported=${day}`);
    r.write('data/pipeline.staging.md', `${alertRow('2026-12-10')}\n`);
    await mergePost({ dataDir: r.data, today: '2026-12-10' });
    r.write('data/pipeline.staging.md', `${alertRow('2026-12-11')}\n`);
    const res = await mergePost({ dataDir: r.data, today: '2026-12-11' });
    assert.equal(res.stats.dupCT, 1);
    // Round 6: the alert row waits in Pending under its needs-url:<key> placeholder, no longer in Flagged.
    const waiting = sectionText(r.read('data/pipeline.md'), 'Pending');
    assert.equal(waiting.split('\n').filter((l) => l.startsWith('- [ ] needs-url:')).length, 1, waiting);
    r.write('data/pipeline.staging.md', `${line('https://www.metacareers.com/jobs/77', 'Meta', 'Software Engineer Intern', 'Menlo Park, CA', 'src=bigtech-feed')}\n`);
    await mergePost({ dataDir: r.data, today: '2026-12-12' });
    assert.deepEqual(rowsOf(r.read('data/pipeline.md'), 'Pending').map((x) => x.url), ['https://www.metacareers.com/jobs/77'], 'a Flagged twin never knocks out an employer row');
  } finally {
    r.cleanup();
  }
});

// ---- FD-4 ----

test('FD-4 an unexpanded short link is no employer board: the same title on an employer board still queues', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ pending: [line(SHORT('abc'), 'Acme', 'Software Engineer Intern', 'Austin, TX', 'src=github:list; check=url; tried=2026-12-10')] }));
    r.write('data/pipeline.staging.md', `${line(GH(77), 'Acme', 'Software Engineer Intern', 'Seattle, WA', 'src=github-feed')}\n`);
    const res = await mergePost({ dataDir: r.data, today: TODAY });
    assert.equal(res.stats.dupCT, 0);
    assert.deepEqual(rowsOf(r.read('data/pipeline.md'), 'Pending').map((x) => x.url), [SHORT('abc'), GH(77)]);
  } finally {
    r.cleanup();
  }
});

// ---- SC-2 ----

test('SC-2 the stopped-daily digest line names what still runs after daily.mjs stopped', async () => {
  const { scheduledRun, DAILY_STOPPED_LINE } = await import('../../scripts/scheduled.mjs');
  const r = makeRoot({ config: 'automation: scheduled-discovery-plus-triage\n' });
  try {
    const started = [];
    const runner = (cmd, argv) => {
      const name = String(argv.find((a) => /\.mjs$/.test(a)) ?? '').split(/[\\/]/).pop();
      started.push(name);
      return name === 'daily.mjs' ? `${DAILY_STOPPED_LINE} early (snapshot failed)\n` : '';
    };
    await scheduledRun({ root: r.root, packRoot: PACK_ROOT, dataDir: r.data, runner, out: () => {}, today: TODAY, passThrough: [] });
    const digest = readFileSync(join(r.data, 'digest', `student-${TODAY}.md`), 'utf8');
    assert.doesNotMatch(digest, /nothing else in the daily run ran/);
    assert.match(digest, /feeds and merge may not have run; the inbox pass, triage and autopilot still run/);
    assert.ok(started.includes('daily-triage.mjs'), started.join(','));
  } finally {
    r.cleanup();
  }
});

// ---- SC-3 ----

test('SC-3 every preset that turns on the usajobs feed is offered the feed in the interview', () => {
  const interview = readFileSync(join(PACK_ROOT, 'interview', 'interview.md'), 'utf8');
  const step = interview.split('\n').find((l) => /enable usajobs/.test(l));
  const withFeed = readdirSync(join(PACK_ROOT, 'presets'))
    .filter((f) => f.endsWith('.yml'))
    .filter((f) => yaml.load(readFileSync(join(PACK_ROOT, 'presets', f), 'utf8'))?.sources?.usajobs === true)
    .map((f) => f.replace(/\.yml$/, ''));
  assert.ok(withFeed.includes('cybersecurity') && withFeed.includes('policy-government'), withFeed.join(','));
  for (const id of withFeed) assert.match(step, new RegExp(`\`${id}\``), `${id} sets sources.usajobs but the interview never offers the feed`);
  const alerts = interview.split('\n').find((l) => /^Second batch, alerts/.test(l));
  assert.doesNotMatch(alerts, /USAJOBS for policy students/);
});


// The fast lane's once-a-day catch-up (fresh-scan.mjs --fast-lane): each saved search is read once a local day with the
// 24-hour filter under linkedin.fast_lane_read, then fast-lane-resolve looks the new 24-hour LinkedIn rows up at the
// employer before the hourly triage counts them. Every gate stops with one digest note naming the reason and the searches
// left unread. The page read is a fake read runner, budget.mjs runs as a child process with a pinned day where the test is
// about the budget, and the browser queue runs in process. Fake companies, boards and LinkedIn job ids only; no network,
// no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { resolvePaths } from '../../lib/paths.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { DAY, at, liRow, makePack, many, row as logRow, run as budget } from '../helpers/budget-harness.mjs';
import { PACK_ROOT, makeRoot, pipelineText, rowsOf } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-16';
const TOMORROW = '2026-12-17';
// Chicago local times on TODAY.
const local = (hh, mm = 0, day = TODAY) => new Date(`${day}T${String(hh + 6).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00.000Z`);
const LI = (id) => `https://www.linkedin.com/jobs/view/${id}/`;
const LOG_HEADER = ['ts', 'date', 'session', 'action', 'target', 'company', 'approval', 'detail'];
const SEARCHES = ['data analyst intern', 'software engineer intern', 'qa intern'];
const ACK = ['outreach:', '  linkedin_risk_ack: "2026-12-07"'];
const configText = ({ gate = true, ack = true, lane = null, searches = SEARCHES, automation = null } = {}) => [
  ...(gate ? ['chrome_in_schedule: "yes"'] : []),
  ...(ack ? ACK : []),
  ...(automation ? [`automation: ${automation}`] : []),
  ...(lane ? ['fast_lane:', ...Object.entries(lane).map(([k, v]) => `  ${k}: ${v}`)] : []),
  'linkedin_searches:',
  ...searches.map((s) => `  - ${s}`),
  '',
].join('\n');
const PORTALS = ['tracked_companies:', '  - name: Example Robotics', '    careers_url: https://boards.greenhouse.io/examplerobotics', '    enabled: true', ''].join('\n');

// One card per search page: the first search's card is at Example Robotics, three hours old.
const CARDS = {
  'data analyst intern': [4434210024, 'Data Analyst Intern', 'Example Robotics', '3 hours ago'],
  'software engineer intern': [4484369864, 'Software Engineer Intern', 'Sample Labs', '5 hours ago'],
  'qa intern': [4486804846, 'QA Intern', 'Demo Works', '45 minutes ago'],
};
const capture = (keywords) => {
  const [id, title, company, age] = CARDS[keywords];
  return [`${keywords} in United States`, '1 result', title, title, company, 'Remote', age, '', `[1] ${title} ${title} -> ${LI(id)}`].join('\n');
};

// budget answers the budget.mjs calls in order (a string or an Error with status and stdout, as execFileSync throws), then
// 'ok' once they run out.
function fakes({ fail = {}, budget = [] } = {}) {
  const calls = [];
  const answers = [...budget];
  const runner = (cmd, args = []) => {
    const script = basename(String(args[0] ?? ''));
    calls.push({ script, args: args.slice(1) });
    if (script === 'budget.mjs') {
      const next = answers.shift() ?? 'ok';
      if (next instanceof Error) throw next;
      return next;
    }
    throw new Error(`unexpected child process: ${script}`);
  };
  const readPage = async ({ url }) => {
    const keywords = new URL(url).searchParams.get('keywords');
    calls.push({ script: 'readPage', url, keywords });
    const n = calls.filter((c) => c.script === 'readPage').length;
    if (fail[n] === 'throw') throw new Error('Chrome tab closed');
    if (fail[n] === 'empty') return { ok: true, output: '' };
    return { ok: true, output: capture(keywords) };
  };
  const sleeps = [];
  return { calls, runner, readPage, sleeps, sleep: async (ms) => sleeps.push(ms) };
}

function setup({ config = configText(), rows = [] } = {}) {
  const r = makeRoot({ config });
  r.write('portals.yml', PORTALS);
  r.write('data/pipeline.md', pipelineText());
  if (rows.length) r.write('data/action-log.tsv', serializeTsv(LOG_HEADER, rows));
  return { r, paths: resolvePaths({ root: r.root, dataDir: r.data }) };
}

async function catchUp(paths, { now = local(10), today = TODAY, f = fakes(), probe = { result: 'pass' }, extra = {} } = {}) {
  const { fastLaneRun } = await import('../../scripts/fresh-scan.mjs');
  const res = await fastLaneRun({ paths, today, deps: { runner: f.runner, readPage: f.readPage, sleep: f.sleep, probe, now: () => now, ...extra } });
  return { res, f, reads: f.calls.filter((c) => c.script === 'readPage'), budget: f.calls.filter((c) => c.script === 'budget.mjs') };
}

const digest = (r, day = TODAY) => (r.exists(`data/digest/fresh-${day}.md`) ? r.read(`data/digest/fresh-${day}.md`) : '');
const laneNotes = (r, day) => digest(r, day).split('\n').filter((l) => /fast lane:/.test(l));
const stopNotes = (r, day) => laneNotes(r, day).filter((l) => !/read \(past 24 hours\)/.test(l));

// M-002-S2
test('M-002-S2 normal: the first in-window run reads each saved search once over 24 hours, then the employer step and the hourly triage count the rows', async () => {
  const { r, paths } = setup();
  try {
    const { res, reads, budget: spent, f } = await catchUp(paths);
    assert.deepEqual(reads.map((c) => c.keywords), SEARCHES, 'each saved search once, in order');
    assert.ok(reads.every((c) => new URL(c.url).searchParams.get('f_TPR') === 'r86400'), 'the 24-hour filter');
    assert.equal(spent.filter((c) => c.args[0] === 'log' && c.args[1] === 'linkedin.fast_lane_read').length, 3, 'three budget log rows');
    assert.equal(spent.filter((c) => c.args[0] === 'check' && c.args[1] === 'linkedin.fast_lane_read').length, 3);
    assert.deepEqual(f.sleeps, [90000, 90000], 'the fixed 90 s gap before the second and third read');
    assert.equal(res.added, 3);

    const { fastLaneResolve } = await import('../../scripts/fast-lane-resolve.mjs');
    const board = { jobs: [{ id: 7001, title: 'Data Analyst Intern', absolute_url: 'https://boards.greenhouse.io/examplerobotics/jobs/7001', location: { name: 'Remote' }, updated_at: `${TODAY}T09:00:00-06:00` }] };
    const fetch = async (input) => {
      const url = String(input?.url ?? input);
      if (url.startsWith('https://boards-api.greenhouse.io/v1/boards/examplerobotics/jobs')) return new Response(JSON.stringify(board), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response('', { status: 404 });
    };
    const config = { ...(await (await import('../../lib/config.mjs')).loadStudentConfig({ root: r.root })) };
    const resolved = await fastLaneResolve({ paths, config, today: TODAY, now: local(10, 5), deps: { fetch } });
    assert.equal(resolved.resolved, 1, resolved.lines.join('\n'));
    const text = r.read('data/pipeline.md');
    const row = text.split('\n').find((l) => l.includes('boards.greenhouse.io/examplerobotics/jobs/7001'));
    assert.ok(row, text);
    assert.match(row, new RegExp(`orig=${LI(4434210024).replace(/[/.?]/g, '\\$&')}`));
    assert.match(row, /posted_at=2026-12-16T13:00:00\.000Z/, 'the card notes stay on the resolved row');
    assert.ok(!rowsOf(text, 'Pending').some((x) => x.url === LI(4434210024)), 'the LinkedIn URL is replaced in place');
    assert.equal(rowsOf(text, 'Pending').length, 3, 'no row added or lost');

    // The hourly run: the catch-up's and the employer step's rows reach the hourly triage before autopilot.
    const { freshRun } = await import('../../scripts/scheduled.mjs');
    const hourly = makeRoot({ config: configText({ automation: 'scheduled-discovery-plus-triage' }) });
    const order = [];
    const out = [];
    try {
      const runner = (cmd, args) => {
        const name = basename(String(args[0]));
        order.push(args.includes('--fast-lane') ? 'fresh-scan.mjs --fast-lane' : name);
        if (name === 'fresh-scan.mjs') return args.includes('--fast-lane') ? 'fresh-scan: 3 new row(s)' : 'fresh-scan: 0 new row(s)';
        if (name === 'fast-lane-resolve.mjs') return 'fast-lane-resolve: 1 resolved';
        return '';
      };
      await freshRun({ root: hourly.root, packRoot: PACK_ROOT, passThrough: [], dataDir: hourly.data, runner, out: (l) => out.push(String(l)), sweep: () => null });
      const pos = (n) => order.indexOf(n);
      assert.ok(pos('fresh-scan.mjs') < pos('fresh-scan.mjs --fast-lane'), order.join(','));
      assert.ok(pos('fresh-scan.mjs --fast-lane') < pos('fast-lane-resolve.mjs'), order.join(','));
      assert.ok(pos('fast-lane-resolve.mjs') < pos('daily-triage.mjs'), `the employer step runs before the hourly triage: ${order.join(',')}`);
      assert.ok(pos('daily-triage.mjs') < pos('autopilot.mjs') && pos('autopilot.mjs') < pos('rank-queue.mjs'), order.join(','));
    } finally {
      hourly.cleanup();
    }
    // Without triage automation the hourly triage names the rows it was handed: 0 + 3 + 1.
    const plain = makeRoot({ config: configText() });
    const said = [];
    try {
      const runner = (cmd, args) => {
        const name = basename(String(args[0]));
        if (name === 'fresh-scan.mjs') return args.includes('--fast-lane') ? 'fresh-scan: 3 new row(s)' : 'fresh-scan: 0 new row(s)';
        if (name === 'fast-lane-resolve.mjs') return 'fast-lane-resolve: 1 resolved';
        return '';
      };
      await freshRun({ root: plain.root, packRoot: PACK_ROOT, passThrough: [], dataDir: plain.data, runner, out: (l) => said.push(String(l)), sweep: () => null });
      assert.ok(said.some((l) => /\(4 new this hour\)/.test(l)), said.join('\n'));
    } finally {
      plain.cleanup();
    }
  } finally {
    r.cleanup();
  }
});

// M-002-S8
test('M-002-S8 edge: a second catch-up the same local day reads no page; the next local day reads every search again', async () => {
  const { r, paths } = setup();
  try {
    assert.equal((await catchUp(paths)).reads.length, 3);
    const again = await catchUp(paths, { now: local(11) });
    assert.equal(again.reads.length, 0);
    assert.equal(again.budget.length, 0, 'no budget row either');
    assert.ok(laneNotes(r).some((l) => /every saved search read today/.test(l)));
    const next = await catchUp(paths, { now: local(9, 0, TOMORROW), today: TOMORROW });
    assert.deepEqual(next.reads.map((c) => c.keywords), SEARCHES);
  } finally {
    r.cleanup();
  }
});

// M-002-S10
test('M-002-S10 edge: budget.mjs refuses the seventh fast-lane read of a day and makes a read 60 s after another LinkedIn read wait', async () => {
  const ack = 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n';
  const six = await makePack({ config: ack, rows: many(6, (i) => liRow({ ts: at(DAY, 8, i * 10), action: 'linkedin.fast_lane_read', target: 'fast-lane' })) });
  const five = await makePack({ config: ack, rows: many(5, (i) => liRow({ ts: at(DAY, 8, i * 10), action: 'linkedin.fast_lane_read', target: 'fast-lane' })) });
  const recent = await makePack({ config: ack, rows: [liRow({ ts: at(DAY, 11, 59), action: 'linkedin.fresh_search', target: 'fresh-search' })] });
  try {
    const seventh = budget(six, ['check', 'linkedin.fast_lane_read', '--target', 'fast-lane']);
    assert.equal(seventh.code, 3, seventh.stdout + seventh.stderr);
    assert.match(seventh.stdout + seventh.stderr, /linkedin_fast_lane_reads_per_day/);
    const sixth = budget(five, ['check', 'linkedin.fast_lane_read', '--target', 'fast-lane']);
    assert.equal(sixth.code, 0, sixth.stdout + sixth.stderr);
    const wait = budget(recent, ['check', 'linkedin.fast_lane_read', '--target', 'fast-lane', '--json']);
    assert.equal(wait.code, 4, wait.stdout + wait.stderr);
    const res = JSON.parse(wait.stdout);
    assert.match(res.reason, /^fast_lane_read_gap_s:/);
    assert.equal(res.earliest, new Date(at(DAY, 11, 59).getTime() + 90000).toISOString(), '90 s after the other read');
  } finally {
    for (const p of [six, five, recent]) p.cleanup();
  }
});

// M-002-S11
test('M-002-S11 error: each closed gate reads no page and writes one note naming the reason and every unread search', async () => {
  const unread = SEARCHES.map((s) => `"${s}"`).join(', ');
  const cases = [
    ['off', { config: configText({ lane: { enabled: 'off' } }) }, {}, /fast lane: off/],
    ['no ack', { config: configText({ ack: false }) }, {}, /not acknowledged/],
    ['07:59', {}, { now: local(7, 59) }, /outside the LinkedIn window/],
    ['apply session', {}, { extra: { applySessionActive: () => true } }, /apply session active/],
    ['guard paused', { rows: [{ ts: local(9).toISOString(), date: TODAY, session: 's', action: 'linkedin.guard', target: '', company: '', approval: '', detail: 'state=logged-out' }] }, {}, /paused/],
    ['warning today', { rows: [{ ts: local(9).toISOString(), date: TODAY, session: 's', action: 'linkedin.warning', target: '', company: '', approval: '', detail: '' }] }, {}, /warning logged today/],
  ];
  for (const [name, init, opts, why] of cases) {
    const { r, paths } = setup(init);
    try {
      const { reads, budget: spent } = await catchUp(paths, opts);
      assert.equal(reads.length, 0, `${name}: no page`);
      assert.equal(spent.length, 0, `${name}: no budget row`);
      const notes = stopNotes(r);
      assert.equal(notes.length, 1, `${name}: one note\n${digest(r)}`);
      assert.match(notes[0], why, name);
      assert.ok(notes[0].includes(`not read today: ${unread}`), `${name}: ${notes[0]}`);
    } finally {
      r.cleanup();
    }
  }
  const { r, paths } = setup();
  try {
    assert.equal((await catchUp(paths, { now: local(8, 0) })).reads.length, 3, '08:00 reads');
  } finally {
    r.cleanup();
  }
});

test('M-002-S11 error: a read that throws or comes back empty on search 2 stops the loop, leaves search 2 due with its budget row spent, and notes the error', async () => {
  for (const kind of ['throw', 'empty']) {
    const { r, paths } = setup();
    try {
      const { reads, budget: spent } = await catchUp(paths, { f: fakes({ fail: { 2: kind } }) });
      assert.deepEqual(reads.map((c) => c.keywords), SEARCHES.slice(0, 2), `${kind}: the loop stops at search 2`);
      assert.equal(spent.filter((c) => c.args[0] === 'log').length, 2, `${kind}: search 2's budget row is spent`);
      const state = JSON.parse(r.read('data/fast-lane-catchup.json'));
      assert.match(JSON.stringify(state), /data analyst intern/);
      assert.doesNotMatch(JSON.stringify(state), /software engineer intern/, `${kind}: search 2 is not marked read`);
      const notes = stopNotes(r);
      assert.equal(notes.length, 1, digest(r));
      assert.match(notes[0], kind === 'throw' ? /Chrome tab closed/ : /empty page/);
      assert.ok(notes[0].includes('not read today: "software engineer intern", "qa intern"'), notes[0]);
    } finally {
      r.cleanup();
    }
  }
});

// M-002-S13
test('M-002-S13 error: with the read gate closed the catch-up records a skip; the browser queue lists linkedin-fast-lane, begin spends the read and done ingests it', async () => {
  const day = '2026-12-07';
  const noon = new Date('2026-12-07T18:00:00Z');
  const { r, paths } = setup({ config: configText({ gate: false, searches: ['data analyst intern'] }) });
  try {
    const first = await catchUp(paths, { now: noon, today: day, probe: null });
    assert.equal(first.reads.length, 0);
    assert.ok(laneNotes(r, day).some((l) => /scheduled reads off; run my browser queue/.test(l)), digest(r, day));
    const { readSkips } = await import('../../lib/read-runner.mjs');
    assert.deepEqual(readSkips(paths).map((e) => [e.id, e.reason]), [['linkedin-fast-lane', 'scheduled-reads-off']], 'a browser-queue skip is recorded');

    const { main } = await import('../../scripts/browser-queue.mjs');
    const bq = async (argv) => {
      const lines = [];
      const code = await main([...argv, '--root', r.root, '--data-dir', r.data, '--today', day], { out: (l) => lines.push(l), now: noon, env: { ...process.env, CAREER_OPS_SCHEDULED: '' }, queue: [] });
      return { code, out: lines.join('\n') };
    };
    const list = await bq(['list']);
    assert.match(list.out, /\(linkedin-fast-lane\)/, list.out);
    const begin = await bq(['begin', 'linkedin-fast-lane']);
    assert.equal(begin.code, 0, begin.out);
    assert.match(begin.out, /f_TPR=r86400/);
    assert.match(r.read('data/action-log.tsv'), /linkedin\.fast_lane_read/);
    const token = /token: ([0-9a-f]{16})/.exec(begin.out)?.[1];
    const page = join(r.root, 'page.json');
    r.write('page.json', JSON.stringify({
      url: 'https://www.linkedin.com/jobs/search/?keywords=data%20analyst%20intern&f_TPR=r86400',
      title: 'Jobs | LinkedIn',
      text: 'data analyst intern in United States\nData Analyst Intern\nExample Robotics\nRemote\n3 hours ago',
      links: [{ text: 'Data Analyst Intern', href: LI(4434210024) }],
    }));
    const done = await bq(['done', 'linkedin-fast-lane', '--token', token, '--page', page]);
    assert.equal(done.code, 0, done.out);
    assert.ok(rowsOf(r.read('data/pipeline.md'), 'Pending').some((x) => x.url === LI(4434210024)));
    assert.match(r.read('data/fast-lane-catchup.json'), /data analyst intern/);
    assert.doesNotMatch((await bq(['list'])).out, /\(linkedin-fast-lane\)/, 'the search is done for the day');
  } finally {
    r.cleanup();
  }
});

// budget.mjs's wait answer (exit 4) as execFileSync throws it, naming earliest.
const waitUntil = (earliest) => Object.assign(new Error('Command failed'), { status: 4, stdout: `wait: earliest allowed (${earliest.toISOString()})\n` });

// M-002-S14
test('M-002-S14 edge: a first budget check that waits up to fast_lane_read_gap_s plus the margin, as right after the hourly read, is slept out and checked again; a refusal, a longer wait or a third wait in a row stops the catch-up', async () => {
  const now = local(10);
  {
    const { r, paths } = setup();
    try {
      const f = fakes({ budget: [waitUntil(new Date(now.getTime() + 75000))] });
      const { reads, budget: spent } = await catchUp(paths, { now, f });
      assert.deepEqual(reads.map((c) => c.keywords), SEARCHES, 'every search is read after the wait');
      assert.equal(f.sleeps[0], 75000, 'the wait budget.mjs named, then the fixed gaps');
      assert.deepEqual(f.sleeps.slice(1), [90000, 90000]);
      assert.equal(spent.filter((c) => c.args[0] === 'check').length, 4, 'the first check runs twice');
      assert.equal(stopNotes(r).length, 0, digest(r));
    } finally {
      r.cleanup();
    }
  }
  const stopping = [
    ['a wait past the gap and margin', waitUntil(new Date(now.getTime() + 600000)), /LinkedIn read not allowed \(wait: earliest allowed/],
    ['a refusal', Object.assign(new Error('Command failed'), { status: 3, stdout: 'refused: linkedin_fast_lane_reads_per_day: 6 of 6 LinkedIn fast-lane reads today\n' }), /linkedin_fast_lane_reads_per_day/],
  ];
  for (const [name, answer, why] of stopping) {
    const { r, paths } = setup();
    try {
      const f = fakes({ budget: [answer] });
      const { reads } = await catchUp(paths, { now, f });
      assert.equal(reads.length, 0, `${name}: no page`);
      assert.deepEqual(f.sleeps, [], `${name}: no sleep`);
      const notes = stopNotes(r);
      assert.equal(notes.length, 1, `${name}\n${digest(r)}`);
      assert.match(notes[0], why, name);
    } finally {
      r.cleanup();
    }
  }
  {
    const { r, paths } = setup();
    try {
      const wait = () => waitUntil(new Date(now.getTime() + 60000));
      const f = fakes({ budget: [wait(), wait(), wait()] });
      const { reads } = await catchUp(paths, { now, f });
      assert.equal(reads.length, 0, 'a third wait in a row stops: two waits slept out at most');
      assert.deepEqual(f.sleeps, [60000, 60000]);
      assert.equal(stopNotes(r).length, 1, digest(r));
      assert.match(stopNotes(r)[0], /LinkedIn read not allowed \(wait: earliest allowed/);
    } finally {
      r.cleanup();
    }
  }
});

// M-002-S15
test('M-002-S15 edge: right after the hourly read the real budget.mjs answers the fast-lane gap, then that read\'s LinkedIn gap; the catch-up sleeps out both and reads every search', async () => {
  // The hourly fresh_search row is 50 s old with a drawn LinkedIn gap to +115 s. budget.mjs, pinned to noon, answers the
  // first check (the 90 s fast-lane gap, 40 s away) and, with the rows 40 s older, the re-check after that sleep (the
  // LinkedIn gap, 25 s away). Both answers are its real output, fed to the catch-up in order; the third check is ok.
  const noon = at(DAY, 12, 0);
  const answer = async (ageMs) => {
    const ts = new Date(noon.getTime() - ageMs);
    const p = await makePack({ config: ACK.join('\n') + '\n', rows: [logRow({ ts, action: 'linkedin.fresh_search', target: 'fresh-search', detail: `next_allowed=${new Date(ts.getTime() + 115000).toISOString()}` })] });
    try {
      const res = budget(p, ['check', 'linkedin.fast_lane_read', '--target', 'fast-lane']);
      assert.equal(res.code, 4, res.stdout + res.stderr);
      return Object.assign(new Error('Command failed'), { status: res.code, stdout: res.stdout });
    } finally {
      p.cleanup();
    }
  };
  const first = await answer(50000);
  const second = await answer(90000);
  const { r, paths } = setup();
  try {
    const f = fakes({ budget: [first, second] });
    const { reads, budget: spent } = await catchUp(paths, { now: noon, today: DAY, f });
    assert.deepEqual(f.sleeps, [40000, 25000, 90000, 90000], 'the two waits budget.mjs named, then the fixed gaps');
    assert.deepEqual(reads.map((c) => c.keywords), SEARCHES, 'every search is read after the two waits');
    assert.equal(spent.filter((c) => c.args[0] === 'check').length, 5, 'the first check runs three times');
    assert.equal(stopNotes(r, DAY).length, 0, digest(r, DAY));
  } finally {
    r.cleanup();
  }
});

// Pipeline 7 pack triage: the newest-first pick order with the day's own rows first, the hourly triage of fresh rows
// inside the daily budget and its skip line, the section-aware job text and fit-unknown rows, the opt-in role mix and
// per-requisition holds in rank-queue, and the Sunday false-drop sample on the triage agent at the standard tier.
// The triage harness answers fetch-jd.mjs and claude in process; no model call, no network. Fake companies only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOURLY_LIMIT, FIT_UNKNOWN_REASON, dailyTriage, selectUntriagedRows } from '../../scripts/daily-triage.mjs';
import { freshAdded, hourlyTriage } from '../../scripts/scheduled.mjs';
import { falseDropSample } from '../../scripts/false-drop-sample.mjs';
import { rankQueue } from '../../scripts/rank-queue.mjs';
import { parsePipeline } from '../../lib/pipeline-md.mjs';
import { PLUS, TODAY, args, jobUrl, line, makeRunner, makeTriageRoot, sentUrls, writeLedger, digestFile } from '../helpers/triage-harness.mjs';
import { pipelineText, rowsOf } from '../helpers/script-harness.mjs';

const withRoot = async (opts, fn) => {
  const r = makeTriageRoot(opts);
  try {
    await fn(r);
  } finally {
    r.cleanup();
  }
};
const day = (n) => `2026-10-${String(n).padStart(2, '0')}`;

test('M-005-AC1 untriaged rows go early-career first, then GitHub-list rows, then the rest, newest first in each group', () =>
  withRoot({
    pending: [
      line(jobUrl(1), 'Fakeco A', 'Data Analyst', 'Remote', `src=scan; imported=${day(10)}`),
      line(jobUrl(2), 'Fakeco B', 'Backend Engineer', 'Remote', `src=github-lists; imported=${day(11)}`),
      line(jobUrl(3), 'Fakeco C', 'Software Engineering Intern', 'Remote', `src=scan; imported=${day(9)}`),
      line(jobUrl(4), 'Fakeco D', 'Platform Engineer', 'Remote', `src=github-lists; imported=${day(20)}`),
      line(jobUrl(5), 'Fakeco E', 'New Grad Software Engineer', 'Remote', `src=scan; imported=${day(15)}`),
      line(jobUrl(6), 'Fakeco F', 'Data Engineer', 'Remote', `src=scan; imported=${day(18)}`),
    ],
  }, async (r) => {
    const order = selectUntriagedRows(r.data, Infinity).map((x) => x.url);
    assert.deepEqual(order, [jobUrl(5), jobUrl(3), jobUrl(4), jobUrl(2), jobUrl(6), jobUrl(1)]);
  }));

test('M-005-AC2 with a 1000-row backlog and budget 100 a row added today is selected in today\'s run', () => {
  const old = Array.from({ length: 1000 }, (_, i) => line(jobUrl(i + 1), `Fakeco ${i}`, 'Software Engineering Intern', 'Remote', `src=github-lists; imported=${day(1 + (i % 20))}`));
  const today = line(jobUrl(2001), 'Fakeco Today', 'Data Analyst', 'Remote', `src=scan; imported=${TODAY}`);
  return withRoot({ pending: [...old, today] }, async (r) => {
    const picked = selectUntriagedRows(r.data, 100, TODAY).map((x) => x.url);
    assert.equal(picked.length, 100);
    assert.equal(picked[0], jobUrl(2001), 'the day\'s own row comes first');
  });
});

test('M-005-AC3 an hourly run under scheduled-discovery-plus-triage triages at most 20 new rows inside triage_budget.daily', async () => {
  assert.equal(HOURLY_LIMIT, 20);
  assert.equal(freshAdded('fresh-scan: 30 new row(s) from 7 board(s)'), 30);
  const calls = [];
  const res = await hourlyTriage({ added: 30, root: '/tmp/p7-none', dataDir: '/tmp/p7-none', child: (script, extra) => calls.push([script, ...extra]), out: () => {}, load: async () => ({ automation: 'scheduled-discovery-plus-triage' }), today: TODAY });
  assert.equal(res, 'ran');
  assert.deepEqual(calls[0].slice(0, 4), ['daily-triage.mjs', '--hourly', '--limit', '20']);
  await withRoot({ config: `${PLUS}triage_budget:\n  daily: 100\n`, pending: Array.from({ length: 30 }, (_, i) => line(jobUrl(i + 1), 'Example Robotics', 'Data Intern', 'Remote', `src=fresh-scan; imported=${TODAY}`)) }, async (r) => {
    writeLedger(r, [{ date: TODAY, source: 'scheduled', rows: 90 }]);
    const { runner, calls: c } = makeRunner(r);
    await dailyTriage({ ...args(r), runner, limit: HOURLY_LIMIT });
    const sent = sentUrls(c.claude.map((x) => x.opts.input).join('\n')).size;
    assert.equal(sent, 10, 'the 10 rows left in today\'s budget of 100, under the hourly 20');
  });
  await withRoot({ config: `${PLUS}triage_budget:\n  daily: 100\n`, pending: Array.from({ length: 30 }, (_, i) => line(jobUrl(i + 1), 'Example Robotics', 'Data Intern', 'Remote', `src=fresh-scan; imported=${TODAY}`)) }, async (r) => {
    const { runner, calls: c } = makeRunner(r);
    await dailyTriage({ ...args(r), runner, limit: HOURLY_LIMIT });
    assert.equal(sentUrls(c.claude.map((x) => x.opts.input).join('\n')).size, 20);
  });
});

test('M-005-AC4 hourly triage skips with one digest line when automation is not plus-triage or the budget is spent', async () => {
  await withRoot({}, async (r) => {
    const calls = [];
    const res = await hourlyTriage({ added: 4, root: r.root, dataDir: r.data, child: (...a) => calls.push(a), out: () => {}, load: async () => ({ automation: 'scheduled-discovery' }), today: TODAY });
    assert.equal(res, 'skipped');
    assert.deepEqual(calls, []);
    const digest = r.read(digestFile(r));
    assert.equal(digest.split('\n').filter((l) => /hourly triage skipped: automation is scheduled-discovery/.test(l)).length, 1, digest);
  });
  await withRoot({ config: `${PLUS}triage_budget:\n  daily: 5\n`, pending: Array.from({ length: 6 }, (_, i) => line(jobUrl(i + 1), 'Example Robotics', 'Data Intern', 'Remote', `src=fresh-scan; imported=${TODAY}`)) }, async (r) => {
    writeLedger(r, [{ date: TODAY, source: 'scheduled', rows: 5 }]);
    const { runner, calls } = makeRunner(r);
    await dailyTriage({ ...args(r), runner, limit: HOURLY_LIMIT });
    assert.equal(calls.claude.length, 0, 'a spent budget starts no agent');
    assert.ok(r.exists(digestFile(r)), 'the skip is said in the digest');
  });
});

test('M-005-AC5 daily-triage sends the section-trimmed job text and marks a row without text fit unknown with no model call', () =>
  withRoot({ pending: [line(jobUrl(1), 'Example Robotics', 'Data Intern', 'Remote', 'src=handshake'), line(jobUrl(2), 'Example Robotics', 'Data Intern', 'Remote', 'src=handshake')] }, async (r) => {
    const long = ['About us', ...Array.from({ length: 120 }, (_, i) => `Company story line ${i} ${'x'.repeat(50)}`), 'Requirements', 'REQ-MARKER-P7 Python and SQL'].join('\n');
    const { runner, calls } = makeRunner(r, { fetch: (url) => (url === jobUrl(1) ? long : '') });
    await dailyTriage({ ...args(r), runner });
    const input = calls.claude.map((x) => x.opts.input).join('\n');
    assert.match(input, /REQ-MARKER-P7/, 'the requirement section past the head cut is sent');
    assert.ok(!sentUrls(input).has(jobUrl(2)), 'the no-text row is never sent to the model');
    const row = rowsOf(r.read('data/pipeline.md'), 'Pending').find((x) => x.url === jobUrl(2));
    assert.equal(row?.notes.get('reason'), FIT_UNKNOWN_REASON);
  }));

const rq = (n, company, title, extra = '') => line(jobUrl(n), company, title, 'Remote', `triage=4.0${extra ? `; ${extra}` : ''}`);
const TRACKER = '# Applications\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 1 | 2026-10-20 | Google | Software Engineering Intern | 4.2/5 | Interview | no | none | |\n| 2 | 2026-10-20 | Fakeco Labs | Data Intern | 4.0/5 | Interview | no | none | |\n';

test('M-005-AC6 rank-queue leaves the role mix off unless rank.role_mix is set and holds BIG_EMPLOYERS per requisition', () => {
  const software = Array.from({ length: 8 }, (_, i) => rq(i + 1, `Soft ${i}`, 'Software Engineering Intern', ''));
  const data = Array.from({ length: 6 }, (_, i) => line(jobUrl(i + 20), `Data ${i}`, 'Data Analyst', 'Remote', 'triage=3.0'));
  const run = (config, pending, extra = {}) => rankQueue({ doc: parsePipeline(pipelineText({ pending })), config: { daily_target: 10, ...config }, today: TODAY, n: 10, ...extra });
  const off = run({}, [...software, ...data]).picks.map((p) => p.url);
  assert.equal(off.filter((u) => Number(u.split('/').pop()) < 20).length, 8, 'no cap: all 8 software rows');
  const on = run({ rank: { role_mix: 0.5 } }, [...software, ...data]).picks.map((p) => p.url);
  assert.equal(on.filter((u) => Number(u.split('/').pop()) < 20).length, 5, on.join(' '));
  const held = run({}, [rq(40, 'Google', 'Software Engineering Intern'), rq(41, 'Google', 'Hardware Engineering Intern'), rq(42, 'Fakeco Labs', 'Platform Intern')], { applicationsText: TRACKER });
  const urls = held.picks.map((p) => p.url);
  assert.ok(urls.includes(jobUrl(41)), 'another requisition at a big employer is not held');
  assert.ok(!urls.includes(jobUrl(40)), 'the same requisition is held');
  assert.ok(!urls.includes(jobUrl(42)), 'an unlisted company in process is held company-wide');
});

const DROPS_HEAD = 'date\trule\turl\tcompany\ttitle\treason\n';
function dropRoot(r) {
  const rows = [
    `${TODAY}\tjd-years\thttps://example.com/jobs/101\tFakeco A\tData Intern\tasks 5 years`,
    `${TODAY}\tsponsorship\thttps://example.com/jobs/102\tFakeco B\tData Intern\tno sponsorship`,
    `${TODAY}\tjd-years\thttps://example.com/jobs/103\tFakeco C\tData Intern\tasks 4 years`,
  ];
  writeFileSync(r.file('data/filter-drops.tsv'), DROPS_HEAD + rows.join('\n') + '\n');
}
const sampleDeps = (headless) => ({ headless, loadJd: (url) => `Posting text for ${url}. Requirements: Python.`, bank: [{ id: 'b0000000001', text: 'Built a Flask service' }], agentPath: '/opt/sample/bin/claude' });

test('M-005-AC7 false-drop-sample prints a per-rule disagreement rate in the Sunday digest on Sonnet', () =>
  withRoot({}, async (r) => {
    dropRoot(r);
    const seen = [];
    const headless = async (o) => (seen.push(o), { text: ['1 | yes | plausible', '2 | no | needs sponsorship', '3 | no | far off'].join('\n') });
    const config = { automation: 'scheduled-discovery-plus-triage', agent: 'claude', timezone: 'America/Chicago' };
    const res = await falseDropSample({ root: r.root, dataDir: r.data, packRoot: r.root, config, today: TODAY, deps: sampleDeps(headless) });
    assert.equal(res.status, 'ok', res.lines.join('\n'));
    assert.equal(seen.length, 1);
    assert.equal(seen[0].model, 'sonnet');
    const digest = r.read(digestFile(r));
    assert.match(digest, /False-drop sample/);
    for (const rule of new Set(res.results.map((x) => x.rule))) assert.match(digest, new RegExp(`false-drop sample: ${rule} \\d+/\\d+`));
  }));

test('M-005-AC8 M-005-AC9 the sample runs on the configured triage agent at sonnet, never opus, and a failed call writes no rate and one warning', () =>
  withRoot({}, async (r) => {
    dropRoot(r);
    const seen = [];
    const failing = async (o) => {
      seen.push(o);
      throw new Error('agent exited 1');
    };
    for (const spend of ['economy', 'standard', 'premium']) {
      const config = { automation: 'scheduled-discovery-plus-triage', agent: 'claude', spend_tier: spend, timezone: 'America/Chicago' };
      const res = await falseDropSample({ root: r.root, dataDir: r.data, packRoot: r.root, config, today: TODAY, deps: sampleDeps(failing) });
      assert.equal(res.status, 'failed');
      assert.equal(res.lines.length, 1);
      assert.match(res.lines[0], /^warning: false-drop sample: the claude call failed/);
    }
    assert.ok(seen.every((o) => o.agent === 'claude' && o.model === 'sonnet'), JSON.stringify(seen.map((o) => [o.agent, o.model])));
    assert.ok(!seen.some((o) => /opus/i.test(String(o.model))));
    assert.ok(!r.exists('data/false-drop-sample.tsv'), 'no rate written');
    const digest = readFileSync(join(r.data, 'digest', `student-${TODAY}.md`), 'utf8');
    assert.equal(digest.split('\n').filter((l) => /warning: false-drop sample/.test(l)).length, 3, 'one warning line per failed run');
  }));

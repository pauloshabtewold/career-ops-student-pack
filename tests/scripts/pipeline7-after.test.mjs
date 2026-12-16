// Pipeline 7, pack after-apply (M-015): the inbox pass searches every company with an active application in the last
// 90 days; a failed inbox pass or scheduled step sends one count-only push when outreach.ping is push and only a digest
// line otherwise; the outcome report prints interview rate by source, fit band and days-to-apply, with a verdict at 40
// outcomes and 'not enough outcomes' below. Fake tracker rows; the push goes to a stubbed fetch, never the network.
//
// Run:  node --test tests/scripts/pipeline7-after.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { VERDICT_MIN } from '../../lib/shared/outcome-stats.mjs';
import { ACTIVE_DAYS, INBOX_FAILED_LINE, activeCompanies } from '../../scripts/inbox-pass.mjs';
import { main as outcomeReport } from '../../scripts/outcome-report.mjs';
import { scheduledRun } from '../../scripts/scheduled.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-15';
const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|';
const row = (n, date, company, status, score = '4.0/5', notes = '') => `| ${n} | ${date} | ${company} | Intern | ${score} | ${status} | \u274c | \u2014 | ${notes} |`;

// M-015-S1 / AC1
test('M-015-AC1 the inbox search covers every company with an active application in the last 90 days', () => {
  assert.equal(ACTIVE_DAYS, 90);
  const tracker = [
    '# Applications Tracker', '', HEADER,
    row(1, '2026-12-14', 'Alpha Example', 'Applied'),
    row(2, '2026-11-01', 'Beta Example', 'Interview'),
    row(3, '2026-09-17', 'Gamma Example', 'Responded'), // 89 days back: inside the window
    row(4, '2026-09-15', 'Delta Example', 'Applied'), // 91 days back: outside
    row(5, '2026-12-10', 'Epsilon Example', 'Rejected'), // not active
    row(6, '2026-12-12', 'Zeta Example', 'Evaluated'), // never applied
    row(7, '2026-10-02', 'Eta Example', 'Assessment'),
    row(8, '2026-08-01', 'Theta Example', 'Offer'),
    row(9, '2026-12-01', 'Iota Example', 'Offer'),
  ].join('\n');
  assert.deepEqual(activeCompanies(tracker, TODAY), ['Alpha Example', 'Iota Example', 'Beta Example', 'Eta Example', 'Gamma Example']);
  // Thirty older active applications are all searched, not only the newest few.
  const many = ['# Applications Tracker', '', HEADER, ...Array.from({ length: 25 }, (_, i) => row(i + 1, `2026-10-${String(i + 1).padStart(2, '0')}`, `Company ${i + 1} Example`, 'Applied'))].join('\n');
  assert.equal(activeCompanies(many, TODAY).length, 25);
  // Column order comes from the header row, so a tracker with Status before Score still reads.
  const swapped = '| # | Date | Company | Role | Status | Score | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 1 | 2026-12-01 | Kappa Example | Intern | Applied | 4.0/5 | \u274c | \u2014 | |';
  assert.deepEqual(activeCompanies(swapped, TODAY), ['Kappa Example']);
});

// A scheduled run whose inbox-pass child prints the failed line; outreach.ping and the push URL come from the caller.
async function failedRun(config, env = {}, { dailyThrows = false } = {}) {
  const r = makeRoot({ config: `automation: scheduled-discovery\nmailbox:\n  backend: connector\n  schedule: on\n${config}` });
  const pushes = [];
  const realFetch = globalThis.fetch;
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  globalThis.fetch = async (url, opts) => {
    pushes.push({ url, body: String(opts?.body ?? '') });
    return { ok: true, status: 200 };
  };
  Object.assign(process.env, env);
  const lines = [];
  const runner = (cmd, args) => {
    if (dailyThrows && basename(args[0]) === 'daily.mjs') throw new Error('daily child killed');
    return basename(args[0]) === 'inbox-pass.mjs' ? `inbox pass: searching 3 companies\n${INBOX_FAILED_LINE} (Gmail search refused)\n` : '';
  };
  try {
    await scheduledRun({ root: r.root, packRoot: PACK_ROOT, passThrough: [], agent: 'claude', agentPath: '/opt/sample/bin/claude', today: TODAY, runner, out: (l) => lines.push(String(l)) });
    const digest = [];
    const walk = (dir) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (f.endsWith('.md')) digest.push(readFileSync(p, 'utf8'));
      }
    };
    walk(r.data);
    const pings = existsSync(join(r.data, 'outreach', 'pings.md')) ? readFileSync(join(r.data, 'outreach', 'pings.md'), 'utf8') : '';
    return { pushes, lines, files: digest.join('\n'), pings };
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    r.cleanup();
  }
}

// M-015-S2 / AC2
test('M-015-AC2 a failed inbox pass sends one count-only push when outreach.ping is push', async () => {
  assert.equal(INBOX_FAILED_LINE, 'inbox pass: failed');
  const res = await failedRun('outreach:\n  ping: push\n  ping_push_url_env: P7_TEST_PUSH_URL\n', { P7_TEST_PUSH_URL: 'https://push.example.com/topic-p7' });
  assert.equal(res.pushes.length, 1, JSON.stringify(res.pushes));
  assert.equal(res.pushes[0].url, 'https://push.example.com/topic-p7');
  assert.equal(res.pushes[0].body, 'career-ops: 1 scheduled step failed today; see your digest.');
  assert.doesNotMatch(res.pushes[0].body, /inbox|Gmail|refused/i, 'the push names no step and no reason');
  assert.match(res.files, /daily step inbox-pass failed/);
});

test('R3 fix: a failed inbox pass before a stopped daily run is still counted in the push and written to the digest', async () => {
  const res = await failedRun('outreach:\n  ping: push\n  ping_push_url_env: P7_TEST_PUSH_URL\n', { P7_TEST_PUSH_URL: 'https://push.example.com/topic-p7' }, { dailyThrows: true });
  assert.equal(res.pushes.length, 1, JSON.stringify(res.pushes));
  assert.equal(res.pushes[0].body, 'career-ops: 2 scheduled steps failed today; see your digest.');
  assert.match(res.files, /daily step inbox-pass failed \(inbox pass: failed \(Gmail search refused\)\)/);
  assert.doesNotMatch(res.files, /daily step daily failed/, 'the daily stop is reported by its own Failures line');
});

// M-015-S3 / AC3
test('M-015-AC3 with no ping configured a failed inbox pass writes a digest line only', async () => {
  const res = await failedRun('');
  assert.equal(res.pushes.length, 0);
  assert.equal(res.pings, '', 'no ping kept');
  assert.match(res.files, /daily step inbox-pass failed \(inbox pass: failed \(Gmail search refused\)\); the run went on/);
  // email-self is not a push either.
  const self = await failedRun('outreach:\n  ping: email-self\n');
  assert.equal(self.pushes.length, 0);
});

// Tracker rows for the outcome report: n applied rows, the first k of them interviewed; higher-score rows interview more.
function outcomeRoot(n, interviewedOf = () => false) {
  const r = makeRoot();
  const rows = Array.from({ length: n }, (_, i) => {
    const high = i % 2 === 0;
    const status = interviewedOf(i, high) ? 'Interview' : 'Rejected';
    const src = i % 3 === 0 ? 'handshake' : 'greenhouse';
    return row(i + 1, '2026-11-01', `Company ${i + 1} Example`, status, high ? '4.6/5' : '3.2/5', `src=${src} posted=${i % 4 === 0 ? '2026-10-31' : '2026-10-10'} variant=${high ? 'a' : 'b'}`);
  });
  r.write('data/applications.md', ['# Applications Tracker', '', HEADER, ...rows, ''].join('\n'));
  return r;
}
const report = async (r) => {
  const lines = [];
  assert.equal(await outcomeReport(['--root', r.root, '--data-dir', r.data, '--today', TODAY], { say: (l) => lines.push(l) }), 0);
  return lines;
};

// M-015-S4 / AC4
test('M-015-AC4 the outcome report prints interview rate by source, fit band and days from posting to applying', async () => {
  const r = outcomeRoot(12, (i, high) => high && i < 8);
  try {
    const lines = await report(r);
    assert.equal(lines[0], 'outcome report: 12 applied, 4 interviewed (33%)');
    const at = (title) => lines.indexOf(`${title}:`);
    for (const title of ['by source', 'by fit band', 'by days from posting to applying']) assert.ok(at(title) > 0, `${title} block`);
    assert.ok(lines.includes('  greenhouse: 2/8 interviewed (25%)'), lines.join('\n'));
    assert.ok(lines.includes('  handshake: 2/4 interviewed (50%)'), lines.join('\n'));
    assert.ok(lines.includes('  4.5+: 4/6 interviewed (67%)'), lines.join('\n'));
    assert.ok(lines.includes('  3.0-3.4: 0/6 interviewed (0%)'));
    assert.ok(lines.includes('  0-2 days: 2/3 interviewed (67%)'), lines.join('\n'));
    assert.ok(lines.includes('  22+ days: 2/9 interviewed (22%)'), lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

// M-015-S5 / AC5
test("M-015-AC5 under 40 applications with an outcome the report prints 'not enough outcomes'; at 40 it gives the verdict", async () => {
  assert.equal(VERDICT_MIN, 40);
  const few = outcomeRoot(39, (i, high) => high);
  try {
    const lines = await report(few);
    assert.equal(lines.at(-1), 'not enough outcomes (39 of 40)');
  } finally {
    few.cleanup();
  }
  const enough = outcomeRoot(40, (i, high) => high);
  try {
    const lines = await report(enough);
    assert.equal(lines.at(-1), 'your scores predict interviews: yes (40 outcomes)');
  } finally {
    enough.cleanup();
  }
  const none = makeRoot();
  try {
    assert.deepEqual(await report(none), ['outcome report: no applied rows yet', 'not enough outcomes (0 of 40)']);
  } finally {
    none.cleanup();
  }
});

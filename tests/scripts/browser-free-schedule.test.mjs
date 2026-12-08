// SYNTHETIC FIXTURE: placeholder companies and searches only.
// Scheduled runs without the automation Chrome (M-003): every scheduled read goes through the read runner behind the read
// gate (chrome_in_schedule yes and a read-probe pass), one preflight runs per hourly run, a closed gate records each read
// as skipped for the browser queue, a sign-in page pauses LinkedIn through the guard, and the backfill reports what the
// gate left out. The read runner, the preflight and every child are fakes: no browser, network or agent starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { zonedInstant } from '../../lib/clock.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { autopilot, hourly } from '../../scripts/autopilot.mjs';
import { collect } from '../../scripts/browser-queue.mjs';
import { main as contactSearch } from '../../scripts/contact-search.mjs';
import { recordSkip } from '../../lib/read-runner.mjs';
import { backfill } from '../../scripts/backfill.mjs';
import { freshScan } from '../../scripts/fresh-scan.mjs';
import { PACK_ROOT, TODAY, makeRoot, pipelineText } from '../helpers/script-harness.mjs';

const ACK = 'outreach:\n  linkedin_risk_ack: "2026-12-07"\n';
const OPEN = 'chrome_in_schedule: "yes"\n';
const PASS = { result: 'pass', tasks: { form: { result: 'pass' }, gmail: { result: 'pass' } } };
// Noon in Chicago on 2026-12-03: inside the LinkedIn window, and the contact search is due.
const NOON = () => zonedInstant('2026-12-03', 'America/Chicago', 12, 0);
const SEND_OR_SUBMIT = /mail-send|linkedin-send|apply-gate|applied\.mjs|chrome\.mjs|gmail\.mjs/;
const skips = (r) => (existsSync(join(r.data, 'skipped-reads.json')) ? JSON.parse(readFileSync(join(r.data, 'skipped-reads.json'), 'utf8')) : []);

// A queue item that would let a session open a LinkedIn page without browser-queue.mjs begin (acknowledgement, guard, budget).
const onLinkedinText = (i) => /linkedin\.com/i.test(`${i.url ?? ''} ${i.gate ?? ''} ${i.target ?? ''}`);
const unheldLinkedin = (items) => items.filter((i) => !i.held && onLinkedinText(i) && !/^browser-queue\.mjs begin /.test(String(i.gate ?? '')));

function recorder() {
  const children = [];
  const runner = (cmd, args = [], opts = {}) => {
    children.push({ script: basename(String(args[0] ?? '')), sub: String(args[1] ?? ''), env: opts.env ?? null });
    return basename(String(args[0] ?? '')) === 'rank-queue.mjs' ? '[]' : '';
  };
  return { children, runner };
}

// M-003-S2
test('M-003-S2 an hourly run with the read gate open reads replies and contacts through children that trust one preflight, and starts no submit or send', async () => {
  const r = makeRoot({ config: `${OPEN}${ACK}` });
  try {
    const { children, runner } = recorder();
    let preflights = 0;
    const preflight = async () => (preflights++, { ok: true, at: new Date().toISOString() });
    const res = await hourly({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: '2026-12-03', deps: { runner, probe: PASS, preflight, nowFn: NOON, out: () => {} } });
    assert.equal(preflights, 1, 'one preflight for the run');
    assert.deepEqual(children.map((c) => `${c.script} ${c.sub}`), ['reply-watch.mjs linkedin', 'contact-search.mjs due'], res.lines.join('\n'));
    for (const c of children) assert.ok(c.env?.CAREER_OPS_PREFLIGHT, `${c.script} gets the preflight pass`);
    assert.ok(!children.some((c) => SEND_OR_SUBMIT.test(c.script)), 'no submit or send step');
  } finally {
    r.cleanup();
  }
});

// M-003-S2
test('M-003-S2 a failed preflight makes one check, starts no reply-watch or contact-search child and records each read as not-connected', async () => {
  const r = makeRoot({ config: `${OPEN}${ACK}` });
  try {
    const { children, runner } = recorder();
    let preflights = 0;
    const res = await hourly({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: '2026-12-03', deps: { runner, probe: PASS, preflight: async () => (preflights++, { ok: false, reason: 'not-connected' }), nowFn: NOON, out: () => {} } });
    assert.equal(preflights, 1);
    assert.deepEqual(children, []);
    // The contact search leaves no skip: the browser queue lists each due company as contacts:<company> behind begin.
    assert.deepEqual(skips(r).map((s) => [s.id, s.reason]).sort(), [['linkedin-accepted', 'not-connected'], ['linkedin-messages', 'not-connected']]);
    assert.ok(res.lines.some((l) => /scheduled reads: 3 read\(s\) skipped \(not-connected\)/.test(l)), res.lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

// M-003-S4
test('M-003-S4 chrome_in_schedule yes with no read-probe record starts no child and runs no preflight; every read is skipped scheduled-reads-off', async () => {
  const r = makeRoot({ config: `${OPEN}${ACK}` });
  try {
    const { children, runner } = recorder();
    const res = await hourly({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: '2026-12-03', deps: { runner, probe: null, preflight: async () => assert.fail('no preflight with the gate closed'), nowFn: NOON, out: () => {} } });
    assert.deepEqual(children, []);
    assert.deepEqual(skips(r).map((s) => [s.id, s.reason]).sort(), [['linkedin-accepted', 'scheduled-reads-off'], ['linkedin-messages', 'scheduled-reads-off']], 'no generic contacts:* entry');
    assert.ok(res.lines.includes('scheduled reads off: 3 read(s) wait for the browser queue'), res.lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

// M-003-S3
test('M-003-S3 prepare reads forms with readForm and outcome mail through the Gmail read while the gate is open', async () => {
  const r = makeRoot({ config: `${OPEN}daily_target: 5\nscore_floor: 3.0\n` });
  try {
    const url = 'https://boards.greenhouse.io/examplerobotics/jobs/7001';
    const runner = (cmd, args = []) => (basename(String(args[0])) === 'rank-queue.mjs' ? JSON.stringify([{ url, company: 'Example Robotics', title: 'Intern', score: 47, triage: 4.5 }]) : '');
    const forms = [];
    const mail = [];
    await autopilot({
      paths: resolvePaths({ root: r.root, dataDir: r.data }),
      today: TODAY,
      deps: {
        runner,
        probe: PASS,
        formReadScript: () => 'return []',
        readForm: async (opts) => (forms.push(opts.url), { ok: true, fields: [] }),
        readGmail: async (opts) => (mail.push(opts.id), { ok: true, threads: 0, messages: [] }),
        out: () => {},
      },
    });
    assert.deepEqual(forms, [url]);
    assert.deepEqual(mail, ['gmail-outcomes']);
  } finally {
    r.cleanup();
  }
});

// M-003-S3
test('M-003-S3 with the gate closed prepare writes forms-to-read.json, records the skipped reads and calls no reader', async () => {
  const r = makeRoot({ config: `${OPEN}daily_target: 5\nscore_floor: 3.0\n` });
  try {
    const url = 'https://boards.greenhouse.io/examplerobotics/jobs/7002';
    const runner = (cmd, args = []) => (basename(String(args[0])) === 'rank-queue.mjs' ? JSON.stringify([{ url, company: 'Example Robotics', title: 'Intern', score: 47, triage: 4.5 }]) : '');
    const fail = async () => assert.fail('no reader with the gate closed');
    await autopilot({ paths: resolvePaths({ root: r.root, dataDir: r.data }), today: TODAY, deps: { runner, probe: null, readForm: fail, readGmail: fail, readOutcomeMail: fail, out: () => {} } });
    assert.deepEqual(JSON.parse(readFileSync(join(r.data, 'forms-to-read.json'), 'utf8')).map((x) => x.url), [url]);
    const ids = skips(r).map((s) => s.id);
    assert.ok(ids.includes('gmail-outcomes') && ids.some((id) => id.startsWith('form:')), JSON.stringify(ids));
  } finally {
    r.cleanup();
  }
});

// M-003-S5
test('M-003-S5 an hourly LinkedIn read skipped at a sign-in page records a guard pause and a skipped read, and the board scan still runs', async () => {
  const r = makeRoot({ config: OPEN });
  try {
    r.write('portals.yml', 'tracked_companies: []\n');
    r.write('data/pipeline.md', pipelineText());
    const res = await freshScan({
      paths: resolvePaths({ root: r.root, dataDir: r.data }),
      today: '2026-12-03',
      deps: { runner: () => 'ok', probe: PASS, rng: () => 0, sleep: async () => {}, now: () => new Date('2026-12-03T18:00:00.000Z'), readPage: async () => ({ ok: false, reason: 'sign-in' }), fetchFn: async () => { throw new Error('no fetch'); } },
    });
    assert.match(r.read('data/action-log.tsv'), /linkedin\.guard\t.*state=logged-out/);
    assert.ok(res.notes.some((n) => /LinkedIn page not read \(skipped: sign-in/.test(n)), res.notes.join('\n'));
    assert.ok(r.exists(`data/digest/fresh-2026-12-03.md`), 'the scan still wrote its digest');
  } finally {
    r.cleanup();
  }
});

// M-003-S13
test('M-003-S13 backfill with the gate closed reports the LinkedIn week read and alert-mail as skipped; with it open it runs the searches', async () => {
  for (const [probe, open] of [[null, false], [PASS, true]]) {
    const r = makeRoot({ config: `${OPEN}presets: []\nlinkedin_searches:\n  - data intern\n` });
    try {
      const fresh = [];
      const alerts = [];
      const runner = (cmd, args) => {
        const script = basename(String(args[0]));
        if (script === 'fresh-scan.mjs') fresh.push(args.slice(1).map(String));
        if (script === 'alert-mail.mjs') alerts.push(1);
        return '';
      };
      const out = [];
      const { sources } = await backfill({ paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT }, today: TODAY, deps: { runner, probe, sweep: () => null, out: (l) => out.push(l) } });
      const text = out.join('\n');
      if (open) {
        assert.ok(fresh.some((a) => a.includes('--search') && a.includes('--linkedin-window')), JSON.stringify(fresh));
        assert.equal(alerts.length, 1, 'alert-mail runs');
      } else {
        assert.ok(!fresh.some((a) => a.includes('--search')), JSON.stringify(fresh));
        assert.equal(alerts.length, 0);
        assert.equal(sources['alert-mail'], 'skipped');
        assert.match(text, /LinkedIn searches skipped: scheduled reads off; run my browser queue/);
        assert.match(text, /alert-mail.*scheduled reads off; run my browser queue/);
      }
    } finally {
      r.cleanup();
    }
  }
});

// M-003 review M1
test('M-003 review M1: under the default config the hourly run and contact-search due record no contacts skip, and the browser queue lists no LinkedIn read outside begin, even with a legacy contacts:* entry', async () => {
  const r = makeRoot({ config: '' });
  try {
    const paths = resolvePaths({ root: r.root, dataDir: r.data });
    // An entry the earlier hourly run left: an unmapped LinkedIn page that begin cannot start.
    await recordSkip(paths, { id: 'contacts:*', kind: 'read', url: 'https://www.linkedin.com/search/results/people/', reason: 'scheduled-reads-off', at: '2026-12-03T17:00:00Z' });
    const { runner } = recorder();
    await hourly({ paths, today: '2026-12-03', deps: { runner, probe: null, preflight: async () => assert.fail('no preflight'), nowFn: NOON, out: () => {} } });
    const said = [];
    await contactSearch(['due', '--root', r.root, '--data-dir', r.data, '--today', '2026-12-03'], { say: (l) => said.push(l), nowFn: NOON, probe: null, queue: [{ company: 'Example Robotics' }] });
    assert.match(said.join('\n'), /skipped: scheduled reads off/);
    assert.deepEqual(skips(r).map((s) => s.id), ['contacts:*'], 'nothing new recorded under the default config');
    const queue = [{ company: 'Example Robotics' }];
    const items = await collect({ paths, config: {}, deps: { now: NOON(), queue } });
    assert.deepEqual(unheldLinkedin(items), [], JSON.stringify(items));
    assert.ok(!items.some(onLinkedinText), JSON.stringify(items));
    // With the acknowledgement the due company is listed as contacts:<company> behind begin, never as a plain read.
    const acked = await collect({ paths, config: { outreach: { linkedin_risk_ack: '2026-12-03' } }, deps: { now: NOON(), queue } });
    assert.deepEqual(unheldLinkedin(acked), [], JSON.stringify(acked));
    assert.ok(acked.some((i) => i.id === 'contacts:Example Robotics'), JSON.stringify(acked.map((i) => i.id)));
    assert.ok(!acked.some((i) => i.id === 'contacts:*'), 'the legacy entry is never listed');
  } finally {
    r.cleanup();
  }
});

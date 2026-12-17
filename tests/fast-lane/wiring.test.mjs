// The fast lane's wiring outside the ranking: the count-only urgent push, the lane tag from the ranked row through the
// fill plan's batch page and applied.mjs's tracker note to the reply-rates lane group, the settings words and the
// config schema, and the keep checks (every prior budget ceiling, the compat hash and the hourly fresh-search tests).
// Fake companies, a stub push URL and a stub tracker runner; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { FIELDS_DIR, readFields } from '../../lib/ats-fields.mjs';
import { readBatch } from '../../lib/batch-file.mjs';
import { loadStudentConfig } from '../../lib/config.mjs';
import { fastLaneReport } from '../../lib/fast-lane-report.mjs';
import { replyRates } from '../../lib/reply-rates.mjs';
import { trackApplied } from '../../scripts/applied.mjs';
import { fillPlans } from '../../scripts/fill-plan.mjs';
import { trackerApps } from '../../scripts/rank-queue.mjs';
import { EXIT, main as settingsMain } from '../../scripts/settings.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';
import { echoReply } from '../helpers/tailor-stubs.mjs';

const TODAY = '2026-12-16';
const NOW = new Date('2026-12-16T18:00:00Z');
const GH = (n) => `https://boards.greenhouse.io/co${n}/jobs/${n}`;
const PUSH_CONFIG = { outreach: { ping: 'push', ping_push_url_env: 'FAST_PUSH_URL' } };
const pick = (over = {}) => ({ url: GH(1), company: 'Alpha Co', title: 'Data Intern', likelihood: 4.2, ageHours: 1, lane: 'fast24', ...over });

// M-002-S5
test('M-002-S5 normal: a 4.2 pick an hour old sends one urgent push holding only the count, and none for it later that day', async () => {
  const r = makeRoot();
  try {
    const bodies = [];
    const deps = { env: { FAST_PUSH_URL: 'https://push.example.com/topic' }, fetchFn: async (url, init) => (bodies.push(init.body), { ok: true, status: 200 }) };
    const paths = { root: r.root, dataDir: r.data };
    const result = { fastLane: { picks: [pick()], held: [] } };
    const first = await fastLaneReport({ paths, today: TODAY, now: NOW, result, config: PUSH_CONFIG, deps });
    assert.equal(first.pushed, 1);
    assert.deepEqual(bodies, ['career-ops: 1 strong new job posted in the last 2 hours; see your digest.']);
    assert.doesNotMatch(bodies[0], /Alpha|Data Intern|greenhouse/, 'no company, title or link in the push');
    const later = await fastLaneReport({ paths, today: TODAY, now: new Date(NOW.getTime() + 3600000), result, config: PUSH_CONFIG, deps });
    assert.equal(later.pushed, 0);
    assert.equal(bodies.length, 1, 'no second push for the same posting that day');
    const weak = await fastLaneReport({ paths, today: TODAY, now: NOW, result: { fastLane: { picks: [pick({ url: GH(2), likelihood: 3.9 }), pick({ url: GH(3), ageHours: 3 })], held: [] } }, config: PUSH_CONFIG, deps });
    assert.equal(weak.pushed, 0, 'below 4.0 or 2 hours old or more: no push');
  } finally {
    r.cleanup();
  }
});

// Fill-plan harness: resume, letter and model steps are injected fakes (as tests/scripts/fill-plan-unread.test.mjs).
const tailorAware = async (opts) => (opts.step === 'tailor-resume' ? { text: echoReply(opts.prompt), usage: null, model: 'sonnet' } : opts.step === 'review' ? { text: 'VERDICT: CLEAN', usage: null, model: 'sonnet' } : { text: '' });
function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'pack-fast-lane-wiring-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Experience\n- Data Intern, Example Robotics: built a Python tool\n\n## Skills\nPython, SQL\n');
  return { root, dataDir, paths: { root, dataDir, packRoot: PACK_ROOT }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const fillDeps = (r) => ({
  fieldsFor: (row) => readFields(join(r.dataDir, FIELDS_DIR), row.url),
  headless: tailorAware,
  writeCover: async () => {
    const path = join(r.dataDir, 'letter.txt');
    writeFileSync(path, 'Dear hiring team at Alpha Co,\n\nI am applying for the Data Intern role.\n\nJordan Testwell\n');
    return path;
  },
  buildResume: async (o) => {
    mkdirSync(o.outDir, { recursive: true });
    writeFileSync(join(o.outDir, 'resume.html'), '<html><body>Jordan Testwell</body></html>');
    writeFileSync(join(o.outDir, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
    return { code: 0, html: join(o.outDir, 'resume.html'), pdf: join(o.outDir, 'resume.pdf') };
  },
  atsCheck: async () => ({ ok: true, problems: [] }),
});

// M-002-S6
test('M-002-S6 normal: a fast24 row shows "posted in last 24h" on its batch line, applied.mjs writes lane=fast24, and reply rates group by lane', async () => {
  const r = scratch();
  try {
    const posting = 'Alpha Co hires a Data Intern. Requirements: Python and SQL for data tools.';
    const rows = [
      { url: GH(1), company: 'Alpha Co', title: 'Data Intern', score: 4.1, triage: 4.2, track: 'intern', jobText: posting, lane: 'fast24' },
      { url: GH(2), company: 'Beta Co', title: 'Data Intern', score: 3.9, triage: 3.9, track: 'intern', jobText: posting.replace('Alpha', 'Beta') },
    ];
    const res = await fillPlans({ paths: r.paths, rows, today: TODAY, deps: fillDeps(r), say: () => {} });
    const id = res.ids[0];
    const items = readBatch(r.dataDir, id).items;
    assert.deepEqual(items.map((it) => it.lane ?? null), ['fast24', null]);
    const page = readFileSync(join(r.dataDir, 'batches', `${id}.md`), 'utf8');
    assert.match(page.split('\n').find((l) => l.includes(GH(1))), /\| posted in last 24h \|/);
    assert.doesNotMatch(page.split('\n').find((l) => l.includes(GH(2))), /posted in last 24h/);
    const planDir = join(r.dataDir, 'fill-plans', id);
    const plan = JSON.parse(readFileSync(join(planDir, readdirSync(planDir).find((f) => /^1\b.*\.json$/.test(f))), 'utf8'));
    assert.equal(plan.lane, 'fast24');

    const tsv = [];
    const trackerRun = async (script) => {
      if (script === 'merge-tracker.mjs') {
        const dir = join(r.root, 'batch', 'tracker-additions');
        for (const f of readdirSync(dir)) tsv.push(readFileSync(join(dir, f), 'utf8'));
      }
      return { code: 0, stdout: script === 'reserve-report-num.mjs' ? '042\n' : '', stderr: '' };
    };
    await trackApplied({ plan, paths: r.paths, how: 'session submit', deps: { trackerRun, today: () => TODAY }, say: () => {} });
    assert.match(tsv.join('\n'), /\tsession submit, fit [0-9.]+; lane=fast24; variant=/);
  } finally {
    r.cleanup();
  }
  const head = ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|------|---------|------|-------|--------|-----|--------|-------|'];
  const app = (n, status, lane) => `| ${n} | 2026-10-01 | Co ${n} | Data Intern | N/A | ${status} | ❌ | - | session submit${lane ? '; lane=fast24' : ''} |`;
  const text = [...head, ...[1, 2, 3, 4, 5].map((n) => app(n, n <= 2 ? 'Responded' : 'Applied', true)), ...[6, 7, 8, 9, 10].map((n) => app(n, n === 6 ? 'Interview' : 'Applied', false))].join('\n');
  const apps = trackerApps(text);
  assert.equal(apps.filter((a) => a.lane === 'fast24').length, 5);
  const { lane } = replyRates(apps, { today: TODAY });
  assert.equal(lane.fast24, 0.4);
  assert.equal(lane.other, 0.2);
});

async function settings(r, args) {
  const out = [];
  const code = await settingsMain([...args, '--root', r.root, '--data-dir', r.data], { say: (l) => out.push(String(l)) });
  return { code, out: out.join('\n'), config: yaml.load(readFileSync(join(r.root, 'config', 'student.yml'), 'utf8')) };
}

// M-002-S7
test('M-002-S7 normal: "turn the fast lane off" writes fast_lane.enabled off; the loader takes the block and names an unknown fast_lane key', async () => {
  const r = makeRoot();
  try {
    const off = await settings(r, ['request', 'turn the fast lane off']);
    assert.equal(off.code, EXIT.ok, off.out);
    assert.equal(off.config.fast_lane.enabled, 'off');
    const loaded = await loadStudentConfig({ root: r.root });
    assert.equal(loaded.fast_lane.enabled, 'off');
    r.write('config/student.yml', 'timezone: America/Chicago\nfast_lane:\n  enabled: on\n  min_score: 3.5\n  per_day: 5\n  push_min_score: 4.0\n  push_max_age_hours: 2\n');
    assert.equal((await loadStudentConfig({ root: r.root })).fast_lane.per_day, 5);
    r.write('config/student.yml', 'timezone: America/Chicago\nfast_lane:\n  speed: 3\n');
    await assert.rejects(loadStudentConfig({ root: r.root }), /fast_lane\.speed/);
  } finally {
    r.cleanup();
  }
});

// M-002-S14
test('M-002-S14 error: settings refuses fast_lane_per_day 11 naming the ceiling 10 and a fast_lane_min_score outside 0-5 naming its bound', async () => {
  const r = makeRoot();
  try {
    const before = r.read('config/student.yml');
    const many = await settings(r, ['set', 'fast_lane_per_day', '11']);
    assert.equal(many.code, EXIT.refused, many.out);
    assert.match(many.out, /\b10\b/);
    const high = await settings(r, ['set', 'fast_lane_min_score', '6']);
    assert.notEqual(high.code, EXIT.ok, high.out);
    assert.match(high.out, /fast_lane_min_score must be 5 or less/);
    const low = await settings(r, ['set', 'fast_lane_min_score', '-1']);
    assert.notEqual(low.code, EXIT.ok, low.out);
    assert.equal(r.read('config/student.yml'), before, 'config unchanged');
    assert.equal((await settings(r, ['set', 'fast_lane_per_day', '4'])).config.fast_lane.per_day, 4, 'a lower count is taken');
  } finally {
    r.cleanup();
  }
});

// M-002-S15
test('M-002-S15 keep: every prior ceiling is unchanged, compat-hash --check passes and the hourly fresh-search tests pass', () => {
  const hash = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'compat-hash.mjs'), '--check'], { cwd: PACK_ROOT, encoding: 'utf8' });
  assert.equal(hash.status, 0, hash.stdout + hash.stderr);
  const files = ['tests/budget/ceilings-unchanged.test.mjs', 'tests/budget/budget-linkedin-fresh.test.mjs'].map((f) => join(PACK_ROOT, f));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const kept = spawnSync(process.execPath, ['--test', ...files], { cwd: PACK_ROOT, encoding: 'utf8', env });
  assert.equal(kept.status, 0, kept.stdout.slice(-2000));
  assert.match(kept.stdout, /# fail 0/);
});

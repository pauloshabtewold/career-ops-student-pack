// Review 2026-12-10, group g1 (job finding): FD-01 the github-lists first-run cap counts only rows the upstream host
// would admit (its seen check, blacklist, portals title_filter and location_filter); FD-02 a backfill rerun after a
// complete attempt that found nothing runs every source again; FD-03 the backfill raises the github-lists first-run cap
// (backfill.first_run, through STUDENT_FIRST_RUN_MAX); FD-04 a Handshake search row marked check=url waits in Pending,
// untriaged, until it carries its own posting link. Fake companies and hosts only, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import plugin from '../../plugins/github-lists/index.mjs';
import { upstreamAdmit } from '../../plugins/github-lists/_admit.mjs';
import { readTsv } from '../../lib/tsv.mjs';
import { ingestSteps } from '../../lib/ingest.mjs';
import { BACKFILL_FIRST_RUN, backfill, backfillFirstRun } from '../../scripts/backfill.mjs';
import { freeFilters } from '../../scripts/daily-triage.mjs';
import * as H from '../helpers/feed-harness.mjs';
import { PACK_ROOT, TODAY, makeRoot } from '../helpers/script-harness.mjs';

const PLUGIN_DIR = fileURLToPath(new URL('../../plugins/github-lists/', import.meta.url));
const posted = (iso) => Math.floor(Date.parse(`${iso}T12:00:00Z`) / 1000);
// Two newest rows in Seattle, the oldest in Austin.
const LIST = JSON.stringify([
  { company_name: 'Globex', title: 'Software Engineer Intern - Summer 2027', locations: ['Seattle, WA'], url: 'https://job-boards.greenhouse.io/globex/jobs/301', date_posted: posted('2026-12-03'), active: true, is_visible: true },
  { company_name: 'Hooli', title: 'Software Engineer Intern - Summer 2027', locations: ['Seattle, WA'], url: 'https://job-boards.greenhouse.io/hooli/jobs/302', date_posted: posted('2026-12-02'), active: true, is_visible: true },
  { company_name: 'Initrode', title: 'Software Engineer Intern - Summer 2027', locations: ['Austin, TX'], url: 'https://job-boards.greenhouse.io/initrode/jobs/303', date_posted: posted('2026-12-01'), active: true, is_visible: true },
]);
const AUSTIN = 'https://job-boards.greenhouse.io/initrode/jobs/303';

function listScratch() {
  const s = H.scratch();
  H.writeJson(join(s.data, 'student-github-sources.json'), { sources: [{ name: 'list-a', repo: 'example-org/list-a', path: 'listings.json', format: 'simplify-json', kind: 'internship', status: 'active' }] });
  H.writeJson(join(s.data, 'student-cycle.json'), H.CYCLE);
  const stub = H.stubFetch([[(u) => u.startsWith('https://raw.githubusercontent.com/example-org/list-a/'), () => H.text(LIST, 200)]]);
  return { s, ctx: { dataRoot: s.data, fetch: stub.fetch, sleep: async () => {}, today: H.TODAY, dryRun: false, preset: H.PRESET } };
}

const seededUrls = async (data) => (await readTsv(join(data, 'student-rows.tsv'))).rows.filter((r) => /seeded=/.test(r.notes)).map((r) => r.url);

test('FD-01 github-lists: rows the host would drop do not use up the first-run cap, and the row that passes is returned, not seeded', async () => {
  const { s, ctx } = listScratch();
  try {
    const admit = (rows) => rows.map((r) => (/Austin/.test(r.location) ? null : 'location'));
    const jobs = await plugin.ingest({ ...ctx, firstRunMax: 1, admit });
    assert.ok(jobs.some((j) => j.url === AUSTIN), JSON.stringify(jobs));
    assert.deepEqual(await seededUrls(s.data), []);
  } finally {
    s.cleanup();
  }
});

// A fake upstream checkout: the plugin copied into plugins.local/github-lists as install.mjs does, and the three upstream
// modules the admission filter reads, with a gate that admits only places in portals location_filter.allow.
function fakeUpstream() {
  const root = mkdtempSync(join(tmpdir(), 'g1-upstream-'));
  mkdirSync(join(root, 'lib'));
  // fileURLToPath, as upstream's path.join does: URL.pathname gives /D:/... on Windows, which existsSync cannot find.
  writeFileSync(join(root, 'scan.mjs'), "import { fileURLToPath } from 'node:url';\nexport const PORTALS_PATH = fileURLToPath(new URL('./portals.yml', import.meta.url));\n");
  writeFileSync(join(root, 'lib', 'yaml-document.mjs'), 'export const loadYaml = (text) => JSON.parse(text);\n');
  writeFileSync(join(root, 'lib', 'admission-gate.mjs'), [
    'export function createAdmissionGate({ config = {} } = {}) {',
    '  const allow = config.location_filter?.allow ?? [];',
    "  return { check: (o) => (allow.some((a) => String(o.location ?? '').includes(a)) ? null : 'location') };",
    '}',
    '',
  ].join('\n'));
  writeFileSync(join(root, 'portals.yml'), JSON.stringify({ location_filter: { allow: ['Austin'] } }));
  cpSync(PLUGIN_DIR, join(root, 'plugins.local', 'github-lists'), { recursive: true });
  return root;
}

test('FD-01 github-lists: installed under plugins.local, the plugin reads the upstream gate itself and counts the cap over admitted rows', async () => {
  const root = fakeUpstream();
  const { s, ctx } = listScratch();
  try {
    assert.deepEqual(upstreamAdmit([{ title: 't', url: AUSTIN, company: 'Initrode', location: 'Austin, TX' }, { title: 't', url: 'https://x.example/1', company: 'G', location: 'Seattle, WA' }], { root }), [null, 'location']);
    // The installed copy runs in a child process, as the host loads it, with a fetch that serves the list.
    const child = [
      'const [pluginUrl, dataRoot, list, preset] = process.argv.slice(1);',
      'const { default: installed } = await import(pluginUrl);',
      'const fetch = async () => ({ ok: true, status: 200, text: async () => list });',
      `const jobs = await installed.ingest({ dataRoot, fetch, sleep: async () => {}, today: '${H.TODAY}', dryRun: false, preset: JSON.parse(preset), firstRunMax: 1 });`,
      'process.stdout.write(JSON.stringify(jobs));',
    ].join('\n');
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', child, pathToFileURL(join(root, 'plugins.local', 'github-lists', 'index.mjs')).href, ctx.dataRoot, LIST, JSON.stringify(ctx.preset)], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    const jobs = JSON.parse(res.stdout);
    assert.ok(jobs.some((j) => j.url === AUSTIN), JSON.stringify(jobs));
    assert.deepEqual(await seededUrls(s.data), []);
    // Without an upstream beside it the filter answers null, and the cap counts every new row as before.
    assert.equal(upstreamAdmit([{ title: 't', url: AUSTIN }], { root: s.data }), null);
  } finally {
    s.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
});

test('FD-03 github-lists: STUDENT_FIRST_RUN_MAX raises the first-run cap when ctx.firstRunMax is not given', async () => {
  const { s, ctx } = listScratch();
  const before = process.env.STUDENT_FIRST_RUN_MAX;
  try {
    process.env.STUDENT_FIRST_RUN_MAX = '1';
    const capped = await plugin.ingest({ ...ctx, admit: () => null, dryRun: true });
    assert.equal(capped.length, 1);
    process.env.STUDENT_FIRST_RUN_MAX = '5';
    const raised = await plugin.ingest({ ...ctx, admit: () => null, dryRun: true });
    assert.equal(raised.length, 3);
  } finally {
    if (before === undefined) delete process.env.STUDENT_FIRST_RUN_MAX;
    else process.env.STUDENT_FIRST_RUN_MAX = before;
    s.cleanup();
  }
});

test('FD-03 ingestSteps and backfill: the github-lists step carries the first-run cap to the plugin', async (t) => {
  const envs = [];
  const runner = (cmd, args, opts = {}) => {
    if (basename(args[0]) === 'plugins.mjs') envs.push(opts.env?.STUDENT_FIRST_RUN_MAX);
    return 'github-lists ingest: 0 found, 0 new.\n';
  };
  const dir = mkdtempSync(join(tmpdir(), 'g1-steps-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  ingestSteps({ root: dir, dataDir: dir, packRoot: PACK_ROOT, today: TODAY, runner, step: (name, fn) => (name === 'github-lists' ? fn() : null), firstRunMax: 750 });
  assert.deepEqual(envs, ['750']);
  envs.length = 0;
  ingestSteps({ root: dir, dataDir: dir, packRoot: PACK_ROOT, today: TODAY, runner, step: (name, fn) => (name === 'github-lists' ? fn() : null) });
  assert.deepEqual(envs, [undefined], 'the daily run keeps the plugin default');
  envs.length = 0;
  assert.equal(BACKFILL_FIRST_RUN, 2000);
  assert.equal(backfillFirstRun({ backfill: { first_run: 500 } }), 500);
  assert.throws(() => backfillFirstRun({ backfill: { first_run: 0 } }), /backfill\.first_run/);
  const r = makeRoot({ config: 'presets: []\n' });
  t.after(r.cleanup);
  await backfill({ paths: { root: r.root, dataDir: r.data, packRoot: PACK_ROOT }, today: TODAY, only: 'github-lists', deps: { runner, sweep: () => null, out: () => {} } });
  assert.deepEqual(envs, ['2000']);
});

test('FD-02 backfill: a rerun the same day after a complete attempt that found nothing runs the finding sources again', async (t) => {
  const r = makeRoot({ config: 'presets: []\n' });
  t.after(r.cleanup);
  const calls = [];
  const runner = (cmd, args) => {
    calls.push(basename(args[0]));
    return basename(args[0]) === 'plugins.mjs' ? 'github-lists ingest: 0 found, 0 new.\n' : '';
  };
  const out = [];
  const paths = { root: r.root, dataDir: r.data, packRoot: PACK_ROOT };
  await backfill({ paths, today: TODAY, deps: { runner, sweep: () => null, out: () => {} } });
  calls.length = 0;
  await backfill({ paths, today: TODAY, deps: { runner, sweep: () => null, out: (l) => out.push(l) } });
  assert.ok(calls.includes('plugins.mjs'), calls.join(' '));
  assert.ok(calls.includes('bigtech-feed.mjs'), calls.join(' '));
  assert.ok(calls.includes('scan.mjs'), calls.join(' '));
  assert.doesNotMatch(out.join('\n'), /resuming/);
});

test('FD-04 daily triage: a Handshake search row marked check=url stays untriaged until it carries its own link', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'g1-handshake-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  mkdirSync(data);
  const search = 'https://app.joinhandshake.com/stu/postings?query=Data%20Intern%20Globex';
  const pipe = (rows) => `# Pipeline\n\n## Pending\n\n${rows.join('\n')}\n\n## Flagged\n\n## Skipped\n\n## Processed\n`;
  writeFileSync(join(data, 'pipeline.md'), pipe([
    `- [ ] ${search} | Globex | Data Intern | Remote | note: src=handshake-alert; check=url; imported=2026-12-10`,
    '- [ ] https://jobs.lever.co/hooli/1 | Hooli | QA Intern | Remote | note: src=github-lists',
  ]));
  const res = freeFilters({ config: {}, root, dataDir: data, today: TODAY, left: 100, levers: undefined });
  assert.deepEqual(res.keep.map((r) => r.url), ['https://jobs.lever.co/hooli/1']);
  assert.deepEqual(res.failLines, []);
  assert.equal(res.waitingUrl, 1);
  // The student put the posting's own link on the row: it is triaged, even with the old check=url note left on it.
  writeFileSync(join(data, 'pipeline.md'), pipe([`- [ ] https://app.joinhandshake.com/jobs/9001 | Globex | Data Intern | Remote | note: src=handshake-alert; check=url; imported=2026-12-10`]));
  const fixed = freeFilters({ config: {}, root, dataDir: data, today: TODAY, left: 100, levers: undefined });
  assert.deepEqual(fixed.keep.map((r) => r.url), ['https://app.joinhandshake.com/jobs/9001']);
});

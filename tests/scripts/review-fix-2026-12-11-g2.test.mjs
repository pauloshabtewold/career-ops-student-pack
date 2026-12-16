// Review 2026-12-11, group g2 (job finding), pack side. PD-3: the github-lists first-run cap also leaves out the rows the
// pack's own prefilter rules drop (out-of-cycle term, grad year, level II, PhD, not early-career, dealbreakers), not only
// the rows the upstream gate refuses. FD-2: a submit whose posting already has a non-applied row dated before the cycle
// start moves that row to Applied; only an applied row of a different posting is an earlier-cycle application. FD-4: the
// cycle starts in the primary preset's rollover month unless config recruiting_cycle_start says otherwise. FD-6: a
// Handshake search placeholder in Pending never blocks the employer's own posting of the same company and title; the
// posting takes the placeholder's place. Fake companies and hosts only, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import plugin from '../../plugins/github-lists/index.mjs';
import { upstreamAdmit } from '../../plugins/github-lists/_admit.mjs';
import { readTsv } from '../../lib/tsv.mjs';
import { parseConfig } from '../../lib/config.mjs';
import { recruitingCycleStart } from '../../lib/presets.mjs';
import { parsePipeline, sectionRows } from '../../lib/pipeline-md.mjs';
import { recordApplied } from '../../lib/shared/applied-row.mjs';
import { plan as mergePlan } from '../../scripts/merge-post.mjs';
import { HANDSHAKE_SEARCH_URL } from '../../lib/handshake-links.mjs';
import * as H from '../helpers/feed-harness.mjs';

const PACK = fileURLToPath(new URL('../../', import.meta.url));
const PLUGIN_DIR = join(PACK, 'plugins', 'github-lists');
const DEFAULTS = readFileSync(join(PACK, 'templates', 'student.defaults.yml'), 'utf8');

// A fake upstream checkout whose admission gate admits every row, with the student's config beside it.
function fakeUpstream(config) {
  const root = mkdtempSync(join(tmpdir(), 'g2-upstream-'));
  for (const d of ['lib', 'config', 'data']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'scan.mjs'), 'export const PORTALS_PATH = null;\n');
  writeFileSync(join(root, 'lib', 'yaml-document.mjs'), 'export const loadYaml = (text) => JSON.parse(text);\n');
  writeFileSync(join(root, 'lib', 'admission-gate.mjs'), 'export function createAdmissionGate() {\n  return { check: () => null };\n}\n');
  writeFileSync(join(root, 'config', 'student.yml'), config);
  H.writeJson(join(root, 'data', 'student-cycle.json'), { ...H.CYCLE, phase: 'student' });
  return root;
}
const CONFIG = 'timezone: America/Chicago\npresets: [software-cs]\ntracks: [{kind: internship, graduation: "2028-05"}]\ndealbreakers: ["Globex|Hooli"]\n';

test('PD-3 upstreamAdmit: with the pack beside upstream, a row its prefilter rules drop gets a reason too', (t) => {
  const root = fakeUpstream(CONFIG);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const row = (title, company = 'Initrode') => ({ title, url: `https://job-boards.greenhouse.io/x/jobs/${title.length}${company.length}`, company, location: 'Austin, TX' });
  const rows = [row('Software Engineer Intern - Summer 2027'), row('Software Engineer II'), row('Data Engineer Co-op - Fall 2026'), row('Software Engineer Intern - Summer 2027', 'Globex'), row('Software Engineer, New Grad 2027'), row('Senior Software Engineer')];
  const why = upstreamAdmit(rows, { root, packRoot: PACK, dataDir: join(root, 'data') });
  assert.equal(why[0], null, JSON.stringify(why));
  // QRF-6 (2026-12-15, owner decision): level II is an unclear title level now, so it no longer drops the row (it was
  // /level II/); this preset's early-career rule still does. A senior title (row 5, added) is still dropped as a level.
  // Round 2 (2026-12-15): no early-career wording is a triage hint now, so level II reaches triage too (it was
  // /not an early-career title/).
  assert.equal(why[1], null, JSON.stringify(why));
  assert.match(why[5], /above entry level/);
  assert.match(why[2], /term not in cycle/);
  assert.match(why[3], /dealbreaker/);
  assert.match(why[4], /no new-grad track/);
  // Without a pack beside upstream only the gate answers, as before.
  assert.deepEqual(upstreamAdmit(rows, { root, packRoot: join(root, 'no-pack'), dataDir: join(root, 'data') }), [null, null, null, null, null, null]);
});

const posted = (iso) => Math.floor(Date.parse(`${iso}T12:00:00Z`) / 1000);
const LIST = JSON.stringify([
  { company_name: 'Globex', title: 'Software Engineer Intern - Summer 2027', locations: ['Austin, TX'], url: 'https://job-boards.greenhouse.io/globex/jobs/401', date_posted: posted('2026-10-25'), active: true, is_visible: true },
  { company_name: 'Hooli', title: 'Software Engineer Intern - Summer 2027', locations: ['Austin, TX'], url: 'https://job-boards.greenhouse.io/hooli/jobs/402', date_posted: posted('2026-10-24'), active: true, is_visible: true },
  { company_name: 'Initrode', title: 'Software Engineer Intern - Summer 2027', locations: ['Austin, TX'], url: 'https://job-boards.greenhouse.io/initrode/jobs/403', date_posted: posted('2026-10-01'), active: true, is_visible: true },
]);

test('PD-3 github-lists: rows the pack prefilter drops do not use up the first-run cap and are marked seen, not returned; the older row that passes is returned', async (t) => {
  const root = fakeUpstream(CONFIG);
  const data = join(root, 'data');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  H.writeJson(join(data, 'student-github-sources.json'), { sources: [{ name: 'list-a', repo: 'example-org/list-a', path: 'listings.json', format: 'simplify-json', kind: 'internship', status: 'active' }] });
  const stub = H.stubFetch([[(u) => u.startsWith('https://raw.githubusercontent.com/example-org/list-a/'), () => H.text(LIST, 200)]]);
  const admit = (rows, opts) => upstreamAdmit(rows, { ...opts, root, packRoot: PACK });
  const logs = [];
  const jobs = await plugin.ingest({ dataRoot: data, fetch: stub.fetch, sleep: async () => {}, today: H.TODAY, dryRun: false, preset: H.PRESET, firstRunMax: 1, admit, log: (l) => logs.push(l) });
  assert.deepEqual(jobs.map((j) => j.company), ['Initrode'], JSON.stringify(jobs));
  // The dropped rows are seeded, so no later run returns them to the host, which would queue them for prefilter to skip.
  const seeded = (await readTsv(join(data, 'student-rows.tsv'))).rows.filter((r) => /seeded=/.test(r.notes)).map((r) => r.url);
  assert.deepEqual(seeded.sort(), ['https://job-boards.greenhouse.io/globex/jobs/401', 'https://job-boards.greenhouse.io/hooli/jobs/402']);
  assert.match(logs.join('\n'), /2 row\(s\) the pack's prefilter rules drop marked seen/, logs.join('\n'));
  const again = await plugin.ingest({ dataRoot: data, fetch: stub.fetch, sleep: async () => {}, today: H.TODAY, dryRun: false, preset: H.PRESET, firstRunMax: 1, admit });
  assert.ok(!again.some((j) => j.company !== 'Initrode'), JSON.stringify(again));
});

// merge-tracker.mjs answers the dry run with an Update line for row #num.
function scripted(num, role) {
  const calls = [];
  const run = async (script, args) => {
    calls.push([script, ...args].join(' '));
    if (script === 'reserve-report-num.mjs') return { code: 0, stdout: args.length ? '' : '011\n', stderr: '' };
    if (script === 'merge-tracker.mjs') return { code: 0, stdout: `🔄 Update: #${num} Initech \u2014 ${role} (`, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}
const URL5 = 'https://job-boards.greenhouse.io/initech/jobs/7005';

test('FD-2 applied row: the posting\'s own non-applied row dated before the cycle start is set to Applied', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'g2-applied-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|---|---|---|---|---|---|---|---|---|',
    `| 5 | 2026-07-28 | Initech | Software Engineer Intern | 3.9/5 | Evaluated | n | - | | [greenhouse](${URL5}) |`,
    '| 6 | 2026-07-20 | Initech | Data Intern | N/A | SKIP | n | - | | |',
    `| 7 | 2025-10-02 | Initech | QA Intern | N/A | Applied | n | - | | ${URL5.replace('7005', '6001')} |`,
    `| 8 | 2025-10-02 | Initech | ML Intern | N/A | Applied | n | - | | ${URL5.replace('7005', '6002')} |`,
  ].join('\n'));
  const submit = async (num, role, url) => {
    const up = scripted(num, role);
    const res = await recordApplied({ dataRoot: root, plan: { company: 'Initech', role, url }, date: '2026-08-03', run: up.run, env: {}, cycleFrom: '2026-08-01' });
    return { res, calls: up.calls };
  };
  const same = await submit(5, 'Software Engineer Intern', URL5);
  assert.deepEqual(same.res, { state: 'set', num: 5, status: 'Evaluated' });
  assert.ok(same.calls.some((c) => c.startsWith('set-status.mjs --row 5 Applied')), same.calls.join('; '));
  // A SKIP row with no URL proves nothing about the posting (QR-1 FD-2): it is refused as an earlier cycle's row.
  const noUrl = await submit(6, 'Data Intern', `${URL5}9`);
  assert.equal(noUrl.res.earlierCycle, true);
  assert.ok(!noUrl.calls.some((c) => c.startsWith('set-status.mjs')), noUrl.calls.join('; '));
  // Last cycle's application to another posting is still refused, naming the row.
  const other = await submit(7, 'QA Intern', `${URL5}8`);
  assert.equal(other.res.earlierCycle, true);
  assert.match(other.res.detail, /#7 dated 2025-10-02, an application from an earlier recruiting cycle/);
  // The same posting applied to last cycle is that application: kept, never a second row.
  assert.deepEqual((await submit(8, 'ML Intern', URL5.replace('7005', '6002'))).res, { state: 'kept', num: 8, status: 'Applied' });
});

test('FD-4 cycle start: the primary preset\'s rollover month, unless config recruiting_cycle_start is set', () => {
  const cfg = (text) => parseConfig(`timezone: America/Chicago\n${text}`, DEFAULTS);
  assert.equal(recruitingCycleStart(cfg('presets: [finance-economics]\n')), '04-01');
  assert.equal(recruitingCycleStart(cfg('presets: [consulting, software-cs]\n')), '01-01');
  assert.equal(recruitingCycleStart(cfg('presets: [software-cs]\n')), '07-01');
  assert.equal(recruitingCycleStart(cfg('presets: [finance-economics]\nrecruiting_cycle_start: "09-15"\n')), '09-15');
  assert.equal(recruitingCycleStart(cfg('')), '08-01');
  assert.equal(recruitingCycleStart(null), '08-01');
});

test('FD-6 merge-post: a Handshake search placeholder does not drop the employer posting; the posting replaces it', () => {
  const search = `${HANDSHAKE_SEARCH_URL}${encodeURIComponent('Software Engineer Intern Initech')}`;
  const posting = 'https://job-boards.greenhouse.io/initech/jobs/7001234';
  const pending = `- [ ] ${search} | Initech | Software Engineer Intern | Austin, TX | note: src=handshake-alert; check=url; imported=2026-12-09`;
  const doc = parsePipeline(`# Pipeline\n\n## Pending\n\n${pending}\n\n## Flagged\n\n## Skipped\n\n## Processed\n`);
  const staged = `- [ ] ${posting} | Initech | Software Engineer Intern | Austin, TX | note: src=fresh-scan`;
  const res = mergePlan({ doc, stagingText: staged, applicationsText: '', blacklistText: '', sidecar: { lookup: () => null }, today: '2026-12-11' });
  assert.equal(res.stats.dupCT, 0, JSON.stringify(res.stats));
  const rows = sectionRows(doc, 'Pending').map(({ row }) => row);
  assert.deepEqual(rows.map((r) => r.url), [posting]);
  assert.equal(rows[0].notes.get('check'), undefined);
  assert.equal(rows[0].notes.get('src'), 'handshake-alert');
  assert.deepEqual(res.history.map((r) => r.url), [posting]);
  // The other way round, a staged placeholder for a posting already in Pending is still a duplicate.
  const doc2 = parsePipeline(`# Pipeline\n\n## Pending\n\n${staged}\n\n## Flagged\n\n## Skipped\n\n## Processed\n`);
  const res2 = mergePlan({ doc: doc2, stagingText: pending, applicationsText: '', blacklistText: '', sidecar: { lookup: () => null }, today: '2026-12-11' });
  assert.equal(res2.stats.dupCT, 1, JSON.stringify(res2.stats));
});

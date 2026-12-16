// Review 2026-12-15 gate qr-1a, pack side. QR1A-1: the recheck rules version hashes rule inputs only (no cycle dates,
// no config keys a rule never reads), and recheck reads never-read rows first, then the longest unread. QR1A-6: the
// version covers the metro table, the preset title rules, daily-triage and the rank profile code. QR1A-2: two unexpanded
// short links with one company and title are two jobs, a robots.txt refusal included. QR1A-3: two needs-url rows are
// one job only when their extid or, failing that, their location matches. QR1A-5: recheck --weekly --dry-run writes
// nothing. Invented companies and urls; stubbed fetch, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRoot, runScript, line, pipelineText, rowsOf, sectionText, jobUrl } from '../helpers/script-harness.mjs';
import { save as saveJd } from '../../lib/jd-store.mjs';
import { parsePipeline } from '../../lib/pipeline-md.mjs';
import { politeFetch } from '../../lib/robots.mjs';
import { RECHECK_MARK, RULE_FILES, recheckPicks, ruleVersion } from '../../scripts/fail-audit.mjs';
import { mergePost } from '../../scripts/merge-post.mjs';

const last = (out) => JSON.parse(out.stdout.trim().split('\n').at(-1));
const cycleJson = (day, terms = [{ name: 'Summer', year: 2027, start: '2027-06-01' }]) =>
  `${JSON.stringify({ computed_at: day, today: day, phase: 'student', terms, newgrad_years: [], internship_years: [2027], experience_ceiling_years: 1 }, null, 2)}\n`;

test('QR1A-1 the rules version ignores the cycle dates and config keys no rule reads', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qr1a-version-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = { timezone: 'America/Chicago', locations: ['Remote'], automation: 'manual', job_prefs: { max_seniority: 'entry', soft: [] } };
  writeFileSync(join(dir, 'student-cycle.json'), cycleJson('2026-12-01'));
  const first = ruleVersion(config, dir);
  writeFileSync(join(dir, 'student-cycle.json'), cycleJson('2027-01-01'));
  assert.equal(ruleVersion(config, dir), first, 'a monthly cycle rewrite with the same terms');
  assert.equal(ruleVersion({ ...config, automation: 'daily', timezone: 'Europe/Berlin', job_prefs: { max_seniority: 'entry', soft: [{ match: 'rust', weight: 1 }] } }, dir), first, 'switches and ranking-only keys');
  assert.notEqual(ruleVersion({ ...config, locations: ['Remote', 'Austin, TX'] }, dir), first, 'a location is a rule input');
  writeFileSync(join(dir, 'student-cycle.json'), cycleJson('2027-01-01', [{ name: 'Fall', year: 2027, start: '2027-09-01' }]));
  assert.notEqual(ruleVersion(config, dir), first, 'new terms are a rule input');
});

test('QR1A-1 recheck over three months, with the cycle rewritten each time, reads every kept row once', () => {
  const r = makeRoot({ config: 'automation: manual\n' });
  try {
    const urls = [1, 2, 3].map((i) => jobUrl(5800 + i));
    r.write('data/pipeline.md', pipelineText({ skipped: urls.map((u, i) => line(u, 'Example Robotics', `Data Intern ${i + 1}`, 'Remote', `triage=0.0; reason=rule years: 6+ years; triaged=2026-11-2${i + 1}`)) }));
    for (const u of urls) saveJd(r.data, u, 'Data Intern. Requires 6+ years of professional experience in data engineering.');
    const counts = [];
    for (const day of ['2026-12-01', '2027-01-01', '2027-02-01']) {
      r.write('data/student-cycle.json', cycleJson(day));
      const out = runScript('fail-audit', ['recheck', '--n', '2'], r, { today: day });
      assert.equal(out.code, 0, out.stderr);
      counts.push(last(out).rechecked);
    }
    assert.deepEqual(counts, [2, 1, 0]);
    const read = r.read('data/triage-audit.tsv').trim().split('\n').slice(1).map((l) => l.split('\t').slice(0, 2).join(' '));
    assert.deepEqual(read.sort(), [`2026-12-01 ${urls[1]}`, `2026-12-01 ${urls[2]}`, `2027-01-01 ${urls[0]}`].sort());
  } finally {
    r.cleanup();
  }
});

test('QR1A-1 after a version change recheck reads never-read rows first, then the longest unread', () => {
  const row = (n, notes) => line(jobUrl(n), 'Example Robotics', `Intern ${n}`, 'Remote', `triage=0.0; reason=rule years: 6+ years; ${notes}`);
  const doc = parsePipeline(pipelineText({ skipped: [
    row(1, 'triaged=2026-12-01; audited=2026-12-06; rules=aaaaaaaaaaaa'),
    row(2, 'triaged=2026-11-01; audited=2026-11-29; rules=aaaaaaaaaaaa'),
    row(3, 'triaged=2026-10-01'),
    row(4, 'triaged=2026-12-02; audited=2026-12-13; rules=bbbbbbbbbbbb'),
  ] }));
  assert.deepEqual([...recheckPicks(doc, { n: 2, version: 'bbbbbbbbbbbb' })], [jobUrl(3), jobUrl(2)]);
  assert.deepEqual([...recheckPicks(doc, { n: 5, version: 'bbbbbbbbbbbb' })], [jobUrl(3), jobUrl(2), jobUrl(1)]);
});

test('QR1A-6 the rules version covers the metro table, the preset title rules, daily-triage and the rank profile code', () => {
  const names = RULE_FILES.map((f) => f.replace(/\\/g, '/').split('/').slice(-2).join('/'));
  for (const f of ['shared/metros.mjs', 'lib/presets.mjs', 'scripts/daily-triage.mjs', 'lib/job-prefs.mjs', 'shared/job-filters.mjs', 'lib/jd-rules.mjs', 'lib/posting-risk.mjs', 'lib/title-patterns.mjs', 'scripts/prefilter.mjs']) assert.ok(names.includes(f), f);
});

test('QR1A-2 two short links a robots.txt keeps short, one company and title, are two jobs', async () => {
  const r = makeRoot();
  try {
    const fetch = async (url) => (String(url).endsWith('/robots.txt') ? new Response('User-agent: *\nDisallow: /\n', { status: 200 }) : new Response('', { status: 302, headers: { location: 'https://boards.greenhouse.io/acme/jobs/1' } }));
    r.write('data/pipeline.md', pipelineText({}));
    r.write('data/pipeline.staging.md', `${[line('https://go.vansh.nyc/aus', 'Acme', 'Software Engineer Intern', 'Austin, TX', 'src=github:list'), line('https://go.vansh.nyc/sea', 'Acme', 'Software Engineer Intern', 'Seattle, WA', 'src=github:list')].join('\n')}\n`);
    const res = await mergePost({ dataDir: r.data, today: '2026-12-15', fetchFn: politeFetch({ fetch, sleep: async () => {}, gapMs: 0 }) });
    assert.deepEqual([res.stats.dupCT, res.stats.added], [0, 2]);
    assert.deepEqual(rowsOf(r.read('data/pipeline.md'), 'Pending').map((x) => x.url), ['https://go.vansh.nyc/aus', 'https://go.vansh.nyc/sea']);
  } finally {
    r.cleanup();
  }
});

test('QR1A-2 a short link still repeats an employer posting of the same company and title', async () => {
  const r = makeRoot();
  try {
    r.write('data/pipeline.md', pipelineText({ pending: [line('https://boards.greenhouse.io/acme/jobs/1', 'Acme', 'Software Engineer Intern', 'Austin, TX')] }));
    r.write('data/pipeline.staging.md', `${line('https://go.vansh.nyc/sea', 'Acme', 'Software Engineer Intern', 'Seattle, WA', 'src=github:list')}\n`);
    const res = await mergePost({ dataDir: r.data, today: '2026-12-15', fetchFn: async () => { throw new Error('no network'); } });
    assert.equal(res.stats.dupCT, 1);
  } finally {
    r.cleanup();
  }
});

test('QR1A-3 needs-url alert rows are one job only when their extid or, failing that, their location matches', async () => {
  const alertRow = (city, id, day) => line('needs-url', 'Meta', 'Software Engineer Intern', city, `src=linkedin-alert; extid=${id}; imported=${day}`);
  const flaggedCities = async (rows) => {
    const r = makeRoot();
    try {
      r.write('data/pipeline.md', pipelineText({}));
      const stats = [];
      for (const [i, row] of rows.entries()) {
        r.write('data/pipeline.staging.md', `${row}\n`);
        stats.push((await mergePost({ dataDir: r.data, today: `2026-12-1${i}`, fetchFn: async () => { throw new Error('no network'); } })).stats);
      }
      // Round 6: a job-alert row with no employer posting waits in Pending (needs-url:<key>), no longer in Flagged; its
      // lines are read as cells.
      return { stats, cities: sectionText(r.read('data/pipeline.md'), 'Pending').split('\n').filter((l) => l.includes('needs-url')).map((l) => l.split(' | ')[3]) };
    } finally {
      r.cleanup();
    }
  };
  const two = await flaggedCities([alertRow('Menlo Park, CA', '4001', '2026-12-10'), alertRow('Seattle, WA', '4002', '2026-12-11')]);
  assert.deepEqual(two.cities, ['Menlo Park, CA', 'Seattle, WA'], 'another extid in another city is another job');
  const sameCity = await flaggedCities([alertRow('Menlo Park, CA', '4001', '2026-12-10'), alertRow('Menlo Park, CA', '4003', '2026-12-11')]);
  assert.equal(sameCity.cities.length, 2, 'another extid in the same city is another job');
  const repeat = await flaggedCities([alertRow('Menlo Park, CA', '4001', '2026-12-10'), alertRow('Menlo Park, California', '4001', '2026-12-11')]);
  assert.deepEqual([repeat.cities.length, repeat.stats[1].dupCT], [1, 1], 'the same extid again is the same job (FD-3)');
  const noIds = await flaggedCities([alertRow('Menlo Park, CA', 'none', '2026-12-10'), alertRow('Seattle, WA', 'none', '2026-12-11'), alertRow('Menlo Park, CA', 'none', '2026-12-12')]);
  assert.deepEqual(noIds.cities, ['Menlo Park, CA', 'Seattle, WA'], 'no ids: the location decides');
});

test('QR1A-5 recheck --weekly --dry-run writes nothing, the weekly mark included', () => {
  const r = makeRoot({ config: 'automation: manual\n' });
  try {
    const url = jobUrl(5901);
    r.write('data/pipeline.md', pipelineText({ skipped: [line(url, 'Example Robotics', 'Data Intern', 'Remote', 'triage=0.0; reason=rule closed; triaged=2026-12-01')] }));
    saveJd(r.data, url, 'Data Intern. Applications are reviewed until the position has been filled. Build dashboards in Python.');
    const before = r.read('data/pipeline.md');
    const out = runScript('fail-audit', ['recheck', '--weekly', '--dry-run'], r, { today: '2026-12-15' });
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual(last(out), { rechecked: 1, reopened: 1, kept: 0 });
    assert.equal(r.read('data/pipeline.md'), before);
    assert.equal(r.exists(`data/${RECHECK_MARK}`), false);
    assert.equal(r.exists('data/triage-audit.tsv'), false);
    const real = runScript('fail-audit', ['recheck', '--weekly'], r, { today: '2026-12-15' });
    assert.deepEqual(last(real), { rechecked: 1, reopened: 1, kept: 0 }, 'the real weekly run is still due');
    assert.ok(r.exists(`data/${RECHECK_MARK}`));
    assert.match(sectionText(r.read('data/pipeline.md'), 'Pending'), new RegExp(url.replace(/[.]/g, '\\.')));
  } finally {
    r.cleanup();
  }
});

// Assumed CLI: node scripts/merge-post.mjs [--dry-run] --root R --data-dir D --today T. Files under data/:
// pipeline.md, pipeline.staging.md, applications.md (markdown table), blacklist.md (urls anywhere in text),
// scan-history.tsv (column order read from its header, columns url first_seen portal title company status),
// student-rows.tsv (sidecar from lib/sidecar.mjs). Skipped staged rows are not written. Flagged rows keep their url text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRoot, runScript, line, pipelineText, urlsOf, rowsOf, sectionText, jobUrl, TODAY } from '../helpers/script-harness.mjs';
import { SIDECAR_HEADER } from '../../lib/sidecar.mjs';
import { serializeTsv, readTsv } from '../../lib/tsv.mjs';
import { urlKey } from '../../lib/url-key.mjs';

const APPS = [
  '# Applications',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-09-01 | Example Robotics | Software Engineer - Intern | 4.2/5 | Applied | n | [1](r1.md) | |',
  '',
].join('\n');
const HISTORY_HEADER = ['first_seen', 'url', 'portal', 'title', 'company', 'status'];
const WD = (company, req) => `https://${company}.wd1.myworkdayjobs.com/en-US/External/job/Austin-TX/Software-Engineer-Intern_${req}`;

function setup({ pending = [], staging = [], flagged = [], sidecar = [], blacklist = '' } = {}) {
  const r = makeRoot();
  r.write('data/pipeline.md', pipelineText({ pending, flagged }));
  r.write('data/pipeline.staging.md', staging.length ? `${staging.join('\n')}\n` : '');
  r.write('data/applications.md', APPS);
  r.write('data/blacklist.md', blacklist);
  r.write('data/scan-history.tsv', serializeTsv(HISTORY_HEADER, []));
  if (sidecar.length) r.write('data/student-rows.tsv', serializeTsv([...SIDECAR_HEADER], sidecar));
  return r;
}
const sc = (url, o) => ({ url_key: urlKey(url), url, src: '', imported: '', extid: '', notes: '', ...o });
const merge = (r, extra = []) => {
  const out = runScript('merge-post', extra, r);
  assert.equal(out.code, 0, out.stderr);
  return out;
};

// M-004-S9
test('M-004-S9 staging rows are appended to Pending, logged to scan history and the staging file is truncated', async () => {
  const r = setup({ staging: [line(jobUrl(1), 'Example Robotics', 'Data Intern', 'Austin, TX', 'src=handshake; imported=2026-10-27; posted~3d')] });
  try {
    merge(r);
    const rows = rowsOf(r.read('data/pipeline.md'), 'Pending');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].notes.get('src'), 'handshake');
    assert.equal(r.read('data/pipeline.staging.md').trim(), '');
    const hist = await readTsv(r.file('data/scan-history.tsv'));
    assert.deepEqual(hist.header, HISTORY_HEADER);
    assert.equal(hist.rows.length, 1);
    assert.equal(hist.rows[0].url, jobUrl(1));
    assert.equal(hist.rows[0].title, 'Data Intern');
    assert.equal(hist.rows[0].company, 'Example Robotics');
    assert.equal(hist.rows[0].first_seen, TODAY);
  } finally {
    r.cleanup();
  }
});

// M-004-S9
test('M-004-S9 URL duplicates against pipeline, applications and blacklist are not appended', () => {
  const r = setup({
    pending: [line(jobUrl(1), 'Example Robotics', 'Data Intern')],
    blacklist: `- ${jobUrl(3)}\n`,
    staging: [
      line(jobUrl(1), 'Example Robotics', 'Data Intern'),
      line(jobUrl(3), 'Sample Labs', 'Platform Intern'),
      line(jobUrl(4), 'Sample Labs', 'Backend Intern'),
    ],
  });
  try {
    merge(r);
    assert.deepEqual(urlsOf(r.read('data/pipeline.md'), 'Pending').sort(), [jobUrl(1), jobUrl(4)].sort());
  } finally {
    r.cleanup();
  }
});

// M-004-S9
test('M-004-S9 sidecar src, imported and extid join Pending notes where missing', () => {
  const r = setup({
    pending: [
      line(jobUrl(1), 'Example Robotics', 'Data Intern'),
      line(jobUrl(2), 'Sample Labs', 'Backend Intern', 'Remote', 'src=manual'),
    ],
    sidecar: [
      sc(jobUrl(1), { src: 'github:list-a', imported: '2026-10-20', extid: 'x1' }),
      sc(jobUrl(2), { src: 'github:list-a', imported: '2026-10-21' }),
    ],
  });
  try {
    merge(r);
    const rows = rowsOf(r.read('data/pipeline.md'), 'Pending');
    const a = rows.find((x) => x.url === jobUrl(1)).notes;
    assert.equal(a.get('src'), 'github:list-a');
    assert.equal(a.get('imported'), '2026-10-20');
    assert.equal(a.get('extid'), 'x1');
    const b = rows.find((x) => x.url === jobUrl(2)).notes;
    assert.equal(b.get('src'), 'manual');
    assert.equal(b.get('imported'), '2026-10-21');
  } finally {
    r.cleanup();
  }
});

// M-004-S9. F-04: a Pending row is never removed, even one whose company and title were applied to; only staged rows
// are skipped. The staged twin of a Pending row is on another board, since a same-board twin is a second opening.
test('M-004-S9 staged rows whose company and title were applied to, or sit on another board in Pending, are skipped, case and punctuation folded', () => {
  const lever = (n) => `https://jobs.lever.co/samplelabs/${n}`;
  const r = setup({
    pending: [
      line(jobUrl(1), 'EXAMPLE ROBOTICS', 'Software Engineer Intern'),
      line(jobUrl(2), 'Sample Labs', 'Backend Intern'),
      line(jobUrl(3), 'Fresh Co', 'Data Intern'),
    ],
    staging: [line(lever(4), 'sample labs', 'Backend  Intern!'), line(jobUrl(5), 'Other Co', 'Data Intern'), line(lever(6), 'Example Robotics', 'Software Engineer, Intern')],
  });
  try {
    merge(r);
    assert.deepEqual(urlsOf(r.read('data/pipeline.md'), 'Pending').sort(), [jobUrl(1), jobUrl(2), jobUrl(3), jobUrl(5)].sort());
  } finally {
    r.cleanup();
  }
});

// M-004-S10
test('M-004-S10 needs-url and aggregator-host rows go to Flagged', () => {
  const agg = 'https://www.indeed.com/viewjob?jk=abc123';
  const zip = 'https://www.ziprecruiter.com/c/Example/Job/Data-Intern';
  const r = setup({
    pending: [line(jobUrl(1), 'Example Robotics', 'Data Intern')],
    staging: [
      '- [ ] needs-url | Sample Labs | Platform Intern | Remote | note: src=handshake; imported=2026-10-27',
      line(agg, 'Agg Co', 'Systems Intern'),
      line(zip, 'Zip Co', 'Network Intern'),
      line(jobUrl(2), 'Plain Co', 'Cloud Intern'),
    ],
  });
  try {
    merge(r);
    const text = r.read('data/pipeline.md');
    assert.deepEqual(urlsOf(text, 'Pending').sort(), [jobUrl(1), jobUrl(2)].sort());
    const flagged = sectionText(text, 'Flagged');
    assert.match(flagged, /needs-url \| Sample Labs \| Platform Intern/);
    assert.ok(flagged.includes(agg));
    assert.ok(flagged.includes(zip));
    assert.ok(!sectionText(text, 'Pending').includes('needs-url'));
  } finally {
    r.cleanup();
  }
});

// Review S3: the day a row enters Flagged is stamped, so flagged.mjs expire counts 14 days from it, not from imported=.
test('rows merge-post moves to Flagged carry flagged=<today>', () => {
  const r = setup({
    pending: [line('https://www.indeed.com/viewjob?jk=def456', 'Old Agg Co', 'Ops Intern', 'Remote', 'imported=2026-10-01')],
    staging: [line('https://www.indeed.com/viewjob?jk=abc123', 'Agg Co', 'Systems Intern', 'Remote', 'imported=2026-10-27')],
  });
  try {
    merge(r);
    const flagged = rowsOf(r.read('data/pipeline.md'), 'Flagged');
    assert.equal(flagged.length, 2);
    for (const row of flagged) assert.equal(row.notes.get('flagged'), TODAY, row.url);
  } finally {
    r.cleanup();
  }
});

// M-004-S10. F-02: another requisition id on the same tenant is another opening (one title, several reqs), so it is
// queued; the -2 copy of a known requisition on another career site of the tenant is the repost that is skipped.
test('M-004-S10 a Workday repost of a known requisition is skipped and a new requisition id is queued', () => {
  const r = setup({
    pending: [line(WD('examplecorp', 'R1001'), 'Example Corp', 'Software Engineer Intern', 'Austin, TX')],
    staging: [
      line(WD('examplecorp', 'R1001-2'), 'Example Corp', 'Software Engineer Intern', 'Austin, TX'),
      line(WD('examplecorp', 'R2002'), 'Example Corp', 'Software Engineer Intern', 'Austin, TX'),
      line(WD('samplecorp', 'R3003'), 'Sample Corp', 'Software Engineer Intern', 'Austin, TX'),
    ],
  });
  try {
    merge(r);
    const text = r.read('data/pipeline.md');
    assert.deepEqual(urlsOf(text, 'Pending').sort(), [WD('examplecorp', 'R1001'), WD('examplecorp', 'R2002'), WD('samplecorp', 'R3003')].sort());
    assert.ok(!text.includes('R1001-2'));
  } finally {
    r.cleanup();
  }
});

// M-004-S9
test('M-004-S9 --dry-run prints changes and leaves every file unchanged', () => {
  const r = setup({ staging: [line(jobUrl(1), 'Example Robotics', 'Data Intern')] });
  try {
    const files = ['data/pipeline.md', 'data/pipeline.staging.md', 'data/scan-history.tsv'];
    const before = files.map((f) => r.read(f));
    const out = merge(r, ['--dry-run']);
    assert.ok(out.stdout.trim().length > 0);
    assert.deepEqual(files.map((f) => r.read(f)), before);
  } finally {
    r.cleanup();
  }
});

// Short links at ingest (M-001 S8, S9): mergePost expands go.vansh.nyc rows with one manual-redirect request each through
// the injected fetch, so no request leaves the test.
const SHORT = 'https://go.vansh.nyc/abc123';
const redirectTo = (location) => async (url, init) => {
  assert.equal(url, SHORT);
  assert.equal(init?.redirect, 'manual');
  return location === null ? new Response('', { status: 404 }) : new Response('', { status: 302, headers: { location } });
};
const shortRow = () => setup({ staging: [line(SHORT, 'Example Robotics', 'Data Intern', 'Austin, TX', 'src=github-lists')] });
const allRows = (r) => ['Pending', 'Flagged'].flatMap((s) => rowsOf(r.read('data/pipeline.md'), s));

// M-001-S8
test('M-001-S8 a short link that expands to an employer posting is stored as that posting with orig=<short link>', async () => {
  const { mergePost } = await import('../../scripts/merge-post.mjs');
  const r = shortRow();
  try {
    await mergePost({ dataDir: r.data, today: TODAY, fetchFn: redirectTo(jobUrl(7)) });
    const [row] = allRows(r);
    assert.equal(row.url, jobUrl(7));
    assert.equal(row.notes.get('orig'), SHORT);
    assert.equal(row.notes.has('check'), false);
  } finally {
    r.cleanup();
  }
});

// M-001-S9
for (const [why, location] of [['the expansion fails', null], ['it lands on an aggregator', 'https://www.linkedin.com/jobs/view/4001']]) {
  test(`M-001-S9 when ${why} the short link is kept with check=url`, async () => {
    const { mergePost } = await import('../../scripts/merge-post.mjs');
    const r = shortRow();
    try {
      await mergePost({ dataDir: r.data, today: TODAY, fetchFn: redirectTo(location) });
      const [row] = allRows(r);
      assert.equal(row.url, SHORT);
      assert.equal(row.notes.get('check'), 'url');
      assert.equal(row.notes.has('orig'), false);
    } finally {
      r.cleanup();
    }
  });
}

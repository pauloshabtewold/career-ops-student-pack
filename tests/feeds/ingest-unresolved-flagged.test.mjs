// A GitHub-list row whose aggregator link cannot be matched to an employer posting stays UNCONFIRMED (AGENTS.md aggregator
// rule 4), not gone: the plugin stages it once as a needs-url row with its list as src, logs a count, and merge-post moves
// it to Flagged with flag=needs-url. A list's first read stages none of its backlog. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import plugin, { unresolvedStaging } from '../../plugins/github-lists/index.mjs';
import { plan } from '../../scripts/merge-post.mjs';
import { getSection, parsePipeline } from '../../lib/pipeline-md.mjs';
import * as H from '../helpers/feed-harness.mjs';

const RAW = 'https://raw.githubusercontent.com/example-org/';
const LIST = JSON.stringify([
  { company_name: 'Unfindable Widgets', title: 'Software Engineer Intern - Summer 2027', locations: ['Austin, TX'], url: 'https://simplify.jobs/p/zzz-999', date_posted: 1758000000, active: true, is_visible: true },
]);

async function ingest(s, source, logs) {
  H.writeJson(join(s.data, 'student-github-sources.json'), { sources: [source] });
  H.writeJson(join(s.data, 'student-cycle.json'), H.CYCLE);
  const stub = H.stubFetch([[(u) => u.startsWith(`${RAW}list-a/`), () => H.text(LIST)]]);
  return plugin.ingest({ dataRoot: s.data, fetch: stub.fetch, sleep: H.sleeper().sleep, today: H.TODAY, dryRun: false, preset: H.PRESET, log: (l) => logs.push(l) });
}
const source = (o = {}) => ({ name: 'list-a', repo: 'example-org/list-a', path: 'listings.json', format: 'simplify-json', kind: 'internship', status: 'active', ...o });
const staging = (s) => (existsSync(join(s.data, 'pipeline.staging.md')) ? readFileSync(join(s.data, 'pipeline.staging.md'), 'utf8') : '');

test('an unresolved list row is staged once as a needs-url row with its list, and the run logs the count', async () => {
  const s = H.scratch();
  try {
    const logs = [];
    const jobs = await ingest(s, source({ last_ingest: '2026-10-20', last_read: '2026-10-20' }), logs);
    assert.equal(jobs.length, 0, 'no employer url, so nothing goes to Pending directly');
    const lines = staging(s).split('\n').filter(Boolean);
    assert.equal(lines.length, 1, staging(s));
    assert.match(lines[0], /^- \[ \] needs-url \| Unfindable Widgets \| Software Engineer Intern - Summer 2027 \| unknown \| note: src=github:list-a; reason=unconfirmed, employer page not found by the resolver; imported=2026-10-27$/);
    assert.ok(logs.some((l) => /^github-lists: 1 row\(s\) with no employer posting found sent to Flagged as needs-url$/.test(l)), logs.join('\n'));
    // The next run reads the same row again: it is not staged a second time.
    const again = [];
    await ingest(s, source({ last_ingest: '2026-10-26', last_read: '2026-10-26' }), again);
    assert.equal(staging(s).split('\n').filter(Boolean).length, 1);
    // merge-post moves it to Flagged as needs-url, src kept.
    const doc = parsePipeline('# Pipeline\n\n## Pending\n\n## Processed\n\n## Skipped\n\n## Flagged\n');
    plan({ doc, stagingText: staging(s), applicationsText: '', blacklistText: '', sidecar: new Map(), today: H.TODAY });
    const flagged = getSection(doc, 'Flagged').lines.filter((l) => l.includes('Unfindable Widgets'));
    assert.equal(flagged.length, 1, JSON.stringify(getSection(doc, 'Flagged').lines));
    assert.match(flagged[0], /flag=needs-url/);
    assert.match(flagged[0], /src=github:list-a/);
  } finally {
    s.cleanup();
  }
});

test('a list\'s first read stages none of its unresolved backlog, and says so', async () => {
  const s = H.scratch();
  try {
    const logs = [];
    await ingest(s, source(), logs);
    assert.equal(staging(s), '');
    assert.ok(logs.some((l) => /0 row\(s\) with no employer posting found sent to Flagged as needs-url; 1 first-read backlog row\(s\) with none not staged/.test(l)), logs.join('\n'));
  } finally {
    s.cleanup();
  }
});

test('unresolvedStaging: rows the file recorded before are not staged again', () => {
  const r = { company: 'Acme', title: 'Intern', source: 'list-a' };
  assert.deepEqual(unresolvedStaging([r], [r], { today: '2026-10-27' }).rows, []);
  assert.equal(unresolvedStaging([], [r, r], { today: '2026-10-27' }).rows.length, 1);
});

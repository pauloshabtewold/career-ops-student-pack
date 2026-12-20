// Three fast-lane reads on synthetic rows: an employer lookup whose portals.yml holds a top-level list of strings and a
// nameless entry, the digest's imported-today count with a row that has no checkbox, and a card title the capture
// clipped. Temp roots and in-process stubs only: no network, no browser, no LinkedIn page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boardsFor, findEmployerPosting } from '../../lib/employer-lookup.mjs';
import { fastLaneLines } from '../../lib/fast-lane-report.mjs';
import { JOBS_LINE_CHARS } from '../../lib/shared/page-capture.mjs';
import { fastLaneResolve } from '../../scripts/fast-lane-resolve.mjs';
import { linkedinJobs } from '../../scripts/fresh-scan.mjs';

const NOW = new Date('2026-12-17T20:00:00Z');
const TODAY = '2026-12-17';
const LI = (id) => `https://www.linkedin.com/jobs/view/${id}/`;
const ago = (h) => new Date(NOW.getTime() - h * 3600000).toISOString();
const BOARD = 'https://job-boards.greenhouse.io/examplewidgets';
const POSTING = `${BOARD}/jobs/9100001`;
const PORTALS = { skip_tiers: ['intern', 'staff'], tracked_companies: [{ careers_url: 'https://job-boards.greenhouse.io/nameless' }, { name: 'Example Widgets', careers_url: BOARD }] };
const boardFetch = async (u) => (/examplewidgets/.test(String(u))
  ? new Response(JSON.stringify({ jobs: [{ id: 9100001, title: 'Data Engineer', absolute_url: POSTING, location: { name: 'Remote' } }] }), { status: 200 })
  : new Response('not found', { status: 404 }));

test('a portals.yml list of strings, a nameless entry and missing row fields never throw in the employer lookup', async () => {
  assert.deepEqual(boardsFor('Example Widgets', PORTALS).map((b) => b.company), ['Example Widgets']);
  assert.deepEqual(boardsFor(undefined, PORTALS), []);
  const hit = await findEmployerPosting({ company: 'Example Widgets', title: 'Data Engineer' }, { portals: PORTALS, fetch: boardFetch });
  assert.deepEqual(hit, { url: POSTING, how: 'greenhouse board in portals.yml' });
  const miss = await findEmployerPosting({ company: 'Other Gadgets', title: 'Data Engineer', location: undefined, url: undefined }, { portals: PORTALS, fetch: boardFetch });
  assert.equal(miss.url, null);
  assert.doesNotMatch(miss.how, /toLowerCase|undefined/);
  assert.deepEqual(await findEmployerPosting({ company: 'Example Widgets' }, { portals: PORTALS, fetch: boardFetch }), { url: null, how: 'no company or title to look up' });
});

test('fast-lane-resolve points a LinkedIn row at its employer posting with that portals.yml', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pack-fl-day2-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const paths = { root, dataDir: join(root, 'data'), portalsFile: join(root, 'portals.yml') };
  mkdirSync(paths.dataDir);
  writeFileSync(paths.portalsFile, `skip_tiers:\n  - intern\n  - staff\ntracked_companies:\n  - careers_url: https://job-boards.greenhouse.io/nameless\n  - name: Example Widgets\n    careers_url: ${BOARD}\n`);
  writeFileSync(join(paths.dataDir, 'pipeline.md'), ['# Pipeline', '', '## Pending', '',
    `- [ ] ${LI(4400000001)} | Example Widgets | Data Engineer | Remote | note: src=fresh-linkedin; imported=${TODAY}; posted_at=${ago(3)}`,
    `- [ ] ${LI(4400000002)} | Other Gadgets | Data Engineer | unknown | note: src=fresh-linkedin; imported=${TODAY}; posted_at=${ago(4)}`,
    '', '## Flagged', '', '## Skipped', '', '## Processed', ''].join('\n'));
  const res = await fastLaneResolve({ paths, config: { fast_lane: { enabled: true } }, today: TODAY, now: NOW, deps: { fetch: boardFetch } });
  assert.equal(res.resolved, 1, res.lines.join('\n'));
  assert.ok(!res.lines.some((l) => /lookup error/.test(l)), res.lines.join('\n'));
  const pipeline = readFileSync(join(paths.dataDir, 'pipeline.md'), 'utf8');
  assert.ok(pipeline.includes(`- [ ] ${POSTING} | Example Widgets | Data Engineer`), pipeline);
  assert.match(pipeline, /Other Gadgets .*fl_tried=2026-12-17/);
});

test('the digest counts a LinkedIn row in Processed without a checkbox as imported today', () => {
  const pipelineText = ['# Pipeline', '', '## Pending', '',
    `- [ ] ${LI(4400000001)} | Co 1 | Data Engineer | Remote | note: src=fresh-linkedin; imported=${TODAY}; posted_at=${ago(2)}`,
    `- [ ] ${LI(4400000002)} | Co 2 | Data Engineer | Remote | note: src=fresh-linkedin; imported=${TODAY}`,
    '', '## Processed', '',
    `- ${LI(4400000003)} | Co 3 | Senior Data Engineer | Remote | note: src=fresh-linkedin; imported=${TODAY}; posted_at=${ago(3)}; triage=0.0`,
    `- ${LI(4400000004)} | Co 4 | Data Engineer | Remote | note: src=fresh-linkedin; imported=2026-12-16; posted_at=${ago(30)}`, ''].join('\n');
  const lines = fastLaneLines({ result: { fastLane: { picks: [], held: [], handList: [] } }, pipelineText, today: TODAY });
  assert.equal(lines.at(-1), 'LinkedIn rows imported today: 3, with a card age: 2');
});

test('a link text the capture clipped at its line cap reads as the card title at every length, and keeps the card age', () => {
  // Invented titles of 50 to 99 characters, each with and without the badge; some clips end on a space, which the reader trims.
  const PHRASE = 'Platform Reliability Engineer, Kestrel Harbor Quill Lantern Orbit Meadow Cobalt Juniper Vireo Tessellate Saffron Wren';
  const titles = [...new Set(Array.from({ length: 50 }, (_, i) => PHRASE.slice(0, 50 + i).trimEnd().replace(/,$/, '')))];
  let endsOnSpace = 0;
  for (const title of titles) {
    for (const badge of [false, true]) {
      const shown = badge ? `${title} with verification` : title;
      const label = `${title} ${shown}`.slice(0, JOBS_LINE_CHARS);
      if (label.endsWith(' ')) endsOnSpace++;
      const page = ['Jobs', '', title, shown, 'Example Widgets', 'Northgate, OR', 'Actively recruiting', '7 hours ago', '',
        'Data Engineer', 'Data Engineer', 'Other Gadgets', 'Remote', '3 hours ago', '', 'Links:', `[1] ${label} ${LI(4400000001)}`, `[2] Data Engineer Data Engineer ${LI(4400000002)}`].join('\n');
      const jobs = linkedinJobs(page).map(({ title: t, company, ageMinutes }) => ({ t, company, ageMinutes }));
      assert.deepEqual(jobs, [
        { t: title, company: 'Example Widgets', ageMinutes: 7 * 60 },
        { t: 'Data Engineer', company: 'Other Gadgets', ageMinutes: 180 },
      ], `title of ${title.length} characters${badge ? ' with the badge' : ''}`);
    }
  }
  assert.ok(endsOnSpace > 0, 'the sweep holds a clip that ends on a space');
  // A label under the cap is never cut, even when its end repeats its start.
  assert.equal(linkedinJobs(`Links:\n[1] Data Data Analyst ${LI(4400000003)}`)[0].title, 'Data Data Analyst');
});

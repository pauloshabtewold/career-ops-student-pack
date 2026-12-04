// SYNTHETIC FIXTURE: placeholder companies and example.com links only.
// The hourly job's approved submits read the daily-run marker before every item, as the email path does, so a daily run
// that starts after the first item holds the rest for the next hour; and the guided footer for a held fill reaches the
// day's digest at most once, however many hourly runs hold it. No browser, network or Gmail: children are stand-ins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { writeBatches } from '../../lib/batch-file.mjs';
import { resolvePaths } from '../../lib/paths.mjs';
import { appendTsv } from '../../lib/tsv.mjs';
import { hourly } from '../../scripts/autopilot.mjs';
import { LOG_HEADER, row } from '../helpers/budget-harness.mjs';
import { makeRoot, TODAY } from '../helpers/script-harness.mjs';

const YESTERDAY = '2026-10-26';
const link = (n) => `https://boards.example.com/fake/jobs?gh_jid=${7100 + n}`;

// Three approved apply items with no plan file: each goes straight to chrome.mjs submit (the stand-in records it).
async function approvedPack(items = 3) {
  const r = makeRoot({ config: 'chrome_in_schedule: yes\n' });
  const [id] = writeBatches(r.data, { date: YESTERDAY, kind: 'apply', items: Array.from({ length: items }, (_, i) => ({ company: `Fake Co ${i + 1}`, role: 'Analyst', score: 4.5, preview: 'Fake letter preview.', link: link(i + 1) })) });
  await appendTsv(join(r.data, 'action-log.tsv'), LOG_HEADER, [row({ ts: `${YESTERDAY}T20:00:00.000Z`, action: 'batch.approve', approval: 'approve all', detail: `batch=${id};items=${Array.from({ length: items }, (_, i) => i + 1).join(',')}` })]);
  return { r, id, paths: resolvePaths({ root: r.root, dataDir: r.data }) };
}

test('hourly submits: a daily run that starts after the first item holds the rest for the next hourly run', async () => {
  const { r, paths } = await approvedPack(3);
  try {
    const submits = [];
    const runner = (cmd, args) => {
      if (basename(String(args[0])) === 'chrome.mjs' && args[1] === 'submit') submits.push(args[args.indexOf('--item') + 1]);
      return '';
    };
    // Read once before the step and once before each item: free for the step and item 1, then the daily run is in progress.
    let reads = 0;
    const dailyRunActive = () => (reads++ < 2 ? null : { started: '2026-10-27T05:00:00.000Z' });
    const res = await hourly({ paths, today: TODAY, deps: { runner, chromeState: async () => ({ port: 9 }), dailyRunActive, out: () => {} } });
    const text = res.lines.join('\n');
    assert.deepEqual(submits, ['1'], text);
    assert.ok(res.lines.includes('submit approved: submitted 1 of 3 approved item(s)'), text);
    assert.ok(res.lines.includes('submit approved: 2 approved item(s) not started: the daily scheduled run (started 2026-10-27T05:00:00.000Z) began; they go on the next hourly run'), text);
    assert.match(text, /approved item\(s\) wait: a daily run is in progress/);
  } finally {
    r.cleanup();
  }
});

test('hourly submits: with no daily run every approved item goes to chrome.mjs submit in order', async () => {
  const { r, paths } = await approvedPack(3);
  try {
    const submits = [];
    const runner = (cmd, args) => (basename(String(args[0])) === 'chrome.mjs' && args[1] === 'submit' && submits.push(args[args.indexOf('--item') + 1]), '');
    await hourly({ paths, today: TODAY, deps: { runner, chromeState: async () => ({ port: 9 }), dailyRunActive: () => null, out: () => {} } });
    assert.deepEqual(submits, ['1', '2', '3']);
  } finally {
    r.cleanup();
  }
});

test('hourly submits: a held fill puts the guided footer in the day digest once, not once per hourly run', async () => {
  const { r, id, paths } = await approvedPack(1);
  try {
    // A plan with no form fields waits for a fill in a session, which is the held fill the footer names.
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { updateBatch } = await import('../../lib/batch-file.mjs');
    const plan = join(r.data, 'fill-plans', id, '1.json');
    mkdirSync(join(r.data, 'fill-plans', id), { recursive: true });
    writeFileSync(plan, JSON.stringify({ company: 'Fake Co 1', role: 'Analyst', url: link(1), link: link(1), score: 4.5, batchId: id, item: 1, fields: [], unknown: [], uploads: [] }));
    updateBatch(r.data, id, (b) => ({ ...b, items: b.items.map((it) => ({ ...it, plan })) }));
    // read-form gives nothing back, so the replan leaves the plan without fields and the item waits.
    const runner = () => '';
    const deps = { runner, chromeState: async () => ({ port: 9 }), dailyRunActive: () => null, out: () => {} };
    const first = await hourly({ paths, today: TODAY, deps });
    assert.ok(first.footer.length, first.lines.join('\n'));
    await hourly({ paths, today: TODAY, deps });
    await hourly({ paths, today: TODAY, deps });
    const digest = readFileSync(join(r.data, 'digest', `student-${TODAY}.md`), 'utf8');
    assert.equal(digest.split('\n').filter((l) => l === first.footer[0]).length, 1, digest);
  } finally {
    r.cleanup();
  }
});

// scripts/lookalike.mjs: look-alike suggestions from a synthetic tracker and pipeline (tests/fixtures/lookalike).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OUT_FILE, main } from '../../scripts/lookalike.mjs';
import { makeRoot } from '../helpers/script-harness.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'lookalike');

test('P6 normal: suggestions come from liked tracker companies, skip tracked and portals companies, and are written to the report', async () => {
  const r = makeRoot();
  try {
    r.write('data/applications.md', readFileSync(join(FIX, 'applications.md'), 'utf8'));
    r.write('data/pipeline.md', readFileSync(join(FIX, 'pipeline.md'), 'utf8'));
    r.write('portals.yml', 'tracked_companies:\n  - name: Ledgerline\n    careers_url: https://jobs.ashbyhq.com/ledgerline\n');
    const lines = [];
    assert.equal(await main(['--root', r.root, '--data-dir', r.data, '--today', '2026-12-06'], { say: (l) => lines.push(l) }), 0);
    assert.match(lines[0], /^lookalike: 2 suggestion\(s\) from 3 liked companies/);
    assert.match(lines[1], /^1\. Kite Automation: like Northwind Robotics/);
    assert.match(lines[2], /^2\. Granary Data: like .*Blue Heron Analytics \(shared: .*data/);
    const report = r.read(`data/${OUT_FILE}`);
    assert.match(report, /Suggestions only/);
    assert.ok(!/Ledgerline|Shoe Store|Copper Kettle/.test(lines.join('\n')), lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('P6 edge: an empty tracker says how the list starts and suggests nothing', async () => {
  const r = makeRoot();
  try {
    const lines = [];
    await main(['--root', r.root, '--data-dir', r.data, '--today', '2026-12-06'], { say: (l) => lines.push(l) });
    assert.match(lines[0], /0 suggestion\(s\) from 0 liked companies/);
    assert.match(r.read(`data/${OUT_FILE}`), /No liked companies yet/);
  } finally {
    r.cleanup();
  }
});

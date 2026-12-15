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
    const suggestions = await main(['--root', r.root, '--data-dir', r.data, '--today', '2026-12-06'], { say: (l) => lines.push(l) });
    assert.deepEqual(suggestions.map((x) => x.company), ['Kite Automation', 'Granary Data'], 'main returns the suggestions');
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

// Review fix 5: data/blacklist.md is a do-not-apply list, so a look-alike must never point the student back at it.
test('P6 error: a company in data/blacklist.md is never suggested, from the pipeline or from scan history', async () => {
  const r = makeRoot();
  try {
    r.write('data/applications.md', readFileSync(join(FIX, 'applications.md'), 'utf8'));
    r.write('data/pipeline.md', readFileSync(join(FIX, 'pipeline.md'), 'utf8'));
    r.write('data/scan-history.tsv', 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\nhttps://jobs.lever.co/quarry/8\t2026-12-01\tlever\tRobotics Firmware Engineer, Embedded\tQuarry Robotics Labs\tblacklisted\n');
    r.write('data/blacklist.md', '| Company | Since | Scope | Reason |\n|---|---|---|---|\n| Kite Automation | 2026-11-01 | company | do not apply |\n| Quarry Robotics | 2026-11-01 | company | do not apply |\n');
    const lines = [];
    await main(['--root', r.root, '--data-dir', r.data, '--today', '2026-12-06'], { say: (l) => lines.push(l) });
    assert.ok(!/Kite Automation|Quarry Robotics/.test(lines.join('\n')), lines.join('\n'));
    assert.match(lines.join('\n'), /Granary Data/, 'companies not on the list are still suggested');
  } finally {
    r.cleanup();
  }
});

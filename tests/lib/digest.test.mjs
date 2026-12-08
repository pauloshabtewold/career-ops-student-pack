// Assumed (M-005): scripts/daily.mjs writes data/digest/student-<date>.md through lib/digest.mjs, and the digest holds a
// line with the day's estimated tokens (lib/usage-cost.mjs perDayEstimate) labelled as an estimate. Fake upstream only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeUpstream } from '../helpers/fake-upstream.mjs';
import { PACK_ROOT, jobUrl, line, pipelineText } from '../helpers/script-harness.mjs';

const DAY = '2026-10-27';

// M-005-S6-osdr
test('M-005-S6-osdr the digest shows the day\'s estimated tokens labelled estimate', () => {
  const up = createFakeUpstream();
  try {
    writeFileSync(join(up.root, 'config', 'student.yml'), 'timezone: America/Chicago\nautomation: scheduled-discovery\npresets: []\n');
    writeFileSync(join(up.root, 'data', 'pipeline.md'), pipelineText({ pending: [line(jobUrl(1), 'Northwind Robotics', 'Data Intern', 'Remote', 'triage=4.0')] }));
    const argv = [join(PACK_ROOT, 'scripts', 'daily.mjs'), '--root', up.root, '--data-dir', join(up.root, 'data'), '--today', DAY];
    const res = spawnSync(process.execPath, argv, { cwd: PACK_ROOT, encoding: 'utf8', timeout: 120000 });
    assert.equal(res.status, 0, res.stderr);
    const digest = readFileSync(join(up.root, 'data', 'digest', `student-${DAY}.md`), 'utf8');
    const lines = digest.split('\n').filter((l) => /estimate/i.test(l) && /\d[\d,.]*\s*k?\s*tokens/i.test(l));
    assert.equal(lines.length, 1, `one estimated-tokens line labelled estimate:\n${digest}`);
  } finally {
    rmSync(up.root, { recursive: true, force: true });
  }
});

// M-001-S13
test('M-001-S13 the digest prints a flagged rows waiting line with the count of the Flagged section', async () => {
  const { summaryLines } = await import('../../lib/digest.mjs');
  const { flaggedCount } = await import('../../scripts/flagged.mjs');
  const text = pipelineText({
    pending: [line(jobUrl(1), 'Example Robotics', 'Data Intern')],
    flagged: [line(jobUrl(2), 'Example Robotics', 'Lab Intern', 'Remote', 'flag=BROWSER'), line('needs-url', 'Sample Labs', 'Design Intern', 'Remote', 'flag=needs-url')],
  });
  assert.equal(flaggedCount(text), 2);
  const lines = summaryLines({ flagged: flaggedCount(text) });
  assert.ok(lines.includes('- flagged rows waiting: 2; say "run my browser queue" or use node student/scripts/flagged.mjs list'), lines.join('\n'));
  assert.ok(summaryLines({ flagged: 0 }).includes('- flagged rows waiting: 0'));
  assert.ok(!summaryLines({}).some((l) => l.includes('flagged rows waiting')), 'no line when the count was not taken');
});

test('M-001-S18 the digest prints the applied-by-source line when the daily run passes one', async () => {
  const { summaryLines } = await import('../../lib/digest.mjs');
  assert.ok(summaryLines({ appliedBySource: 'applied rows by source, last 7 days: scan 1' }).includes('- applied rows by source, last 7 days: scan 1'));
  assert.ok(!summaryLines({}).some((l) => l.includes('applied rows by source')));
});

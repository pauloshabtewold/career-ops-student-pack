// A session's Sunday fail audit (fail-audit apply) writes the chat model's own 0-5 number on each WRONG line. That number
// is on another scale than daily triage's requirement-based score, so a returned row must not carry it as triage=:
// it returns untriaged and daily-triage scores it. The unattended weekly judge's WRONG rows carry triage's own score.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRoot, runScript, line, pipelineText, rowsOf, jobUrl } from '../helpers/script-harness.mjs';
import { weeklyJudge } from '../../scripts/fail-audit.mjs';

test('fail-audit apply: a session WRONG row returns to Pending with no triage score of the model', () => {
  const r = makeRoot();
  try {
    const url = jobUrl(7101);
    r.write('data/pipeline.md', pipelineText({ skipped: [line(url, 'Example Robotics', 'Data Intern', 'Remote', 'triage=0.0; reason=graduation window mismatch; triaged=2026-12-01')] }));
    writeFileSync(r.file('results.txt'), `AUDIT: WRONG | ${url} | 4.9/5 | strong fit after all\n`);
    const out = runScript('fail-audit', ['apply', r.file('results.txt')], r);
    assert.equal(out.code, 0, out.stderr);
    assert.match(out.stdout, /"returned":1/);
    const row = rowsOf(r.read('data/pipeline.md'), 'Pending').find((x) => x.url === url);
    assert.ok(row, 'back in Pending');
    assert.equal(row.notes.get('triage'), undefined, 'no triage= note: daily-triage scores it');
    assert.equal(row.notes.get('reason'), undefined);
    assert.ok(row.notes.get('audited'), 'still marked audited, so the next pick skips it');
  } finally {
    r.cleanup();
  }
});

test('weekly judge: a WRONG row carries the triage scorer\'s own score', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fa-score-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  const url = jobUrl(7102);
  writeFileSync(join(dataDir, 'pipeline.md'), pipelineText({ skipped: [line(url, 'Example A', 'Software Engineer Intern', 'Remote', 'triage=1.0; reason=graduation date outside the window; triaged=2026-12-10').replace('- [ ] ', '- [x] ')] }));
  const scorer = { file: 'stub', configured: 'claude', judgeSplit: () => ({ fail: null, hints: [] }), score: async () => `TRIAGE: PASS | ${url} | 3.6/5 | fits the window` };
  const res = await weeklyJudge({ root, dataDir, packRoot: root, config: { timezone: 'America/Chicago' }, today: '2026-12-13', deps: { scorer, fetchJob: async () => ({ state: 'ok', text: 'Build robots. Requirements: Python.' }) } });
  assert.equal(res.status, 'ok', res.lines.join('\n'));
  const row = rowsOf(readFileSync(join(dataDir, 'pipeline.md'), 'utf8'), 'Pending').find((x) => x.url === url);
  assert.equal(row?.notes.get('triage'), '3.6');
});

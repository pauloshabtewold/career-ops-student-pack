// Review fix 2026-12-08, group g2 (triage, pack side): T-02/TD-02 a cached verdict names the row's own url, and T-07
// session triage runs scripts/daily-triage.mjs --on-request (any automation value, the student's budget, ledger source
// session, refused unattended) instead of the triage mode's line form. Synthetic rows only; the agent is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyVerdicts, parseResults } from '../../scripts/apply-triage.mjs';
import { parsePipeline } from '../../lib/pipeline-md.mjs';
import { ON_REQUEST_REFUSAL, dailyTriage, preModel, withUrl } from '../../scripts/daily-triage.mjs';
import { textHash } from '../../lib/triage-cache.mjs';
import { urlKey } from '../../lib/url-key.mjs';
import { PACK_ROOT, TODAY, args, makeRunner, makeTriageRoot, readLedger, untriaged } from '../helpers/triage-harness.mjs';
import { line, pipelineText } from '../helpers/script-harness.mjs';

const ROW = 'https://boards.greenhouse.io/example/jobs/4100001';
const OLD = `${ROW}?gh_src=abc`;

test('T-02 a T1 cache hit under another spelling of the url key names the row url, and apply-triage triages the row', () => {
  assert.equal(urlKey(ROW), urlKey(OLD), 'fixture: both spellings share one url key');
  const text = 'Example posting text. Python.';
  const cache = new Map([[urlKey(OLD), { url_key: urlKey(OLD), hash: textHash(text), date: '2026-12-01', verdict: `TRIAGE: PASS | ${OLD} | 3.8/5 | fits the role`, bank: '' }]]);
  const row = { url: ROW, company: 'Example Robotics', title: 'Data Intern', location: 'Remote' };
  const { decided, send } = preModel([{ row, text }], { student: {}, cache, t1On: true, t16On: false });
  assert.deepEqual(send, []);
  assert.deepEqual(decided, [`TRIAGE: PASS | ${ROW} | 3.8/5 | fits the role`]);
  const doc = parsePipeline(pipelineText({ pending: [line(ROW, 'Example Robotics', 'Data Intern')] }));
  const counts = applyVerdicts(doc, parseResults(decided.join('\n')), { today: TODAY });
  assert.equal(counts.notFound, 0, JSON.stringify(counts));
  assert.equal(counts.PASS, 1, JSON.stringify(counts));
});

test('T-02 withUrl changes only the url cell', () => {
  assert.equal(withUrl('TRIAGE: FAIL | https://a.example/1?x=1 | 0.0 | rule years | extra', 'https://a.example/1'), 'TRIAGE: FAIL | https://a.example/1 | 0.0 | rule years | extra');
  assert.equal(withUrl('not a verdict', 'https://a.example/1'), 'not a verdict');
});

test('T-07 --on-request triages in a session under automation manual, logs the rows as session and stays on sonnet', async () => {
  const r = makeTriageRoot({ config: 'automation: manual\ntriage_budget:\n  daily: 20\n', pending: untriaged(3) });
  try {
    const off = makeRunner(r);
    assert.equal((await dailyTriage({ ...args(r), runner: off.runner, env: {} })).ran, false, 'the scheduled path still needs scheduled-discovery-plus-triage');
    assert.equal(off.calls.claude.length, 0);
    const { runner, calls } = makeRunner(r);
    const res = await dailyTriage({ ...args(r), runner, onRequest: true, env: {} });
    assert.equal(res.ran, true);
    assert.equal(res.triaged, 3);
    assert.equal(calls.claude.length, 1);
    const argv = calls.claude[0].args;
    assert.equal(argv[argv.indexOf('--model') + 1], 'sonnet');
    assert.deepEqual(readLedger(r).map((x) => [x.source, x.rows]), [['session', '3']]);
    assert.match(r.read('data/pipeline.md'), /triage=/);
  } finally {
    r.cleanup();
  }
});

test('T-07 --on-request is refused inside the scheduled run or a headless batch, before any call', async () => {
  const r = makeTriageRoot({ config: 'automation: manual\n', pending: untriaged(2) });
  try {
    for (const env of [{ CAREER_OPS_SCHEDULED: '1' }, { CAREER_OPS_HEADLESS: '1' }, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }]) {
      const said = [];
      const { runner, calls } = makeRunner(r);
      const res = await dailyTriage({ ...args(r), runner, onRequest: true, env, say: (l) => said.push(l) });
      assert.equal(res.ran, false);
      assert.equal(calls.claude.length + calls.fetch.length, 0);
      assert.deepEqual(said, [ON_REQUEST_REFUSAL]);
    }
    assert.deepEqual(readLedger(r), []);
  } finally {
    r.cleanup();
  }
});

test('T-07 daily-run.md step 2 runs daily-triage.mjs --on-request and keeps the triage mode out of session triage', () => {
  const step2 = readFileSync(join(PACK_ROOT, 'modes', 'daily-run.md'), 'utf8').split('\n').find((l) => l.startsWith('2. Triage:'));
  assert.match(step2, /`node student\/scripts\/daily-triage\.mjs --on-request`/);
  assert.match(step2, /Do not score rows in the chat with the triage mode/);
});

// A session fail audit returns a WRONG row to Pending untriaged (fail-audit-session-score.test.mjs). With T1 on, daily
// triage would look the row up in data/triage-cache.tsv by its unchanged text and replay the cached FAIL that put it in
// Skipped; the row keeps its audited= note, so no later pick offers it again. fail-audit apply drops the cache entry of
// every row it returns unscored, so the next triage sends the row to the model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { dailyTriage } from '../../scripts/daily-triage.mjs';
import { forget, loadCache, record } from '../../lib/triage-cache.mjs';
import { urlKey } from '../../lib/url-key.mjs';
import { args, jobUrl, makeRunner, makeTriageRoot, untriaged, verdict, sentUrls } from '../helpers/triage-harness.mjs';
import { rowsOf, runScript } from '../helpers/script-harness.mjs';

const PLAIN = (url) => `Plain posting for ${url}. Open to current students.`;

test('fail-audit apply: a WRONG row returned unscored is sent to the model by the next triage, not re-failed from the cache', async () => {
  const r = makeTriageRoot({ pending: untriaged(1) });
  try {
    const url = jobUrl(1);
    const failing = makeRunner(r, { claude: () => verdict('FAIL', url, '0.5', 'weak fit for the team'), fetch: PLAIN });
    await dailyTriage({ ...args(r), runner: failing.runner });
    assert.ok(rowsOf(r.read('data/pipeline.md'), 'Skipped').some((x) => x.url === url), 'the model FAIL put the row in Skipped');
    assert.match((await loadCache(r.data)).get(urlKey(url))?.verdict ?? '', /^TRIAGE: FAIL/, 'the FAIL is cached');

    writeFileSync(r.file('results.txt'), `AUDIT: WRONG | ${url} | 4.0/5 | a fair fit after all\n`);
    const out = runScript('fail-audit', ['apply', r.file('results.txt')], r);
    assert.equal(out.code, 0, out.stderr);
    assert.equal((await loadCache(r.data)).has(urlKey(url)), false, 'the returned row has no cache entry left');

    const second = makeRunner(r, { fetch: PLAIN });
    await dailyTriage({ ...args(r), runner: second.runner });
    assert.equal(second.calls.claude.length, 1, 'the returned row goes to the model');
    assert.ok(sentUrls(second.calls.claude[0].opts.input).has(url));
    const pend = rowsOf(r.read('data/pipeline.md'), 'Pending').find((x) => x.url === url);
    assert.ok(pend, 'scored PASS by the model, so it stays in Pending');
    assert.ok(pend.notes.get('triage'), 'and now carries triage\'s own score');
  } finally {
    r.cleanup();
  }
});

test('triage-cache forget drops only the named urls', async () => {
  const r = makeTriageRoot();
  try {
    await record(r.data, [1, 2].map((n) => ({ url: jobUrl(n), text: `t${n}`, verdict: `TRIAGE: PASS | ${jobUrl(n)} | 4.0/5 | ok`, bank: 'B' })), '2026-10-27');
    await forget(r.data, [jobUrl(1), jobUrl(9)]);
    const cache = await loadCache(r.data);
    assert.deepEqual([cache.has(urlKey(jobUrl(1))), cache.has(urlKey(jobUrl(2)))], [false, true]);
    await forget(r.data, []);
    assert.equal((await loadCache(r.data)).size, 1);
  } finally {
    r.cleanup();
  }
});

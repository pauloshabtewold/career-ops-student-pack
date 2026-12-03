// Rework phase 2 dropped lever T2: even with a T2 pass in docs/lever-verdicts.json (packRoot is a linked copy of the pack
// holding one, and the student root has the same file), dailyTriage makes one standard-tier call that scores every row
// and no cheap pre-screen call. Before phase 2 these tests covered the two-step path (M-006-S4-osdr, M-006-S24-osdr).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dailyTriage } from '../../scripts/daily-triage.mjs';
import { PINNED_OFF, leverOpts, resolve } from '../../lib/levers.mjs';
import { packFarm, soloVerdict, writeVerdicts } from '../helpers/lever-harness.mjs';
import { rowsOf, urlsOf } from '../helpers/script-harness.mjs';
import { PLUS, args, jobUrl, makeRunner, makeTriageRoot, sentUrls, untriaged, verdict } from '../helpers/triage-harness.mjs';

const T2_ON = { T2: soloVerdict('pass', 0.01), T4: soloVerdict('pass', 0.01) };
const STD = { 1: ['PASS', '4.6'], 2: ['PASS', '4.1'], 3: ['FAIL', '1.2'], 4: ['MARGINAL', '3.2'], 5: ['FAIL', '1.0'], 6: ['PASS', '1.5'] };
const modelOf = (argv) => argv[argv.indexOf('--model') + 1];
const idOf = (u) => u.split('/').pop();
const lines = (table, input) => [...sentUrls(input)].filter((u) => table[idOf(u)]).map((u) => verdict(table[idOf(u)][0], u, table[idOf(u)][1])).join('\n');
const urls = (...ns) => ns.map(jobUrl).sort();

async function withT2(fn) {
  const r = makeTriageRoot({ config: PLUS, pending: untriaged(6) });
  let farm = null;
  try {
    farm = packFarm(T2_ON);
    writeVerdicts(r.root, T2_ON);
    await fn(r, farm.dir);
  } finally {
    r.cleanup();
    farm?.cleanup();
  }
}

test('P2 T2 and T4 are pinned off: a pass verdict does not turn them on', () =>
  withT2(async (r, packRoot) => {
    assert.deepEqual([...PINNED_OFF], ['T2', 'T4']);
    const opts = leverOpts(packRoot, r.root);
    assert.equal(resolve('T2', opts).on, false);
    assert.equal(resolve('T4', opts).on, false);
  }));

test('P2 with a T2 pass verdict one standard-tier call scores every row; low scores stay in Pending (no floor)', () =>
  withT2(async (r, packRoot) => {
    const { runner, calls } = makeRunner(r, { claude: (_argv, opts) => lines(STD, opts.input) });
    await dailyTriage({ ...args(r), packRoot, runner });
    assert.equal(calls.claude.length, 1, 'one call, no pre-screen');
    assert.equal(modelOf(calls.claude[0].args), 'sonnet', 'the call runs at the standard tier');
    assert.deepEqual([...sentUrls(calls.claude[0].opts.input)].sort(), urls(1, 2, 3, 4, 5, 6));
    const pipeline = r.read('data/pipeline.md');
    const pend = rowsOf(pipeline, 'Pending');
    const score = (n) => pend.find((x) => x.url === jobUrl(n))?.notes.get('triage');
    assert.deepEqual([score(1), score(2), score(4), score(6)], ['4.6', '4.1', '3.2', '1.5']);
    assert.deepEqual(urlsOf(pipeline, 'Skipped').sort(), urls(3, 5));
  }));

// SYNTHETIC FIXTURE data only. scripts/skill-list.mjs (on request, at least 15 postings) and scripts/health-line.mjs
// (the one-line health report read from the day's digest, with usage against the cap).
//
// Run:  node --test --test-concurrency=1 tests/scripts/skill-list-health.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main as skillMain, readState, skillList } from '../../scripts/skill-list.mjs';
import { main as healthMain, writeHealth } from '../../scripts/health-line.mjs';
import { jobUrl, line, makeRoot, pipelineText } from '../helpers/script-harness.mjs';

const TODAY = '2026-12-03';
const seedQueue = (r, n) => {
  mkdirSync(join(r.data, 'jds'), { recursive: true });
  const rows = Array.from({ length: n }, (_, i) => {
    writeFileSync(join(r.data, 'jds', `jd${i}.txt`), 'Requirements:\n- Experience with Tableau\n- Experience with SQL\n');
    return line(jobUrl(i), `Company ${i}`, 'Analyst Intern', 'Remote', `triage=4.0; jd=jd${i}.txt`);
  });
  writeFileSync(join(r.data, 'pipeline.md'), pipelineText({ pending: rows }));
};

test('P1X-L on request: 14 postings make no list and keep the state; 15 make one and move it', async () => {
  const r = makeRoot();
  try {
    r.write('cv.md', '# Sam Placeholder\n\n## Skills\n\n- SQL\n');
    seedQueue(r, 14);
    const out = [];
    await skillMain(['--root', r.root, '--data-dir', r.data, '--today', TODAY], { say: (l) => out.push(l) });
    assert.match(out[0], /not made: only 14 posting/);
    assert.deepEqual(readState(r.data), {});
    seedQueue(r, 15);
    const res = await skillList({ root: r.root, dataDir: r.data, today: TODAY });
    assert.equal(res.made, true);
    assert.ok(res.lines.some((l) => /^ {2}- tableau \(weight 15/.test(l)), res.lines.join('\n'));
    assert.deepEqual(readState(r.data), { submitted_at_list: 0, last_list_date: TODAY });
    assert.equal((await skillList({ root: r.root, dataDir: r.data, today: TODAY, trigger: 'auto' })).made, false, 'auto waits for 50 submits');
  } finally {
    r.cleanup();
  }
});

test('P1X-H the health line reads the digest and the usage ledger; writeHealth appends it to the digest and run log', async () => {
  const r = makeRoot();
  try {
    mkdirSync(join(r.data, 'digest'), { recursive: true });
    const out = [];
    assert.equal(await healthMain(['--root', r.root, '--data-dir', r.data, '--today', TODAY], { say: (l) => out.push(l) }), 1, 'no digest is FAIL');
    assert.match(out[0], /^health 2026-12-03: FAIL \| no digest/);
    writeFileSync(join(r.data, 'digest', `student-${TODAY}.md`), '# Student daily run\n\n## Failures\n- none\n\n## Today\n- applied: 1\n- replies to answer: 0\n');
    const health = await writeHealth({ root: r.root, dataDir: r.data, date: TODAY });
    assert.match(health, /^health 2026-12-03: OK \| applied 1 \| replies 0 \| failed steps 0 .*\| usage 0\/180 calls \(0%\)/);
    assert.ok(readFileSync(join(r.data, 'digest', `student-${TODAY}.md`), 'utf8').endsWith(`## Health\n${health}\n`));
    assert.ok(existsSync(join(r.data, 'run-log.md')) && readFileSync(join(r.data, 'run-log.md'), 'utf8').includes(health));
  } finally {
    r.cleanup();
  }
});

// SYNTHETIC FIXTURE data only. scripts/skill-list.mjs (on request, at least 15 postings) and scripts/health-line.mjs
// (the one-line health report read from the day's digest, with usage against the cap).
//
// Run:  node --test --test-concurrency=1 tests/scripts/skill-list-health.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MISSING_TOP, QUEUE_MIN, main as skillMain, queuePostings, readState, skillList } from '../../scripts/skill-list.mjs';
import { main as healthMain, writeHealth } from '../../scripts/health-line.mjs';
import { jobUrl, line, makeRoot, pipelineText } from '../helpers/script-harness.mjs';
import { bankFile as bankPath, saveBank } from '../../lib/bank-store.mjs';
import { bankFromCv } from '../../lib/shared/bullet-bank.mjs';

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
    const state = readState(r.data);
    assert.deepEqual([state.submitted_at_list, state.last_list_date, state.counted.length], [0, TODAY, 15]);
    assert.equal((await skillList({ root: r.root, dataDir: r.data, today: TODAY, trigger: 'auto' })).made, false, 'auto waits for 50 submits');
    assert.equal((await skillList({ root: r.root, dataDir: r.data, today: TODAY })).made, false, 'the 15 postings were counted; the next list needs new ones');
  } finally {
    r.cleanup();
  }
});

test('P1X-L an ai-reword alternate never shows a skill as the user\'s own; an approved bullet does', async () => {
  const r = makeRoot();
  try {
    const cv = '# Sam Placeholder\n\n## Experience\n\n### City Office\n- Prepared weekly reports for the office.\n\n## Skills\n\n- SQL\n';
    r.write('cv.md', cv);
    const bank = bankFromCv(cv);
    const at = (kind, text) => ({ id: `b${kind}`, section: bank.bullets[0].section, entry: 'City Office', text, source: { kind, date: TODAY }, status: 'active' });
    saveBank(r.data, { ...bank, bullets: [...bank.bullets, at('ai-reword', 'Prepared weekly Tableau reports for the office.')] });
    seedQueue(r, 15);
    const res = await skillList({ root: r.root, dataDir: r.data, today: TODAY });
    const additions = res.lines.slice(res.lines.findIndex((l) => /^Resume additions/.test(l)));
    assert.ok(res.lines.some((l) => /^ {2}- tableau \(weight/.test(l)), res.lines.join('\n'));
    assert.ok(!additions.some((l) => /tableau/.test(l)), res.lines.join('\n'));
    saveBank(r.data, { ...bank, bullets: [...bank.bullets, at('ai-approved', 'Prepared weekly Tableau reports for the office.')] });
    seedQueue(r, 30);
    const approved = await skillList({ root: r.root, dataDir: r.data, today: TODAY });
    const add2 = approved.lines.slice(approved.lines.findIndex((l) => /^Resume additions/.test(l)));
    assert.ok(add2.some((l) => /tableau/.test(l)), approved.lines.join('\n'));
  } finally {
    r.cleanup();
  }
});

test('P1X-L a state from before counted keys: list 1 records every queue posting, so list 2 counts only new ones', async () => {
  const r = makeRoot();
  try {
    r.write('cv.md', '# Sam Placeholder\n\n## Skills\n\n- SQL\n');
    mkdirSync(join(r.data, 'jds'), { recursive: true });
    const old = new Date('2026-11-20T12:00:00Z');
    const jd = (i, aged) => {
      writeFileSync(join(r.data, 'jds', `jd${i}.txt`), 'Requirements:\n- Experience with Tableau\n');
      if (aged) utimesSync(join(r.data, 'jds', `jd${i}.txt`), old, old);
      return line(jobUrl(i), `Company ${i}`, 'Analyst Intern', 'Remote', `triage=4.0; jd=jd${i}.txt`);
    };
    const rows = Array.from({ length: 30 }, (_, i) => jd(i, i < 15));
    writeFileSync(join(r.data, 'pipeline.md'), pipelineText({ pending: rows }));
    writeFileSync(join(r.data, 'skill-list.json'), `${JSON.stringify({ submitted_at_list: 0, last_list_date: '2026-12-01' })}\n`);
    const first = await skillList({ root: r.root, dataDir: r.data, today: TODAY });
    assert.match(first.lines[0], /from 15 posting\(s\)/, first.lines.join('\n'));
    assert.equal(readState(r.data).counted.length, 30, 'the pre-date postings are recorded too');
    for (let i = 30; i < 45; i++) rows.push(jd(i, false));
    writeFileSync(join(r.data, 'pipeline.md'), pipelineText({ pending: rows }));
    const second = await skillList({ root: r.root, dataDir: r.data, today: TODAY });
    assert.match(second.lines[0], /from 15 posting\(s\)/, second.lines.join('\n'));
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

test('P1X-L auto: a due list short of postings prints nothing; a send logged twice counts once', async () => {
  const r = makeRoot();
  try {
    r.write('cv.md', '# Sam Placeholder\n\n## Skills\n\n- SQL\n');
    seedQueue(r, 3);
    const header = 'ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail';
    const rows = Array.from({ length: 50 }, (_, i) => `2026-12-03T10:00:00.000Z\t${TODAY}\ts\tapply.submit\t${jobUrl(100 + (i % 49))}\tCo\tb1\titem=${i}`);
    writeFileSync(join(r.data, 'action-log.tsv'), `${header}\n${rows.join('\n')}\n`);
    const res = await skillList({ root: r.root, dataDir: r.data, today: TODAY, trigger: 'auto' });
    assert.equal(res.submitted, 49, 'the repeated target counts once');
    assert.deepEqual(res.lines, []);
    rows.push(`2026-12-03T11:00:00.000Z\t${TODAY}\ts\tapply.submit\t${jobUrl(200)}\tCo\tb1\titem=50`);
    writeFileSync(join(r.data, 'action-log.tsv'), `${header}\n${rows.join('\n')}\n`);
    const due = await skillList({ root: r.root, dataDir: r.data, today: TODAY, trigger: 'auto' });
    assert.equal(due.submitted, 50);
    assert.deepEqual(due.lines, [], 'due but only 3 postings: no digest line');
    assert.equal(due.made, false);
  } finally {
    r.cleanup();
  }
});

// M-002-S17
test('M-002-S17 normal: the skill list prints the missing in postings section from missing= notes and writes nothing to cv.md or the bank', async () => {
  const r = makeRoot();
  try {
    const cv = '# Sam Placeholder\n\n## Skills\n\n- SQL\n';
    r.write('cv.md', cv);
    saveBank(r.data, bankFromCv(cv));
    const bankFile = bankPath(r.data);
    const bankBefore = readFileSync(bankFile, 'utf8');
    seedQueue(r, 15);
    const notes = (i) => (i < 9 ? 'missing=Tableau / Spark' : i < 12 ? 'missing=tableau' : `missing=Skill ${i}`);
    const pending = Array.from({ length: 15 }, (_, i) => line(jobUrl(i), `Company ${i}`, 'Analyst Intern', 'Remote', `triage=4.0; jd=jd${i}.txt; ${notes(i)}`));
    const processed = [line(jobUrl(99), 'Applied Co', 'Analyst Intern', 'Remote', 'triage=4.2; missing=Spark / Go')];
    writeFileSync(join(r.data, 'pipeline.md'), pipelineText({ pending, processed }));
    const res = await skillList({ root: r.root, dataDir: r.data, today: TODAY });
    const at = res.lines.findIndex((l) => /^Missing in postings/.test(l));
    assert.ok(at >= 0, res.lines.join('\n'));
    const section = res.lines.slice(at + 1).filter((l) => /^ {2}- /.test(l));
    assert.equal(MISSING_TOP, 10);
    assert.equal(section.length, 6, 'Tableau, Spark, Go and the three single skills fit under the top 10');
    assert.deepEqual(section.slice(0, 3), ['  - Tableau (12 postings)', '  - Spark (10 postings)', '  - Go (1 posting)']);
    assert.equal(readFileSync(join(r.root, 'cv.md'), 'utf8'), cv, 'cv.md unchanged');
    assert.equal(readFileSync(bankFile, 'utf8'), bankBefore, 'bullet bank unchanged');
  } finally {
    r.cleanup();
  }
});

// M-002-S21
test('M-002-S21 keep: a row with triage=3.5 is queued and one with triage=3.4 is not', () => {
  const r = makeRoot();
  try {
    assert.equal(QUEUE_MIN, 3.5);
    mkdirSync(join(r.data, 'jds'), { recursive: true });
    for (const n of [1, 2]) writeFileSync(join(r.data, 'jds', `jd${n}.txt`), 'Requirements:\n- SQL\n');
    writeFileSync(join(r.data, 'pipeline.md'), pipelineText({ pending: [line(jobUrl(1), 'Alpha Co', 'Analyst Intern', 'Remote', 'triage=3.5; jd=jd1.txt'), line(jobUrl(2), 'Beta Co', 'Analyst Intern', 'Remote', 'triage=3.4; jd=jd2.txt')] }));
    const queued = queuePostings(r.data);
    assert.equal(queued.length, 1);
    assert.match(queued[0].key, /jobs\/1$/);
  } finally {
    r.cleanup();
  }
});

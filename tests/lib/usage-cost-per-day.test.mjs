// SYNTHETIC FIXTURE: placeholder companies, postings and cv text only.
// M-005 digest additions: the per-day token estimate (lib/usage-cost.mjs perDayEstimate, triage-budget.mjs status
// --per-day) and the skill list the daily digest builds every 50 submitted applications. Fake upstream
// only; no model call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PER_CALL, perDayEstimate } from '../../lib/usage-cost.mjs';
import { createFakeUpstream } from '../helpers/fake-upstream.mjs';
import { PACK_ROOT, jobUrl, line, makeRoot, pipelineText, runScript } from '../helpers/script-harness.mjs';

const SUNDAY = '2026-11-22';
const MONDAY = '2026-11-23';

test('the per-day estimate adds triage, cover letters, outreach drafts with verify, questions, outcome mail and weekly lessons, labelled an estimate', () => {
  const day = perDayEstimate({ agent: 'claude', daily_target: 4, limits: { connect_per_day: 3 } });
  assert.equal(day.parts.covers, 4 * PER_CALL.cover);
  assert.equal(day.parts.outreach, 3 * PER_CALL.outreach);
  assert.equal(day.parts.questions, 2 * PER_CALL.question);
  assert.ok(PER_CALL.outreach > 4400, 'an outreach draft counts its verify call and the redraft share');
  assert.ok(day.parts.classifier > 0 && day.parts.lessons > 0, 'outcome classification and weekly lessons are in the day');
  assert.equal(day.tokens, day.parts.triage + day.parts.covers + day.parts.outreach + day.parts.questions + day.parts.classifier + day.parts.lessons);
  assert.equal(day.label, 'estimate');
  assert.equal(perDayEstimate({ agent: 'codex' }).agent, 'codex');
});

test('triage-budget.mjs status --per-day prints the per-day line labelled an estimate', () => {
  const r = makeRoot({ config: 'agent: claude\n' });
  try {
    const res = runScript('triage-budget', ['status', '--per-day'], r);
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /^Per-day tokens \(estimate\): about [\d,]+ with claude \(triage [\d,]+, cover letters [\d,]+, outreach [\d,]+, questions [\d,]+, outcome mail [\d,]+, weekly lessons [\d,]+\)$/m);
    assert.doesNotMatch(runScript('triage-budget', ['status'], r).stdout, /Per-day tokens/);
  } finally {
    r.cleanup();
  }
});

const posting = (skills) => ['Data Analyst Intern', '', 'Requirements:', ...skills.map((s) => `- Experience with ${s}`), ''].join('\n');

function runDaily(up, today) {
  const argv = [join(PACK_ROOT, 'scripts', 'daily.mjs'), '--root', up.root, '--data-dir', join(up.root, 'data'), '--today', today];
  const res = spawnSync(process.execPath, argv, { cwd: PACK_ROOT, encoding: 'utf8', timeout: 120000 });
  assert.equal(res.status, 0, res.stderr);
  return readFileSync(join(up.root, 'data', 'digest', `student-${today}.md`), 'utf8');
}

// P1X: a Sunday alone makes no list; 50 submitted applications
// with 15 or more postings ranked into the queue make one, with applied postings counted double.
test('the digest has no Sunday skill-gap section; after 50 submitted applications it carries the skill list, and every digest ends with the health line', () => {
  const up = createFakeUpstream();
  try {
    writeFileSync(join(up.root, 'config', 'student.yml'), 'timezone: America/Chicago\nautomation: scheduled-discovery\npresets: []\n');
    writeFileSync(join(up.root, 'cv.md'), '# Sam Placeholder\n\n## Skills\n\n- SQL\n- Excel\n');
    mkdirSync(join(up.root, 'data', 'jds'), { recursive: true });
    const processed = Array.from({ length: 16 }, (_, i) => {
      writeFileSync(join(up.root, 'data', 'jds', `jd${i + 1}.txt`), posting(i < 12 ? ['SQL', 'Tableau'] : ['Docker', 'SQL']));
      // The last row is below the 3.5 queue floor, so its posting does not count.
      return line(jobUrl(i + 1), `Company ${i + 1} Example`, 'Data Analyst Intern', 'Remote', `triage=${i === 15 ? '3.0' : '4.0'}; jd=jd${i + 1}.txt`).replace('- [ ]', '- [x]');
    });
    writeFileSync(join(up.root, 'data', 'pipeline.md'), pipelineText({ processed }));
    const sunday = runDaily(up, SUNDAY);
    assert.doesNotMatch(sunday, /Skill gaps|## Skill list/);
    assert.match(sunday, /\n## Health\nhealth 2026-11-22: (OK|WARN|FAIL) \| applied \d+ \|.* \| usage \d+\/180 calls/);
    const header = 'ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail';
    const submits = Array.from({ length: 50 }, (_, i) => `2026-11-2${i < 25 ? 2 : 3}T1${i % 10}:00:00.000Z\t2026-11-23\ts\tapply.submit\t${jobUrl(i < 3 ? 13 + i : 100 + i)}\tCompany\tb#${i}\t`);
    writeFileSync(join(up.root, 'data', 'action-log.tsv'), `${header}\n${submits.join('\n')}\n`);
    const monday = runDaily(up, MONDAY);
    const section = monday.slice(monday.indexOf('## Skill list'));
    assert.ok(monday.includes('## Skill list'), monday);
    assert.match(section, /^- Skill list \(50 submitted applications\): from 15 posting\(s\) ranked into the queue, 3 applied/m);
    assert.match(section, /^ {2}- tableau \(weight 12: 12 posting\(s\), 0 applied\)$/m);
    assert.match(section, /^ {2}- docker \(weight 6: 3 posting\(s\), 3 applied\)$/m, 'applied postings count double');
    assert.doesNotMatch(section.split('Things to build')[0], /- sql/, 'on the resume: not a skill to learn');
  } finally {
    rmSync(up.root, { recursive: true, force: true });
  }
});

test('an unreadable bullet bank on a skill-list day costs one line; the Today summary is still built', () => {
  const up = createFakeUpstream();
  try {
    writeFileSync(join(up.root, 'config', 'student.yml'), 'timezone: America/Chicago\nautomation: scheduled-discovery\npresets: []\n');
    writeFileSync(join(up.root, 'cv.md'), '# Sam Placeholder\n\n## Skills\n\n- SQL\n');
    writeFileSync(join(up.root, 'data', 'bullet-bank.yml'), 'bullets: [unclosed\n  : : :\n');
    const header = 'ts\tdate\tsession\taction\ttarget\tcompany\tapproval\tdetail';
    const submits = Array.from({ length: 50 }, (_, i) => `2026-11-23T10:00:00.000Z\t2026-11-23\ts\tapply.submit\t${jobUrl(100 + i)}\tCompany\tb#${i}\t`);
    writeFileSync(join(up.root, 'data', 'action-log.tsv'), `${header}\n${submits.join('\n')}\n`);
    const out = runDaily(up, MONDAY);
    assert.doesNotMatch(out, /summary not built/, out);
    assert.match(out, /^- applied: \d+$/m);
    assert.match(out, /Skill list not built \(/);
  } finally {
    rmSync(up.root, { recursive: true, force: true });
  }
});

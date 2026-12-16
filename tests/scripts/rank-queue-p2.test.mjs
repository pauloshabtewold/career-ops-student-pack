// Rework phase 2: rank-queue on the shared ranker with the default weights. No score floor, referral and warm tiers
// first, a fresh boost only from a real posted date, a ghost penalty, companies in process held, untriaged rows left
// out, and the daily count line in the text output. Fake companies only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePipeline } from '../../lib/pipeline-md.mjs';
import { rankQueue } from '../../scripts/rank-queue.mjs';
import { TODAY, jobUrl, line, makeRoot, pipelineText, runScript } from '../helpers/script-harness.mjs';
import { shiftDate } from '../helpers/budget-harness.mjs';

const CONFIG = { daily_target: 10, rank: { contacts_format: 'status-notes' } };
const row = (n, company, triage, note = '', title = `Software Engineer ${n}`) => line(jobUrl(n), company, title, 'Remote', [triage === null ? '' : `triage=${triage}`, note].filter(Boolean).join('; '));
const rank = (pending, extra = {}) => rankQueue({ doc: parsePipeline(pipelineText({ pending })), config: CONFIG, today: TODAY, ...extra });
const nums = (res) => res.picks.map((p) => Number(p.url.split('/').pop()));
const APPS = (rows) => ['| # | Date | Company | Role | Score | Status | Notes |', '|---|---|---|---|---|---|---|', ...rows].join('\n');

test('P2 no floor: a 1.5 triage row ranks; an untriaged row does not and is counted', () => {
  const res = rank([row(1, 'Alpha', '4.0'), row(2, 'Beta', '1.5'), row(3, 'Gamma', null)]);
  assert.deepEqual(nums(res), [1, 2]);
  assert.equal(res.untriaged, 1);
});

test('P2 referral and warm tiers come before a higher score', () => {
  const contacts = '# company\tnotes\nBeta\tstatus:referred\nGamma\tstatus:warm\n';
  const res = rank([row(1, 'Alpha', '4.9'), row(2, 'Beta', '3.0'), row(3, 'Gamma', '3.2')], { contactsText: contacts });
  assert.deepEqual(nums(res), [2, 3, 1]);
});

// Next plan M-002: freshness is a part of the interview likelihood instead of a boost added on top, so a real posted
// date lifts a lower fit toward the top (here past a 4.0 that has no real date, whose freshness is the undated 3).
test('P2 freshness only from a real posted date, ghost penalty from reposts', () => {
  const res = rank([row(1, 'Alpha', '4.0', `imported=${TODAY}`), row(2, 'Beta', '3.8', `posted=${shiftDate(TODAY, -2)}`), row(3, 'Gamma', '4.2', 'reposts=3')]);
  const by = (n) => res.picks.find((p) => Number(p.url.split('/').pop()) === n);
  assert.equal(by(1).score, 3.6, 'an imported date is not a real posted date, so freshness is the undated 3');
  assert.ok(by(2).likelihood > 3.8, String(by(2).likelihood));
  assert.match(by(2).why, /fresh/);
  assert.ok(by(3).likelihood < 4.2, String(by(3).likelihood));
  assert.match(by(3).why, /likely ghost/);
  assert.equal(nums(res).at(-1), 3);
});

test('P2 a company in process is held; one with an explicit cap is not', () => {
  const apps = APPS([`| 1 | ${shiftDate(TODAY, -40)} | Alpha | Data Analyst | 4.0/5 | Interview | |`, `| 2 | ${shiftDate(TODAY, -3)} | Beta | Intern | 4.0/5 | Applied | |`, `| 3 | ${shiftDate(TODAY, -60)} | Gamma | Intern | 4.0/5 | Applied | |`]);
  const res = rank([row(1, 'Alpha', '4.9'), row(2, 'Beta', '4.8'), row(3, 'Gamma', '4.0')], { applicationsText: apps });
  assert.deepEqual(nums(res), [3]);
  assert.equal(res.inProcess, 2);
  const capped = rankQueue({ doc: parsePipeline(pipelineText({ pending: [row(1, 'Alpha', '4.9')] })), config: { ...CONFIG, rank: { ...CONFIG.rank, company_caps: { Alpha: 3 } } }, today: TODAY, applicationsText: apps });
  assert.deepEqual(nums(capped), [1]);
});

test('P2 the text output ends with the applications-per-day line', () => {
  const r = makeRoot({ config: 'daily_target: 5\n' });
  try {
    r.write('data/pipeline.md', pipelineText({ pending: [row(1, 'Alpha', '4.0')] }));
    const out = runScript('rank-queue', [], r);
    assert.equal(out.code, 0, out.stderr);
    assert.match(out.stdout.trim().split('\n').at(-1), /^Top 5 a day get a full application \(applications per day: 5\)\. Ask to lower it any time/);
  } finally {
    r.cleanup();
  }
});

// 2026-12-16: a company that rejected the student in the last 90 days (a plain tracker Rejected row, not only an
// after-apply reapply date) is held at rank time too, so a row triaged before the rejection came in is not picked.
test('P2 a company that rejected the student within 90 days is held at rank time; a ghosted close or an older one is not', () => {
  const apps = APPS([`| 1 | ${shiftDate(TODAY, -10)} | Alpha | Data Analyst | 4.0/5 | Rejected | rejection email |`, `| 2 | ${shiftDate(TODAY, -10)} | Beta | Intern | 4.0/5 | Rejected | ghosted: no reply 50 days |`, `| 3 | ${shiftDate(TODAY, -120)} | Gamma | Intern | 4.0/5 | Rejected | |`]);
  const res = rank([row(1, 'Alpha', '4.9'), row(2, 'Beta', '4.8'), row(3, 'Gamma', '4.0')], { applicationsText: apps });
  assert.deepEqual(nums(res).sort(), [2, 3]);
});

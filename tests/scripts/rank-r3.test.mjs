// Round-3 ranking fixes: a bare LinkedIn connection is a small nudge, never the warm tier (only a contact who accepted
// or replied is warm); reply rates read the furthest stage a row reached from data/status-log.tsv, so an interview that
// ended in a rejection still counts as an answer, and the history part weighs the stage reached. Fake companies only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePipeline } from '../../lib/pipeline-md.mjs';
import { baseRate, replyRates } from '../../lib/reply-rates.mjs';
import { furthestStage, outcomeRows, reportLines } from '../../lib/shared/outcome-stats.mjs';
import { CONNECTION_NUDGE, rankQueue, trackerApps } from '../../scripts/rank-queue.mjs';
import { TODAY, jobUrl, line, pipelineText } from '../helpers/script-harness.mjs';

const CONFIG = { daily_target: 10, score_floor: 2.0, rank: { weights: { triage: 1 } } };
const PENDING = [
  line(jobUrl(1), 'Tailspin Data', 'Software Engineer Intern', 'Remote', 'triage=2.2'),
  line(jobUrl(2), 'Woodgrove Systems', 'Software Engineer Intern', 'Remote', 'triage=4.6'),
];
const CONNECTIONS = 'First Name,Last Name,URL,Email Address,Company,Position,Connected On\nPat,Example,,,Tailspin Data,Engineer,01 Oct 2026\n';
const rank = (extra) => rankQueue({ doc: parsePipeline(pipelineText({ pending: PENDING })), config: CONFIG, today: TODAY, ...extra }).picks;

test('r3: a bare connection does not outrank a much better fit; it nudges the row by a small amount only', () => {
  const plain = rank({});
  const linked = rank({ connectionsText: CONNECTIONS });
  assert.deepEqual(linked.map((p) => p.url), [jobUrl(2), jobUrl(1)], 'the 4.6 fit stays first');
  const at = (picks, n) => picks.find((p) => p.url === jobUrl(n)).score;
  assert.equal(CONNECTION_NUDGE, 0.2);
  assert.ok(Math.abs(at(linked, 1) - at(plain, 1) - CONNECTION_NUDGE) < 0.051, `${at(plain, 1)} -> ${at(linked, 1)}`);
  assert.equal(at(linked, 2), at(plain, 2), 'a company with no connection is unchanged');
});

test('r3: a contact who accepted or replied is warm and goes first', () => {
  for (const stage of ['accepted', 'replied']) {
    const contactsText = `date\tcompany\tname\tstage\n2026-10-01\tTailspin Data\tPat Example\t${stage}\n`;
    assert.deepEqual(rank({ contactsText }).map((p) => p.url), [jobUrl(1), jobUrl(2)], stage);
  }
});

const HEAD = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n';
const APPS = HEAD + Array.from({ length: 5 }, (_, i) => `| ${i + 1} | 2026-09-1${i} | Sample Co ${i + 1} | Data Analyst Intern | 4.0/5 | Rejected | no | none | |`).join('\n') + '\n';
// Rows 1 and 2 reached Interview before they were rejected; row 3 only got a reply.
const LOG = ['1\t2026-09-20\tApplied\tInterview\tset-status\t', '1\t2026-09-30\tInterview\tRejected\tset-status\t', '2\t2026-09-21\tApplied\tInterview\tset-status\t', '3\t2026-09-22\tApplied\tResponded\tset-status\t', ''].join('\n');

test('r3: reply rates use the furthest stage from the status log, and the history rate weighs interviews', () => {
  assert.equal(furthestStage('Rejected', ['interview', 'rejected']), 'interview');
  assert.equal(furthestStage('Rejected', []), 'applied');
  assert.equal(furthestStage('Discarded', []), null);
  const without = trackerApps(APPS);
  const withLog = trackerApps(APPS, LOG);
  assert.equal(replyRates(without).family.data, 0, 'current status only: every rejection is no reply');
  assert.equal(replyRates(withLog).family.data, 0.6, '3 of 5 reached Responded or further');
  assert.equal(replyRates(withLog, { byStage: true }).family.data, 0.5, '(2 interviews x 1 + 1 reply x 0.5) / 5');
  assert.equal(baseRate(withLog), 0.6);
});

test('r3: the outcome report names the furthest stage reached', () => {
  const tracker = Array.from({ length: 5 }, (_, i) => ({ num: String(i + 1), date: '2026-09-10', status: 'Rejected', score: '4.0/5', notes: '' }));
  const rows = outcomeRows(tracker, LOG, TODAY);
  assert.deepEqual(rows.map((r) => r.stage), ['interview', 'interview', 'responded', 'applied', 'applied']);
  const lines = reportLines(rows);
  assert.equal(lines[0], 'outcome report: 5 applied, 2 interviewed (40%)');
  assert.equal(lines[1], 'furthest stage reached: 3 answered (60%); applied 2, responded 1, assessment 0, interview 2, offer 0, hired 0');
});

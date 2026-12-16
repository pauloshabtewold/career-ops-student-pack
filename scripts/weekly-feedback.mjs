// The weekly feedback steps after a triage the student asked for in a session (daily-triage.mjs --on-request), for a
// student whose automation does not run the scheduled triage (scheduled.mjs runs the same two steps there): the
// false-drop sample (false-drop-sample.mjs) and the re-judge of the week's judgment FAILs (fail-audit.mjs weeklyJudge).
// Each is due on a Sunday, and after a missed Sunday on the next run 7 days since the last one that finished (its mark
// file in the data folder, as the liveness sweep). Both make their own capped Sonnet-tier call on the triage agent.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sweepDue } from '../lib/ingest.mjs';
import { stepErrorText } from '../lib/text.mjs';
import { falseDropSample } from './false-drop-sample.mjs';
import { weeklyJudge } from './fail-audit.mjs';

// The date of the last fail-audit judge that finished (data/.fail-audit-judge), shared with scheduled.mjs.
export const FAIL_AUDIT_MARK = '.fail-audit-judge';
// The date of the last on-request false-drop sample that finished (data/.false-drop-sample).
export const FALSE_DROP_MARK = '.false-drop-sample';

const markText = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');

/**
 * weeklyFeedback({ root, dataDir, packRoot, config, today, agentPath, falseDrop, judge }) -> { lines, failed }: runs each
 * step that is due, writes its mark when it did not fail, and returns its digest lines and { name, why } per failed step.
 */
export async function weeklyFeedback({ root, dataDir, packRoot, config, today, agentPath = null, falseDrop = falseDropSample, judge = weeklyJudge }) {
  const lines = [];
  const failed = [];
  const steps = [
    { name: 'false-drop-sample', mark: FALSE_DROP_MARK, run: falseDrop, why: (res) => res.lines[0] },
    { name: 'fail-audit', mark: FAIL_AUDIT_MARK, run: judge, why: (res) => res.lines.at(-1) },
  ];
  for (const step of steps) {
    const mark = join(dataDir, step.mark);
    if (!sweepDue(markText(mark), today)) continue;
    try {
      const res = await step.run({ root, dataDir, packRoot, config, today, deps: { agentPath } });
      lines.push(...res.lines);
      if (res.status === 'failed') failed.push({ name: step.name, why: step.why(res) });
      else writeFileSync(mark, `${today}\n`);
    } catch (err) {
      const why = `${step.name} stopped (${stepErrorText(err)})`;
      lines.push(`daily triage: ${why}`);
      failed.push({ name: step.name, why });
    }
  }
  return { lines, failed };
}

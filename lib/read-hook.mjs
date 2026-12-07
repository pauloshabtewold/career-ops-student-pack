// The PreToolUse hook of a scheduled read (lib/read-runner.mjs passes it to `claude -p --chrome` through --settings).
// Claude Code runs it before every tool call with the call on stdin; the read's policy (the supplied scripts and the one
// host) comes from CAREER_OPS_READ_POLICY. A call outside the read exits 2, Claude Code's block code, with the reason on
// stderr, so it never runs. Any error blocks too, because every other exit code lets the call run.
import { POLICY_ENV, hookDecision } from './shared/read-runner-core.mjs';

const block = (reason) => {
  process.stderr.write(`career-ops read hook: ${reason}\n`);
  process.exit(2);
};
process.on('uncaughtException', (err) => block(`hook error: ${err.message}`));

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  let event;
  try {
    event = JSON.parse(input);
  } catch {
    block('unreadable hook event');
  }
  const reason = hookDecision(process.env[POLICY_ENV], event);
  if (reason) block(reason);
  process.exit(0);
});

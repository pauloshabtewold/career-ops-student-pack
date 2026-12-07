// The PreToolUse hook of a scheduled read (lib/read-runner.mjs passes it to `claude -p --chrome` through --settings).
// Claude Code runs it before every tool call with the call on stdin; the read's policy (the supplied scripts and the one
// host) comes from CAREER_OPS_READ_POLICY. A call outside the read exits 2, Claude Code's block code, with the reason on
// stderr, so it never runs. Every other exit code lets the call run, so the error handler is installed before anything
// is loaded and the rules are imported inside a try: a missing or broken rules file blocks the call instead of failing
// open. Each call it sees is appended to the file in CAREER_OPS_READ_HOOK_LOG, which the runner checks against the run's
// tool calls; a log it cannot write blocks the call too.
const block = (reason) => {
  try {
    process.stderr.write(`career-ops read hook: ${reason}\n`);
  } finally {
    process.exit(2);
  }
};
process.on('uncaughtException', (err) => block(`hook error: ${err?.message ?? err}`));
process.on('unhandledRejection', (err) => block(`hook error: ${err?.message ?? err}`));

let core;
let fs;
try {
  core = await import('./shared/read-runner-core.mjs');
  fs = await import('node:fs');
} catch (err) {
  block(`hook could not load its rules: ${err?.message ?? err}`);
}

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
  const reason = core.hookDecision(process.env[core.POLICY_ENV], event);
  const logFile = process.env[core.HOOK_LOG_ENV];
  if (logFile) {
    try {
      fs.appendFileSync(logFile, core.hookLogLine(event?.tool_name, reason));
    } catch {
      block('hook log not writable');
    }
  }
  if (reason) block(reason);
  process.exit(0);
});

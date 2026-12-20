# Your browser

The pack applies, reads Gmail and reads LinkedIn in your own everyday Chrome, through the Claude in Chrome extension. There
is no separate automation Chrome and no second profile.

## Set it up once

1. Install Claude in Chrome in your everyday Chrome and sign in to the same Claude account you use for Claude Code (a Pro,
   Max, Team or Enterprise login).
2. Start Claude Code with `claude --chrome`. On Codex, the Codex app's Chrome plugin is the counterpart; it is not
   verified with the pack yet.
3. Stay signed in to LinkedIn, Gmail and Handshake in that Chrome. The pack never types a password, never creates an
   account and never solves a CAPTCHA or "verify you are human" check. When one appears, the session stops and hands it
   to you.
4. Keep the extension in its normal approve mode. Never choose Skip all approvals.

Then tell setup the extension is ready: `node student/scripts/setup-flow.mjs --browser-ready`.

## Run the browser work

Say "run my browser queue" in a Claude Code or Codex session with Chrome. The session runs
`node student/scripts/browser-queue.mjs list` and works the list in order (`modes/run.md`, `modes/browser-queue.md`):
the LinkedIn guard, reply reads, approved applications ready to fill, approved sends, forms to read, then the reads the
schedule skipped. You click Submit yourself, or say "submit it" after you checked the read-back table.

## Scheduled reads

The schedule can also read (never fill, submit or send) through Claude in Chrome while you are away. It stays off until
you turn it on:

1. Keep Chrome open with the extension signed in.
2. Allow `127.0.0.1` in the extension once, then run `node student/tools/read-probe.mjs`. It reads four local mock pages
   and records the result in `data/read-probe.json`; the gate opens only on a pass. `--task form` and `--task gmail` add
   the form and Gmail reads; each opens only after its own probe passes. After an update that changes how pages are read,
   the old passes no longer count and scheduled reads stay off until you run the probe, and each task, again.
3. Set `chrome_in_schedule: "yes"` in `config/student.yml`.

A scheduled read skips (with one log line and an entry the browser queue lists) at a site-permission prompt, a sign-in
page, a CAPTCHA, a timeout, a disconnected extension or a page part the extension's filter withheld. The reason
`permission-check` means Claude Code's own safety check gave no answer for a call, so the read stopped there. One
preflight runs per scheduled run, so a closed Chrome costs one check, not one per read.

Scheduled reads do not run on Windows. There the runner skips every read as not-connected ("scheduled reads do not run
on Windows") and the browser queue lists it for your next session, so do the reads in a live session instead.

On a shared or small computer a browser slot command can run before a headless PDF render (`browser.slot_cmd` in
config/student.yml, or the `BROWSER_SLOT_CMD` variable). Any non-zero exit from it means wait.

## Why it is built this way

- Scheduled runs only read. Five layers hold that: the run gets no built-in tools, only the extension's tools are
  allowed, the extension's write tools (form input, file upload, clicks) are denied by name, and a PreToolUse hook
  (`lib/read-hook.mjs`) blocks, before it runs, any call outside the read set: a script the run was not given, a write
  tool, or an address on another site. A stream audit then checks the run's output again and discards the answer of a
  run that tried any of these.
- The read gate needs a pass record that only `tools/read-probe.mjs` writes, per task, so turning `chrome_in_schedule` on
  before the check opens nothing.
- In a scheduled run the read runner checks the gate itself and refuses with the gate closed, so a script that forgot
  the check still cannot start a browser.
- The extension's JavaScript tool returns at most 1000 characters and does not wait for slow scripts. So a page script hands
  its result out in numbered parts, and the runner puts them together and names a part that is missing or was withheld.
  Scripts send a page's host and path, never its query string.
- One read stops at 1.2 million tokens or at what is left of the day's usage cap, whichever is lower. A long email thread
  that does not finish is skipped by name and listed in the browser queue; the other threads are still read.
- The browser queue only lists and orders work. It never clicks, fills, submits or sends.
- A LinkedIn read from a session spends its budget before the page opens, so a read that fails still counts.
- LinkedIn's terms forbid automating its site with extensions. That is why the LinkedIn guard limits and the one-time risk
  acknowledgement stay, and why LinkedIn reads are few and slow.

Next: set up Claude in Chrome in your own Chrome
Type: I set up the browser extension
Why: every apply, Gmail read and LinkedIn read runs there, so the sign-ins happen once in the Chrome you already use.
You can always ask me for more. Just ask and approve.

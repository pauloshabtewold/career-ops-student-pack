// Test helper: a bin folder whose `claude` (and claude.cmd) is a fake agent for e2e cycles. It reads the prompt on stdin
// and answers in claude -p JSON form: the per-job tailoring prompt gets {"bullets"} echoing every '[<id>] <text>' line
// unchanged, the fresh-context review prompt gets 'VERDICT: CLEAN', and every other prompt gets the fixed `text`.
// No network, no model. Fake data only.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const AGENT = (text) => `import { readFileSync } from 'node:fs';
let prompt = '';
try { prompt = readFileSync(0, 'utf8'); } catch {}
const bullets = prompt.split('\\n').map((l) => /^\\s*(?:[-*]\\s+)?\\[([A-Za-z0-9_-]+)\\]\\s+(.+?)\\s*$/.exec(l)).filter(Boolean).map((m) => ({ id: m[1], text: m[2] }));
const result = prompt.includes('Tailor these resume bullets') ? JSON.stringify({ bullets })
  : prompt.includes('fresh-context reviewer') ? 'VERDICT: CLEAN'
  : ${JSON.stringify(text)};
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, usage: { input_tokens: 1, output_tokens: 1 } }));
`;

export function fakeAgentBin(dir, text) {
  const bin = join(dir, 'fake-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'fake-agent.mjs'), AGENT(text));
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec node "$(dirname "$0")/fake-agent.mjs" "$@"\n');
  chmodSync(join(bin, 'claude'), 0o755);
  writeFileSync(join(bin, 'claude.cmd'), '@echo off\r\nnode "%~dp0fake-agent.mjs" %*\r\n');
  return bin;
}

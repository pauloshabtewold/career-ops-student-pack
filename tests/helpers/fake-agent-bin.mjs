// Test helper: a bin folder whose `claude` (and claude.cmd) is a fake agent for e2e cycles. It reads the prompt on stdin
// and answers in claude -p JSON form: the per-job tailoring prompt gets {"bullets"} echoing every '[<id>] <text>' line
// unchanged (plus a "letter" of the asked paragraph count, naming the role and company, around `text`, when the same call asks for a LETTER, since phase 3 folds the letter into the
// tailoring call), the triage prompt gets one REQS line per posting (a requirement met by the first '[<id>]' bank
// bullet), the fresh-context review prompt gets 'VERDICT: CLEAN', and every other prompt gets the fixed `text`.
// No network, no model. Fake data only.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';

const AGENT = (text) => `import { readFileSync } from 'node:fs';
let prompt = '';
try { prompt = readFileSync(0, 'utf8'); } catch {}
const bullets = prompt.split('\\n').map((l) => /^\\s*(?:[-*]\\s+)?\\[([A-Za-z0-9_-]+)\\]\\s+(.+?)\\s*$/.exec(l)).filter(Boolean).map((m) => ({ id: m[1], text: m[2] }));
const ask = /^LETTER: .*? for the (.+?) role at (.+?): exactly (\\d+) paragraphs/m.exec(prompt);
const hook = ask ? \`I am applying for the \${ask[1]} role at \${ask[2]}.\` : '';
const paras = !ask ? [] : ask[3] === '2' ? [\`\${hook} \${${JSON.stringify(text)}}\`, 'Thank you for reading.'] : [hook, ${JSON.stringify(text)}, 'Thank you for reading.'];
const letter = ask ? { letter: paras } : {};
const triageUrls = prompt.includes('REQS: <url> |') ? [...prompt.matchAll(/^### (\\S+)$/gm)].map((m) => m[1]) : [];
const reqs = (url) => \`REQS: \${url} | \${JSON.stringify({ verdict: 'PASS', reqs: [bullets[0] ? { text: 'Python', required: true, status: 'met', bullet: bullets[0].id } : { text: 'Python', required: true, status: 'missing' }], reason: 'fits the role', pay: null })}\`;
const result = prompt.includes('Tailor these resume bullets') ? JSON.stringify({ bullets, ...letter })
  : triageUrls.length ? triageUrls.map(reqs).join('\\n')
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

// PATH with the fake bin first, node next, and no folder that holds a real claude, so a test never reaches a real model.
export function fakeAgentPath(bin, env = process.env) {
  const hasClaude = (d) => ['claude', 'claude.cmd', 'claude.exe'].some((n) => existsSync(join(d, n)));
  const rest = String(env.PATH ?? env.Path ?? '').split(delimiter).filter((d) => d && !hasClaude(d));
  return [bin, dirname(process.execPath), ...rest].join(delimiter);
}

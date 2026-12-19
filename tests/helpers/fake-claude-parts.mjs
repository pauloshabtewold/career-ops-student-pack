// A stand-in `claude` for the chunked reads of lib/read-runner.mjs, and a temp student folder for them. Fake data only.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preflightEnv } from '../../lib/read-runner.mjs';
import { NONCE } from './page-parts.mjs';

// The stand-in is a POSIX script, and scheduled reads do not run on Windows.
export const posixOnly = { skip: process.platform === 'win32' && 'scheduled reads do not run on Windows' };

export function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'read-parts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  return root;
}
export const pathsOf = (root) => ({ root, dataDir: join(root, 'data'), packRoot: root });

// A stand-in claude for one page or Gmail read, driven by FAKE_PLAN:
// - page: the answers of the page script, in order; gmail: { list: answers, threads: [{ id, answers }] };
// - footer: the tab address the Tab Context footer names (default: where the fake last navigated), or null for none;
// - perTurn: cache-read tokens each assistant message reports; spin: keep running PENDING until stopped.
// A page answer { error } is a javascript_tool result with is_error set and that text, sent with the short form.
// Every prompt is appended to FAKE_PROMPTS, and every call gets the hook log line the runner checks.
const FAKE = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
let prompt = '';
process.stdin.on('data', (d) => { prompt += d; });
process.stdin.on('end', () => {
  const plan = JSON.parse(process.env.FAKE_PLAN);
  fs.appendFileSync(process.env.FAKE_PROMPTS, prompt + '\n=====\n');
  const P = 'mcp__claude-in-chrome__';
  const out = (e) => process.stdout.write(JSON.stringify(e) + '\n');
  let n = 0;
  let tab = 'about:blank';
  const footer = () => (plan.footer === null ? '' : '\n\nTab Context:\n- Executed on tabId: 7\n- Available tabs:\n  • tabId 7: "Page (x) {y}" ("' + (plan.footer || tab) + '")');
  const use = (name, input, text = 'ok') => {
    fs.appendFileSync(process.env.CAREER_OPS_READ_HOOK_LOG, JSON.stringify({ tool: name, verdict: 'allow' }) + '\n');
    const id = 'toolu_' + (++n);
    out({ type: 'assistant', message: { id: 'msg_' + n, content: [{ type: 'tool_use', id, name, input }], usage: { input_tokens: 10, cache_read_input_tokens: plan.perTurn || 0, output_tokens: 5 } } });
    if (name === P + 'navigate') tab = input.url;
    if (text && typeof text === 'object') {
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: [{ type: 'text', text: text.error }] }] } });
      return;
    }
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }, ...(name === P + 'javascript_tool' && footer() ? [{ type: 'text', text: footer() }] : [])] }] } });
  };
  out({ type: 'system', subtype: 'init', tools: [P + 'navigate', P + 'javascript_tool'] });
  const fences = [...prompt.matchAll(/\x60\x60\x60js\n([\s\S]*?)\n\x60\x60\x60/g)].map((m) => m[1]);
  const url = /load (\S+) in it/.exec(prompt)[1];
  use(P + 'tabs_create_mcp', {});
  use(P + 'navigate', { url, tabId: 7 });
  const run = (script, a) => use(P + 'javascript_tool', { action: 'javascript_exec', text: script, tabId: 7 }, a);
  if (plan.spin) {
    setInterval(() => run(fences[0], '{"pending":true}'), 5);
    return;
  }
  if (plan.gmail) {
    for (const a of plan.gmail.list) run(fences[0], a);
    const origin = new URL(url).origin;
    for (const t of plan.gmail.threads) {
      use(P + 'navigate', { url: origin + '/mail/u/0/#all/' + t.id, tabId: 7 });
      for (const a of t.answers) run(fences[1], a);
    }
  } else for (const a of plan.page) run(a === 'SHORT' || (a && typeof a === 'object') ? fences[1] ?? fences[0] : fences[0], a === 'SHORT' ? '{"done":true}' : a);
  out({ type: 'assistant', message: { id: 'msg_answer', content: [{ type: 'text', text: plan.answer || '{"status":"ok"}' }] } });
  out({ type: 'result', result: plan.answer || '{"status":"ok"}', usage: { input_tokens: 10, cache_read_input_tokens: (plan.perTurn || 0) * n, output_tokens: 5 } });
});
`;

export function fakeClaude(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-claude-parts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agentPath = join(dir, 'claude');
  writeFileSync(agentPath, FAKE);
  chmodSync(agentPath, 0o755);
  const prompts = join(dir, 'prompts');
  writeFileSync(prompts, '');
  return {
    deps: (plan, extra = {}) => ({ agentPath, graceMs: 200, nonce: NONCE, env: { ...process.env, CAREER_OPS_SCHEDULED: '', ...preflightEnv({ ok: true }), FAKE_PLAN: JSON.stringify(plan), FAKE_PROMPTS: prompts }, ...extra }),
    prompts: () => readFileSync(prompts, 'utf8').split('\n=====\n').filter(Boolean),
  };
}

// A stand-in `claude` for the read runner tests: a node script that reads the prompt on stdin and prints recorded
// stream-json lines for the scenario in FAKE_CLAUDE_SCENARIO, appending one line per spawn to FAKE_CLAUDE_COUNT.
// Scenario keys: preflight 'ok' | 'none' (no extension tools) | 'hang'; page { capture, status, hang, extra, script };
// gmail { list, threads, status, extra }. A page capture's url defaults to the address the prompt asked for, and the
// scripts are taken from the prompt's fences, so an honest run passes the audit unless the scenario says otherwise.
// Like Claude Code, it runs each PreToolUse hook command from --settings before a tool call, with the call on stdin; an
// exit 2 blocks the call. FAKE_CLAUDE_CALLS gets 'ran <tool>' or 'blocked <tool>' per call and 'path <PATH>' per spawn.
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const scenario = JSON.parse(fs.readFileSync(process.env.FAKE_CLAUDE_SCENARIO, 'utf8'));
let prompt = '';
process.stdin.on('data', (d) => { prompt += d; });
process.stdin.on('end', () => {
  fs.appendFileSync(process.env.FAKE_CLAUDE_COUNT, (prompt.includes('tabs_context_mcp exactly once') ? 'preflight' : 'read') + '\n');
  const P = 'mcp__claude-in-chrome__';
  const out = (e) => process.stdout.write(JSON.stringify(e) + '\n');
  const tools = scenario.preflight === 'none' ? ['mcp__other__x'] : [P + 'navigate', P + 'javascript_tool', P + 'tabs_context_mcp'];
  const log = (line) => fs.appendFileSync(process.env.FAKE_CLAUDE_CALLS, line + '\n');
  log('path ' + process.env.PATH);
  const at = process.argv.indexOf('--settings');
  const settings = at > 0 ? JSON.parse(process.argv[at + 1]) : {};
  const hooks = ((settings.hooks || {}).PreToolUse || []).flatMap((h) => h.hooks || []);
  const use = (name, input) => {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
    const event = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: name, tool_input: input });
    const blocked = hooks.some((h) => spawnSync('/bin/sh', ['-c', h.command], { input: event, env: process.env }).status === 2);
    log((blocked ? 'blocked ' : 'ran ') + name);
  };
  const result = (obj) => out({ type: 'result', result: JSON.stringify(obj), usage: { input_tokens: 10, output_tokens: 5 } });
  const hang = () => setInterval(() => {}, 1000);
  out({ type: 'system', subtype: 'init', tools });
  if (prompt.includes('tabs_context_mcp exactly once')) {
    if (scenario.preflight === 'hang') return hang();
    if (scenario.preflight !== 'none') use(P + 'tabs_context_mcp', {});
    return result({ status: scenario.preflight === 'none' ? 'error' : 'ok' });
  }
  const fences = [...prompt.matchAll(/\x60\x60\x60js\n([\s\S]*?)\n\x60\x60\x60/g)].map((m) => m[1]);
  const url = (/load (\S+) in it/.exec(prompt) || [])[1];
  if (prompt.includes('Gmail')) {
    const g = scenario.gmail || {};
    if (g.hang) return hang();
    use(P + 'tabs_create_mcp', {});
    use(P + 'navigate', { url });
    use(P + 'javascript_tool', { text: g.script || fences[0] });
    if (g.extra) use(g.extra.name, g.extra.input);
    const origin = new URL(url).origin;
    for (const t of g.threads || []) {
      use(P + 'navigate', { url: origin + '/mail/u/0/#all/' + (t.threadId || 'x') });
      use(P + 'javascript_tool', { text: fences[1] });
    }
    if (g.status && g.status !== 'ok') return result({ status: g.status });
    return result({ status: 'ok', list: JSON.stringify(g.list), threads: (g.threads || []).map((t) => JSON.stringify({ url: t.url || origin + '/mail/u/0/#all/' + t.threadId, ...t })) });
  }
  const p = scenario.page || {};
  if (p.hang) return hang();
  use(P + 'tabs_create_mcp', {});
  use(P + 'navigate', { url });
  use(P + 'javascript_tool', { text: p.script || fences[0] });
  if (p.extra) use(p.extra.name, p.extra.input);
  if (p.status && p.status !== 'ok') return result({ status: p.status });
  if (p.fields) return result({ status: 'ok', fields: JSON.stringify(p.fields) });
  const capture = { url, title: '', text: '', links: [], ...(p.capture || {}) };
  if (!capture.url) capture.url = url;
  return result({ status: 'ok', capture: JSON.stringify(capture) });
});
`;

// { agentPath, env(scenario), spawns() }: a temp dir holding the stand-in and its spawn counter.
export function fakeClaude() {
  const dir = mkdtempSync(join(tmpdir(), 'fake-claude-chrome-'));
  const agentPath = join(dir, 'claude');
  writeFileSync(agentPath, SCRIPT);
  chmodSync(agentPath, 0o755);
  const countFile = join(dir, 'count');
  writeFileSync(countFile, '');
  const callsFile = join(dir, 'calls');
  writeFileSync(callsFile, '');
  const scenarioFile = join(dir, 'scenario.json');
  return {
    dir,
    agentPath,
    env(scenario, extra = {}) {
      writeFileSync(scenarioFile, JSON.stringify(scenario));
      return { ...process.env, CAREER_OPS_SCHEDULED: '', CAREER_OPS_PREFLIGHT: '', ...extra, FAKE_CLAUDE_SCENARIO: scenarioFile, FAKE_CLAUDE_COUNT: countFile, FAKE_CLAUDE_CALLS: callsFile };
    },
    // One entry per spawn: 'preflight' or 'read'.
    spawns() {
      return readFileSync(countFile, 'utf8').split('\n').filter(Boolean);
    },
    // One entry per tool call ('ran <tool>' or 'blocked <tool>') and per spawn ('path <PATH>').
    calls() {
      return readFileSync(callsFile, 'utf8').split('\n').filter(Boolean);
    },
  };
}

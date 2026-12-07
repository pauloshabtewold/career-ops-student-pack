#!/usr/bin/env node
// Checks the scheduled read runner on this machine against mock pages on 127.0.0.1, and records the result in
// data/read-probe.json. The scheduled read gate opens only on a pass record this probe wrote (readGateOpen in
// lib/shared/read-runner-core.mjs), so chrome_in_schedule yes alone never starts a scheduled read nobody has checked.
// The preflight every probe starts with makes one deliberate unsupplied javascript_tool call that must come back blocked,
// so a pass also proves the read hook runs and blocks on this machine under the runner's isolation flags.
// The default run reads three pages: an ordinary page (must come back with its marker and three links), a sign-in page
// (must be skipped as sign-in) and a CAPTCHA page (must be skipped as captcha). --task form and --task gmail each add
// their own entry under tasks and leave the page result as it is: form reads need the session-fill thread's in-page
// form read script, and Gmail reads need both mock Gmail pages and one live read of the student's own Gmail, because a
// mock page cannot prove the real one. The probe writes no config: the student sets chrome_in_schedule themselves.
// Usage: read-probe.mjs [--task form|gmail] [--root R] [--data-dir D]
// Exit 0 pass, 1 fail, 2 usage, 3 refused inside a scheduled run (scheduled code never writes a probe record).
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { PROBE_FILE, formReadScript, preflight, readForm, readGmail, readPage, readProbeRecord } from '../lib/read-runner.mjs';
import { GMAIL_SELECTORS, SAFE_ID } from '../lib/shared/page-capture.mjs';

export const TASKS = Object.freeze(['form', 'gmail']);
export const LIVE_GMAIL_QUERY = 'in:inbox newer_than:7d';
export const PERMISSION_HINT = 'allow 127.0.0.1 in Claude in Chrome once, then run read-probe again';
const MOCK_MESSAGE_IDS = Object.freeze(['probemsg1', 'probemsg2']);
const MOCK_THREAD_ID = 'probethread1';

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

// Gmail-shaped pages on one path: Gmail routes by the address fragment, which never reaches the server, so the page
// draws the list or the conversation from location.hash with the same attributes and classes GMAIL_SELECTORS reads.
function gmailMockPage() {
  const S = GMAIL_SELECTORS;
  const list = `<div role="main"><table><tr class="zA"><td class="yW"><span email="alerts@example.com">Alerts</span></td><td><span class="bog">Probe subject</span></td><td class="xW"><span title="Dec 7">Dec 7</span></td><td><span ${S.threadIdAttrs[0]}="${MOCK_THREAD_ID}"></span></td></tr></table></div>`;
  const message = (id) => `<div ${S.messageIdAttrs[0]}="${id}"><span class="gD" email="alerts@example.com">Alerts</span><span class="g3" title="Dec 7">Dec 7</span><div class="a3s">Probe message ${id} <a href="https://example.com/${id}?refId=probe">job</a></div></div>`;
  const thread = `<div role="main"><h2 ${S.threadIdAttrs[0]}="${MOCK_THREAD_ID}">Probe subject</h2>${MOCK_MESSAGE_IDS.map(message).join('')}</div>`;
  const script = `<script>const L=${JSON.stringify(list)};const T=${JSON.stringify(thread)};const draw=()=>{document.body.innerHTML=location.hash.startsWith('#all/')?T:L;};window.addEventListener('hashchange',draw);draw();</script>`;
  return page('Gmail probe', script);
}

// The mock pages for one probe run. The ok page's marker is random so a cached or invented answer cannot pass. Its links
// carry a query string, as real LinkedIn and Gmail links do, so a pass proves such links come back through the capture.
export const PROBE_LINK_QUERY = '?refId=probe';
export function mockPages(marker) {
  const links = [1, 2, 3].map((n) => `<a href="https://example.com/probe-${n}${PROBE_LINK_QUERY}">probe link ${n}</a>`).join(' ');
  return {
    '/ok': page('career-ops read probe', `<h1>career-ops read probe</h1><p>${marker}</p><p>${links}</p>`),
    '/signin': page('Sign in', '<h1>Sign in to continue</h1><form><label>Email <input type="email" name="email"></label><label>Password <input type="password" name="password"></label><button>Sign in</button></form>'),
    '/captcha': page('Security check', '<h1>Verify you are human</h1><p>Complete the CAPTCHA below to continue.</p>'),
    '/form': page('Probe application form', '<form><label>First name <input name="first_name"></label><label>Last name <input name="last_name"></label><label>Email <input name="email" type="email"></label><label>Country <select name="country"><option>United States</option></select></label><label><input type="checkbox" name="consent"> I agree</label></form>'),
    '/mail/u/0/': gmailMockPage(),
  };
}
export const FORM_CONTROLS = Object.freeze(['first_name', 'last_name', 'email', 'country', 'consent']);

// Serves the mock pages on 127.0.0.1 only (never another interface) on a free port; resolves { origin, close }.
export function startMockServer(pages) {
  const server = createServer((req, res) => {
    const body = pages[new URL(req.url, 'http://127.0.0.1').pathname];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body ?? 'not found');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { address, port } = server.address();
      resolve({ address, origin: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

const atomicJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
};

const defaultRunner = { preflight, readPage, readForm, readGmail };

// The three page cases; each is { ok, reason }.
async function pageCases({ paths, origin, marker, runner, say, today }) {
  const read = (id, path) => runner.readPage({ paths, id, kind: 'read', step: 'read-probe', url: `${origin}${path}`, say, today });
  const ok = await read('probe-ok', '/ok');
  const links = (ok.output ?? '').split('\n').filter((l) => /^\[\d+\] .*https:\/\/example\.com\/probe-\d\?refId=probe$/.test(l)).length;
  const signin = await read('probe-signin', '/signin');
  const captcha = await read('probe-captcha', '/captcha');
  return {
    ok: { pass: ok.ok === true && (ok.output ?? '').includes(marker) && links === 3, reason: ok.ok ? (links === 3 ? '' : 'marker or links missing') : ok.reason },
    signin: { pass: signin.ok === false && signin.reason === 'sign-in', reason: signin.ok ? 'read as ok' : signin.reason },
    captcha: { pass: captcha.ok === false && captcha.reason === 'captcha', reason: captcha.ok ? 'read as ok' : captcha.reason },
  };
}

async function formTask({ paths, origin, runner, script, say, today }) {
  if (!script) return { result: 'fail', reason: 'form read script not available', failed: ['form'] };
  const res = await runner.readForm({ paths, id: 'probe-form', step: 'read-probe', url: `${origin}/form`, script, say, today });
  const text = JSON.stringify(res.fields ?? {});
  const pass = res.ok === true && FORM_CONTROLS.every((name) => text.includes(name));
  return { result: pass ? 'pass' : 'fail', failed: pass ? [] : ['form'], ...(pass ? {} : { reason: res.ok ? 'not every control was named' : res.reason }) };
}

async function gmailTask({ paths, origin, runner, say, today }) {
  const mock = await runner.readGmail({ paths, id: 'probe-gmail', step: 'read-probe', query: 'probe', cap: 1, hostOverride: origin, say, today });
  const ids = (mock.messages ?? []).map((m) => m.id).sort();
  const mockPass = mock.ok === true && JSON.stringify(ids) === JSON.stringify([...MOCK_MESSAGE_IDS].sort());
  const live = await runner.readGmail({ paths, id: 'probe-gmail-live', step: 'read-probe', query: LIVE_GMAIL_QUERY, cap: 1, say, today });
  const livePass = live.ok === true && live.listFound === true && (live.messages ?? []).every((m) => SAFE_ID.test(m.id));
  const failed = [...(mockPass ? [] : ['gmail-mock']), ...(livePass ? [] : ['gmail-live'])];
  return { result: failed.length ? 'fail' : 'pass', failed, ...(failed.length ? { reason: [mock.ok ? '' : mock.reason, live.ok ? '' : live.reason].filter(Boolean).join(', ') || 'unexpected messages' } : {}) };
}

// Returns the exit code. deps.runner replaces the runner functions; deps.formScript the form read script.
export async function readProbe({ paths, task = null, say = console.log, deps = {}, env = process.env, today = new Date().toISOString().slice(0, 10) }) {
  if (env.CAREER_OPS_SCHEDULED === '1') {
    say('read-probe: refused inside a scheduled run; run it yourself from a terminal or a session');
    return 3;
  }
  const runner = { ...defaultRunner, ...(deps.runner ?? {}) };
  const file = join(paths.dataDir, PROBE_FILE);
  const existing = readProbeRecord(paths);
  if (task && existing?.result !== 'pass') {
    say('read-probe: run read-probe without --task first');
    return 1;
  }
  const marker = `career-ops-probe-ok-${randomBytes(6).toString('hex')}`;
  const server = await (deps.startServer ?? startMockServer)(mockPages(marker));
  try {
    const pre = await runner.preflight({ paths, say, today });
    if (task) {
      const entry = !pre.ok
        ? { result: 'fail', failed: [task], reason: pre.reason }
        : task === 'form'
          ? await formTask({ paths, origin: server.origin, runner, script: deps.formScript !== undefined ? deps.formScript : await formReadScript(), say, today })
          : await gmailTask({ paths, origin: server.origin, runner, say, today });
      atomicJson(file, { ...existing, tasks: { ...(existing.tasks ?? {}), [task]: { result: entry.result, date: today, failed: entry.failed, ...(entry.reason ? { reason: entry.reason } : {}) } } });
      say(entry.result === 'pass' ? `read-probe ${task}: pass` : `read-probe ${task}: fail (${entry.reason ?? entry.failed.join(', ')})`);
      return entry.result === 'pass' ? 0 : 1;
    }
    const cases = pre.ok
      ? await pageCases({ paths, origin: server.origin, marker, runner, say, today })
      : Object.fromEntries(['ok', 'signin', 'captcha'].map((k) => [k, { pass: false, reason: pre.reason }]));
    const failed = Object.keys(cases).filter((k) => !cases[k].pass);
    for (const [name, c] of Object.entries(cases)) say(`read-probe ${name}: ${c.pass ? 'pass' : `fail (${c.reason || 'unexpected'})`}`);
    const result = failed.length ? 'fail' : 'pass';
    atomicJson(file, { result, date: today, cases: Object.fromEntries(Object.entries(cases).map(([k, c]) => [k, c.pass ? 'pass' : 'fail'])), failed, ...(existing?.tasks ? { tasks: existing.tasks } : {}) });
    say(result === 'pass' ? 'read-probe: pass' : `read-probe: fail (${failed.join(', ')})`);
    if (Object.values(cases).some((c) => c.reason === 'permission-prompt')) say(PERMISSION_HINT);
    return result === 'pass' ? 0 : 1;
  } finally {
    await server.close();
  }
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, flags } = parseArgs(argv, { flags: { task: 'string' } });
  if (command !== null) throw new UsageError('usage: read-probe.mjs [--task form|gmail] [--root R] [--data-dir D]');
  if (flags.task !== undefined && !TASKS.includes(flags.task)) throw new UsageError(`--task must be one of: ${TASKS.join(', ')}`);
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  return readProbe({ paths, task: flags.task ?? null, say: deps.out ?? console.log, deps, ...(flags.today ? { today: flags.today } : {}) });
}

if (isMain(import.meta.url)) await runCli(() => main());

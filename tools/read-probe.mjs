#!/usr/bin/env node
// Checks the scheduled read runner on this machine against mock pages on 127.0.0.1, and records the result in
// data/read-probe.json. The scheduled read gate opens only on a pass record this probe wrote (readGateOpen in
// lib/shared/read-runner-core.mjs), so chrome_in_schedule yes alone never starts a scheduled read nobody has checked.
// The preflight every probe starts with makes one deliberate unsupplied javascript_tool call that must come back blocked,
// so a pass also proves the read hook runs and blocks on this machine under the runner's isolation flags.
// The default run reads four pages: an ordinary page (must come back with its marker and three links), a sign-in page
// (must be skipped as sign-in), a CAPTCHA page (must be skipped as captcha), and a job list that adds cards as it
// scrolls, read with the LinkedIn job-search script (must come back with more cards than it first showed and several KB
// of output, which only that chunked script's parts, all of them, put back together give). --task form and --task gmail each add
// their own entry under tasks and leave the page result as it is: form reads need the session-fill thread's in-page
// form read script, and Gmail reads need both mock Gmail pages and one live read of the student's own Gmail, because a
// mock page cannot prove the real one. The probe writes no config: the student sets chrome_in_schedule themselves.
// Every record and task entry carries the sha256 of the capture scripts it ran (lib/read-runner.mjs READ_SCRIPTS_HASH);
// after a change to those scripts the old pass reads back as stale and the gate stays shut until the probe runs again.
// Usage: read-probe.mjs [--task form|gmail] [--root R] [--data-dir D]
// Exit 0 pass, 1 fail, 2 usage, 3 refused inside a scheduled run (scheduled code never writes a probe record).
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { PROBE_FILE, READ_SCRIPTS_HASH, formReadScript, preflight, readForm, readGmail, readPage, readProbeRecord } from '../lib/read-runner.mjs';
import { GMAIL_SELECTORS, LINKEDIN_JOBS_CAPTURE_SCRIPT, SAFE_ID } from '../lib/shared/page-capture.mjs';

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

// The mock pages for one probe run. The ok page's marker is random so a cached or invented answer cannot pass.
// Its links carry a query string, as real LinkedIn and Gmail links do, so a pass proves such links come back through the
// capture as host and path, with the query left out (page-capture.mjs QUERY_FREE).
export const PROBE_LINK_QUERY = '?refId=probe';
// The job list shows JOBS_FIRST cards and adds JOBS_STEP more on each scroll, up to JOBS_ALL: the shape of a LinkedIn
// result list, which renders its cards as it scrolls. Each card is an li with a title link, a company link and location,
// age and Easy Apply lines, so the whole capture runs to several KB and comes back in many parts.
export const JOBS_FIRST = 5;
const JOBS_STEP = 5;
const JOBS_ALL = 15;
// The least output the jobs case accepts: more than JOBS_MIN_OUTPUT characters takes several 1000-character results.
export const JOBS_MIN_OUTPUT = 3000;
// The jobs page is loaded with the query a LinkedIn job search carries, and its links carry tracking queries, as on
// the real page: a part that holds the page's query is withheld by Claude in Chrome's output filter, which a page with no
// query never shows. The server routes by path, so the query changes nothing on the page.
export const JOBS_QUERY = '?keywords=probe%20software%20engineer%20intern&location=Probe%20City&f_E=1&f_TPR=r86400&sortBy=DD&skipRedirect=true';
function jobsMockPage() {
  const card = "'<li style=\"height:300px\"><a href=\"https://example.com/jobs/view/'+(4100000000+n)+'/?refId=probe&trackingId=probe\">Probe Software Engineer Intern, Platform Reliability and Tooling '+n+'</a><div><a href=\"https://example.com/company/probe-co-'+n+'/\">Probe Example Company Number '+n+'</a></div><div>Probe City, Example State (Hybrid)</div><div>'+n+' hours ago</div><div>Easy Apply</div></li>'";
  const script = `<script>let n=0;const list=document.getElementById('list');const add=(k)=>{for(let i=0;i<k&&n<${JOBS_ALL};i++){n++;list.insertAdjacentHTML('beforeend',${card});}};add(${JOBS_FIRST});window.addEventListener('scroll',()=>add(${JOBS_STEP}));</script>`;
  return page('career-ops jobs probe', `<h1>career-ops jobs probe</h1><ul id="list"></ul>${script}`);
}
export function mockPages(marker) {
  const links = [1, 2, 3].map((n) => `<a href="https://example.com/probe-${n}${PROBE_LINK_QUERY}">probe link ${n}</a>`).join(' ');
  return {
    '/ok': page('career-ops read probe', `<h1>career-ops read probe</h1><p>${marker}</p><p>${links}</p>`),
    '/signin': page('Sign in', '<h1>Sign in to continue</h1><form><label>Email <input type="email" name="email"></label><label>Password <input type="password" name="password"></label><button>Sign in</button></form>'),
    '/jobs': jobsMockPage(),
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

// How far a read got, for the probe's line: the skip detail (withDetail) and the turns and seconds the read runner
// counted, or '' when it reported neither, between before and after.
const traceOf = (read, before, after, withDetail = false) => {
  const bits = [withDetail && read?.detail ? read.detail : null, Number.isInteger(read?.turns) ? `${read.turns} turns in ${read.seconds} s` : null].filter(Boolean);
  return bits.length ? `${before}${bits.join('; ')}${after}` : '';
};

// The four page cases; each is { ok, reason }.
async function pageCases({ paths, origin, marker, runner, say, today }) {
  const read = (id, path, script) => runner.readPage({ paths, id, kind: 'read', step: 'read-probe', url: `${origin}${path}`, say, today, ...(script ? { script } : {}) });
  const ok = await read('probe-ok', '/ok');
  const links = (ok.output ?? '').split('\n').filter((l) => /^\[\d+\] .*https:\/\/example\.com\/probe-\d$/.test(l)).length;
  const signin = await read('probe-signin', '/signin');
  const captcha = await read('probe-captcha', '/captcha');
  const jobs = await read('probe-jobs', `/jobs${JOBS_QUERY}`, LINKEDIN_JOBS_CAPTURE_SCRIPT);
  const scrolled = jobs.ok === true && jobs.capture?.cards > JOBS_FIRST && (jobs.output ?? '').length > JOBS_MIN_OUTPUT;
  return {
    ok: { pass: ok.ok === true && (ok.output ?? '').includes(marker) && links === 3, reason: ok.ok ? (links === 3 ? '' : 'marker or links missing') : ok.reason, read: ok },
    signin: { pass: signin.ok === false && signin.reason === 'sign-in', reason: signin.ok ? 'read as ok' : signin.reason, read: signin },
    captcha: { pass: captcha.ok === false && captcha.reason === 'captcha', reason: captcha.ok ? 'read as ok' : captcha.reason, read: captcha },
    jobs: { pass: scrolled, reason: jobs.ok ? (scrolled ? '' : `${jobs.capture?.cards ?? 'no'} cards after ${jobs.capture?.scrolls ?? 0} scroll(s), ${(jobs.output ?? '').length} characters`) : jobs.reason, read: jobs },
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

// The student's local day, the day lib/read-runner.mjs books a read's usage on; a UTC date would be tomorrow in the evening.
const localDate = async (root) => createClock({ timezone: (await loadStudentConfig({ root }).catch(() => null))?.timezone }).today();

// Returns the exit code. deps.runner replaces the runner functions; deps.formScript the form read script.
export async function readProbe({ paths, task = null, say = console.log, deps = {}, env = process.env, today: given = null }) {
  if (env.CAREER_OPS_SCHEDULED === '1') {
    say('read-probe: refused inside a scheduled run; run it yourself from a terminal or a session');
    return 3;
  }
  const today = given ?? await localDate(paths.root);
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
      atomicJson(file, { ...existing, tasks: { ...(existing.tasks ?? {}), [task]: { result: entry.result, date: today, scripts: READ_SCRIPTS_HASH, failed: entry.failed, ...(entry.reason ? { reason: entry.reason } : {}) } } });
      say(entry.result === 'pass' ? `read-probe ${task}: pass` : `read-probe ${task}: fail (${entry.reason ?? entry.failed.join(', ')})`);
      return entry.result === 'pass' ? 0 : 1;
    }
    const cases = pre.ok
      ? await pageCases({ paths, origin: server.origin, marker, runner, say, today })
      : Object.fromEntries(['ok', 'signin', 'captcha', 'jobs'].map((k) => [k, { pass: false, reason: pre.reason }]));
    const failed = Object.keys(cases).filter((k) => !cases[k].pass);
    for (const [name, c] of Object.entries(cases)) say(`read-probe ${name}: ${c.pass ? `pass${name === 'jobs' ? traceOf(c.read, ' (', ')') : ''}` : `fail (${c.reason || 'unexpected'}${c.read && !c.read.ok ? traceOf(c.read, '; ', '', true) : ''})`}`);
    const result = failed.length ? 'fail' : 'pass';
    atomicJson(file, { result, date: today, scripts: READ_SCRIPTS_HASH, cases: Object.fromEntries(Object.entries(cases).map(([k, c]) => [k, c.pass ? 'pass' : 'fail'])), failed, ...(existing?.tasks ? { tasks: existing.tasks } : {}) });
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

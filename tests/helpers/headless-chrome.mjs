// A throwaway headless Chrome for tests that run a page script on a local fixture (tests/shared/page-read-form.test.mjs).
// Test-only: it starts Chrome on a temp profile with its debugging port bound to 127.0.0.1, opens one file:// page and
// evaluates expressions there over the DevTools protocol on Node's global WebSocket. No product code drives a browser
// this way; real browser work runs in the user's own Chrome through Claude in Chrome.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const LOOPBACK = '127.0.0.1';
const PORT_WAIT_MS = 45 * 1000;
const COMMAND_TIMEOUT_MS = 15 * 1000;
const LOAD_TIMEOUT_MS = 30 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The first Chrome found in the usual install places (PATH names on Linux), or null.
export function findChrome({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === 'darwin') {
    const app = ['Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'];
    return [join('/Applications', ...app), join(home, 'Applications', ...app)].find((p) => existsSync(p)) ?? null;
  }
  if (platform === 'win32') {
    const tail = join('Google', 'Chrome', 'Application', 'chrome.exe');
    return [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean).map((base) => join(base, tail)).find((p) => existsSync(p)) ?? null;
  }
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const res = spawnSync('which', [name], { encoding: 'utf8' });
    const found = res.status === 0 ? res.stdout.trim().split('\n')[0] : '';
    if (found) return found;
  }
  return null;
}

// Flags for the test Chrome: its own profile, the debugging port on loopback only, no first-run screens.
export function launchArgs(profile, { headless = true } = {}) {
  const noKeychain = process.platform === 'darwin' ? ['--use-mock-keychain', '--password-store=basic'] : [];
  return [`--user-data-dir=${profile}`, '--remote-debugging-port=0', `--remote-debugging-address=${LOOPBACK}`, '--no-first-run', '--no-default-browser-check', ...(headless ? ['--headless=new'] : []), ...noKeychain];
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};

// Waits for the port Chrome writes to DevToolsActivePort and for /json/version to answer: { port, ready }.
export async function waitForDevtools(profile, pid) {
  const file = join(profile, 'DevToolsActivePort');
  const until = Date.now() + PORT_WAIT_MS;
  while (Date.now() < until) {
    if (!alive(pid)) return { port: null, ready: false };
    let text = '';
    try {
      text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    } catch (err) {
      // Windows holds the file open while Chrome writes it; that is "not written yet".
      if (err?.code !== 'EBUSY' && err?.code !== 'EPERM') throw err;
    }
    const port = Number(text.split('\n')[0]);
    if (Number.isInteger(port) && port > 0) {
      const ok = await fetch(`http://${LOOPBACK}:${port}/json/version`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
      if (ok) return { port, ready: true };
    }
    await sleep(200);
  }
  return { port: null, ready: false };
}

// One socket to the browser: send(method, params, sessionId) resolves with the result; waitFor(method, sessionId) with
// the next matching event.
function connect(wsUrl) {
  if (new URL(wsUrl).hostname !== LOOPBACK) throw new Error(`test chrome: refusing endpoint ${wsUrl}`);
  const ws = new globalThis.WebSocket(wsUrl);
  const pending = new Map();
  const listeners = new Set();
  let nextId = 1;
  ws.addEventListener('message', (ev) => {
    let msg;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (msg?.id && pending.has(msg.id)) {
      const { resolve, reject, timer, method } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`test chrome: ${method} failed: ${msg.error.message}`));
      else resolve(msg.result ?? {});
      return;
    }
    for (const fn of listeners) fn(msg);
  });
  const opened = new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error(`test chrome: cannot open ${wsUrl}`)), { once: true });
  });
  const send = async (method, params = {}, sessionId) => {
    await opened;
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`test chrome: ${method} timed out`));
      }, COMMAND_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer, method });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  };
  const waitFor = (method, sessionId) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      listeners.delete(fn);
      reject(new Error(`test chrome: no ${method}`));
    }, LOAD_TIMEOUT_MS);
    const fn = (msg) => {
      if (msg.method !== method || (sessionId && msg.sessionId !== sessionId)) return;
      clearTimeout(timer);
      listeners.delete(fn);
      resolve(msg.params ?? {});
    };
    listeners.add(fn);
  });
  return { send, waitFor, opened, close: () => ws.close() };
}

// Runs fn(client) with a socket to the browser on port and closes it on every exit path.
export async function withBrowser(port, fn) {
  const info = await (await fetch(`http://${LOOPBACK}:${port}/json/version`, { signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS) })).json();
  const client = connect(info.webSocketDebuggerUrl);
  try {
    await client.opened;
    return await fn(client);
  } finally {
    client.close();
  }
}

// Opens a new tab on url and waits for its load event: { targetId, sessionId }.
export async function openPage(client, url) {
  const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
  await client.send('Page.enable', {}, sessionId);
  const loaded = client.waitFor('Page.loadEventFired', sessionId);
  await client.send('Page.navigate', { url }, sessionId);
  await loaded;
  return { targetId, sessionId };
}

// Evaluates expression in the page and returns its value; a page exception throws.
export async function evaluate(client, sessionId, expression) {
  const res = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (res.exceptionDetails) throw new Error(`test chrome: page script failed: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
  return res.result?.value;
}

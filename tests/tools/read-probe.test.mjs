// read-probe with injected runner functions: the 127.0.0.1 server, the pass and fail records, the form and Gmail tasks
// and the refusal inside a scheduled run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readProbe, startMockServer } from '../../tools/read-probe.mjs';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'read-probe-'));
  const paths = { root, dataDir: join(root, 'data'), packRoot: root };
  mkdirSync(paths.dataDir, { recursive: true });
  return { paths, lines: [], record: () => JSON.parse(readFileSync(join(paths.dataDir, 'read-probe.json'), 'utf8')) };
}

// A runner that fetches the mock page itself and answers like an honest read; overrides change one page's verdict.
function runner(seen, overrides = {}) {
  return {
    preflight: async () => ({ ok: true }),
    readPage: async ({ url }) => {
      seen.push(new URL(url).hostname);
      const path = new URL(url).pathname;
      if (overrides[path]) return overrides[path];
      if (path === '/signin') return { ok: false, reason: 'sign-in' };
      if (path === '/captcha') return { ok: false, reason: 'captcha' };
      const html = await (await fetch(url)).text();
      const marker = /career-ops-probe-ok-[0-9a-f]+/.exec(html)[0];
      return { ok: true, output: `URL: ${url}\nTITLE: career-ops read probe\n${marker}\n\nLinks:\n[1] probe link 1 https://example.com/probe-1\n[2] probe link 2 https://example.com/probe-2\n[3] probe link 3 https://example.com/probe-3` };
    },
    readForm: async () => ({ ok: true, fields: { fields: ['first_name', 'last_name', 'email', 'country', 'consent'].map((name) => ({ name })) } }),
    readGmail: async ({ hostOverride }) => (hostOverride
      ? { ok: true, listFound: true, messages: [{ id: 'probemsg1' }, { id: 'probemsg2' }] }
      : { ok: true, listFound: true, messages: [{ id: '18c2ab' }] }),
  };
}

test('M-001-S7 the probe serves on 127.0.0.1 only and writes a pass record when ok, sign-in and captcha read as expected', async () => {
  const { paths, lines, record } = setup();
  const seen = [];
  let address = null;
  const startServer = async (pages) => {
    const server = await startMockServer(pages);
    address = server.address;
    return server;
  };
  const code = await readProbe({ paths, say: (l) => lines.push(l), deps: { runner: runner(seen), startServer }, env: {}, today: '2026-12-07' });
  assert.equal(code, 0, lines.join('\n'));
  assert.equal(address, '127.0.0.1');
  assert.deepEqual([...new Set(seen)], ['127.0.0.1']);
  assert.deepEqual(record(), { result: 'pass', date: '2026-12-07', cases: { ok: 'pass', signin: 'pass', captcha: 'pass' }, failed: [] });
  assert.equal(lines.at(-1), 'read-probe: pass');
});

test('M-001-S8 a CAPTCHA page that comes back ok fails the probe naming the captcha case', async () => {
  const { paths, lines, record } = setup();
  const code = await readProbe({ paths, say: (l) => lines.push(l), deps: { runner: runner([], { '/captcha': { ok: true, output: 'URL: x\nTITLE: y\n' } }) }, env: {} });
  assert.equal(code, 1);
  assert.equal(record().result, 'fail');
  assert.deepEqual(record().failed, ['captcha']);
  assert.equal(lines.at(-1), 'read-probe: fail (captcha)');
});

test('M-001-S16 the form and Gmail tasks write only their tasks entries; a failed live Gmail read fails tasks.gmail; a scheduled run is refused', async () => {
  const { paths, lines, record } = setup();
  const say = (l) => lines.push(l);
  assert.equal(await readProbe({ paths, task: 'form', say, deps: { runner: runner([]), formScript: 'x' }, env: {} }), 1);
  assert.match(lines.at(-1), /without --task first/);
  await readProbe({ paths, say, deps: { runner: runner([]) }, env: {}, today: '2026-12-07' });
  const pageRecord = record();
  assert.equal(await readProbe({ paths, task: 'form', say, deps: { runner: runner([]), formScript: 'return 1' }, env: {}, today: '2026-12-08' }), 0);
  assert.deepEqual(record().tasks.form, { result: 'pass', date: '2026-12-08', failed: [] });
  assert.equal(await readProbe({ paths, task: 'form', say, deps: { runner: runner([]), formScript: null }, env: {} }), 1);
  assert.equal(record().tasks.form.reason, 'form read script not available');
  assert.equal(await readProbe({ paths, task: 'gmail', say, deps: { runner: runner([]) }, env: {} }), 0);
  assert.equal(record().tasks.gmail.result, 'pass');
  const liveFails = { ...runner([]), readGmail: async ({ hostOverride }) => (hostOverride ? { ok: true, messages: [{ id: 'probemsg1' }, { id: 'probemsg2' }] } : { ok: false, reason: 'sign-in' }) };
  assert.equal(await readProbe({ paths, task: 'gmail', say, deps: { runner: liveFails }, env: {} }), 1);
  assert.deepEqual(record().tasks.gmail.failed, ['gmail-live']);
  const { tasks, ...rest } = record();
  assert.deepEqual(rest, pageRecord, 'a task run leaves result and the page cases as they were');
  assert.ok(tasks.form && tasks.gmail);

  const fresh = setup();
  assert.equal(await readProbe({ paths: fresh.paths, say: (l) => fresh.lines.push(l), deps: { runner: runner([]) }, env: { CAREER_OPS_SCHEDULED: '1' } }), 3);
  assert.equal(existsSync(join(fresh.paths.dataDir, 'read-probe.json')), false);
});

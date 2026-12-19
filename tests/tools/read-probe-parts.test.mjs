// The read probe's job-list case (tools/read-probe.mjs): read with the LinkedIn job-search script and a LinkedIn-like
// query, failed when the parts do not come back, and the lines a failed case prints. Fake data only.
//
// Run:  node --test tests/tools/read-probe-parts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClock } from '../../lib/clock.mjs';
import { LINKEDIN_JOBS_CAPTURE_SCRIPT } from '../../lib/shared/page-capture.mjs';
import { gmailPrompt, pagePrompt } from '../../lib/shared/read-runner-core.mjs';
import { JOBS_FIRST, JOBS_MIN_OUTPUT, JOBS_QUERY, readProbe } from '../../tools/read-probe.mjs';
import { pathsOf, tempRoot } from '../helpers/fake-claude-parts.mjs';

const URL_LI = 'https://www.linkedin.com/jobs/search/?keywords=x';

test('the read probe reads its several-KB job list with the jobs script and fails when that read gives no answer or too little', async (t) => {
  const root = tempRoot(t);
  const calls = [];
  const runner = (jobs) => ({
    preflight: async () => ({ ok: true }),
    readPage: async ({ url, script }) => {
      const path = new URL(url).pathname;
      calls.push([path, script === LINKEDIN_JOBS_CAPTURE_SCRIPT]);
      if (path === '/jobs') return jobs;
      if (path !== '/ok') return { ok: false, reason: path === '/signin' ? 'sign-in' : 'captcha' };
      const marker = /career-ops-probe-ok-[0-9a-f]+/.exec(await (await fetch(url)).text())[0];
      return { ok: true, output: `${marker}\n${[1, 2, 3].map((n) => `[${n}] l https://example.com/probe-${n}`).join('\n')}` };
    },
  });
  const lines = [];
  assert.equal(await readProbe({ paths: pathsOf(root), say: (l) => lines.push(l), deps: { runner: runner({ ok: false, reason: 'no-answer' }) }, env: {}, today: '2026-12-17' }), 1);
  assert.match(lines.join('\n'), /read-probe jobs: fail \(no-answer\)/);
  assert.deepEqual(calls.find(([p]) => p === '/jobs'), ['/jobs', true]);
  const big = 'x'.repeat(JOBS_MIN_OUTPUT + 1);
  assert.equal(await readProbe({ paths: pathsOf(root), say: () => {}, deps: { runner: runner({ ok: true, output: big, capture: { cards: JOBS_FIRST, scrolls: 1 } }) }, env: {}, today: '2026-12-17' }), 1, 'no new cards after scrolling is a fail');
  assert.equal(await readProbe({ paths: pathsOf(root), say: () => {}, deps: { runner: runner({ ok: true, output: 'small', capture: { cards: 15, scrolls: 3 } }) }, env: {}, today: '2026-12-17' }), 1, 'a capture that fits one result proves nothing about the parts');
  assert.equal(await readProbe({ paths: pathsOf(root), say: () => {}, deps: { runner: runner({ ok: true, output: big, capture: { cards: 15, scrolls: 3 } }) }, env: {}, today: '2026-12-17' }), 0);
});

test('the probe reads its jobs page with a LinkedIn-like query, and takes links back as host and path', async (t) => {
  assert.match(JOBS_QUERY, /^\?keywords=[^&]+&location=[^&]+&f_E=1&f_TPR=r86400&/);
  const root = tempRoot(t);
  const urls = [];
  const runner = {
    preflight: async () => ({ ok: true }),
    readPage: async ({ url }) => {
      urls.push(url);
      const path = new URL(url).pathname;
      if (path === '/jobs') return { ok: true, output: 'x'.repeat(4000), capture: { cards: 15, scrolls: 3 } };
      if (path !== '/ok') return { ok: false, reason: path === '/signin' ? 'sign-in' : 'captcha' };
      const marker = /career-ops-probe-ok-[0-9a-f]+/.exec(await (await fetch(url)).text())[0];
      return { ok: true, output: `${marker}\n${[1, 2, 3].map((n) => `[${n}] l https://example.com/probe-${n}`).join('\n')}` };
    },
  };
  const lines = [];
  assert.equal(await readProbe({ paths: pathsOf(root), say: (l) => lines.push(l), deps: { runner }, env: {} }), 0, lines.join('\n'));
  assert.ok(urls.some((u) => u.endsWith(`/jobs${JOBS_QUERY}`)), urls.join(' '));
});

test('the probe prints a failed read\'s detail, turns and seconds', async (t) => {
  const root = tempRoot(t);
  const lines = [];
  const runner = {
    preflight: async () => ({ ok: true }),
    readPage: async ({ url }) => {
      const path = new URL(url).pathname;
      if (path === '/jobs') return { ok: false, reason: 'timeout', detail: 'last call javascript_tool, last script result part 3 of 9 from the short form', turns: 41, seconds: 206 };
      if (path !== '/ok') return { ok: false, reason: path === '/signin' ? 'sign-in' : 'captcha' };
      const marker = /career-ops-probe-ok-[0-9a-f]+/.exec(await (await fetch(url)).text())[0];
      return { ok: true, output: `${marker}\n${[1, 2, 3].map((n) => `[${n}] l https://example.com/probe-${n}`).join('\n')}` };
    },
  };
  await readProbe({ paths: pathsOf(root), say: (l) => lines.push(l), deps: { runner }, env: {}, today: '2026-12-18' });
  assert.ok(lines.includes('read-probe jobs: fail (timeout; last call javascript_tool, last script result part 3 of 9 from the short form; 41 turns in 206 s)'), lines.join('\n'));
});

test('the read prompts forbid closing a tab, and every failed probe case prints where its read stopped', async (t) => {
  // The audit refuses tabs_close_mcp, so one such call throws the whole read away.
  for (const prompt of [pagePrompt({ url: URL_LI, script: 'FULL' }), gmailPrompt({ query: 'q', listScript: 'L', threadScript: 'T' })]) assert.match(prompt, /Never close a tab/);
  const root = tempRoot(t);
  const lines = [];
  const runner = {
    preflight: async () => ({ ok: true }),
    readPage: async ({ url }) => {
      const path = new URL(url).pathname;
      if (path === '/captcha') return { ok: false, reason: 'audit', detail: 'tool mcp__claude-in-chrome__tabs_close_mcp', turns: 3, seconds: 20 };
      if (path === '/signin') return { ok: false, reason: 'sign-in' };
      return { ok: false, reason: 'timeout' };
    },
  };
  await readProbe({ paths: pathsOf(root), say: (l) => lines.push(l), deps: { runner }, env: {}, today: '2026-12-18' });
  assert.ok(lines.includes('read-probe captcha: fail (audit; tool mcp__claude-in-chrome__tabs_close_mcp; 3 turns in 20 s)'), lines.join('\n'));
  assert.ok(lines.includes('read-probe signin: pass'));
});

test('a probe with no given day records the day in the student\'s configured timezone, not the UTC day', async (t) => {
  // At any hour one of these two zones is on another date than UTC.
  const utc = new Date().toISOString().slice(0, 10);
  const timezone = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'].find((z) => createClock({ timezone: z }).today() !== utc);
  const root = tempRoot(t);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), `timezone: ${timezone}\n`);
  const runner = { preflight: async () => ({ ok: false, reason: 'not-connected' }), readPage: async () => ({ ok: false }) };
  await readProbe({ paths: pathsOf(root), say: () => {}, deps: { runner }, env: {} });
  const { date } = JSON.parse(readFileSync(join(root, 'data', 'read-probe.json'), 'utf8'));
  assert.equal(date, createClock({ timezone }).today());
  assert.notEqual(date, utc);
});

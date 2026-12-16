// Phase 4 scripts: linkedin-guard.mjs (notice, ack, check against saved fixture pages, status, clear), the outreach
// ping (kept locally, push with counts only, email-self only to the student's own address and never sent) and
// email-address.mjs (sourced addresses only, a pattern only from two real samples, MX required). Synthetic data only.
//
// Run:  node --test tests/scripts/p4-guard-email.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readActionLog } from '../../lib/action-log.mjs';
import { ping } from '../../lib/outreach-ping.mjs';
import { PACK_ROOT, makeRoot } from '../helpers/script-harness.mjs';
import { main as guardMain } from '../../scripts/linkedin-guard.mjs';
import { main as emailMain, resolveEmail } from '../../scripts/email-address.mjs';

const FIX = join(PACK_ROOT, 'tests', 'fixtures', 'linkedin-guard');
const NOW = () => new Date('2026-12-07T15:00:00Z');
const guard = async (r, argv) => {
  const lines = [];
  const code = await guardMain([...argv, '--root', r.root, '--data-dir', r.data, '--today', '2026-12-07'], { say: (l) => lines.push(l), nowFn: NOW });
  return { code, out: lines.join('\n') };
};

test('ack needs --yes, writes the date once, and status reports it', async () => {
  const r = makeRoot();
  try {
    assert.equal((await guard(r, ['ack'])).code, 5);
    assert.doesNotMatch(r.read('config/student.yml'), /linkedin_risk_ack: "?2026/);
    const ok = await guard(r, ['ack', '--yes']);
    assert.equal(ok.code, 0, ok.out);
    assert.match(r.read('config/student.yml'), /linkedin_risk_ack/);
    assert.match((await guard(r, ['status'])).out, /risk notice acknowledged/);
  } finally {
    r.cleanup();
  }
});

test('saved fixture pages: checkpoint, captcha and restricted stop; signed out pauses; a feed page resumes a pause only', async () => {
  for (const [file, state, mode] of [['checkpoint', 'checkpoint', 'stopped'], ['captcha', 'captcha', 'stopped'], ['restricted', 'restricted', 'stopped'], ['logged-out', 'logged-out', 'paused'], ['authwall', 'logged-out', 'paused']]) {
    const r = makeRoot();
    try {
      const res = await guard(r, ['check', '--file', join(FIX, `${file}.html`)]);
      assert.equal(res.code, 3, `${file}: ${res.out}`);
      assert.match(res.out, new RegExp(`page is ${state}.*; guard ${mode}`));
      const rows = await readActionLog(join(r.data, 'action-log.tsv'));
      assert.equal(rows.filter((x) => x.action === 'linkedin.guard').length, 1);
      assert.match(r.read('data/outreach/pings.md'), /guard:/);
      const again = await guard(r, ['check', '--file', join(FIX, 'feed.html')]);
      assert.equal(again.code, mode === 'paused' ? 0 : 3, `${file} then feed`);
      if (mode === 'stopped') {
        assert.equal((await guard(r, ['clear'])).code, 5);
        assert.equal((await guard(r, ['clear', '--yes'])).code, 0);
        assert.match((await guard(r, ['status'])).out, /linkedin guard: run/);
      }
    } finally {
      r.cleanup();
    }
  }
});

test('the guard pings once per change, not on every read', async () => {
  const r = makeRoot();
  try {
    await guard(r, ['check', '--file', join(FIX, 'logged-out.html')]);
    await guard(r, ['check', '--file', join(FIX, 'logged-out.html')]);
    const pings = r.read('data/outreach/pings.md').trim().split('\n');
    assert.equal(pings.length, 1);
  } finally {
    r.cleanup();
  }
});

test('push pings carry counts only; email-self keeps the ping in pings.md and writes no other file', async () => {
  const r = makeRoot();
  try {
    const calls = [];
    const fetchFn = async (url, opts) => (calls.push({ url, ...opts }), { ok: true, status: 200 });
    const config = { outreach: { ping: 'push', ping_push_url_env: 'PING_URL' } };
    const res = await ping({ dataDir: r.data, config, kind: 'reply', line: 'Riley Sample at Example Robotics replied', count: 2, fetchFn, env: { PING_URL: 'https://push.example.com/topic' }, now: NOW() });
    assert.equal(res.pushed, true);
    assert.doesNotMatch(calls[0].body, /Riley|Example Robotics/);
    assert.match(calls[0].body, /2/);
    const skipped = await ping({ dataDir: r.data, config, line: 'x', fetchFn, env: { PING_URL: 'http://insecure.example.com' }, now: NOW() });
    assert.equal(skipped.pushed, false);
    assert.equal(calls.length, 1);
    // Scope trim: nothing read the ping-outbox files, so email-self keeps the ping in pings.md (and the digest) only. Review
    // NIT 3 still holds: an empty ping_address does not throw (it crashed fresh-scan mid-run).
    for (const address of ['student@example.com', '']) {
      const mail = await ping({ dataDir: r.data, config: { outreach: { ping: 'email-self', ping_address: address } }, line: `email-self ${address || 'none'}`, now: NOW() });
      assert.equal(mail.kept, true);
    }
    assert.equal(r.exists('data/outreach/ping-outbox'), false);
    assert.match(r.read('data/outreach/pings.md'), /email-self student@example\.com[\s\S]*email-self none/);
  } finally {
    r.cleanup();
  }
});

const mxYes = async () => [{ exchange: 'mx.example.com', priority: 10 }];
const mxNo = async () => {
  throw Object.assign(new Error('queryMx ENOTFOUND'), { code: 'ENOTFOUND' });
};

test('email-address: a sourced address is used; a pattern needs two real samples; no MX skips', async () => {
  const r = makeRoot();
  const paths = { root: r.root, dataDir: r.data, packRoot: PACK_ROOT };
  try {
    const sourced = await resolveEmail({ paths, name: 'Riley Sample', domain: 'example.com', sourced: [{ email: 'riley.sample@example.com', source: 'posting' }], deps: { resolveMx: mxYes, env: {} } });
    assert.equal(sourced.email, 'riley.sample@example.com');
    const none = await resolveEmail({ paths, name: 'Riley Sample', domain: 'example.com', deps: { resolveMx: mxYes, env: {} } });
    assert.ok(none.skip, 'no sources and no samples');
    const say = () => {};
    for (const [email, name] of [['jordan.fixture@example.com', 'Jordan Fixture'], ['casey.stub@example.com', 'Casey Stub']]) {
      assert.equal(await emailMain(['sample', '--email', email, '--name', name, '--source', 'web-sample', '--root', r.root, '--data-dir', r.data], { say }), 0);
    }
    const pattern = await resolveEmail({ paths, name: 'Riley Sample', domain: 'example.com', deps: { resolveMx: mxYes, env: {} } });
    assert.equal(pattern.email, 'riley.sample@example.com');
    assert.equal(pattern.source, 'pattern');
    const noMx = await resolveEmail({ paths, name: 'Riley Sample', domain: 'example.com', deps: { resolveMx: mxNo, env: {} } });
    assert.match(noMx.skip, /mail server|MX/i);
  } finally {
    r.cleanup();
  }
});

test('R3 fix: the resolve command marks an address built from one sample, and only then', async () => {
  const r = makeRoot();
  try {
    const lines = [];
    const say = (l) => lines.push(String(l));
    assert.equal(await emailMain(['sample', '--email', 'jordan.fixture@example.com', '--name', 'Jordan Fixture', '--source', 'posting', '--root', r.root, '--data-dir', r.data], { say }), 0);
    lines.length = 0;
    assert.equal(await emailMain(['resolve', '--name', 'Riley Sample', '--domain', 'example.com', '--root', r.root, '--data-dir', r.data], { say, resolveMx: mxYes, env: {} }), 0);
    assert.equal(lines.at(-1), 'email-address: riley.sample@example.com (pattern, pattern first.last, pattern from 1 sample)');
    assert.equal(await emailMain(['sample', '--email', 'casey.stub@example.com', '--name', 'Casey Stub', '--source', 'posting', '--root', r.root, '--data-dir', r.data], { say }), 0);
    lines.length = 0;
    assert.equal(await emailMain(['resolve', '--name', 'Riley Sample', '--domain', 'example.com', '--root', r.root, '--data-dir', r.data], { say, resolveMx: mxYes, env: {} }), 0);
    assert.equal(lines.at(-1), 'email-address: riley.sample@example.com (pattern, pattern first.last)');
  } finally {
    r.cleanup();
  }
});

// lib/gmail-chrome.mjs readAlerts: the alert search page's thread ids, then each alert read for body text, link targets
// and anchors, through a fake CDP client that runs the real page scripts against fake Gmail pages built from the
// synthetic alert fixtures. No browser, no agent, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAlerts, threadUrl } from '../../lib/gmail-chrome.mjs';
import { parseAlertEmail } from '../../lib/shared/alert-parsers.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'alerts');
const fixtures = ['linkedin', 'glassdoor'].map((n) => JSON.parse(readFileSync(join(FIX, `${n}.json`), 'utf8')));
const IDS = ['18c0aa0000000001', '18c0aa0000000002'];

const node = (attrs = {}, extra = {}) => ({ getAttribute: (n) => attrs[n] ?? null, ...extra });

let signedOut = false;

function page(url) {
  if (signedOut && url !== 'about:blank') return { body: { innerText: 'Sign in to continue to Gmail' }, querySelector: () => null, querySelectorAll: () => [] };
  const id = IDS.find((x) => url === threadUrl(x));
  if (!id) {
    const rows = IDS.map((x) => node({ 'data-legacy-thread-id': x }));
    return { body: { innerText: 'Search results' }, querySelector: () => null, querySelectorAll: (sel) => (sel === '[data-legacy-thread-id]' ? rows : []) };
  }
  const f = fixtures[IDS.indexOf(id)];
  const anchors = f.anchors.map((a) => node({ href: a.href }, { href: a.href, innerText: a.text, textContent: a.text }));
  const body = { innerText: f.text, textContent: f.text, querySelectorAll: (sel) => (sel === 'a[href]' ? anchors : []) };
  const email = /<([^>]+)>/.exec(f.from)[1];
  const by = { 'div.a3s': body, 'span.gD[email]': node({ email }), 'h2.hP': { innerText: f.subject }, '[data-legacy-message-id]': node({ 'data-legacy-message-id': `${id}m` }) };
  return { body, querySelector: (sel) => by[sel] ?? null, querySelectorAll: () => [] };
}

function fakeClient() {
  let document = page('about:blank');
  const opened = [];
  const send = async (method, params = {}) => {
    if (method === 'Target.createTarget') return { targetId: 'T1' };
    if (method === 'Target.attachToTarget') return { sessionId: 'S1' };
    if (method === 'Page.navigate') {
      opened.push(params.url);
      document = page(params.url);
      return { frameId: 'F1' };
    }
    if (method === 'Runtime.evaluate') return { result: { value: await new Function('document', `return ${params.expression}`)(document) } };
    return {};
  };
  const waitFor = () => Object.assign(Promise.resolve({}), { cancel: () => {} });
  return { client: { send, waitFor, opened: Promise.resolve(), close: () => {} }, opened };
}

test('P6 normal: readAlerts lists the search threads and returns each alert with text, links and anchors that the parser reads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gmail-alerts-'));
  try {
    const fake = fakeClient();
    const msgs = await readAlerts({ dataDir: dir, port: 1, query: 'newer_than:2d from:(linkedin.com)', date: '2026-12-03', browser: async (_port, fn) => fn(fake.client) });
    assert.equal(msgs.length, 2);
    assert.equal(msgs[0].from, 'jobalerts-noreply@linkedin.com');
    assert.equal(msgs[0].id, `${IDS[0]}m`);
    assert.equal(parseAlertEmail(msgs[0]).jobs.length, 3);
    assert.deepEqual(parseAlertEmail(msgs[1]).jobs.map((j) => j.company), ['Foxglove Labs', 'Granite Peak Software']);
    assert.ok(fake.opened[0].includes('#search/'), 'the search page is opened first');
    assert.ok(fake.opened.every((u) => u.startsWith('https://mail.google.com/')), 'no link in the mail is opened');
    assert.match(readFileSync(join(dir, 'usage-ledger.tsv'), 'utf8'), /gmail-read\tM13/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Review fix 14: a signed-out Gmail used to wait 10 s and read as "0 alert message(s)", hiding the sign-out.
test('P6 error: a Gmail sign-in page stops the alert read with a sign-in line instead of reading as no mail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gmail-alerts-'));
  signedOut = true;
  try {
    const fake = fakeClient();
    await assert.rejects(readAlerts({ dataDir: dir, port: 1, query: 'newer_than:2d from:(linkedin.com)', date: '2026-12-03', browser: async (_port, fn) => fn(fake.client) }), /blocked-on-user: Gmail shows a sign-in page/);
    assert.equal(fake.opened.length, 1, 'no thread is opened');
  } finally {
    signedOut = false;
    rmSync(dir, { recursive: true, force: true });
  }
});

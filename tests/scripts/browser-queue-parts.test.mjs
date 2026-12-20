// Saved parts in browser-queue done and session-fill fill-summary, the page check before a token is spent, and the hand
// read of a skipped Gmail conversation (lib/shared/page-capture.mjs assembleSaved). Fake data only.
//
// Run:  node --test tests/scripts/browser-queue-parts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PENDING } from '../../lib/shared/page-capture.mjs';
import { captureMismatch, main as browserQueue } from '../../scripts/browser-queue.mjs';
import { BATCH, PLAN, sessionRoot } from '../helpers/session-fill-fixture.mjs';
import { tempRoot } from '../helpers/fake-claude-parts.mjs';
import { part, thirds } from '../helpers/page-parts.mjs';

test('fill-summary and browser-queue done put saved parts together and refuse a part missing or only {"pending":true}', async (t) => {
  const s = sessionRoot();
  t.after(s.cleanup);
  const result = JSON.stringify({ filled: ['First Name'], skipped: [{ label: 'School', reason: 'picker-no-match' }] });
  const file = join(s.root, 'fill.txt');
  writeFileSync(file, [PENDING, part('f1', 1, 2, result.slice(0, 20)), part('f1', 2, 2, result.slice(20))].join('\n'));
  assert.equal(await s.run(['fill-summary', BATCH, '1', '--read', file]), 0, s.lines.join('\n'));
  assert.deepEqual(s.lines, ['session-fill: item 1: 1 field(s) filled by the script, 1 left', 'left for you: School']);
  s.lines.length = 0;
  writeFileSync(file, part('f1', 1, 2, result.slice(0, 20)));
  assert.equal(await s.run(['fill-summary', BATCH, '1', '--read', file]), 2);
  assert.match(s.lines.join('\n'), /part 2 of 2 is missing/);
  const root = tempRoot(t);
  const page = join(root, 'page.txt');
  writeFileSync(page, PENDING);
  const out = [];
  assert.equal(await browserQueue(['done', 'linkedin-fresh', '--token', 'unused', '--page', page, '--root', root], { out: (l) => out.push(l), env: {} }), 2);
  assert.match(out.join('\n'), /still running.*the token is still good/);
});

test('done with a part missing says how to get every part again and leaves the token alone', async (t) => {
  const root = tempRoot(t);
  const dir = join(root, 'data', 'browser-queue');
  mkdirSync(dir, { recursive: true });
  const tokens = JSON.stringify([{ token: 'tok1', id: 'linkedin-messages', url: 'https://www.linkedin.com/messaging/', pick: null, issuedMs: Date.now(), used: false }]);
  writeFileSync(join(dir, 'tokens.json'), tokens);
  const file = join(root, 'page.txt');
  writeFileSync(file, [part('a', 1, 3, 'x'), part('a', 3, 3, 'z')].join('\n'));
  const out = [];
  assert.equal(await browserQueue(['done', 'linkedin-messages', '--token', 'tok1', '--page', file, '--root', root], { out: (l) => out.push(l), env: {}, config: {} }), 2);
  assert.match(out.join('\n'), /run the same script again in the same tab, unchanged: after its last part it hands out every part again from part 1/);
  assert.equal(readFileSync(join(dir, 'tokens.json'), 'utf8'), tokens, 'the token is untouched');
  // The same token then takes the complete save.
  const page = JSON.stringify({ host: 'www.linkedin.com', path: '/messaging/', secure: true, title: 'Messaging | LinkedIn', text: 'My Network Messaging Notifications', links: [] });
  writeFileSync(file, [PENDING, ...thirds(page).map((d, i) => part('b', i + 1, 3, d))].join('\n'));
  assert.equal(await browserQueue(['done', 'linkedin-messages', '--token', 'tok1', '--page', file, '--root', root], { out: (l) => out.push(l), env: {} }), 0, out.join('\n'));
  assert.match(out.at(-1), /linkedin-messages done \(read 0\)/);
});

test('browser-queue done refuses a capture whose path is not the token\'s page', async (t) => {
  // A capture carries its path only (page-capture.mjs QUERY_FREE), so done compares paths; a query-only move is caught
  // in the page (tests/shared/page-capture-parts.test.mjs).
  const page = (path, text = 'Home My Network Messaging Notifications') => ({ url: `https://www.linkedin.com${path}`, title: 'LinkedIn', text });
  const token = 'https://www.linkedin.com/search/results/people/?keywords=%22recruiter%22%20%22B%22&origin=GLOBAL_SEARCH_HEADER';
  assert.equal(captureMismatch(page('/search/results/people/'), token), null);
  assert.equal(captureMismatch(page('/search/results/people'), token), null, 'a trailing slash is the same path');
  assert.equal(captureMismatch(page('/messaging/thread/2-x/'), 'https://www.linkedin.com/messaging/'), null, 'LinkedIn opens the messaging page on a thread');
  assert.match(captureMismatch(page('/search/results/all/'), token), /path \/search\/results\/all, not \/search\/results\/people/);
  assert.match(captureMismatch(page('/feedback/'), 'https://www.linkedin.com/feed/'), /path/, 'a path that only starts with the same letters is another page');
  assert.equal(captureMismatch(page('/login', 'Sign in to LinkedIn'), token), null, 'a sign-in redirect still reaches the guard');
  assert.equal(captureMismatch(page('/checkpoint/challenge/x'), token), null);
  assert.equal(captureMismatch(page('/messaging/thread/1/'), 'https://www.linkedin.com/'), null, 'a token for the bare host names no page');

  const root = tempRoot(t);
  const dir = join(root, 'data', 'browser-queue');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'tokens.json'), JSON.stringify([{ token: 'tok1', id: 'contacts:B', url: token, pick: null, issuedMs: Date.now(), used: false }]));
  const file = join(root, 'page.json');
  writeFileSync(file, JSON.stringify({ host: 'www.linkedin.com', path: '/search/results/all/', secure: true, title: 'A | LinkedIn', text: 'Home My Network Messaging Notifications\nPerson One\nRecruiter at A', links: [] }));
  const out = [];
  assert.equal(await browserQueue(['done', 'contacts:B', '--token', 'tok1', '--page', file, '--root', root], { out: (l) => out.push(l), env: {}, config: {} }), 3);
  assert.match(out.join('\n'), /done refused \(the page is not the one begin opened: path .*\); nothing ingested/);
});

test('browser-queue done checks the page before it spends the token; a second wrong page spends it; a checkpoint still spends it and is recorded', async (t) => {
  const root = tempRoot(t);
  const dir = join(root, 'data', 'browser-queue');
  mkdirSync(dir, { recursive: true });
  const tokens = join(dir, 'tokens.json');
  const want = 'https://www.linkedin.com/search/results/people/?keywords=%22recruiter%22&origin=GLOBAL_SEARCH_HEADER';
  const entry = (token) => ({ token, id: 'contacts:B', url: want, pick: null, issuedMs: Date.now(), used: false });
  writeFileSync(tokens, JSON.stringify([entry('tok1'), entry('tok2')]));
  const used = (token) => JSON.parse(readFileSync(tokens, 'utf8')).find((x) => x.token === token).used;
  const page = (path, title, text) => {
    const file = join(root, `page-${path.replace(/\W/g, '')}.json`);
    writeFileSync(file, JSON.stringify({ host: 'www.linkedin.com', path, secure: true, title, text, links: [] }));
    return file;
  };
  const done = async (file, token) => {
    const out = [];
    const code = await browserQueue(['done', 'contacts:B', '--token', token, '--page', file, '--root', root], { out: (l) => out.push(l), env: {}, config: {} });
    return { code, text: out.join('\n') };
  };
  const wrong = await done(page('/search/results/all/', 'A | LinkedIn', 'Home My Network Messaging Notifications\nPerson One'), 'tok1');
  assert.equal(wrong.code, 3);
  assert.match(wrong.text, /the page is not the one begin opened: path \/search\/results\/all, not \/search\/results\/people\); nothing ingested; the token is still good for one more done/);
  assert.equal(used('tok1'), false, 'a first wrong page does not spend the token');
  const other = join(root, 'other.json');
  writeFileSync(other, JSON.stringify({ host: 'evil.example', path: '/search/results/people/', secure: true, title: 'x', text: 'x', links: [] }));
  const offsite = await done(other, 'tok1');
  assert.equal(offsite.code, 3);
  assert.match(offsite.text, /done refused \(the page is not on https:\/\/www\.linkedin\.com\/; a second wrong page spends the token, run begin again\); nothing ingested/);
  assert.equal(used('tok1'), true, 'a second wrong page spends the token');
  const after = await done(page('/search/results/people/', 'People | LinkedIn', 'Home My Network Messaging Notifications'), 'tok1');
  assert.match(after.text, /the token was already used/);

  const guard = await done(page('/checkpoint/challenge/x', 'Security Verification | LinkedIn', 'Let\'s do a quick security check'), 'tok2');
  assert.doesNotMatch(guard.text, /already used|not the one begin opened/);
  assert.match(guard.text, /LinkedIn showed a (checkpoint|captcha) page; LinkedIn work is stopped/);
  assert.equal(used('tok2'), true, 'a checkpoint page spends the token and reaches the guard');
});

test('fill-summary reads parts and whole results saved as quoted JSON strings, and a pretty-printed result as it is', async (t) => {
  const s = sessionRoot();
  t.after(s.cleanup);
  const value = { filled: ['First Name'], skipped: [{ label: 'School', reason: 'picker-no-match' }] };
  const result = JSON.stringify(value);
  const file = join(s.root, 'fill.txt');
  const parts = [PENDING, part('f1', 1, 2, result.slice(0, 20)), part('f1', 2, 2, result.slice(20))].map((l) => JSON.stringify(l));
  for (const saved of [parts.join('\n'), JSON.stringify(result), JSON.stringify(value, null, 2)]) {
    s.lines.length = 0;
    writeFileSync(file, saved);
    assert.equal(await s.run(['fill-summary', BATCH, '1', '--read', file]), 0, s.lines.join('\n'));
    assert.deepEqual(s.lines, ['session-fill: item 1: 1 field(s) filled by the script, 1 left', 'left for you: School']);
  }
  s.lines.length = 0;
  writeFileSync(file, parts[1]);
  assert.equal(await s.run(['fill-summary', BATCH, '1', '--read', file]), 2, s.lines.join('\n'));
  assert.match(s.lines.join('\n'), /part 2 of 2 is missing/);
});

test('fill-summary exits 2 for an error result and for one without filled and skipped lists', async (t) => {
  const s = sessionRoot();
  t.after(s.cleanup);
  const file = join(s.root, 'fill.txt');
  for (const [value, says] of [
    [{ error: 'Cannot read properties of null' }, /stopped with an error \(Cannot read properties of null\)/],
    [{ filled: ['First Name'] }, /does not hold the fill script's result/],
    [{ filled: 'First Name', skipped: [] }, /does not hold the fill script's result/],
  ]) {
    s.lines.length = 0;
    writeFileSync(file, JSON.stringify(value));
    assert.equal(await s.run(['fill-summary', BATCH, '1', '--read', file]), 2, s.lines.join('\n'));
    assert.match(s.lines.join('\n'), says);
    assert.doesNotMatch(s.lines.join('\n'), /field\(s\) filled by the script/);
  }
});

test('a cut fill result offers the rerun only for a picker fill, whose script hands out parts', async (t) => {
  const picker = (dir) => {
    const p = PLAN(dir);
    return { ...p, fields: [...p.fields, { selector: '#location', label: 'Location', type: 'combobox', value: 'Example City' }] };
  };
  for (const [plan, hasParts] of [[PLAN, false], [picker, true]]) {
    const s = sessionRoot({ plan });
    t.after(s.cleanup);
    const file = join(s.root, 'fill.txt');
    writeFileSync(file, '{"filled":["First Name"],"skip [TRUNCATED]');
    assert.equal(await s.run(['fill-summary', BATCH, '1', '--read', file]), 2);
    const said = s.lines.join('\n');
    assert.equal(/run the same script again .* without typing or clicking/.test(said), hasParts, said);
    assert.equal(/Do not run the fill script again.*Check the page first/.test(said), !hasParts, said);
  }
});

// lib/shared/linkedin-guard.mjs: page classification against saved fixture pages, the guard mode fold over action-log
// rows (pause and auto-resume on sign-in, stop until a clear), transitions with their pings, probes and the TOS ack.
//
// Run:  node --test tests/shared/linkedin-guard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLEAR_ACTION, GUARD_ACTION, LINKEDIN_RISK_NOTICE, PROBE_ACTION, ackGiven, classifyLinkedInPage, guardMode, guardRefusal, guardTransition, pageFromHtml, probeDue } from '../../lib/shared/linkedin-guard.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'linkedin-guard');
const page = (name, url = 'https://www.linkedin.com/feed/') => ({ url, ...pageFromHtml(readFileSync(join(FIX, `${name}.html`), 'utf8')) });
const row = (action, ts, state) => ({ action, ts, detail: state ? `state=${state}` : '' });

test('saved pages classify as the page LinkedIn shows', () => {
  assert.equal(classifyLinkedInPage(page('feed')).state, 'ok');
  assert.equal(classifyLinkedInPage(page('people-search', 'https://www.linkedin.com/search/results/people/?keywords=x')).state, 'ok');
  assert.equal(classifyLinkedInPage(page('logged-out', 'https://www.linkedin.com/login')).state, 'logged-out');
  assert.equal(classifyLinkedInPage(page('logged-out', 'https://www.linkedin.com/feed/')).state, 'logged-out', 'the sign-in text alone is enough');
  assert.equal(classifyLinkedInPage(page('authwall', 'https://www.linkedin.com/company/example-robotics')).state, 'logged-out');
  assert.equal(classifyLinkedInPage(page('checkpoint', 'https://www.linkedin.com/checkpoint/challenge/abc')).state, 'checkpoint');
  assert.equal(classifyLinkedInPage(page('checkpoint')).state, 'checkpoint', 'checkpoint text without the URL');
  assert.equal(classifyLinkedInPage(page('captcha')).state, 'captcha');
  assert.equal(classifyLinkedInPage(page('restricted')).state, 'restricted');
  assert.equal(classifyLinkedInPage({ url: 'https://www.linkedin.com/x', title: '', text: 'loading' }).state, 'unknown');
});

test('a captcha on a sign-in page is a stop, not a pause', () => {
  const v = classifyLinkedInPage({ url: 'https://www.linkedin.com/login', title: 'Sign in', text: 'Sign in to continue. Please complete the captcha.' });
  assert.equal(v.state, 'captcha');
});

test('logged out pauses, a later signed-in read resumes on its own', () => {
  const rows = [row(GUARD_ACTION, '2026-12-03T10:00:00Z', 'logged-out')];
  assert.equal(guardMode(rows).mode, 'paused');
  assert.match(guardRefusal(guardMode(rows)), /paused/);
  rows.push(row(GUARD_ACTION, '2026-12-03T11:00:00Z', 'ok'));
  assert.equal(guardMode(rows).mode, 'run');
  assert.equal(guardRefusal(guardMode(rows)), null);
});

test('checkpoint, captcha and restricted stop everything; an ok read never lifts it, only a clear does', () => {
  for (const state of ['checkpoint', 'captcha', 'restricted']) {
    const rows = [row(GUARD_ACTION, '2026-12-03T10:00:00Z', state), row(GUARD_ACTION, '2026-12-03T10:30:00Z', 'ok'), row(GUARD_ACTION, '2026-12-03T10:40:00Z', 'logged-out')];
    const m = guardMode(rows);
    assert.equal(m.mode, 'stopped', state);
    assert.equal(m.state, state);
    assert.match(guardRefusal(m), new RegExp(`${state} page`));
    rows.push(row(CLEAR_ACTION, '2026-12-03T12:00:00Z'));
    assert.equal(guardMode(rows).mode, 'run');
  }
});

test('transitions log and ping only when the mode moves', () => {
  const run = { mode: 'run' };
  assert.deepEqual(guardTransition(run, { state: 'ok' }), { log: false, mode: 'run', ping: null });
  assert.deepEqual(guardTransition(run, { state: 'unknown' }), { log: false, mode: 'run', ping: null });
  const paused = guardTransition(run, { state: 'logged-out' });
  assert.equal(paused.log, true);
  assert.equal(paused.mode, 'paused');
  assert.match(paused.ping, /signed out/);
  assert.deepEqual(guardTransition({ mode: 'paused' }, { state: 'logged-out' }), { log: false, mode: 'paused', ping: null });
  assert.deepEqual(guardTransition({ mode: 'paused' }, { state: 'ok' }), { log: true, mode: 'run', ping: null });
  const stop = guardTransition({ mode: 'paused' }, { state: 'captcha' });
  assert.equal(stop.mode, 'stopped');
  assert.match(stop.ping, /will not retry/);
  assert.deepEqual(guardTransition({ mode: 'stopped' }, { state: 'ok' }), { log: false, mode: 'stopped', ping: null });
  assert.deepEqual(guardTransition({ mode: 'stopped' }, { state: 'restricted' }), { log: false, mode: 'stopped', ping: null });
});

test('a sign-in probe is due every 30 minutes while paused, never while stopped or running', () => {
  const t0 = Date.parse('2026-12-03T10:00:00Z');
  const paused = [row(GUARD_ACTION, '2026-12-03T10:00:00Z', 'logged-out')];
  assert.equal(probeDue(paused, t0 + 29 * 60000), false);
  assert.equal(probeDue(paused, t0 + 30 * 60000), true);
  assert.equal(probeDue([...paused, row(PROBE_ACTION, '2026-12-03T10:30:00Z')], t0 + 45 * 60000), false);
  assert.equal(probeDue([row(GUARD_ACTION, '2026-12-03T10:00:00Z', 'checkpoint')], t0 + 99 * 60000), false);
  assert.equal(probeDue([], t0), false);
});

test('M-001-S11 the acknowledgement is a date on or after 2026-12-07; the notice names the risk, the opt-out and Claude in Chrome', () => {
  assert.equal(ackGiven('2026-12-07'), true);
  assert.equal(ackGiven('2027-01-02'), true);
  assert.equal(ackGiven('2026-12-03'), false);
  for (const v of ['', null, undefined, 'yes', true, '12/03/2026']) assert.equal(ackGiven(v), false, String(v));
  assert.match(LINKEDIN_RISK_NOTICE, /Claude in Chrome/);
  assert.doesNotMatch(LINKEDIN_RISK_NOTICE, /automation Chrome/);
  assert.match(LINKEDIN_RISK_NOTICE, /User Agreement/);
  assert.match(LINKEDIN_RISK_NOTICE, /restrict/);
  assert.match(LINKEDIN_RISK_NOTICE, /do not acknowledge/);
});

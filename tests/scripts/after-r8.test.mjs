// Round-8 after-apply fixes: an invite that proposes a free time gets a reply accepting it (in the student's zone, the
// mail's zone named), other slots are offered only when that time clashes with the busy list, and the one-word confirm
// writes the acceptance reply; every open OA is listed on every due run, and the 1-day reminder is a due-today item.
// Drafts only, nothing is sent. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAfterApply } from '../../scripts/after-apply.mjs';
import { afterApply, emptyStore, zonedMs } from '../../lib/shared/after-apply.mjs';

const PT = 'America/Los_Angeles';
const NOW = Date.parse('2026-12-14T17:00:00Z');
const INVITE = 'Thanks for applying. Are you available Thursday, December 17 at 2:00 PM ET? The call will last 45 minutes.';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'after-r8-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: Riley Example\n');
  writeFileSync(join(root, 'data', 'applications.md'), ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', '| 4 | 2026-12-01 | Woodgrove | Data Intern | 4.0/5 | Applied | no | none | |', ''].join('\n'));
  return { root, data: join(root, 'data') };
}
const run = (s, command, input) => runAfterApply(command, input, { root: s.root, dataDir: s.data, say: () => {}, config: { timezone: PT }, nowMs: NOW, busyFile: join(s.root, 'no-busy.json') });
const drafts = (s) => readdirSync(join(s.data, 'drafts', 'after-apply'));

test('r8 invite: a proposed time with no busy list gets an acceptance draft (zone converted, calendar not checked), no slot offer', async (t) => {
  const s = setup(t);
  const res = await run(s, 'invite', { company: 'Woodgrove', role: 'Data Intern', text: INVITE });
  assert.ok(res.lines.some((l) => /^interview: Woodgrove proposed Thursday, December 17, 11:00 AM to 11:45 AM PST \(2:00 PM ET = 11:00 AM PT\); calendar not checked; reply drafted accepting it/.test(l)), res.lines.join('\n'));
  assert.ok(!res.lines.some((l) => /offering \d slot/.test(l)), res.lines.join('\n'));
  assert.deepEqual(drafts(s).filter((f) => /-(accept|slots)\.md$/.test(f)), ['2026-12-14-woodgrove-accept.md']);
  const text = readFileSync(join(s.data, 'drafts', 'after-apply', '2026-12-14-woodgrove-accept.md'), 'utf8');
  assert.match(text, /Thursday, December 17 at 2:00 PM ET works for me/);
  assert.match(text, /11:00 AM to 11:45 AM PST your time/);
  assert.match(text, /Calendar not checked/);
  assert.match(text, /Best,\nRiley/);
});

test('r8 confirm: the one-word confirm books the proposed time and writes the acceptance reply', async (t) => {
  const s = setup(t);
  await run(s, 'invite', { company: 'Woodgrove', role: 'Data Intern', text: INVITE });
  rmSync(join(s.data, 'drafts', 'after-apply'), { recursive: true, force: true });
  const booked = await run(s, 'confirm', { company: 'Woodgrove' });
  const ev = booked.events.find((e) => /^Interview:/.test(e.title));
  assert.equal(new Date(ev.start).toISOString(), '2026-12-17T19:00:00.000Z');
  assert.ok(booked.lines.some((l) => /^interview: Woodgrove reply accepting the proposed time drafted for your OK; nothing is sent/.test(l)), booked.lines.join('\n'));
  const text = readFileSync(join(s.data, 'drafts', 'after-apply', '2026-12-14-woodgrove-accept.md'), 'utf8');
  assert.match(text, /Thursday, December 17 at 2:00 PM ET works for me/);
});

test('r8 invite: a proposed time free on the busy list is accepted; one that clashes gets three other slots and says so', () => {
  const nowMs = NOW;
  const base = { store: emptyStore(), input: { company: 'Woodgrove', role: 'Data Intern', text: INVITE }, nowMs, tz: PT, name: 'Riley', busyKnown: true };
  const free = afterApply('invite', { ...base, busy: [{ start: '2026-12-16T17:00:00Z', end: '2026-12-16T18:00:00Z' }] });
  assert.deepEqual(free.drafts.map((d) => d.name), ['2026-12-14-woodgrove-accept.md']);
  assert.match(free.drafts[0].text, /that time is free/);
  const clash = afterApply('invite', { ...base, busy: [{ start: '2026-12-17T18:30:00Z', end: '2026-12-17T20:00:00Z' }] });
  assert.deepEqual(clash.drafts.map((d) => d.name), ['2026-12-14-woodgrove-slots.md']);
  assert.match(clash.drafts[0].text, /Unfortunately Thursday, December 17 at 2:00 PM ET does not work for me/);
  assert.equal((clash.drafts[0].text.match(/^- \w+day, /gm) ?? []).length, 3);
  assert.ok(clash.lines.some((l) => /reply drafted offering 3 slot\(s\).*the proposed Thursday, December 17, 11:00 AM to 11:45 AM PST \(2:00 PM ET = 11:00 AM PT\) clashes with your calendar/.test(l)), clash.lines.join('\n'));
});

test('r8 due: every open OA is listed each day with its deadline, and the 1-day reminder is in the due-today block', () => {
  const store = emptyStore();
  store.oas.push({ key: 'beta', company: 'Beta Labs', role: '', arrived: '2026-12-13', deadline: '2026-12-20', done: false, planned: '2026-12-20' });
  const day = (d) => afterApply('due', { store, nowMs: zonedMs(d, '09:00', PT), tz: PT }).lines;
  assert.ok(day('2026-12-15').includes('open: OA Beta Labs due 2026-12-20 (5 days left)'));
  const mid = day('2026-12-18');
  assert.ok(mid.includes('open: OA Beta Labs due 2026-12-20 (2 days left)'), mid.join('\n'));
  assert.ok(!mid.includes('after-apply: nothing due today'));
  const eve = day('2026-12-19');
  assert.ok(eve.includes('open: OA Beta Labs due 2026-12-20 (1 day left)'), eve.join('\n'));
  assert.ok(eve.includes('today: oa Beta Labs due tomorrow (2026-12-20)'), eve.join('\n'));
  assert.ok(day('2026-12-20').includes('open: OA Beta Labs due 2026-12-20 (today)'));
  store.oas[0].done = true;
  assert.ok(!day('2026-12-18').some((l) => /^open: OA/.test(l)), 'a submitted OA is not listed');
});

test('r8 review: a yearless date already past this year is not accepted; a meeting ending at the proposed start clashes', () => {
  const base = { store: emptyStore(), input: { company: 'Woodgrove', role: 'Data Intern' }, nowMs: NOW, tz: PT, name: 'Riley', busyKnown: true, busy: [] };
  const past = afterApply('invite', { ...base, input: { ...base.input, text: 'We closed applications December 10 at 5 PM. Are you free for a chat?' } });
  assert.ok(!past.drafts.some((d) => /-accept\.md$/.test(d.name)), past.drafts.map((d) => d.name).join(','));
  // 2:00 PM ET = 19:00Z; a meeting ending at 18:55Z is inside the 15-minute buffer.
  const tight = afterApply('invite', { ...base, input: { ...base.input, text: INVITE }, busy: [{ start: '2026-12-17T18:00:00Z', end: '2026-12-17T18:55:00Z' }] });
  assert.ok(!tight.drafts.some((d) => /-accept\.md$/.test(d.name)), tight.drafts.map((d) => d.name).join(','));
  assert.ok(tight.lines.some((l) => /clashes with your calendar/.test(l)), tight.lines.join('\n'));
});

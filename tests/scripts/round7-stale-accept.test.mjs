// Stale close-outs (lib/shared/after-apply.mjs staleSplit and the stale command, scripts/after-apply.mjs stale):
// a burst of stale rows closes the oldest stale_max_per_run a run and proposes the rest; interviews and offers are only
// proposed; `stale --accept <tracker#|all>` closes proposals through set-status.mjs. The runner is a fake, so no
// set-status.mjs runs. --accept is refused with --scheduled and in an unattended run, and the digest hint is never shown
// on an interview or offer. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../scripts/after-apply.mjs';
import { afterApply, emptyStore, staleAcceptRefusal, staleSplit, zonedMs } from '../../lib/shared/after-apply.mjs';

const TZ = 'America/Los_Angeles';

test('staleSplit closes the oldest closable rows up to the cap; interviews, offers and rows with no log are proposals', () => {
  const rows = [
    { num: '1', company: 'A', status: 'Applied', lastDate: '2026-09-04', fromLog: true, days: 90, limit: 45 },
    { num: '2', company: 'B', status: 'Applied', lastDate: '2026-09-01', fromLog: true, days: 93, limit: 45 },
    { num: '3', company: 'C', status: 'Responded', lastDate: '2026-09-02', fromLog: true, days: 92, limit: 21 },
    { num: '4', company: 'D', status: 'Assessment', lastDate: '2026-09-03', fromLog: true, days: 91, limit: 21 },
    { num: '5', company: 'E', status: 'Interview', lastDate: '2026-08-01', fromLog: true, days: 120, limit: 30 },
    { num: '6', company: 'F', status: 'Offer', lastDate: '2026-08-01', fromLog: true, days: 120, limit: 30 },
    { num: '7', company: 'G', status: 'Applied', lastDate: '2026-08-01', fromLog: false, days: 120, limit: 45 },
  ];
  const { close, propose } = staleSplit(rows, 3);
  assert.deepEqual(close.map((r) => r.num), ['2', '3', '4']);
  assert.deepEqual(propose.map((r) => r.num).sort(), ['1', '5', '6', '7']);
  assert.match(propose.find((r) => r.num === '1').why, /4 rows look stale at once \(limit 3 a run\)/);
  assert.match(propose.find((r) => r.num === '5').why, /closed only by you/);
  assert.match(propose.find((r) => r.num === '7').why, /no status history/);
  assert.deepEqual(staleSplit(rows, 0).close, []);
});

test('the shared stale command lists, accepts one by number (an interview included) or all but interviews and offers', () => {
  const nowMs = zonedMs('2026-12-12', '09:00', TZ);
  const tracker = [
    { num: '11', company: 'Old Co', status: 'Applied', lastDate: '2026-09-01', fromLog: false },
    { num: '12', company: 'Iv Co', status: 'Interview', lastDate: '2026-09-01', fromLog: true },
    { num: '13', company: 'Fresh Co', status: 'Applied', lastDate: '2026-12-01', fromLog: true },
  ];
  const list = afterApply('stale', { store: emptyStore(), nowMs, tz: TZ, tracker });
  assert.deepEqual(list.statusChanges, []);
  assert.equal(list.lines.filter((l) => /^stale: #1[12] /.test(l)).length, 2);
  const all = afterApply('stale', { store: emptyStore(), nowMs, tz: TZ, tracker, input: { accept: 'all' } });
  assert.deepEqual(all.statusChanges.map((c) => [c.num, c.status]), [['11', 'Rejected']]);
  assert.match(all.statusChanges[0].note, /closed on your accept/);
  const one = afterApply('stale', { store: emptyStore(), nowMs, tz: TZ, tracker, input: { accept: '12' } });
  assert.deepEqual(one.statusChanges.map((c) => c.num), ['12']);
  const fresh = afterApply('stale', { store: emptyStore(), nowMs, tz: TZ, tracker, input: { accept: '13' } });
  assert.deepEqual(fresh.statusChanges, []);
  assert.match(fresh.lines.join('\n'), /#13 is not a stale row; nothing changed/);
});

test('after-apply.mjs stale --accept closes through set-status.mjs; --accept is refused elsewhere or with a bad value', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'r7-stale-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\n');
  writeFileSync(join(root, 'data', 'applications.md'), ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', '| 2 | 2026-09-01 | Contoso Analytics | Analyst Intern | 3.9/5 | Applied | no | none | |', ''].join('\n'));
  const calls = [];
  const lines = [];
  const run = (argv) => main([...argv, '--root', root, '--data-dir', join(root, 'data'), '--today', '2026-12-03'], { say: (l) => lines.push(String(l)), runner: async (a, o) => (calls.push({ a, cwd: o.cwd }), { code: 0 }) });
  await run(['stale']);
  assert.deepEqual(calls, []);
  assert.ok(lines.some((l) => /^stale: #2 Contoso Analytics/.test(l)), lines.join('\n'));
  await run(['stale', '--accept', '2']);
  assert.deepEqual(calls.map((c) => c.a.slice(0, 4)), [['set-status.mjs', '--row', '2', 'Rejected']]);
  assert.equal(calls[0].cwd, root);
  await assert.rejects(run(['due', '--accept', '2']), /--accept goes with stale/);
  await assert.rejects(run(['stale', '--accept', 'some']), /--accept goes with stale/);
});

test('the due digest hints stale --accept on a capped row but never on an interview or offer proposal', () => {
  const nowMs = zonedMs('2026-12-12', '09:00', TZ);
  const tracker = [
    ...Array.from({ length: 4 }, (_, i) => ({ num: String(40 + i), company: `Old ${i}`, status: 'Applied', lastDate: `2026-09-0${i + 1}`, fromLog: true })),
    { num: '50', company: 'Iv Co', status: 'Interview', lastDate: '2026-08-01', fromLog: true },
    { num: '51', company: 'Offer Co', status: 'Offer', lastDate: '2026-08-01', fromLog: true },
  ];
  const due = afterApply('due', { store: emptyStore(), nowMs, tz: TZ, tracker });
  const staleLines = due.lines.filter((l) => /^stale: .*looks stale/.test(l));
  assert.ok(staleLines.some((l) => /Old 3.*stale --accept 43;/.test(l)), staleLines.join('\n'));
  const closedByUser = staleLines.filter((l) => /Iv Co|Offer Co/.test(l));
  assert.equal(closedByUser.length, 2, staleLines.join('\n'));
  assert.ok(closedByUser.every((l) => !/--accept/.test(l)), closedByUser.join('\n'));
});

test('staleAcceptRefusal refuses --scheduled and every unattended context, and allows an interactive session', () => {
  assert.equal(staleAcceptRefusal({}, {}), null);
  assert.equal(staleAcceptRefusal({}, { CLAUDE_CODE_ENTRYPOINT: 'cli' }), null);
  assert.match(staleAcceptRefusal({ scheduled: true }, {}), /^refused: .*never runs in a scheduled or unattended run/);
  for (const env of [{ CAREER_OPS_SCHEDULED: '1' }, { CAREER_OPS_SCHEDULED_CLAUDE: '1' }, { CAREER_OPS_HEADLESS: '1' }, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }]) {
    assert.ok(staleAcceptRefusal({}, env), JSON.stringify(env));
  }
});

test('after-apply.mjs stale --accept is refused with --scheduled or in a scheduled run, exits 3 and changes nothing', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'r7-stale-refuse-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Los_Angeles\npresets: []\n');
  writeFileSync(join(root, 'data', 'applications.md'), ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|', '| 2 | 2026-09-01 | Contoso Analytics | Analyst Intern | 3.9/5 | Applied | no | none | |', ''].join('\n'));
  const calls = [];
  const lines = [];
  const run = (argv, env) => main([...argv, '--root', root, '--data-dir', join(root, 'data'), '--today', '2026-12-03'], { env, say: (l) => lines.push(String(l)), runner: async (a) => (calls.push(a), { code: 0 }) });
  assert.equal(await run(['stale', '--accept', '2', '--scheduled'], {}), 3);
  assert.equal(await run(['stale', '--accept', 'all'], { CAREER_OPS_SCHEDULED: '1' }), 3);
  assert.deepEqual(calls, []);
  assert.equal(lines.filter((l) => /^after-apply: refused: .*stale --accept never runs/.test(l)).length, 2, lines.join('\n'));
  assert.equal(await run(['stale', '--scheduled'], {}), 0, 'listing alone is not refused');
  assert.ok(lines.some((l) => /^stale: #2 Contoso Analytics/.test(l)), lines.join('\n'));
  assert.deepEqual(calls, []);
});

// lib/shared/board-proposals.mjs addSweepBoards: when the weekly cap of 25 is already used up, the boards that passed
// the audit were held by the cap, so the line must say so with their count, never "no board passed the audit". Runs
// over a real portals.yml in a temp folder with the real portals-block module. No network.
//
// Run:  node --test --test-concurrency=1 tests/shared/board-proposals-cap-line.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUTO_ADD_WEEKLY_CAP, addSweepBoards, sweepLedgerText } from '../../lib/shared/board-proposals.mjs';
import * as portalsBlock from '../../lib/shared/portals-block.mjs';
import { portalsTextProblem } from '../../lib/portals-check.mjs';

const TODAY = '2026-12-05';
const PORTALS = '# mine\ntracked_companies:\n  - name: Mine\n    careers_url: https://jobs.lever.co/mine\n';
const prop = (company, slug, verdict = 'ok') => ({ company, kind: 'greenhouse', key: `greenhouse:${slug}`, careers_url: `https://job-boards.greenhouse.io/${slug}`, matches: 3, titles: [], locations: [], sources: [], audit: { verdict, count: 10, detail: '' } });

function withLedger(ledgerText, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'pack-sweep-cap-'));
  try {
    const portalsFile = join(dir, 'portals.yml');
    const ledgerFile = join(dir, 'sweep-added.tsv');
    writeFileSync(portalsFile, PORTALS);
    writeFileSync(ledgerFile, ledgerText);
    const add = (proposals) => addSweepBoards({ ledgerFile, portalsFile, proposals, blocked: [], today: TODAY, tag: 'student-pack', portalsBlock, validate: portalsTextProblem });
    return fn({ add, read: () => readFileSync(portalsFile, 'utf8'), ledger: () => readFileSync(ledgerFile, 'utf8') });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const full = sweepLedgerText('', Array.from({ length: AUTO_ADD_WEEKLY_CAP }, (_, i) => prop(`Old ${i}`, `old${i}`)), '2026-12-02');

test('cap line: a used-up weekly cap says the cap held the passing boards, with their count, and changes nothing', () => {
  withLedger(full, ({ add, read, ledger }) => {
    const res = add([prop('Kestrel Data', 'kestreldata'), prop('Lumen Freight', 'lumen'), prop('Empty Co', 'emptyco', 'empty')]);
    assert.deepEqual(res.added, []);
    assert.equal(res.line, `ats-sweep: weekly cap of ${AUTO_ADD_WEEKLY_CAP} reached (${AUTO_ADD_WEEKLY_CAP} added in the last 7 days); 2 board(s) passed the audit and were held by the cap`);
    assert.doesNotMatch(res.line, /no board passed/);
    assert.equal(read(), PORTALS);
    assert.equal(ledger(), full);
  });
});

test('cap line: a used-up cap with no eligible board still says no board passed the audit', () => {
  withLedger(full, ({ add }) => {
    assert.equal(add([prop('Empty Co', 'emptyco', 'empty')]).line, 'ats-sweep: no board passed the audit with 2 or more matches this week');
  });
});

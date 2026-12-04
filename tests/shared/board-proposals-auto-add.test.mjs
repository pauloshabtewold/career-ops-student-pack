// lib/shared/board-proposals.mjs auto-add: pickAutoAdds (the 25-a-week cap, the blacklist by name and by domain, the
// sweep-added ledger that keeps a deleted board from coming back) and addSweepBoards over a real portals.yml in a temp
// folder with the real portals-block module: a run that adds nothing, keeps a flow-style list or is refused by the
// validator leaves portals.yml byte-identical. No network.
//
// Run:  node --test --test-concurrency=1 tests/shared/board-proposals-auto-add.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { AUTO_ADD_WEEKLY_CAP, SWEEP_BLOCK, addSweepBoards, blacklistDomains, blacklistNames, domainBlocked, parseSweepLedger, pickAutoAdds, proposeBoards, sweepLedgerText } from '../../lib/shared/board-proposals.mjs';
import * as portalsBlock from '../../lib/shared/portals-block.mjs';
import { portalsTextProblem } from '../../lib/portals-check.mjs';

const TODAY = '2026-12-05';
const prop = (company, slug, { verdict = 'ok', matches = 3, kind = 'greenhouse' } = {}) => ({
  company,
  kind,
  key: `${kind}:${slug}`,
  careers_url: kind === 'workday' ? `https://${slug}.wd5.myworkdayjobs.com/External` : `https://job-boards.greenhouse.io/${slug}`,
  matches,
  titles: [],
  locations: [],
  sources: [],
  audit: { verdict, count: 10, detail: '' },
});
const many = (n, from = 0) => Array.from({ length: n }, (_, i) => prop(`Company ${from + i}`, `co${from + i}`));
const ledgerRows = (n, date) => Array.from({ length: n }, (_, i) => ({ date, key: `greenhouse:old${i}`, company: `Old ${i}`, careers_url: `https://job-boards.greenhouse.io/old${i}` }));

const BLACKLIST = [
  '| Company | Since | Scope | Reason |',
  '|---------|-------|-------|--------|',
  '| Acme Corp | 2026-01-15 | company | example |',
  '| ibm.com | 2026-03-01 | domain | example |',
  '| Globex |  |  | blank scope means company |',
].join('\n');

test('auto-add: at most 25 boards in any 7 days, counting the ledger rows dated in the last 7 days only', () => {
  assert.equal(AUTO_ADD_WEEKLY_CAP, 25);
  assert.equal(pickAutoAdds({ proposals: many(40), ledger: [], today: TODAY }).length, 25);
  assert.equal(pickAutoAdds({ proposals: many(40), ledger: ledgerRows(20, '2026-11-30'), today: TODAY }).length, 5);
  assert.equal(pickAutoAdds({ proposals: many(40), ledger: ledgerRows(25, '2026-12-01'), today: TODAY }).length, 0);
  assert.equal(pickAutoAdds({ proposals: many(40), ledger: ledgerRows(25, '2026-11-28'), today: TODAY }).length, 25, 'rows 7 or more days old free their places');
});

test('auto-add: only audited ok or small boards with 2 or more matches are picked', () => {
  const proposals = [prop('Ok', 'ok'), prop('Small', 'small', { verdict: 'small' }), prop('Empty', 'empty', { verdict: 'empty' }), prop('One', 'one', { matches: 1 }), { ...prop('Unaudited', 'un'), audit: null }];
  assert.deepEqual(pickAutoAdds({ proposals, today: TODAY }).map((p) => p.company), ['Ok', 'Small']);
});

test('auto-add: the blacklist is honoured by company name and, for domain rows, by host suffix', () => {
  assert.deepEqual(blacklistNames(BLACKLIST), ['Acme Corp', 'Globex']);
  assert.deepEqual(blacklistDomains(BLACKLIST), ['ibm.com']);
  assert.equal(domainBlocked('https://jobs.ibm.com/x', ['ibm.com']), true);
  assert.equal(domainBlocked('https://ibm.com/', ['ibm.com']), true);
  assert.equal(domainBlocked('https://notibm.com/', ['ibm.com']), false);
  const proposals = [prop('ACME corp.', 'acme'), prop('IBM', 'ibm', { kind: 'workday' }), prop('Globex', 'globex'), prop('Kestrel Data', 'kestrel')];
  proposals[1].careers_url = 'https://careers.ibm.com/jobs';
  const picked = pickAutoAdds({ proposals, today: TODAY, blocked: blacklistNames(BLACKLIST), blockedDomains: blacklistDomains(BLACKLIST) });
  assert.deepEqual(picked.map((p) => p.company), ['Kestrel Data']);
  // proposeBoards drops an offer whose posting host sits under a blocked domain; a domain row is no name, so it never
  // blocks the company IBM by the name "ibmcom".
  const offers = [
    { company: 'IBM', title: 'Intern', url: 'https://ibm.wd5.myworkdayjobs.com/External/job/1' },
    { company: 'IBM', title: 'Intern', url: 'https://job-boards.greenhouse.io/ibmresearch/jobs/1' },
    { company: 'Kestrel Data', title: 'Intern', url: 'https://job-boards.greenhouse.io/kestreldata/jobs/2' },
  ];
  const domainOffer = { company: 'Hosted', title: 'Intern', url: 'https://jobs.lever.co/hosted/1' };
  assert.deepEqual(proposeBoards({ offers: [...offers, domainOffer], blocked: blacklistNames(BLACKLIST), blockedDomains: ['lever.co'] }).map((p) => p.company), ['IBM', 'IBM', 'Kestrel Data']);
});

test('auto-add: a board in the ledger is never picked again, by key or by company name', () => {
  const ledger = parseSweepLedger(sweepLedgerText('', [prop('Kestrel Data', 'kestreldata')], '2026-10-01'));
  const again = [prop('Kestrel Data', 'kestreldata'), prop('kestrel data', 'kestrel-new'), prop('Lumen Freight', 'lumen')];
  assert.deepEqual(pickAutoAdds({ proposals: again, ledger, today: TODAY }).map((p) => p.company), ['Lumen Freight']);
});

function sweepFolder(portals, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'pack-sweep-add-'));
  try {
    const portalsFile = join(dir, 'portals.yml');
    const ledgerFile = join(dir, 'sweep-added.tsv');
    if (portals !== null) writeFileSync(portalsFile, portals);
    const add = (proposals, extra = {}) => addSweepBoards({ ledgerFile, portalsFile, proposals, blocked: [], today: TODAY, tag: 'student-pack', portalsBlock, validate: portalsTextProblem, ...extra });
    return fn({ portalsFile, ledgerFile, add, read: () => readFileSync(portalsFile, 'utf8') });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const PORTALS = '# mine\ntracked_companies:\n  - name: Mine\n    careers_url: https://jobs.lever.co/mine\n\nlocation_filter:\n  allow: ["USA"]\n';

test('auto-add: a board the user deleted from the block is never re-added, and that run leaves portals.yml byte-identical', () => {
  sweepFolder(PORTALS, ({ add, read, ledgerFile, portalsFile }) => {
    const first = add([prop('Kestrel Data', 'kestreldata'), prop('Lumen Freight', 'lumen')]);
    assert.deepEqual(first.added.map((p) => p.company), ['Kestrel Data', 'Lumen Freight']);
    assert.deepEqual(yaml.load(read()).tracked_companies.map((c) => c.name), ['Kestrel Data', 'Lumen Freight', 'Mine']);
    assert.deepEqual(parseSweepLedger(readFileSync(ledgerFile, 'utf8')).map((r) => r.key), ['greenhouse:kestreldata', 'greenhouse:lumen']);
    // The user deletes the Kestrel Data lines from the block by hand.
    const edited = read().replace(/ {2}- name: "Kestrel Data"\n {4}careers_url: \S+\n {4}enabled: true\n/, '');
    writeFileSync(portalsFile, edited);
    const ledgerBefore = readFileSync(ledgerFile, 'utf8');
    const again = add([prop('Kestrel Data', 'kestreldata'), prop('Lumen Freight', 'lumen')]);
    assert.deepEqual(again.added, []);
    assert.match(again.line, /no board passed the audit/);
    assert.equal(read(), edited, 'portals.yml byte-identical');
    assert.equal(readFileSync(ledgerFile, 'utf8'), ledgerBefore);
  });
});

test('auto-add: the kept path (a flow-style list) and the no-change path leave portals.yml byte-identical and the ledger unwritten', () => {
  const flow = 'tracked_companies: [{ name: Mine, careers_url: "https://jobs.lever.co/mine" }]\n';
  sweepFolder(flow, ({ add, read, ledgerFile }) => {
    const res = add([prop('Kestrel Data', 'kestreldata')]);
    assert.deepEqual(res.added, []);
    assert.match(res.line, /not a block list the sweep can extend/);
    assert.equal(read(), flow);
    assert.equal(existsSync(ledgerFile), false);
  });
  sweepFolder(PORTALS, ({ add, read, ledgerFile }) => {
    const res = add([prop('Empty Co', 'emptyco', { verdict: 'empty' })]);
    assert.deepEqual(res.added, []);
    assert.equal(read(), PORTALS);
    assert.equal(existsSync(ledgerFile), false);
  });
});

test('auto-add: a validator refusal leaves portals.yml byte-identical and adds nothing to the ledger', () => {
  sweepFolder(PORTALS, ({ add, read, ledgerFile }) => {
    const res = add([prop('Kestrel Data', 'kestreldata')], { validate: () => 'refused for the test' });
    assert.deepEqual(res.added, []);
    assert.equal(res.line, 'ats-sweep: portals.yml not changed (refused for the test); 1 board(s) not added');
    assert.equal(read(), PORTALS);
    assert.equal(existsSync(ledgerFile), false);
  });
});

test('auto-add: a column-0 tracked_companies list gets the block at column 0 and still parses with every entry', () => {
  const col0 = 'tracked_companies:\n- name: A\n  careers_url: https://jobs.lever.co/a\n- name: B\n  careers_url: https://jobs.lever.co/b\n';
  sweepFolder(col0, ({ add, read }) => {
    assert.equal(add([prop('Kestrel Data', 'kestreldata')]).added.length, 1);
    assert.equal(add([prop('Lumen Freight', 'lumen')]).added.length, 1);
    assert.deepEqual(yaml.load(read()).tracked_companies.map((c) => c.name), ['Kestrel Data', 'Lumen Freight', 'A', 'B']);
    assert.match(read(), new RegExp(`^# student-pack:start ${SWEEP_BLOCK}$`, 'm'));
  });
});

test('auto-add: a missing portals.yml adds nothing and writes no file', () => {
  sweepFolder(null, ({ add, portalsFile, ledgerFile }) => {
    assert.match(add([prop('Kestrel Data', 'kestreldata')]).line, /portals.yml is missing/);
    assert.equal(existsSync(portalsFile), false);
    assert.equal(existsSync(ledgerFile), false);
  });
});

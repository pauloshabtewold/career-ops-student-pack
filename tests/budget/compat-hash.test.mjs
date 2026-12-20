import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { PACK_ROOT } from '../helpers/budget-harness.mjs';
import { compare } from '../../lib/semver.mjs';

const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

// A scratch copy of the pack (without .git and node_modules) so edits never touch the real tree.
function scratchPack() {
  const dir = mkdtempSync(join(tmpdir(), 'pack-compat-'));
  cpSync(PACK_ROOT, dir, { recursive: true, filter: (src) => !/[\\/](\.git|node_modules)([\\/]|$)/.test(src.slice(PACK_ROOT.length)) });
  symlinkSync(join(PACK_ROOT, 'node_modules'), join(dir, 'node_modules'));
  return dir;
}
const compat = (dir, ...args) => spawnSync(process.execPath, [join(dir, 'scripts', 'compat-hash.mjs'), ...args], { cwd: dir, encoding: 'utf8' });

// M-002-S21
test('M-002-S21 shipped compat.json carries the contract and the budget.mjs hash', () => {
  const c = JSON.parse(readFileSync(join(PACK_ROOT, 'compat.json'), 'utf8'));
  // The canary raises max; min only moves by hand, so only min is pinned and max must stay a release at or above it.
  assert.deepEqual({ ...c.upstream, max: undefined }, { min: '1.38.0', max: undefined, tag_prefix: 'career-ops-v' });
  assert.match(c.upstream.max, /^\d+\.\d+\.\d+$/);
  assert.ok(compare(c.upstream.max, c.upstream.min) >= 0, `max ${c.upstream.max} below min ${c.upstream.min}`);
  assert.deepEqual(c.pipelineSections, ['Pending', 'Flagged', 'Skipped', 'Processed']);
  assert.deepEqual(c.lockProtocol, { suffix: '.lock', owner: 'owner.json', recover: '.lock.recover' });
  assert.deepEqual([...c.cliContracts['audit-portals']].sort(), ['--baseline', '--file', '--json', '--summary']);
  assert.deepEqual(
    { ...c.cliContracts, 'audit-portals': [] },
    {
      'check-liveness': ['--no-fallback', '--file', '--no-record'],
      'set-status': ['--row', '--note', '--dry-run'],
      'update-system': ['check', 'apply --confirm', 'dismiss --version'],
      doctor: ['--json'],
      'audit-portals': [],
      plugins: ['run', 'trust', 'enable', 'remove'],
    },
  );
  assert.equal(c.budgetSha256, sha(join(PACK_ROOT, 'scripts', 'budget.mjs')));
});

test('M-002-S21 compat-hash --check passes on the shipped tree', () => {
  const r = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'compat-hash.mjs'), '--check'], { cwd: PACK_ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('M-002-S21 compat-hash --check exits 1 after a one-byte change to budget.mjs', () => {
  const dir = scratchPack();
  try {
    assert.equal(compat(dir, '--check').status, 0);
    appendFileSync(join(dir, 'scripts', 'budget.mjs'), ' ');
    assert.equal(compat(dir, '--check').status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M-002-S21 compat-hash --write rewrites only budgetSha256, keeping key order and 2-space formatting', () => {
  const dir = scratchPack();
  try {
    const file = join(dir, 'compat.json');
    const before = readFileSync(file, 'utf8');
    appendFileSync(join(dir, 'scripts', 'budget.mjs'), '\n');
    assert.equal(compat(dir, '--write').status, 0);
    const after = readFileSync(file, 'utf8');
    const oldHash = JSON.parse(before).budgetSha256;
    const newHash = sha(join(dir, 'scripts', 'budget.mjs'));
    assert.notEqual(oldHash, newHash);
    assert.equal(after, before.replace(oldHash, newHash));
    assert.equal(JSON.parse(after).budgetSha256, newHash);
    assert.equal(compat(dir, '--check').status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// M-001-S13-vuak keep: the usage cap lives in lib/shared/usage-cap.mjs, so scripts/budget.mjs and its pinned hash stay
// byte-identical to the reviewed tree. The pin moves only with a deliberate budget change: phase 4 outreach (owner
// decision 2026-11-29) added email_per_day, the two hourly LinkedIn read limits, one active contact per company per
// channel, the LinkedIn guard and the not_before wait (was 3344ffb0fb6525a4...); the phase 4 review fixes added, as a
// plan reading (lead decision 2026-12-03), the acknowledgement for the fresh-search read, LinkedIn posting opens in the
// LinkedIn group, the second-referral-ask refusal, the outreach-only email cap and the send window
// (was c81676705cbf63ff...); the lead-decision notes on the email cap and the acknowledgement (was 4a2da58fb67c7b9c...,
// then 777d85f879ce72df...). Rework phase 2 removed the score_floor ceiling and its submit check (owner decision
// 2026-11-30); with both phases merged the pin is this file's combined hash (phase 2 alone was 9e0188ad...,
// phase 4 alone 7984e9c0...). The session-commit OK (owner decision 2026-12-07: answers a session adds after the batch
// approval need the owner's OK on the filled form) added the apply.form_ok log row (was 512f8233d182d703...). Approved
// LinkedIn sends made by an agent in the student's own Chrome (owner decision 2026-12-07: no automation Chrome) added
// the linkedin.pending row and its pairing check (was 6108c10bfffb6201...). The same send gate for approved emails
// (scripts/mail-send.mjs) added the gmail.send / apply.followup pairing after gmail.pending (was c1589598b97e88e1...).
// The automation Chrome retirement (owner decision 2026-12-07) changed comments only: they name apply-gate.mjs,
// applied.mjs and mail-send.mjs as the loggers of the pre-click rows instead of the deleted chrome.mjs and
// gmail-chrome.mjs (was cd20af7942f894ad...). The interviewer exemption (next plan M-003, PD-018: an approved item with
// interviewer=1 to an interviewer recorded in data/after-apply.json skips contacts_per_company and the one active contact
// per company rule) moved it again (was afd0197d5c18eae8...). The M-003 review fix refusing an item past its expires
// time (an interviewer intro after the round started) moved it once more (was 216e90bdc88837f9...).
// The refusal of an intro written for a round that has since moved moved it again (was 023c290730252e22...).
// M-004's one-gate apply refusal (applyItemRefusal) merged with it moved it again (was bba0aa88c89fd4ec...).
// The M-004 review fix refusing apply.pending for a blocked item unless applied.mjs passes --user-clicked moved it
// again (was 094e5f26009a982b...).
// The submit approval as the session model's judgment of the reply (owner decision 2026-12-08: log apply.pending takes
// --go next to the reply, refuses a go the words contradict and marks the row go=1) moved it again (was 0492b535507196e6...).
// Fix-all 2026-12-08 G2 (ISS-04: a submit the student clicked is logged past a cap with over_cap=yes; DIF-065: the
// per-company and Easy Apply caps re-checked under the lock) moved it again (was 3a32abaa415db8e1...).
// Review fix 2026-12-08 G4 (OUT-01: a logged referral-ask send carries ask=1 and adds a referral-ask contacts row, so
// outreach-state never recommends a second ask) moved it again (was 20738026c83af96d...).
// Review fix 2026-12-09 round 3 G4 (O-01: a referral-link send carries kind=referral-link so outreach-day stops
// redrafting it; L-2: outreachRefusal exported for planRound) moved it again (was 6f62d9b91b9057b7...).
// Review fix 2026-12-10 G4 (OU-04: the linkedin.pending of a referral-ask item carries ask=1, so an unconfirmed ask
// counts as asked) moved it again (was e33a043187810c22...).
// Quality review qr-1b (QR1B-6: log apply.dropped ends a blocked item's wait without a submit) moved it again (was
// c70546867a91ef17...).
// Review fix 2026-12-14 g5 (AP-4: log apply.dropped takes any unsubmitted item, blocked or not, and refuses one whose
// submit click is still unconfirmed) moved it again (was 0f1a4d0e7a29ea83...).
// Review fix 2026-12-14 g6 (AI-2: linkedin.skipped and linkedin.closed rows for an item the profile page refused, and a
// closed item counts as used) moved it again (was cdfd09c1a97d7235...).
// Quality review 2026-12-14 qr-1b (QR1B-4: log apply.pending refuses a dropped item, blocked first or not, unless the
// student clicked Submit themselves) moved it again (was 1de858ba089e1afb...).
// Review fix 2026-12-15 g3 (AI-3: log outreach.withdrawn takes an outreach item back before it is sent, and a withdrawn
// item counts as used) moved it again (was 987e6e1c8901f5aa...).
// Quality review 2026-12-15 qr-1b (QR1B-2: log linkedin.connected records a person already connected when their
// connection request is closed, with no accepted request) moved it again (was 1ba7dd4706876473...).
// Round-2 review fix 2026-12-15 (the one-active-contact check uses holdsCompany with outreach.invite_release_days, as the
// planner does) moved it again (was 5e3361183bed3469...); dropping the then-unused closedStage import moved it once
// more (was 75c811747e6c5485...).
// Round-4 resume/apply fix 2026-12-15 (the per-company cap, employer policies and track confirms match the company by
// companyKey, so a spelling variant shares one count) moved it again (was 1fa81d17a5371799...).
// Batch-2 fix 2026-12-16 (status lists apply.pending clicks never confirmed, blocked or dropped after 3 hours, so a
// session that stopped after the click is closed by hand; nothing is marked Applied) moved it again (was e1e229ea7edd4056...).
// The LinkedIn 24h fast lane (owner decision 2026-12-16: the linkedin.fast_lane_read kind with
// linkedin_fast_lane_reads_per_day and fast_lane_read_gap_s) moved it again (was bfb03bf9bd6125e0...).
// The Easy Apply filler (owner decision 2026-12-16: easy_apply_gap_s, a fixed spacing between Easy Apply jobs) moved it
// again (was cb2343a65acdaf7f...).
// The Easy Apply filler pacing (apply.easy_apply takes no random LinkedIn gap, easy_apply_gap_s waits only on a check of
// a filler item, and the log after the click never waits) moved it again (was 2ddf7bba185bd97f...).
// The fast-lane review fixes (fast_lane.easy_apply_per_day caps a filler item's check, a hand Easy Apply keeps the random
// LinkedIn gap and its next_allowed, and the catch-up ceiling comment describes the code) moved it again (was
// fd32e759bb6b0b84...).
// The hand-edit fixes (a mistyped limit tightens and its clamp is logged, an hourly read limit of 0 refuses, and log
// apply.pending re-checks the window, the filler cap and easy_apply_gap_s; no ceiling moved) moved it again (was
// d7aa2f1e2c7f4683...).
test('M-001-S13-vuak keep: scripts/budget.mjs and compat.json budgetSha256 stay byte-identical', () => {
  const PINNED = 'dcfc2bc39e7b761b33e75815002639c3d5bdbabbb8a9fe3a88c5e15b37337b23';
  assert.equal(sha(join(PACK_ROOT, 'scripts', 'budget.mjs')), PINNED);
  assert.equal(JSON.parse(readFileSync(join(PACK_ROOT, 'compat.json'), 'utf8')).budgetSha256, PINNED);
});

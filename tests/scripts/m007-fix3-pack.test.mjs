// M-007 fix round 3: jd-store saveIfAbsent never replaces saved job text (N3-1a), and fill-plan --replan is handled
// before the rank-queue rows are read (N3-10). Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import * as atsFields from '../../lib/ats-fields.mjs';
import * as jd from '../../lib/jd-store.mjs';
import * as fillPlan from '../../scripts/fill-plan.mjs';
import { autopilot, hourly } from '../../scripts/autopilot.mjs';
import { readBatch } from '../../lib/batch-file.mjs';
import { appendTsv } from '../../lib/tsv.mjs';
import { LOG_HEADER, row as logRow } from '../helpers/budget-harness.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';
import { echoReply } from '../helpers/tailor-stubs.mjs';

const GH = 'https://boards.greenhouse.io/examplerobotics/jobs/7401';
const words = (n, w = 'robotics') => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');
const POSTING = `Example Robotics hires a Software Engineering Intern. Requirements: Python, SQL, testing. ${words(90)}`;
const TRIAGE_TEXT = `Software Engineering Intern at Example Robotics.\nAbout the team: ${words(200, 'team')}\nRequirements: Python, SQL, testing.`;
function scratch(config = '') {
  const root = mkdtempSync(join(tmpdir(), 'pack-m007-fix3-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), `timezone: America/Chicago\nonboarding:\n  complete: true\n${config}`);
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\n');
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Experience\n- Software Intern, Example Robotics: built a Python tool\n\n## Skills\nPython, SQL\n');
  return { root, dataDir, paths: { root, dataDir, packRoot: PACK_ROOT }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function el(tag, attrs = {}, children = []) {
  const node = { tagName: tag.toUpperCase(), attrs, children, parentElement: null, required: false, placeholder: '', autocomplete: '' };
  node.id = attrs.id ?? '';
  node.name = attrs.name ?? '';
  node.type = attrs.type ?? (tag === 'input' ? 'text' : tag === 'button' ? 'submit' : tag);
  node.innerText = attrs.text ?? '';
  for (const c of children) c.parentElement = node;
  node.getAttribute = (k) => (k in attrs ? attrs[k] : null);
  const matches = (x, sel) => sel.split(',').map((s) => s.trim()).some((s) => {
    const m = /^([a-z]*)(?:#([\w-]+))?(?:\[(\w+)=(?:"([^"]*)"|([\w-]+))\])?$/.exec(s);
    if (!m) return false;
    if (m[1] && x.tagName !== m[1].toUpperCase()) return false;
    if (m[2] && x.attrs.id !== m[2]) return false;
    if (!m[3]) return true;
    const want = m[4] ?? m[5];
    return m[3] === 'type' ? x.type === want : x.attrs[m[3]] === want;
  });
  const all = (x) => x.children.flatMap((c) => [c, ...all(c)]);
  node.querySelectorAll = (sel) => all(node).filter((x) => matches(x, sel));
  node.querySelector = (sel) => node.querySelectorAll(sel)[0] ?? null;
  node.closest = (sel) => {
    for (let x = node; x; x = x.parentElement) if (matches(x, sel)) return x;
    return null;
  };
  node.contains = (other) => {
    for (let x = other; x; x = x.parentElement) if (x === node) return true;
    return false;
  };
  return node;
}
const input = (id, type = 'text', extra = {}) => el('input', { id, name: id, type, ...extra });

// M-007-fix3-N3-1a
test('M-007-fix3-N3-1a jd-store saveIfAbsent never replaces saved job text and saves when none is saved', () => {
  const r = scratch();
  try {
    assert.equal(typeof jd.saveIfAbsent, 'function', 'jd-store has saveIfAbsent');
    jd.save(r.dataDir, GH, TRIAGE_TEXT);
    jd.saveIfAbsent(r.dataDir, GH, POSTING);
    assert.equal(jd.load(r.dataDir, GH), TRIAGE_TEXT, 'the triage text stays');
    const other = 'https://boards.greenhouse.io/examplerobotics/jobs/7402';
    jd.saveIfAbsent(r.dataDir, other, POSTING);
    assert.equal(jd.load(r.dataDir, other), POSTING);
  } finally {
    r.cleanup();
  }
});

test('M-007-fix3-N3-10 fill-plan --replan is handled before the rank-queue rows are read', () => {
  const src = readFileSync(join(PACK_ROOT, 'scripts', 'fill-plan.mjs'), 'utf8');
  const main = src.slice(src.indexOf('async function main()'));
  assert.ok(main.indexOf('if (flags.replan)') >= 0 && main.indexOf('if (flags.replan)') < main.indexOf('defaultRows(paths'), 'the replan branch comes first');
  assert.ok(existsSync(join(PACK_ROOT, 'scripts', 'fill-plan.mjs')));
});

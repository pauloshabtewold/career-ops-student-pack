// M-007 fix round 2, N2-4: fill-plan keeps a posting with 3 empty form reads out as finish these yourself, with no model
// call. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { EMPTY_READ_TRIES, FIELDS_DIR, emptyReads, formFieldsFile, formGaveUp, recordEmptyRead } from '../../lib/ats-fields.mjs';
import { autopilot } from '../../scripts/autopilot.mjs';
import { fillPlans } from '../../scripts/fill-plan.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';

const URL = 'https://boards.greenhouse.io/examplerobotics/jobs/7101';
const TODAY = '2026-11-03';

function scratch(config = '') {
  const root = mkdtempSync(join(tmpdir(), 'pack-m007-fix2-forms-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'student.yml'), `timezone: America/Chicago\n${config}`);
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Skills\nPython\n');
  return { root, dataDir, paths: { root, dataDir, packRoot: PACK_ROOT }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('M-007-fix2-N2-4d fill-plan keeps a posting with 3 empty reads out as finish these yourself, with no model call', async () => {
  const r = scratch();
  try {
    for (let n = 0; n < 3; n++) recordEmptyRead(join(r.dataDir, FIELDS_DIR), URL);
    const said = [];
    let calls = 0;
    const res = await fillPlans({ paths: r.paths, rows: [{ url: URL, company: 'Example Robotics', role: 'Intern', score: 4.5, jobText: 'Example Robotics is hiring an intern to build Python tools for robots.' }], today: TODAY, deps: { headless: async () => { calls++; return { text: '' }; }, buildResume: async () => { calls++; return { code: 1 }; } }, say: (l) => said.push(l) });
    assert.equal(res.ready, 0);
    assert.equal(calls, 0, 'nothing was built or called');
    assert.ok(said.some((l) => /kept out: finish these yourself: no application form found in 3 reads/.test(l)), said.join('\n'));
  } finally {
    r.cleanup();
  }
});

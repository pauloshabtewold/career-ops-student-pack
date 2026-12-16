// scripts/flagged.mjs: list, resolve, drop and expire on the pipeline's Flagged section (M-001 S20, S21). The CLI runs as
// a child process against a temp root; fake companies and example hosts only, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRoot, runScript, line, pipelineText, rowsOf } from '../helpers/script-harness.mjs';
import { EXIT, EXPIRED_REASON, flaggedRows, rowId } from '../../scripts/flagged.mjs';
import { parsePipeline } from '../../lib/pipeline-md.mjs';

const TODAY = '2026-12-08';
const AGG = 'https://www.indeed.com/viewjob?jk=abc123';
const EMPLOYER = 'https://boards.greenhouse.io/examplerobotics/jobs/9001';

function setup(flagged, extra = {}) {
  const r = makeRoot();
  r.write('data/pipeline.md', pipelineText({ flagged, ...extra }));
  return r;
}
const flaggedCli = (r, args) => runScript('flagged', args, r, { today: TODAY });

// M-001-S20
test('M-001-S20 resolve URL --employer-url U moves the row to Pending with U as its URL and orig=URL in its note', () => {
  const r = setup([line(AGG, 'Example Robotics', 'Data Intern', 'Remote', 'flag=needs-url; flagged=2026-12-01; src=alerts')]);
  try {
    const [listed] = rowsOf(r.read('data/pipeline.md'), 'Flagged');
    const out = flaggedCli(r, ['resolve', '--id', rowId(listed), '--employer-url', EMPLOYER]);
    assert.equal(out.code, EXIT.ok, out.stdout + out.stderr);
    assert.match(out.stdout, /Example Robotics \| Data Intern moved to Pending/);
    const text = r.read('data/pipeline.md');
    assert.deepEqual(rowsOf(text, 'Flagged'), []);
    const [row] = rowsOf(text, 'Pending');
    assert.equal(row.url, EMPLOYER);
    assert.equal(row.notes.get('orig'), AGG);
    assert.equal(row.notes.get('src'), 'alerts');
    assert.equal(row.notes.has('flag'), false);
  } finally {
    r.cleanup();
  }
});

// PD-017: Flagged lists newest first.
test('M-001-S20 list prints the Flagged rows newest first with their age, and changes nothing', () => {
  const r = setup([
    line('https://jobs.example.com/b', 'Sample Labs', 'Lab Intern', 'Remote', 'flag=BROWSER; flagged=2026-12-05'),
    line('needs-url', 'Example Robotics', 'Data Intern', 'Remote', 'flag=needs-url; flagged=2026-12-01'),
  ]);
  try {
    const before = r.read('data/pipeline.md');
    const out = flaggedCli(r, ['list']);
    assert.equal(out.code, EXIT.ok);
    const lines = out.stdout.trim().split('\n');
    assert.match(lines[0], /Sample Labs .* flagged 2026-12-05 \(3 days\)/);
    assert.match(lines[1], /^- id [0-9a-f]{12} \| needs-url \| Example Robotics \| Data Intern \| needs-url \| flagged 2026-12-01 \(7 days\)$/);
    assert.match(lines[2], /2 row\(s\) waiting/);
    assert.equal(r.read('data/pipeline.md'), before);
  } finally {
    r.cleanup();
  }
});

test('M-001-S20 drop URL --reason moves the row to Skipped with that reason', () => {
  const r = setup([line(AGG, 'Example Robotics', 'Data Intern', 'Remote', 'flag=needs-url; flagged=2026-12-01')]);
  try {
    const out = flaggedCli(r, ['drop', AGG, '--reason', 'no employer posting found']);
    assert.equal(out.code, EXIT.ok);
    const [row] = rowsOf(r.read('data/pipeline.md'), 'Skipped');
    assert.equal(row.url, AGG);
    assert.equal(row.notes.get('reason'), 'no employer posting found');
  } finally {
    r.cleanup();
  }
});

// M-001-S21
test('M-001-S21 expire moves rows flagged more than 14 days ago to Skipped with the expired reason and stamps undated rows', () => {
  const r = setup([
    line('https://jobs.example.com/old', 'Example Robotics', 'Data Intern', 'Remote', 'flag=needs-url; flagged=2026-11-20'),
    line('https://jobs.example.com/edge', 'Sample Labs', 'Lab Intern', 'Remote', 'flag=needs-url; flagged=2026-11-24'),
    line('https://jobs.example.com/imported-long-ago', 'Sample Labs', 'Data Intern', 'Remote', 'flag=browser-jd; imported=2026-10-01'),
    line('https://jobs.example.com/undated', 'Demo Works', 'Design Intern', 'Remote', 'flag=BROWSER'),
  ]);
  try {
    const out = flaggedCli(r, ['expire']);
    assert.equal(out.code, EXIT.ok);
    assert.match(out.stdout, /1 row\(s\) moved to Skipped/);
    const text = r.read('data/pipeline.md');
    const skipped = rowsOf(text, 'Skipped');
    assert.deepEqual(skipped.map((x) => x.url), ['https://jobs.example.com/old']);
    assert.equal(skipped[0].notes.get('reason'), EXPIRED_REASON);
    const flagged = rowsOf(text, 'Flagged');
    assert.deepEqual(flagged.map((x) => x.url), ['https://jobs.example.com/edge', 'https://jobs.example.com/imported-long-ago', 'https://jobs.example.com/undated']);
    assert.equal(flagged[1].notes.get('flagged'), TODAY, 'an old imported= date never starts the 14 days; the row is stamped today');
    assert.equal(flagged[2].notes.get('flagged'), TODAY, 'an undated row starts its 14 days today');
  } finally {
    r.cleanup();
  }
});

test('M-001-S21 an expired row can still be resolved from Skipped', () => {
  const r = setup([], { skipped: [`- https://jobs.example.com/old | Example Robotics | Data Intern | Remote | note: flag=needs-url; reason=${EXPIRED_REASON}`] });
  try {
    const out = flaggedCli(r, ['resolve', 'https://jobs.example.com/old', '--employer-url', EMPLOYER]);
    assert.equal(out.code, EXIT.ok, out.stdout);
    const text = r.read('data/pipeline.md');
    assert.deepEqual(rowsOf(text, 'Skipped'), []);
    assert.equal(rowsOf(text, 'Pending')[0].url, EMPLOYER);
  } finally {
    r.cleanup();
  }
});

for (const [why, url] of [['an aggregator host', 'https://www.linkedin.com/jobs/view/4001'], ['a short link', 'https://go.vansh.nyc/abc'], ['a non-https URL', 'http://careers.example.com/jobs/1']]) {
  test(`M-001-S21 resolve refuses ${why} as the employer URL and leaves the row in Flagged`, () => {
    const r = setup([line(AGG, 'Example Robotics', 'Data Intern', 'Remote', 'flag=needs-url; flagged=2026-12-01')]);
    try {
      const before = r.read('data/pipeline.md');
      const out = flaggedCli(r, ['resolve', AGG, '--employer-url', url]);
      assert.equal(out.code, EXIT.refused);
      assert.match(out.stdout, /refused \(employer URL refused/);
      assert.equal(r.read('data/pipeline.md'), before);
    } finally {
      r.cleanup();
    }
  });
}

test('resolve refuses an employer URL already in the pipeline, and an unknown row', () => {
  const r = setup([line(AGG, 'Example Robotics', 'Data Intern', 'Remote', 'flag=needs-url; flagged=2026-12-01')], { pending: [line(EMPLOYER, 'Example Robotics', 'Data Intern')] });
  try {
    assert.equal(flaggedCli(r, ['resolve', AGG, '--employer-url', EMPLOYER]).code, EXIT.refused);
    assert.equal(flaggedCli(r, ['resolve', 'https://jobs.example.com/none', '--employer-url', 'https://careers.example.com/jobs/2']).code, EXIT.refused);
    assert.equal(flaggedCli(r, ['resolve', AGG]).code, EXIT.usage);
  } finally {
    r.cleanup();
  }
});

// Review S4: rows are addressed by id, so two needs-url rows never stand in for each other.
test('two needs-url rows are told apart by id: resolve moves only the named row, and the bare needs-url text is refused', () => {
  const r = setup([
    line('needs-url', 'Acme Corp', 'Data Intern', 'Remote', 'flag=needs-url; flagged=2026-12-01; imported=2026-12-01'),
    line('needs-url', 'Beta Labs', 'Lab Intern', 'Remote', 'flag=needs-url; flagged=2026-12-02; imported=2026-12-02'),
  ]);
  try {
    assert.equal(flaggedCli(r, ['resolve', 'needs-url', '--employer-url', EMPLOYER]).code, EXIT.refused);
    const flaggedNow = () => flaggedRows(parsePipeline(r.read('data/pipeline.md'))).map((x) => x.row);
    const beta = flaggedNow().find((x) => x.company === 'Beta Labs');
    const listed = flaggedCli(r, ['list']).stdout;
    assert.match(listed, new RegExp(`id ${rowId(beta)} \\| needs-url \\| Beta Labs`));
    const out = flaggedCli(r, ['resolve', '--id', rowId(beta), '--employer-url', EMPLOYER]);
    assert.equal(out.code, EXIT.ok, out.stdout);
    const text = r.read('data/pipeline.md');
    assert.deepEqual(rowsOf(text, 'Pending').map((x) => [x.company, x.url, x.notes.has('orig')]), [['Beta Labs', EMPLOYER, false]]);
    assert.deepEqual(flaggedNow().map((x) => x.company), ['Acme Corp']);
    assert.equal(flaggedCli(r, ['drop', '--id', 'ffffffffffff', '--reason', 'gone']).code, EXIT.refused);
  } finally {
    r.cleanup();
  }
});

test('a row id stays the same after expire stamps flagged= on the row', () => {
  const r = setup([line('https://jobs.example.com/x', 'Demo Works', 'Design Intern', 'Remote', 'flag=browser-jd; imported=2026-12-01')]);
  try {
    const before = rowId(rowsOf(r.read('data/pipeline.md'), 'Flagged')[0]);
    flaggedCli(r, ['expire']);
    const after = rowsOf(r.read('data/pipeline.md'), 'Flagged')[0];
    assert.equal(after.notes.get('flagged'), TODAY);
    assert.equal(rowId(after), before);
  } finally {
    r.cleanup();
  }
});

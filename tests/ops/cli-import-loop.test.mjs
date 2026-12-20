// CLI scripts whose own dynamic import leads back to them. While an entry script awaits main() at its top level the module
// has not finished loading, so an import() that statically imports the entry back waits for it forever: node warns
// "unsettled top-level await" and exits 13 with the rest of the run undone. Such an entry must not await runCli.
// Scratch roots and no model call or network: the one real CLI run triages a saved job description that has no file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PACK_ROOT } from '../helpers/script-harness.mjs';
import { TODAY, line, makeTriageRoot } from '../helpers/triage-harness.mjs';

const textOf = new Map();
const read = (file) => {
  if (!textOf.has(file)) textOf.set(file, readFileSync(file, 'utf8'));
  return textOf.get(file);
};
const targets = (file, re) => [...read(file).matchAll(re)].map((m) => resolve(dirname(file), m[1])).filter((f) => existsSync(f));
const staticImports = (file) => targets(file, /^(?:import|export)\b[^;]*?from\s+'(\.[^']+)'/gm);
const dynamicImports = (file) => targets(file, /\bimport\('(\.[^']+)'\)/g);
function reach(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const next of staticImports(file)) reach(next, seen);
  return seen;
}
// Every 'entry -> file with the import() -> its target' where the target statically imports the awaiting entry back.
function loops(entry) {
  if (!/^if \(isMain\(import\.meta\.url\)\)\s*(?:\{\s*)?await/m.test(read(entry))) return [];
  return [...reach(entry)].flatMap((file) => dynamicImports(file).filter((t) => t !== entry && reach(t).has(entry)).map((t) => [entry, file, t].map((f) => basename(f)).join(' -> ')));
}

test('no entry script awaits main() while a dynamic import leads back to it', () => {
  const entries = ['', 'scripts', 'tools'].flatMap((dir) => readdirSync(join(PACK_ROOT, dir)).filter((f) => f.endsWith('.mjs')).map((f) => join(PACK_ROOT, dir, f)));
  assert.ok(entries.length > 50, `${entries.length} scripts read`);
  assert.deepEqual(entries.flatMap(loops), []);
});

test('daily-triage.mjs --on-request without scheduled triage runs to its end and exits 0', () => {
  const r = makeTriageRoot({ config: 'automation: manual\n', pending: [line('local:jds/example-analyst.md', 'Example Robotics', 'Data Analyst Intern', 'Remote', '')] });
  try {
    const env = { ...process.env, CAREER_OPS_SCHEDULED: '', CAREER_OPS_HEADLESS: '', CLAUDE_CODE_ENTRYPOINT: '' };
    const res = spawnSync(process.execPath, [join(PACK_ROOT, 'scripts', 'daily-triage.mjs'), '--on-request', '--root', r.root, '--today', TODAY, '--claude', join(r.root, 'no-such-claude')], { encoding: 'utf8', env, timeout: 60000 });
    assert.doesNotMatch(res.stderr, /unsettled/);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(r.read('data/pipeline.md'), /fit unknown \(no job text\)/, res.stdout);
  } finally {
    r.cleanup();
  }
});

// What an entry script keeps without the await: its exit code, the usage line, a thrown error's text, and a non-zero code
// for a main that never settles.
test('runCli without await keeps the exit code and the error output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-cli-'));
  try {
    const lib = pathToFileURL(join(PACK_ROOT, 'lib', 'args.mjs')).href;
    const run = (body) => {
      const file = join(dir, 'entry.mjs');
      writeFileSync(file, `import { UsageError, runCli } from ${JSON.stringify(lib)};\nconst later = () => new Promise((done) => setTimeout(done, 5));\nrunCli(async () => { await later(); ${body} });\n`);
      return spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 60000 });
    };
    assert.equal(run('return 0;').status, 0);
    assert.equal(run('').status, 0);
    assert.equal(run('return 3;').status, 3);
    const usage = run("throw new UsageError('usage: entry.mjs');");
    assert.deepEqual([usage.status, usage.stderr.trim()], [2, 'usage: entry.mjs']);
    const broken = run("throw new Error('disk full');");
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /disk full/);
    const stuck = run('await new Promise(() => {});');
    assert.equal(stuck.status, 1, 'a main that never settles is not a success');
    assert.match(stuck.stderr, /stopped before it finished/);
    assert.deepEqual([run('process.exit(4);').status, run('process.exit(4);').stderr], [4, ''], 'a deliberate exit is left alone');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

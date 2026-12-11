// The upstream host keeps a returned posting only if its admission gate does (plugins.mjs admitPluginJobs,
// lib/admission-gate.mjs: the seen check, data/blacklist.md, the portals.yml title_filter and location_filter). The
// first-run cap has to count only the postings that gate keeps: counted before it, a list's newest rows in places the
// student filtered out filled the cap and the older rows that pass were seeded and never returned.
// The plugin runs as a copy in <upstream>/plugins.local/<id>/ and may not import upstream, so the gate runs in a child
// process with the upstream checkout as its working directory, the way the pack's fresh scan reads upstream filters.
// The same child also runs the pack's own prefilter rules (scripts/prefilter.mjs firstReadReasons: out-of-cycle term,
// grad year, level II, PhD, not early-career, dealbreakers, the student's locations), which drop many rows the upstream
// gate admits; counted, those rows filled the cap and the older rows that pass were seeded and never returned. The pack
// is found through STUDENT_PACK_ROOT (lib/ingest.mjs sets it), else <upstream>/student, its install place.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// <upstream>/plugins.local/github-lists/_admit.mjs -> <upstream>/
export const UPSTREAM_ROOT = fileURLToPath(new URL('../../', import.meta.url));
// The host abandons the hook 15 s after it starts and the reads stop at 11 s, so the gate gets what is left between them.
export const ADMIT_TIMEOUT_MS = 3000;
const MARK = 'GITHUB-LISTS-ADMIT ';
const GATE_FILES = ['lib/admission-gate.mjs', 'scan.mjs', 'lib/yaml-document.mjs'];

const PACK_MARK = 'GITHUB-LISTS-PACK ';
// argv is cut to [node] before the imports, so scan.mjs's and prefilter.mjs's main guards see no script argument and
// start nothing. The rows come on stdin; the answer is one marked line with the gate's reason per row (null for
// admitted) and, with a pack, one marked line with its prefilter reasons, or { error } when the pack could not be read.
const SCRIPT = [
  "import { existsSync, readFileSync } from 'node:fs';",
  "import { fileURLToPath } from 'node:url';",
  'const [rootUrl, packUrl, dataDir] = process.argv.slice(1);',
  'process.argv.length = 1;',
  "const rows = JSON.parse(readFileSync(0, 'utf8'));",
  "const { createAdmissionGate } = await import(new URL('lib/admission-gate.mjs', rootUrl).href);",
  "const { PORTALS_PATH } = await import(new URL('scan.mjs', rootUrl).href);",
  "const { loadYaml } = await import(new URL('lib/yaml-document.mjs', rootUrl).href);",
  "const config = PORTALS_PATH && existsSync(PORTALS_PATH) ? loadYaml(readFileSync(PORTALS_PATH, 'utf8')) || {} : {};",
  'const gate = createAdmissionGate({ config });',
  `process.stdout.write('${MARK}' + JSON.stringify(rows.map((r) => gate.check(r))) + '\\n');`,
  'if (packUrl) {',
  '  let pack;',
  '  try {',
  "    const { firstReadReasons } = await import(new URL('scripts/prefilter.mjs', packUrl).href);",
  '    pack = { reasons: await firstReadReasons(rows, { root: fileURLToPath(rootUrl), dataDir }) };',
  '  } catch (err) {',
  '    pack = { error: String(err?.message ?? err) };',
  '  }',
  `  process.stdout.write('${PACK_MARK}' + JSON.stringify(pack) + '\\n');`,
  '}',
].join('\n');

// The pack checkout whose prefilter rules the cap also counts over, or '' when none is found.
function findPack(root, packRoot) {
  const dir = packRoot ?? (process.env.STUDENT_PACK_ROOT || join(root, 'student'));
  return existsSync(join(dir, 'scripts', 'prefilter.mjs')) ? dir : '';
}

/**
 * The verdict for each row ({ title, url, company, location }): null when the upstream gate would admit it and the
 * pack's prefilter would keep it, else the gate's reason ('seen', 'blacklisted', 'title', 'location') or
 * 'prefilter: <reason>'. null when the gate cannot be read (no upstream beside the plugin, an upstream without these
 * modules, a broken portals.yml, a timeout); the caller then counts every row. A pack that cannot be read is logged and
 * leaves the gate's verdicts alone. dataDir holds student-cycle.json; packRoot replaces findPack's search (tests).
 */
export function upstreamAdmit(rows, { root = UPSTREAM_ROOT, timeoutMs = ADMIT_TIMEOUT_MS, spawn = spawnSync, packRoot, dataDir = join(root, 'data'), log } = {}) {
  if (!GATE_FILES.every((f) => existsSync(join(root, f)))) return null;
  const pack = findPack(root, packRoot);
  const args = [pathToFileURL(join(root, '/')).href, ...(pack ? [pathToFileURL(join(pack, '/')).href, dataDir] : [])];
  const res = spawn(process.execPath, ['--input-type=module', '-e', SCRIPT, ...args], { cwd: root, input: JSON.stringify(rows), encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
  if (res.error || res.status !== 0) return null;
  const lines = String(res.stdout ?? '').split('\n');
  const marked = (mark) => {
    const line = lines.filter((l) => l.startsWith(mark)).pop();
    try {
      return line ? JSON.parse(line.slice(mark.length)) : null;
    } catch {
      return null;
    }
  };
  const why = marked(MARK);
  if (!Array.isArray(why) || why.length !== rows.length) return null;
  if (!pack) return why;
  const own = marked(PACK_MARK);
  if (!Array.isArray(own?.reasons) || own.reasons.length !== rows.length) {
    log?.(`github-lists: the pack's prefilter rules could not be read (${own?.error ?? 'no answer'}), so the first-run cap counts the rows they drop`);
    return why;
  }
  return why.map((w, i) => w ?? (own.reasons[i] ? `prefilter: ${own.reasons[i]}` : null));
}

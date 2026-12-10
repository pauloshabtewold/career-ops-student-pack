// The upstream host keeps a returned posting only if its admission gate does (plugins.mjs admitPluginJobs,
// lib/admission-gate.mjs: the seen check, data/blacklist.md, the portals.yml title_filter and location_filter). The
// first-run cap has to count only the postings that gate keeps: counted before it, a list's newest rows in places the
// student filtered out filled the cap and the older rows that pass were seeded and never returned.
// The plugin runs as a copy in <upstream>/plugins.local/<id>/ and may not import upstream, so the gate runs in a child
// process with the upstream checkout as its working directory, the way the pack's fresh scan reads upstream filters.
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

// argv is cut to [node] before the imports, so scan.mjs's main guard sees no script argument and starts no scan. The rows
// come on stdin; the answer is one marked line with the gate's reason per row (null for admitted).
const SCRIPT = [
  "import { existsSync, readFileSync } from 'node:fs';",
  'const [rootUrl] = process.argv.slice(1);',
  'process.argv.length = 1;',
  "const rows = JSON.parse(readFileSync(0, 'utf8'));",
  "const { createAdmissionGate } = await import(new URL('lib/admission-gate.mjs', rootUrl).href);",
  "const { PORTALS_PATH } = await import(new URL('scan.mjs', rootUrl).href);",
  "const { loadYaml } = await import(new URL('lib/yaml-document.mjs', rootUrl).href);",
  "const config = PORTALS_PATH && existsSync(PORTALS_PATH) ? loadYaml(readFileSync(PORTALS_PATH, 'utf8')) || {} : {};",
  'const gate = createAdmissionGate({ config });',
  `process.stdout.write('${MARK}' + JSON.stringify(rows.map((r) => gate.check(r))) + '\\n');`,
].join('\n');

/**
 * The upstream gate's verdict for each row ({ title, url, company, location }): null when it would be admitted, else
 * the reason ('seen', 'blacklisted', 'title', 'location'). null when the gate cannot be read (no upstream beside the
 * plugin, an upstream without these modules, a broken portals.yml, a timeout); the caller then counts every row.
 */
export function upstreamAdmit(rows, { root = UPSTREAM_ROOT, timeoutMs = ADMIT_TIMEOUT_MS, spawn = spawnSync } = {}) {
  if (!GATE_FILES.every((f) => existsSync(join(root, f)))) return null;
  const res = spawn(process.execPath, ['--input-type=module', '-e', SCRIPT, pathToFileURL(join(root, '/')).href], { cwd: root, input: JSON.stringify(rows), encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
  if (res.error || res.status !== 0) return null;
  const line = String(res.stdout ?? '').split('\n').filter((l) => l.startsWith(MARK)).pop();
  try {
    const why = JSON.parse(line.slice(MARK.length));
    return Array.isArray(why) && why.length === rows.length ? why : null;
  } catch {
    return null;
  }
}

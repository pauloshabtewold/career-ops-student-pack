#!/usr/bin/env node
// Prints a preset's seed employers as upstream portals.yml tracked_companies, for
// `node audit-portals.mjs --json --file <this output>` and the monthly preset audit. watch_only and unverified are
// pack-only and not written. A seed marked unverified (lib/presets.mjs UNVERIFIED_PROVIDERS) is written with
// enabled: false under a comment line naming it, so nothing reads a host whose robots.txt and sign-in nobody has checked
// until someone enables it on purpose.
// Usage: preset-portals.mjs <preset-id>
import * as yaml from 'js-yaml';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { UNVERIFIED_NOTE, loadPreset } from '../lib/presets.mjs';

export function presetPortals(id) {
  const preset = loadPreset(id);
  const entries = preset.seed_employers.map(({ name, careers_url, watch_only: _w, unverified, ...rest }) => ({ name, careers_url, ...rest, enabled: unverified !== true }));
  const comments = preset.seed_employers.filter((e) => e.unverified === true).map((e) => `# ${String(e.name).replace(/[\r\n]+/g, ' ')}: ${UNVERIFIED_NOTE}\n`);
  return `${comments.join('')}${yaml.dump({ tracked_companies: entries }, { lineWidth: -1 })}`;
}

async function main() {
  const { command, positionals } = parseArgs(process.argv.slice(2), { flags: {} });
  if (!command || positionals.length) throw new UsageError('usage: preset-portals.mjs <preset-id>');
  process.stdout.write(presetPortals(command));
  return 0;
}

if (isMain(import.meta.url)) await runCli(main);

// Shared module. Source of truth: career-ops-student-pack lib/shared/portals-block.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Marked blocks in portals.yml: code writes only between '# <tag>:start <name>' and '# <tag>:end <name>', so every line
// the user wrote stays byte-unchanged and a block can be deleted by hand. The pack writes tag 'student-pack'; the
// personal repo writes 'career-ops-v2', so a personal reader never mistakes its blocks for pack install output.

import { readFileSync, renameSync, writeFileSync } from 'node:fs';

export function yamlBlockRe(name, tag = 'student-pack') {
  return new RegExp(`^([ \\t]*)# ${tag}:start ${name}\\r?\\n[\\s\\S]*?^[ \\t]*# ${tag}:end ${name}[ \\t]*(?=\\r?$)`, 'm');
}

// Inserts or replaces a marked block in portals.yml without touching anything else. A top-level key the user
// already owns (no markers) is left alone and reported, because a second copy of the key is invalid YAML.
export function upsertPortalsBlock(text, name, key, lines, tag = 'student-pack') {
  const wrap = (ind, body) => `${ind}# ${tag}:start ${name}\n${body}\n${ind}# ${tag}:end ${name}`;
  const re = yamlBlockRe(name, tag);
  const hit = re.exec(text);
  if (hit) {
    const ownsKey = new RegExp(`^${key}:`, 'm').test(hit[0]);
    const body = key === 'tracked_companies' && !ownsKey ? lines : [`${key}:`, ...lines];
    return { text: text.replace(re, (m, ind) => wrap(ind, body.join('\n'))), kept: false };
  }
  const keyRe = new RegExp(`^${key}:[ \\t]*(#[^\\n]*)?$`, 'm');
  if (key === 'tracked_companies') {
    const m = keyRe.exec(text);
    if (m) {
      const at = m.index + m[0].length;
      return { text: `${text.slice(0, at)}\n${wrap('  ', lines.join('\n'))}${text.slice(at)}`, kept: false };
    }
    // A second tracked_companies key is invalid YAML. upstream's example file and the first-run copy can carry the
    // empty flow form, which holds nothing to lose; any other flow-style value holds the student's entries.
    const empty = /^tracked_companies:[ \t]*\[[ \t]*\](?:[ \t]*(#[^\n]*))?$/m.exec(text);
    if (empty) {
      const head = `${text.slice(0, empty.index)}tracked_companies:${empty[1] ? ` ${empty[1]}` : ''}`;
      return { text: `${head}\n${wrap('  ', lines.join('\n'))}${text.slice(empty.index + empty[0].length)}`, kept: false };
    }
    if (/^tracked_companies:/m.test(text)) return { text, kept: true };
    return { text: `${text}${text && !text.endsWith('\n') ? '\n' : ''}${key}:\n${wrap('  ', lines.join('\n'))}\n`, kept: false };
  }
  if (new RegExp(`^${key}:`, 'm').test(text)) return { text, kept: true };
  return { text: `${text}${text && !text.endsWith('\n') ? '\n' : ''}${wrap('', `${key}:\n${lines.join('\n')}`)}\n`, kept: false };
}

// Lines between a block's markers, its own parent key line left out, so a writer can keep the entries already there.
export function blockLines(text, name, tag = 'student-pack') {
  const hit = yamlBlockRe(name, tag).exec(text);
  return hit ? hit[0].split(/\r?\n/).slice(1, -1).filter((l) => !/^[A-Za-z_][\w-]*:[ \t]*$/.test(l)) : [];
}

// portals.yml has several writers (the detached weekly sweep, interview reruns, research-sources, update.mjs, the user's
// editor). Reading at call time keeps lines written while a long sweep ran, and the temp file plus rename makes the write
// all-or-nothing, so a crash never leaves a truncated portals.yml. A lock would need every writer, the editor included,
// to honour it. lines may be a function of the text read at write time, so entries already in the block are kept from
// that text too. Returns { kept, changed }; a kept result writes nothing.
export function writePortalsBlockFile(path, name, parent, lines, tag = 'student-pack') {
  const before = readFileSync(path, 'utf8');
  const res = upsertPortalsBlock(before, name, parent, typeof lines === 'function' ? lines(before) : lines, tag);
  if (res.kept || res.text === before) return { kept: res.kept, changed: false };
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, res.text);
  renameSync(tmp, path);
  return { kept: false, changed: true };
}

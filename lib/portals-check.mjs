// The check a portals.yml writer runs on its new text before the rename: it must parse as YAML and its tracked_companies
// list must hold exactly the old entries plus the ones added. A block written at the wrong indent can parse yet end the
// list early, which only the count catches. lib/shared/portals-block.mjs takes it as writePortalsBlockFile's validate
// hook, because a shared module imports only node: builtins and this needs js-yaml.
import * as yaml from 'js-yaml';

const entryCount = (text) => {
  const list = yaml.load(text)?.tracked_companies;
  return Array.isArray(list) ? list.length : 0;
};
const firstLine = (err) => String(err?.message ?? err).split('\n')[0];

// null when `after` may be written, else the reason it may not.
export function portalsTextProblem(after, before, added) {
  let old;
  try {
    old = entryCount(before);
  } catch (err) {
    return `portals.yml does not parse as YAML now (${firstLine(err)})`;
  }
  let now;
  try {
    now = entryCount(after);
  } catch (err) {
    return `the new portals.yml would not parse as YAML (${firstLine(err)})`;
  }
  return now === old + added ? null : `the new tracked_companies would hold ${now} entries, not ${old} + ${added}`;
}

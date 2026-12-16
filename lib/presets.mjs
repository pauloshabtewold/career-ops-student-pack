// presets/<id>.yml: a field's employer lists, title rules and recruiting calendar.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { resolvePaths } from './paths.mjs';
import { DEFAULT_CYCLE_START } from './shared/job-filters.mjs';

export class PresetError extends Error {
  constructor(id, path, message) {
    super(`preset ${id} ${path}: ${message}`);
    this.name = 'PresetError';
  }
}

const COVERAGE = ['automated', 'semi-automated', 'discovery-only'];
const FORMATS = ['simplify-json', 'html-table', 'markdown-table', 'json-array', 'csv'];
const KINDS = ['internship', 'newgrad'];
// An alert with a site lets alert-plan fill that site's search; one without is a tip the student follows by hand.
const ALERT_KEYS = ['name', 'how', 'site', 'search'];
const ALERT_SITES = ['linkedin', 'handshake', 'simplify', 'indeed', 'glassdoor', 'usajobs', 'other'];

// A seed may name the upstream provider that reads its board when upstream cannot detect it from the URL.
// Each provider lists the entry keys it reads: 'url' an https URL, 'int' a positive whole number, 'string' a non-empty
// string, and a list the sub-keys allowed inside a map-valued key.
const SEED_PROVIDERS = {
  phenom: { api: 'url', phenom: ['lang', 'country', 'urlPrefix'] },
  radancy: { api: 'url' },
  jibeapply: { api: 'url' },
  ibm: { ibm: ['country', 'categories'] },
  apple: { apple: ['location', 'queries', 'teams'] },
  // Google in the software preset: upstream's google provider reads only an entry that carries this config.
  google: { google: ['location', 'queries'] },
  // Big-tech boards the bigtech-boards block of the personal copy reads: Amazon's search API (narrowed by its amazon map)
  // and Microsoft's Eightfold board on its own host (eightfold_host).
  amazon: { amazon: ['loc_query', 'base_query'] },
  eightfold: { eightfold_host: 'string' },
  taleo: { api: 'url', max_pages: 'int' },
  successfactors: { api: 'url', sfVariant: 'string' },
  icims: { api: 'url' },
  neogov: { max_pages: 'int' },
  schoolspring: { max_pages: 'int' },
  applitrack: { default_location: 'string' },
  higheredjobs: { cat_id: 'int' },
  hackernews: {},
  builtin: { builtin: ['host', 'scope', 'queries', 'categories'] },
};
// Providers whose seeds ship unverified (PD-044): nobody has yet checked their robots.txt and that their boards read
// without a sign-in, so each such seed carries unverified: true, preset-portals.mjs writes it disabled, and the scan step
// (lib/ingest.mjs) checks robots.txt for any of them a student enables by hand. A seed loses unverified once checked.
// The words preset-portals.mjs and the interview write beside an unverified seed's disabled portals.yml entry.
export const UNVERIFIED_NOTE = 'unverified, verify robots + no sign-in before enabling';
export const UNVERIFIED_PROVIDERS = Object.freeze(['taleo', 'successfactors', 'icims', 'neogov', 'schoolspring', 'applitrack', 'higheredjobs', 'hackernews', 'builtin']);
// Sub-keys whose value is a list of strings; every other sub-key is a string.
const LIST_SUBKEYS = ['categories', 'queries', 'teams'];
// career-ops 1.39.0 refuses a board response over 10 MB unless the portals.yml entry raises the cap. 100 MB keeps a
// typo (320 for 32) from letting one board fill a laptop's memory.
export const MAX_RESPONSE_MB_CEILING = 100;
const TOP_KEYS = ['id', 'name', 'coverage', 'title_rules', 'early_career', 'recruiting_calendar', 'sources', 'search_terms', 'seed_employers', 'assessment_domains', 'archetypes', 'employer_policies', 'resume'];
// resume.skills_second: the field's resumes list Skills right after Education (scripts/build-resume.mjs resumeOrder).
const RESUME_KEYS = ['skills_second', 'github_link'];
const SOURCE_KEYS = ['github_lists', 'alerts', 'nyc_jobs', 'usajobs'];
const TITLE_RULE_KEYS = ['include', 'exclude', 'exclude_unless_citizen'];
export const SEED_PROVIDER_IDS = Object.keys(SEED_PROVIDERS);

export function validatePreset(p, expectedId = p?.id) {
  const fail = (path, m) => {
    throw new PresetError(expectedId ?? '?', path, m);
  };
  const need = (cond, path, m) => {
    if (!cond) fail(path, m);
  };
  const strs = (a, path) => need(Array.isArray(a) && a.every((s) => typeof s === 'string'), path, 'expected a list of strings');
  const regexes = (a, path) => {
    strs(a, path);
    for (const r of a) {
      try {
        new RegExp(r);
      } catch {
        fail(path, `invalid regex ${r}`);
      }
    }
  };
  need(p && typeof p === 'object', '(root)', 'expected a map');
  // A misspelled key would otherwise pass and silently never apply.
  const unknown = (obj, allowed, at) => {
    for (const key of Object.keys(obj ?? {})) need(allowed.includes(key), at ? `${at}.${key}` : key, `unknown key; allowed: ${allowed.join(', ')}`);
  };
  unknown(p, TOP_KEYS, '');
  unknown(p.sources, SOURCE_KEYS, 'sources');
  unknown(p.title_rules, TITLE_RULE_KEYS, 'title_rules');
  if (p.resume !== undefined) {
    need(p.resume && typeof p.resume === 'object' && !Array.isArray(p.resume), 'resume', 'expected a map');
    unknown(p.resume, RESUME_KEYS, 'resume');
    need(p.resume.skills_second === undefined || typeof p.resume.skills_second === 'boolean', 'resume.skills_second', 'expected true or false');
    need(p.resume.github_link === undefined || typeof p.resume.github_link === 'boolean', 'resume.github_link', 'expected true or false');
  }
  need(p.id === expectedId && /^[a-z0-9-]+$/.test(p.id), 'id', 'must match the file name');
  need(typeof p.name === 'string' && p.name, 'name', 'required');
  need(p.coverage && COVERAGE.includes(p.coverage.level) && typeof p.coverage.note === 'string', 'coverage', `level one of ${COVERAGE.join(', ')} and a note`);
  need(p.title_rules, 'title_rules', 'required');
  regexes(p.title_rules.include ?? [], 'title_rules.include');
  regexes(p.title_rules.exclude ?? [], 'title_rules.exclude');
  regexes(p.title_rules.exclude_unless_citizen ?? [], 'title_rules.exclude_unless_citizen');
  regexes([p.early_career], 'early_career');
  const cal = p.recruiting_calendar;
  need(cal && Number.isInteger(cal.rollover_month) && cal.rollover_month >= 1 && cal.rollover_month <= 12, 'recruiting_calendar.rollover_month', '1-12');
  need(Number.isInteger(cal.lead_months) && cal.lead_months >= 0, 'recruiting_calendar.lead_months', 'integer');
  need(Array.isArray(cal.terms) && cal.terms.every((t) => t.name && t.start_month >= 1 && t.start_month <= 12), 'recruiting_calendar.terms', '[{name, start_month}]');
  const src = p.sources ?? {};
  for (const [i, g] of (src.github_lists ?? []).entries()) {
    const at = `sources.github_lists[${i}]`;
    need(g.name && g.repo && g.path, at, 'name, repo and path required');
    need(FORMATS.includes(g.format), `${at}.format`, `one of ${FORMATS.join(', ')}`);
    need(KINDS.includes(g.kind), `${at}.kind`, `one of ${KINDS.join(', ')}`);
  }
  need(src.nyc_jobs === undefined || typeof src.nyc_jobs === 'boolean', 'sources.nyc_jobs', 'expected true or false');
  need(src.usajobs === undefined || typeof src.usajobs === 'boolean', 'sources.usajobs', 'expected true or false');
  for (const [i, a] of (src.alerts ?? []).entries()) {
    const at = `sources.alerts[${i}]`;
    need(a && typeof a === 'object', at, 'expected a map');
    unknown(a, ALERT_KEYS, at);
    need(a.name && a.how, at, 'name and how required');
    need(a.site === undefined || ALERT_SITES.includes(a.site), `${at}.site`, `one of ${ALERT_SITES.join(', ')}`);
    need(a.search === undefined || (typeof a.search === 'string' && a.search.trim()), `${at}.search`, 'a non-empty string');
  }
  strs(p.search_terms ?? [], 'search_terms');
  for (const [i, e] of (p.seed_employers ?? []).entries()) {
    const at = `seed_employers[${i}]`;
    need(e && typeof e === 'object', at, 'expected a map');
    need(typeof e.name === 'string' && e.name && typeof e.careers_url === 'string', at, 'name and careers_url required');
    need(/^https?:\/\//.test(e.careers_url), `${at}.careers_url`, 'http(s) URL');
    // W-028: watch_only marks a seed checked by hand: no readable board, or robots/crawl-delay rules keep the pack off it.
    // The monthly audit leaves it out of its issues; it never carries a provider, because a provider means readable.
    // max_response_mb is read by scan.mjs for any provider, so it sits beside the provider config, not inside it.
    const { name: _n, careers_url: _u, provider, watch_only: watchOnly, max_response_mb: cap, unverified, ...config } = e;
    need(watchOnly === undefined || watchOnly === true, `${at}.watch_only`, 'expected true, or leave it out');
    need(unverified === undefined || unverified === true, `${at}.unverified`, 'expected true, or leave it out');
    need(!(unverified && provider === undefined), `${at}.unverified`, 'only a seed that names a provider can be unverified');
    need(!(watchOnly && provider !== undefined), `${at}.watch_only`, 'a watch-only seed names no provider');
    if (cap !== undefined) {
      need(typeof cap === 'number' && cap > 0 && cap <= MAX_RESPONSE_MB_CEILING, `${at}.max_response_mb`, `a number above 0 and at most ${MAX_RESPONSE_MB_CEILING}`);
      need(!watchOnly, `${at}.max_response_mb`, 'a watch-only seed is never fetched');
    }
    if (provider === undefined) {
      need(Object.keys(config).length === 0, at, 'only name, careers_url and watch_only, or a provider with its config');
      continue;
    }
    need(SEED_PROVIDER_IDS.includes(provider), `${at}.provider`, `one of ${SEED_PROVIDER_IDS.join(', ')}`);
    need(!UNVERIFIED_PROVIDERS.includes(provider) || unverified === true, `${at}.unverified`, `a ${provider} seed carries unverified: true until its robots.txt and sign-in are checked`);
    const allowed = SEED_PROVIDERS[provider];
    for (const [key, val] of Object.entries(config)) {
      need(Object.hasOwn(allowed, key), `${at}.${key}`, `${provider} does not read this key`);
      if (allowed[key] === 'url') {
        need(typeof val === 'string' && /^https:\/\//.test(val), `${at}.${key}`, 'https URL');
        continue;
      }
      if (allowed[key] === 'int') {
        need(Number.isInteger(val) && val > 0, `${at}.${key}`, 'a positive whole number');
        continue;
      }
      if (allowed[key] === 'string') {
        need(typeof val === 'string' && val.trim() !== '', `${at}.${key}`, 'a non-empty string');
        continue;
      }
      need(val && typeof val === 'object' && !Array.isArray(val), `${at}.${key}`, 'expected a map');
      for (const [sub, subVal] of Object.entries(val)) {
        need(allowed[key].includes(sub), `${at}.${key}.${sub}`, `one of ${allowed[key].join(', ')}`);
        const list = LIST_SUBKEYS.includes(sub);
        const ok = list ? Array.isArray(subVal) && subVal.every((c) => typeof c === 'string') : typeof subVal === 'string';
        need(ok, `${at}.${key}.${sub}`, list ? 'list of strings' : 'string');
      }
    }
  }
  strs(p.assessment_domains ?? [], 'assessment_domains');
  strs(p.archetypes ?? [], 'archetypes');
  for (const [i, e] of (p.employer_policies ?? []).entries()) {
    need(e.company && e.max > 0 && e.period_days > 0 && /^https?:\/\//.test(e.source_url ?? ''), `employer_policies[${i}]`, `company, max, period_days and source_url required (company: ${e.company ?? 'missing'})`);
  }
  return p;
}

export function loadPreset(id, opts = {}) {
  const { packRoot } = resolvePaths(opts);
  const text = readFileSync(join(packRoot, 'presets', `${id}.yml`), 'utf8');
  return validatePreset(yaml.load(text), id);
}

const byKey = (items, keyFn) => [...new Map(items.map((x) => [keyFn(x), x])).values()];

// Calendar and archetypes come from the primary preset; everything else is the union.
// Sample titles a pattern stands for: its literal variants when it has them, else its text with the regex syntax
// stripped (\\brn\\b gives "rn"), which is enough to see whether another preset's exclude would catch it.
function samples(pattern) {
  try {
    return expandAlternatives(pattern.replace(/^\\b/, '').replace(/\\b$/, ''), 0, false).variants.map((v) => v.trim()).filter(Boolean);
  } catch (err) {
    if (!(err instanceof Unconvertible)) throw err;
    return pattern.replace(/\\b|[\^$]/g, '').replace(/\\s[*+?]?/g, ' ').replace(/[()?:*+]|\\/g, '').split('|').map((v) => v.trim()).filter(Boolean);
  }
}
const safeTest = (pattern, text) => {
  try {
    return new RegExp(pattern, 'i').test(text);
  } catch {
    return false;
  }
};
// An exclude from one preset and an include from another collide when either matches a sample of the other.
const collides = (exclude, include) => samples(include).some((t) => safeTest(exclude, t)) || samples(exclude).some((t) => safeTest(include, t));

// Marks an exclude rewritten by guardExcludes; toUpstreamTerms writes no upstream term for it.
const GUARD = '^(?!.*(?:';
// With several presets chosen, an exclude from one never drops a title another chosen preset includes: healthcare
// excludes nurse and \\brn\\b, nursing excludes pharmac, and a student who picks both wants RN and pharmacy-tech
// postings. A colliding exclude becomes ^(?!.*(?:<other presets' includes>)).*(?:<exclude>), so every title filter that
// reads it as a regex skips titles those includes match, and upstream's substring title_filter gets no negative term for
// it (a substring cannot carry the exception).
function guardExcludes(all) {
  return all.flatMap((p) => {
    const others = all.filter((o) => o !== p).flatMap((o) => o.title_rules.include ?? []);
    return (p.title_rules.exclude ?? []).map((e) => {
      const hits = others.filter((i) => collides(e, i));
      return hits.length ? `${GUARD}${[...new Set(hits)].join('|')})).*(?:${e})` : e;
    });
  });
}

export function mergePresets(primary, secondary = []) {
  const all = [primary, ...secondary];
  const cat = (f) => all.flatMap((p) => f(p) ?? []);
  return {
    id: primary.id,
    ids: all.map((p) => p.id),
    name: primary.name,
    coverage: primary.coverage,
    recruiting_calendar: primary.recruiting_calendar,
    archetypes: primary.archetypes ?? [],
    // The primary preset alone sets the resume layout, as it sets the calendar.
    resume: { skills_second: primary.resume?.skills_second === true, github_link: primary.resume?.github_link === true },
    early_career: all.map((p) => p.early_career).join('|'),
    title_rules: {
      include: [...new Set(cat((p) => p.title_rules.include))],
      exclude: [...new Set(all.length > 1 ? guardExcludes(all) : cat((p) => p.title_rules.exclude))],
      exclude_unless_citizen: [...new Set(cat((p) => p.title_rules.exclude_unless_citizen))],
    },
    sources: {
      github_lists: byKey(cat((p) => p.sources?.github_lists), (g) => `${g.repo}/${g.path}`),
      alerts: byKey(cat((p) => p.sources?.alerts), (a) => a.name),
      nyc_jobs: all.some((p) => p.sources?.nyc_jobs === true),
      usajobs: all.some((p) => p.sources?.usajobs === true),
    },
    search_terms: [...new Set(cat((p) => p.search_terms))],
    seed_employers: byKey(cat((p) => p.seed_employers), (e) => e.name.toLowerCase()),
    assessment_domains: [...new Set(cat((p) => p.assessment_domains))],
    employer_policies: byKey(cat((p) => p.employer_policies), (e) => e.company.toLowerCase()),
  };
}

// Primary preset first; returns null when the student has not chosen any yet.
export function loadMerged(ids, opts = {}) {
  const [primary, ...rest] = ids.map((id) => loadPreset(id, opts));
  return primary ? mergePresets(primary, rest) : null;
}

// The first day (MM-DD) of the student's recruiting cycle: config recruiting_cycle_start when set, else the first of the
// primary preset's rollover month, when employers of that field open the next season's postings (finance in April,
// consulting in January, software in July), else August 1. One fixed day for every field put a finance row from May
// into the previous cycle in August, which reopened its title in the same season.
export function recruitingCycleStart(config, opts = {}) {
  if (config?.recruiting_cycle_start) return config.recruiting_cycle_start;
  const month = config?.presets?.length ? loadMerged(config.presets, opts)?.recruiting_calendar?.rollover_month : null;
  return Number.isInteger(month) ? `${String(month).padStart(2, '0')}-01` : DEFAULT_CYCLE_START;
}

// Clearance and citizenship titles are only a dead end for students who are not US citizens, so those excludes join
// the plain ones unless the student says they are a citizen. Every title filter reads rules through this function.
export function effectiveTitleRules(merged, config) {
  const rules = merged?.title_rules ?? {};
  const citizen = config?.us_citizen === true;
  return { include: rules.include ?? [], exclude: [...(rules.exclude ?? []), ...(citizen ? [] : (rules.exclude_unless_citizen ?? []))] };
}

// Signals that a pattern needs more than literal text; toUpstreamTerms reports it as skipped, since writing it would produce a wrong term.
class Unconvertible extends Error {}

const MAX_VARIANTS = 64;

// Parses alternatives up to the closing parenthesis of a group (or the end of the text) and returns every literal
// string the pattern can match. Anything beyond literals, escapes of punctuation, groups, alternation and `?`
// is not expressible as an upstream title term.
function expandAlternatives(src, start, inGroup) {
  const done = [];
  let current = [''];
  let pos = start;
  while (pos < src.length) {
    const ch = src[pos];
    if (ch === ')') {
      if (!inGroup) throw new Unconvertible();
      break;
    }
    if (ch === '|') {
      done.push(...current);
      current = [''];
      pos++;
      continue;
    }
    let atoms;
    if (ch === '(') {
      const inner = expandAlternatives(src, pos + (src.startsWith('?:', pos + 1) ? 3 : 1), true);
      if (src[inner.pos] !== ')') throw new Unconvertible();
      atoms = inner.variants;
      pos = inner.pos + 1;
    } else if (ch === '\\') {
      const next = src[pos + 1];
      if (next === undefined || /[A-Za-z0-9]/.test(next)) throw new Unconvertible();
      atoms = [next];
      pos += 2;
    } else if ('[]{}*+?^$.'.includes(ch)) {
      throw new Unconvertible();
    } else {
      atoms = [ch];
      pos++;
    }
    if (src[pos] === '?') {
      atoms = ['', ...atoms];
      pos++;
    } else if (pos < src.length && '*+{'.includes(src[pos])) {
      throw new Unconvertible();
    }
    current = current.flatMap((c) => atoms.map((a) => c + a));
    if (current.length > MAX_VARIANTS) throw new Unconvertible();
  }
  done.push(...current);
  return { variants: done, pos };
}

// Upstream's title_filter matches substrings, not regexes, so a preset regex is rewritten as the literal terms it
// accepts (co-?op becomes co-op and coop). A pattern that needs more than literals comes back in skipped.
export function toUpstreamTerms(source) {
  if (source.startsWith(GUARD)) return { terms: [], skipped: [] };
  const bare = source.replace(/^\\b/, '').replace(/\\b$/, '');
  try {
    const { variants } = expandAlternatives(bare, 0, false);
    return { terms: [...new Set(variants.map((t) => t.trim()).filter(Boolean))], skipped: [] };
  } catch (err) {
    if (!(err instanceof Unconvertible)) throw err;
    return { terms: [], skipped: [source] };
  }
}

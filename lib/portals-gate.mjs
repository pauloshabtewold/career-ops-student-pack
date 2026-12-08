// The robots.txt gate for upstream scan.mjs (PD-044). Upstream reads robots.txt only for its headed liveness retry, so
// before a scan the pack checks every enabled portals.yml entry that upstream would read through one of
// UNVERIFIED_PROVIDERS, in tracked_companies and job_boards alike: an entry naming the provider, or one without a
// provider whose careers_url (or api) upstream's detect() claims for it. The check reads the URLs upstream actually
// requests (gateTargets), not the careers page the student sees, and reads robots.txt as both the token upstream's
// User-Agent carries ('career-ops') and the pack's own; either one denying skips the entry. Hosts and paths mirror
// upstream providers/{taleo,icims,successfactors,neogov,schoolspring,applitrack,higheredjobs,hackernews,builtin}.mjs;
// they are copied, not imported, because the pack reaches upstream only through child processes.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { UNVERIFIED_PROVIDERS } from './presets.mjs';
import { ROBOTS_AGENT, createRobotsChecker } from './robots.mjs';
import { writeAtomic } from './tsv.mjs';

// The product token in upstream's User-Agent ('Mozilla/5.0 (compatible; career-ops/1.0; ...)', user-agent.mjs).
export const UPSTREAM_ROBOTS_AGENT = 'career-ops';
// The gated copy scan.mjs reads through CAREER_OPS_PORTALS; it lives in the data folder, not tmpdir, and is removed
// after the scan step.
export const GATED_PORTALS_FILE = '.portals-gated.yml';
const LISTS = ['tracked_companies', 'job_boards'];

const parse = (raw) => {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
};
const firstUrl = (entry, test) => [entry.api, entry.careers_url].map(parse).find((u) => u && test(u)) ?? null;
const host = (u) => u.hostname.toLowerCase();

const TALEO_HOST = /^[a-z0-9-]+\.taleo\.net$/;
const SCHOOLSPRING_HOST = /^[a-z0-9][a-z0-9-]*\.schoolspring\.com$/;
const NEOGOV_ORIGINS = new Map([['schooljobs.com', 'https://www.schooljobs.com'], ['www.schooljobs.com', 'https://www.schooljobs.com'], ['governmentjobs.com', 'https://www.governmentjobs.com'], ['www.governmentjobs.com', 'https://www.governmentjobs.com']]);
const BUILTIN_HOSTS = /^(?:www\.)?builtin[a-z]*\.com$/;

// provider: [claims(entry) for an entry without a provider (upstream detect()), targets(entry) -> URLs it fetches].
const PROVIDERS = {
  taleo: {
    claims: (e) => firstUrl(e, (u) => TALEO_HOST.test(host(u)) && host(u) !== 'tre.taleo.net'),
    targets: (e) => {
      const u = firstUrl(e, (x) => TALEO_HOST.test(host(x)));
      return u ? [u.href, `https://${host(u)}/careersection/rest/jobboard/searchjobs`] : [];
    },
  },
  icims: {
    claims: (e) => firstUrl(e, (u) => host(u).endsWith('.icims.com')),
    targets: (e) => {
      const u = firstUrl(e, (x) => host(x).endsWith('.icims.com'));
      return u ? [`${u.origin}/jobs/search?ss=1&pr=0&in_iframe=1`] : [];
    },
  },
  successfactors: {
    claims: (e) => /successfactors\.(eu|com)|jobs2web\.com/i.test(String(e.api || e.careers_url || '')),
    targets: (e) => [String(e.api || e.careers_url || '')].filter((x) => parse(x)),
  },
  neogov: {
    claims: (e) => Boolean(parse(e.careers_url) && NEOGOV_ORIGINS.has(host(parse(e.careers_url)))),
    targets: (e) => {
      const u = parse(e.careers_url);
      const origin = u && NEOGOV_ORIGINS.get(host(u));
      if (!origin) return [];
      const agency = u.pathname.split('/').filter(Boolean)[1] ?? '';
      return [`${origin}/careers/home/index?agency=${encodeURIComponent(agency.toLowerCase())}`];
    },
  },
  schoolspring: {
    claims: (e) => Boolean(parse(e.careers_url) && SCHOOLSPRING_HOST.test(host(parse(e.careers_url))) && !['www.schoolspring.com', 'api.schoolspring.com'].includes(host(parse(e.careers_url)))),
    targets: () => ['https://api.schoolspring.com/api/Jobs/GetPagedJobsWithSearch'],
  },
  applitrack: {
    claims: (e) => Boolean(parse(e.careers_url) && ['www.applitrack.com', 'applitrack.com'].includes(host(parse(e.careers_url)))),
    targets: (e) => {
      const slug = parse(e.careers_url)?.pathname.split('/').filter(Boolean)[0];
      return slug ? [`https://www.applitrack.com/${encodeURIComponent(slug)}/onlineapp/jobpostings/Output.asp?all=1`] : [];
    },
  },
  // higheredjobs, hackernews and builtin have no detect(): upstream reads them only when the entry names them.
  higheredjobs: {
    claims: () => false,
    targets: (e) => [`https://www.higheredjobs.com/rss/categoryFeed.cfm?catID=${encodeURIComponent(String(e.cat_id ?? ''))}`],
  },
  hackernews: {
    claims: () => false,
    targets: () => ['https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=5', 'https://hn.algolia.com/api/v1/items/1'],
  },
  builtin: {
    claims: () => false,
    targets: (e) => {
      const cfg = e.builtin ?? {};
      const raw = String(cfg.host ?? '').trim().toLowerCase();
      const h = raw ? (parse(raw.includes('://') ? raw : `https://${raw}`)?.hostname ?? '') : 'builtin.com';
      if (!BUILTIN_HOSTS.test(h)) return [];
      const prefix = cfg.scope ? `/jobs/${encodeURIComponent(cfg.scope)}` : '/jobs';
      const queries = (Array.isArray(cfg.queries) ? cfg.queries : []).map((q) => `${prefix}?search=${encodeURIComponent(q)}&page=1`);
      const categories = (Array.isArray(cfg.categories) ? cfg.categories : []).map((c) => `${prefix}/${encodeURIComponent(c)}?page=1`);
      return [...queries, ...categories].map((p) => `https://${h}${p}`);
    },
  },
};

// { provider, urls } for an entry upstream reads through an unverified provider, else null. urls empty means upstream
// cannot derive a request from the entry either; the gate then skips it rather than guess.
export function gateTargets(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const provider = entry.provider !== undefined ? entry.provider : UNVERIFIED_PROVIDERS.find((p) => PROVIDERS[p].claims(entry));
  if (!UNVERIFIED_PROVIDERS.includes(provider)) return null;
  return { provider, urls: [...new Set(PROVIDERS[provider].targets(entry))] };
}

const entryKey = (list, name) => `${list}\u0000${name}`;
// JSON_SCHEMA keeps unquoted dates as strings, so the copy round-trips them as the student wrote them.
const loadPortals = (file) => yaml.load(readFileSync(file, 'utf8'), { schema: yaml.JSON_SCHEMA }) ?? {};

/**
 * Checks robots.txt for every gated entry. Returns { skipped (tracked_companies names), notes, failed: false,
 * prepare() -> the CAREER_OPS_PORTALS file for scan.mjs or null, cleanup() }. prepare() writes the copy from portals.yml
 * as it is at that moment (a step earlier in the run may have rewritten it), with each denied entry disabled; it throws
 * when the copy cannot be written, so the scan step fails instead of running ungated.
 */
export async function robotsGatePortals({ root, dataDir, fetch = globalThis.fetch, checkers = null, env = process.env }) {
  const source = env.CAREER_OPS_PORTALS || join(root, 'portals.yml');
  const none = { skipped: new Set(), notes: [], failed: false, prepare: () => null, cleanup: () => {} };
  if (!existsSync(source)) return none;
  const doc = loadPortals(source);
  const robots = checkers ?? [createRobotsChecker({ fetch, agent: UPSTREAM_ROBOTS_AGENT }), createRobotsChecker({ fetch, agent: ROBOTS_AGENT })];
  const denied = new Set();
  const notes = [];
  for (const list of LISTS) {
    for (const e of Array.isArray(doc[list]) ? doc[list] : []) {
      if (!e || e.enabled === false || typeof e.name !== 'string') continue;
      const gated = gateTargets(e);
      if (!gated) continue;
      let reason = gated.urls.length ? null : `no ${gated.provider} request URL could be derived from the entry`;
      for (const url of gated.urls) {
        if (reason) break;
        for (const checker of robots) {
          const verdict = await checker.check(url);
          if (!verdict.allowed) {
            reason = `${new URL(url).hostname}: ${verdict.reason}`;
            break;
          }
        }
      }
      if (!reason) continue;
      denied.add(entryKey(list, e.name));
      notes.push(`scan: ${e.name} skipped (robots.txt: ${reason})`);
    }
  }
  if (!denied.size) return none;
  const file = join(dataDir, GATED_PORTALS_FILE);
  return {
    skipped: new Set([...denied].filter((k) => k.startsWith('tracked_companies\u0000')).map((k) => k.split('\u0000')[1])),
    notes,
    failed: false,
    prepare: () => {
      const now = existsSync(source) ? loadPortals(source) : {};
      for (const list of LISTS) for (const e of Array.isArray(now[list]) ? now[list] : []) if (e && denied.has(entryKey(list, e.name))) e.enabled = false;
      writeAtomic(file, yaml.dump(now, { lineWidth: -1, noRefs: true, schema: yaml.JSON_SCHEMA }));
      return file;
    },
    cleanup: () => rmSync(file, { force: true }),
  };
}

// The gate a caller hands on when robotsGatePortals threw: the scan does not run that day (fail closed), and the note
// says so once.
export function failedGate(err) {
  const why = String(err?.message ?? err).split('\n')[0];
  return { skipped: new Set(), notes: [`scan: skipped today, the robots.txt check failed (${why}); the scan never runs unchecked`], failed: true, prepare: () => null, cleanup: () => {} };
}

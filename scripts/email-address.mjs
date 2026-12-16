#!/usr/bin/env node
// Finds an email address for an outreach contact, only from sources (lib/shared/email-address.mjs): an address printed in
// the posting or on the company page, found in the student's inbox, or returned by the optional finder whose key sits
// in the environment variable named by outreach.email_finder_key_env. A pattern is used only when two or more real
// addresses on the domain (data/outreach/email-samples.tsv, or the finder) agree; the domain needs a mail server (free MX
// lookup); the verifier runs only with the finder key; the first send on a pattern is watched for a bounce
// (data/outreach/bounces.tsv, written by reply-watch.mjs) before the next. Anything unclear is skipped with a reason.
// Usage: email-address.mjs resolve --name "First Last" --domain example.com [--email A --source posting|company-page|inbox]
//        email-address.mjs sample --email A --name "First Last" --source web-sample|inbox|posting|company-page [--url U]
//        [--root R] [--data-dir D] [--json]
// Exit codes: 0 an address (resolve) or a sample saved, 2 usage, 3 skipped (the reason is printed).
import { resolveMx as dnsResolveMx } from 'node:dns/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as yaml from 'js-yaml';
import { readActionLog } from '../lib/action-log.mjs';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { appendTsv, readTsv } from '../lib/tsv.mjs';
import { ONE_SAMPLE_NOTE, SOURCES, chooseAddress, companyDomain, domainOf, employerMailDomain, finderSamples, finderVerify, isEmail, mxCheck, patternOf, patternWatch, roleInboxesFromText, samplesFromText, websiteDomain } from '../lib/shared/email-address.mjs';

export const SAMPLES_FILE = join('outreach', 'email-samples.tsv');
export const BOUNCES_FILE = join('outreach', 'bounces.tsv');
// Recruiting role inboxes (campus@, recruiting@ ...) found on a company's own pages or in its mail, one row per company
// and address (harvestRoleInboxes); the recruiter lane's intro target when no recruiter's own address is known.
export const ROLE_INBOX_FILE = join('outreach', 'role-inboxes.tsv');
const ROLE_INBOX_HEADER = ['added', 'company', 'email', 'source', 'url'];
const SAMPLE_HEADER = ['email', 'first', 'last', 'source', 'url', 'added'];

export const splitName = (name) => {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  return { first: parts[0] ?? '', last: parts.length > 1 ? parts.at(-1) : '' };
};

// The finder key, read from the variable the student named; never stored or printed.
const finderKey = (config, env) => {
  const name = config?.outreach?.email_finder_key_env ?? '';
  return name ? String(env[name] ?? '') : '';
};

// Finder results per domain, kept FINDER_CACHE_DAYS so a daily run does not pay for the same domain search again.
export const FINDER_CACHE = join('outreach', 'finder-cache.json');
const FINDER_CACHE_DAYS = 30;
async function cachedFinder(dataDir, domain, now, call) {
  const file = join(dataDir, FINDER_CACHE);
  let cache = {};
  try {
    cache = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    cache = {};
  }
  const hit = cache[domain];
  if (hit && now.getTime() - Date.parse(hit.at) < FINDER_CACHE_DAYS * 86400000) return hit.samples;
  const samples = await call();
  if (samples) {
    cache[domain] = { at: now.toISOString(), samples };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(cache)}\n`);
  }
  return samples;
}

/**
 * resolveEmail({ paths, config, name, domain, sourced, now, deps }) -> { email, source, pattern? } | { skip }
 * deps: resolveMx, fetchFn, env (tests inject stubs; the real ones are node:dns and fetch).
 */
export async function resolveEmail({ paths, config = {}, name, domain, sourced = [], now = new Date(), noFinder = false, deps = {} }) {
  const env = deps.env ?? process.env;
  const fetchFn = deps.fetchFn ?? globalThis.fetch;
  const d = String(domain ?? '').trim().toLowerCase();
  const contact = splitName(name);
  // A direct source needs no finder call; noFinder (a dry run) never spends finder credits.
  const key = noFinder || sourced.length ? '' : finderKey(config, env);
  const { rows: sampleRows } = await readTsv(join(paths.dataDir, SAMPLES_FILE));
  let samples = sampleRows.filter((r) => domainOf(r.email) === d);
  // A harvested address printed next to this contact's own name (in a posting, on a company page or in the inbox) is
  // their sourced address, not a pattern.
  const own = samples.filter((r) => ['posting', 'company-page', 'inbox'].includes(r.source) && String(r.first).toLowerCase() === contact.first.toLowerCase() && String(r.last).toLowerCase() === contact.last.toLowerCase()).map((r) => ({ email: r.email, source: r.source }));
  if (own.length) sourced = [...sourced, ...own];
  const found = key ? await cachedFinder(paths.dataDir, d, now, () => finderSamples(d, { key, fetchFn })) : null;
  if (found) samples = [...samples, ...found];
  const direct = found?.find((s) => s.first.toLowerCase() === contact.first.toLowerCase() && s.last.toLowerCase() === contact.last.toLowerCase());
  const allSourced = direct ? [...sourced, { email: direct.email, source: 'finder' }] : sourced;
  const mx = await mxCheck(d, { resolveMx: deps.resolveMx ?? dnsResolveMx });
  const actions = await readActionLog(join(paths.dataDir, 'action-log.tsv'));
  const sends = actions.filter((r) => r.action === 'gmail.send').map((r) => {
    const email = /(?:^|;)email=([^;]*)/.exec(r.detail ?? '')?.[1] ?? '';
    return { email, pattern: patternOf(email, splitName(r.target)), ms: r.ms };
  });
  const { rows: bounces } = await readTsv(join(paths.dataDir, BOUNCES_FILE));
  const first = chooseAddress({ contact, domain: d, sourced: allSourced, samples, mx, verify: null, watch: 'unproven' });
  if (first.skip || first.source !== 'pattern') return first;
  const watch = patternWatch({ domain: d, pattern: first.pattern, sends, bounces, nowMs: now.getTime() });
  const verify = key ? await finderVerify(first.email, { key, fetchFn }) : null;
  return chooseAddress({ contact, domain: d, sourced: allSourced, samples, mx, verify, watch });
}

/**
 * harvestSamples({ paths, text, source, url, domain, today }) -> rows added. Real addresses printed next to a person's name
 * in text already read (a posting, a company page, an inbox message; shared samplesFromText) are appended to
 * outreach/email-samples.tsv once each, so a domain's pattern can be learned from them without a manual sample.
 */
// own: the user's own addresses (profile email, ping address), never kept as a sample: quoted in a reply on an employer or
// school domain, they would teach that domain the user's own name.
export async function harvestSamples({ paths, text, source, url = '', domain = '', today, own = [] }) {
  const mine = new Set(own.map((e) => String(e ?? '').trim().toLowerCase()).filter(Boolean));
  const found = samplesFromText(text, { source, url, domain }).filter((r) => !mine.has(String(r.email).toLowerCase()));
  if (!found.length) return 0;
  const { rows } = await readTsv(join(paths.dataDir, SAMPLES_FILE));
  const known = new Set(rows.map((r) => String(r.email).toLowerCase()));
  const fresh = found.filter((r) => !known.has(r.email)).map((r) => ({ ...r, added: today ?? new Date().toISOString().slice(0, 10) }));
  if (fresh.length) await appendTsv(join(paths.dataDir, SAMPLES_FILE), SAMPLE_HEADER, fresh);
  return fresh.length;
}

// The user's own addresses (the profile email and the outreach ping address), which are never kept as a sample.
export function ownAddresses(paths, config = {}) {
  const file = join(paths.configDir ?? join(paths.root, 'config'), 'profile.yml');
  const candidate = existsSync(file) ? (yaml.load(readFileSync(file, 'utf8'))?.candidate ?? {}) : {};
  return [candidate.email, config?.outreach?.ping_address].filter(Boolean);
}

const SENDER = /[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/;

/**
 * harvestInbox({ paths, messages, companies, today, own }) -> rows added. Each message of an inbox pass ({ from, text } or
 * { from, snippet }) whose sender's domain is a tracked company's own domain (shared websiteDomain: the domain's name is
 * the company's name, no prefix or fuzzy match) goes through harvestSamples with source inbox and that domain, so a
 * recruiter's "Jane Doe <jane.doe@example.com>" teaches example.com its pattern. Webmail, job boards, ATS hosts and the
 * user's own addresses (own) never give a sample. Reads only the messages handed in; no network call.
 */
export async function harvestInbox({ paths, messages = [], companies = [], today, own = [] }) {
  let added = 0;
  for (const m of Array.isArray(messages) ? messages : []) {
    const from = String(m?.from ?? '');
    const sender = SENDER.exec(from)?.[0]?.toLowerCase() ?? '';
    const domain = sender ? companyDomain(`https://${domainOf(sender)}`) : null;
    const company = domain && domain === domainOf(sender) ? companies.find((c) => websiteDomain(`https://${domain}`, c) === domain) : null;
    if (!company) continue;
    const text = `${from}\n${m?.text ?? m?.excerpt ?? m?.snippet ?? ''}`;
    added += await harvestSamples({ paths, text, source: 'inbox', domain, today, own });
    // The company's recruiting inbox (the sender, or one its mail names) is kept as its role inbox.
    await harvestRoleInboxes({ paths, company, text, source: 'inbox', domain, today });
  }
  return added;
}

/**
 * harvestRoleInboxes({ paths, company, text, source, url, domain, today }) -> rows added. The recruiting role inboxes
 * (shared roleInboxesFromText: campus@, recruiting@, university-recruiting@ ...) that text from the company's own posting,
 * page or mail prints on its domain go to outreach/role-inboxes.tsv once per company and address, with their source.
 */
export async function harvestRoleInboxes({ paths, company, text, source, url = '', domain = '', today }) {
  if (!company || !domain || !SOURCES.includes(source)) return 0;
  const found = roleInboxesFromText(text, { domain });
  if (!found.length) return 0;
  const file = join(paths.dataDir, ROLE_INBOX_FILE);
  const { rows } = await readTsv(file);
  const known = new Set(rows.map((r) => `${String(r.company).toLowerCase()}|${String(r.email).toLowerCase()}`));
  const fresh = found.filter((email) => !known.has(`${String(company).toLowerCase()}|${email}`)).map((email) => ({ added: today ?? new Date().toISOString().slice(0, 10), company, email, source, url }));
  if (fresh.length) await appendTsv(file, ROLE_INBOX_HEADER, fresh);
  return fresh.length;
}

/** readRoleInboxes(dataDir) -> Map lowercase company -> { email, source }, the first inbox kept for each company. */
export async function readRoleInboxes(dataDir) {
  const { rows } = await readTsv(join(dataDir, ROLE_INBOX_FILE));
  const out = new Map();
  for (const r of rows) {
    const k = String(r.company ?? '').trim().toLowerCase();
    if (k && isEmail(r.email) && !out.has(k)) out.set(k, { email: String(r.email).toLowerCase(), source: r.source || 'company-page' });
  }
  return out;
}

/**
 * recordWebSample({ paths, email, name, source, url, today, own }) -> 1 when a person's address found on the web or in
 * text already read (contact-search add --email A --email-source S, source S: web-sample by default) is kept as a
 * sample of its domain, else 0. It is kept only when its local part follows one of the known patterns for that name (so
 * the name and the address belong together), the domain is an employer's (no webmail, job board or ATS), it is not one
 * of the user's own addresses and it is not already a sample. A pattern still needs MIN_PATTERN_SAMPLES samples, or
 * carries ONE_SAMPLE_NOTE with one.
 */
export async function recordWebSample({ paths, email, name, source = 'web-sample', url = '', today, own = [] }) {
  const address = String(email ?? '').trim().toLowerCase();
  const { first, last } = splitName(name);
  if (!['web-sample', 'posting', 'company-page', 'inbox'].includes(source) || !isEmail(address) || !last || !employerMailDomain(address) || !patternOf(address, { first, last })) return 0;
  if (own.some((e) => String(e ?? '').trim().toLowerCase() === address)) return 0;
  const { rows } = await readTsv(join(paths.dataDir, SAMPLES_FILE));
  if (rows.some((r) => String(r.email).toLowerCase() === address)) return 0;
  await appendTsv(join(paths.dataDir, SAMPLES_FILE), SAMPLE_HEADER, [{ email: address, first, last, source, url, added: today ?? new Date().toISOString().slice(0, 10) }]);
  return 1;
}

async function cmdResolve({ paths, config, flags, deps, say }) {
  if (!flags.name || !flags.domain) throw new UsageError('resolve needs --name and --domain');
  if (flags.email && !SOURCES.includes(flags.source ?? '')) throw new UsageError(`--email needs --source, one of ${SOURCES.join(', ')}`);
  const sourced = flags.email ? [{ email: flags.email, source: flags.source }] : [];
  const res = await resolveEmail({ paths, config, name: flags.name, domain: flags.domain, sourced, deps });
  say(flags.json ? JSON.stringify(res) : res.skip ? `email-address: skipped: ${res.skip}` : `email-address: ${res.email} (${res.source}${res.pattern ? `, pattern ${res.pattern}` : ''}${res.samples === 1 ? `, ${ONE_SAMPLE_NOTE}` : ''})`);
  return res.skip ? 3 : 0;
}

// A real address seen on the web, in the inbox, a posting or a company page, kept to learn the domain's pattern.
async function cmdSample({ paths, flags, say }) {
  if (!isEmail(flags.email) || !flags.name) throw new UsageError('sample needs --email with a real address and --name');
  if (!SOURCES.includes(flags.source ?? '') || flags.source === 'finder') throw new UsageError('sample needs --source web-sample, inbox, posting or company-page');
  const { first, last } = splitName(flags.name);
  if (!last) throw new UsageError('sample needs a first and last name');
  await appendTsv(join(paths.dataDir, SAMPLES_FILE), SAMPLE_HEADER, [{ email: flags.email.trim().toLowerCase(), first, last, source: flags.source, url: flags.url ?? '', added: new Date().toISOString().slice(0, 10) }]);
  say(`email-address: sample ${flags.email} saved (${patternOf(flags.email, { first, last }) ?? 'no known pattern'})`);
  return 0;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, flags } = parseArgs(argv, { commands: ['resolve', 'sample'], flags: { name: 'string', domain: 'string', email: 'string', source: 'string', url: 'string' } });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const config = (await loadStudentConfig({ root: paths.root })) ?? {};
  const say = deps.say ?? ((l) => console.log(l));
  return (command === 'resolve' ? cmdResolve : cmdSample)({ paths, config, flags, deps, say });
}

if (isMain(import.meta.url)) await runCli(() => main());

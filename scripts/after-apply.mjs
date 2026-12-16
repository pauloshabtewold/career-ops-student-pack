#!/usr/bin/env node
// After applying: OA deadlines and reminders, the OA workload plan, interview invites (a booking prepared for the
// student's OK, or a reply offering three slots), interview reminders and the prep pack, thank-you and follow-up drafts,
// offers, rejections and stale close-outs. The logic is lib/shared/after-apply.mjs; this file reads the store and inputs,
// writes drafts, calendar files and prep packs under data/, and changes a status only through upstream set-status.mjs.
// Nothing here sends, books or submits: every message is a draft and a booking waits for the student's OK.
// The student asks for it in plain words: "my OA plan" runs plan; "interview prep pack" runs interview for a scheduled time.
// Interviewers: interview takes --interviewer 'NAME[:ROLE]' once per person (--contact NAME stands for one). Each is
// upserted into data/contacts.tsv as type interviewer, and the intros (before the round) and the thank-yous and LinkedIn
// connect requests (after interviewed, with --note 'NAME: line' from the student's debrief) go on an outreach batch through
// scripts/outreach-drafts.mjs draftItems with interviewer=1. Nothing goes out before the student approves the batch, and
// then only through mail-send.mjs or linkedin-send.mjs pending and done.
// Calendar: each event goes to data/calendar/<uid>.ics (open it in any calendar app, the Codex path) and to
// data/calendar/pending.json, which an interactive Claude session adds through the Google Calendar connector and then
// clears with `calendar --mark-added`. due writes events for closing dates (Pending rows in an apply batch not yet
// submitted, and tracker Evaluated rows with closes= in Notes), OA deadlines, interviews, thank-yous, follow-ups and
// offer deadlines; a uid is replaced on every run, an event already added (data/calendar/added.json) is not offered
// again until it changes (then the session updates it by iCalUID), pending.json drops what no longer applies, and
// data/calendar/remove.json lists added events to delete (cleared with `calendar --mark-removed`). due reads thank-yous
// sent through mail-send (gmail.send rows on interviewer thanks items) and prints 'today:' lines, the digest's due-today
// block. data/calendar/busy.json
// ([{ start, end }] ISO times, written by that session from the connector) is the busy list for slots and the OA plan.
// Usage: after-apply.mjs <command> [--company C] [--role R] [--text FILE] [--deadline YYYY-MM-DD] [--received ISO]
//        [--at YYYY-MM-DDTHH:MM] [--minutes N] [--contact NAME] [--interviewer 'NAME[:ROLE]']... [--note 'NAME: line']...
//        [--busy FILE] [--date YYYY-MM-DD] [--mark-added UID] [--mark-removed UID] [--replies-waiting N] [--root R] [--data-dir D] [--today D]
//   commands: oa, oa-done, plan, invite, interview, interviewed, followup-sent, offer, rejected, due, calendar,
//   interview-time (an explicit time in later mail about an invited interview becomes a pending interview), confirm
//   [--id ID | --company C] (the student's one-word OK on a pending interview: runs interview --at for it), stale
//   [--accept <tracker#|all>] (lists the stale rows; --accept closes one, or every one but interviews and offers, as
//   Rejected through set-status.mjs, only on the user's own word naming the row: --scheduled or an unattended run is
//   refused, exit 3).
// due closes at most after_apply.stale_max_per_run stale rows a run, the oldest first, and proposes the rest.
// due also lists the open inbox proposals (data/inbox-proposals.json), so they stay in every digest until answered.
// The prep pack gets the posting's top requirements (its archived text and the triage cache's missing list), the round
// type read from the invite and the cached research note (scripts/research-cache.mjs) for the company.
// Exit 0 ok, 2 usage, 3 refused.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import { UsageError, parseArgs, runCli, isMain } from '../lib/args.mjs';
import { createClock } from '../lib/clock.mjs';
import { companyKey } from '../lib/company-key.mjs';
import { loadStudentConfig } from '../lib/config.mjs';
import { jdFileName } from '../lib/jd-store.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { runResult } from '../lib/run.mjs';
import { detailValue, readActionLog } from '../lib/action-log.mjs';
import { listBatches, readBatch } from '../lib/batch-file.mjs';
import { withLock } from '../lib/dir-lock.mjs';
import { parsePipeline, sectionRows } from '../lib/pipeline-md.mjs';
import { parseTsv, writeAtomic, writeTsvAtomic } from '../lib/tsv.mjs';
import { urlKey } from '../lib/url-key.mjs';
import { afterApply, busyState, emptyStore, localParts, markQueued, matchStories, postingRefOf, postingRequirements, postingSkills, researchStubFilled, researchStubName, staleAcceptRefusal, verdictMissing, zonedMs } from '../lib/shared/after-apply.mjs';
import { proposalLines, readProposals, PROPOSALS_FILE } from '../lib/shared/inbox-proposals.mjs';
import { BIG_EMPLOYERS } from '../lib/shared/job-filters.mjs';
import { loadCache } from '../lib/triage-cache.mjs';
import { DEFAULT_CACHE_DAYS, createCache } from './research-cache.mjs';
import { calendarEvent, toIcs } from '../lib/shared/calendar-ics.mjs';
import { queueInterviewerItems } from './outreach-drafts.mjs';

export const COMMANDS = ['oa', 'oa-done', 'plan', 'invite', 'interview', 'interviewed', 'followup-sent', 'offer', 'rejected', 'due', 'calendar', 'interview-time', 'confirm', 'stale'];
export const STORE_FILE = 'after-apply.json';
const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};
const readIf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const same = (a, b) => companyKey(String(a ?? '')) === companyKey(String(b ?? ''));

// Tracker rows with their last activity: the row date, or the latest status-log transition for that row (fromLog true).
export function trackerRows(dataDir) {
  const lastByNum = new Map();
  const appliedByNum = new Map();
  for (const line of readIf(join(dataDir, 'status-log.tsv')).split('\n')) {
    const [num, date, , to] = line.split('\t');
    if (/^\d+$/.test(num ?? '') && /^\d{4}-\d{2}-\d{2}/.test(date ?? '') && date.slice(0, 10) > (lastByNum.get(num) ?? '')) lastByNum.set(num, date.slice(0, 10));
    // The ledger's latest move to Applied is the application date; the Date column of a row set to Applied by hand is
    // the evaluation date, so a check-in never states it.
    if (/^\d+$/.test(num ?? '') && /^\d{4}-\d{2}-\d{2}/.test(date ?? '') && /^applied$/i.test(String(to ?? '').trim()) && date.slice(0, 10) > (appliedByNum.get(num) ?? '')) appliedByNum.set(num, date.slice(0, 10));
  }
  const rows = [];
  for (const raw of readIf(join(dataDir, 'applications.md')).split('\n')) {
    const c = raw.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.trim());
    if (!raw.trim().startsWith('|') || !/^\d+$/.test(c[0])) continue;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(c[1]) ? c[1] : '';
    const last = [date, lastByNum.get(c[0]) ?? ''].sort().at(-1);
    rows.push({ num: c[0], date, company: c[2] ?? '', role: c[3] ?? '', score: c[4] ?? '', status: c[5] ?? '', notes: c[8] ?? '', lastDate: last, fromLog: lastByNum.has(c[0]), appliedOn: appliedByNum.get(c[0]) ?? '', posting: postingRefOf(c.slice(2)) });
  }
  return rows;
}

const CLOSES = /(?:^|[;\s])closes=(\d{4}-\d{2}-\d{2})\b/;
const SUBMITTED = ['apply.submit', 'apply.easy_apply', 'apply.pending'];

// Closing dates for the calendar, only from rows the student is acting on: Pending rows whose link is an item of an apply
// batch not yet submitted (its closes= note), and tracker rows in Evaluated with closes= in Notes.
export async function closingInputs(dataDir, tracker) {
  const actions = await readActionLog(join(dataDir, 'action-log.tsv')).catch(() => []);
  const spent = new Set(actions.filter((r) => SUBMITTED.includes(r.action)).map((r) => `${detailValue(r.detail, 'batch')}#${detailValue(r.detail, 'item')}`));
  const open = new Set();
  for (const id of listBatches(dataDir)) {
    const b = readBatch(dataDir, id);
    if (b?.kind !== 'apply') continue;
    (b.items ?? []).forEach((it, i) => {
      if (it?.link && !spent.has(`${id}#${i + 1}`)) open.add(urlKey(it.link));
    });
  }
  const out = [];
  for (const { row } of sectionRows(parsePipeline(readIf(join(dataDir, 'pipeline.md')) || '# Pipeline\n'), 'Pending')) {
    const date = /^(\d{4}-\d{2}-\d{2})$/.exec(row.notes.get('closes') ?? '')?.[1];
    if (date && open.has(urlKey(row.url))) out.push({ company: row.company, role: row.title, date });
  }
  for (const r of tracker) {
    const date = CLOSES.exec(r.notes ?? '')?.[1];
    if (date && /^evaluated$/i.test(r.status)) out.push({ company: r.company, role: r.role, date });
  }
  return out;
}

// Thank-yous the approved send path recorded: gmail.send rows (logged by mail-send.mjs done after the send) whose batch
// item is an interviewer thanks item. -> [{ company, role, target, at, round }] for afterApply's thanksSent, which counts
// a send only for its own round.
// Companies with an application submitted through the apply flow (apply.submit or apply.easy_apply): the outreach
// follow-up (lib/outreach-state.mjs followupsDue) drafts their follow-up onto the approval batch, so the after-apply
// check-in leaves them alone.
export async function submittedCompanies(dataDir) {
  const rows = await readActionLog(join(dataDir, 'action-log.tsv')).catch(() => []);
  return [...new Set(rows.filter((r) => (r.action === 'apply.submit' || r.action === 'apply.easy_apply') && r.company).map((r) => r.company))];
}

export async function thanksSentFrom(dataDir) {
  const rows = await readActionLog(join(dataDir, 'action-log.tsv')).catch(() => []);
  const out = [];
  const batches = new Map();
  for (const r of rows.filter((x) => x.action === 'gmail.send')) {
    const id = detailValue(r.detail, 'batch');
    const n = Number(detailValue(r.detail, 'item'));
    if (!id || !Number.isInteger(n)) continue;
    if (!batches.has(id)) batches.set(id, readBatch(dataDir, id));
    const it = batches.get(id)?.items?.[n - 1];
    if (it && it.action === 'thanks' && String(it.interviewer) === '1') out.push({ company: it.company, ...(it.job != null ? { role: it.job } : {}), target: it.target, at: r.ts, ...(it.round ? { round: it.round } : {}) });
  }
  return out;
}

const CONTACT_COLUMNS = ['date', 'company', 'name', 'stage'];
const lower = (v) => String(v ?? '').trim().toLowerCase();

// Interviewers into data/contacts.tsv under its lock: a person already there (same name, same company key) keeps a type
// they already have (a recruiter stays a recruiter, so the application follow-up still finds them) and gets type
// interviewer only when the cell is empty, plus the role when the row has none; anyone new gets one row with stage and
// type interviewer. The interview record in after-apply.json is what marks them an interviewer. Returns the rows added.
export async function upsertInterviewerContacts(dataDir, contacts, today) {
  if (!contacts?.length) return 0;
  const file = join(dataDir, 'contacts.tsv');
  mkdirSync(dataDir, { recursive: true });
  return withLock(file, () => {
    const { header, rows } = parseTsv(readIf(file));
    const cols = [...(header.length ? header : CONTACT_COLUMNS)];
    for (const c of ['type', 'role']) if (!cols.includes(c)) cols.push(c);
    let added = 0;
    for (const c of contacts) {
      const mine = rows.filter((r) => lower(r.name) === lower(c.name) && companyKey(r.company) === companyKey(c.company));
      for (const r of mine) {
        if (!String(r.type ?? '').trim()) r.type = 'interviewer';
        if (c.role && !r.role) r.role = c.role;
      }
      if (!mine.length) {
        rows.push({ date: today, company: c.company, name: c.name, stage: 'interviewer', type: 'interviewer', role: c.role ?? '' });
        added++;
      }
    }
    writeTsvAtomic(file, cols, rows);
    return added;
  });
}

// The newest fill plan for the company (and role when given): what was sent, for the prep pack.
function sentPlan(dataDir, company, role) {
  const dir = join(dataDir, 'fill-plans');
  if (!existsSync(dir)) return null;
  const plans = [];
  for (const batch of readdirSync(dir).sort()) {
    const bdir = join(dir, batch);
    let files = [];
    try {
      files = readdirSync(bdir).filter((f) => f.endsWith('.json'));
    } catch {
      continue;
    }
    for (const f of files) {
      const p = readJson(join(bdir, f), null);
      if (p && same(p.company, company) && (!role || !p.role || companyKey(p.role) === companyKey(role))) plans.push(p);
    }
  }
  return plans.at(-1) ?? null;
}

// The gaps triage noted for a tracker row (its notes' missing=a / b list), for the prep pack.
export const gapsOf = (notes) => {
  const m = /\bmissing=([^;|]+)/i.exec(String(notes ?? ''));
  return m ? m[1].split(/\s+\/\s+|,\s*/).map((g) => g.trim()).filter(Boolean) : [];
};

// The research note for the company from the research cache (data/research/<cache key>.md, scripts/research-cache.mjs),
// with its age against research_cache_days; null when none is stored or the name gives no cache key.
function researchNote(paths, config, company, today) {
  try {
    const res = createCache({ dir: join(paths.dataDir, 'research'), today, limit: config?.research_cache_days ?? DEFAULT_CACHE_DAYS }).get(company);
    return res.state === 'miss' ? null : { file: res.file, fresh: res.state === 'fresh' };
  } catch (err) {
    if (err instanceof UsageError) return null;
    throw err;
  }
}

// The cached triage verdict line for a posting url ('' when none).
async function cachedVerdict(dataDir, url) {
  try {
    return (await loadCache(dataDir)).get(urlKey(url) ?? url)?.verdict ?? '';
  } catch {
    return '';
  }
}

// The saved posting for the prep pack: the fill plan's url, else (a role applied outside a batch) the tracker row's jd=
// note token or its posting url, each looked up in the job-text store (data/jds/). No fetch: a posting never saved
// stays unknown. -> { file, url } with file null when no saved text exists.
function postingFile(dataDir, plan, row) {
  const keyed = (url) => (url ? join(dataDir, 'jds', jdFileName(url)) : null);
  const candidates = [[keyed(plan?.url), plan?.url], [row?.posting?.jd ? join(dataDir, 'jds', row.posting.jd) : null, row?.posting?.url], [keyed(row?.posting?.url), row?.posting?.url]];
  const hit = candidates.find(([file]) => file && existsSync(file) && readIf(file).trim());
  return hit ? { file: hit[0], url: hit[1] ?? '' } : { file: null, url: plan?.url ?? row?.posting?.url ?? '' };
}

async function prepInputs(paths, config, company, role, today, row = null) {
  const plan = sentPlan(paths.dataDir, company, role);
  const { file: jdFile, url } = postingFile(paths.dataDir, plan, row);
  const postingText = jdFile ? readIf(jdFile) : '';
  const missing = url ? verdictMissing(await cachedVerdict(paths.dataDir, url)) : [];
  const note = researchNote(paths, config, company, today);
  const intel = intelNote(paths.root, company);
  // The research stub written at the invite (data/prep/research-<company>.md) once the student has written in it.
  const stub = join(paths.dataDir, 'prep', researchStubName(company));
  const filledStub = existsSync(stub) && researchStubFilled(readIf(stub)) ? stub : null;
  const gaps = gapsOf(row?.notes);
  const requirements = postingRequirements(postingText, missing.length ? missing : gaps, 5, { cv: readIf(join(paths.root, 'cv.md')) });
  return {
    resume: plan?.resume ?? null,
    cover: plan?.cover ?? null,
    posting: jdFile,
    postingUrl: url,
    research: note?.file ?? intel ?? filledStub,
    researchFresh: note ? note.fresh : undefined,
    // With no saved posting the stories are matched against the role title and the gaps triage noted; the posting's
    // required skills weigh double (shared matchStories).
    stories: matchStories(readIf(join(paths.root, 'interview-prep', 'story-bank.md')), postingText || [role, ...gaps].join(' '), 3, { requirements: requirements.map((r) => r.text) }),
    gaps,
    requirements,
    // The languages and topics the posting names, for the prep pack's coding-practice block (shared postingSkills).
    skills: postingSkills(postingText),
  };
}

// An interview-prep note file (<company>-<role>.md) belongs to the company whose key equals the key of a leading run of
// its name's words: 'box-data-intern' is Box's, 'boxed-data-intern' is not ("Box" must not pick it).
const ownsPrepNote = (file, key) => {
  const words = file.replace(/\.md$/, '').split(/[-_\s]+/).filter(Boolean);
  return Boolean(key) && words.some((_, i) => companyKey(words.slice(0, i + 1).join(' ')) === key);
};

// The company intel note the interview-prep mode writes (interview-prep/<company>-<role>.md), when no research note is
// cached: the personal prep pack's fallback.
function intelNote(root, company) {
  const dir = join(root, 'interview-prep');
  const key = companyKey(String(company ?? ''));
  if (!key || !existsSync(dir)) return null;
  const f = readdirSync(dir).find((n) => n.endsWith('.md') && n !== 'story-bank.md' && ownsPrepNote(n, key));
  return f ? join(dir, f) : null;
}

// ---- story bank seed ----

const SEED_SECTIONS = /experience|project|leadership|employment|\bwork\b|activit|research|volunteer/i;
const SEED_MAX = 8;
const SEED_STOP = new Set('built wrote made created helped worked using with from that this have into over using used about their them they your were been also more most than then when what which while across within through including for and the our'.split(' '));
const seedTerms = (text) => [...new Set(String(text).toLowerCase().split(/[^a-z0-9+#]+/).filter((w) => w.length >= 4 && !SEED_STOP.has(w) && !/^\d+$/.test(w)))].slice(0, 4);

/**
 * seedStoryBank(cvText, today) -> the text of a draft interview-prep/story-bank.md from the resume bullets under the
 * experience, project and leadership sections of cv.md, at most SEED_MAX stories, in the entry format of upstream
 * templates/story-bank.template.md; '' when cv.md has no such bullet. Each story's Action line is one bullet as cv.md
 * writes it, so every figure in it is cv.md's own, and it carries **Provenance:** source: cv.md. Situation, Task and
 * Result are left for the student to write.
 */
export function seedStoryBank(cvText, today = '') {
  const stories = [];
  let section = '';
  let place = '';
  for (const raw of String(cvText ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    const h2 = /^##\s+(.+)$/.exec(line);
    if (h2) {
      section = h2[1].replace(/[*_[\]{}]|\.smallcaps/g, '').trim();
      place = '';
      continue;
    }
    const h3 = /^###\s+(.+)$/.exec(line);
    if (h3) {
      place = h3[1].replace(/[*_]/g, '').trim();
      continue;
    }
    const bullet = /^[-*\u2022]\s+(.+)$/.exec(line);
    if (!bullet || !SEED_SECTIONS.test(section) || stories.length >= SEED_MAX) continue;
    const text = bullet[1].replace(/\s+/g, ' ').trim();
    if (text.length < 20) continue;
    const theme = /project/i.test(section) ? 'Project' : /leadership|activit|volunteer/i.test(section) ? 'Leadership' : 'Experience';
    const head = text.split(' ').slice(0, 8).join(' ').replace(/[.,;:]+$/, '');
    stories.push([
      `### [${theme}] ${place ? `${place}: ` : ''}${head}${text.split(' ').length > 8 ? '...' : ''}`,
      `**Source:** cv.md, ${section}${place ? `, ${place}` : ''}`,
      '**S (Situation):** Draft: the setting, in your own words.',
      '**T (Task):** Draft: what you were responsible for.',
      `**A (Action):** ${text}`,
      '**R (Result):** Draft: what changed, with figures only if they are in cv.md.',
      '**Provenance:** source: cv.md',
      `**Best for questions about:** ${seedTerms(text).join(', ') || theme.toLowerCase()}`,
    ].join('\n'));
  }
  if (!stories.length) return '';
  return [
    '# Story Bank: drafts seeded from cv.md',
    '',
    `Seeded${today ? ` on ${today}` : ''} from your resume bullets so the interview prep pack can match stories to a posting. Each Action line is a bullet exactly as cv.md writes it. Fill in the Situation, Task and Result in your own words, with figures only from cv.md, and delete a story you would not tell.`,
    '',
    '## Stories',
    '',
    stories.join('\n\n'),
    '',
  ].join('\n');
}

// Writes interview-prep/story-bank.md from cv.md when no story bank exists yet, so the prep pack has stories to match.
// Returns the line to say, or '' when nothing was written.
function seedStoryBankIfMissing(root, today) {
  const file = join(root, 'interview-prep', 'story-bank.md');
  if (existsSync(file)) return '';
  const text = seedStoryBank(readIf(join(root, 'cv.md')), today);
  if (!text) return '';
  writeAtomic(file, text);
  const n = (text.match(/^### /gm) ?? []).length;
  return `story bank: ${n} draft stories seeded from cv.md into interview-prep/story-bank.md; fill in each Situation, Task and Result in your own words`;
}

const firstName = (root) => {
  try {
    const doc = yaml.load(readIf(join(root, 'config', 'profile.yml'))) ?? {};
    return String(doc?.candidate?.full_name ?? '').trim().split(/\s+/)[0] ?? '';
  } catch {
    return '';
  }
};

export const defaultRunner = async (argv, { cwd }) => runResult(process.execPath, argv, { cwd });

/**
 * Runs one command and writes its outputs. input: { company, role, num, text, received, deadline, at, minutes, contact,
 * interviewers, notes, date }. opts: { root, dataDir, today, nowMs, busyFile, runner, say, repliesWaiting }. Returns the
 * shared result plus { written }, { notices } (one line for each status set or ask, the student's ping) and { queued }
 * (the outreach batch result for interviewer requests, or null).
 */
export async function runAfterApply(command, input, opts = {}) {
  const paths = resolvePaths({ root: opts.root, dataDir: opts.dataDir });
  const config = opts.config ?? (await loadStudentConfig({ root: paths.root }));
  const clock = createClock({ today: opts.today, timezone: config?.timezone });
  const tz = config?.timezone || clock.timeZone;
  const nowMs = opts.nowMs ?? clock.now().getTime();
  const say = opts.say ?? console.log;
  const runner = opts.runner ?? defaultRunner;
  const storeFile = join(paths.dataDir, STORE_FILE);
  if (command === 'confirm') {
    // The one-word OK on a pending interview time read from mail: the interview command for it, which also clears it.
    const pending = (readJson(storeFile, emptyStore()).pendingInterviews ?? []).filter((p) => (input.id ? p.id === input.id : !input.company || same(p.company, input.company)));
    if (pending.length !== 1) {
      const line = pending.length ? `confirm: ${pending.length} pending interviews; name one with --id (${pending.map((p) => p.id).join(', ')})` : 'confirm: no pending interview to confirm';
      say(line);
      return { lines: [line], drafts: [], events: [], prep: null, statusChanges: [], contacts: [], requests: [], written: [], notices: [], queued: null };
    }
    const p = pending[0];
    return runAfterApply('interview', { ...input, id: undefined, company: p.company, role: p.role || input.role, at: p.at, minutes: input.minutes ?? p.minutes }, { ...opts, config, nowMs });
  }
  const busyFile = opts.busyFile ?? join(paths.dataDir, 'calendar', 'busy.json');
  // Checked against the calendar only while the saved busy list is under a day old (shared busyState).
  const busy = busyState(readJson(busyFile, null), { fileMs: existsSync(busyFile) ? statSync(busyFile).mtimeMs : NaN, nowMs });
  const tracker = trackerRows(paths.dataDir);
  const row = input.company ? tracker.filter((r) => same(r.company, input.company)).at(-1) : null;
  const filled = { ...input, num: input.num ?? row?.num ?? null, role: input.role ?? row?.role ?? '' };
  const seeded = command === 'interview' || command === 'invite' ? seedStoryBankIfMissing(paths.root, clock.today()) : '';
  if (command === 'interview' || command === 'invite') {
    // The research stub's facts: the company's tracker rows and the contacts saved there.
    const companyRows = tracker.filter((r) => same(r.company, filled.company)).map((r) => ({ num: r.num, date: r.date, role: r.role, status: r.status }));
    const contacts = parseTsv(readIf(join(paths.dataDir, 'contacts.tsv'))).rows.filter((c) => c.name && same(c.company, filled.company)).map((c) => ({ name: c.name, type: c.type ?? '' }));
    filled.prep = { ...(await prepInputs(paths, config, filled.company, filled.role, clock.today(), row)), companyRows, contacts };
  }
  const closings = command === 'due' ? await closingInputs(paths.dataDir, tracker) : [];
  const thanksSent = command === 'due' ? await thanksSentFrom(paths.dataDir) : [];
  const checkinCovered = command === 'due' ? await submittedCompanies(paths.dataDir) : [];
  const res = afterApply(command, { store: readJson(storeFile, emptyStore()), input: filled, settings: config?.after_apply ?? {}, nowMs, tz, name: firstName(paths.root), busy: busy.busy, busyKnown: busy.known, tracker, closings, repliesWaiting: opts.repliesWaiting, thanksSent, checkinCovered, bigEmployers: BIG_EMPLOYERS });
  const written = [];
  const notices = [];
  if (seeded) res.lines.push(seeded);
  const today = clock.today();
  // An invite or later mail that names an explicit date and time leaves a pending interview in the store (shared
  // afterApply); it is booked only when the student confirms it. due lists the open inbox proposals as well.
  if (command === 'due') res.lines.push(...proposalLines(readProposals(join(paths.dataDir, PROPOSALS_FILE)), 'node scripts/inbox.mjs'));
  if (res.contacts.length) {
    const added = await upsertInterviewerContacts(paths.dataDir, res.contacts, today);
    res.lines.push(`contacts: ${res.contacts.length} interviewer(s) in data/contacts.tsv (${added} new)`);
  }
  let queued = null;
  if (res.requests.length) {
    const contactRows = parseTsv(readIf(join(paths.dataDir, 'contacts.tsv'))).rows;
    queued = queueInterviewerItems(paths.dataDir, { today, requests: res.requests, contactRows, mode: config?.switches?.outreach ?? 'on' });
    res.lines.push(...queuedLines(queued, filled.company));
    // An intro counts as queued only once it is on a batch (or already was); one a rail held stays 'none'.
    const onBatch = [...queued.items, ...(queued.already ?? [])].filter((it) => it.action === 'intro').map((it) => it.target);
    markQueued(res.store, filled.company, onBatch, filled.role);
  }
  for (const d of res.drafts) {
    const file = join(paths.dataDir, 'drafts', 'after-apply', d.name);
    if (unchangedIntro(join(paths.dataDir, 'drafts', 'after-apply'), d)) continue;
    writeAtomic(file, d.text);
    written.push(file);
  }
  if (res.prep) {
    const file = join(paths.dataDir, 'prep', res.prep.name);
    writeAtomic(file, res.prep.text);
    written.push(file);
  }
  // The research stub is written once: a file already there (the student's own notes) is never replaced.
  if (res.research && !existsSync(join(paths.dataDir, 'prep', res.research.name))) {
    const file = join(paths.dataDir, 'prep', res.research.name);
    writeAtomic(file, res.research.text);
    written.push(file);
  }
  // due runs every day: its calendar files are summed up in one line instead of one line per file.
  const calendarFiles = res.events.length || command === 'due' ? writeCalendar(paths.dataDir, res.events, nowMs, { prune: command === 'due', today, tz }) : [];
  if (command === 'due') {
    if (calendarFiles.length) res.lines.push(`calendar: ${calendarFiles.length} event(s) written to ${join(paths.dataDir, 'calendar')} for the Google Calendar connector`);
    const removals = readJson(join(paths.dataDir, 'calendar', 'remove.json'), []);
    if (removals.length) res.lines.push(`calendar: ${removals.length} added event(s) no longer apply; delete them by iCalUID (data/calendar/remove.json), then calendar --mark-removed UID`);
  } else written.push(...calendarFiles);
  for (const ch of res.statusChanges) {
    const out = await runner(['set-status.mjs', '--row', String(ch.num), ch.status, '--note', ch.note], { cwd: paths.root });
    const code = typeof out === 'number' ? out : (out?.code ?? 1);
    res.lines.push(code === 0 ? `set: #${ch.num} ${ch.status}` : `stale: set-status.mjs exit ${code} for #${ch.num}; status unchanged`);
    if (code === 0) notices.push(`#${ch.num} marked ${ch.status} (stale)`);
  }
  mkdirSync(paths.dataDir, { recursive: true });
  writeAtomic(storeFile, `${JSON.stringify(res.store, null, 2)}\n`);
  for (const l of res.lines) {
    say(l);
    if (/^ask: /.test(l)) notices.push(l.slice(5));
    else if (/^debrief: /.test(l)) notices.push(l);
  }
  for (const f of written) say(`wrote ${f}`);
  return { ...res, written, notices, queued };
}

// The lines for the interviewer items: what went on a batch, what waits for an address, what a rail held.
function queuedLines(q, company) {
  const out = [];
  if (q.mode !== 'on') out.push(`outreach: outreach is ${q.mode}; the interviewer drafts stay in data/drafts/after-apply and none is batched`);
  if (q.ids.length) out.push(`outreach: ${q.items.length} interviewer item(s) in ${q.ids.join(', ')}; nothing is sent before you approve the batch`);
  if (q.skipped && q.mode === 'on') out.push(`outreach: ${q.skipped} interviewer item(s) already on a batch; not queued again`);
  for (const n of q.needsAddress) out.push(`outreach: the thank-you to ${n.target} at ${n.company} needs an email address: add it to data/contacts.tsv (email column), then run after-apply.mjs interviewed --company "${company}" again`);
  for (const f of q.flagged) out.push(`outreach: ${f.name} at ${f.company} held: ${f.flags.join('; ')}`);
  return out;
}

// An intro draft (one per interviewer, offered again every run until it is on a batch) is written once: a file with the
// same name after its date prefix and the same text already exists, so the folder does not collect one copy a day.
function unchangedIntro(dir, d) {
  if (!/-intro-/.test(d.name) || !existsSync(dir)) return false;
  const tail = d.name.replace(/^\d{4}-\d{2}-\d{2}-/, '');
  return readdirSync(dir).some((f) => f.replace(/^\d{4}-\d{2}-\d{2}-/, '') === tail && readIf(join(dir, f)) === d.text);
}

const fingerprint = (event) => createHash('sha256').update(JSON.stringify(event)).digest('hex').slice(0, 16);
// added.json holds '<fingerprint>|<local start day>|<end ms>|<start ms>' per uid: the day in the user's time zone and the instant
// the event ends (an all-day event ends at local midnight after its last day). Older values carry only a fingerprint,
// or a fingerprint and a day.
const addedFp = (v) => String(v ?? '').split('|')[0];
const addedDay = (v) => String(v ?? '').split('|')[1] ?? '';
const addedEnd = (v) => Number(String(v ?? '').split('|')[2] ?? NaN);
const addedStart = (v) => Number(String(v ?? '').split('|')[3] ?? NaN);
const eventSpan = (e, tz) => (e.end?.dateTime
  ? { day: localParts(Date.parse(e.start.dateTime), tz).date, startMs: Date.parse(e.start.dateTime), endMs: Date.parse(e.end.dateTime) }
  : { day: e.start?.date ?? '', startMs: zonedMs(e.start?.date, '00:00', tz), endMs: zonedMs(e.end?.date ?? e.start?.date, '00:00', tz) });
const addedValue = (e, tz) => {
  const { day, startMs, endMs } = eventSpan(e, tz);
  return `${fingerprint(e)}|${day}|${endMs}|${startMs}`;
};
// Still ahead: the event has not ended (or, for an older value with no end, its day is not past). A bare fingerprint
// has no date at all: it is kept in added.json and never listed for removal.
const undated = (v) => !String(v ?? '').includes('|');
const stillAhead = (v, nowMs, today) => undated(v) || (Number.isFinite(addedEnd(v)) ? addedEnd(v) > nowMs : addedDay(v) >= today);
// Removable: the event has not started yet. One already under way (an interview recorded before its booked end) or
// over stays in the calendar. A value with no start falls back to stillAhead.
const notStarted = (v, nowMs, today) => (Number.isFinite(addedStart(v)) ? addedStart(v) > nowMs : stillAhead(v, nowMs, today));
const eventDay = (e, tz) => eventSpan(e, tz).day;
// OA work blocks come from plan, not due, so a due run keeps them while they lie ahead.
const KEPT_OUTSIDE_DUE = /^oa-block\./;

/**
 * One .ics per event plus the pending list for the Google Calendar connector. A uid already in pending.json is replaced,
 * so a second run on the same day leaves one entry per uid; an event marked added (added.json holds its uid and
 * fingerprint) is left out until it changes, and then it is offered again under the same uid for an update. With prune
 * (the daily due run, which emits every reminder that still applies), pending.json keeps only this run's events and OA
 * work blocks still ahead, so a moved follow-up, an applied posting's closing date or a past day drops out; remove.json
 * lists the added events that no longer apply and have not started yet, for the session to delete by iCalUID (an event
 * already under way or over, such as an interview just held, is never listed, so the user's record of it stays), and added.json drops
 * events that have ended and are no longer emitted. Days are the user's local days (tz).
 * Returns the .ics files written.
 */
export function writeCalendar(dataDir, inputs, nowMs, { prune = false, today = '', tz } = {}) {
  const dir = join(dataDir, 'calendar');
  const pendingFile = join(dir, 'pending.json');
  const added = readJson(join(dir, 'added.json'), {});
  const all = [...new Map(inputs.map((i) => [i.uid, calendarEvent(i)])).values()];
  const events = all.filter((e) => addedFp(added[e.iCalUID]) !== fingerprint(e));
  const emitted = new Set(all.map((e) => e.iCalUID));
  const kept = (e) => !events.some((x) => x.iCalUID === e.iCalUID) && (!prune || (KEPT_OUTSIDE_DUE.test(e.iCalUID) && eventDay(e, tz) >= today));
  const before = readJson(pendingFile, []);
  const pending = before.filter(kept);
  const written = [];
  for (const event of events) {
    const file = join(dir, `${event.iCalUID.replace(/@.*$/, '')}.ics`);
    writeAtomic(file, toIcs([event], { now: nowMs }));
    written.push(file);
    pending.push(event);
  }
  if (events.length || pending.length !== before.length) writeAtomic(pendingFile, `${JSON.stringify(pending, null, 2)}\n`);
  if (prune) {
    // An entry leaves added.json once its event has ended and this run no longer emits it (an ended event still emitted,
    // such as an interview not yet recorded as held, stays marked added so it is not offered again).
    const ahead = Object.fromEntries(Object.entries(added).filter(([u, v]) => emitted.has(u) || stillAhead(v, nowMs, today)));
    if (Object.keys(ahead).length !== Object.keys(added).length) writeAtomic(join(dir, 'added.json'), `${JSON.stringify(ahead, null, 2)}\n`);
    const removals = Object.keys(ahead).filter((u) => !emitted.has(u) && !KEPT_OUTSIDE_DUE.test(u) && !undated(ahead[u]) && notStarted(ahead[u], nowMs, today)).sort();
    if (removals.length || existsSync(join(dir, 'remove.json'))) writeAtomic(join(dir, 'remove.json'), `${JSON.stringify(removals, null, 2)}\n`);
  }
  return written;
}

function calendarCommand(dataDir, flags, say, tz) {
  const file = join(dataDir, 'calendar', 'pending.json');
  const pending = readJson(file, []);
  if (flags.markAdded) {
    const left = pending.filter((e) => e.iCalUID !== flags.markAdded);
    const addedFile = join(dataDir, 'calendar', 'added.json');
    const added = readJson(addedFile, {});
    for (const e of pending.filter((x) => x.iCalUID === flags.markAdded)) added[e.iCalUID] = addedValue(e, tz);
    writeAtomic(addedFile, `${JSON.stringify(added, null, 2)}\n`);
    writeAtomic(file, `${JSON.stringify(left, null, 2)}\n`);
    say(`calendar: ${pending.length - left.length} marked added, ${left.length} pending`);
    return;
  }
  if (flags.markRemoved) {
    const addedFile = join(dataDir, 'calendar', 'added.json');
    const removeFile = join(dataDir, 'calendar', 'remove.json');
    const added = readJson(addedFile, {});
    const had = flags.markRemoved in added;
    delete added[flags.markRemoved];
    const left = readJson(removeFile, []).filter((u) => u !== flags.markRemoved);
    writeAtomic(addedFile, `${JSON.stringify(added, null, 2)}\n`);
    writeAtomic(removeFile, `${JSON.stringify(left, null, 2)}\n`);
    say(`calendar: ${had ? 1 : 0} marked removed, ${left.length} left to remove`);
    return;
  }
  say(JSON.stringify(pending, null, 2));
  say(`calendar: ${pending.length} event(s) for the Google Calendar connector; .ics files in ${join(dataDir, 'calendar')}`);
}

// Values of a repeatable flag (--name V or --name=V, any number of times) and argv without them.
export function takeRepeated(argv, name) {
  const values = [];
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === `--${name}`) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`--${name} needs a value`);
      values.push(v);
      i++;
    } else if (a.startsWith(`--${name}=`)) values.push(a.slice(name.length + 3));
    else rest.push(a);
  }
  return { values, rest };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const iv = takeRepeated(argv, 'interviewer');
  const nt = takeRepeated(iv.rest, 'note');
  const { command, flags } = parseArgs(nt.rest, { flags: { company: 'string', role: 'string', text: 'string', deadline: 'string', received: 'string', at: 'string', minutes: 'int', contact: 'string', busy: 'string', date: 'string', 'mark-added': 'string', 'mark-removed': 'string', 'replies-waiting': 'int', interviewer: 'string', note: 'string', id: 'string', accept: 'string', scheduled: 'boolean' } });
  if (!COMMANDS.includes(command)) throw new UsageError(`usage: after-apply.mjs <${COMMANDS.join('|')}> [flags]`);
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const say = deps.say ?? console.log;
  if (command === 'calendar') {
    const config = deps.config ?? (await loadStudentConfig({ root: paths.root }));
    calendarCommand(paths.dataDir, flags, say, config?.timezone || createClock({ timezone: config?.timezone }).timeZone);
    return 0;
  }
  const needsCompany = !['plan', 'due', 'confirm', 'stale'].includes(command);
  if (flags.accept !== undefined && (command !== 'stale' || !/^(all|\d+)$/.test(String(flags.accept).trim()))) throw new UsageError('--accept goes with stale and takes a tracker # or all');
  if (needsCompany && !flags.company) throw new UsageError(`${command} needs --company`);
  if (flags.text && !existsSync(flags.text)) throw new UsageError(`no text file ${flags.text}`);
  if (flags.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(flags.deadline)) throw new UsageError('--deadline must be YYYY-MM-DD');
  if ((iv.values.length || nt.values.length) && !['invite', 'interview', 'interviewed'].includes(command)) throw new UsageError('--interviewer and --note go with invite, interview or interviewed');
  if (iv.values.some((v) => !String(v).split(':')[0].trim())) throw new UsageError("--interviewer needs a name: 'NAME' or 'NAME:ROLE'");
  if (command === 'stale' && flags.accept !== undefined) {
    const refused = staleAcceptRefusal(flags, deps.env ?? process.env);
    if (refused) {
      say(`after-apply: ${refused}`);
      return 3;
    }
  }
  const input = { company: flags.company, role: flags.role, text: flags.text ? readFileSync(flags.text, 'utf8') : '', deadline: flags.deadline, received: flags.received, at: flags.at, minutes: flags.minutes, contact: flags.contact, interviewers: iv.values, notes: nt.values, date: flags.date, id: flags.id, accept: flags.accept };
  try {
    const res = await runAfterApply(command, input, { root: flags.root, dataDir: flags.dataDir, today: flags.today, busyFile: flags.busy, runner: deps.runner, say, nowMs: deps.nowMs, config: deps.config, repliesWaiting: flags.repliesWaiting });
    for (const n of res.notices) say(`notice: ${n}`);
  } catch (err) {
    if (/needs at as/.test(err.message)) throw new UsageError(err.message);
    throw err;
  }
  return 0;
}

if (isMain(import.meta.url)) await runCli(() => main());

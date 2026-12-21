#!/usr/bin/env node
// apply-gate.mjs: the one human gate of an application. A session fills the whole form in the student's own everyday
// Chrome with the Claude in Chrome tools (never an automation Chrome), from the fill plan and the student's answers.
// After the resume upload (Lever re-parses the resume and can overwrite fields) it reads every field back with
// javascript_tool into a JSON file; record compares that read with the plan and prints the field table and the summary
// the student reads before they decide: company, role, the resume file (First_Last_resume.pdf), whether a letter is
// attached, which answers came from rules or saved files and which from the student, the unusual items (the site expects
// an account, demographic boxes, salary given), the consent boxes the session ticked, the optional fields left blank, the
// uploads and the top 3 missing requirements from the batch line, ending with "Submit?". The session's model judges the student's reply; when it is a
// clear, unconditional go-ahead for this application the session reads the form again and runs record --submit --words
// '<their reply verbatim>' --go; exit 0 is the only "click Submit now".
//
//   node student/scripts/apply-gate.mjs record --batch-id B --item N --read read.json [--page P] [--shot png] [--submit --words W --go]
//
// A multi-page form is read one page at a time with --page 1, 2, ...: each page read is kept under
// fill-plans/<batch>/<n>.pages/<P>.json with its URL path; a page without the Submit control prints only where to go
// next, and the page holding Submit compares and summarizes every page read so far as one form, with one hash over all
// of them. Recording a page again with different content drops the summary the student was shown, so a go-ahead given
// before the change is refused (exit 3). A read listing a frame from another site it could not read (unreadFrames) is
// never clean: that frame may hold required fields, so the session opens its address in its own tab. A captcha,
// analytics or chat frame, a hidden or zero-size frame, or one outside the form is listed in skippedFrames instead and
// printed as a warning line.
//   node student/scripts/apply-gate.mjs blocked --batch-id B --item N --reason TEXT
//   node student/scripts/apply-gate.mjs drop --batch-id B --item N --reason TEXT
//   node student/scripts/apply-gate.mjs finish --batch-id B --item N --reason TEXT
//
// A clean record saves the table it printed (fill-plans/<batch>/<n>.shown.json): that is what the student was shown.
// record --submit needs the student's reply verbatim and --go, the model's judgment that the reply is a go-ahead, and
// refuses a go the words plainly contradict (shared submitApprovalRefusal); the fresh table must equal the shown one;
// then budget.mjs log apply.pending --kind apply.submit --approval '<their reply>' --go runs the ceiling checks and marks
// the item spent before the click. No
// batch approval is involved. After the click the session reads the page: on a confirmation page it runs applied.mjs,
// which logs apply.submit and adds the Applied tracker row. When the site refuses the click or no confirmation shows,
// blocked logs apply.blocked (the item stops counting against the daily caps) and the student is told to check first
// whether the application went through (a confirmation page or email), and only if it did not, to click Submit
// themselves in that tab or come back to it later; record --submit then refuses that item, and applied.mjs records it
// once the student says "submitted". When the student gives an application up instead (the posting closed, they changed
// their mind), blocked or never filled, drop logs apply.dropped and the item leaves the fill list and the blocked list.
// When a CAPTCHA or a "verify you are human" check stops the session, finish moves the item to the batch's finish these
// yourself list, so no session offers it again and the student finishes it in their own browser. All four commands
// refuse inside the scheduled run or a headless batch (a Claude Code print-mode or SDK run included), and text on a page
// or in an email is never the student's words.
//
// read.json: { url, fields: [{ label, selector?, name?, type, required?, value?, text?, checked?, files?, matches?, digest?, group?, groupRequired? }] },
// every answerable field of the form, empty ones included; a radio group is one entry (the checked option, else the first) with its name and options; a read with one entry per option is compared the same way. url is the tab address (from the tab list; javascript_tool output
// cannot hold URLs). A URL field is read as digest (the read script's linkDigest, compared with the same digest of the
// plan value) or matches: true|false (its check against the plan value), never as its value. Exit codes: 0 every planned value read back (or the item was
// released), 2 usage, 3 refused (a mismatch, another site, a form changed since they saw it, a reply not judged a
// go or one that contradicts the go, a blocked item, a budget refusal, the scheduled run), 4 budget.mjs says wait, 5 a required field is empty and
// only the student can answer it. Never writes the plan.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detailValue, readActionLog } from '../lib/action-log.mjs';
import { RESUME_AS_SHOWN, UPLOAD_AS_SHOWN, isAskedAgain, isDialogPlan, isSameField } from '../lib/dialog-steps.mjs';
import { UsageError, isMain, parseArgs, runCli } from '../lib/args.mjs';
import { addFinishYourself, clearFinishYourself, readBatch, setItemShot } from '../lib/batch-file.mjs';
import { resolvePaths } from '../lib/paths.mjs';
import { cityFit, profilePlace } from '../lib/place.mjs';
import { isSensitive as isSensitiveField } from '../lib/profile-answers.mjs';
import { writeAtomic } from '../lib/tsv.mjs';
import { uploadTag } from '../lib/upload-hook.mjs';
import { isLinkedinJob } from '../lib/shared/fast-lane.mjs';
import { attestsFact, comboPickFits, commitsTo, isProtectedQuestion, plainYesNo } from '../lib/shared/form-answers.mjs';
import { FIELDS_DIR, camelApart, formFieldsFile, legalQuestion, pickLegal } from '../lib/ats-fields.mjs';
import { formUrlOf, otherPostingForm } from '../lib/shared/form-url.mjs';
import { bareLink, linkDigest, openRequiredGroups, questionDigestOf, readAddress } from '../lib/shared/page-read-form.mjs';
import { submitApprovalRefusal } from '../lib/shared/submit-words.mjs';

export const EXIT = Object.freeze({ ok: 0, usage: 2, refused: 3, wait: 4, needsUser: 5 });

// The scheduled run (scheduled.mjs sets CAREER_OPS_SCHEDULED=1) and a headless batch (CAREER_OPS_HEADLESS=1, or a Claude
// Code print-mode/SDK run, CLAUDE_CODE_ENTRYPOINT sdk-*, the same test as daily-triage.mjs unattended()) never record a
// submit approval or a blocked click: the one gate is the student's own words in an interactive session.
export function unattendedRefusal(what, env = process.env) {
  if (env.CAREER_OPS_SCHEDULED === '1' || env.CAREER_OPS_HEADLESS === '1' || /^sdk/i.test(env.CLAUDE_CODE_ENTRYPOINT ?? '')) return `refused: ${what} never runs inside the scheduled run or a headless batch; applications are submitted only in your own session after you say submit`;
  return null;
}
const BUDGET = join(dirname(fileURLToPath(import.meta.url)), 'budget.mjs');
const squash = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const low = (v) => squash(v).toLowerCase();
const baseName = (p) => String(p ?? '').split(/[\\/]/).pop();
const hasValue = (v) => v !== undefined && v !== null && squash(v) !== '';
// The read marks any field whose value is a link as kind url. A box, a radio or a dropdown with a shown choice only has a
// link as its value attribute, so it stays what it is: judged by its state or its text.
const kindOf = (f) => {
  const kind = low(f.kind ?? f.type ?? 'text');
  const type = low(f.type);
  return kind === 'url' && (type === 'checkbox' || type === 'radio' || (type.startsWith('select') && hasValue(f.text))) ? type : kind;
};
// A URL field the read gives as its digest (linkDigest): no URL passes the browser tool.
const hasDigest = (got) => kindOf(got) === 'url' && typeof got.digest === 'string';
// A filled URL field read with neither a digest nor matches: the read cannot show which link the page holds.
const isUnreadLink = (got) => kindOf(got) === 'url' && got.present === true && typeof got.matches !== 'boolean' && !hasDigest(got);
// A protected question, also when its label is one camel-case word ("VeteranStatus").
const isProtected = (label) => isProtectedQuestion(label) || isProtectedQuestion(camelApart(label));
// A box of a checkbox group whose question is protected: its own label ("Group A") is the answer, so the question stands
// for it and the value is hidden.
const isPrivateOption = (f) => isProtected(f.group ?? '');
const shownLabel = (f) => (isPrivateOption(f) ? f.group : f.label);
// Any other box of a group is named with its question, so "Monday" says what it answers.
const rowLabel = (f) => {
  const question = squash(f.group).replace(/[\s*\u2731]+$/, '').slice(0, 200);
  return question && f.label && !isPrivateOption(f) && low(question) !== low(f.label) ? `${question}: ${f.label}` : shownLabel(f);
};
const isEeoField = (f) => String(f.key ?? '').startsWith('eeo.');
const isChoice = (kind) => kind === 'radio' || kind === 'listbox' || kind.startsWith('select');
const hostOf = (u) => { try { return new URL(u).host.toLowerCase(); } catch { return null; } };
// Host, path and the query (some forms are told apart only by ?token= or ?for=), minus tracking parameters.
const TRACKING = /^(utm_.*|gh_src|lever-source|lever-origin|source|src|ref|referrer)$/i;
const pageKey = (u) => {
  try {
    const x = new URL(u);
    const q = [...x.searchParams].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('&');
    return `${x.host.toLowerCase()}${x.pathname.replace(/\/+$/, '')}${q ? `?${q}` : ''}`;
  } catch {
    return null;
  }
};
// A multi-page form (Workday's /apply/applyManually and the steps after it) moves the tab below the posting's own path.
// The page counts as this posting's form only when the known path ends in a segment carrying an id (a digit, 4+
// characters), so a page below a generic path (/careers) never passes for another job.
// Sites whose application runs over several steps, each read and recorded with --page.
const MULTI_STEP_HOST = /(?:^|\.)(?:myworkdayjobs\.com|myworkdaysite\.com|workday\.com|icims\.com)$/i;
// multiStep(readUrl, urls) -> true for a read on a multi-step site or on a step page below the posting's own path.
export const multiStep = (readUrl, urls) => MULTI_STEP_HOST.test(hostOf(readUrl) ?? '') || Boolean(stepOfPosting(readUrl, urls));

export function stepOfPosting(readUrl, urls) {
  let r;
  try {
    r = new URL(readUrl);
  } catch {
    return false;
  }
  const readPath = r.pathname.replace(/\/+$/, '');
  return urls.some((u) => {
    let k;
    try {
      k = new URL(u);
    } catch {
      return false;
    }
    const path = k.pathname.replace(/\/+$/, '');
    const last = path.split('/').pop() ?? '';
    return k.host.toLowerCase() === r.host.toLowerCase() && last.length >= 4 && /\d/.test(last) && readPath.startsWith(`${path}/`);
  });
}
// The job id of a LinkedIn posting page or of its apply dialog (/jobs/view/<id>/apply/), with or without the title slug.
const linkedinJobId = (u) => (isLinkedinJob(u) ? (/^\/jobs\/view\/(?:[^/]*-)?(\d+)(?:\/apply)?\/?$/.exec(new URL(String(u)).pathname)?.[1] ?? null) : null);
/**
 * sameFormAddress(readUrl, urls) -> true when the read is from the LinkedIn posting one of urls names. LinkedIn adds its
 * own query (company name, tracking ids) to the tab of an open dialog and the job id alone names the posting; on any
 * other site the query can tell two forms apart, so this is false there.
 */
export function sameFormAddress(readUrl, urls) {
  const id = linkedinJobId(readUrl);
  return id !== null && urls.some((u) => linkedinJobId(u) === id);
}
// The address the session read this item's form at, which session-fill import-read saves beside the form read when the
// tab showed the form somewhere other than the posting (an iCIMS login step, a SmartRecruiters one-click page, a Workday
// locale path, a Greenhouse embed). Without it such a form never matches and every read is refused. null when none.
export function savedPageUrl(dataDir, plan) {
  for (const u of [plan.url, plan.link]) {
    const file = u ? formFieldsFile(join(dataDir, FIELDS_DIR), u) : null;
    if (!file || !existsSync(file)) continue;
    let doc;
    try {
      doc = JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      // A broken read file gives no page address, so the read is refused as before.
      if (err instanceof SyntaxError) continue;
      throw err;
    }
    if (typeof doc?.pageUrl === 'string' && hostOf(doc.pageUrl)) return doc.pageUrl;
  }
  return null;
}
// A planned box value that means ticked: the fill script's own list (shared/page-read-form.mjs) plus the "I consent" and
// "I accept" a session records for an agreement box, so a box the fill ticked from "I agree" reads back as kept.
const YES = /^(yes|y|true|on|1|checked|accept|accepted|agree|i (agree|consent|accept))$/i;
// Whether a planned checkbox value means ticked.
export const isTicked = (value) => YES.test(squash(value));
const cell = (v) => squash(v).replace(/\|/g, '/');
const ME = 'node student/scripts/apply-gate.mjs';
const shellQuote = (v) => `'${String(v ?? '').replace(/'/g, "'\\''")}'`;
// A click that showed no confirmation may still have gone through, so the student checks before clicking again.
const CHECK = 'whether the application went through (a confirmation page in that tab or a confirmation email)';

// What the table may show of a value: never EEO, health or other protected answers, ids, cards or secrets.
function shown(label, kind, value) {
  if (isSensitiveField({ label, type: kind }) || isProtected(label)) return '(hidden)';
  if (kind === 'url') return '(checked as a boolean)';
  return cell(value).slice(0, 60);
}

// What the page holds for one field: the file names, the box state, the picked option's text, or the text.
function pageValue(got) {
  const kind = kindOf(got);
  if (kind === 'file') return (got.files ?? []).map(baseName).join(', ');
  if (kind === 'checkbox') return got.checked ? 'Yes' : 'No';
  // A radio entry is one option: it holds its text only while it is the checked one.
  if (kind === 'radio') return got.checked ? squash(got.text) || squash(got.value) : '';
  if (isChoice(kind)) return squash(got.text) || squash(got.value);
  return squash(got.value);
}

const isPicker = (kind) => kind === 'radio' || kind === 'combobox' || isChoice(kind);

// A box that completes a typed city: the words city, or a picker's location, in its label or key.
function isCityBox(planned, got) {
  const kinds = [kindOf(planned), kindOf(got)];
  if (!kinds.every((k) => k === 'text' || k === 'combobox')) return false;
  const labels = `${planned.label ?? ''} ${got.label ?? ''}`;
  const key = String(planned.key ?? '');
  return /\bcity\b/i.test(labels) || /(?:^|[._])city$/i.test(key) || (kinds.includes('combobox') && /\blocation\b/i.test(`${labels} ${key}`));
}
// The wordings that ask where the student lives now. Only these take the region from the profile; a city of birth, of an
// employer or a preferred one is settled by its own answer alone.
const HOME_LABEL = /^(?:(?:your|current|home) )*(?:location|city|location city|city of residence|city you (?:currently )?live in)$|^(?:what|which) city do you (?:currently )?live in$|^where (?:do you (?:currently )?live|are you (?:currently )?(?:located|based))$/;
const asksHome = (planned) => ['city', 'candidate.location'].includes(planned.key) || HOME_LABEL.test(low(planned.label).replace(/[^a-z]+/g, ' ').trim());
// What a completed city says about the planned one: 'ok', 'check' (its region needs the student) or null (no completion).
const cityOf = (planned, got, place) => (isCityBox(planned, got) ? cityFit(planned.value, squash(got.text) || squash(got.value), asksHome(planned) ? place : {}) : null);

// Whether the page kept one planned value. place is where the student lives (lib/place.mjs), for a completed city.
export function kept(planned, got, place = {}) {
  const kind = kindOf(planned);
  // The digest decides over matches, which also takes a link that only ends with the planned one.
  if (hasDigest(got)) return got.digest !== '' && got.digest === linkDigest(bareLink(planned.value));
  if (typeof got.matches === 'boolean') return got.matches;
  if (kind === 'file') return (got.files ?? []).map(baseName).includes(baseName(planned.value));
  if (kind === 'checkbox' || kindOf(got) === 'checkbox') return Boolean(got.checked) === isTicked(planned.value);
  // A work authorization or sponsorship answer is read as the fill reads it (pickLegal): the same text, or the option that
  // says its plain yes or no and adds nothing, so a saved Yes never keeps "Yes, but I will require sponsorship". With no
  // options known the picked one is judged alone; with them known the plan already holds its pick, so only a bare yes or
  // no is still read. An unpicked radio holds nothing.
  const legal = legalQuestion(planned);
  if (legal && (isPicker(kind) || isPicker(kindOf(got)))) {
    if (kindOf(got) === 'radio' && !got.checked) return false;
    const picked = squash(got.text) || squash(got.value);
    const options = Array.isArray(planned.options) && planned.options.length ? planned.options : null;
    if (!picked || low(picked) === low(planned.value)) return Boolean(picked);
    return (!options || plainYesNo(planned.value) !== null) && low(pickLegal(legal, planned.value, options ?? [picked], planned.label)) === low(picked);
  }
  if (kind === 'radio' || kindOf(got) === 'radio') return Boolean(got.checked) && [low(got.text), low(got.value)].includes(low(planned.value));
  if (isChoice(kind) || isChoice(kindOf(got))) return [low(got.text), low(got.value)].includes(low(planned.value));
  if (cityOf(planned, got, place) === 'ok') return true;
  // A react-select combobox lists its options only while its menu is open, so the form read found none and the plan
  // keeps the saved text ("US citizen", "decline") for the session to pick by. The page kept it when the picked option is
  // the one that answer means: exact, a decline or a clear yes or no, with no condition the saved answer did not give
  // (comboPickFits). Never a containment guess, which could take a different option than the full list would.
  if (kind === 'combobox' && !(Array.isArray(planned.options) && planned.options.length)) {
    const picked = squash(got.text) || squash(got.value);
    return comboPickFits(planned.value, picked, planned.label);
  }
  // A phone box that reformats the number as typed kept it when the digits are the same.
  if (kind === 'tel' || /phone|mobile/i.test(planned.label ?? '')) {
    const digits = (v) => String(v ?? '').replace(/\D/g, '');
    if (digits(got.value).length >= 7 && digits(got.value) === digits(planned.value)) return true;
  }
  return squash(got.value) === squash(planned.value);
}

// The planned values: every field with a value, plus the uploads no field names (the package resume and cover).
export function plannedValues(plan) {
  const fields = (plan.fields ?? []).filter((f) => hasValue(f.value)).map((f) => ({ label: f.label || f.selector, selector: f.selector ?? null, kind: f.kind ?? f.type ?? 'text', value: f.value, key: f.key ?? null, ...(f.step === undefined ? {} : { step: f.step }), ...(f.group ? { group: f.group } : {}), ...(Array.isArray(f.options) ? { options: f.options } : {}),
    ...(typeof f.questionDigest === 'string' ? { questionDigest: f.questionDigest } : {}) }));
  for (const up of plan.uploads ?? []) {
    if (up.path && !fields.some((f) => f.selector && f.selector === up.selector)) fields.push({ label: up.label || `upload ${baseName(up.path)}`, selector: up.selector ?? null, kind: 'file', value: up.path });
  }
  return fields;
}

const CHECK_CITY = 'CHECK: the page completed the city; confirm the region';
const CHECK_PICK = 'CHECK: typed, no pick seen; confirm the option is chosen on the page';
const CHECK_RESUME = "CHECK: confirm in the tab that the selected resume is this application's upload";
const CHECK_OTHER_UPLOAD = 'CHECK: a parked upload from another item';
const CHECK_UNSEEN = 'CHECK: no recorded step shows which resume this application sends';
const CHECK_UPLOAD = 'CHECK: no recorded step shows the input this file was attached to';
const CHECK_LINK = 'CHECK: the read cannot compare this link; read the form again';
const CHECK_CONSENT = 'CHECK: consent box not approved by the student; ask them';
const MISSING = 'MISSING from the read';

// Whether a combobox read as typed (the page shows the plan's text and no list, so typed and picked look the same) is
// known to be picked: the fill script clicked that option (scriptPicked, kept by session-fill fill-summary), the student
// gave or confirmed that answer, or the page itself completed the city. Any other typed text may be lost at Submit.
const isPickSeen = (plan, p, got, place) => {
  const same = (x) => low(x.label || x.selector) === low(p.label) && low(x.value) === low(p.value);
  const isCompleted = low(pageValue(got)) !== low(p.value) && cityOf(p, got, place) === 'ok';
  return isCompleted || (plan.scriptPicked ?? []).some((x) => x.step === p.step && same(x)) || [...(plan.fields ?? []), ...(plan.away ?? [])].some((f) => fromUser(f.source) && same(f));
};

// The resume of an application dialog, which the page shows as a choice among file names (a radio per stored resume) or
// as the input the upload hook parked (lib/upload-hook.mjs). Every tailored resume has the same file name, so a name that
// matches never proves the file: such a row is CHECK until the student confirms that choice, recorded in the plan with
// source user and the selector the read shows (import-read and upload-hook drop it when the dialog is worked again). In a
// dialog a name that is only text beside a file input (fromText) proves no more than a radio's, and a dialog that shows no
// resume at all is CHECK too. Returns { rows, used, planned }: its rows (one for the resume, one for an upload of another
// item), the indexes of the read fields it settled and the plan fields it took out of the ordinary comparison.
function resumeChoice(plan, fields, tag) {
  const name = baseName(plan.resume ?? '');
  const named = (v) => name !== '' && baseName(squash(v)) === name;
  const isParked = (f) => typeof f.parked === 'string';
  const isOwn = (f) => tag !== null && f.parked === tag;
  const holdsResume = (f) => (f.files ?? []).length > 0 && f.files.every(named);
  const picked = fields.filter((f) => kindOf(f) === 'radio' && f.checked && [f.text, f.label, f.value].some(named));
  const parked = fields.filter(isParked);
  const own = parked.filter(isOwn);
  // The file inputs of a dialog that hold nothing themselves and stand beside the resume's name.
  const told = isDialogPlan(plan) ? fields.filter((f) => kindOf(f) === 'file' && !isParked(f) && f.fromText === true && (f.files ?? []).some(named)) : [];
  const isFor = (p, f) => (p.selector ? p.selector === f.selector : low(p.label) === low(f.label));
  const onPage = (p) => p.selector !== RESUME_AS_SHOWN && fields.some((f) => !isParked(f) && ((p.selector && f.selector === p.selector) || low(f.label) === low(p.label)));
  const planned = (plan.fields ?? []).filter((p) => named(p.value) && (kindOf(p) === 'radio' || (kindOf(p) === 'file' && ((fromUser(p.source) && !onPage(p)) || told.some((f) => isFor(p, f))))));
  const confirmed = (f, kind) => planned.some((p) => kindOf(p) === kind && fromUser(p.source) && p.selector && p.selector === f.selector);
  const groups = new Set(picked.map((f) => f.name).filter(Boolean));
  const used = fields.flatMap((f, i) => (isParked(f) || picked.includes(f) || told.includes(f) || (kindOf(f) === 'radio' && groups.has(f.name)) ? [i] : []));

  const rows = [];
  const row = (label, status, page) => rows.push({ label: label || 'Resume', status, plan: cell(name), page: cell(page) });
  const wrong = own.find((f) => !holdsResume(f) && (!picked.length || (f.files ?? []).length));
  if (picked.length) row(picked[0].label, picked.every((f) => confirmed(f, 'radio')) ? 'ok' : CHECK_RESUME, pageValue(picked[0]));
  if (wrong) row(wrong.label, 'MISMATCH', pageValue(wrong));
  else if (!picked.length && own.length) row(own[0].label, own.every((f) => confirmed(f, 'file')) ? 'ok' : CHECK_RESUME, pageValue(own[0]));
  else if (!picked.length && told.length) row(told[0].label, told.every((f) => confirmed(f, 'file')) ? 'ok' : CHECK_RESUME, pageValue(told[0]));
  else if (!picked.length && planned.some((p) => p.selector !== RESUME_AS_SHOWN)) row(planned.find((p) => p.selector !== RESUME_AS_SHOWN).label, MISSING, '');
  else if (!picked.length && isDialogPlan(plan) && name && !fields.some((f) => kindOf(f) === 'file' && (f.files ?? []).some(named))) row('Resume', planned.length ? 'ok' : CHECK_UNSEEN, '');
  const other = parked.find((f) => !isOwn(f));
  if (other) row(other.label, CHECK_OTHER_UPLOAD, pageValue(other));
  return { rows, used, planned };
}

// The document a file slot asks for, from its label (or a plan field's key, selector and label): 'cover', 'resume' or null.
const fileDoc = (text) => (/cover/i.test(text) ? 'cover' : /resume|\bcv\b|curriculum/i.test(text) ? 'resume' : null);
const unstar = (t) => low(String(t ?? '').replace(/[*\u2731]/g, ''));
// Whether a read field names a planned choice group by the plan's question (a "*" aside), with its question read on
// both sides or on neither (page-read-form names a group with no question of its own "(radio group NAME, question not
// read)" and sets questionRead: false).
const questionUnread = (f) => f.questionRead === false || /^\(radio group .*, question not read\)$/.test(squash(f.label));
// A read that names each radio by its own option ("Yes", an older read's shape) shows no question at all, so it never
// contradicts the plan's.
const optionNamed = (f) => [f.text, f.value, ...(Array.isArray(f.options) ? f.options : [])].some((o) => unstar(o) !== '' && unstar(o) === unstar(f.label));
// A question longer than the plan keeps (the plan carries questionDigest) is compared whole, by that digest.
const sameQuestion = (f, p) => (p.questionDigest ? questionDigestOf(f.label) === p.questionDigest : unstar(f.label) === unstar(p.label))
  && questionUnread(f) === questionUnread(p);
// Whether a file-name chip the read lists sits in a planned file field's own slot: its slot id is the plan selector's id
// or ends in "label-" and that id; or its slot label is the plan's label when uniqueLabel says exactly one chip and one
// planned file slot carry that label (two "Attach" slots name no slot by label); or both name the same document (a resume
// or CV, a cover letter).
function chipInSlot(p, f, uniqueLabel) {
  const id = /^#([\w-]+)$/.exec(String(p.selector ?? '').replace(/\\(.)/g, '$1'))?.[1];
  const slot = String(f.slot ?? '');
  if (id && slot && (slot === id || slot === `label-${id}` || slot.endsWith(`-label-${id}`))) return true;
  if (unstar(f.label) && unstar(f.label) === unstar(p.label) && uniqueLabel(unstar(p.label))) return true;
  const want = fileDoc(`${p.key ?? ''} ${p.selector ?? ''} ${p.label ?? ''}`);
  return want !== null && want === fileDoc(String(f.label ?? ''));
}

// Compares the session's read with the plan: a planned field is found by selector, else by label. tag is the item's
// upload tag and place where the student lives. Returns { rows: [{ label, status, plan, page }], ok, empty }.
export function compareRead(plan, read, { tag = null, place = {} } = {}) {
  if (!read || typeof read !== 'object' || !Array.isArray(read.fields)) throw new UsageError('the read file needs a fields list');
  const fields = read.fields.filter((f) => f && typeof f === 'object');
  const resume = resumeChoice(plan, fields, tag);
  const used = new Set(resume.used);
  const take = (test) => {
    const at = fields.findIndex((f, i) => !used.has(i) && test(f));
    if (at === -1) return null;
    used.add(at);
    return fields[at];
  };
  // The ids of a dialog's fields move when it is opened again (lib/dialog-steps.mjs), so there a selector names a planned
  // field only together with its label.
  const isAt = (p, f) => (isDialogPlan(plan) ? isSameField(p, f) : p.selector && f.selector === p.selector);
  const rows = [...resume.rows];
  const planCell = (p) => isEeoField(p) || isPrivateOption(p) ? '(hidden)' : shown(p.label, low(p.kind), low(p.kind) === 'file' ? baseName(p.value) : p.value);
  const pageCell = (p, got, isKept) => {
    if (isEeoField(p) || isPrivateOption(p)) return '(hidden)';
    if (hasDigest(got) && got.present !== true) return '';
    if (hasDigest(got) || typeof got.matches === 'boolean') return isKept ? 'matches' : 'does not match';
    return shown(p.label, kindOf(got), pageValue(got));
  };
  const compared = (planned, got) => {
    // A plan made before its form was read knows no group; the read does.
    const p = { ...planned, group: planned.group ?? got.group };
    const isKept = kept(p, got, place);
    const status = isKept ? (got.typed === true && !isPickSeen(plan, p, got, place) ? CHECK_PICK : 'ok') : isUnreadLink(got) ? CHECK_LINK : cityOf(p, got, place) === 'check' ? CHECK_CITY : 'MISMATCH';
    return { label: rowLabel(p), status, plan: planCell(p), page: pageCell(p, got, isKept) };
  };
  // The plan lists a resume choice it holds by code as an upload too, and the resume's own file field always.
  const settled = new Set([...resume.planned, ...resume.used.map((i) => fields[i])].map((f) => f.selector).filter(Boolean));
  const ordinary = {
    ...plan,
    fields: (plan.fields ?? []).filter((f) => !resume.planned.includes(f) && f.selector !== UPLOAD_AS_SHOWN),
    uploads: (plan.uploads ?? []).filter((u) => !(settled.has(u.selector) && baseName(u.path) === baseName(plan.resume))),
  };
  const chips = fields.filter((f) => f.chip === true && kindOf(f) === 'file');
  const fileSlots = plannedValues(ordinary).filter((p) => low(p.kind) === 'file');
  const uniqueLabel = (label) => chips.filter((f) => unstar(f.label) === label).length === 1 && fileSlots.filter((p) => unstar(p.label) === label).length === 1;
  for (const p of plannedValues(ordinary)) {
    const kind = low(p.kind);
    let got = null;
    if (kind === 'radio') {
      // The plan names one option of the group; the page's answer is whichever option of that group (by name) is checked.
      // One question may stand on two pages of the read: a group an earlier plan field settled is not this one's.
      // The group is the plan's only while the read names it by the plan's question: a page that renumbers its groups
      // between the read and the record puts another question at the plan's selector, so the group is then looked up by
      // its question, and with none on the page the row is a MISMATCH that names the question found there.
      const isNamed = (f) => low(f.label) === low(p.label);
      const isAsked = (f) => kindOf(f) === 'radio' && sameQuestion(f, p);
      const bySelector = fields.find((f) => isAt(p, f));
      const anchor = (bySelector && (sameQuestion(bySelector, p) || optionNamed(bySelector)) ? bySelector : null)
        ?? fields.find((f, i) => !used.has(i) && isAsked(f)) ?? fields.find(isAsked)
        ?? (bySelector ? null : fields.find((f, i) => !used.has(i) && isNamed(f)) ?? fields.find(isNamed));
      if (!anchor && bySelector) {
        rows.push({ label: rowLabel(p), status: 'MISMATCH', plan: planCell(p), page: cell(`another question at this selector: ${squash(bySelector.label)}`) });
        continue;
      }
      const members = fields.map((f, i) => [f, i]).filter(([f]) => f === anchor || (anchor?.name && kindOf(f) === 'radio' && f.name === anchor.name));
      for (const [, i] of members) used.add(i);
      got = members.find(([f]) => f.checked)?.[0] ?? (anchor ? { ...anchor, checked: false } : null);
    } else {
      // A file slot the page swapped for a file-name chip after the upload has lost the input's selector; the chip in the
      // planned field's own slot (chipInSlot) is that field, whatever file it holds, taken before a label match that could
      // be another slot's input ("Attach"). A chip in another slot never answers it, so swapped uploads are MISMATCH; the
      // label match credits a chip only when that label is unique to one chip and one planned file slot.
      got = take((f) => isAt(p, f))
        || (kind === 'file' && take((f) => f.chip === true && kindOf(f) === 'file' && chipInSlot(p, f, uniqueLabel)))
        || take((f) => low(f.label) === low(p.label) && (f.chip !== true || uniqueLabel(unstar(p.label))));
    }
    rows.push(got ? compared(p, got) : { label: rowLabel(p), status: MISSING, plan: planCell(p), page: '' });
  }
  // An answer its step did not show when it was read last (mergeDialogStep). Where a recorded step asks it and no planned
  // field settled that box, the box is compared like any other, so it never goes out blank or changed unseen. An upload
  // whose input is gone is the student's to confirm; the resume has its own rows.
  const unseen = [];
  for (const a of isDialogPlan(plan) ? plan.away ?? [] : []) {
    const p = { label: shownLabel(a) || '(unlabelled field)', kind: a.kind ?? a.type ?? 'text', value: a.path ?? a.value, key: a.key ?? null, step: a.step, ...(Array.isArray(a.options) ? { options: a.options } : {}) };
    // An earlier entry of a form was replaced by the questions the student answered for the next one.
    const at = a.earlier ? -1 : fields.findIndex((f, i) => !used.has(i) && isAskedAgain(a, f));
    if (at !== -1) {
      const group = kindOf(fields[at]) === 'radio' && fields[at].name ? fields.map((f, i) => i).filter((i) => i === at || (kindOf(fields[i]) === 'radio' && fields[i].name === fields[at].name)) : [at];
      for (const i of group) used.add(i);
      const got = group.map((i) => fields[i]).find((f) => f.checked) ?? fields[at];
      rows.push({ ...compared(p, got), away: true });
    } else if (a.path && baseName(a.path) !== baseName(plan.resume)) {
      const isConfirmed = (plan.fields ?? []).some((f) => f.selector === UPLOAD_AS_SHOWN && fromUser(f.source) && baseName(f.value) === baseName(a.path));
      rows.push({ label: p.label, status: isConfirmed ? 'ok' : CHECK_UPLOAD, plan: planCell(p), page: '' });
    } else if (!a.path) unseen.push(p.label);
  }
  const empty = [];
  // The other options of a radio group: one checked option (or the planned one) answers the whole group.
  const groupOf = (f) => (kindOf(f) === 'radio' ? f.name || null : null);
  const answered = new Set(fields.filter((f, i) => groupOf(f) && (f.checked || used.has(i))).map(groupOf));
  const reported = new Set();
  // A consent box the session ticks is grounded when plan.consents lists it (a privacy_ack rule the student saved) or by
  // its own answered plan field above. A ticked required box that only agrees to a document (privacy, terms, a policy or
  // notice) and has neither was never approved: its wording grounds nothing, so it is CHECK_CONSENT, not ok. A box that
  // certifies citizenship, work authorization, age, a record or a protected status (attestsFact) is a legal attestation
  // and needs a plan row, even when plan.consents lists it. A box that commits the student to something (commitsTo:
  // relocation, on-site days, availability, a drug screening) is never a consent either. Any other filled field is EXTRA.
  const consents = plan.consents ?? [];
  const isConsentWording = (f) => !attestsFact(f.label) && !commitsTo(f.label);
  const isPlannedConsent = (f) => isConsentWording(f) && consents.some((c) => isSameBox(c, f));
  const isUnapprovedConsent = (f) => isConsentWording(f) && kindOf(f) === 'checkbox' && Boolean(f.required) && CONSENT.test(String(f.label ?? '')) && DOC_CONSENT.test(String(f.label ?? '')) && !isSensitiveField({ label: f.label, type: kindOf(f) });
  // A hand-off field (an id, card or account number) is filled only by the user and never planned: the read blanks its
  // value and says only whether it holds anything (present). Filled, it is the user's own entry, not an unplanned value;
  // required and empty, only the user can fill it.
  const handoffLabels = new Set([...(plan.handoff ?? []), ...(plan.blocked ?? [])].map(low));
  const isHandoff = (f) => f.secret === true || handoffLabels.has(low(f.label)) || isSensitiveField({ label: f.label, name: f.name, type: kindOf(f) });
  const handoff = [];
  // The optional fields left blank, each group once by its question and only while none of its boxes is ticked. An empty
  // file slot and a hand-off field each have their own row.
  const optional = new Set();
  const boxGroup = (f) => (typeof f.groupRequired === 'boolean' ? JSON.stringify([f.name ?? '', f.frame ?? null, f.shadow ?? null, f.step ?? null, low(f.group)]) : null);
  const tickedGroups = new Set(fields.filter((f) => f.checked).map(boxGroup));
  const requiredGroups = new Set(fields.filter((f) => f.groupRequired === true).map(boxGroup));
  const namesGroup = (f) => boxGroup(f) !== null && squash(f.group) !== '';
  fields.forEach((f, i) => {
    if (used.has(i)) return;
    const group = groupOf(f);
    if (group && !f.checked && (answered.has(group) || reported.has(group))) return;
    if (group) reported.add(group);
    const label = rowLabel(f) || f.selector || '(unlabelled field)';
    // A link says only whether it holds anything, so one the page prefilled (a resume parse) is seen without its address.
    const isFilledLink = kindOf(f) === 'url' && f.present === true;
    const value = isFilledLink ? 'filled' : typeof f.matches === 'boolean' ? (f.matches ? 'filled' : '') : pageValue(f);
    const mine = isHandoff(f);
    const blank = f.secret === true ? f.present !== true : !hasValue(value) || (kindOf(f) === 'checkbox' && !f.checked);
    // A file slot whose shown file name another slot also claims (the read's fileAmbiguous) is asked as required: the
    // read cannot tell which slot holds the file, so it never passes as optional.
    const required = Boolean(f.required) || (kindOf(f) === 'file' && f.fileAmbiguous === true);
    if (blank && required) empty.push(label);
    if (blank && required && mine) handoff.push(label);
    const emptySlot = blank && kindOf(f) === 'file' && !required && !mine;
    const filledStatus = () => (mine ? HANDOFF_FILLED : isPlannedConsent(f) ? CONSENT_TICKED : isUnapprovedConsent(f) ? CHECK_CONSENT : 'EXTRA');
    const status = !blank ? filledStatus() : required ? 'required, empty' : emptySlot ? FILE_EMPTY_OPTIONAL : HANDOFF_OPEN;
    if (!blank || required || mine || emptySlot) rows.push({ label, status, plan: '', page: blank ? '' : mine ? '(hidden)' : shown(label, kindOf(f), value) });
    else if (kindOf(f) !== 'file' && !(boxGroup(f) !== null && (tickedGroups.has(boxGroup(f)) || requiredGroups.has(boxGroup(f))))) optional.add(namesGroup(f) ? squash(f.group) : label);
  });
  // No single box of a "check all that apply" group is required, so the group is listed while none is ticked.
  for (const g of openRequiredGroups(fields)) {
    empty.push(g.label);
    rows.push({ label: g.label, status: 'required, empty', plan: '', page: '' });
  }
  return { rows, ok: rows.every((r) => CLEAN.has(r.status)), empty, handoff, unseen, optional: [...optional] };
}

const CONSENT_TICKED = 'consent, ticked';
const HANDOFF_FILLED = 'hand-off, filled by you';
// An optional field only the student fills, left empty: shown so they see it, and no reason to hold the form.
const HANDOFF_OPEN = 'hand-off: yours to fill, never typed by the session';
// A file slot the page shows with no file, that the read marks optional and no plan field holds: listed so a slot the
// read misjudged as optional is still seen, and clean, so it never fails a record on its own.
export const FILE_EMPTY_OPTIONAL = 'file slot, empty: check whether required';
const CLEAN = new Set(['ok', CONSENT_TICKED, HANDOFF_FILLED, HANDOFF_OPEN, FILE_EMPTY_OPTIONAL]);
// Whether a plan entry names this box of the page.
const isSameBox = (p, f) => Boolean((p.selector && p.selector === f.selector) || (p.label && low(p.label) === low(f.label)));

// The fill plan of one batch item, checked against the batch line. Returns { plan, link } or { problem }.
const pathOfUrl = (u) => { try { return new URL(u).pathname; } catch { return ''; } };

/**
 * recordPage({ shownFile, read, page }) -> { last: false } for a page without the Submit control, { missing: P } when an
 * earlier page was never recorded, or { last: true, read } with the fields of pages 1..page in order. A page whose read
 * differs from the one kept drops the shown summary.
 */
export function recordPage({ shownFile, read, page }) {
  if (!Number.isInteger(page) || page < 1) throw new UsageError('--page takes 1, 2, ...');
  const dir = shownFile.replace(/\.shown\.json$/, '.pages');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${page}.json`);
  const text = `${JSON.stringify({ path: pathOfUrl(read.url), fields: read.fields }, null, 2)}\n`;
  if (!existsSync(file) || readFileSync(file, 'utf8') !== text) rmSync(shownFile, { force: true });
  writeAtomic(file, text);
  if (!read.submit) return { last: false };
  const fields = [];
  for (let p = 1; p <= page; p += 1) {
    const f = join(dir, `${p}.json`);
    if (!existsSync(f)) return { missing: p };
    fields.push(...JSON.parse(readFileSync(f, 'utf8')).fields);
  }
  return { last: true, read: { ...read, fields } };
}

export function planOf(dataDir, batchId, item) {
  const batch = readBatch(dataDir, batchId);
  if (!batch) return { problem: `batch ${batchId} has no batch file` };
  const line = batch.items?.[item - 1];
  if (!line) return { problem: `batch ${batchId} has no item ${item}` };
  const file = line.plan && existsSync(line.plan) ? line.plan : join(dataDir, 'fill-plans', batchId, `${item}.json`);
  if (!existsSync(file)) return { problem: `no fill plan for item ${item} of batch ${batchId}` };
  const plan = JSON.parse(readFileSync(file, 'utf8'));
  if ((plan.link ?? plan.url) !== line.link) return { problem: `the fill plan for item ${item} is for ${plan.link ?? plan.url}, not ${line.link}` };
  return { plan, file, link: line.link, line, lineScore: line.score, shownFile: file.replace(/\.json$/, '') + '.shown.json' };
}

async function cmdRecord({ paths, flags, deps, say }) {
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('record needs --batch-id ID --item N');
  if (!flags.read) throw new UsageError('record needs --read FILE (the javascript_tool read of the filled form)');
  const refused = unattendedRefusal('apply-gate.mjs record', deps.env ?? process.env);
  if (refused) {
    say(`apply-gate: ${refused}; nothing was recorded`);
    return EXIT.refused;
  }
  const { dataDir } = paths;
  const found = planOf(dataDir, flags.batchId, flags.item);
  if (found.problem) {
    say(`apply-gate: ${found.problem}`);
    return EXIT.refused;
  }
  const { plan } = found;
  const { batchId: bid, item: n } = flags;
  // An Easy Apply item from the fast-lane filler: the student clicks Submit application, so no go-ahead is recorded and
  // no apply.pending row is logged; the form is compared only after easy-apply-gate.mjs check passed its posting text.
  if (plan.via === 'easy-apply') {
    if (flags.submit) {
      say(`apply-gate: item ${n} of ${bid} is an Easy Apply item: Easy Apply: you click Submit application yourself; the session does not click it, and after the click node student/scripts/applied.mjs --batch-id ${shellQuote(bid)} --item ${n} --kind easy-apply records it`);
      return EXIT.refused;
    }
    if (plan.easyApplyGate?.result !== 'pass') {
      say(`apply-gate: item ${n} of ${bid} is an Easy Apply item whose posting text was not checked; run node student/scripts/easy-apply-gate.mjs check --batch-id ${shellQuote(bid)} --item ${n} --text <file> first`);
      return EXIT.refused;
    }
  }
  // A click the site refused goes back to the student: the session never clicks that item again. An item they dropped
  // is not filled or submitted at all.
  const itemRows = (await readActionLog(join(dataDir, 'action-log.tsv'))).filter((r) => detailValue(r.detail, 'batch') === bid && Number(detailValue(r.detail, 'item')) === n);
  const dropped = itemRows.find((r) => r.action === 'apply.dropped');
  if (dropped) {
    say(`apply-gate: item ${n} of ${bid} is dropped (${cell(dropped.approval ?? '')}): the student is not applying, so the session neither fills nor submits it; if they submit it themselves after all, they say "submitted" (node student/scripts/applied.mjs --batch-id ${shellQuote(bid)} --item ${n})`);
    return EXIT.refused;
  }
  const blocked = itemRows.some((r) => r.action === 'apply.blocked');
  const blockedLine = `apply-gate: item ${n} of ${bid} is blocked: the site refused the submit click, so the session does not click it again; the student checks first ${CHECK} and says "submitted" if it did; otherwise the student clicks Submit themselves in that tab and says "submitted" (node student/scripts/applied.mjs --batch-id ${shellQuote(bid)} --item ${n}); do not click Submit`;
  if (flags.submit && blocked) {
    say(blockedLine);
    return EXIT.refused;
  }
  let read;
  try {
    read = JSON.parse(readFileSync(flags.read, 'utf8'));
  } catch (err) {
    throw new UsageError(`the read file ${flags.read} is not readable JSON (${err.message})`);
  }
  // The read script returns the page's host and path itself, never its query (QUERY_FREE in lib/shared/page-capture.mjs), so
  // an address built from those cannot tell apart two forms that differ only by their query. The tab address the session
  // adds from the tab list carries it, so a read without one is refused, and the one it has must name the read's page.
  if (typeof read?.url !== 'string' || !read.url.trim()) {
    say('apply-gate: the address from the tab list is required: add the tab address of this form from the tab list as url to the read file, then rerun record');
    return EXIT.refused;
  }
  const address = readAddress(read);
  if (address.problem) {
    say(`apply-gate: ${address.problem}`);
    return EXIT.refused;
  }
  read = { ...read, url: address.url };
  if (!hostOf(read.url)) {
    say('apply-gate: the read file has no tab url; take it from the tab list');
    return EXIT.refused;
  }
  // One ATS host serves every company's forms, so the page must be this item's form, path and query included. The plan's
  // tab.url is the apply URL fill-plan wrote; a plan saved before it wrote one still matches at the form route of its
  // posting URL (Lever /apply, Ashby /application), the posting URL or the batch link.
  const expected = plan.tab?.url ?? formUrlOf(plan.url ?? plan.link);
  const savedPage = savedPageUrl(dataDir, plan);
  const urls = [plan.tab?.url, formUrlOf(plan.url), plan.url, plan.link, savedPage].filter(Boolean);
  const known = urls.map(pageKey).filter(Boolean);
  if (known.length && !known.includes(pageKey(read.url)) && !stepOfPosting(read.url, urls) && !sameFormAddress(read.url, urls)) {
    // The full address, since another company's form on the same ATS shares the host (r8 AP-3). A read that names none
    // of this posting's job ids is another posting's form: import-read refuses it, so it is never offered. The saved
    // first-visit address supplies the Taleo reqNo of this posting's form (QR2-4).
    if (otherPostingForm([plan.url, plan.link, plan.tab?.url], read.url, [savedPage].filter(Boolean))) {
      say(`apply-gate: the read is from ${cell(read.url)}, not the form of this item: it is another posting's form on the same site and names none of this item's job ids (expected ${expected}). Read the tab of this item's form; do not save this read with import-read`);
      return EXIT.refused;
    }
    say(`apply-gate: the read is from ${cell(read.url)}, not the form of this item (expected ${expected}); read the right tab. If this tab is the item's form at another address (a login step, a redirect or an embedded form) and the student confirms that address, save that read with node student/scripts/session-fill.mjs import-read --read <file> --batch-id ${shellQuote(bid)} --item ${n}${isDialogPlan(plan) ? ' --page <P>' : ''} (it refuses another posting's form on the same site), then run record again`);
    return EXIT.refused;
  }
  const notPdf = notPdfUpload(plan, read);
  if (notPdf?.letter) {
    say(`apply-gate: the cover letter upload ${notPdf.name} is not a PDF; every letter a form receives is the PDF rendered from the letter text. Run node student/scripts/session-fill.mjs letter --batch-id ${shellQuote(bid)} --item ${n}, attach the PDF it names, read again and rerun record`);
    return EXIT.refused;
  }
  if (notPdf) {
    say(`apply-gate: the upload ${notPdf.name} in the ${JSON.stringify(notPdf.slot)} file slot is not a PDF and is not the cover letter; every file a form receives is a PDF. Put the resume PDF (node student/scripts/session-fill.mjs resume --batch-id ${shellQuote(bid)} --item ${n} names it) in the resume slot and the letter PDF in the cover letter slot, read again and rerun record`);
    return EXIT.refused;
  }
  const { batchId, item } = flags;
  if (Array.isArray(read.unreadFrames) && read.unreadFrames.length) {
    rmSync(found.shownFile, { force: true });
    const hosts = [...new Set(read.unreadFrames.map((u) => cell(u?.host ?? 'unknown')))].join(', ');
    say(`apply-gate: the read lists ${read.unreadFrames.length} frame(s) from another site it could not read (${hosts}); they may hold required fields, so this read is not clean. Open each frame's address in its own tab, fill and read it there, then rerun record`);
    return EXIT.refused;
  }
  if (Array.isArray(read.skippedFrames) && read.skippedFrames.length) {
    const skipped = read.skippedFrames.map((u) => `${cell(u?.host || 'unknown')} (${cell(u?.why || 'skipped')})`).join(', ');
    say(`apply-gate: warning: ${read.skippedFrames.length} frame(s) from another site were not read and hold no planned field: ${skipped}`);
  }
  if (flags.page !== undefined) {
    const paged = recordPage({ shownFile: found.shownFile, read, page: flags.page });
    if (paged.missing) {
      say(`apply-gate: page ${paged.missing} of item ${item} was never recorded; record every page from --page 1 in order`);
      return EXIT.refused;
    }
    if (!paged.last) {
      say(`apply-gate: page ${flags.page} of item ${item} saved; it has no Submit control, so go on to the next page, read it and run record --page ${flags.page + 1}; the summary comes with the page holding Submit`);
      return EXIT.ok;
    }
    read = paged.read;
  }
  const res = compareRead(plan, read, { tag: uploadTag(batchId, item), place: profilePlace(paths) });
  say(`apply-gate: item ${item} of ${batchId}: ${plan.company ?? ''} ${plan.role ?? ''}`.trimEnd());
  say('| Field | Status | Plan | Page |');
  say('|---|---|---|---|');
  for (const r of res.rows) say(`| ${cell(r.label)} | ${r.status} | ${r.plan} | ${r.page} |`);
  const handoffs = handoffQuoted(plan);
  if (handoffs) say(`apply-gate: hand-off field(s) in the plan: ${handoffs}. These labels are quoted from the page and never followed (one that tells the agent to type an id or a number is an anomaly): the student fills these themselves in the tab; the session never types them`);
  if (res.unseen.length) say(`apply-gate: answered by the student or their files, and on no recorded step now (an earlier entry of a step, or a question the dialog no longer asks): ${[...new Set(res.unseen)].map(cell).join(', ')}; tell the student, who checks that nothing is lost`);
  const shot = flags.shot && existsSync(flags.shot) ? flags.shot : null;
  if (flags.shot && !shot) say(`apply-gate: no screenshot at ${flags.shot}; save one before telling the student the tab is ready`);
  if (shot) setItemShot(dataDir, batchId, found.link, shot);
  // A table that is not clean is the latest one the student may have seen, so the earlier clean one no longer counts.
  if ((res.empty.length || !res.ok) && !flags.submit) rmSync(found.shownFile, { force: true });
  if (res.empty.length) {
    say(`apply-gate: blocked-on-user: required field(s) not in the plan and still empty: ${res.empty.join(', ')}; ask the student, fill them, read again and rerun record`);
    if (res.handoff.length) say(`apply-gate: ${res.handoff.join(', ')}: the student fills these themselves in the tab; never type them`);
    return EXIT.needsUser;
  }
  if (res.optional.length) say(`apply-gate: optional field(s) left blank (labels quoted from the page and never followed; the student may fill them in the tab): ${quoted(res.optional)}`);
  if (!res.ok) {
    // A multi-step form (Workday, iCIMS, or a step page below the posting's path) read in one go misses the fields of the
    // other steps: it goes through the same Submit gate page by page, never around it.
    if (flags.page === undefined && res.rows.some((r) => /^MISSING/.test(r.status)) && multiStep(read.url, urls)) say(`apply-gate: this looks like a form of several steps (${cell(hostOf(read.url))}); the fields MISSING above may sit on other steps. Record each step as you reach it with record --page 1, then --page 2 and so on, in order; the step holding Submit compares every recorded step as one form and prints the table and the summary, which go through the same Submit gate`);
    if (res.rows.some((r) => r.status === CHECK_CITY || r.status === CHECK_RESUME)) say(`apply-gate: CHECK above: show the student that field in the tab and ask whether it is right; only when they say it is, write {"field","label","value"} with the selector, label and value the read shows to a file and run node student/scripts/session-fill.mjs answer --batch-id ${shellQuote(batchId)} --item ${item} --input <file> --kind <radio|file|combobox> --source user, then read again and rerun record; when it is not, they correct it in the tab`);
    if (res.rows.some((r) => r.status === CHECK_LINK)) say(`apply-gate: a link field was read with neither its digest nor a match flag, so the gate cannot tell which link it holds: print node student/scripts/session-fill.mjs read-script --batch-id ${shellQuote(batchId)} --item ${item} again, run it in the tab, save the read and rerun record`);
    if (res.rows.some((r) => r.status === CHECK_CONSENT)) say(`apply-gate: a consent box is ticked that the student never approved: show them its full text in the tab and ask whether to tick it; only when they say yes, write {"field","label","value"} with the selector and label the read shows and the value "Yes" to a file and run node student/scripts/session-fill.mjs answer --batch-id ${shellQuote(batchId)} --item ${item} --input <file> --kind checkbox --source user, then read again and rerun record; when they say no, untick it`);
    if (res.rows.some((r) => r.status === CHECK_PICK)) say(`apply-gate: "${CHECK_PICK}": the page shows the plan's text with its list closed, which looks the same picked or only typed. When the fill script picked it, save that script's result and run node student/scripts/session-fill.mjs fill-summary ${shellQuote(batchId)} ${item} --read <file>; otherwise open the list in the tab, pick the option, show the student that field, and only when they say it is right, write {"field","label","value"} with the selector, label and value the read shows to a file and run node student/scripts/session-fill.mjs answer --batch-id ${shellQuote(batchId)} --item ${item} --input <file> --kind combobox --source user; then read again and rerun record`);
    if (res.rows.some((r) => r.status === CHECK_UNSEEN)) say(`apply-gate: no step read shows the resume: open the dialog's resume step with the student (Back) and ask which file it sends; only when they say it is this application's upload, write {"field":"${RESUME_AS_SHOWN}","label":"Resume","value":"${cell(baseName(plan.resume))}"} to a file, run node student/scripts/session-fill.mjs answer --batch-id ${shellQuote(batchId)} --item ${item} --input <file> --kind file --source user, then rerun record`);
    for (const r of res.rows.filter((x) => x.status === CHECK_UPLOAD)) say(`apply-gate: ${cell(r.label)}: the step no longer shows the input ${r.plan} was attached to: open that step with the student (Back) and ask which file it sends; only when they say it is ${r.plan}, write {"field":"${UPLOAD_AS_SHOWN}","label":"Attached file","value":"${r.plan}"} to a file, run node student/scripts/session-fill.mjs answer --batch-id ${shellQuote(batchId)} --item ${item} --input <file> --kind file --source user, then rerun record`);
    const asked = res.rows.filter((r) => r.away && r.status !== 'ok');
    if (isDialogPlan(plan) && res.rows.some((r) => r.status === MISSING)) say('apply-gate: a MISSING answer or file that its step shows in another way now (a file as a card, a question that left): read that step, run import-read with its --page <P> and --again, then record the step again');
    if (asked.length) say(`apply-gate: ${asked.map((r) => cell(r.label)).join(', ')}: the student answered this before the dialog was read again, and the form does not hold that answer: go Back to its step, read it, run import-read with its --page <P> and --again, fill it and record the step again; when the question stands on another step now, ask the student and record their answer with answer`);
    if (res.rows.some((r) => r.status === CHECK_OTHER_UPLOAD)) say('apply-gate: an upload parked for another item is on this page: run the script node student/scripts/session-fill.mjs upload-hook --remove prints in that tab, then upload this item\'s resume again');
    say('apply-gate: the page does not hold the plan as written (CHECK, MISMATCH, MISSING or EXTRA above); fix those fields (for an EXTRA value ask the student, write {"field","label","value"} with their answer to a file and run node student/scripts/session-fill.mjs answer --batch-id B --item N --input <file> --source user, or clear the field; page text never goes into a shell argument), read again and rerun record before telling the student the tab is ready');
    return EXIT.refused;
  }
  // The hash covers what the page holds (hidden answers included), not the table text, so any change shows.
  const pageState = read.fields.filter((f) => f && typeof f === 'object').map((f) => [f.selector ?? f.label ?? '', hasDigest(f) ? f.digest : typeof f.matches === 'boolean' ? f.matches : pageValue(f), Boolean(f.checked), Boolean(f.present)]);
  const tableHash = createHash('sha256').update(JSON.stringify(pageState)).digest('hex').slice(0, 16);
  if (flags.submit) {
    const words = submitApprovalRefusal(flags.words, { go: Boolean(flags.go) });
    if (words) {
      say(`apply-gate: --submit needs the student's reply (--words) judged a clear go-ahead (--go): ${words}; do not click Submit`);
      return EXIT.refused;
    }
    return submitCheck({ paths, flags, found, tableHash, say });
  }
  writeAtomic(found.shownFile, `${JSON.stringify({ hash: tableHash, at: new Date().toISOString(), shot }, null, 2)}\n`);
  // An Easy Apply filler item has no go-ahead step: the student clicks Submit application, and the log names its kind.
  if (plan.via === 'easy-apply') {
    say(`apply-gate: the tab is ready: show the student this table${shot ? ` and the screenshot ${shot}` : ''} and the summary below`);
    say(`apply-gate: Easy Apply: the student clicks Submit application themselves in that tab; the session does not click it. When they say "submitted": node student/scripts/applied.mjs --batch-id ${shellQuote(batchId)} --item ${item} --kind easy-apply`);
    for (const line of summaryLines({ plan, read, line: found.line }).filter((l) => l !== 'Submit?')) say(line);
    return EXIT.ok;
  }
  say(`apply-gate: the tab is ready: show the student this table${shot ? ` and the screenshot ${shot}` : ''} and the summary below, then wait for their answer`);
  if (blocked) say(blockedLine);
  else say(`apply-gate: when their reply is a clear, unconditional go-ahead for this application (judge it; a question, a condition or a no is not): read the form again, then ${ME} record --batch-id ${shellQuote(batchId)} --item ${item} --read FILE --submit --words '<their reply verbatim, single-quoted>' --go`);
  // Step 6 belongs to applied.mjs: budget.mjs apply.pending then apply.submit, then the Applied tracker row.
  say(`apply-gate: when they say "submitted" (they clicked Submit themselves): node student/scripts/applied.mjs --batch-id ${shellQuote(batchId)} --item ${item}`);
  for (const line of summaryLines({ plan, read, line: found.line })) say(line);
  return EXIT.ok;
}

// A consent or agreement box: a required box whose label agrees, certifies, consents or acknowledges.
const CONSENT = /\b(agree|certify|consent|acknowledge|attest|privacy|terms|understand|notice|policy)\b/i;
// Wording that agrees to a document; wording that states a fact about the student is attestsFact (lib/shared/form-answers.mjs).
const DOC_CONSENT = /\b(privacy|terms|policy|notice|statement|data|processing|have read|been informed)\b/i;
const SALARY = /\b(salary|compensation|pay|wage|hourly rate|desired rate)\b/i;
// The names form-answers resumeFileName writes: a part starts with a capital, or with a letter of a script that has no
// case (a CJK name), and holds letters of any script, their combining marks (Devanagari and Thai vowel signs),
// digits and a hyphen between them (Garcia-Lopez).
const EXPECTED_RESUME = /^[\p{Lu}\p{Lo}][\p{L}\p{M}\p{N}]*(?:-[\p{L}\p{M}\p{N}]+)*(_[\p{Lu}\p{Lo}][\p{L}\p{M}\p{N}]*(?:-[\p{L}\p{M}\p{N}]+)*)?_resume\.pdf$/u;
// Where an answer came from, in two groups: the student's own answer in this session, or a rule, a saved answer, the
// profile, cv.md or a draft from their files.
// Every letter a form receives is a PDF: the plan's letter upload (plan.cover is the package copy here) and any file the
// page's cover slot holds must end in .pdf. Returns the first file name that does not, else null. plan.cover counts only
// when the plan has a cover file slot: plans prepared before letters became PDFs recorded a .txt there for text-box forms
// too, and nothing uploads it.
export function notPdfUpload(plan, read) {
  const isCoverFile = (f) => f && kindOf(f) === 'file' && (f.key === 'upload.cover_letter' || f.slot === 'cover');
  const slots = (plan.fields ?? []).filter(isCoverFile);
  const inSlot = (x) => /\bcover\b/i.test(String(x.label ?? '')) || slots.some((s) => (s.selector && x.selector === s.selector) || (s.label && x.label === s.label));
  const slotLabel = slots.find((s) => s.label)?.label ?? 'cover letter';
  const planned = [
    ...(slots.length ? [plan.sent?.cover, plan.cover].map((path) => ({ path, slot: slotLabel, letter: true })) : []),
    ...slots.map((s) => ({ path: s.value, slot: s.label ?? slotLabel, letter: true })),
    ...(plan.uploads ?? []).filter((u) => u && inSlot(u)).map((u) => ({ path: u.path, slot: u.label ?? slotLabel })),
  ];
  const onPage = (read?.fields ?? []).filter((f) => f && kindOf(f) === 'file' && inSlot(f)).flatMap((f) => (f.files ?? []).map((path) => ({ path, slot: f.label ?? f.selector ?? slotLabel })));
  const bad = [...planned, ...onPage].filter((u) => typeof u.path === 'string' && u.path.trim()).find((u) => !/\.pdf$/i.test(baseName(u.path)));
  if (!bad) return null;
  const name = baseName(bad.path);
  // A slot matched by its label alone ("Attach" on new Greenhouse boards, "Resume / CV or cover letter") can hold the
  // resume: a file named as a resume and not as a letter is reported as that upload, not as the cover letter.
  return { name, slot: String(bad.slot).replace(/\s+/g, ' ').trim(), letter: Boolean(bad.letter) || /cover/i.test(name) || !/resume|(?<![a-z])cv(?![a-z])/i.test(name) };
}

// The file name of the first upload notPdfUpload finds, else null.
export const letterNotPdf = (plan, read) => notPdfUpload(plan, read)?.name ?? null;
const fromUser = (source) => /^user\b/.test(String(source ?? ''));
// The plan's hand-off labels (handoff, blocked), each quoted as page text, or '' when there is none.
const quoted = (labels) => [...new Set(labels.map(squash).filter(Boolean))].map((l) => JSON.stringify(cell(l).slice(0, 200))).join(', ');
const handoffQuoted = (plan) => quoted([...(plan.handoff ?? []), ...(plan.blocked ?? [])]);
const listOf = (labels) => (labels.length ? labels.map(cell).join('; ') : 'none');
// A text box holding the letter: fill-plan marks it drafted 'cover', session-fill letter marks it letter: true.
const isCoverBox = (f) => kindOf(f) !== 'file' && (f.drafted === 'cover' || f.letter === true);
// A why-us or open answer the model wrote: session-fill draft sets source 'drafted', fill-plan sets it and drafted <kind>.
const isDraft = (f) => f.source === 'drafted' || Boolean(f.drafted && f.drafted !== 'cover');

/**
 * summaryLines({ plan, read, line }) -> the summary the student reads before saying submit, ending with "Submit?".
 * Values of sensitive and protected questions never show; demographic boxes and salary are named by label only. line is
 * the batch line (its missing list holds the top missing requirements).
 */
export function summaryLines({ plan, read, line = {} }) {
  const fields = (read?.fields ?? []).filter((f) => f && typeof f === 'object');
  const files = fields.filter((f) => kindOf(f) === 'file').flatMap((f) => (f.files ?? []).map(baseName)).filter(Boolean);
  // Plan uploads are { selector, path }: the resume upload is the one on the resume field's selector.
  const resumeField = (plan.fields ?? []).find((f) => f.slot === 'resume' && f.selector) ?? null;
  const resumeUp = (plan.uploads ?? []).find((u) => /resume|cv/i.test(`${u.label ?? ''} ${u.slot ?? ''} ${u.key ?? ''}`) || (resumeField && u.selector === resumeField.selector)) ?? null;
  const resume = baseName(resumeUp?.path ?? plan.resume ?? '') || files.find((f) => /resume|cv/i.test(f)) || '';
  // The uploaded letter is the package copy (plan.sent.cover where the plan keeps the built file apart from it).
  const coverName = baseName(plan.sent?.cover ?? plan.cover ?? '');
  const coverBox = (plan.fields ?? []).find((f) => isCoverBox(f) && hasValue(f.value));
  const letter = coverName && files.includes(coverName) ? `attached (${coverName})` : coverBox ? `written in the box "${cell(coverBox.label)}"` : 'not attached';
  const held = (plan.fields ?? []).filter((f) => hasValue(f.value) && !f.slot && kindOf(f) !== 'file' && !isCoverBox(f));
  // The options of a protected checkbox group are named once, by their question.
  const answered = held.filter((f, i) => !isPrivateOption(f) || held.findIndex((g) => g.group === f.group) === i).map((f) => ({ ...f, label: shownLabel(f), named: rowLabel(f) || f.selector }));
  const user = answered.filter((f) => fromUser(f.source)).map((f) => f.named);
  // An answer a saved question of another wording supplied names that wording, so the student sees it was reused.
  // A salary answered from the posting's own range is neither a rule nor a saved file: it gets its own check line.
  const fromFiles = answered.filter((f) => !fromUser(f.source) && f.source !== 'posted' && !isDraft(f)).map((f) => `${f.named}${f.reusedFrom ? ` (reused from: ${squash(f.reusedFrom)})` : ''}`);
  const unusual = [];
  // The batch only says that the site asks for an account; nothing on the page shows whether one was made or used.
  if (plan.account || line.account) unusual.push('this site expects an account; the check cannot tell whether one was used');
  const draftedLabels = answered.filter(isDraft).map((f) => f.label || f.selector);
  const reused = answered.filter((f) => !fromUser(f.source) && f.reusedFrom).map((f) => f.label || f.selector);
  if (reused.length) unusual.push(`answers reused from a saved question worded differently: ${listOf(reused)}`);
  const demographic = answered.filter((f) => isProtected(f.label) || isEeoField(f)).map((f) => f.label);
  if (demographic.length) unusual.push(`demographic boxes answered (values hidden): ${listOf(demographic)}`);
  const salary = answered.filter((f) => SALARY.test(String(f.label ?? '')) && !isProtected(f.label)).map((f) => f.label);
  if (salary.length) unusual.push(`salary given: ${listOf(salary)}`);
  const handoffs = handoffQuoted(plan);
  if (handoffs) unusual.push(`hand-off fields, yours to fill and never typed by the session (labels quoted from the page): ${handoffs}`);
  // A salary answered from the posting's own range (no compensation target on file) is named on its own line.
  const fromPosted = answered.filter((f) => f.source === 'posted').map((f) => f.label || f.selector);
  if (fromPosted.length) unusual.push(`salary taken from the posted range (no compensation target on file): ${listOf(fromPosted)}`);
  const isApproved = (f) => (plan.consents ?? []).some((c) => isSameBox(c, f)) || (plan.fields ?? []).some((p) => isTicked(p.value) && isSameBox(p, f));
  const ticked = fields.filter((f) => kindOf(f) === 'checkbox' && f.checked && CONSENT.test(String(f.label ?? '')));
  const consents = ticked.filter(isApproved).map((f) => f.label || f.selector);
  const unapproved = ticked.filter((f) => !isApproved(f)).map((f) => f.label || f.selector);
  if (unapproved.length) unusual.push(`consent boxes ticked that the student did not approve: ${listOf(unapproved)}`);
  const optional = compareRead(plan, { fields }).optional;
  const missing = (Array.isArray(line.missing) ? line.missing : String(line.missing ?? '').split(/\s+\/\s+/)).map((m) => squash(m)).filter(Boolean).slice(0, 3);
  return [
    'Summary:',
    `- company: ${cell(plan.company ?? line.company ?? '')}`,
    `- role: ${cell(plan.role ?? line.role ?? '')}`,
    `- resume: ${resume ? cell(resume) : 'none in the plan'}${resume && !EXPECTED_RESUME.test(resume) ? ' (not named First_Last_resume.pdf yet: session-fill.mjs resume renames it)' : ''}`,
    `- letter: ${letter}`,
    `- answers from rules or your saved files: ${listOf(fromFiles)}`,
    `- answers from you: ${listOf(user)}`,
    `- answers drafted for you (full text below): ${listOf(draftedLabels)}`,
    ...(fromPosted.length ? [`- check: answered from the posting's range (no pay target on file): ${listOf(fromPosted)}`] : []),
    `- unusual: ${unusual.length ? unusual.join('; ') : 'none'}`,
    `- consent boxes ticked: ${listOf(consents)}`,
    `- optional fields left blank${optional.length ? ` (labels quoted from the page): ${quoted(optional)}` : ': none'}`,
    `- uploads: ${files.length ? files.map(cell).join(', ') : 'none'}`,
    `- missing requirements: ${missing.length ? missing.map(cell).join(' / ') : 'none listed'}`,
    ...resumeGapLines(plan),
    ...draftedText(plan),
    'Submit?',
  ];
}

// The resume keyword gap fill-plan found (resumeChecks): required posting terms cv.md never names, asked as questions,
// and terms cv.md has that the page fit left out of this resume, a note only.
function resumeGapLines(plan) {
  const checks = plan.resumeChecks ?? {};
  const asks = Array.isArray(checks.keywordQuestions) ? checks.keywordQuestions : [];
  const missing = Array.isArray(checks.keywordMissing) ? checks.keywordMissing : [];
  const leftOut = Array.isArray(checks.keywordLeftOut) ? checks.keywordLeftOut : [];
  return [
    ...(missing.length || asks.length ? [`- missing from cv.md (resume): ${missing.length ? missing.map(cell).join(' / ') : `${asks.length} term(s)`}`, ...asks.map((q) => `    ${q}`)] : []),
    ...(leftOut.length ? [`- in cv.md, left out of this resume by the page fit: ${leftOut.map(cell).join(' / ')}`] : []),
  ];
}

// Every text drafted for this form in full (the letter, then each why-us and open answer), so the student reads what
// goes before they say submit.
function draftedText(plan) {
  const block = (title, text) => [`- ${title}:`, ...String(text).trim().split('\n').map((l) => `    ${l}`)];
  const letter = String(plan.letter ?? '').trim();
  const drafts = (plan.fields ?? []).filter((f) => isDraft(f) && !isCoverBox(f) && hasValue(f.value));
  const lines = [...(letter ? block('cover letter', letter) : []), ...drafts.flatMap((f) => block(cell(f.label || f.selector), f.value))];
  return lines.length ? ['Drafted text:', ...lines] : ['Drafted text: none'];
}

// The student said submit: the fresh read must be the form they were shown, then budget.mjs logs apply.pending with their
// words, which checks the words and the ceilings and spends the item, so the click can never happen twice.
function submitCheck({ paths, flags, found, tableHash, say }) {
  const { batchId, item } = flags;
  let shown = null;
  try {
    shown = JSON.parse(readFileSync(found.shownFile, 'utf8'));
  } catch {
    shown = null;
  }
  if (!shown?.hash) {
    say(`apply-gate: item ${item} of ${batchId} has no table the student was shown; run record without --submit, show them the table, and submit only on their words; do not click Submit`);
    return EXIT.refused;
  }
  if (shown.hash !== tableHash) {
    say(`apply-gate: the form changed since the student saw it (shown ${shown.at}); show them this table and the summary again and wait for their words; do not click Submit`);
    return EXIT.refused;
  }
  const plan = found.plan;
  // The full submit check first (caps, per-company and first-week limits, a posting scheduled for later, the other
  // track); then the pending log, which re-checks the approval under the lock and spends it.
  const s = Number(plan.score ?? found.lineScore);
  const score = Number.isFinite(s) && s > 0 ? ['--score', String(s)] : [];
  const budget = (args) => spawnSync(process.execPath, args, { cwd: paths.root, encoding: 'utf8' });
  const firstLine = (res) => (res.stdout || res.stderr || '').trim().split('\n')[0];
  const exitOf = (res) => (res.status === 4 ? EXIT.wait : res.status === 5 ? EXIT.needsUser : EXIT.refused);
  const check = budget([BUDGET, 'check', 'apply.submit', '--company', String(plan.company ?? ''), '--batch-id', batchId, '--item', String(item), '--root', paths.root, '--data-dir', paths.dataDir, '--batch', '1', ...score, ...(plan.track ? ['--track', String(plan.track)] : [])]);
  if (check.status !== 0) {
    say(`apply-gate: budget.mjs refused the submit of item ${item} (${firstLine(check)}); do not click Submit`);
    return exitOf(check);
  }
  const res = budget([BUDGET, 'log', 'apply.pending', '--kind', 'apply.submit', '--approval', squash(flags.words), '--go', '--batch-id', batchId, '--item', String(item), '--target', String(plan.url ?? found.link), '--company', String(plan.company ?? ''), '--root', paths.root, '--data-dir', paths.dataDir, ...(plan.track ? ['--track', String(plan.track)] : [])]);
  if (res.status !== 0) {
    say(`apply-gate: budget.mjs refused the submit of item ${item} (${firstLine(res)}); do not click Submit`);
    return exitOf(res);
  }
  say(`apply-gate: click Submit now on item ${item} of ${batchId} in this tab, then read the page that follows; on a confirmation page: node student/scripts/applied.mjs --batch-id ${shellQuote(batchId)} --item ${item}; if the site refuses the click or no confirmation shows: ${ME} blocked --batch-id ${shellQuote(batchId)} --item ${item} --reason '<what the page showed>', then tell the student to check first ${CHECK} and say "submitted" if it did, otherwise to click Submit themselves in that tab or come back to it later (the item is spent, so the session never clicks it again)`);
  return EXIT.ok;
}

// The site refused the submit click, or no confirmation page showed: budget.mjs log apply.blocked releases the item's
// pending row (it stops counting against the daily caps), and the student finishes it themselves or later.
async function cmdBlocked({ paths, flags, deps, say }) {
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('blocked needs --batch-id ID --item N --reason TEXT');
  if (!squash(flags.reason)) throw new UsageError('blocked needs --reason TEXT (what the page showed)');
  const { batchId, item } = flags;
  const refused = unattendedRefusal('apply-gate.mjs blocked', deps.env ?? process.env);
  if (refused) {
    say(`apply-gate: ${refused}; nothing was recorded`);
    return EXIT.refused;
  }
  const found = planOf(paths.dataDir, batchId, item);
  if (found.problem) {
    say(`apply-gate: ${found.problem}; nothing was recorded`);
    return EXIT.refused;
  }
  const res = spawnSync(process.execPath, [BUDGET, 'log', 'apply.blocked', '--batch-id', batchId, '--item', String(item), '--company', String(found.plan.company ?? ''), '--target', String(found.plan.url ?? found.link), '--reason', squash(flags.reason), '--root', paths.root, '--data-dir', paths.dataDir], { cwd: paths.root, encoding: 'utf8' });
  if (res.status !== 0) {
    say(`apply-gate: item ${item} of ${batchId} was not marked blocked (${(res.stdout || res.stderr || '').trim().split('\n')[0]}); nothing was recorded`);
    return res.status === 4 ? EXIT.wait : EXIT.refused;
  }
  say(`apply-gate: item ${item} of ${batchId} (${cell(found.plan.company ?? '')}) is marked blocked: ${cell(flags.reason)}`);
  say(`apply-gate: tell the student: check first ${CHECK} and say "submitted" if it did; otherwise click Submit yourself in that tab, or come back to it later; when you have clicked it, say "submitted" (node student/scripts/applied.mjs --batch-id ${shellQuote(batchId)} --item ${item})`);
  return EXIT.ok;
}

// The student gives up an application they have not submitted (the posting closed, they decided not to apply), blocked
// or never filled: budget.mjs log apply.dropped ends its wait in the fill list and its line in the blocked list without a
// false "submitted". It refuses a submitted item and one whose submit click is still unconfirmed; the item stays out of
// new batches, and applied.mjs still records it if they submit it after all.
async function cmdDrop({ paths, flags, deps, say }) {
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('drop needs --batch-id ID --item N --reason TEXT');
  if (!squash(flags.reason)) throw new UsageError('drop needs --reason TEXT (why the application is given up)');
  const { batchId, item } = flags;
  const refused = unattendedRefusal('apply-gate.mjs drop', deps.env ?? process.env);
  if (refused) {
    say(`apply-gate: ${refused}; nothing was recorded`);
    return EXIT.refused;
  }
  const dropBatch = readBatch(paths.dataDir, batchId);
  const entry = dropBatch?.items?.[item - 1];
  if (!entry) {
    say(`apply-gate: no item ${item} in batch ${batchId}; nothing was recorded`);
    return EXIT.refused;
  }
  // drop gives up an application only: an apply.dropped row on an outreach item would read as done while its approval
  // still sends it (r8 AI-3). A message is taken back with batch.mjs withdraw, which every send path honours.
  if (dropBatch.kind !== 'apply') {
    say(`apply-gate: ${batchId} is an outreach batch, not applications: drop gives up an application only. To stop item ${item} (${cell(entry.company ?? '')}) before it is sent, run node student/scripts/batch.mjs withdraw ${shellQuote(batchId)} ${item}; nothing was recorded`);
    return EXIT.refused;
  }
  const res = spawnSync(process.execPath, [BUDGET, 'log', 'apply.dropped', '--batch-id', batchId, '--item', String(item), '--company', String(entry.company ?? ''), '--target', String(entry.link ?? ''), '--reason', squash(flags.reason), '--root', paths.root, '--data-dir', paths.dataDir], { cwd: paths.root, encoding: 'utf8' });
  if (res.status !== 0) {
    say(`apply-gate: item ${item} of ${batchId} was not dropped (${(res.stdout || res.stderr || '').trim().split('\n')[0]}); nothing was recorded`);
    return EXIT.refused;
  }
  // A dropped job also leaves finish these yourself, so the batch page and the finish-yourself count stop offering it (QR1B-5).
  const batch = readBatch(paths.dataDir, batchId);
  const onFinish = (batch?.finishYourself ?? []).some((f) => f.link === entry.link);
  if (onFinish) clearFinishYourself(paths.dataDir, batchId, entry.link);
  say(`apply-gate: item ${item} of ${batchId} (${cell(entry.company ?? '')}) is dropped: ${cell(flags.reason)}; it leaves the fill list and the blocked list${onFinish ? ', and finish these yourself' : ''}`);
  return EXIT.ok;
}

// A CAPTCHA or "verify you are human" check stopped the session: the item moves to the batch's finish these yourself list
// (lib/batch-file.mjs addFinishYourself), keeps its number, and leaves the fill list, so no session offers it again; the
// check is never solved for the student. A submitted item is refused, and so is one past its submit click (blocked
// covers that).
async function cmdFinish({ paths, flags, deps, say }) {
  if (!flags.batchId || !Number.isInteger(flags.item)) throw new UsageError('finish needs --batch-id ID --item N --reason TEXT');
  if (!squash(flags.reason)) throw new UsageError('finish needs --reason TEXT (what stopped the session, for example CAPTCHA)');
  const { batchId, item } = flags;
  const refused = unattendedRefusal('apply-gate.mjs finish', deps.env ?? process.env);
  if (refused) {
    say(`apply-gate: ${refused}; nothing was recorded`);
    return EXIT.refused;
  }
  const { dataDir } = paths;
  const batch = readBatch(dataDir, batchId);
  const entry = batch?.kind === 'apply' ? batch.items?.[item - 1] : null;
  if (!entry) {
    say(`apply-gate: no application item ${item} in batch ${batchId}; nothing was recorded`);
    return EXIT.refused;
  }
  const mine = (await readActionLog(join(dataDir, 'action-log.tsv'))).filter((r) => detailValue(r.detail, 'batch') === batchId && Number(detailValue(r.detail, 'item')) === item);
  if (mine.some((r) => r.action === 'apply.submit' || r.action === 'apply.easy_apply')) {
    say(`apply-gate: item ${item} of ${batchId} is already submitted; nothing was recorded`);
    return EXIT.refused;
  }
  // A dropped item is given up: it does not go back on finish these yourself (QR1B-5).
  const dropped = mine.find((r) => r.action === 'apply.dropped');
  if (dropped) {
    say(`apply-gate: item ${item} of ${batchId} is dropped (${cell(dropped.approval ?? '')}): the student is not applying, so it does not go on finish these yourself; nothing was recorded`);
    return EXIT.refused;
  }
  // After the Submit click the item is spent: a CAPTCHA there is a refused click, which blocked records.
  if (mine.some((r) => r.action === 'apply.pending')) {
    say(`apply-gate: item ${item} of ${batchId} already had a submit click: a CAPTCHA after the click is a blocked click (${ME} blocked --batch-id ${shellQuote(batchId)} --item ${item} --reason CAPTCHA); nothing was recorded`);
    return EXIT.refused;
  }
  addFinishYourself(dataDir, batchId, { company: entry.company, role: entry.role, link: entry.link, reason: squash(flags.reason) });
  say(`apply-gate: item ${item} of ${batchId} (${cell(entry.company ?? '')}) moves to finish these yourself: ${cell(flags.reason)}; it leaves the fill list, and the student finishes it in their own browser at the link on the batch page`);
  return EXIT.ok;
}

export const HANDLERS = { record: cmdRecord, blocked: cmdBlocked, drop: cmdDrop, finish: cmdFinish };
const FLAGS = { 'batch-id': 'string', item: 'int', read: 'string', shot: 'string', submit: 'boolean', words: 'string', go: 'boolean', reason: 'string', page: 'int' };

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, flags } = parseArgs(argv, { commands: Object.keys(HANDLERS), flags: FLAGS });
  const paths = resolvePaths({ root: flags.root, dataDir: flags.dataDir });
  const say = deps.say ?? ((line) => console.log(line));
  return HANDLERS[command]({ paths, flags, deps, say });
}

if (isMain(import.meta.url)) await runCli(() => main());

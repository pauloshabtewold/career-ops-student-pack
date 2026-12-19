// Field maps for the ATS hosts students meet most (Greenhouse, Lever, Ashby, Workday, iCIMS, SmartRecruiters): each form
// field's label or name is matched to one canonical answer key, so a known field is filled by code with zero model calls. Matching is
// exact on the normalized label, never fuzzy, and each EEO key matches only its own question, because a wrong match on
// a voluntary disclosure question is worse than asking (a gender answer must never fill a transgender question).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jdFileName } from './jd-store.mjs';
import { isSensitive, normalize } from './profile-answers.mjs';
import { eeoKey, isProtectedQuestion, isSalaryQuestion } from './shared/form-answers.mjs';
import { writeAtomic } from './tsv.mjs';

export const ATS_HOSTS = Object.freeze({
  greenhouse: /(^|\.)greenhouse\.io$/,
  lever: /(^|\.)lever\.co$/,
  ashby: /(^|\.)ashbyhq\.com$/,
  workday: /\.myworkdayjobs\.com$/,
  icims: /(^|\.)icims\.com$/,
  smartrecruiters: /(^|\.)smartrecruiters\.com$/,
});

// Names the ATS from the host of url.
export function atsOf(url) {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  return Object.keys(ATS_HOSTS).find((k) => ATS_HOSTS[k].test(host)) ?? null;
}

// Field names that name a field on any host, matched only for a field read with no label and after the learned maps:
// LinkedIn Easy Apply's contact step (phoneNumber, phoneCountryCode) sits on no ATS host, and a labelled field is judged
// by its label ("Emergency contact phone" named phoneNumber is not the candidate's phone).
const ANY_HOST_NAMES = { phonenumber: 'candidate.phone', phonecountrycode: 'candidate.phone_country_code' };

// Normalized label -> canonical key, shared by every host; host maps below add their own field names.
const COMMON = {
  'first name': 'candidate.first_name',
  'last name': 'candidate.last_name',
  'full name': 'candidate.full_name',
  name: 'candidate.full_name',
  email: 'candidate.email',
  'email address': 'candidate.email',
  phone: 'candidate.phone',
  'phone number': 'candidate.phone',
  'mobile phone number': 'candidate.phone',
  'phone country code': 'candidate.phone_country_code',
  'linkedin profile': 'candidate.linkedin',
  'linkedin url': 'candidate.linkedin',
  linkedin: 'candidate.linkedin',
  website: 'candidate.portfolio',
  'portfolio url': 'candidate.portfolio',
  location: 'candidate.location',
  'current location': 'candidate.location',
  'are you legally authorized to work in the united states': 'work_authorization',
  'are you authorized to work in the united states': 'work_authorization',
  'will you now or in the future require sponsorship for employment visa status': 'requires_sponsorship',
  'will you now or in the future require visa sponsorship': 'requires_sponsorship',
  'do you require sponsorship': 'requires_sponsorship',
  'when can you start': 'start_date',
  'earliest start date': 'start_date',
  'are you willing to relocate': 'relocation',
  'are you legally authorized to work in the us': 'work_authorization',
  'are you authorized to work in the us': 'work_authorization',
  'are you legally authorized to work in the united states of america': 'work_authorization',
  'are you currently authorized to work in the united states': 'work_authorization',
  'are you legally eligible to work in the united states': 'work_authorization',
  'will you now or in the future require sponsorship for employment visa status e g h 1b visa status': 'requires_sponsorship',
  'will you now or in the future require visa sponsorship to work in the united states': 'requires_sponsorship',
  'will you now or in the future require immigration sponsorship': 'requires_sponsorship',
  'do you now or will you in the future require sponsorship': 'requires_sponsorship',
  'will you require visa sponsorship': 'requires_sponsorship',
  'do you require visa sponsorship': 'requires_sponsorship',
  'how did you hear about us': 'how_did_you_hear',
  'how did you hear about this job': 'how_did_you_hear',
  'how did you hear about this position': 'how_did_you_hear',
  'how did you hear about this opportunity': 'how_did_you_hear',
  'how did you hear about this role': 'how_did_you_hear',
  'how did you find out about us': 'how_did_you_hear',
  address: 'address_line1',
  'street address': 'address_line1',
  'address line 1': 'address_line1',
  'address 1': 'address_line1',
  'address line 2': 'address_line2',
  'address 2': 'address_line2',
  city: 'city',
  state: 'state',
  province: 'state',
  'state province': 'state',
  'state or province': 'state',
  zip: 'postal_code',
  'zip code': 'postal_code',
  'postal code': 'postal_code',
  'zip postal code': 'postal_code',
  'postal zip code': 'postal_code',
  school: 'school',
  'school name': 'school',
  university: 'school',
  'college university': 'school',
  'school or university': 'school',
  degree: 'degree',
  'degree type': 'degree',
  major: 'major',
  discipline: 'major',
  'field of study': 'major',
  'area of study': 'major',
  'graduation date': 'grad_date',
  'expected graduation date': 'grad_date',
  'anticipated graduation date': 'grad_date',
  resume: 'upload.resume',
  'resume cv': 'upload.resume',
  'cover letter': 'upload.cover_letter',
};

// The cover letter key of a text box: the letter is written into the box (fill-plan formNeeds coverField). Lever's
// "Additional information" textarea is where a Lever form takes a cover letter.
export const COVER_TEXT_KEY = 'cover_text';

const HOST_MAPS = {
  greenhouse: { first_name: 'candidate.first_name', last_name: 'candidate.last_name', email: 'candidate.email', phone: 'candidate.phone', resume: 'upload.resume', cover_letter: 'upload.cover_letter' },
  lever: { name: 'candidate.full_name', email: 'candidate.email', phone: 'candidate.phone', 'urls linkedin': 'candidate.linkedin', resume: 'upload.resume', comments: COVER_TEXT_KEY },
  ashby: { _systemfield_name: 'candidate.full_name', _systemfield_email: 'candidate.email', _systemfield_phone: 'candidate.phone', _systemfield_resume: 'upload.resume', _systemfield_location: 'candidate.location' },
  workday: { 'legalnamesection firstname': 'candidate.first_name', 'legalnamesection lastname': 'candidate.last_name', email: 'candidate.email', 'phone number': 'candidate.phone' },
  // iCIMS names its profile fields after the record (PersonProfileFields.FirstName), older forms by the bare field.
  icims: {
    'personprofilefields.firstname': 'candidate.first_name', 'personprofilefields.lastname': 'candidate.last_name', 'personprofilefields.email': 'candidate.email', 'personprofilefields.phonenumber': 'candidate.phone',
    firstname: 'candidate.first_name', lastname: 'candidate.last_name', email: 'candidate.email', phonenumber: 'candidate.phone', resume: 'upload.resume', coverletter: 'upload.cover_letter',
    // The standard address block, under the record and bare.
    'personprofilefields.addressstreet1': 'address_line1', 'personprofilefields.addressstreet2': 'address_line2', 'personprofilefields.addresscity': 'city', 'personprofilefields.addressstate': 'state', 'personprofilefields.addresszip': 'postal_code',
    addressstreet1: 'address_line1', addressstreet2: 'address_line2', addresscity: 'city', addressstate: 'state', addresszip: 'postal_code',
  },
  // SmartRecruiters' apply form names its inputs in camel case and ids them with an -input suffix.
  smartrecruiters: {
    firstname: 'candidate.first_name', lastname: 'candidate.last_name', email: 'candidate.email', phonenumber: 'candidate.phone', linkedin: 'candidate.linkedin', website: 'candidate.portfolio',
    'first-name-input': 'candidate.first_name', 'last-name-input': 'candidate.last_name', 'email-input': 'candidate.email', 'confirm-email-input': 'candidate.email', 'phone-number-input': 'candidate.phone', 'linkedin-input': 'candidate.linkedin', 'website-input': 'candidate.portfolio',
  },
};

// Workday names each field with data-automation-id, read with the field (page-read-form automation: the element's own id,
// then its formField- container's). Matched lower-cased, with a formField- prefix dropped.
const WORKDAY_AUTOMATION = {
  'legalnamesection_firstname': 'candidate.first_name',
  'legalnamesection_lastname': 'candidate.last_name',
  email: 'candidate.email',
  'phone-number': 'candidate.phone',
  phonenumber: 'candidate.phone',
  'source--source': 'how_did_you_hear',
  source: 'how_did_you_hear',
  linkedinquestion: 'candidate.linkedin',
  'file-upload-input-ref': 'upload.resume',
  'addresssection_addressline1': 'address_line1',
  'addresssection_addressline2': 'address_line2',
  'addresssection_city': 'city',
  'addresssection_countryregion': 'state',
  'addresssection_postalcode': 'postal_code',
  school: 'school',
  schoolname: 'school',
  degree: 'degree',
  fieldofstudy: 'major',
  // Newer Workday tenants name the same fields section--field (formField-name--legalName--firstName).
  'name--legalname--firstname': 'candidate.first_name',
  'legalname--firstname': 'candidate.first_name',
  'name--legalname--lastname': 'candidate.last_name',
  'legalname--lastname': 'candidate.last_name',
  'phonenumber--phonenumber': 'candidate.phone',
  'address--addressline1': 'address_line1',
  'address--addressline2': 'address_line2',
  'address--city': 'city',
  'address--countryregion': 'state',
  'address--postalcode': 'postal_code',
  sourceprompt: 'how_did_you_hear',
  'education--school': 'school',
  'education--degree': 'degree',
  'education--fieldofstudy': 'major',
};

// The profile keys the address and education fields map to, each with the saved-answer names it is read from, first hit
// wins. A key with no saved answer is not guessed: the field falls back to a saved question and is asked otherwise.
export const PROFILE_FIELD_KEYS = Object.freeze({
  address_line1: ['address_line1', 'street_address', 'address'],
  address_line2: ['address_line2'],
  city: ['city'],
  state: ['state', 'state_province', 'province'],
  postal_code: ['postal_code', 'zip_code', 'zip'],
  school: ['school', 'university'],
  degree: ['degree'],
  major: ['major', 'field_of_study'],
  grad_date: ['grad_date', 'graduation_date'],
});
// Workday gives every upload input the same file-upload-input-ref id (resume, cover letter, transcript), so that id names
// the resume only when the field's label (its own or the section heading read with it) says resume or CV; any other
// upload falls through to the file-label rules in mapField.
const RESUME_LABEL = /resume|résumé|\bcv\b|curriculum vitae/i;
// The canonical key a Workday field's automation ids name, or null.
export function automationKey(field) {
  const ids = String(field?.automation ?? '').toLowerCase().split(/\s+/).filter(Boolean).map((id) => id.replace(/^formfield-/, ''));
  for (const id of ids) {
    if (id === 'file-upload-input-ref' && !RESUME_LABEL.test(String(field?.label ?? ''))) continue;
    if (WORKDAY_AUTOMATION[id]) return WORKDAY_AUTOMATION[id];
  }
  return null;
}

// A label with a trailing example in parentheses ("... visa status (e.g. H-1B visa status)?") is also matched without
// it, so the stock Greenhouse sponsorship question fills from the saved answer. Only an example note is dropped
// ("e.g.", "for example", "such as", "i.e."), never other parenthetical words.
const EXAMPLE_NOTE = /\s*\((?:e\.?\s*g\.?|i\.?\s*e\.?|for example|for instance|such as|ex\.?)[^()]*\)\s*[?:*.]*\s*$/i;
export const withoutExample = (label) => String(label ?? '').replace(EXAMPLE_NOTE, '').trim();

// Each EEO key has its own question patterns; transgender is checked before gender so "gender identity" questions
// about being transgender never reach the gender key. lib/shared/form-answers.mjs eeoKey tries them and refuses a
// disability-accommodation question, which is not the EEO disability question.
export const EEO_PATTERNS = [
  ['eeo.transgender', /\btransgender\b|\btrans experience\b/],
  ['eeo.sexual_orientation', /\bsexual orientation\b/],
  ['eeo.pronouns', /\bpronouns?\b/],
  ['eeo.hispanic_latino', /\bhispanic\b|\blatin[oax]\b/],
  ['eeo.race_ethnicity', /\brace\b|\bracial\b|\bethnic\w*\b/],
  ['eeo.veteran', /\bveteran\b|\bprotected veteran\b/],
  ['eeo.disability', /\bdisabilit(y|ies)\b/],
  // "sex" in a criminal-history question ("registered sex offender") is not the gender question.
  ['eeo.gender', /\bgender\b|\bsex\b(?! offen)/],
];

const REQUIRED = /\*\s*$|\(required\)/i;

export const LEARNED_FILE = 'ats-maps.json';
// Learned maps of a form on a host with no ATS map live under this key and apply on every host.
export const ANY_ATS = '_any';
export const SALARY_KEY = 'salary_expectation';
// A saved work authorization ("US citizen", "permanent resident") answers a Yes/No dropdown asking whether the student
// is authorized; anything unclear (not, no, need, require) gives null, so the question is asked. fill-plan picks with it
// and apply-gate accepts a combobox pick with it.
export function authorizationYesNo(key, value) {
  if (key !== 'work_authorization' || typeof value !== 'string') return null;
  if (/\b(not|no|need|require)\b/i.test(value)) return null;
  return /citizen|permanent resident|green card|authori[sz]ed/i.test(value) ? 'Yes' : null;
}

// Learned per-ATS form maps from dataDir; empty when none exist.
export function readLearned(dataDir) {
  const file = join(dataDir, LEARNED_FILE);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
}

// The key of a field the student fills themselves (password, SSN, card, bank): never filled, typed, asked or learned.
export const SENSITIVE_KEY = 'sensitive';

// iCIMS prefixes a field's name and id with its form row ("-1_PersonProfileFields.FirstName"); the prefix names nothing.
const icimsRow = (v, ats) => (ats === 'icims' ? v.replace(/^-?\d+_/, '') : v);

// field = { id, name, label, type, autocomplete?, required? }; returns { key, required, slot } where key is null for an
// unknown field and SENSITIVE_KEY for a sensitive one.
export function mapField(field, { ats, learned = null } = {}) {
  const label = normalize(field.label);
  const name = normalize(field.name);
  const required = Boolean(field.required) || REQUIRED.test(String(field.label ?? ''));
  if (isSensitive(field)) return { key: SENSITIVE_KEY, required, slot: null };
  const eeo = eeoKey(label, EEO_PATTERNS, { type: field.type });
  if (eeo) return { key: eeo, required, slot: null };
  // Host field names are matched as written (first_name, _systemfield_email) and in normalized form (urls linkedin).
  const rawName = icimsRow(String(field.name ?? '').toLowerCase().trim(), ats);
  // New Greenhouse boards (job-boards.greenhouse.io) label both upload boxes "Attach" and give them no name; the input id
  // (resume, cover_letter) is what names the slot, so a file input is also matched on its id.
  const fileId = String(field.type ?? '').toLowerCase() === 'file' ? String(field.id ?? '').toLowerCase().trim() : '';
  // A salary-expectation question is answered from the comp settings; learned maps (T3) cover labels confirmed once, per
  // ATS or for any host (_any).
  // A field's own id names it on the hosts whose maps list ids (SmartRecruiters' first-name-input); Workday names it by
  // its data-automation-id.
  const rawId = ats === 'icims' || ats === 'smartrecruiters' ? icimsRow(String(field.id ?? '').toLowerCase().trim(), ats) : '';
  const auto = ats === 'workday' ? automationKey(field) : null;
  const bare = normalize(withoutExample(field.label));
  const known = auto ?? HOST_MAPS[ats]?.[rawName] ?? HOST_MAPS[ats]?.[name] ?? (fileId ? HOST_MAPS[ats]?.[fileId] : null) ?? (rawId ? HOST_MAPS[ats]?.[rawId] : null) ?? HOST_MAPS[ats]?.[label] ?? COMMON[label] ?? COMMON[bare] ?? (isSalaryQuestion(label) ? SALARY_KEY : null);
  const key = known ?? learned?.[ats ?? ANY_ATS]?.[label] ?? learned?.[ANY_ATS]?.[label] ?? (label ? null : ANY_HOST_NAMES[rawName]) ?? null;
  // A file field whose label is not in the maps still holds the resume or the cover letter ("Resume/CV (PDF)",
  // "Cover Letter (optional)"), so it gets its slot and an optional cover slot gets a letter too. A recommendation or
  // reference letter is never the generated letter: that upload is left for the student.
  const isFile = !key && String(field.type ?? '').toLowerCase() === 'file' && !/recommend|reference|referee|transcript/i.test(label);
  const fileKey = isFile ? (/\bcover\b|letter of (interest|motivation|intent)|motivation(al)? letter/i.test(label) ? 'upload.cover_letter' : /resume|\bcv\b/i.test(label) ? 'upload.resume' : null) : null;
  // A box that cannot take a file (a "Cover letter" text box) gets the letter text, not an upload: a file planned for a
  // textarea can never be attached, so the gate read-back could never match. A field read with no type keeps the slot.
  const type = String(field.type ?? '').toLowerCase();
  const slotKey = (key ?? fileKey) === 'upload.cover_letter' && type && type !== 'file' ? COVER_TEXT_KEY : key ?? fileKey;
  const slot = slotKey === 'upload.resume' ? 'resume' : slotKey === 'upload.cover_letter' ? 'cover' : null;
  return { key: slotKey, required, slot };
}

// Maps every field of a form. learned is read only when the learned-maps lever (T3) is on.
export function mapForm(fields, { url, dataDir, learnedOn = false } = {}) {
  const ats = atsOf(url);
  const learned = learnedOn && dataDir ? readLearned(dataDir) : null;
  const mapped = fields.map((f) => ({ ...f, ...mapField(f, { ats, learned }) }));
  return { ats, fields: mapped, hasCoverSlot: mapped.some((f) => f.slot === 'cover'), unknown: mapped.filter((f) => !f.key), sensitive: mapped.filter((f) => f.key === SENSITIVE_KEY) };
}

// Stores a label the student answered or confirmed as a learned entry for its ATS, or for any host when the form has
// no ATS (T3 on only); EEO, demographic, health, accommodation and sensitive labels are never stored. Called by profile-answers.mjs learn --url and
// confirm, so a reworded question is asked once and filled by code from then on.
export function learnField(dataDir, { ats, label, key, learnedOn }) {
  if (!learnedOn || !key || key.startsWith('eeo.') || key === SENSITIVE_KEY || isSensitive(label) || eeoKey(label, EEO_PATTERNS) || isProtectedQuestion(label)) return false;
  const all = readLearned(dataDir);
  const host = ats || ANY_ATS;
  all[host] = { ...(all[host] ?? {}), [normalize(label)]: key };
  writeAtomic(join(dataDir, LEARNED_FILE), `${JSON.stringify(all, null, 2)}\n`);
  return true;
}

// The page that holds a posting's application form. Lever keeps it at <posting>/apply and Ashby at <posting>/application;
// Greenhouse and every other host show it on the posting page, and a link that already is the form page stays as it is.
// The posting link stays the item's identity everywhere else (batch line, jd-store key, approval).
export function formUrl(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return url;
  }
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  const suffix = /^jobs\.(eu\.)?lever\.co$/.test(host) ? 'apply' : host === 'jobs.ashbyhq.com' ? 'application' : null;
  // A posting path is /<company>/<posting id>; anything shorter is a board, not a posting.
  if (!suffix || parts.length !== 2) return url;
  u.pathname = `/${parts.join('/')}/${suffix}`;
  return u.toString();
}

// Form fields read from a posting's application form (the session form read or the scheduled readForm), one file per posting under the data folder.
export const FIELDS_DIR = 'form-fields';

// The form-fields file of a posting: <dir>/<jd-store key of the url>.json.
export const formFieldsFile = (dir, url) => join(dir, jdFileName(url).replace(/\.txt$/, '.json'));

// The saved form fields of a posting: a plain list, or the fields list of a { ats, url, fields } file. A missing file, or
// one that is not valid JSON or holds no list, gives [], so the plan carries no fields and waits for a fill in a session.
export const readFields = (dir, url) => readFormDoc(dir, url).fields;

// The saved read of a posting as { fields, form?, submit?, submitText?, uploadOutside? }: form and submit are the
// selectors of the form read and its button, present when the read recorded them (form is null for a whole-page read);
// submitText is the button's text at the read; submitSignature its rule v7 signature; submitRefusal the rule v7 reason
// code of a read that saved no submit; uploadOutside is
// true when the read saved no submit because the resume upload sits outside the form. Bad or missing files give
// { fields: [] }.
export function readFormDoc(dir, url) {
  const file = formFieldsFile(dir, url);
  if (!existsSync(file)) return { fields: [] };
  let doc;
  try {
    doc = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err instanceof SyntaxError) return { fields: [] };
    throw err;
  }
  if (Array.isArray(doc)) return { fields: doc };
  const fields = Array.isArray(doc?.fields) ? doc.fields : [];
  return doc && 'form' in doc ? { fields, form: doc.form ?? null, submit: doc.submit ?? null, ...(typeof doc.submitText === 'string' ? { submitText: doc.submitText } : {}),
    ...(doc.submitSignature && typeof doc.submitSignature === 'object' ? { submitSignature: doc.submitSignature } : {}), ...(typeof doc.submitRefusal === 'string' ? { submitRefusal: doc.submitRefusal } : {}), ...(doc.uploadOutside === true ? { uploadOutside: true } : {}) } : { fields };
}

// Reads that found no application form, per posting key, in <dir>/empty-reads.json. Such a read saves no fields file, so
// the posting is read again on the next run; after EMPTY_READ_TRIES it is left for the student (finish these yourself).
export const EMPTY_READS_FILE = 'empty-reads.json';
export const EMPTY_READ_TRIES = 3;
const emptyKey = (url) => jdFileName(url).replace(/\.txt$/, '');
function readEmpty(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, EMPTY_READS_FILE), 'utf8')) ?? {};
  } catch {
    return {};
  }
}
export const emptyReads = (dir, url) => Number(readEmpty(dir)[emptyKey(url)]) || 0;
export function recordEmptyRead(dir, url) {
  const all = readEmpty(dir);
  all[emptyKey(url)] = (Number(all[emptyKey(url)]) || 0) + 1;
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, EMPTY_READS_FILE), `${JSON.stringify(all, null, 2)}\n`);
  return all[emptyKey(url)];
}
// Drops a posting's empty-read count once a read saved its fields, so an earlier give-up no longer holds.
export function clearEmptyReads(dir, url) {
  const all = readEmpty(dir);
  if (!(emptyKey(url) in all)) return;
  delete all[emptyKey(url)];
  writeAtomic(join(dir, EMPTY_READS_FILE), `${JSON.stringify(all, null, 2)}\n`);
}
// True once a posting's form was read EMPTY_READ_TRIES times with no field found and no read has saved its fields since.
export const formGaveUp = (dir, url) => emptyReads(dir, url) >= EMPTY_READ_TRIES && !existsSync(formFieldsFile(dir, url));
// How many postings are given up in dir (an upper bound: a posting whose fields were saved since still counts).
export const gaveUpCount = (dir) => Object.values(readEmpty(dir)).filter((n) => Number(n) >= EMPTY_READ_TRIES).length;

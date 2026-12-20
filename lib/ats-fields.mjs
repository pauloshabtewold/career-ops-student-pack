// Field maps for the ATS hosts students meet most (Greenhouse, Lever, Ashby, Workday, iCIMS, SmartRecruiters): each form
// field's label or name is matched to one canonical answer key, so a known field is filled by code with zero model calls. Matching is
// exact on the normalized label, never fuzzy, and each EEO key matches only its own question, because a wrong match on
// a voluntary disclosure question is worse than asking (a gender answer must never fill a transgender question).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OTHER_COUNTRIES, countriesIn, usOnlyLocation } from './jd-rules.mjs';
import { jdFileName } from './jd-store.mjs';
import { isSensitive, isUsPostingStamp, normalize } from './profile-answers.mjs';
import { canonicalQuestionKey, eeoKey, firstWordOf, isProtectedQuestion, isSalaryQuestion } from './shared/form-answers.mjs';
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

// A work authorization or sponsorship wording that names no country asks about the posting's country, so it has a key of
// its own: it takes the saved US answer (the key named here) only on a posting whose location names US places alone
// (usOnlyLocation). A wording that names the United States keeps the US key whatever the posting.
const AUTHORIZATION_POSTING = 'work_authorization_posting_country';
const SPONSORSHIP_POSTING = 'requires_sponsorship_posting_country';
const POSTING_COUNTRY_KEYS = Object.freeze({ [AUTHORIZATION_POSTING]: 'work_authorization', [SPONSORSHIP_POSTING]: 'requires_sponsorship' });
// The US key behind a posting-country key; any other key as it is.
export const usKeyOf = (key) => (Object.hasOwn(POSTING_COUNTRY_KEYS, String(key)) ? POSTING_COUNTRY_KEYS[key] : key);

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
  'will you now or in the future require sponsorship for employment visa status': SPONSORSHIP_POSTING,
  'will you now or in the future require visa sponsorship': SPONSORSHIP_POSTING,
  'do you require sponsorship': SPONSORSHIP_POSTING,
  'when can you start': 'start_date',
  'earliest start date': 'start_date',
  'are you willing to relocate': 'relocation',
  'are you legally authorized to work in the us': 'work_authorization',
  'are you authorized to work in the us': 'work_authorization',
  'are you legally authorized to work in the united states of america': 'work_authorization',
  'are you currently authorized to work in the united states': 'work_authorization',
  'are you legally eligible to work in the united states': 'work_authorization',
  'will you now or in the future require sponsorship for employment visa status e g h 1b visa status': SPONSORSHIP_POSTING,
  'will you now or in the future require visa sponsorship to work in the united states': 'requires_sponsorship',
  'will you now or in the future require immigration sponsorship': SPONSORSHIP_POSTING,
  'do you now or will you in the future require sponsorship': SPONSORSHIP_POSTING,
  'will you require visa sponsorship': SPONSORSHIP_POSTING,
  'do you require visa sponsorship': SPONSORSHIP_POSTING,
  'do you need visa sponsorship now or later': SPONSORSHIP_POSTING,
  'will you require sponsorship now or in the future': SPONSORSHIP_POSTING,
  // Lever's stock question: withoutExample keeps its "(e.g., H-1B, etc.)? *" tail, which ends in the required mark.
  'will you now or in the future require sponsorship for employment visa status e g h 1b etc': SPONSORSHIP_POSTING,
  // Forms that hire in several countries ask about the posting's own: Yes means authorized there.
  'are you legally authorized to work in the country for which you are applying': AUTHORIZATION_POSTING,
  'are you legally authorized to work in the country where this job is located': AUTHORIZATION_POSTING,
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
  'what is your highest level of education': 'highest_education',
  'highest level of education': 'highest_education',
  'highest level of education completed': 'highest_education',
  'what is the highest level of education you have completed': 'highest_education',
  'highest education level': 'highest_education',
  'highest degree': 'highest_education',
  'highest degree completed': 'highest_education',
  'what is your highest degree': 'highest_education',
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

// The profile keys the address, education and internship term fields map to, each with the saved-answer names it is read from, first hit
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
  // Not education_level: that name usually holds the level in progress, not the highest one completed.
  highest_education: ['highest_degree_completed', 'highest_education'],
  internship_season: ['internship_seasons', 'internship_season'],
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

// A label written as one camel-case word (Greenhouse's "VeteranStatus") with its words apart.
export const camelApart = (label) => String(label ?? '').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');
// The EEO key of a label as the page writes it (not normalized, which would lose the camel case), or null.
export const eeoKeyFor = (label, type) => eeoKey(label, EEO_PATTERNS, { type }) ?? eeoKey(camelApart(label), EEO_PATTERNS, { type });

const REQUIRED = /\*\s*$|\(required\)/i;

// The optional identity fields (Greenhouse and Lever ask them on most forms), by label and by Lever's own field names.
const IDENTITY_LABELS = {
  'preferred name': 'preferred_name',
  'current company': 'current_employer',
  'current company name': 'current_employer',
  'current employer': 'current_employer',
  github: 'candidate.github',
  'github url': 'candidate.github',
  'github link': 'candidate.github',
  'github profile': 'candidate.github',
  'github profile url': 'candidate.github',
};
const LEVER_IDENTITY = { org: 'current_employer', 'urls[github]': 'candidate.github' };
// Greenhouse names its preferred-name input preferred_name and labels it "Preferred First Name".
const PREFERRED_NAME = /^(?:your )?preferred (?:first )?name(?: optional)?$/;
export const IDENTITY_KEYS = Object.freeze(['preferred_name', 'current_employer', 'candidate.github']);

// Lever lets an employer write a question as "<label> | <description>", and the read gives both parts as the label. The
// label part picks the key, and only when every word of the description is one that asks for the same thing: a list of
// what is known, since no list names every way to ask for something else. A description that opens as a yes or no
// question asks something else too.
const words = (text) => new Set(text.split(' '));
const DESCRIPTION_WORDS = {
  preferred_name: words('what which name names nickname first would should do you your we us to call called by go goes like prefer preferred the a is be if any one optional please enter provide'),
  current_employer: words('what which where who is the a name of your you do are currently current now today work working employed at for by with company employer organization organisation if any applicable one optional please enter provide'),
  'candidate.github': words('a the link url address to your you github profile account page if have any one applicable optional please enter provide share add paste'),
};
const DIFFERENT_NAME = /\b(?:if )?(?:it is )?different (?:from|than|to) (?:your )?(?:legal|first|full)(?: first| full)?(?: name)?\b/;
const YES_NO_OPENING = /^(?:do|does|did|are|is|was|were|have|has|had|will|would|can|could|may|should)\b/;
function describedKey(label) {
  const at = String(label ?? '').indexOf(' | ');
  if (at <= 0) return null;
  const key = IDENTITY_LABELS[normalize(label.slice(0, at))];
  if (!key) return null;
  const description = normalize(label.slice(at + 3));
  const text = (key === 'preferred_name' ? description.replace(DIFFERENT_NAME, ' ') : description).trim();
  return !YES_NO_OPENING.test(text) && text.split(/\s+/).filter(Boolean).every((w) => DESCRIPTION_WORDS[key].has(w)) ? key : null;
}

// The optional identity key of a text field, or null. A box, a radio or a list named "GitHub" is one option of another
// question, and a protected or work authorization question keeps its own rules whatever its field is named.
function identityKey(field, { ats, rawName, label }) {
  if (!['', 'text', 'textarea', 'url'].includes(String(field.type ?? '').toLowerCase()) || (Array.isArray(field.options) && field.options.length)) return null;
  if (isProtectedQuestion(field.label) || isPostingCountryQuestion(field.label)) return null;
  return IDENTITY_LABELS[label] ?? (ats === 'lever' ? LEVER_IDENTITY[rawName] : null) ?? (rawName === 'preferred_name' && (!label || PREFERRED_NAME.test(label)) ? 'preferred_name' : null) ?? describedKey(field.label);
}

// The link a saved GitHub value gives a GitHub field, or null (asked): a username (letters, digits and single hyphens
// inside, at most 39) becomes its profile link, a github.com link stays, and one with no scheme gets https.
const GITHUB_USER = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
// A saved value that says there is no account, alone or as the link's username.
const NO_ACCOUNT = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/)?(?:none|no|na|n-a|nil|null|unknown)\/?$/i;
export function githubLink(value) {
  const text = String(value ?? '').trim();
  if (NO_ACCOUNT.test(text)) return null;
  if (GITHUB_USER.test(text)) return `https://github.com/${text}`;
  const link = /^(?:www\.)?github\.com\//i.test(text) ? `https://${text}` : text;
  return /^https?:\/\/(?:www\.)?github\.com\/[^\s/?#]\S*$/i.test(link) ? link : null;
}

export const LEARNED_FILE = 'ats-maps.json';
// Learned maps of a form on a host with no ATS map live under this key and apply on every host.
export const ANY_ATS = '_any';
export const SALARY_KEY = 'salary_expectation';
export const AUTHORIZATION_KEY = 'work_authorization';
export const SPONSORSHIP_KEY = 'requires_sponsorship';
// The whole phrases a saved work authorization may be made of. Allow-lists, because a list of denials always misses one:
// "Authorized only with CPT" and "F-1 OPT, authorized until 2028" hold words that are on no list, so they are asked.
const US = '(?:us|usa|united states(?: of america)?)';
const TO_WORK = `(?:legally )?(?:authorized|eligible) to work(?: in the ${US})?`;
const AUTHORIZED = [
  new RegExp(`^${TO_WORK}(?: for any employer)?(?: without (?:visa )?sponsorship)?$`),
  new RegExp(`^(?:(?:${US}|american) citizen|citizen of the ${US})$`),
  new RegExp(`^(?:${US} )?(?:lawful |legal )?permanent resident(?: of the ${US})?$`),
  new RegExp(`^(?:have (?:a )?)?(?:${US} )?green card(?: holder)?$`),
];
// Agrees with an authorization but states none, so it never reads as Yes alone.
const NO_SPONSORSHIP = /^(?:no (?:visa )?sponsorship (?:needed|required)|(?:do not|dont|will not|wont) (?:need|require) (?:visa )?sponsorship|without (?:visa )?sponsorship)(?: now or in the future)?$/;
const NOT_AUTHORIZED = new RegExp(`^not ${TO_WORK}$|^not (?:legally )?authorized$`);
const PLAIN_YES = /^(?:yes|y|true)$/;
const PLAIN_NO = /^(?:no|n|false)$/;

// The phrases of a saved authorization: "U.S." read as "US", split at ; , . parentheses and "and", lower case with
// punctuation dropped, less a leading "I am", "I" or "a". A question mark makes the text a doubt, which has no phrases.
const authorizationPhrases = (text) => (/\?/.test(text) ? [] : String(text)
  .replace(/\bu\.\s?s\.?(?:\s?a\.)?/gi, 'US').replace(/['\u2019]/g, '').replace(/authoris/gi, 'authoriz')
  .split(/[;,.()]|\band\b/i).map((p) => normalize(p).replace(/^(?:i am |im |i )/, '').replace(/^an? /, '')).filter(Boolean));

// 'Yes' when every phrase of a saved work authorization is a known affirmative one and at least one states
// authorization, citizenship, permanent residence or a green card; null for anything else, which is asked. fill-plan
// picks with it, and apply-gate, page-script and the session's answer check read a picker with no known options with it.
export function authorizationYesNo(key, value) {
  if (key !== AUTHORIZATION_KEY || typeof value !== 'string') return null;
  const phrases = authorizationPhrases(value).map((p) => p.replace(/^yes (?:i am |im |i )?(?:an? )?/, ''));
  const states = (p) => AUTHORIZED.some((re) => re.test(p));
  return phrases.some(states) && phrases.every((p) => states(p) || PLAIN_YES.test(p) || NO_SPONSORSHIP.test(p)) ? 'Yes' : null;
}

// What a saved work authorization plainly says: 'Yes', 'No' ("No", "Not authorized to work in the US"), or null.
// "No sponsorship needed" is neither: its "No" is about sponsorship.
export function authorizationMeaning(value) {
  const text = typeof value === 'boolean' ? (value ? 'yes' : 'no') : String(value ?? '');
  const stated = authorizationYesNo(AUTHORIZATION_KEY, text);
  if (stated) return stated;
  const phrases = authorizationPhrases(text);
  if (!phrases.length) return null;
  if (phrases.every((p) => PLAIN_YES.test(p))) return 'Yes';
  const denied = phrases.map((p) => p.replace(/^no (?:i am |im |i )?/, ''));
  return denied.every((p) => PLAIN_NO.test(p) || NOT_AUTHORIZED.test(p)) ? 'No' : null;
}

const optionTexts = (options) => (Array.isArray(options) ? options : []).map((o) => String(typeof o === 'object' && o ? (o.text ?? o.label ?? o.value ?? '') : o).trim()).filter((o) => o && !/^(select|choose|please (select|choose)|--)/i.test(o));
// Equal after normalizing; a question mark on one side only is a doubt, so "No?" never equals "No".
const sameText = (a, b) => normalize(a) === normalize(b) && /\?/.test(String(a)) === /\?/.test(String(b));
// The option equal to a saved text, or null.
export const exactOption = (value, options) => optionTexts(options).find((o) => sameText(o, value)) ?? null;

// What a saved sponsorship answer plainly says: 'Yes', 'No' ("No", "No sponsorship needed"), or null: "No, but will need
// H-1B later" opens with a No and says the opposite.
function sponsorshipMeaning(value) {
  const phrases = authorizationPhrases(typeof value === 'boolean' ? (value ? 'yes' : 'no') : String(value ?? ''));
  if (!phrases.length) return null;
  if (phrases.every((p) => PLAIN_YES.test(p))) return 'Yes';
  return phrases.every((p) => PLAIN_NO.test(p) || NO_SPONSORSHIP.test(p)) ? 'No' : null;
}

const exactLabelKey = (label) => COMMON[normalize(label)] ?? COMMON[normalize(withoutExample(label))] ?? null;

const LEGAL_CANONICAL = { work_auth: AUTHORIZATION_KEY, sponsorship: SPONSORSHIP_KEY };
// "Unauthorized" and "ineligible" read as "not authorized" and "not eligible", so the question is known and its "not" seen.
const legalLabel = (label) => String(label ?? '').replace(/\b(?:un|in)(?=(?:authori[sz]ed|eligible)\b)/gi, 'not ');
const legalByWording = (text) => LEGAL_CANONICAL[canonicalQuestionKey(legalLabel(text))] ?? null;
// The saved question a learned key names (questions.<saved question>), or null.
const LEARNED_QUESTION = 'questions.';
export const learnedQuestion = (key) => (String(key ?? '').startsWith(LEARNED_QUESTION) ? key.slice(LEARNED_QUESTION.length) : null);
// AUTHORIZATION_KEY or SPONSORSHIP_KEY when the field asks that question, by its key or, with no key, by its wording
// ("Do you have the right to work in the United States?"); null for any other field. A learned key only says which saved
// question answers the field, so the field's wording decides, else that question's.
export function legalQuestion(field) {
  const learned = learnedQuestion(field?.key);
  if (learned !== null) return legalByWording(field.label) ?? legalByWording(learned);
  if (field?.key) return Object.values(LEGAL_CANONICAL).includes(usKeyOf(field.key)) ? usKeyOf(field.key) : null;
  return legalByWording(field?.label);
}

// The words the plain US question is made of. Any other word may turn the question round ("not", "without") or name
// another country, so it is an extra word.
const LEGAL_WORDS = {
  [AUTHORIZATION_KEY]: new Set('are is do does you your i am have has the a right legal legally lawful lawfully current currently presently authorized authorised eligible permitted allowed authorization authorisation to work working employment in within for us u s usa united states of america what status please select indicate confirm'.split(' ')),
  [SPONSORSHIP_KEY]: new Set('will would do does is you your i we us our company employer the a now or later in future at any time require required need needed sponsor sponsorship visa immigration employment work status authorization obtain maintain for to u s usa united states of america please select indicate confirm'.split(' ')),
};
// The extra words of a legal question, sorted ('' for the plain US question). The saved work_authorization and
// requires_sponsorship answer only a question with none; an answer saved for one wording answers another only when both
// have the same ones.
export function legalExtras(key, label) {
  if (usKeyOf(exactLabelKey(label)) === key) return '';
  const words = normalize(withoutExample(legalLabel(label))).split(' ').filter((w) => w && !LEGAL_WORDS[key].has(w));
  // The saved answer covers now and later, so a question about now alone asks something else.
  if (key === SPONSORSHIP_KEY && /\bnow\b/.test(normalize(label)) && !/\b(future|later|will|time)\b/.test(normalize(label))) words.push('now');
  return [...new Set(words)].sort().join(' ');
}

// Whether a saved question asks the same legal question as a field's label, so its answer may fill that field. A label
// whose wording is not known to ask it takes only the answer saved for that very text.
export const sameLegalQuestion = (legal, question, label) => normalize(question) === normalize(label) || (legalByWording(question) === legal && legalByWording(label) === legal && legalExtras(legal, question) === legalExtras(legal, label));

// The mark of a saved answer given for a US-only posting: the question's text ends in it, so an answer saved with no mark
// (for another country, or before the mark existed) is never read as one. A page label that carries the mark itself, in
// any spelling, is read without it.
const STAMP_TAIL = /(?:[^\p{L}\p{N}]+us[^\p{L}\p{N}]+posting)+[^\p{L}\p{N}]*$/iu;
const withoutStamp = (label) => String(label ?? '').replace(STAMP_TAIL, '');
export const usPostingQuestion = (label) => `${withoutStamp(label).trim()} [US posting]`;

// What isPostingCountryQuestion reads, on a normalized label. LEGAL_STATUS: the right to work, in any wording.
// JOB_COUNTRY: the country of the job, not named (OWN_COUNTRY, the student's own, is no such country); JOB_PLACE: its place in a word that may also mean an office.
const LEGAL_STATUS = /\b(?:(?:un)?authori[sz]\w*|sponsor\w*|visas?|(?:in)?eligib\w*|legally|lawful\w*|legal (?:right|status|permission|authori\w*)|rights? to (?:live|work|reside)|work(?:ing)? (?:permits?|rights?|permission|papers|status)|(?:allowed|permitted|entitled|permission) to (?:\w+ )?work|permanent residen\w*|residency|residence permit|citizens?|citizenship|nationals?|nationality|green cards?|immigra\w*|h ?1 ?b)\b/;
const CAN_WORK = /\b(?:can|could|may|able|ability|free|allowed|permitted|entitled)\b.*\bwork\b/;
const IMMIGRATION_HELP = /\b(?:immigra\w*|visas?) (?:support|assistance|help)\b/;
const POINTS = '(?:this|that|the|your|our|whichever|same|hiring|host|job|work|role|position|posting|employment|applicable|relevant|respective)';
const JOB = '(?:job|role|position|work|opportunity|internship|office|posting|vacancy|opening|employer|company)';
const JOB_COUNTRY = new RegExp(`\\b${POINTS}(?: \\w+){0,2} (?:country|countries|nation|jurisdiction|territory)\\b|\\b(?:country|countries|nation|jurisdiction|territory) (?:of (?:the )?(?:job|role|position|posting|work|employment|hire)|where|in which|for which|to which) |\\bwhere (?:this|the|that|our|your) (?:\\w+ ){0,3}${JOB}\\b|\\bwhere you (?:are applying|(?:will|would) (?:be )?work\\w*)\\b`);
const OWN_COUNTRY = /\b(?:country|countries) of (?:your |my )?(?:citizenship|nationality|residen\w*|origin|birth)\b/g;
const JOB_PLACE = new RegExp(`\\b${POINTS}(?: \\w+){0,2} (?:location|region|state|province)\\b|\\b(?:location|region|state|province) (?:of|for|where|which) |\\bwork(?:ing)? here\\b`);
// The student's own status or visa, which is a status in some country: with none named it is the posting's. A country
// the question itself asks for ("a citizen of any other country") is no such status.
const OWN_STATUS = new RegExp([
  '\\beligib\\w* (?:to|for) (?:work|employment)\\b(?! study\\b)', '\\b(?:work|employment) eligib\\w*', '\\b(?:valid|current|student|work|employment|your|an?) visa\\b', '\\bvisa (?:status|type|holder|category)\\b',
  '\\bcitizen\\b(?! of (?:any|another|which|what|more|two|multiple)\\b)', '\\bpermanent resident\\b', '\\bgreen card\\b', '\\bimmigration status\\b', '\\b(?:help|support|assistance) with (?:your )?immigration\\b',
  '\\bh ?1 ?b\\b', '\\b[fj] ?1\\b', '\\bcpt\\b(?! (?:cod|certif))', '\\bstem opt\\b', '\\b(?:on|for|in|under|after|your) opt\\b(?! (?:in|out|into)\\b)', '\\bautoris\\S* .*\\btravail\\S* .*\\bpays\\b',
].join('|'));
// What the law or the company needs before the student may work there, beside the place of the job.
const WORK_LIMITS = /\blegal (?:requirements?|documents?|documentation)\b.*\bwork\b|\bfile (?:any |the )?paperwork\b.*\bwork\b|\brestrictions? (?:on|to) (?:your )?(?:ability to )?work/;
// "us" in lower case counts only where it is the country: "require us to sponsor you" and "sponsorship from us" name none. A
// label in capitals alone is read in lower case, for the same reason.
const US_COUNTRY = /\b(?:united states|usa|u s a|u s)\b|\b(?:in|within|inside|outside|the) us\b|\bus (?:work|citizen\w*|permanent|visas?|employment|immigration|residen\w*|nationals?|green|person)\b|\bamerican (?:citizen\w*|nationals?|permanent residen\w*|work (?:visa|permit|authori[sz]ation))\b/;
// Visa the company ("a current Visa employee"), read from the label as written: its capital, right before the person or
// the card. "VISA" in a label all in capitals, and "a visa? Interns ...", are the document.
const VISA_COMPANY = /(?<!\b(?:[Ww]ork|[Ww]orking|[Ss]tudent|[Ee]mployment|[Vv]alid|[Tt]emporary|[Dd]ependent) )\bVisa (?=(?:[Ee]mployees?|[Cc]ontractors?|[Ii]nterns?|[Cc]ards?|[Cc]ardholders?)\b)/g;
// A status only US law gives, named by the question itself: then it asks about the US whatever the posting, and keeps the
// answer saved for that very question. It does not when the status is an example, when the question also takes any other
// status, or when it names the place of the job. A saved question has no brackets left, so a status right after a general
// word ("visa status f 1 opt") was an example in brackets. Next to the right to work or sponsorship, which are questions
// about any country, the status must be what is sponsored or worked under (STATUS_AT_WORK). And it does not when the rest
// of the label, with the status phrases taken out (STATUS_PHRASE), still asks about sponsorship, a visa, the right to
// work or a status (ASKS_MORE).
const US_STATUS = '(?:f ?1|h ?1 ?b|cpt|stem opt|opt(?! (?:in|out|into|to|for)\\b)|green cards?)';
const NAMES_STATUS = new RegExp(`\\b(\\w+) ${US_STATUS}\\b`);
const GENERAL_WORD = /^(?:visas?|status|types?|category|sponsorship|permits?|authori[sz]ation|citizens?|residents?|work|employment|future|later|now)$/;
const STATUS_AT_WORK = new RegExp(`\\b${US_STATUS} (?:visa |status )*(?:sponsor\\w*|transfer|petition|extension|work authori[sz]ation)\\b|\\b(?:for|on|under|through|via|after|with|without) (?:an? |your |the |my )?(?:f ?1 )?${US_STATUS}\\b`);
// A status with the words that belong to it: "sponsorship for an H-1B", "authorized to work on OPT", "H-1B visa sponsorship".
const STATUS_PHRASE = new RegExp(`\\b(?:(?:(?:sponsorship|sponsor you) (?:for|of)|(?:legally |currently )?(?:authori[sz]ed|eligible|allowed|permitted|able) to work (?:on|under|with|through|via|using)|(?:work|employment) authori[sz]ation (?:on|under|through|via|from)|eligible for) (?:an? |your |the |my )?)?${US_STATUS}(?: (?:${US_STATUS}|visa|status|student|holders?|sponsorship|transfer|petition|extension|eligibility|(?:work |employment )?authori[sz]ation))*\\b`, 'g');
const ASKS_MORE = /\b(?:sponsor\w*|visas?|permits?|(?:un)?authori[sz]\w*|(?:in)?eligib\w*|legal\w*|lawful\w*|rights?|status|citizen\w*|national(?:s|ity)?|residen\w*|immigra\w*|passports?|permission|papers|paperwork)\b|\b(?:can|could|may) you (?:\w+ )?work\b|\b(?:able|free|allowed|permitted|entitled) to (?:\w+ )?work\b/;
const EXAMPLE_TAIL = /\b(?:e g|eg|i e|ie|for example|for instance|such as|like|including|incl)\b.*$/;
const OTHER_STATUS = /\b(?:other|others|otherwise|similar|any|etc|another)\b|\b(?:work|working|employment|valid) (?:visas?|permits?)\b|\b(?:visa|immigration|residency|citizenship|work) (?:type|category)\b|\b(?:your|the|what|which|current|employment) (?:visa|immigration|residency|work) status\b|(?<!\b(?:h ?1 ?b|f ?1) )\bvisa sponsor\w*|\bimmigration sponsor\w*|\bsponsorship or\b|\bwork or\b|\b(?:equivalent|comparable|different)\b/;
// The names other countries give a status or visa, and the US ones this rule does not hold for.
const OTHER_VISA = /\b(?:tier (?:\d|one|two|four|five)|skilled workers?|blue cards?|(?:graduate|youth mobility|working holiday|global talent|critical skills|intra company)(?: \w+)?|permanent residen\w*|settled status|indefinite leave|leave to remain|ilr|pgwp|psw|brp|stamp \d ?[a-z]?|p ?r|refugees?|asyl\w+|tn|[jlmo] ?1|e ?[123]|h ?[24] ?[ab]?|b ?[12])\b/;
const STATUS_PLACE = /\b(?:country|countries|nation|jurisdiction|territory|location|region|state|province|office|site|city|here|there|where|local|locally|abroad)\b/;
function asksUsStatus(label) {
  const whole = normalize(label);
  const words = whole.replace(EXAMPLE_TAIL, '');
  const before = NAMES_STATUS.exec(words)?.[1];
  if (!before || GENERAL_WORD.test(before) || STATUS_PLACE.test(whole) || OTHER_STATUS.test(whole) || OTHER_VISA.test(whole)) return false;
  if ((/\bsponsor/.test(words) || legalByWording(words) !== null) && !STATUS_AT_WORK.test(words)) return false;
  // Read part by part, so no phrase runs over the end of a sentence, a comma or a bracket.
  return !String(label).split(/[^\p{L}\p{N}\s'\u2019-]|\s[-\u2013\u2014]\s|\n/u).some((part) => ASKS_MORE.test(normalize(part).replace(STATUS_PHRASE, ' ')));
}
function namesCountry(text) {
  const words = normalize(text);
  return US_COUNTRY.test(words) || OTHER_COUNTRIES.test(words) || countriesIn(/\p{Ll}/u.test(text) ? text : text.toLowerCase()).length > 0;
}

/**
 * isPostingCountryQuestion(label) -> true when a label asks about the right to work, or sponsorship, in the country of the
 * posting: a known wording with a posting-country key; a legal question about "the country" or "where this job is
 * located"; or a work authorization, sponsorship, visa or residence question that names no country (an example note left out, so "(e.g.,
 * Canada)" names none), unless it names a US status itself (asksUsStatus). Its answer depends on where the posting is, so a doubt reads as true: that only asks the student.
 */
export function isPostingCountryQuestion(rawLabel) {
  const label = withoutStamp(rawLabel);
  const key = exactLabelKey(label);
  if (key) return usKeyOf(key) !== key;
  const text = withoutExample(label);
  const words = `${normalize(text.replace(VISA_COMPANY, ' '))} `.replace(OWN_COUNTRY, ' ');
  if (JOB_COUNTRY.test(words) && (LEGAL_STATUS.test(words) || CAN_WORK.test(words))) return true;
  if (asksUsStatus(label)) return false;
  const placed = JOB_PLACE.test(words) || JOB_COUNTRY.test(words);
  const limits = placed && WORK_LIMITS.test(words) && !/\bnon ?compet/.test(words);
  const status = LEGAL_STATUS.test(words) && (legalByWording(text) !== null || JOB_PLACE.test(words) || IMMIGRATION_HELP.test(words));
  return (status || limits || OWN_STATUS.test(words)) && !namesCountry(text);
}
// The same for a plan field: its label decides, whatever key a learned map gave it.
export const asksPostingCountry = (field) => usKeyOf(field?.key) !== field?.key || isPostingCountryQuestion(field?.label);

// The saved answer to a posting-country question on a posting at location, or undefined: only one given for a US-only
// posting, and only when this posting is US only too. No other lookup reads such an entry.
export function savedPostingAnswer(answers, label, location) {
  if (!isPostingCountryQuestion(label) || !usOnlyLocation(location)) return undefined;
  const value = answers?.questions?.[normalize(usPostingQuestion(label))];
  return value === null || value === '' ? undefined : value;
}

// True for a saved question no ordinary lookup may read: its answer depends on the posting's country. A saved question
// has lost its capitals, so "visa employee" is read as the company there; the label on the form was read with them.
const SAVED_COMPANY = /\bvisa (?=(?:employee|contractor|intern|card)s?\b|cardholders?\b)/g;
const asWritten = (question) => (question === normalize(question) ? question.replace(SAVED_COMPANY, 'Visa ') : question);
export const isPostingCountryEntry = (question) => isUsPostingStamp(question) || isPostingCountryQuestion(asWritten(question));

// The field key of a label whose wording is known: the exact shared map, or the plain US work authorization or sponsorship
// question in any wording made only of its own words. Never a host map, a learned map or a guess. The session's answer
// check gives a field with no key this one.
export function knownLabelKey(label) {
  const exact = exactLabelKey(label);
  if (exact) return exact;
  const legal = legalByWording(label);
  if (!legal || legalExtras(legal, label)) return null;
  return isPostingCountryQuestion(label) ? Object.keys(POSTING_COUNTRY_KEYS).find((key) => POSTING_COUNTRY_KEYS[key] === legal) : legal;
}

// The Yes or No a saved value gives a legal question, or null (asked). A question with extra words takes only a bare yes
// or no: "US citizen" says nothing about Canada, and is no Yes to "Are you not authorized to work in the US?".
export function legalYesNo(key, value, label = '') {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (legalExtras(key, label)) return PLAIN_YES.test(normalize(value)) ? 'Yes' : PLAIN_NO.test(normalize(value)) ? 'No' : null;
  return key === AUTHORIZATION_KEY ? authorizationMeaning(value) : sponsorshipMeaning(value);
}

// What an option may say beside its yes or no and still be that plain answer. Anything else is a condition or a status
// the saved answer never gave ("Yes, with sponsorship", "Yes, temporarily", "Yes, I am a US citizen" for a green card).
const IN_US = `(?: in (?:the )?${US})?`;
const ENTITLED = `(?:currently )?(?:legally )?(?:authorized|eligible)(?: to work${IN_US})?`;
const RESTATES = {
  [AUTHORIZATION_KEY]: { Yes: new RegExp(`^(?:am|do|${ENTITLED}|have the (?:legal )?right to work${IN_US})?$`), No: new RegExp(`^(?:not|do not|dont|not ${ENTITLED}|(?:do not|dont) have the (?:legal )?right to work${IN_US})?$`) },
  [SPONSORSHIP_KEY]: { Yes: /^(?:do|will|(?:do |will )?(?:need|require) (?:visa )?sponsorship(?: now or in the future)?)?$/, No: new RegExp(`^(?:do not|dont|will not|wont)?$|${NO_SPONSORSHIP.source}`) },
};

// The option a saved answer picks on a legal question, or null: the equal option, else the one option that says its plain
// yes or no and adds nothing. The general reading (pickOption) is never used: it takes "I will require sponsorship" as the
// Yes of a citizen. A work authorization option must open with the yes or no; a sponsorship one may state it alone.
export function pickLegal(key, value, options, label = '') {
  const exact = exactOption(typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value, options);
  if (exact !== null || legalExtras(key, label)) return exact;
  const meaning = legalYesNo(key, value, label);
  if (!meaning) return null;
  const own = new Set(authorizationPhrases(String(value)));
  // Only the meaning's own word is dropped: less its "Yes", a "Yes" option would restate a saved No.
  const opening = new RegExp(`^${meaning.toLowerCase()}(?: |$)(?:i am |im |i )?(?:an? )?`);
  const restates = (phrase) => [phrase, phrase.replace(opening, '')].some((p) => own.has(p) || RESTATES[key][meaning].test(p));
  const hits = optionTexts(options).filter((o) => {
    const phrases = authorizationPhrases(o);
    return (key === SPONSORSHIP_KEY || firstWordOf(o) === meaning.toLowerCase()) && phrases.length > 0 && phrases.every(restates);
  });
  return hits.length === 1 ? hits[0] : null;
}
export const pickAuthorization = (value, options, label = '') => pickLegal(AUTHORIZATION_KEY, value, options, label);

// The internship term a picker asks for ("Which term would you join?" Summer / Fall), answered from the saved
// internship_seasons. Only a picker whose label is made of the words such a question uses (TERM_WORDS), names a term and
// what it is for (TERM_INTENT), and whose every option is one season is this question. OTHER_TERM is the second guard:
// studies, a past term, a second choice or a negation ask something else.
export const SEASON_KEY = 'internship_season';
const SEASONS = ['spring', 'summer', 'fall', 'autumn', 'winter'];
const seasonName = (w) => (w === 'autumn' ? 'fall' : w);
const seasonsIn = (text) => [...new Set(normalize(text).split(' ').filter((w) => SEASONS.includes(w)).map(seasonName))];
const yearsIn = (text) => [...new Set(normalize(text).match(/\b20\d\d\b/g) ?? [])];
const OTHER_TERM = /\b(graduat\w*|enroll\w*|complet\w*|attend\w*|finish\w*|degree|school|college|university|academic|class(es)?|courses?|stud(y|ies|ying)|last|previous\w*|current|second|2nd|alternat\w*|backup|did|off|except|no|not|never|unable|cannot|unavailable|(can|don|won|didn|doesn|aren|isn|couldn|wouldn) t)\b/;
const TERM_WORDS = new Set('which what when please select choose indicate the a an your our this of in for to with us is are you do would can like want join work apply applying prefer preferred preference interested available availability internship internships intern interning co op program position role term terms season seasons semester semesters cohort start starting spring summer fall autumn winter or and'.split(' '));
const TERM_INTENT = /\b(join|apply|applying|prefer|preferred|preference|interested|available|availability|internship|internships|intern|interning|start|starting)\b/;
const isYear = (w) => /^20\d\d$/.test(w);
// An option that is one season: the season, a year, the word term, and the months it runs. "Not summer" and "Any term
// except Summer" name one season too, and are not it.
const SEASON_WORDS = new Set([...SEASONS, ...'term semester season session internship intern co op january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec to'.split(' ')]);
const isSeasonOption = (option) => seasonsIn(option).length === 1 && normalize(option).split(' ').every((w) => SEASON_WORDS.has(w) || isYear(w));
export function isSeasonQuestion(field) {
  const label = normalize(String(field?.label ?? '').replace(/\(s\)/gi, ''));
  const opts = optionTexts(field?.options);
  return /\b(terms?|seasons?|semesters?|cohort)\b/.test(label) && TERM_INTENT.test(label) && !OTHER_TERM.test(label) && label.split(' ').every((w) => TERM_WORDS.has(w) || isYear(w))
    && opts.length >= 2 && opts.every(isSeasonOption);
}

/**
 * pickSeason(saved, options, label) -> the option a saved internship_seasons picks, or null. It works by:
 * 1. splitting the saved text at , ; / > or "then" (parentheses dropped, "top choice" read as "first");
 * 2. requiring each clause to hold one season, at most one year, and nothing else but one first-rank mark (first, 1st,
 *    preferred) on the first clause, so any other wording ("booked", "only if", "second", "Summer or Fall") is asked;
 * 3. reading the clauses in order: the first whose term exactly one option names is the pick, a term no option offers
 *    passes to the next, and a year other than the label's is asked.
 */
const FIRST_RANK = new Set(['first', '1st', 'preferred']);
export function pickSeason(saved, options, label = '') {
  const opts = optionTexts(options);
  const labelYears = yearsIn(label);
  if (labelYears.length > 1) return null;
  const text = String(saved ?? '').toLowerCase().replace(/[()]/g, ' ').replace(/\btop choice\b/g, 'first');
  const clauses = text.split(/[,;/>]|\bthen\b/).map((c) => c.trim().split(/\s+/).filter(Boolean)).filter((c) => c.length);
  const terms = [];
  for (const [i, words] of clauses.entries()) {
    const seasons = words.filter((w) => SEASONS.includes(w)).map(seasonName);
    const years = words.filter((w) => /^20\d\d$/.test(w));
    const marks = words.filter((w) => FIRST_RANK.has(w));
    if (seasons.length !== 1 || years.length > 1 || marks.length > (i === 0 ? 1 : 0) || seasons.length + years.length + marks.length !== words.length) return null;
    terms.push({ season: seasons[0], year: years[0] ?? null });
  }
  for (const { season, year } of terms) {
    if (year && labelYears.length && year !== labelYears[0]) return null;
    const hits = opts.filter((o) => {
      const [y] = yearsIn(o);
      return isSeasonOption(o) && seasonsIn(o)[0] === season && (!year || !y || y === year);
    });
    if (hits.length) return hits.length === 1 ? hits[0] : null;
  }
  return null;
}

// The highest level of education completed, from highest_degree_completed, read by an allow-list: one degree level, the
// kind of degree (Science, Arts) and filler words. Any other word may say the degree is not finished ("rising senior",
// "dropped out", "May '31"), and two levels do not say which is the highest, so both are asked.
export const EDUCATION_KEY = 'highest_education';
const DEGREE_ABBREVIATIONS = {
  aa: 'associate arts', as: 'associate science', aas: 'associate applied science', ba: 'bachelor arts', bs: 'bachelor science', bsc: 'bachelor science', beng: 'bachelor engineering', bba: 'bachelor business administration', bfa: 'bachelor fine arts',
  ma: 'master arts', ms: 'master science', msc: 'master science', meng: 'master engineering', mba: 'master business administration', mfa: 'master fine arts', phd: 'doctorate philosophy', doctor: 'doctorate', doctoral: 'doctorate', jd: 'professional jd', md: 'professional md',
  associates: 'associate', bachelors: 'bachelor', masters: 'master',
};
const DEGREE_LEVELS = new Set(['highschool', 'ged', 'associate', 'bachelor', 'master', 'doctorate', 'professional']);
const DEGREE_KINDS = new Set(['arts', 'science', 'applied', 'engineering', 'business', 'administration', 'fine', 'philosophy', 'jd', 'md']);
const DEGREE_FILLER = new Set(['degree', 'diploma', 'of', 'in', 'the', 'a', 'or', 'equivalent', 'graduate', 'completed', 'earned']);
const degreeWords = (text) => normalize(String(text ?? '').replace(/['\u2019.]/g, '')).replace(/\bhigh school\b/g, 'highschool').split(' ').flatMap((w) => (Object.hasOwn(DEGREE_ABBREVIATIONS, w) ? DEGREE_ABBREVIATIONS[w].split(' ') : [w]));
// { levels, kinds } of a text made only of those words, or null. A high school diploma "or equivalent" is also the GED.
function degreeOf(text) {
  if (/\?/.test(String(text ?? ''))) return null;
  const words = degreeWords(text);
  if (!words.every((w) => DEGREE_LEVELS.has(w) || DEGREE_KINDS.has(w) || DEGREE_FILLER.has(w))) return null;
  const levels = new Set(words.filter((w) => DEGREE_LEVELS.has(w)));
  if (levels.has('highschool') && words.includes('equivalent')) levels.add('ged');
  const one = levels.size === 1 || (levels.size === 2 && levels.has('highschool') && levels.has('ged'));
  return one ? { levels, kinds: new Set(words.filter((w) => DEGREE_KINDS.has(w))) } : null;
}
export const completedEducation = (saved) => (degreeOf(saved) ? saved : null);

// The option a saved education value picks, or null: the equal one, else the one option of the same level that names no
// kind of degree the saved text does not ("BS" -> "Bachelor's degree", never "Bachelor of Arts"). A second option naming
// that level in other words ("Bachelor's degree (in progress)") leaves two to choose from, so it is asked.
export function pickEducation(saved, options) {
  const opts = optionTexts(options);
  const exact = opts.filter((o) => sameText(o, saved));
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const want = degreeOf(saved);
  if (!want) return null;
  const within = (inner, outer) => [...inner].every((x) => outer.has(x));
  const hits = opts.filter((o) => {
    const has = degreeOf(o);
    return has === null ? degreeWords(o).some((w) => want.levels.has(w)) : within(want.levels, has.levels) && within(has.kinds, want.kinds);
  });
  return hits.length === 1 && degreeOf(hits[0]) ? hits[0] : null;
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
  const eeo = eeoKeyFor(field.label, field.type);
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
  const key = known ?? learned?.[ats ?? ANY_ATS]?.[label] ?? learned?.[ANY_ATS]?.[label] ?? (label ? null : ANY_HOST_NAMES[rawName]) ?? (isSeasonQuestion(field) ? SEASON_KEY : null)
    // Last, so every other map and a map the student confirmed win.
    ?? identityKey(field, { ats, rawName, label });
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
// no ATS (T3 on only); EEO, demographic, health, accommodation and sensitive labels are never stored, nor a question about
// the posting's country, whose answer changes with the posting. Called by profile-answers.mjs learn --url and
// confirm, so a reworded question is asked once and filled by code from then on.
export function learnField(dataDir, { ats, label, key, learnedOn }) {
  if (!learnedOn || !key || key.startsWith('eeo.') || key === SENSITIVE_KEY || isSensitive(label) || eeoKeyFor(label) || isProtectedQuestion(label) || isPostingCountryQuestion(label)) return false;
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

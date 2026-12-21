// Shared module. Source of truth: career-ops-student-pack lib/shared/answer-rules.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// General answer rules: one saved answer per question category, so a question asked on many forms in many wordings
// (relatives working here, worked here before, referral, privacy acknowledgement, how did you hear about us, consent to
// process demographic data) fills itself once the user has confirmed the rule. The rules live in the user's profile as
// application_answers.rules.<category> (user config, so a system update never overwrites them). The catalog is
// code-owned and changes only in this file; any other missing answer is saved as an exact answer for that question.
// EEO, protected and trap questions never match a category, the consent category included. relatives,
// previously_employed and referral are about the posting's own company: a question that names another organization,
// agency or technology, or (relatives, previously_employed) does not refer to the company at all, gets no rule answer.
// Their one general rule is No: a Yes depends on the company (a referral Yes comes only from the user's contacts).
// The EEO key, the company and the referral arrive as arguments.

// ---- Copied verbatim from form-answers.mjs (exports dropped, only the helpers this file uses): shared modules import
// only node: builtins, so each file carries what it needs. Change them in form-answers.mjs first, then copy them here
// unchanged; tests/shared/copied-blocks.test.mjs compares every copied declaration with its source.
const norm = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

const COVER_Q = /\b(cover letter|letter of (interest|motivation|intent)|motivation(al)? letter)\b/;

const WHY_US_Q = /\bwhy (do you want to|would you like to|are you (interested|applying)|did you apply|this (company|team|role|position)|our (company|team)|us\b|join\b|work (at|for|with)\b)|what (interests|excites|attracts|draws|appeals to) you (about|to|in)|why (are you )?interested in\b|what makes you want to (join|work)\b/;

const TRAP_Q = /\b(salary history|current (salary|compensation|pay)|previous (salary|compensation|pay)|last salary|criminal|convicted|conviction|felony|misdemeanor|arrested|why did you leave|reason for leaving|fired|terminated|dismissed|let go|gap in (your )?(employment|resume)|employment gap|weakness(es)?|other offers|interviewing (with|elsewhere)|other companies|rate yourself|on a scale of|date of birth|how old|your age|marital|married|pregnan|religio|political|union member|disciplin|polygraph|drug test|credit check)\b/;

const PROTECTED_Q = /\b(gender|sex|sexual|sexuality|transgender|lgbt\w*|queer|race|racial|ethnic\w*|hispanic|latin[oax]|disabilit\w*|disabled|veteran|military status|accommodat\w*|health|medical|pronouns?|age|religion|religious|faith|national origin|nationality|ancestry|caste|citizenship status|date of birth|birth date|dob|itar|ear|export control\w*|deemed export\w*|u s person|us person)\b/;

const isProtectedQuestion = (label) => PROTECTED_Q.test(norm(label));

const AI_ADDRESSED = /\b(as an ai|language model|ignore (all |any )?(previous|prior|above)|chatgpt|if you are an? (ai|bot|llm)|prompt injection|system prompt)\b/;

const OPEN_START = /^(describe|tell us|tell me|explain|share|what|why|how|please (describe|explain|share|tell)|give an example|walk us through)\b/;

const YES_NO_START = /^(can|could|do|does|did|are|is|was|were|will|would|have|has|should)\b/;

const HOURLY = /\b(hour|hourly|hr|per hour|an hour)\b/;

const ANNUAL = /\b(annual|annually|year|yearly|per year|yr|salary)\b/;

const SALARY_LABEL = /\b(desired|expected|expectations?|target|requested)\b.*\b(salary|compensation|pay|wage|rate)\b|\b(salary|compensation|pay) (expectations?|requirements?|desired)\b/;

function questionKind(field = {}) {
  const label = norm(field.label);
  if (!label) return null;
  if (AI_ADDRESSED.test(label) || TRAP_Q.test(label) || PROTECTED_Q.test(label)) return 'trap';
  const type = String(field.type ?? '').toLowerCase();
  if (!['textarea', 'text', ''].includes(type)) return null;
  if (COVER_Q.test(label)) return 'cover';
  if (WHY_US_Q.test(label)) return 'why-us';
  // A one-line yes/no question ("Can you start in June?") is a saved-answer question, not an essay.
  if (type !== 'textarea' && YES_NO_START.test(label)) return null;
  const long = type === 'textarea' || String(field.label ?? '').trim().endsWith('?') || OPEN_START.test(label);
  return long && label.split(' ').length >= 4 ? 'open' : null;
}

const DECLINE = /\b(decline|declined|prefer not|do not wish|don t wish|do not want to (answer|say|disclose|self identify|identify)|don t want to (answer|say|disclose)|rather not|choose not to|not to (answer|say|disclose|identify)|not (specified|disclosed)|no answer)\b/;

const NO = /^(no|n|false|not|none|never)\b|^i (am|m|do|will|have|ve) not\b|^i (don|won|haven|wasn|didn) t\b|^(do|will|am|have) not\b/;

const YES = /^(yes|y|true)\b|^i (am|m|do|will|have|ve)\b(?! not\b)/;

const UNSURE = /\b(not sure|unsure|don t know|do not know|not certain|uncertain|no idea)\b/;

const polarity = (text) => (DECLINE.test(text) ? 'decline' : UNSURE.test(text) ? 'unsure' : NO.test(text) ? 'no' : YES.test(text) ? 'yes' : null);

const undotted = (text) => String(text ?? '').replace(/\b\p{L}{1,2}(?:\.\p{L}{1,2})+\b\.?/gu, (code) => code.replaceAll('.', ''));

const plainName = (text) => norm(undotted(text)).replace(/\bunited states of america\b/g, 'united states');

const isCodeOf = (code, name, raw) => (/^\d{1,3}$/.test(code) ? raw.includes(`+${code}`)
  : /^[a-z]{2,4}$/.test(code) && undotted(raw).split(/[^\p{L}\p{N}]+/u).includes(code === 'phd' ? 'PhD' : code.toUpperCase())
    && (name.includes(' ') ? [name.split(' ').map((w) => w[0]).join(''), name.split(' ').filter((w) => w !== 'of').map((w) => w[0]).join(''), name === 'united states' ? 'usa' : name === 'doctor of philosophy' ? 'phd' : ''].includes(code) : code.length < 4 && new RegExp(`^${[...code].join('.*')}`).test(name)));

const adds = (long, short, raw) => {
  const at = ` ${long} `.indexOf(` ${short} `);
  const added = at < 0 ? null : `${` ${long} `.slice(0, at)} ${` ${long} `.slice(at + short.length + 2)}`.split(' ').filter(Boolean);
  return added === null || added.some((w) => w !== 'the' && w !== 'degree' && !(w === 's' && /['\u2019]s\b/i.test(raw)) && !(w === 'diploma' && short === 'high school') && !isCodeOf(w, short, raw));
};

const listsIt = (option, want) => !/\b(?:not|no|non|other than|except\w*|exclud\w*|without)\b/.test(norm(option)) && [...option.matchAll(/\(([^()]*)\)/g)].some(([, list]) => {
  const items = list.split(/[,;/]|\b(?:and|or)\b/i).map((x) => norm(x).replace(/^(?:e g|eg|i e|such as|like|including) /, '')).filter(Boolean);
  return items.length > 1 && items.includes(want);
});

const saysSame = (value, option) => {
  const [a, b] = [plainName(value), plainName(option)];
  const rest = ` ${b} `.replace(` ${a} `, ' ').trim();
  return a === b || !adds(b, a, option) || !adds(a, b, value) || (rest !== b && isCodeOf(a, rest, option)) || listsIt(option, norm(value));
};

function pickOption(value, options = [], { strict = false } = {}) {
  const want = norm(value);
  const real = options.map((o) => String(typeof o === 'object' && o ? (o.text ?? o.label ?? o.value ?? '') : o).trim()).filter((o) => o && !/^(select|choose|please (select|choose)|--)/i.test(o));
  if (!want || !real.length) return null;
  const exact = real.find((o) => norm(o) === want);
  if (exact) return exact;
  const meaning = polarity(want);
  if (meaning) {
    const hit = real.filter((o) => polarity(norm(o)) === meaning);
    return hit.length === 1 ? hit[0] : null;
  }
  if (strict) return null;
  const contains = real.filter((o) => !polarity(norm(o)) && (norm(o).includes(want) || want.includes(norm(o))));
  return contains.length === 1 && saysSame(String(value), contains[0]) ? contains[0] : null;
}
const ATTESTS_FACT = /\b(citizen\w*|authori[sz]ed to work|work authori[sz]ation|eligible to work|right to work|work permit|legally (able|permitted|authori[sz]ed) to work|sponsor\w*|visa|green card|permanent resident|18|years of age|criminal|convict\w*|felon\w*|accurate|true and complete)\b/i;
const attestsFact = (label) => ATTESTS_FACT.test(String(label ?? '')) || isProtectedQuestion(label);
// A box or question that commits the user to something (relocation, on-site or office days, availability or a start
// date, hours, travel, a background check or drug screening, a non-compete, arbitration, overtime, shifts, a schedule):
// never a consent, even when it also names a policy, terms or a notice, so the user is asked.
const COMMITS_TO = /\b(relocat\w*|on-?site|in[- ]office|days? a week|hybrid|availab\w*|available|start date|weeks?|hours?|travel\w*|background checks?|drug\w*|screening\w*|non-?competes?|arbitration|overtime|shifts?|weekends?|schedul\w*)\b/i;
const commitsTo = (label) => COMMITS_TO.test(String(label ?? ''));
// ---- End of the copied block.

// Category -> the answer shape it stores. yes-no: Yes or No; accept: only "accept"; source: one line naming where the
// user heard about the job.
export const RULE_CATEGORIES = Object.freeze({
  relatives: Object.freeze({ answer: 'yes-no', about: 'a relative or family member employed at the company' }),
  previously_employed: Object.freeze({ answer: 'yes-no', about: 'ever worked for the company, current or former employee' }),
  referral: Object.freeze({ answer: 'yes-no', about: 'were you referred, and by whom' }),
  privacy_ack: Object.freeze({ answer: 'accept', about: 'privacy notice or data processing acknowledgement' }),
  heard_about: Object.freeze({ answer: 'source', about: 'how did you hear about this job' }),
  demographic_consent: Object.freeze({ answer: 'accept', about: 'consent to the processing of demographic or self-identification data' }),
});

const RELATIVE = /\b(relatives?|family members?|related to)\b/;
const AT_COMPANY = /\b(employ\w*|work\w*|staff|company)\b/;
const PREVIOUSLY = /\b(ever (worked|been employed)|previously (worked|been employed|employed)|(current|former|past) employee|worked (for|at) (us|this company) before|have you worked (for|at) )\b/;
const REFERRAL = /\b(were you referred|referred by|employee referral|who referred you|referr(al|er|ed))\b/;
const ASKS_NAME = /\b(who|name)\b/;
const PRIVACY = /\b(privacy (notice|policy|statement)|candidate privacy|data (processing|protection)|consent to the (processing|storage)|(processing|storage) of (my )?(personal )?(data|information)|gdpr)\b/;
// An opt-in is the user's choice each time, never a rule: a marketing, SMS or talent-community box is left alone.
const OPT_IN = /\b(marketing|sms|text messages?|newsletters?|promotional|talent (community|network|pool)|future (opportunities|openings|roles|positions)|job alerts?)\b/;
const HEARD = /\bhow did you (hear|learn|find out) about\b|\bwhere did you (hear about|find|see|learn about)\b/;
const SOURCE_LABEL = /^(source|job source|application source)$/;
const CONSENT_VERB = /\b(consent|agree|authori[sz]e|acknowledge)\b/;
const CONSENT_USE = /\b(process\w*|collect\w*|use|stor\w*)\b/;
const DEMOGRAPHIC = /\b(demographic|diversity|self identification)\b/;
// The categories whose honest answer depends on the posting's company, and what a question about the company says.
const COMPANY_TIED = new Set(['relatives', 'previously_employed', 'referral']);
const THIS_COMPANY = /\b(us|here|this (company|organi[sz]ation|employer|firm|business)|our (company|organi[sz]ation|firm|business|team|employees?|staff))\b/;
// A competitor, a company the employer bought or invested in, a subsidiary or an affiliate is another organization even
// when the question also says "us" or names the employer ("a company acquired by us", "Acme or one of its portfolio
// companies"): a saved answer about the employer itself must not answer it. So is a firm, company, bank or other
// organization described by what it does for or with the employer ("a firm that provides services to us", "an
// accounting firm that audits us", "a joint venture with us"): the "us" there is the employer, the question is about the
// other organization (r8 AP-2). So is one described by a past participle with "by" ("a company owned by us", "a firm
// hired, retained, engaged or contracted by us"); a bare participle ("Acme Corp, a company headquartered in Austin")
// still describes the employer (QR1B-6), and so does one whose "by" names someone other than the employer ("Acme Corp,
// a company founded by engineers / backed by Sequoia / owned by Globex Holdings") (QR2-8).
const OTHER_ORG = /\b((?:a|an|any) (?:\w+ ){0,3}(?:firm|company|organi[sz]ation|bank|business|entity|employer|agency|institution|group|lender|insurer)s? (?:that|which|who|whose|\w+ing|(?:\w+ed|held|run|built|chosen|known) by (?:us|our|this (?:company|organi[sz]ation|employer|firm|business))\b)|joint ventures?|government\w*|agenc(y|ies)|federal|public officials?|officials?|contractors?|compet\w*|acquir\w*|acquisitions?|portfolio|subsidiar\w*|affiliat\w*|customers?|clients?|vendors?|suppliers?|partners?|recruit\w*|staffing|headhunt\w*|third party|startups?|remote\w*|technolog\w*|doctors?|physicians?|specialists?|clinics?|hospitals?|therapists?|any (other )?(company|companies|employers?|organi[sz]ations?)|another (company|employer|organi[sz]ation)|other (companies|employers|organi[sz]ations)|with (?!us\b|our\b|this\b))/;
// A country is never this company. "US" lowercases to "us", so its capitalised forms (US, U.S., USA, U.S.A.) are read
// on the label's own case; country words are read on the normalised text.
const COUNTRY_CASED = /(^|[^\p{L}\p{N}])(U\.?S\.?A?\.?)(?![\p{L}\p{N}])/u;
const COUNTRY_WORD = /\b(united states|america|united kingdom|country|countries|nation\w*|abroad|overseas)\b/;
// A how-did-you-hear answer that claims a referral: that answer comes only from a referred contact in data/contacts.tsv,
// never from a saved source, so it is refused as a heard_about rule and never picked from the saved value.
const REFERRAL_SOURCE = /\breferr/;
const REFERRAL_SOURCE_REASON = 'a referral answer comes only from a referred contact in data/contacts.tsv, never from a saved source';
const LEGAL_SUFFIX = /\s+(inc|incorporated|llc|ltd|limited|corp|corporation|co|gmbh|plc|ag|sa|bv|pty)$/;
const companyCore = (company) => norm(company).replace(LEGAL_SUFFIX, '').trim();
// Every option of a consent field is a consent or decline choice; a field offering gender, race or other attribute
// values is the EEO question itself and never matches.
const CONSENT_CHOICE = /^(i (consent|agree|accept|acknowledge)|yes|i do not (consent|agree)|i don t (consent|agree)|no|decline|i decline)$/;
const AFFIRM_CONSENT = /^(i (consent|agree|accept)|yes)\b/;
const ACKNOWLEDGE = /^(i acknowledge|i agree|i accept|i consent|acknowledged)\b/;

const optionTexts = (options) => (Array.isArray(options) ? options : []).map((o) => String(typeof o === 'object' && o ? (o.text ?? o.label ?? o.value ?? '') : o).trim()).filter(Boolean);
const isCheckbox = (type) => String(type ?? '').toLowerCase() === 'checkbox';

// 'this' when the question is about the posting's company (named, or "us", "this company", "our team", "here"), 'other'
// when it names another organization, agency or technology, else 'unclear'. The company name is read as "this company"
// first, so "worked with <company>" is about it. A referral question with no other organization reads as about it:
// a referral is to this application.
function aboutCompany(text, company, category, label = '') {
  const core = companyCore(company);
  const esc = core.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const t = core.length >= 2 ? text.replace(new RegExp(`(^| )${esc}( |$)`, 'g'), '$1this company$2') : text;
  // The company's own name (US Foods, Bank of America) is not a country: it is taken out of the label first.
  const named = core.length >= 2 ? new RegExp(`(^|[^\\p{L}\\p{N}])${core.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`, 'giu') : null;
  const rest = named ? String(label).replace(named, '$1') : String(label);
  if (COUNTRY_CASED.test(rest) || COUNTRY_WORD.test(t) || OTHER_ORG.test(t)) return 'other';
  if (category === 'referral' || THIS_COMPANY.test(t)) return 'this';
  return 'unclear';
}

function demographicConsent(text, { type, options }) {
  if (!(CONSENT_VERB.test(text) && CONSENT_USE.test(text) && DEMOGRAPHIC.test(text))) return false;
  if (isCheckbox(type)) return true;
  const opts = optionTexts(options);
  return opts.length > 0 && opts.every((o) => CONSENT_CHOICE.test(norm(o)));
}

/**
 * ruleCategoryOf(label, { type, eeo, options, company }) -> { category, shape, about? } or null. shape is yes-no, name,
 * ack, source or consent; about ('this', 'other' or 'unclear', see aboutCompany) is set for relatives,
 * previously_employed and referral. The caller computes eeo with its EEO_PATTERNS; any eeo key, protected or trap label
 * returns null, and that test runs first, so a consent label that also asks an EEO question is never a consent field.
 */
export function ruleCategoryOf(label, { type, eeo, options, company } = {}) {
  const text = norm(label);
  if (!text) return null;
  if (isProtectedQuestion(label) || eeo || questionKind({ label }) === 'trap') return null;
  if (demographicConsent(text, { type, options })) return { category: 'demographic_consent', shape: 'consent' };
  const tied = (category, shape) => ({ category, shape, about: aboutCompany(text, company, category, label) });
  if (HEARD.test(text) || SOURCE_LABEL.test(text)) return { category: 'heard_about', shape: 'source' };
  if (REFERRAL.test(text)) return tied('referral', ASKS_NAME.test(text) ? 'name' : 'yes-no');
  if (RELATIVE.test(text) && AT_COMPANY.test(text)) return tied('relatives', 'yes-no');
  if (PREVIOUSLY.test(text)) return tied('previously_employed', 'yes-no');
  // A privacy box that also certifies a fact (work eligibility, a true and complete application) is an attestation, not an
  // acknowledgement: no standing rule ticks it.
  // A privacy box that also commits the user to something (relocation, on-site days, a drug screening) is asked too.
  if (PRIVACY.test(text) && !OPT_IN.test(text) && !attestsFact(label) && !commitsTo(label)) return { category: 'privacy_ack', shape: 'ack' };
  return null;
}

// The questions whose answer is written for one application and is never saved as an exact answer: pay and the start
// date move with each offer, a location preference with each posting's offices, and relatives, previous employment and
// referral with each company. Overtime, shift or travel availability and a question about how pay is structured are
// stable answers and are saved.
const PAY_Q = /\b(salary|wages?|pay (rate|range|expectations?|requirements?)|hourly rate)\b/;
const START_Q = /\b(start date|start term|which term|earliest (start|available|availability)|(can|could|would) you (start|begin|join)|available to start|availability to start|start availability|notice period)\b|^(your |what is your )?availability$/;
const LOCATION_PREF_Q = /\b(preferred (location|office|city|site|work location)|desired (work )?location|location preference|which (office|location|city)|what (office|location|city) (would|do) you prefer)\b/;
const DESIRED_PAY_Q = /^(desired |expected |target )?(salary|hourly rate|pay rate|wage|pay)$/;

// The handling categories: one per kind of per-application question, each with the forms its handling may take. value:
// a fixed answer the user stated, filled by code (source handling:<category>); how: an instruction the session follows,
// never filled by code; ask: "ask me each time", the only handling for relatives, previously_employed and referral (a
// standing No for those is a rule, and a Yes is answered on each form, a referral Yes only from data/contacts.tsv).
export const HANDLING_CATEGORIES = Object.freeze({
  why_us: Object.freeze({ forms: Object.freeze(['how']), about: 'a cover letter or why-us answer' }),
  salary: Object.freeze({ forms: Object.freeze(['value', 'how']), about: 'desired pay, filled only with no posted pay range and no compensation target' }),
  start_date: Object.freeze({ forms: Object.freeze(['value', 'how']), about: 'start date, start term and availability to start' }),
  location_preference: Object.freeze({ forms: Object.freeze(['value', 'how']), about: 'preferred office or location' }),
  relatives: Object.freeze({ forms: Object.freeze(['ask']), about: 'relatives at the company' }),
  previously_employed: Object.freeze({ forms: Object.freeze(['ask']), about: 'worked for the company before' }),
  referral: Object.freeze({ forms: Object.freeze(['ask']), about: 'referred by someone at the company' }),
  how_heard: Object.freeze({ forms: Object.freeze(['value']), about: 'how did you hear about this job (never a referral)' }),
});
const HOW_PREFIX = /^how:\s*/i;
const ASK = /^(ask|ask me|ask me each time|ask each time|ask me every time)$/;

/**
 * perApplication(label, { type, value, company }) -> { category, reason } for a question answered for each application,
 * which is never saved as an exact answer, or null. value is the answer the user gave: a how-did-you-hear answer that
 * names a referral is about this application only. company is the posting's company: a relatives, previous employment
 * or referral question about another organization (an agency, a competitor, a doctor) is a stable answer, not this one.
 */
export function perApplication(label, { type, value, company = '' } = {}) {
  const text = norm(label);
  if (!text) return null;
  const kind = questionKind({ label, type });
  const hit = (category, reason) => ({ category, reason });
  const tied = (category, reason) => (aboutCompany(text, company, category, label) === 'other' ? null : hit(category, reason));
  if (kind === 'cover' || kind === 'why-us' || COVER_Q.test(text) || WHY_US_Q.test(text)) return hit('why_us', 'a cover letter or why-us answer is written for each application');
  if (SALARY_LABEL.test(text) || (PAY_Q.test(text) && !TRAP_Q.test(text))) return hit('salary', 'pay is answered for each offer');
  if (START_Q.test(text)) return hit('start_date', 'the start date, start term and availability to start are answered for each application');
  if (LOCATION_PREF_Q.test(text)) return hit('location_preference', 'a location preference depends on each posting');
  if (REFERRAL.test(text)) return tied('referral', 'a referral depends on each company');
  if (RELATIVE.test(text) && AT_COMPANY.test(text)) return tied('relatives', 'relatives depend on each company');
  if (PREVIOUSLY.test(text)) return tied('previously_employed', 'previous employment depends on each company');
  if ((HEARD.test(text) || SOURCE_LABEL.test(text)) && REFERRAL_SOURCE.test(norm(value))) return hit('how_heard', 'a referral is about this application only');
  return null;
}

// The handling category of a form question, or null: a per-application question, or any how-did-you-hear question.
export function handlingCategoryOf(label, { type, company = '' } = {}) {
  const text = norm(label);
  if (!text || isProtectedQuestion(label)) return null;
  const each = perApplication(label, { type, company });
  if (each) return each.category;
  return HEARD.test(text) || SOURCE_LABEL.test(text) ? 'how_heard' : null;
}

// The name the form read gives a choice group whose own question it did not find (page-read-form unreadGroup).
const UNREAD_NAME = /^\(radio group .*, question not read\)$/;

// The protected families a question or an option can name, as [family, words]: words is a regular expression source
// matched as whole words on norm's text (lower case, punctuation as spaces, so "Non-binary" reads "non binary" and
// "CC-305" reads "cc 305"), plurals included. A choice group whose own text names a family its name does not is named
// by another question whatever the page's layout (familyClash). Every protected word of PROTECTED_Q and of
// lib/ats-fields.mjs's EEO_PATTERNS names a family here (tests/shared/copied-blocks.test.mjs checks it), so a question
// those lists treat as protected names its family. "Native" alone is left out of race: it names a language level
// ("Native speaker") as often as a race, and every race option set names it as "Native American", "Native Hawaiian" or
// "Alaska Native". "Disabled veteran" and a "service-connected disability" are VEVRAA veteran classes, so they name
// veterans only. "Over 40" names age only beside "years", since "Over 40" is also an hours or headcount option. A third
// entry holds words that name the family in a question only (familiesOf's name side): "medical devices", "public
// health", "temporary accommodation", "able to work weekends", "under 18 months" and "faith-based" are plain options
// too, so in a group's own text they name nothing, while a question saying them still agrees with options of that
// family.
export const PROTECTED_FAMILIES = Object.freeze([
  ['work eligibility', 'authori[sz]ed|authori[sz]ations?|sponsor(?:s|ed|ship|ships)?|visas?|citizens?|citizenships?|work permits?|right to work|(?:eligible|eligibility|permitted|allowed|entitled) to work|work eligibility|immigration|green cards?|permanent residen(?:t|ts|ce|cy)|h 1 ?b|export controls?|export controlled|export administration regulations|deemed exports?|itar|u s persons?|us persons?', 'able to work|ear'],
  ['veteran', 'veterans?|vevraa|military|armed forces|service members?|servicemembers?|service connected disabilit(?:y|ies)'],
  ['disability', '(?<!service connected )disabilit(?:y|ies)|disabled(?! veterans?\\b)|cc 305', 'accommodations?|health|medical'],
  ['gender', 'genders?|sex|males?|females?|non binary|nonbinary|transgender|trans experience|pronouns?'],
  ['race or ethnicity', 'races?|racial|ethnic|ethnicit(?:y|ies)|hispanic|latin[oax]|black|african americans?|asians?|whites?|native americans?|native hawaiians?|alaska natives?|american indians?|pacific islanders?|two or more races'],
  ['national origin', 'national origin|nationalit(?:y|ies)|ancestry|caste'],
  ['religion', 'religions?|religious', 'faith'],
  ['sexual orientation', 'sexual orientation|sexual|sexuality|queer|gay|lesbians?|bisexual|heterosexual|lgbt\\w*'],
  ['age', 'age|date of birth|birth date|dob|18 years|(?:over|at least) 18|18 (?:or|and) (?:older|over)|over 40 years|40 (?:or|and) (?:older|over)', 'under 18'],
  ['criminal history', 'convicted|convictions?|felon(?:y|ies|s)?|criminal'],
]);

// Phrases whose protected word names no protected question, matched on norm's text and removed before the family words
// are: a "Black Belt" or "White Belt" level, "military time", a military or veteran job fair (a referral source).
export const NOT_PROTECTED = /\b(?:(?:black|white) belts?|military time|(?:military|veterans?)(?: (?:or|and) (?:military|veterans?))? (?:job|career|hiring) fairs?)\b/g;

// A self-identification question that names no family ("How do you identify?", "Which of the following best describes
// you?", "Voluntary self-identification") asks for whatever its own options name, so options naming one family agree
// with it. "Identification" alone is no such question ("Do you have valid identification?").
export const SELF_ID = /\b(?:self[- ]?identif\w*|how do you identify|identify as|describes? (?:you|yourself))\b/;

// The family table as [family, compiled whole-word expression, the same with the name-only words], built once
// (familiesOf runs for every own text of every choice group).
export const compiledFamilies = (table) => table.map(([family, w, name]) => [family, new RegExp(`\\b(?:${w})\\b`), new RegExp(`\\b(?:${name ? `${w}|${name}` : w})\\b`)]);
export const FAMILY_PATTERNS = compiledFamilies(PROTECTED_FAMILIES);

// The protected families a text names (PROTECTED_FAMILIES, after NOT_PROTECTED's phrases are removed), in table order:
// as a question by default, with own true as a group's own text (the name-only words left out).
export const familiesOf = (text, own = false) => {
  const words = norm(text).replace(NOT_PROTECTED, ' ');
  return FAMILY_PATTERNS.filter(([, re, asName]) => (own ? re : asName).test(words)).map(([family]) => family);
};

// Whether a choice group's name and its own texts (its options, the labels naming its members, its legend, the text
// around its members) disagree on the protected families they name: an own text names a family the name does not, or
// the name names one no own text does while an own text names another. Either way the name is another question's (a
// work authorization line above a group whose option says "Yes, protected veteran"), so the group is asked. Texts that
// name no family ("Yes", "No", "Decline to answer") never disagree. The name is read as a question and the own texts as
// own texts (familiesOf), so a name-only word widens what a name agrees with and never makes a group's text clash. A
// self-identification name (SELF_ID) that names no family disagrees only with own texts naming two families or more.
export const familyClash = (name, texts) => {
  const named = familiesOf(name);
  const shown = [...new Set((Array.isArray(texts) ? texts : [texts]).flatMap((t) => familiesOf(t, true)))];
  if (!named.length && SELF_ID.test(norm(name))) return shown.length > 1;
  return shown.some((f) => !named.includes(f)) || (shown.length > 0 && named.some((f) => !shown.includes(f)));
};

/**
 * questionNotRead(field) -> true for a field whose own question the form read did not find: a choice group the read
 * names "(radio group NAME, question not read)" with questionRead: false, or a choice group (type or kind radio or
 * checkbox, or no type given) named by one of its own options (a read with no question of the group's own falls back
 * to the first option's label). Such a name is no question: one group's answer saved under it would fill another
 * group, a legal or protected question included. So no answer is saved under it, and no saved answer, rule or handling
 * fills it: it is asked on each form. A select or other field whose placeholder repeats its label is named by its own
 * label, so the option test does not apply to it. A label in the read's "(radio group NAME, question not read)" form is
 * such a name whatever the field carries (a save or change that names only the label). A choice group whose options
 * name a protected family its label does not, or whose label names one its options do not while they name another
 * (familyClash), is named by another question too, whatever the read said.
 */
export function questionNotRead(field = {}) {
  if (field?.questionRead === false || UNREAD_NAME.test(String(field?.label ?? '').trim())) return true;
  const type = String(field?.kind ?? field?.type ?? '').toLowerCase();
  if (type && type !== 'radio' && type !== 'checkbox') return false;
  const label = norm(field?.label);
  const options = (Array.isArray(field?.options) ? field.options : []).map((o) => (o && typeof o === 'object' ? o.text ?? o.label ?? o.value : o));
  return (Boolean(label) && options.some((o) => norm(o) === label)) || familyClash(field?.label, options);
}

/**
 * saveDecision({ label, type, options, questionRead, value, company, handling, sensitive }) -> { action, category?, reason }
 * for one answer the user gave on a form: 'saved' (a stable answer: saved as the exact answer to that question with no
 * question asked), 'ask-handling' (a per-application kind with no saved handling: ask once how to handle that kind and
 * save it with handle), 'this-only' (a per-application kind whose handling is saved: used on this form only) or
 * 'refused' (an empty question or answer, a question the read did not find (questionNotRead), or a sensitive field the
 * caller marks). handling is readHandling's map.
 */
export function saveDecision({ label, type, options, questionRead, value, company = '', handling = {}, sensitive = false } = {}) {
  if (!norm(label)) return { action: 'refused', reason: 'the question is empty' };
  if (!String(value ?? '').trim()) return { action: 'refused', reason: 'the answer is empty' };
  if (questionNotRead({ label, type, options, questionRead })) return { action: 'refused', reason: 'the read did not find this question (a group named by its option, or "question not read"), so the answer is for this form only' };
  if (sensitive) return { action: 'refused', reason: 'a password, card, bank or government id answer is never saved' };
  const each = perApplication(label, { type, value, company });
  if (!each) return { action: 'saved', reason: 'a stable answer is saved as the exact answer to this question' };
  if (handling?.[each.category]) return { action: 'this-only', category: each.category, reason: `${each.reason}; its saved handling applies, so this answer is for this form only` };
  return { action: 'ask-handling', category: each.category, reason: `${each.reason}; ask once how to handle ${each.category} questions and save it with handle, else use the answer on this form only` };
}

/**
 * validateHandling(category, { value, how }) -> the text to store (a fixed answer as itself, an instruction as
 * "how: <text>", ask as "ask"), or throws RuleError. Exactly one of value and how, in a form the category takes:
 * relatives, previously_employed and referral take only ask; how_heard only a fixed answer that names no referral;
 * why_us only an instruction.
 */
export function validateHandling(category, { value, how } = {}) {
  const spec = Object.hasOwn(HANDLING_CATEGORIES, String(category)) ? HANDLING_CATEGORIES[category] : null;
  if (!spec) throw new RuleError(category, `unknown handling category; use one of: ${Object.keys(HANDLING_CATEGORIES).join(', ')}`);
  const fixed = String(value ?? '').trim();
  const steps = String(how ?? '').trim().replace(HOW_PREFIX, '');
  if (Boolean(fixed) === Boolean(steps)) throw new RuleError(category, 'give exactly one of a fixed answer (value) or an instruction (how)');
  if (/[\r\n]/.test(fixed || steps)) throw new RuleError(category, 'the handling must be one line');
  if (spec.forms.includes('ask')) {
    if (ASK.test(norm(fixed || steps))) return 'ask';
    throw new RuleError(category, `the only handling is ask (ask me each time); a standing No is a rule (session-fill.mjs rule ${category} No --yes), and a yes is answered on each form${category === 'referral' ? ' (a referral yes comes only from data/contacts.tsv)' : ''}`);
  }
  if (fixed) {
    if (!spec.forms.includes('value')) throw new RuleError(category, 'a why-us answer is written for each posting; save an instruction (how) instead');
    if (fixed.length > 80) throw new RuleError(category, 'a fixed answer must be 1-80 characters');
    if (HOW_PREFIX.test(fixed) || fixed === 'ask') throw new RuleError(category, 'a fixed answer cannot start with "how:" or be "ask"');
    if (category === 'how_heard' && REFERRAL_SOURCE.test(norm(fixed))) throw new RuleError(category, REFERRAL_SOURCE_REASON);
    return fixed;
  }
  if (!spec.forms.includes('how')) throw new RuleError(category, 'this category takes a fixed answer only (value), never an instruction');
  if (steps.length > 300) throw new RuleError(category, 'an instruction must be 1-300 characters');
  return `how: ${steps}`;
}

// readHandling(answers) -> frozen { category: { value } | { how } | { ask: true } } of the well-formed entries of
// answers.handling; a plain text for why_us reads as its instruction. Never throws.
export function readHandling(answers) {
  const map = answers?.handling;
  const out = {};
  if (!isMap(map)) return Object.freeze(out);
  for (const [category, raw] of Object.entries(map)) {
    if (!Object.hasOwn(HANDLING_CATEGORIES, category) || !isScalar(raw)) continue;
    const text = String(raw).trim();
    const forms = HANDLING_CATEGORIES[category].forms;
    const how = HOW_PREFIX.test(text) || (forms.includes('how') && !forms.includes('value'));
    try {
      const stored = validateHandling(category, forms.includes('ask') || !how ? { value: text } : { how: text });
      out[category] = Object.freeze(stored === 'ask' ? { ask: true } : stored.startsWith('how: ') ? { how: stored.slice(5) } : { value: stored });
    } catch (err) {
      if (!(err instanceof RuleError)) throw err;
    }
  }
  return Object.freeze(out);
}

// A question answered yes or no (a box, a radio, a select of yes/no options, or a label starting "Are/Do/Did/Have/Will
// /Can ..." that is not an essay box): a fixed handling answer never fills it.
function yesNoField(field) {
  const type = String(field.type ?? field.kind ?? '').toLowerCase();
  if (type === 'checkbox' || type === 'radio') return true;
  const opts = optionTexts(field.options);
  if (opts.length && opts.every((o) => ['yes', 'no'].includes(polarity(norm(o))))) return true;
  return type !== 'textarea' && YES_NO_START.test(norm(field.label));
}

/**
 * handlingAnswer(field, handling, { posted, compTarget }) -> { value, category } when a fixed handling answer fills the
 * field, { how, category } when an instruction applies or { ask: true, category } for ask (the session follows these;
 * code never fills them), { unknown, category, reason } when a fixed answer does not fit, or null.
 * A fixed answer never fills a yes/no question. Salary handling fills only a desired-pay question, only when the
 * posting gives no pay range (posted) and the profile has no compensation target (compTarget), and never an hourly
 * figure into an annual question or the reverse (salaryAnswer's unit rule). Callers run it only for a field no saved
 * answer filled: a saved exact answer or canonical key always wins over handling.
 */
export function handlingAnswer(field = {}, handling = {}, { posted = null, compTarget = false } = {}) {
  const type = field.type ?? field.kind;
  const category = handlingCategoryOf(field.label, { type });
  const entry = category ? handling?.[category] : null;
  if (!entry) return null;
  // A posted pay range or a compensation target answers pay, so salary handling adds nothing, not even a note.
  if (category === 'salary' && (posted || compTarget)) return null;
  if (entry.ask) return { ask: true, category };
  if (entry.how) return { how: entry.how, category };
  const nope = (reason) => ({ unknown: true, category, reason });
  if (yesNoField(field)) return nope('a yes/no question never takes a fixed handling answer');
  let value = entry.value;
  if (category === 'salary') {
    const text = norm(`${field.label ?? ''} ${field.hint ?? ''}`);
    if (!(SALARY_LABEL.test(norm(field.label)) || DESIRED_PAY_Q.test(norm(field.label)))) return nope('salary handling fills only a desired-pay question');
    const hourly = HOURLY.test(norm(value));
    if ((HOURLY.test(text) && !hourly) || (hourly && ANNUAL.test(text) && !HOURLY.test(text))) return nope('the saved pay is in another unit (hourly against annual) than the question');
    if (String(type ?? '').toLowerCase() === 'number') {
      const m = /(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/i.exec(value);
      if (!m) return nope('the saved pay has no number for a number field');
      value = String(Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1));
    }
  }
  const opts = optionTexts(field.options);
  if (!opts.length) return { value, category };
  const picked = pickOption(value, opts);
  return picked === null ? nope('the saved handling answer is not one of the options') : { value: picked, category };
}

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);

// Why one rules entry is skipped, or null when it is kept. Never carries the value.
function ruleProblem(key, value) {
  if (!Object.hasOwn(RULE_CATEGORIES, key)) return 'unknown category';
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return 'empty';
  if (!isScalar(value)) return 'not a single answer';
  if (COMPANY_TIED.has(key) && polarity(norm(value)) === 'yes') return 'yes depends on the company; only no is a general rule';
  if (key === 'heard_about' && REFERRAL_SOURCE.test(norm(value))) return REFERRAL_SOURCE_REASON;
  return null;
}

// Answers saved before the rules map existed, read as rules so they need no second save: how_heard is the heard_about
// default, and demographic_data_consent set to yes is the demographic_consent rule. An entry in answers.rules wins.
const LEGACY_RULES = Object.freeze({
  heard_about: (answers) => (isScalar(answers?.how_heard) && String(answers.how_heard).trim() && !/[\r\n]/.test(String(answers.how_heard)) && String(answers.how_heard).trim().length <= 60 && !REFERRAL_SOURCE.test(norm(answers.how_heard)) ? String(answers.how_heard).trim() : null),
  demographic_consent: (answers) => (isScalar(answers?.demographic_data_consent) && (answers.demographic_data_consent === true || polarity(norm(answers.demographic_data_consent)) === 'yes') ? 'accept' : null),
});

// readRules(answers) -> frozen { category: answer } of the well-formed entries of answers.rules, plus the legacy keys
// above for a category the map does not set; never throws.
export function readRules(answers) {
  const rules = answers?.rules;
  const out = {};
  if (isMap(rules)) for (const [key, value] of Object.entries(rules)) if (!ruleProblem(key, value)) out[key] = String(value).trim();
  for (const [category, read] of Object.entries(LEGACY_RULES)) {
    const legacy = out[category] === undefined ? read(answers) : null;
    if (legacy) out[category] = legacy;
  }
  return Object.freeze(out);
}

// ruleProblems(answers) -> one 'rules.<key>: <reason>' line per skipped entry, or 'rules: not a map'.
export function ruleProblems(answers) {
  const rules = answers?.rules;
  if (rules === undefined || rules === null) return [];
  if (!isMap(rules)) return ['rules: not a map'];
  return Object.entries(rules).flatMap(([key, value]) => {
    const reason = ruleProblem(key, value);
    return reason ? [`rules.${key}: ${reason}`] : [];
  });
}

export class RuleError extends Error {
  constructor(category, reason) {
    super(`rule ${category}: ${reason}`);
    this.name = 'RuleError';
    this.category = category;
    this.reason = reason;
  }
}

// validateRule(category, value) -> the string to store, or throws RuleError naming the category and the reason.
export function validateRule(category, value) {
  const spec = RULE_CATEGORIES[category];
  if (!Object.hasOwn(RULE_CATEGORIES, String(category)) || !spec) throw new RuleError(category, 'unknown category');
  const text = String(value ?? '').trim();
  if (!text) throw new RuleError(category, 'empty answer');
  if (spec.answer === 'yes-no') {
    const meaning = polarity(norm(text));
    if (meaning !== 'yes' && meaning !== 'no') throw new RuleError(category, 'answer must be yes or no');
    if (meaning === 'yes' && category === 'referral') throw new RuleError(category, 'a referral yes comes only from a referred contact at that company in data/contacts.tsv; the rule is only the no-referral default');
    if (meaning === 'yes') throw new RuleError(category, 'yes depends on the company; only no is a general rule, a yes is answered on each form');
    return 'No';
  }
  if (spec.answer === 'accept') {
    if (norm(text) !== 'accept') throw new RuleError(category, 'the only answer is accept');
    return 'accept';
  }
  if (/[\r\n]/.test(text) || text.length > 60) throw new RuleError(category, 'answer must be one line of 1-60 characters');
  if (category === 'heard_about' && REFERRAL_SOURCE.test(norm(text))) throw new RuleError(category, REFERRAL_SOURCE_REASON);
  return text;
}

const unknown = (category, reason) => ({ unknown: true, category, reason });
const NOT_AN_OPTION = 'rule answer is not one of the options';
const squashed = (s) => norm(s).replace(/\s+/g, '');

// The rule value as the field takes it: an option field gets the option pickOption picks, a checkbox Yes or No.
function fieldValue(field, value, category) {
  const opts = optionTexts(field.options);
  if (opts.length) {
    const picked = pickOption(value, opts);
    return picked === null ? unknown(category, NOT_AN_OPTION) : { value: picked, category };
  }
  return { value: String(value), category };
}

function referralOption(opts) {
  const exact = opts.find((o) => squashed(o) === 'employeereferral');
  if (exact) return exact;
  const holding = opts.filter((o) => /\breferral\b/.test(norm(o)));
  return holding.length === 1 ? holding[0] : null;
}

function heardAbout(field, saved, referral) {
  const opts = optionTexts(field.options);
  if (!opts.length) {
    if (referral) return { value: 'Employee Referral', category: 'heard_about' };
    if (saved && REFERRAL_SOURCE.test(norm(saved))) return unknown('heard_about', REFERRAL_SOURCE_REASON);
    return saved ? { value: saved, category: 'heard_about' } : null;
  }
  const viaReferral = referral ? referralOption(opts) : null;
  if (viaReferral) return { value: viaReferral, category: 'heard_about' };
  if (!saved) return referral ? unknown('heard_about', NOT_AN_OPTION) : null;
  const picked = pickOption(saved, opts);
  if (picked !== null && REFERRAL_SOURCE.test(norm(picked))) return unknown('heard_about', REFERRAL_SOURCE_REASON);
  return picked === null ? unknown('heard_about', NOT_AN_OPTION) : { value: picked, category: 'heard_about' };
}

function affirmative(field, category, test) {
  if (isCheckbox(field.type)) return { value: 'Yes', category };
  const opts = optionTexts(field.options);
  if (!opts.length) return unknown(category, NOT_AN_OPTION);
  const hits = opts.filter((o) => test.test(norm(o)) && !/\b(not|decline|don t)\b/.test(norm(o)));
  return hits.length === 1 ? { value: hits[0], category } : unknown(category, NOT_AN_OPTION);
}

/**
 * ruleAnswer(field, rules, { referral, cvNamesCompany, eeo, company }) -> { value, category } when a rule answers,
 * { unknown, category, reason } when the category matches but no honest answer exists, or null. referral is
 * { name } when the user's contacts mark a referred contact at the posting's company, else null. company is the
 * posting's company name; a company-tied question not about it is unknown.
 */
export function ruleAnswer(field = {}, rules = {}, { referral = null, cvNamesCompany = false, eeo = null, company = '' } = {}) {
  const match = ruleCategoryOf(field.label, { type: field.type, eeo, options: field.options, company });
  if (!match) return null;
  const { category, shape } = match;
  if (match.about === 'other') return unknown(category, 'the question names another organization, agency or subject, not this company');
  if (match.about === 'unclear') return unknown(category, 'the question does not say it is about this company');
  const saved = rules?.[category] ?? null;
  const required = Boolean(field.required);
  switch (category) {
    case 'referral':
      if (shape === 'name') {
        if (referral?.name) return { value: referral.name, category };
        return required ? unknown(category, 'no referral on file for this company') : { value: '', category };
      }
      if (referral) return fieldValue(field, 'Yes', category);
      return saved && polarity(norm(saved)) === 'no' ? fieldValue(field, saved, category) : null;
    case 'previously_employed':
      // cv.md naming the company means the honest answer may be yes; only the user answers it then.
      if (cvNamesCompany) return unknown(category, 'cv.md names this company');
      return saved && polarity(norm(saved)) === 'no' ? fieldValue(field, saved, category) : null;
    case 'relatives':
      return saved && polarity(norm(saved)) === 'no' ? fieldValue(field, saved, category) : null;
    case 'heard_about':
      return heardAbout(field, saved, referral);
    case 'privacy_ack': {
      if (!saved) return null;
      if (isCheckbox(field.type)) return { value: 'Yes', category };
      const yes = pickOption('Yes', optionTexts(field.options));
      return yes ? { value: yes, category } : affirmative(field, category, ACKNOWLEDGE);
    }
    case 'demographic_consent':
      return saved ? affirmative(field, category, AFFIRM_CONSENT) : null;
    default:
      return null;
  }
}

// Shared module. Source of truth: career-ops-student-pack lib/shared/form-answers.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Form-side rules of an application, by code with no model call: the length limit a field states, which unknown
// questions are a cover letter, a why-us, another open question or a trap the user answers alone, the dropdown option a
// saved answer picks, the salary answer from the comp settings, answers that disagree with the resume being sent, the
// sites that need an account first, the uploaded resume's file name, and the store of reworded questions waiting for the
// user's one-time confirmation. Pure apart from that store, which readMatches, addMatches and resolveMatch
// keep in answer-matches.json.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const norm = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

// "150 words", "max 500 characters", "500-character limit", "(1000 chars max)". Thousands written "1,000", "1.000" or
// "1 000" are read; a limit of 0 means none was stated.
const NUMBER = String.raw`(\d{1,3}(?:[ .,]\d{3})+|\d+)`;
const WORD_LIMIT = new RegExp(`${NUMBER}[-\\s]*words?\\b`, 'gi');
const CHAR_LIMIT = new RegExp(`${NUMBER}[-\\s]*(?:characters?|chars?)\\b`, 'gi');
// A space-separated thousand ("1 000") counts where a limit starts: the start of the text, after punctuation ("(max.",
// "Limit:", "Essay -"), after "max", "up to" and the like, or when the last group starts with 0 ("Essay 1 000"). After a
// word or a number ("Question 3 150 words", "Answer 2 of 3 500 words") the number before the space belongs to the text,
// so only the last group is the limit.
const LIMIT_START = /(?:^|[^\p{L}\p{N}\s]|\b(?:max|maximum|up to|limit|under|within|at most|no more than))$/iu;
// The same limits worded unit first: "Character limit: 500", "Maximum characters: 1000", "Max. characters 1,500",
// "Word limit: 150", "Word count limit of 250". A limit word (max, maximum, limit) must stand next to the unit, so "in
// your own words: 3 examples" is no limit.
const UNIT_FIRST = (unit) => new RegExp(String.raw`(?:\b(?:max(?:imum)?\.?|limit)\s+(?:number\s+of\s+)?(?:${unit})|\b(?:${unit})(?:\s+count)?\s+(?:limit|max(?:imum)?\.?))\s*(?:[:=-]\s*|of\s+|is\s+)?${NUMBER}(?![\d])`, 'i');
const WORD_LIMIT_FIRST = UNIT_FIRST('words?');
const CHAR_LIMIT_FIRST = UNIT_FIRST('characters?|chars?');
const unitFirstNumber = (re, text) => {
  const m = re.exec(text);
  return m ? num(m[1]) : null;
};
function limitNumber(re, text) {
  re.lastIndex = 0;
  const m = re.exec(text);
  if (!m) return null;
  let digits = m[1];
  const last = digits.split(' ').pop();
  if (/\d \d/.test(digits) && !last.startsWith('0') && !LIMIT_START.test(text.slice(0, m.index).trimEnd())) digits = last;
  return num(digits);
}
const num = (s) => {
  const n = Number(String(s).replace(/[ .,]/g, ''));
  return n > 0 ? n : null;
};

// A page label as it goes into a prompt or a store: whitespace flattened and cut to 300 characters, so a long label
// cannot carry a page of text into the writing call.
export const LABEL_MAX = 300;
export const cleanLabel = (label) => String(label ?? '').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);

/**
 * readLimit(field) -> { words, chars } (null when not stated). The page's maxlength is exact and wins over a smaller
 * hint only when it is smaller, so an answer never runs past what the form accepts.
 */
export function readLimit(field = {}) {
  const text = [field.label, field.hint, field.placeholder].filter(Boolean).join(' ');
  const words = limitNumber(WORD_LIMIT, text) ?? unitFirstNumber(WORD_LIMIT_FIRST, text);
  const max = Number(field.maxlength ?? field.maxLength);
  const stated = limitNumber(CHAR_LIMIT, text) ?? unitFirstNumber(CHAR_LIMIT_FIRST, text);
  const pageMax = Number.isFinite(max) && max > 0 ? max : null;
  const charLimit = stated && pageMax ? Math.min(stated, pageMax) : (stated ?? pageMax);
  return { words, chars: charLimit ?? null };
}

const COVER_Q = /\b(cover letter|letter of (interest|motivation|intent)|motivation(al)? letter)\b/;
const WHY_US_Q = /\bwhy (do you want to|would you like to|are you (interested|applying)|did you apply|this (company|team|role|position)|our (company|team)|us\b|join\b|work (at|for|with)\b)|what (interests|excites|attracts|draws|appeals to) you (about|to|in)|why (are you )?interested in\b|what makes you want to (join|work)\b/;
// Questions whose answer can hurt the user or that only the user can give: past pay, criminal record, leaving or being
// let go, gaps, weaknesses, other offers, protected traits outside the EEO block, and any line aimed at an AI. These are
// flagged and never drafted.
const TRAP_Q = /\b(salary history|current (salary|compensation|pay)|previous (salary|compensation|pay)|last salary|criminal|convicted|conviction|felony|misdemeanor|arrested|why did you leave|reason for leaving|fired|terminated|dismissed|let go|gap in (your )?(employment|resume)|employment gap|weakness(es)?|other offers|interviewing (with|elsewhere)|other companies|rate yourself|on a scale of|date of birth|how old|your age|marital|married|pregnan|religio|political|union member|disciplin|polygraph|drug test|credit check)\b/;
// EEO, demographic, health, accommodation, date-of-birth and export-control (ITAR, EAR, U.S. person) questions: only
// the user answers these. They are never drafted, never offered as a reworded match and never learned as a field map;
// a saved EEO answer reaches only the field a repo's EEO patterns map exactly.
const PROTECTED_Q = /\b(gender|sex|sexual|sexuality|transgender|lgbt\w*|queer|race|racial|ethnic\w*|hispanic|latin[oax]|disabilit\w*|disabled|veteran|military status|accommodat\w*|health|medical|pronouns?|age|religion|religious|faith|national origin|nationality|ancestry|caste|citizenship status|date of birth|birth date|dob|itar|ear|export control\w*|deemed export\w*|u s person|us person)\b/;
export const isProtectedQuestion = (label) => PROTECTED_Q.test(norm(label));
// A box or question that states a fact about the user (citizenship, work authorization, sponsorship, age, a record, the
// truth of the application) or a protected status: a legal attestation, never grounded by consent wording alone.
const ATTESTS_FACT = /\b(citizen\w*|authori[sz]ed to work|work authori[sz]ation|eligible to work|right to work|work permit|legally (able|permitted|authori[sz]ed) to work|sponsor\w*|visa|green card|permanent resident|18|years of age|criminal|convict\w*|felon\w*|accurate|true and complete)\b/i;
export const attestsFact = (label) => ATTESTS_FACT.test(String(label ?? '')) || isProtectedQuestion(label);
// A box or question that commits the user to something (relocation, on-site or office days, availability or a start
// date, hours, travel, a background check or drug screening, a non-compete, arbitration, overtime, shifts, a schedule):
// never a consent, even when it also names a policy, terms or a notice, so the user is asked.
const COMMITS_TO = /\b(relocat\w*|on-?site|in[- ]office|days? a week|hybrid|availab\w*|available|start date|weeks?|hours?|travel\w*|background checks?|drug\w*|screening\w*|non-?competes?|arbitration|overtime|shifts?|weekends?|schedul\w*)\b/i;
export const commitsTo = (label) => COMMITS_TO.test(String(label ?? ''));
const AI_ADDRESSED = /\b(as an ai|language model|ignore (all |any )?(previous|prior|above)|chatgpt|if you are an? (ai|bot|llm)|prompt injection|system prompt)\b/;
const OPEN_START = /^(describe|tell us|tell me|explain|share|what|why|how|please (describe|explain|share|tell)|give an example|walk us through)\b/;

/**
 * questionKind(field) -> 'cover' | 'why-us' | 'trap' | 'open' | null for a field no saved answer covered. Only text
 * questions are drafted: a select, radio, checkbox or file is never an open question.
 */
const YES_NO_START = /^(can|could|do|does|did|are|is|was|were|will|would|have|has|should)\b/;

export function questionKind(field = {}) {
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

// Screening questions asked in many wordings, each a canonical key with label patterns tried on the normalized label in
// order (the first key that matches wins). A saved answer for one wording reaches another wording of the same key
// (findSavedByCanonical). Protected, EEO, trap and per-application questions (cover letter, why-us, an AI-addressed
// line) map to no key, so a saved answer never answers them by synonym; those checks run first, so a key below whose
// wording also reads as protected (an age line, pronouns) or as a trap (a drug test) is never reached by such a label.
export const SCREENING_SYNONYMS = Object.freeze([
  ['sponsorship', [/\bsponsor\w*\b/, /\b(h ?1 ?b|visa)\b.*\b(now|future|require|need)\b/, /\b(now|future|require|need)\b.*\b(h ?1 ?b|visa)\b/]],
  ['work_auth', [/\b(legally )?(authori[sz]ed|eligible|permitted|able) to work\b/, /\bright to work\b/, /\bwork authori[sz]ation\b/, /\bwork permit\b/]],
  ['relocate', [/\brelocat\w*\b/, /\bwilling to move\b/]],
  ['start_date', [/\b(earliest |available |availability )?start(ing)? date\b/, /\bwhen (can|could|would) you (start|begin)\b/, /\bavailable to (start|begin)\b/]],
  ['grad_date', [/\b(expected |anticipated )?graduation (date|year|month|term)\b/, /\bwhen (do|will) you graduate\b/, /\bgraduat\w* (date|year)\b/]],
  ['gpa', [/\bgpa\b/, /\bgrade point average\b/]],
  ['degree', [/\b(highest |current )?(level of )?(degree|education level|level of education)\b/, /\bdegree (type|level|program)\b/]],
  ['major', [/\b(major|field of study|area of study|concentration)\b/]],
  ['school', [/\b(which|what) (school|university|college|institution)\b/, /\b(school|university|college|institution) name\b/, /\bname of (your |the )?(school|university|college|institution)\b/, /^(current )?(school|university|college|institution)$/]],
  ['years_experience', [/\byears of (professional |relevant |work |full time |industry )?experience\b/, /\bhow many years (of (professional |relevant |work |full time |industry )?experience|have you (worked|been working))\b/]],
  ['remote_ok', [/\b(open|willing) to (work(ing)? )?remote\w*\b/, /\bremote (work|position|role)\b/]],
  ['onsite_ok', [/\b(on ?site|in office|in person|hybrid)\b/, /\bcommut\w*\b/]],
  ['travel', [/\btravel\b/]],
  ['age_18', [/\b18 (years|or older|or over)\b/, /\bat least 18\b/, /\bover 18\b/]],
  ['background_check', [/\bbackground (check|screen\w*|investigation)\b/]],
  ['drug_test', [/\bdrug (test|screen\w*)\b/]],
  ['how_heard', [/\bhow did you (hear|learn|find out) about\b/, /\bwhere did you (hear|find|see)\b/]],
  ['previously_employed', [/\b(previously|ever|formerly) (been )?(employed|worked) (by|for|at)\b/, /\bformer (employee|intern)\b/, /\bworked (here|for us) before\b/]],
  ['relatives', [/\brelative\w*\b/, /\bfamily members? (who )?(work|employed)\b/]],
  ['non_compete', [/\bnon ?compet\w*\b/, /\bnon ?solicit\w*\b/, /\brestrictive covenant\w*\b/]],
  ['notice_period', [/\bnotice period\b/, /\bhow much notice\b/]],
  ['desired_location', [/\b(preferred|desired) (work )?(location|office|city)\b/, /\bwhich (location|office)\b/]],
  ['linkedin', [/\blinkedin\b/]],
  ['github', [/\bgithub\b/]],
  ['portfolio', [/\b(portfolio|personal (web)?site|website)\b/]],
  ['phone', [/\b(phone|mobile|cell)( number)?\b/]],
  ['email', [/\be ?mail( address)?\b/]],
  ['pronouns_pref', [/\bpronouns?\b/]],
  ['citizenship_country', [/\bcountry of citizenship\b/, /\bcitizen of which country\b/]],
  ['clearance_held', [/\b(hold|have|possess)\b.*\bclearance\b/, /\b(active|current) (security )?clearance\b/, /\bclearance\b.*\b(held|active|current)\b/]],
  ['clearance_eligible', [/\b(eligible|able|willing)\b.*\b(obtain|get|receive|for)\b.*\bclearance\b/, /\bclearance eligib\w*\b/]],
].map(([key, patterns]) => Object.freeze([key, Object.freeze(patterns)])));

// A years_experience label that names a skill, tool or field ("years of Java experience", "years of experience with
// Python") asks about that skill, not about work in general, so it has no canonical key.
const SKILL_YEARS = /\b(experience|worked|working)\b.*\b(with|in|using|on|as)\b|\byears of (?!(professional |relevant |work |full time |industry )?experience\b)\w+/;

/** canonicalQuestionKey(label) -> the SCREENING_SYNONYMS key of a label, or null (protected, EEO, trap, per-application or unknown). */
export function canonicalQuestionKey(label) {
  const n = norm(label);
  if (!n || AI_ADDRESSED.test(n) || TRAP_Q.test(n) || PROTECTED_Q.test(n) || COVER_Q.test(n) || WHY_US_Q.test(n)) return null;
  const key = SCREENING_SYNONYMS.find(([, patterns]) => patterns.some((re) => re.test(n)))?.[0] ?? null;
  return key === 'years_experience' && SKILL_YEARS.test(n) ? null : key;
}

// Keys whose saved answer is a yes or a no. Any other key holds a fact ("GPA (do not round)"), which has no side.
const YES_NO_TOPICS = new Set(['sponsorship', 'work_auth', 'relocate', 'remote_ok', 'onsite_ok', 'travel', 'age_18', 'background_check', 'drug_test', 'previously_employed', 'relatives', 'non_compete', 'clearance_held', 'clearance_eligible']);
// The words that turn a yes or no question round, or ask about another side of the same topic, by stem.
const TURNS = /^(?:oppos|object(?!iv)|refus|declin|den(?:y|ied|ial|ying)$|revo[ck]|reject|fail|los(?:e|t|ing)$|laps|expir|inactiv|suspend|terminat|withdr|prevent(?!ion)|prohibit|restrict|limit(?:s|ations?)?$|barred$|disqualif|against$|avoid|hesita|relucta|mind$|issues?$|problems?$|concerns?$|difficult|uncomfort|anything$|assist(?!ant)|reimburs|stipend)/;
const NOT_WORD = /^(?:not|no|never|nor|neither|without|cannot|unable|unwilling|ineligible|unauthori[sz]ed|unavailable)$/;
const NEEDS = /\b(?:you|i)(?: (?:now|or|in|the|future|currently|presently|personally|still|also|ever|at|any|time|will|do|would|may|might))* (?:need|require)\b|^(?:needs?|requires?)\b|\b(?:assistance|relocation)(?: (?:is|be))? (?:needed|required)$/;
const PAST = /\b(?:have|had|did|were) you (?:ever|previously|already|recently)\b|\bpreviously\b|\bin the past\b|^ever\b/;
// Agreeing to a check is the plain question; whether the user would pass it, or runs such checks, is another.
const PASSES = /\bpass(?:ing)?\b/;
const CONDUCTS = /\bconduct\b|\bprocess (?:\w+ ){0,2}(?:background|drug)\b/;
const LETS_CONDUCT = /\b(?:authori[sz]e|consent|agree)\b.*\bconduct\b/;
const AGREES = /\b(?:willing|agree|consent|understand|acknowledge|required|requires)\b/;
const checkSides = (words) => [PASSES.test(words) && !AGREES.test(words) && 'pass', CONDUCTS.test(words) && !LETS_CONDUCT.test(words) && 'conduct'];
// What else turns a question of one key: its own words, each with the side it asks about.
const KEY_SIDES = {
  // Needing sponsorship is the plain question; having it, or needing it now and not later, is another.
  sponsorship: (words) => [!/\b(?:need|requir)/.test(words) && /\b(?:have|has|had|hold|possess|been|on|can|could|able|active|current|currently|sponsored)\b/.test(words) && 'have', /\b(?:now|current|currently|presently|today)\b/.test(words) && !/\b(?:future|later|ever|will|time)\b/.test(words) && 'now'],
  // Having the right to work is the plain question; needing it, or being able to get it, is another.
  work_auth: (words) => [/\b(?:need|requir)/.test(words) && 'need', /\b(?:obtain|get|receive|apply|renew)/.test(words) && 'get'],
  // Being 18 now, when applying and when hired are three questions (LATER_AGES).
  age_18: (words, whole) => [(/\b(?:under|below|younger|less)\b/.test(words) || /\bif\b.*\b(?:under|below|younger)\b/.test(whole)) && 'under',
    /\btime of (?:\w+ )?(?:application|applying)\b/.test(words) ? 'apply' : /^(?:will|would)\b|\btime of\b|\byou (?:will|ll) be\b/.test(words) && 'later'],
  relocate: (words) => [/\b(?:expenses?|costs?)\b/.test(words) && 'cost'],
  background_check: (words) => checkSides(words),
  drug_test: (words) => checkSides(words),
};
// A non-compete is itself described by what it prevents, restricts or limits.
const NON_COMPETE_WORDS = /^(?:prevent|prohibit|restrict|limit)/;

// The words of the plain question of each yes or no topic, as sets. A question holding any other word asks something else
// on that topic ("Would a background check show a record?", "Do you have remote work experience?"), so a saved yes or no
// does not answer it. The lists say what is known, not what is refused: a wording they miss is asked, never filled. No
// list holds did, had, was or has, so a question about the past is another one too. Work authorization and sponsorship
// have none: the caller matches those wordings.
const COMMON_WORDS = 'a an the and or of in to at for from by on with as per this that these those our your you we us i is am are do does will would can could be if any please confirm it here which part condition position role job employment employer company opportunity internship need needs needed necessary require requires required requirement hired selected offered';
const WILLING_WORDS = 'willing willingness open able capable comfortable ok okay fine happy ready prepared available free flexible interested consider considering amenable agree consent understand acknowledge authorize authorise authorization authorisation';
const CHECK_WORDS = `${WILLING_WORDS} undergo submit complete completing completion pass passing take participate successful successfully standard pre post prior before after upon contingent offer hire conduct accordance applicable local state federal law laws regulation regulations`;
const CLEARANCE_WORDS = 'have hold possess security clearance clearances level government federal dod doe secret top ts sci public trust';
const PLAIN_WORDS = Object.fromEntries(Object.entries({
  relocate: `${WILLING_WORDS} currently work summer semester term relocate relocating relocation move moving area region metro city state country location office within day days week weeks month months greater`,
  remote_ok: `${WILLING_WORDS} currently work working remote remotely fully full time home anywhere within country state basis setting environment schedule arrangement arrangements positions`,
  onsite_ok: `${WILLING_WORDS} currently work working onsite site office person hybrid commute commuting day days week weeks time times full each every least one two three four five schedule basis model environment setting arrangement location area city daily reliably`,
  travel: `${WILLING_WORDS} currently work travel traveling travelling time percent percentage up domestic domestically international internationally occasional occasionally frequent frequently regularly overnight`,
  age_18: '18 year years old older over above least currently legally',
  background_check: `${CHECK_WORDS} background check checks screen screening investigation`,
  drug_test: `${CHECK_WORDS} drug test tests testing screen screening`,
  previously_employed: 'have were ever previously formerly been employed worked employee former intern before',
  relatives: 'have relative relatives family member members immediate who work works working employed employee employees currently',
  non_compete: 'have subject bound under party such place currently non compete competes competition noncompete noncompetes solicit solicitation nonsolicit nonsolicitation restrictive covenant covenants agreement agreements other similar contract contractual obligation obligations provision provisions clause clauses confidentiality disclosure nda may might impact affect interfere conflict ability perform performing duties responsibilities work working join joining accept accepting employed former previous prior current another',
  clearance_held: `${CLEARANCE_WORDS} active current currently valid`,
  clearance_eligible: `${CLEARANCE_WORDS} ${WILLING_WORDS} eligible eligibility obtain obtaining get receive maintain`,
}).map(([key, words]) => [key, new Set(`${COMMON_WORDS} ${words}`.split(' '))]));
// Set phrases that say when, where or why and change nothing in the plain question of a topic. They are whole phrases,
// since their words alone ("process", "start", "time") also make other questions.
const CHECK_PHRASES = /\bas (?:a )?part of (?:the|our|your|this) (?:hiring|application|recruiting|recruitment|onboarding) process\b|\b(?:upon|on|after) (?:receiving|accepting|receipt of|acceptance of) (?:an|the|your|our) (?:job )?offer\b/g;
const OFFICES = /\b(?:to|in|at|from) (?:one|any) of our offices\b/g;
const PLAIN_PHRASES = {
  background_check: CHECK_PHRASES,
  drug_test: CHECK_PHRASES,
  age_18: /\b(?:at|by) the time of (?:your |the )?(?:application|applying|hire|hiring|employment)\b/g,
  relocate: new RegExp(`${OFFICES.source}|\\bfor the duration of (?:the|this|your) (?:internship|position|role|job|program|employment)\\b|\\b(?:prior to|before|by) (?:your|the) start date\\b`, 'g'),
  onsite_ok: OFFICES,
};
// Topics whose plain question is whether the user would: "Do you work on-site?" asks what is so today instead.
const WILLING_KEYS = new Set(['relocate', 'remote_ok', 'onsite_ok', 'travel', 'background_check', 'drug_test']);
// Topics where a name is only the company that asks ("a non-compete that would keep you from joining Example Robotics").
const NAMELESS_KEYS = new Set(['background_check', 'drug_test', 'non_compete']);
const ASKS_FACT = /^(?:do|does|are|is)\b/;
// "Will you be required to relocate?" and "Will you be relocating?" ask what the job or the user's plan is, not what the
// user would do.
const WILL_HAPPEN = /\bbe (?:relocating|moving)\b|\bbe required to\b|\brequires? you to\b|\brequires? (?:\w+ ){0,3}(?:relocat|travel)\w*\b/;
// "... if the role requires relocation" is only the condition of the question before it.
const JOB_CONDITION = / if (?:the|this|your) (?:role|position|job) requires? .*$/;
// A question about the job itself ("Would this position be open to remote work?") asks no willingness, whatever its words.
const ABOUT_JOB = /^(?:will|would|can|could|may|might|does|do|is|are) (?:this|that|these|the|our|your)(?: \w+){0,3} (?:position|role|job|internship|opportunity|employer|company)s?\b/;
const SAYS_WILLING = new RegExp(`\\b(?:un)?(?:${WILLING_WORDS.replace(/ /g, '|')})\\b`);
const ASKS_WILLING = /\b(?:can|could|will|would)\b/;
// "Would a hybrid schedule work for you?" asks the user; "Will travel be required?" does not.
const SUITS_USER = /\bworks? for you\b/;
const OTHER_SUBJECT = /^(?:can|could|will|would) (?!you\b|i\b)/;
const asksFact = (words) => !SUITS_USER.test(words) && (ABOUT_JOB.test(words)
  || (!SAYS_WILLING.test(words) && ((ASKS_FACT.test(words) && !ASKS_WILLING.test(words)) || (/^(?:can|could|will|would)\b/.test(words) && (WILL_HAPPEN.test(words.replace(JOB_CONDITION, '')) || OTHER_SUBJECT.test(words))))));

const PLACE_ALIASES = [
  [/\b(united states( of america)?|u s a|u s|usa|america)\b/g, ' us '],
  [/\b(united kingdom|great britain|britain|u k)\b/g, ' uk '],
  [/\b(european union|e u)\b/g, ' eu '],
  [/\b(new york city|new york|nyc)\b/g, ' nyc '],
  [/\b(san francisco|sf bay area|bay area|sf)\b/g, ' sf '],
];

// A part of a label without the places and companies it names and without its numbers: a run of capitalised words counts
// as a name only where one stands ("to Austin, TX", "at Example Robotics"), so "a background check and an MVR" keeps its
// second check. A part with no plain lower-case word is in title case or capitals, where a capital says nothing.
const NAME = String.raw`\p{Lu}[\p{L}\p{N}'\u2019&-]*`;
const NAMES = new RegExp(String.raw`(?<=\b(?:in|to|at|for|from|by|near|within|our|the|greater|join|joining|authori[sz]e) )${NAME}(?:(?:,? (?:and |or |of )?|, ?|/)${NAME})*`, 'gu');
const withoutNames = (part) => (/\byou\b|\b\p{Ll}{5,}/u.test(part) ? part.replace(NAMES, ' ') : part).replace(/\b\d+\b/g, ' ');

// The parts of a label that ask, each { part, words } with words normalized: the sentences that ask, else the whole label.
// A part that takes text ("Which ...", "Describe ...") is left out. named drops names and numbers from words.
function askingParts(label, { named = false } = {}) {
  const wordsOf = (part) => norm(named ? withoutNames(part) : part);
  const text = String(label ?? '').replace(/\b(\p{L})\./gu, '$1').replace(/n['\u2019]t\b/gi, ' not').replace(/\byes\W+(?:or\W+)?no\b|\bwhether or not\b/gi, ' ');
  const parts = (text.match(/[^.?!;()\n]+\??/g) ?? []).map((part) => ({ part, words: wordsOf(part.replace(/^.*,\s*(?=(?:can|could|do|does|did|are|is|will|would|have|has) (?:you|this|it)\b)/i, '')) }));
  const asking = parts.filter(({ part, words }) => words && !/^(?:if|when)\b/.test(words) && (part.endsWith('?') || YES_NO_START.test(words)));
  return (asking.length ? asking : [{ part: text, words: wordsOf(text) }])
    .filter(({ words }) => !/^(?:(?:in|from|to|at|for) )?(?:what|which|when|where|who|why|how|(?:please )?(?:describe|explain|list|share|tell))\b/.test(words))
    .map(({ part, words }) => ({ part, words: words.replace(/ if you .*$/, '') }));
}

/**
 * questionStance(label, key) -> the side a yes or no question of a canonical key takes, as sorted words ('' for the
 * plain question, and for a key that holds a fact): its negations and turning words, whether it asks what the user
 * needs, whether it asks about the past, and whether it asks what is so today where the topic asks what the user would
 * do. The same Yes means the opposite on "Are you willing to relocate?" and "Are you unwilling to relocate?", so a yes or
 * no crosses to another wording only when both have the same stance and the same otherWords. Only the sentences that ask
 * are read ("We offer no relocation assistance. Are you willing to relocate?" is plain), else the whole label; a question
 * that takes text has none.
 */
export function questionStance(label, key) {
  if (!YES_NO_TOPICS.has(key)) return '';
  const sides = [];
  for (const { part, words } of askingParts(label)) {
    const own = [];
    for (const w of words.split(' ')) if (NOT_WORD.test(w)) own.push('not'); else if (TURNS.test(w) && !(key === 'non_compete' && NON_COMPETE_WORDS.test(w))) own.push(w.slice(0, 3));
    if (key !== 'sponsorship' && key !== 'work_auth' && NEEDS.test(words)) own.push('need');
    if (/\bfree (?:from|of)\b/.test(words)) own.push('free');
    if (key !== 'previously_employed' && PAST.test(words)) own.push('past');
    own.push(...(KEY_SIDES[key]?.(words, norm(part)) ?? []).filter(Boolean));
    if (!own.length && WILLING_KEYS.has(key) && asksFact(words)) own.push('fact');
    sides.push(...own);
  }
  return sides.sort().join(' ');
}

/**
 * otherWords(label, key, { named }) -> the words of a yes or no question that the plain question of its key does not use
 * (PLAIN_WORDS), sorted, as an array; [] for a key with no such list. Words questionStance reads are left to it. named
 * skips names and numbers, for an answer saved under a key, which speaks for any place, company or share of the time;
 * a NAMELESS_KEYS topic always skips them.
 */
export function otherWords(label, key, { named = false } = {}) {
  const plain = PLAIN_WORDS[key];
  if (!plain) return [];
  const turning = (w) => NOT_WORD.test(w) || TURNS.test(w) || (key === 'non_compete' && NON_COMPETE_WORDS.test(w));
  const phrase = PLAIN_PHRASES[key] ?? /(?!)/g;
  const words = askingParts(label, { named: named || NAMELESS_KEYS.has(key) }).flatMap((p) => PLACE_ALIASES.reduce((n, [re, to]) => n.replace(re, to), ` ${p.words.replace(phrase, ' ')} `).split(' '));
  // The "s" of "this job's location" stands alone once the label is normalized.
  return [...new Set(words.filter((w) => w && w !== 's' && !plain.has(w) && !turning(w)))].sort();
}

// Keys whose answer is a fact about one company ("Have you worked for Initech?", "Do you have relatives at Acme?"): a
// saved answer never reaches another wording of them, and leftovers holding them are never merged across items.
export const COMPANY_SPECIFIC_KEYS = Object.freeze(['previously_employed', 'relatives']);
// Keys whose answer depends on the country or place the label names (work authorization in the US is not in the UK; a
// commute to one city is not to another; a clearance level): a saved answer reaches another wording only when both
// labels name the same places (placeWords).
const PLACE_KEYS = new Set(['work_auth', 'relocate', 'onsite_ok', 'remote_ok', 'clearance_held', 'clearance_eligible', 'sponsorship', 'travel']);
// The words of a label that are not question wording: what is left names a place, a country, a level or a negation. Two labels of a
// PLACE_KEYS key are the same question only when these sets are equal.
const QUESTION_WORDS = new Set(('a an the and or of in to at for from near within on with by this that these those our your you we us are is was were '
  + 'be been being do does did can could will would should have has had any if please currently current now future ever '
  + 'legally lawfully authorized authorised eligible permitted able allowed right work working employment employer job position role '
  + 'company office location locations site onsite on site in office person hybrid remote remotely commute commuting relocate relocation '
  + 'relocating move moving willing open travel traveling travelling percent percentage how much many what which where when '
  + 'require requires required need needs needed sponsorship sponsor sponsored visa status hold held possess active obtain get receive '
  + 'security clearance clearances prefer preferred desired city it there here day days week weeks basis per time willingness').split(/\s+/));
const placeWords = (label) => {
  let n = ` ${norm(label)} `;
  for (const [re, to] of PLACE_ALIASES) n = n.replace(re, to);
  // A "yes or no" hint is no part of the question; any other "not" or "no" turns it round, so it stays as a word.
  n = n.replace(/\byes (or )?no\b/g, ' ').replace(/\byes\b/g, ' ');
  // "us" is a pronoun in "work for us" and the country in "in the US": only a country after a preposition stays.
  n = n.replace(/\b(for|with|join|contact|tell|about) us\b/g, ' ');
  const words = n.split(' ').filter((w) => w && (w === 'us' || !QUESTION_WORDS.has(w)));
  return [...new Set(words)].sort().join(' ');
};
// What two wordings of one canonical key must share for one answer to reach both: the stance, the words the plain question
// does not use, and the places of a place key.
const askOf = (label, key) => `${PLACE_KEYS.has(key) ? placeWords(label) : ''}|${questionStance(label, key)}|${otherWords(label, key).join(' ')}`;
// The stances of a later age question that a Yes to an earlier one answers too: 18 now is 18 when hired. A No does not,
// and no later answer says anything about now.
const LATER_AGES = { '': ['apply', 'later'], apply: ['later'] };
export const ageCovers = (savedStance, stance, key, value) => key === 'age_18' && /^(?:yes|y|true)$/.test(norm(value)) && Boolean(LATER_AGES[savedStance]?.includes(stance));
const answersAge = (saved, label, key, value) => ageCovers(questionStance(saved, key), questionStance(label, key), key, value) && otherWords(saved, key).join(' ') === otherWords(label, key).join(' ');
const isYesNoQuestion = (label) => YES_NO_START.test(norm(label));
const YES_NO_VALUE = /^(yes|no|y|n|true|false)$/;
const isYesNoValue = (value) => typeof value === 'boolean' || YES_NO_VALUE.test(norm(value));
// A field that takes only yes or no: a checkbox, or a choice whose options are all yes or no (a decline option aside).
const isYesNoField = (field) => {
  const type = String(field?.type ?? '').toLowerCase();
  if (type === 'checkbox') return true;
  const options = Array.isArray(field?.options) ? field.options.map(norm).filter(Boolean) : [];
  const real = options.filter((o) => !/\b(prefer not|decline|select|choose)\b/.test(o));
  return real.length > 0 && real.every((o) => YES_NO_VALUE.test(o));
};

/**
 * savedKeyFits(key, label, savedQuestion?) -> true only when the label's canonical key is key, or the label is the key's
 * exact saved question (same normalized text). A saved:<key> source for a field asking something else is refused, and
 * so is a question turned round (questionStance) or about something else on the topic (otherWords), a company-specific
 * key, or a place key whose saved question names other places, asked in another wording. It sees no value, so a question
 * about being 18 at a later day passes here and checkSessionAnswer takes only a Yes for it (ageCovers).
 */
export function savedKeyFits(key, label, savedQuestion = null) {
  if (!key) return false;
  if (savedQuestion && norm(savedQuestion) === norm(label)) return true;
  if (canonicalQuestionKey(label) !== key) return false;
  const stance = questionStance(label, key);
  if (!savedQuestion) return (stance === '' || ageCovers('', stance, key, 'Yes')) && !otherWords(label, key, { named: true }).length;
  return !COMPANY_SPECIFIC_KEYS.includes(key) && (askOf(savedQuestion, key) === askOf(label, key) || answersAge(savedQuestion, label, key, 'Yes'));
}

/**
 * findSavedByCanonical(savedQuestions, label, field?) -> { question, value } or null. For use only after an exact
 * normalized-text lookup missed: the saved entry whose question has the label's canonical key and asks the same kind
 * of question (yes/no or not). null when the label has no canonical key or a company-specific one, no saved question
 * fits, or two saved questions of that key and kind hold different values. The saved question must take the same side
 * (questionStance; a Yes to being 18 now also answers a later day) and ask the same thing (otherWords), and for a place key (work authorization, relocation, commute, clearance) name the same places. field ({ type, options }, optional) is the form field: a yes/no
 * field (a checkbox, or yes/no options) takes only a yes or no value. savedQuestions is [{ question, value }] or a
 * Map/object question -> value; storage stays keyed by question text.
 */
export function findSavedByCanonical(savedQuestions, label, field = null) {
  const key = canonicalQuestionKey(label);
  if (!key || COMPANY_SPECIFIC_KEYS.includes(key)) return null;
  const entries = savedQuestions instanceof Map ? [...savedQuestions].map(([question, value]) => ({ question, value }))
    : Array.isArray(savedQuestions) ? savedQuestions
    : Object.entries(savedQuestions ?? {}).map(([question, value]) => ({ question, value }));
  const yesNo = isYesNoQuestion(label);
  const ask = askOf(label, key);
  const same = entries.filter((e) => canonicalQuestionKey(e?.question) === key && isYesNoQuestion(e.question) === yesNo);
  // Saved answers of this key that disagree leave the question open, whichever places they name.
  if (new Set(same.map((e) => JSON.stringify(e.value))).size !== 1) return null;
  // A yes or no to a fact ("Is your GPA 3.0 or higher?") holds for that very threshold, window or field only.
  const isFact = (value) => !YES_NO_TOPICS.has(key) && (isYesNoValue(value) || (yesNo && ['yes', 'no'].includes(polarity(norm(value)))));
  const hits = same.filter((e) => (askOf(e.question, key) === ask || answersAge(e.question, label, key, e.value)) && (!isFact(e.value) || factWords(e.question) === factWords(label)));
  if (!hits.length) return null;
  if (field && isYesNoField(field) && !isYesNoValue(hits[0].value)) return null;
  return { question: hits[0].question, value: hits[0].value };
}

const THRESHOLD = /\d\s*\+|\d.*\b(?:or|and) (?:higher|above|more|greater|better|over|up|lower|below|less|under)\b|\b(?:at least|at most|no less than|minimum|between|over|above|under|below)\b.*\d|\d.*\bminimum\b|[<>\u2264\u2265]\s*=?\s*\d|\b20\d\d\b.*\b20\d\d\b/i;
// What a question about a fact asks: its words, and its numbers, months and terms in their order, so "December 2026 to May
// 2027" is not "May 2026 to December 2027".
const IN_ORDER = /\b(?:\d+|(?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)|january|february|march|april|may|june|july|august|september|october|november|december|spring|summer|fall|autumn|winter)\b/g;
const factWords = (label) => `${placeWords(label)} ${(norm(label).match(IN_ORDER) ?? []).join(' ')}`;
// The batch-level group of a session leftover row: its canonical screening key, else its normalized label. null for a
// question that is answered per application (protected, trap, a handling category, why-us or open, or an answer not
// saved as stable), so it is never merged across items.
export function groupKeyOf(row) {
  if (!row?.label || row.flag || row.handling || !['saved', 'save-rule-change'].includes(row.offer)) return null;
  if (['why-us', 'open', 'cover', 'trap'].includes(questionKind({ label: row.label, type: row.kind }))) return null;
  const key = canonicalQuestionKey(row.label);
  if (COMPANY_SPECIFIC_KEYS.includes(key)) return null;
  // One answer never covers two countries or cities, nor a question and the same one turned round.
  // A yes or no question about a fact, or one that names a threshold, stands for its own words only ("GPA 3.0 or higher").
  const fact = key && !YES_NO_TOPICS.has(key) && (isYesNoQuestion(row.label) || THRESHOLD.test(row.label)) ? factWords(row.label) : '';
  return key ? `${key}:${askOf(row.label, key)}${fact}` : `label:${cleanLabel(row.label).toLowerCase()}`;
}

/**
 * mergeLeftovers(out) -> { groups: [{ key, label, kind, items: [n], options }], perItem: [{ item, company, role, rows, cover }] }.
 * out is each item's session leftovers ({ item, company, role, rows, cover }); rows sharing a groupKeyOf key become one
 * batch-level question, the rest stay with their item.
 */
export function mergeLeftovers(out) {
  const groups = new Map();
  const perItem = [];
  for (const it of out) {
    const own = [];
    for (const r of it.rows) {
      const key = groupKeyOf(r);
      if (!key) {
        own.push(r);
        continue;
      }
      // A place key groups by key and places (groupKeyOf) and shows the canonical key alone.
      const g = groups.get(key) ?? { key: key.startsWith('label:') ? key : key.split(':')[0], label: r.label, kind: r.kind, options: r.options, items: [] };
      if (!g.items.includes(it.item)) g.items.push(it.item);
      groups.set(key, g);
    }
    if (own.length || it.cover) perItem.push({ item: it.item, company: it.company, role: it.role, rows: own, cover: it.cover });
  }
  return { groups: [...groups.values()], perItem };
}

const SCREENING_KEYS = new Set(SCREENING_SYNONYMS.map(([k]) => k));

/**
 * savedKeyRefusal(label, src, asker) -> why a saved:<key> session source does not fit the field (savedKeyFits), or null.
 * src is the parsed source ({ kind, key }, session-answer parseSource); a profile:<path> source counts when it names a
 * saved question (...questions.<text>), which is the same answer. A canonical key, or a saved question with one, must have the field label's canonical key or be that exact question. asker names who the session asks instead (each
 * repo passes its own wording).
 */
export function savedKeyRefusal(label, src, asker = 'the user') {
  if (!['saved', 'profile'].includes(src?.kind) || !label) return null;
  const question = /(?:^|\.)questions\.(.+)$/s.exec(src.key)?.[1] ?? null;
  if (src.kind === 'profile' && !question) return null;
  const key = question ? canonicalQuestionKey(question) : SCREENING_KEYS.has(src.key) ? src.key : null;
  if (!key || savedKeyFits(key, label, question)) return null;
  return `the saved answer ${src.key} answers a ${key} question, not ${JSON.stringify(cleanLabel(label))}; ask ${asker} or use the saved answer for this question`;
}

// A disability question about accommodation or doing the job's essential functions is not the EEO self-identification
// question, so it must never take the saved EEO disability answer.
// A criminal-history question ("Are you a registered sex offender?") names sex but is no EEO gender question, so it must
// never take the saved gender answer either.
const NOT_EEO = /\b(accommodat\w*|essential functions?|with or without|perform the (duties|job|functions)|offen[cs]e\w*|offender\w*|criminal|crimes?|convict\w*|felon\w*|misdemeanou?r\w*)\b/;

/**
 * eeoKey(label, patterns) -> the EEO key of a label, or null. patterns are each repo's [key, RegExp] list, tried in
 * order on the normalized label; an accommodation question matches none of them.
 */
export function eeoKey(label, patterns, { type } = {}) {
  const text = norm(label);
  if (!text || NOT_EEO.test(text)) return null;
  const key = patterns.find(([, re]) => re.test(text))?.[0] ?? null;
  // A typed text box takes an EEO key only when its label is the trait itself ("Gender", "What is your gender
  // identity?"); an essay prompt that names a trait ("a project where you addressed gender bias") gets none, so the
  // saved EEO value never lands in an essay box and the protected-question trap asks the user instead.
  if (key && TEXT_TYPE.test(String(type ?? '')) && !bareTraitLabel(text)) return null;
  return key;
}

const TEXT_TYPE = /^(text|textarea|search|)$/i;
const ESSAY_WORDS = /\b(project|example|experience|bias|situation|challenge|tell|explain|discuss|essay|address\w*|issue|topic|perspective|diversity|inclusion|equity|why|contribut\w*|work\w*|team|research|research\w*|time when|time you|story|help\w*|support\w*|advocat\w*)\b/;
const bareTraitLabel = (text) => !ESSAY_WORDS.test(text) && text.split(/\s+/).filter(Boolean).length <= 10;

// The meaning of a saved value or an option: a decline, a no (a negated "I am not", "I do not", "I will not" included),
// a yes, or none. A decline is read first, so "I do not want to answer" never reads as no.
const DECLINE = /\b(decline|declined|prefer not|do not wish|don t wish|do not want to (answer|say|disclose|self identify|identify)|don t want to (answer|say|disclose)|rather not|choose not to|not to (answer|say|disclose|identify)|not (specified|disclosed)|no answer)\b/;
const NO = /^(no|n|false|not|none|never)\b|^i (am|m|do|will|have|ve) not\b|^i (don|won|haven|wasn|didn) t\b|^(do|will|am|have) not\b/;
const YES = /^(yes|y|true)\b|^i (am|m|do|will|have|ve)\b(?! not\b)/;
const UNSURE = /\b(not sure|unsure|don t know|do not know|not certain|uncertain|no idea)\b/;
const polarity = (text) => (DECLINE.test(text) ? 'decline' : UNSURE.test(text) ? 'unsure' : NO.test(text) ? 'no' : YES.test(text) ? 'yes' : null);

// Whether a text and a longer one name the same thing, so one may stand for the other: the longer one adds only "the",
// "degree", a possessive "s", "diploma" after "high school", the name's own code ("Texas (TX)", "Bachelor of Science (B.S.)",
// "United States (+1)") or is a choice that lists the text in brackets ("Job
// board (LinkedIn, Indeed)"); a code stands for its name too. Any other word may make it another answer ("Non-citizen", "Example State University North").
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

/**
 * pickOption(value, options, { strict }) -> the option text a saved value selects, or null when none fits, so the field
 * is asked instead of filled wrong. Exact match first, then the meaning (decline, no or yes) when exactly one option
 * carries it, then, unless strict, the one option that contains the value (or the value contains it) and names the same
 * thing (saysSame). strict is for EEO answers: no containment guess. A placeholder option ("Select...", "Please choose") is never
 * picked.
 */
export function pickOption(value, options = [], { strict = false } = {}) {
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

// Words an option adds to a yes or no that make it a different answer ("Yes, but I will require sponsorship").
const QUALIFIER = /\b(but|however|except|unless|if|only|pending|until|once|after|conditional\w*|subject|provided|future|later|requir\w*|need\w*|sponsor\w*|visa|with|opt|cpt|f ?1|h ?1b|ead|at this time)\b/;
// Words that negate what follows them in a clause ("without the need for visa sponsorship"); n't is read as not first.
const NEGATION = /^(without|not|no|never|nor)$/;

// The words a question asks about: every word of it, less any word that follows a negation in its clause. "Without the
// need for visa sponsorship" rules sponsorship out, so an option that adds "need" or "sponsorship" adds a condition.
const askedWords = (question) => {
  const asked = new Set();
  const negated = new Set();
  for (const clause of String(question ?? '').toLowerCase().replace(/n['\u2019]t\b/g, ' not').split(/[,.;:?!()]/)) {
    let neg = false;
    for (const w of norm(clause).split(' ')) {
      if (NEGATION.test(w)) neg = true;
      else (neg ? negated : asked).add(w);
    }
  }
  return [...asked].filter((w) => !negated.has(w));
};

/**
 * comboPickFits(value, picked, question) -> true when the option picked on a combobox read with no options is the saved
 * value: the same text after normalizing, or the option pickOption takes for it (a decline, a clear yes or no) with no
 * added word that qualifies it. "Yes, but I will require sponsorship" carries the yes of a saved "Yes" and a condition
 * the saved answer never gave, so it does not fit. A word the question itself asks about ("Will you require
 * sponsorship?" -> "Yes, I will require sponsorship") restates it and adds no condition, unless the question negates it
 * ("...without the need for visa sponsorship?" -> "Yes, I will need visa sponsorship" adds one).
 */
export function comboPickFits(value, picked, question = '') {
  const want = norm(value);
  const got = norm(picked);
  if (!want || !got) return false;
  if (got === want) return true;
  if (pickOption(value, [picked], { strict: true }) === null) return false;
  const own = new Set([...want.split(' '), ...askedWords(question)]);
  return !QUALIFIER.test(got.split(' ').filter((w) => !own.has(w)).join(' '));
}

// The authorization questions a dropdown often asks as a long yes or no ("Yes, I am authorized to work in the US").
export const YES_NO_KEYS = Object.freeze(['work_authorization', 'requires_sponsorship']);
// An answer's plain yes or no ('yes', 'no'), or null for any other text.
export const plainYesNo = (answer) => (['yes', 'no'].includes(norm(answer)) ? norm(answer) : null);
// The first word of an option's text, lower case with punctuation dropped ("Yes, I am authorized" -> "yes").
export const firstWordOf = (text) => norm(text).split(' ')[0] ?? '';

/**
 * yesNoOption(answer, options) -> the one option whose first word is the answer's plain Yes or No ("Yes, I am authorized
 * to work in the United States" for Yes), or null when the answer is not a plain yes or no, or when no option, or more
 * than one, starts with it ("Yes, and I do not need sponsorship" beside "Yes, but I will need sponsorship" picks none).
 */
export function yesNoOption(answer, options = []) {
  const want = plainYesNo(answer);
  if (!want) return null;
  const real = options.map((o) => String(typeof o === 'object' && o ? (o.text ?? o.label ?? o.value ?? '') : o).trim()).filter(Boolean);
  const hits = real.filter((o) => firstWordOf(o) === want);
  return hits.length === 1 ? hits[0] : null;
}

// A dollar amount with an optional k: "$150K" -> 150000, "95,000" -> 95000, "40/hr" stays 40. A range with the k only
// on its high end ("$150-200K") is thousands at both ends, so a low end under 1,000 takes the k too.
const amount = (s) => {
  const m = /\$?\s*(\d[\d,.]*)\s*(k)?(?:\s*(?:-|\u2013|\u2014|to)\s*\$?\s*\d[\d,.]*\s*(k)\b)?/i.exec(String(s ?? ''));
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  return m[2] || (m[3] && n < 1000) ? n * 1000 : n;
};
// The high end of a range target ("$110K-$130K" -> 130000, "$85K-100K" -> 100000), or null for a one-figure target.
const amountHigh = (s) => {
  const m = /\$?\s*(\d[\d,.]*)\s*(k)?\s*(?:-|\u2013|\u2014|to)\s*\$?\s*(\d[\d,.]*)\s*(k)?/i.exec(String(s ?? ''));
  if (!m) return null;
  const n = Number(m[3].replace(/,/g, ''));
  return m[4] || (m[2] && n < 1000) ? n * 1000 : n;
};

/**
 * salaryAnswer(comp, field, { intern, posted }) -> the salary expectation answer from the comp settings, or null when none is
 * set. comp is { target_range?, minimum?, target?, currency? }. A number field gets the low end of the target (or the
 * minimum), a dropdown the option that holds it, any other field the target range as written. A target with one part
 * per track ("$45/hr (internship); $130K base (new grad)") answers with the part for the job's track (intern true or
 * false); with the track unknown, or no part naming it, it is asked rather than filled with both figures.
 */
const HOURLY = /\b(hour|hourly|hr|per hour|an hour)\b/;
// Annual words plus "salary": answer-rules.mjs copies it, so a saved hourly handling answer never fills a salary
// question. salaryAnswer reads it for number fields and option lists, which carry no unit, and LABEL_YEAR for text.
const ANNUAL = /\b(annual|annually|year|yearly|per year|yr|salary)\b/;
// The unit words that make a salary question name its unit ("salary" alone does not).
const LABEL_YEAR = /\b(annual|annually|year|yearly|per year|yr)\b/;
const LABEL_MONTH = /\b(month|monthly|per month)\b/;
const UNIT_SUFFIX = { hour: '/hr', month: '/month', year: '' };
const INTERN_PART = /\b(intern(ship)?s?|co-?op|hourly|per hour)\b|\/\s*h(ou)?r\b/i;
const FULLTIME_PART = /\b(new[\s-]?grad(uate)?|full[\s-]?time|base|salary|annual|per year)\b|\/\s*(yr|year)\b/i;
// The part of a per-track target ("a; b", or split by | or a newline) for the job's track, the whole target when it has one part, or null.
function trackPart(range, intern) {
  const parts = range.split(/[;|\n]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return range;
  if (intern === undefined || intern === null) return null;
  const want = parts.filter((p) => (intern ? INTERN_PART.test(p) && !FULLTIME_PART.test(p) : FULLTIME_PART.test(p) && !INTERN_PART.test(p)));
  return want.length === 1 ? want[0] : null;
}

// The pay range a posting states ("Base pay: $120,000 - $150,000", "$45/hr to $55/hr", "$6,500 - $9,500 per month"):
// { min, max, unit, hourly }, or null. unit is 'hour', 'month' or 'year'; hourly is unit === 'hour'. The low end carries
// a $ and the high end may ("$44-58/hr"); a range followed by million/billion/M/B, "employees" or "years", or sitting
// next to bonus, stipend, allowance, reimbursement, benefit, relocation, funding or perk words, is not the base pay. "Next to"
// means the range's own words: the clause before it back to a joining word (plus, and, with, as well as, in addition
// to, "+") and the words after it up to the next one, so "$90,000 - $110,000 plus equity" stays base pay and "a
// signing bonus of $5,000 - $10,000" does not. A comma or a parenthesis does not end the range's own words, since a
// label is often set off that way ("Annual bonus, $10,000 - $20,000", "Sign-on bonus (paid after 90 days): $10,000 -
// $20,000", "$15,000 - $25,000 (relocation allowance)", "$15,000 - $25,000, paid as a signing bonus"): a bonus figure
// read as base pay would become the salary answer. After the range, an exclusion (excluding, not including, exclusive
// of) also ends its own words, and a note that the role is bonus or equity eligible is no label: "Salary range: $90,000 -
// $110,000 (excluding bonus and equity)" and "Base salary: $90,000 - $110,000, bonus eligible" are base pay. A range a pay
// word labels ("Salary range:", "Base salary:") stays base pay when a note set off by a comma or parenthesis follows it:
// "$90,000 - $110,000, bonus-eligible", ", eligible for an annual bonus", "(bonus not included)", "(relocation
// assistance available)". A bonus word right after the range is its label even then ("Pay: $10,000 - $20,000 sign-on
// bonus"), and a bonus, stipend or relocation label before the range always disqualifies it.
// Of the ranges left, one near a pay word (salary, base, pay, compensation, wage, rate, hourly, per hour, per year) wins. A
// monthly range is read only where the text says month (/mo, /month, per month, a month, monthly) and starts at $1,000;
// otherwise an hourly range is 1-500, an annual one 10,000 and up, so neither unit is read from size alone
// where the text says otherwise.
const PAY_RANGE = /\$\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?\b(?:\s*(?:\/\s*(?:hr|hour|mo|month)|per hour|an hour|per month|a month))?\s*(?:-|\u2013|\u2014|to)\s*\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/gi;
const NOT_BASE_AFTER = /^\s*(?:m\b|mm\b|b\b|million|billion|employees|people|users|customers|\+?\s*(?:years?|yrs?)\b)/i;
// A monthly range starting under $1,000 is an allowance (internet, phone, commuter), not base pay.
const MONTHLY_PAY_FLOOR = 1000;
const SAYS_MONTHLY = /\/\s*mo(?:nth)?\b|\b(?:per|a) month\b|\bmonthly\b/i;
// Perks and extra pay are not base pay either: a home office or learning budget, housing support or a subsidy, tuition
// assistance, commission and overtime. "budget" counts only as a perk's budget ("home office budget", "budget for
// learning"): a salary or hiring budget ("The salary budget for this position is", "Budget:") is the base pay itself
// (QR1B-3). "housing" also starts job titles ("Housing Coordinator"), so a bare "housing" does not count. Overtime names
// a range only before it ("Overtime pay: $60 - $70 per hour"); after a range it is a note ("(overtime pay applies)"), so
// NOT_BASE_WORDS, read after the range, leaves it out. Other extra pay is never base pay either: on-call pay, a shift
// differential, a retention award, an incentive, and OTE (on-target earnings, base plus commission), so "OTE of $150,000 -
// $180,000. Base salary $75,000 - $90,000." is answered from the base range (r8 AP-1). The words need their pay noun,
// since "On-call Technician", "Data Retention Specialist" and "Incentive Analyst" are job titles a base range follows.
const EXTRA_PAY = String.raw`on[\s-]?call (?:pay|rates?|premiums?|stipends?|compensation)|(?:shift|night|weekend|evening) differentials?|differential pay|retention (?:awards?|bonus(?:es)?|pay|payments?|incentives?|grants?)|(?:year[\s-]end|annual|quarterly|performance|sales|long[\s-]term|short[\s-]term|cash) incentives?|incentive (?:pay|awards?|payments?|bonus(?:es)?)|ote|on[\s-]?target earnings`;
const PERK_BUDGET = String.raw`(?:home[\s-]?office|office|remote work|wfh|equipment|hardware|tech|learning|education|training|development|wellness|wellbeing|well-being|travel|books?|conference) budget|budget (?:for|towards?) (?:a |your )?(?:home[\s-]?office|office|equipment|hardware|learning|education|training|development|wellness|travel|books?|conferences?)`;
const NOT_BASE_WORDS = String.raw`bonus|signing|sign-on|stipend|allowance|reimbursement|benefit|commuter|relocation|funding|raised|revenue|valuation|series [a-e]|grant|equity|stock|${PERK_BUDGET}|housing (?:support|assistance)|subsid(?:y|ies|ised|ized)|tuition|commissions?|${EXTRA_PAY}`;
const NOT_BASE_NEAR = new RegExp(String.raw`\b(${NOT_BASE_WORDS}|overtime)\b`, 'i');
const NOT_BASE_AFTER_NEAR = new RegExp(String.raw`\b(${NOT_BASE_WORDS})\b`, 'i');
// The words that join a second item onto a pay range: what follows them describes something else.
const JOINER = /\s*(?:\+|\b(?:plus|and|with|as well as|in addition to)\b)/i;
const AFTER_JOINER = /\s*(?:\+|\b(?:plus|and|with|as well as|in addition to|excluding|not including|exclusive of|does not include|separate from)\b)/i;
const ELIGIBLE_NOTE = /(?:^|[,(])\s*(?:[\w-]+\s+){0,2}?(?:bonus|equity|stock|relocation|benefits?)\s+(?:eligible|eligibility|included)\b/gi;
// The base pay named right before the range ("the base salary is", "base pay:", "salary of").
const BASE_LABEL = /\b(?:base (?:salary|pay)|salary|base)(?: range)?(?: is| of)?\s*:?\s*$/i;
const PAY_NEAR = /\b(salary|base|pay|compensation|wage|rate|hourly|per hour|an hour|per year|annual|annually)\b/i;
const LABEL_AFTER = new RegExp(`^\\s*(?:[\\w-]+\\s+){0,2}?${NOT_BASE_AFTER_NEAR.source}`, 'i');
// The note must say eligible, available, offered, provided, a target, potential or up to, not included or the like, or
// state its own percentage ("10% annual bonus": a percentage bonus is never the dollar range): "Compensation: $10,000 -
// $20,000 (relocation allowance)" or ", paid as a signing bonus" is still a label. A note that opens with a bonus,
// stipend or relocation phrase closed by a comma or ")" names the range whatever note words follow: "Compensation:
// $10,000 - $20,000 (sign-on bonus, available to new graduates)" is a bonus, "(sign-on bonus available)" a note. A
// parenthetical is one note, joiners inside it included ("(bonus and equity offered)"), unless it opens with a joiner
// ("(plus annual bonus and equity)", "(does not include bonus or equity)"), which ends the range's own words as before.
// PAY_RANGE may end on the comma after the high figure ("$110,000, bonus-eligible"), so that comma still separates.
const NOTE_WORD = /\b(eligib\w*|available|availability|included|excluded|excluding|exclusive|separate\w*|additional|offered|provided|target|potential|up to)\b|\d\s?%/i;
const LEAD_LABEL = new RegExp(`^\\s*,?\\s*\\(?\\s*(?:[\\w-]+\\s+){0,2}?${NOT_BASE_AFTER_NEAR.source}\\s*[,)]`, 'i');
const PAREN_NOTE = /^\s*,?\s*\([^()]*\)?/;
// A separator, then at most four label words and the next dollar figure: the start of the next pay item.
const NEXT_ITEM = /^\s*[,|;/(]\s*(?:[\w-]+:?\s+){0,4}?(?:of\s+)?\$\s*\d/;
// Words after the separator that tie the next figure to this range, not a label of their own: a linking word first
// ("including a $20,000 signing bonus", "with a base of", "of which base is"), or an extra-pay word and a linking word
// ("OTE with a base of $70,000"). The range's own words then go on past the figure (QR2-2).
const LINKED_ITEM = new RegExp(String.raw`^\s*[,|;/(]\s*(?:(?:including|includes|inclusive|incl|with|of\s+which)\b|(?:[\w-]+\s+){0,2}?\b(?:${NOT_BASE_WORDS})\s+(?:with|of\s+which|including|includes|inclusive|incl)\b)`, 'i');
const notBaseAfter = (ownBefore, range, ownAfter, clauseAfter) => {
  if (!PAY_NEAR.test(ownBefore)) return NOT_BASE_AFTER_NEAR.test(`${range}${ownAfter}`);
  const comma = /,\s*$/.test(range) ? ',' : '';
  const paren = PAREN_NOTE.exec(clauseAfter)?.[0];
  const note = `${comma}${paren && /\w/.test(paren.split(AFTER_JOINER)[0]) ? paren : ownAfter}`;
  return LABEL_AFTER.test(note) || LEAD_LABEL.test(note) || (NOT_BASE_AFTER_NEAR.test(note) && !NOTE_WORD.test(note));
};
export function postedRange(jobText) {
  const text = String(jobText ?? '');
  const found = [];
  for (const m of text.matchAll(PAY_RANGE)) {
    const a = Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1);
    const b = Number(m[3].replace(/,/g, '')) * (m[4] ? 1000 : 1);
    const end = m.index + m[0].length;
    // When a comma, pipe, semicolon, slash or opening parenthesis after the range starts the next item, a label and its
    // own dollar figure ("Base salary $100,000 - $120,000, OTE $150,000 - $180,000", "| OTE: $150,000", "(on-call pay
    // $5,000 - $8,000)"), that label names the next figure, not this range, so the range's own words end there (QR1B-3).
    const rawAfter = text.slice(end, end + 40);
    const lead = `${/,\s*$/.test(m[0]) ? ',' : ''}${rawAfter}`;
    const after = NEXT_ITEM.test(lead) && !LINKED_ITEM.test(lead) ? '' : rawAfter;
    // The clause the range sits in: back to the last sentence break, forward to the next one.
    const before = text.slice(Math.max(0, m.index - 80), m.index).split(/[.;\n]\s/).pop();
    const near = `${before}${m[0]}${after.split(/[.;\n]/)[0]}`;
    // A clause set off by a comma that names the base pay itself is the range's label, whatever comes before the comma:
    // "Annual car allowance aside, the base salary is $100,000 - $120,000" is base pay (r8 AP-1). A comma before a bare
    // range keeps the earlier label ("Annual bonus, $10,000 - $20,000"), since the last part then names nothing.
    const lastPart = before.split(JOINER).pop().split(',').pop();
    const ownBefore = BASE_LABEL.test(lastPart) && !NOT_BASE_NEAR.test(lastPart) ? lastPart : before.split(JOINER).pop();
    const clauseAfter = after.split(/[.;\n]/)[0].replace(ELIGIBLE_NOTE, ' ');
    const ownAfter = clauseAfter.split(AFTER_JOINER)[0];
    if (!(a > 0 && b >= a) || NOT_BASE_AFTER.test(after) || NOT_BASE_NEAR.test(ownBefore) || notBaseAfter(ownBefore, m[0], ownAfter, clauseAfter)) continue;
    const saysHourly = /\b(hr|hour|hourly)\b/i.test(`${m[0]} ${after.slice(0, 20)}`);
    const saysMonthly = SAYS_MONTHLY.test(`${m[0]} ${after.slice(0, 20)}`) || /\bmonthly\b/i.test(before);
    const unit = saysHourly ? 'hour' : saysMonthly ? 'month' : b <= 500 ? 'hour' : 'year';
    if (unit === 'hour' ? !(b <= 500) : unit === 'year' ? !(a >= 10000) : !(a >= MONTHLY_PAY_FLOOR)) continue;
    found.push({ min: a, max: b, unit, paid: PAY_NEAR.test(near) });
  }
  const pick = found.find((r) => r.paid) ?? (found.length === 1 ? found[0] : null);
  return pick ? { min: pick.min, max: pick.max, unit: pick.unit, hourly: pick.unit === 'hour' } : null;
}

// Hours in a working year, the figure job-score.mjs and job-filters.mjs already use (40 h x 52 weeks). A month is a
// twelfth of the year (2080 / 12 = 173.33 hours), so a monthly figure is compared with an hourly or annual target
// through the year.
const HOURS_PER_YEAR = 2080;
const PER_YEAR = { hour: HOURS_PER_YEAR, month: 12, year: 1 };
// A pay figure moved from one unit to another; hourly figures keep cents, monthly and annual ones whole dollars.
function inUnit(value, from, to) {
  const v = (value * PER_YEAR[from]) / PER_YEAR[to];
  return to === 'hour' ? Math.round(v * 100) / 100 : Math.round(v);
}

export function salaryAnswer(comp = {}, field = {}, { intern, posted = null } = {}) {
  const whole = String(comp.target_range ?? comp.target ?? '').trim();
  const range = whole ? trackPart(whole, intern) : '';
  if (range === null) return null;
  // An hourly figure never answers an annual question, nor an annual one an hourly question; it is asked instead.
  const label = norm(`${field.label ?? ''} ${field.hint ?? ''}`);
  const rangeHourly = HOURLY.test(norm(range || String(comp.minimum ?? '')));
  // A number field or option list carries no unit, so an hourly target there is asked when the label says "salary" or
  // the posting pays by the year; a text answer keeps its "/hr" suffix and needs only a year-free label.
  const type = String(field.type ?? '').toLowerCase();
  const unitless = type === 'number' || (Array.isArray(field.options) && field.options.length > 0);
  if ((HOURLY.test(label) && !rangeHourly) || (rangeHourly && (unitless ? ANNUAL : LABEL_YEAR).test(label) && !HOURLY.test(label))) return null;
  if (rangeHourly && unitless && posted && (posted.unit ?? (posted.hourly ? 'hour' : 'year')) === 'year' && !HOURLY.test(label)) return null;
  const target = amount(range) ?? amount(comp.minimum);
  if (!range && target === null) return null;
  // Asked in the posting's own range: a range that tops out under the target is answered with its max, one that starts
  // above it with the range's midpoint. A posting range in the other unit (hourly against annual) is ignored;
  // a monthly one is compared in the target's unit. postedRange reads only $ amounts, so a target in another currency
  // is never moved.
  const usd = comp.currency === 'USD' || !comp.currency;
  const targetUnit = rangeHourly ? 'hour' : 'year';
  const postedUnit = posted ? (posted.unit ?? (posted.hourly ? 'hour' : 'year')) : null;
  // An hourly posting against an annual-only target is compared through the year and answered in the posting's unit
  // (a generic box) or in the unit the question names, so an annual figure never lands in an hourly posting's box.
  const hourlyPosting = Boolean(posted) && usd && target !== null && postedUnit === 'hour' && targetUnit === 'year';
  const comparable = posted && usd && target !== null && (postedUnit === targetUnit || postedUnit === 'month' || hourlyPosting);
  const toTarget = (v) => inUnit(v, postedUnit, targetUnit);
  const midpoint = posted ? Math.round(((posted.min + posted.max) / 2) * (postedUnit === 'hour' ? 100 : 1)) / (postedUnit === 'hour' ? 100 : 1) : null;
  const fit = comparable ? (toTarget(posted.max) < target ? posted.max : toTarget(posted.min) > target ? midpoint : null) : null;
  const low = fit === null ? target : toTarget(fit);
  const sign = comp.currency === 'USD' || !comp.currency ? '$' : '';
  // The unit the answer is written in: the posting's when an hourly posting meets an annual target and the question
  // names no year, else the target's.
  const answerUnit = hourlyPosting && !LABEL_YEAR.test(label) ? 'hour' : targetUnit;
  const inAnswer = (v, from) => (from === answerUnit ? v : inUnit(v, from, answerUnit));
  const lowOut = fit === null ? (low === null ? null : inAnswer(low, targetUnit)) : inAnswer(fit, postedUnit);
  if (type === 'number') return lowOut === null ? null : String(lowOut);
  if (Array.isArray(field.options) && field.options.length) {
    if (lowOut === null) return null;
    const opts = field.options.map((o) => String(typeof o === 'object' && o ? (o.text ?? o.value ?? '') : o));
    const fits = opts.find((o) => {
      const nums = [...o.matchAll(/\$?\s*(\d[\d,.]*)\s*(k)?/gi)].map((m) => Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1));
      return nums.length === 2 ? lowOut >= Math.min(...nums) && lowOut <= Math.max(...nums) : false;
    });
    return fits ?? null;
  }
  if (fit !== null) {
    // A question that names its unit is answered in it; a generic one in the posting's own unit.
    const asked = HOURLY.test(label) ? 'hour' : LABEL_MONTH.test(label) ? 'month' : LABEL_YEAR.test(label) ? 'year' : postedUnit;
    const value = asked === postedUnit ? fit : inUnit(fit, postedUnit, asked);
    return `${sign}${value.toLocaleString('en-US')}${UNIT_SUFFIX[asked]}`;
  }
  // The posting's range holds the target. An hourly posting gets the annual target in hours; a target range reaching
  // past the posted max is cut at that max, so the answer never asks for more than the posting offers.
  if (comparable) {
    const postedMax = inAnswer(posted.max, postedUnit);
    const high = amountHigh(range);
    const highOut = high === null ? null : inAnswer(high, targetUnit);
    const fmt = (v) => `${sign}${v.toLocaleString('en-US', Number.isInteger(v) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (answerUnit !== targetUnit) {
      const top = highOut === null ? null : Math.min(highOut, postedMax);
      return `${fmt(lowOut)}${top !== null && top > lowOut ? ` - ${fmt(top)}` : ''}${UNIT_SUFFIX[answerUnit]}`;
    }
    if (highOut !== null && highOut > postedMax) return lowOut >= postedMax ? fmt(postedMax) : `${fmt(lowOut)} - ${fmt(postedMax)}`;
  }
  return range || `${sign}${low}`;
}

/**
 * postedSalaryAnswer(field, posted) -> the salary expectation answer taken from the posting's own range (postedRange),
 * for a profile with no compensation target, or null. Its caller marks the value source 'posted' and the apply summary
 * names it. A number field gets the range's minimum, a dropdown the option that holds the minimum, any other field the
 * range as written. Hourly and annual never cross (a monthly range answers an annual or monthly question); a question
 * with no unit is answered in the posting's unit.
 */
export function postedSalaryAnswer(field = {}, posted = null) {
  if (!posted || !(posted.min > 0) || !(posted.max >= posted.min)) return null;
  const label = norm(`${field.label ?? ''} ${field.hint ?? ''}`);
  const from = posted.unit ?? (posted.hourly ? 'hour' : 'year');
  const asked = HOURLY.test(label) ? 'hour' : LABEL_MONTH.test(label) ? 'month' : LABEL_YEAR.test(label) ? 'year' : from;
  if ((asked === 'hour') !== (from === 'hour')) return null;
  const min = asked === from ? posted.min : inUnit(posted.min, from, asked);
  const max = asked === from ? posted.max : inUnit(posted.max, from, asked);
  const type = String(field.type ?? '').toLowerCase();
  if (type === 'number') return String(min);
  if (Array.isArray(field.options) && field.options.length) {
    const opts = field.options.map((o) => String(typeof o === 'object' && o ? (o.text ?? o.value ?? '') : o));
    return opts.find((o) => {
      const nums = [...o.matchAll(/\$?\s*(\d[\d,.]*)\s*(k)?/gi)].map((m) => Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1));
      return nums.length === 2 ? min >= Math.min(...nums) && min <= Math.max(...nums) : false;
    }) ?? null;
  }
  return `$${min.toLocaleString('en-US')} - $${max.toLocaleString('en-US')}${UNIT_SUFFIX[asked]}`;
}

// True when the comp settings hold no target: no target_range, target or minimum.
export const noCompTarget = (comp = {}) => ![comp?.target_range, comp?.target, comp?.minimum].some((v) => String(v ?? '').trim());

const SALARY_LABEL = /\b(desired|expected|expectations?|target|requested)\b.*\b(salary|compensation|pay|wage|rate)\b|\b(salary|compensation|pay) (expectations?|requirements?|desired)\b/;
// A salary-expectation question (never a salary-history one, which questionKind flags as a trap).
export const isSalaryQuestion = (label) => SALARY_LABEL.test(norm(label)) && !TRAP_Q.test(norm(label));

const GPA_LABEL = /\bgpa\b|grade point/;
const SCHOOL_LABEL = /\b(school|university|college|institution)\b/;
const GRAD_LABEL = /\bgraduat\w*\b.*\b(date|year|month)\b|\b(date|year) of graduation\b|\bexpected graduation\b/;
const DEGREE_LABEL = /\b(degree|major|field of study)\b/;

/**
 * consistencyProblems(fields, resumeText) -> lines naming each answer that disagrees with the resume being sent: a GPA
 * the resume shows differently, a school, degree or major the resume does not name, a graduation year the resume does
 * not show. fields = [{ label, value }]; empty and non-text values are skipped.
 */
export function consistencyProblems(fields = [], resumeText = '') {
  const resume = String(resumeText ?? '');
  const flat = norm(resume);
  const out = [];
  const resumeGpa = /\bGPA[:\s]*([0-4]\.\d{1,2})\b/i.exec(resume)?.[1] ?? null;
  for (const f of fields) {
    if (typeof f.value !== 'string' || !f.value.trim()) continue;
    const label = norm(f.label);
    const value = f.value.trim();
    if (GPA_LABEL.test(label)) {
      const given = /([0-4]\.\d{1,2})/.exec(value)?.[1];
      if (given && resumeGpa && Number(given) !== Number(resumeGpa)) out.push(`answer "${f.label}" says GPA ${given}; the resume sent shows ${resumeGpa}`);
    } else if (GRAD_LABEL.test(label)) {
      const year = /\b(19|20)\d{2}\b/.exec(value)?.[0];
      if (year && !resume.includes(year)) out.push(`answer "${f.label}" says ${year}; the resume sent shows no ${year}`);
    } else if (SCHOOL_LABEL.test(label) && !DEGREE_LABEL.test(label)) {
      if (value.length > 3 && !flat.includes(norm(value))) out.push(`answer "${f.label}" names ${value}; the resume sent does not`);
    } else if (DEGREE_LABEL.test(label) && value.length > 3 && !/^(bachelor|master|doctorate|phd|associate)/i.test(value)) {
      if (!flat.includes(norm(value))) out.push(`answer "${f.label}" names ${value}; the resume sent does not`);
    }
  }
  return out;
}

// Hosts that ask for an account before the form: these are listed together so the user can make the accounts in one
// sitting instead of meeting a sign-in page per job.
const ACCOUNT_HOSTS = [/\.myworkdayjobs\.com$/, /(^|\.)icims\.com$/, /(^|\.)taleo\.net$/, /successfactors\.(com|eu)$/, /(^|\.)oraclecloud\.com$/, /(^|\.)brassring\.com$/, /(^|\.)ultipro\.com$/, /(^|\.)adp\.com$/];
export function needsAccount(url) {
  try {
    const host = new URL(String(url)).hostname.toLowerCase();
    return ACCOUNT_HOSTS.some((re) => re.test(host));
  } catch {
    return false;
  }
}

// Latin letters NFKD does not split into a base letter and a mark, spelled the way an English keyboard writes them, so
// "Łukasz Żółć" reads Lukasz_Zolc and "Søren" Soren instead of losing the letter.
const LATIN_PLAIN = { Ł: 'L', ł: 'l', Ø: 'O', ø: 'o', Đ: 'D', đ: 'd', Ð: 'D', ð: 'd', ı: 'i', Ħ: 'H', ħ: 'h', Ŀ: 'L', ŀ: 'l', Þ: 'Th', þ: 'th', Æ: 'Ae', æ: 'ae', Œ: 'Oe', œ: 'oe', ß: 'ss' };
// A generational or degree suffix is not a last name: "Casey Placeholder Jr." files as Casey_Placeholder. Roman
// numerals and degrees are dropped only from a name of three or more parts, because "Ii" (a Japanese surname) and "Md"
// (a common Bangladeshi name part) can be the only last name; Jr and Sr never are. A credential written in capitals
// after the name ("Casey Placeholder RN") is dropped the same way; one after a comma (", RN", ", PhD", "RN, BSN") always
// is, since the comma says it is not part of the name.
const NAME_SUFFIX = /^(?:jr|sr|ii|iii|iv|phd|md|esq)$/i;
const GENERATION_SUFFIX = /^(?:jr|sr)$/i;
const CREDENTIAL = /^(?:RN|BSN|MSN|DNP|LPN|LVN|CNA|NP|APRN|CPA|CFA|MBA|PMP|PE|EIT|MS|MSc|MA|BA|BS|BSc|MEng|BEng|JD|LLM|EdD|DDS|DVM|PharmD)$/;
const AFTER_COMMA = (p) => NAME_SUFFIX.test(p) || CREDENTIAL.test(p) || /^\p{Lu}{2,6}$/u.test(p);
// Particles that belong to the surname: "Juan de la Cruz" files as Juan_de_la_Cruz, "Casey St. James" as Casey_St_James.
// da, di, al and el count only in lower case, because Da, Di, Al and El are also given names.
const PARTICLE = /^(?:de|del|della|der|den|des|du|dos|das|la|le|van|von|ter|ten|bin|binti|st|ste|saint)$/i;
const LOWER_PARTICLE = /^(?:da|di|al|el)$/;
// Combining marks come off only a Latin base letter (José -> Jose); on a Cyrillic or Greek letter they are part of the
// letter (й, ё, ї, έ) and stay.
const LATIN_MARKS = /(\p{Script=Latin})[\u0300-\u036f]+/gu;
// The first letter of each part is capitalized, except in Georgian, whose capital letters (Mtavruli) are never used to
// start a name.
const capitalize = (p) => (/^\p{Script=Georgian}/u.test(p) ? p : p[0].toUpperCase() + p.slice(1));
// A title before a name of two or more parts is not the first name: "Dr. Casey Placeholder" files as Casey_Placeholder.
const LEADING_TITLE = /^(?:dr|mr|mrs|ms|mx|miss|prof)$/i;

// Firstname_Lastname_resume.pdf from a full name: Latin accents dropped (José -> Jose) and the letters above spelled
// plainly; a letter of another script (a CJK, Cyrillic, Greek, Arabic, Devanagari or Thai name) is kept as written with
// its vowel signs and other combining marks, since it has no one ASCII spelling and dropping a mark misspells the name.
// Each part keeps letters, marks, digits and a hyphen inside it (Garcia-Lopez, Jean-Luc; any dash folded to an ASCII
// hyphen, since hyphens are safe in file names and upload forms); an apostrophe is dropped (O'Brien -> OBrien), a note
// in brackets (pronouns, a nickname) and a leading title are skipped, and so is a trailing suffix or credential; the
// last name keeps its particles as written; a missing name gives resume.pdf.
export function resumeFileName(fullName) {
  const plain = String(fullName ?? '').replace(/[ŁłØøĐđÐðıĦħĿŀÞþÆæŒœß]/g, (c) => LATIN_PLAIN[c]).replace(/\([^)]*\)|\[[^\]]*\]/g, ' ');
  // NFKD then NFC: the accents come off Latin letters, and a Hangul syllable, kana or a Cyrillic letter split by NFKD
  // joins up again.
  const part = (p) => p.replace(/\p{Pd}/gu, '-').replace(/[^\p{L}\p{M}\p{N}-]/gu, '').replace(/-{2,}/g, '-').replace(/^-|-$/g, '');
  const split = (s) => s.normalize('NFKD').replace(LATIN_MARKS, '$1').normalize('NFC').split(/\s+/).map(part).filter(Boolean);
  const [head, ...tails] = plain.split(',');
  const tail = split(tails.join(' '));
  const parts = tail.every(AFTER_COMMA) ? split(head) : split(plain);
  if (parts.length > 2 && LEADING_TITLE.test(parts[0])) parts.shift();
  while (parts.length > 2 && (NAME_SUFFIX.test(parts.at(-1)) || CREDENTIAL.test(parts.at(-1)))) parts.pop();
  if (parts.length === 2 && GENERATION_SUFFIX.test(parts[1])) parts.pop();
  if (!parts.length) return 'resume.pdf';
  let from = parts.length - 1;
  while (from > 1 && (PARTICLE.test(parts[from - 1]) || LOWER_PARTICLE.test(parts[from - 1]))) from--;
  const last = parts.slice(from).map((p, i, all) => (i === all.length - 1 ? capitalize(p) : p));
  const name = parts.length > 1 ? [capitalize(parts[0]), ...last] : [capitalize(parts[0])];
  return `${name.join('_')}_resume.pdf`;
}

// Most application sites take resumes up to a few MB; 5 MB is the safe default when the site states none.
export const RESUME_MAX_BYTES = 5 * 1024 * 1024;

// A file field's stated size limit in bytes ("PDF, max 2 MB", "max 500 KB"), never above the default.
export function sizeLimitBytes(text) {
  const m = /(\d+(?:\.\d+)?)\s*(MB|KB)\b/i.exec(String(text ?? ''));
  if (!m) return RESUME_MAX_BYTES;
  return Math.min(Number(m[1]) * (m[2].toUpperCase() === 'MB' ? 1048576 : 1024), RESUME_MAX_BYTES);
}

// Reworded questions the writing call matched to a saved answer wait here until the user confirms each one once; a
// confirmed match becomes a learned field map, so the same label is filled by code from then on. An EEO or sensitive
// question is never stored (the caller checks), and a rejected match is never proposed again.
export const matchId = (ats, label) => `m${createHash('sha256').update(`${ats ?? '_any'}|${norm(label)}`).digest('hex').slice(0, 6)}`;

const emptyStore = () => ({ pending: {}, rejected: [] });

/**
 * proposeMatches(store, entries) -> { store, added }: entries [{ ats, label, key, saved, url, date }] join pending under
 * their matchId unless already pending or rejected. added lists the new ids.
 */
export function proposeMatches(store, entries = []) {
  const next = { ...emptyStore(), ...(store ?? {}), pending: { ...(store?.pending ?? {}) }, rejected: [...(store?.rejected ?? [])] };
  const added = [];
  for (const e of entries) {
    const id = matchId(e.ats, e.label);
    if (next.pending[id] || next.rejected.includes(id)) continue;
    next.pending[id] = { ats: e.ats ?? null, label: e.label, key: e.key, saved: e.saved, url: e.url ?? null, date: e.date ?? null };
    added.push(id);
  }
  return { store: next, added };
}

// takeMatch(store, id, { reject }) -> { store, entry }: removes a pending match (entry null when absent); a rejected id
// is remembered.
export function takeMatch(store, id, { reject = false } = {}) {
  const entry = store?.pending?.[id] ?? null;
  const pending = { ...(store?.pending ?? {}) };
  delete pending[id];
  const rejected = [...(store?.rejected ?? [])];
  if (entry && reject && !rejected.includes(id)) rejected.push(id);
  return { store: { ...emptyStore(), ...(store ?? {}), pending, rejected }, entry };
}

// The match store on disk: <dir>/answer-matches.json (the pack's data folder, the personal data/v2 folder). An
// unreadable file reads as empty; writes go through a temp file and a rename.
export const MATCHES_FILE = 'answer-matches.json';
export function readMatches(dir) {
  const file = join(dir, MATCHES_FILE);
  if (!existsSync(file)) return emptyStore();
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return emptyStore();
  }
}
function saveMatches(dir, store) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, MATCHES_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`);
  renameSync(tmp, file);
}

// Adds proposed matches; returns the new ids (already pending or rejected ones are skipped).
export function addMatches(dir, entries) {
  const { store, added } = proposeMatches(readMatches(dir), entries);
  if (added.length) saveMatches(dir, store);
  return added;
}

// Takes one pending match off the list (remembering a rejection); returns its entry or null.
export function resolveMatch(dir, id, { reject = false } = {}) {
  const { store, entry } = takeMatch(readMatches(dir), id, { reject });
  if (entry) saveMatches(dir, store);
  return entry;
}

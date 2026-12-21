// Shared module. Source of truth: career-ops-student-pack lib/shared/session-answer.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The check every answer a session records into an approved plan passes: each value names its source from a closed set
// (saved:<key>, profile:<key>, cv, rule:<category>, handling:<category>, user) and must trace to it, so a session can fill leftovers but
// never invent an answer. Sensitive questions are refused; protected and EEO questions take the user's own answer on
// this form or the saved EEO answer for that question (saved:eeo.<item>). cv grounds only a whole word or phrase of 4 or
// more characters found in cv.md, never a yes/no answer and never a trap question (criminal record, current salary).
// Reasons name the field label and the rule broken, never a value. The lookups arrive as arguments.

// ---- Copied verbatim from form-answers.mjs (exports dropped, only the helpers this file uses): shared modules import
// only node: builtins, so each file carries what it needs. Change them in form-answers.mjs first, then copy them here
// unchanged; tests/shared/copied-blocks.test.mjs compares every copied declaration with its source.
const norm = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

const TRAP_Q = /\b(salary history|current (salary|compensation|pay)|previous (salary|compensation|pay)|last salary|criminal|convicted|conviction|felony|misdemeanor|arrested|why did you leave|reason for leaving|fired|terminated|dismissed|let go|gap in (your )?(employment|resume)|employment gap|weakness(es)?|other offers|interviewing (with|elsewhere)|other companies|rate yourself|on a scale of|date of birth|how old|your age|marital|married|pregnan|religio|political|union member|disciplin|polygraph|drug test|credit check)\b/;

const PROTECTED_Q = /\b(gender|sex|sexual|sexuality|transgender|lgbt\w*|queer|race|racial|ethnic\w*|hispanic|latin[oax]|disabilit\w*|disabled|veteran|military status|accommodat\w*|health|medical|pronouns?|age|religion|religious|faith|national origin|nationality|ancestry|caste|citizenship status|date of birth|birth date|dob|itar|ear|export control\w*|deemed export\w*|u s person|us person)\b/;

const isProtectedQuestion = (label) => PROTECTED_Q.test(norm(label));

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

function comboPickFits(value, picked, question = '') {
  const want = norm(value);
  const got = norm(picked);
  if (!want || !got) return false;
  if (got === want) return true;
  if (pickOption(value, [picked], { strict: true }) === null) return false;
  const own = new Set([...want.split(' '), ...askedWords(question)]);
  return !QUALIFIER.test(got.split(' ').filter((w) => !own.has(w)).join(' '));
}
const YES_NO_START = /^(can|could|do|does|did|are|is|was|were|will|would|have|has|should)\b/;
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
function questionStance(label, key) {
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
function otherWords(label, key, { named = false } = {}) {
  const plain = PLAIN_WORDS[key];
  if (!plain) return [];
  const turning = (w) => NOT_WORD.test(w) || TURNS.test(w) || (key === 'non_compete' && NON_COMPETE_WORDS.test(w));
  const phrase = PLAIN_PHRASES[key] ?? /(?!)/g;
  const words = askingParts(label, { named: named || NAMELESS_KEYS.has(key) }).flatMap((p) => PLACE_ALIASES.reduce((n, [re, to]) => n.replace(re, to), ` ${p.words.replace(phrase, ' ')} `).split(' '));
  // The "s" of "this job's location" stands alone once the label is normalized.
  return [...new Set(words.filter((w) => w && w !== 's' && !plain.has(w) && !turning(w)))].sort();
}
// The stances of a later age question that a Yes to an earlier one answers too: 18 now is 18 when hired. A No does not,
// and no later answer says anything about now.
const LATER_AGES = { '': ['apply', 'later'], apply: ['later'] };
const ageCovers = (savedStance, stance, key, value) => key === 'age_18' && /^(?:yes|y|true)$/.test(norm(value)) && Boolean(LATER_AGES[savedStance]?.includes(stance));
// ---- End of the copied block.

// ---- Copied verbatim from answer-rules.mjs (export dropped): shared modules import only node: builtins, so the unread
// test is carried here; change it in answer-rules.mjs first, then copy it here unchanged; tests/shared/copied-blocks.test.mjs
// compares each declaration with answer-rules.mjs's.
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
const PROTECTED_FAMILIES = Object.freeze([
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
const NOT_PROTECTED = /\b(?:(?:black|white) belts?|military time|(?:military|veterans?)(?: (?:or|and) (?:military|veterans?))? (?:job|career|hiring) fairs?)\b/g;

// A self-identification question that names no family ("How do you identify?", "Which of the following best describes
// you?", "Voluntary self-identification") asks for whatever its own options name, so options naming one family agree
// with it. "Identification" alone is no such question ("Do you have valid identification?").
const SELF_ID = /\b(?:self[- ]?identif\w*|how do you identify|identify as|describes? (?:you|yourself))\b/;

// The family table as [family, compiled whole-word expression, the same with the name-only words], built once
// (familiesOf runs for every own text of every choice group).
const compiledFamilies = (table) => table.map(([family, w, name]) => [family, new RegExp(`\\b(?:${w})\\b`), new RegExp(`\\b(?:${name ? `${w}|${name}` : w})\\b`)]);
const FAMILY_PATTERNS = compiledFamilies(PROTECTED_FAMILIES);

// The protected families a text names (PROTECTED_FAMILIES, after NOT_PROTECTED's phrases are removed), in table order:
// as a question by default, with own true as a group's own text (the name-only words left out).
const familiesOf = (text, own = false) => {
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
const familyClash = (name, texts) => {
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
function questionNotRead(field = {}) {
  if (field?.questionRead === false || UNREAD_NAME.test(String(field?.label ?? '').trim())) return true;
  const type = String(field?.kind ?? field?.type ?? '').toLowerCase();
  if (type && type !== 'radio' && type !== 'checkbox') return false;
  const label = norm(field?.label);
  const options = (Array.isArray(field?.options) ? field.options : []).map((o) => (o && typeof o === 'object' ? o.text ?? o.label ?? o.value : o));
  return (Boolean(label) && options.some((o) => norm(o) === label)) || familyClash(field?.label, options);
}
// ---- End of the copied block.

// A label that touches work authorization, sponsorship or citizenship. The same Yes means opposite things on two of these
// questions, so no wording heuristic decides which one a label asks: a saved answer grounds it only through a key
// (namedKeyFits, questionFits). The test fails closed: a label caught wrongly only means asking the user. canonical is the
// label's canonical screening key: work named with a country ("open to remote work from the US?") is an ordinary question
// when it has another one. Being eligible for a clearance is ordinary too.
const AUTH_VOCABULARY = /\b(authori[sz]\w*|eligib\w*(?! for (?:rehire|overtime))|legally|sponsor\w*|visas?|h ?1 ?b|[fhjlo] ?1|h ?4|work permits?|citizens?|citizenship|permanent residen\w*|residency|green cards?|right to work|(able|allowed|free|permitted) to (legally )?work|petition\w*|opt(?! (?:in|out|into)\b)|cpt|ead|immigra\w*|work status|e verify)\b/;
const WORK = /\bwork\w*\b/;
const WORK_PLACE = /\b(in|within|inside|throughout|across|from) (the )?u ?s\b|\b(united states|usa|u s a|america|uk|u k|united kingdom|britain|england|scotland|wales|eu|e u|eea|european union|europe|canada|mexico|germany|france|ireland|netherlands|spain|italy|switzerland|australia|new zealand|india|singapore|japan|china|israel|uae|country|countries|region|nationality)\b/;
const AUTH_CANONICAL = new Set(['work_auth', 'sponsorship']);
const FOR_CLEARANCE = /\beligib\w* (?:for|to (?:obtain|get|receive|hold|have|maintain)(?: (?:and|or) (?:obtain|hold|maintain))?)(?: (?:a|an|any|the|or|and|us|u s|active|government|federal|dod|doe|security|secret|top|ts|sci|level|public|trust))* clearance\b|\bclearance eligib\w*/g;
// "Which countries can you work in?" asks for the right to work there, unlike "Where would you like to work?".
const STATUS = /\b(status|permi\w+|allowed|lawful\w*|countr(?:y|ies) (?:can|could|may) you (?:\w+ )?work)\b/;
// worded is true when the answer is text, not a yes or no: naming a country of work then asks for the place.
export function isAuthQuestion(label, canonical = null, worded = false) {
  const text = norm(label).replace(FOR_CLEARANCE, ' ');
  const ordinary = worded || (canonical && !AUTH_CANONICAL.has(canonical) && !STATUS.test(text));
  return AUTH_VOCABULARY.test(text) || (!ordinary && (WORK.test(text) || STATUS.test(text)) && WORK_PLACE.test(text));
}

// The saved and profile keys that hold the work authorization, the sponsorship and the citizenship answer, by their last
// path segment, so application_answers.work_authorization counts too. Any other key whose name is about visas,
// sponsorship, citizenship, authorization or immigration (location.visa_status) is of no known kind. The name pattern
// only picks the stricter rule: a name it misses (needs_h1b, ead) is still held by namedKeyFits.
const AUTH_KEYS = new Set(['work_authorization', 'work_auth', 'authorized_to_work_us']);
const SPONSOR_KEYS = new Set(['requires_sponsorship', 'sponsorship_now_or_future', 'needs_sponsorship', 'sponsorship']);
const CITIZEN_KEYS = new Set(['us_citizen', 'citizenship', 'green_card', 'permanent_resident']);
const OTHER_AUTH = Object.freeze(new Set());
const AUTH_KEY_NAME = /visa|sponsor|citizen|authori[sz]|immigra|work_?permit|green_?card|permanent_?resident|residency|nationality|work_?status|right_to_work|eligible_to_work|work_?eligib/;
const questionOf = (key) => /(?:^|\.)questions\.(.+)$/s.exec(String(key ?? ''))?.[1];
function keyKind(key) {
  if (!key || questionOf(key) !== undefined) return null;
  const name = String(key).split('.').pop().toLowerCase();
  return [AUTH_KEYS, SPONSOR_KEYS, CITIZEN_KEYS].find((kind) => kind.has(name)) ?? (AUTH_KEY_NAME.test(name) ? OTHER_AUTH : null);
}
export const isAuthAnswerKey = (key) => keyKind(key) !== null;

// A key less the maps it may stand under, so saved:general_answers.x and profile:application_answers.x are both x.
const bareKey = (key) => String(key ?? '').replace(/^(?:candidate\.)?(?:application_answers\.)?(?:general_answers\.)?/, '');
// Tense and the other party stay (did, had, held, was, we, our): they change what a question asks. The present-tense
// words do not: "Do you have a license?" and "Do you currently hold a valid license?" ask one thing.
const FILLER = new Set('a an the any of to i you your my do does is are am have has hold possess valid current currently up please'.split(' '));
// "Have you run a marathon?" asks about the past, with no word but its order to say so.
const PERFECT = /^(?:have|has) (?=(?:you|i|it|this|that)\b)/;
// "Driver's", "driver s" (a saved question's stored text) and "drivers" are one word, as are "U.S.", "us" and "United States".
// The words keep their order: "Python over Java" is not "Java over Python". "A citizen of the US" is "a US citizen".
const contentWords = (text) => norm(String(text).replace(/(\d)\.(?=\d)/g, '$1 ').replace(/['\u2019.]/g, '')).replace(/(\w) s\b/g, '$1s').replace(/\b(?:united states(?: of america)?|usa)\b/g, 'us').replace(/\bcitizen of (?:the )?us\b/g, 'us citizen').replace(PERFECT, 'had ').split(' ').filter((w) => w && !FILLER.has(w)).join(' ');
const keyText = (key) => bareKey(key).replace(/[._-]/g, ' ');
// True when a key's name is the question itself ("us_citizen" on "Are you a US citizen?"): the same words in the same
// order, none added.
const sameWords = (key, label) => contentWords(keyText(key)) !== '' && contentWords(keyText(key)) === contentWords(label);
// Short names a user gives a screening answer.
const KEY_CANONICAL = { remote: 'remote_ok', onsite: 'onsite_ok', hybrid: 'onsite_ok', relocation: 'relocate', clearance: 'clearance_held', security_clearance: 'clearance_held' };
// The limit a question about a fact sets ("gpa above 3"): its numbers in order and whether it asks for less.
// The usual scale is no limit ("above 3.0 on a 4.0 scale"); another scale stays, since it changes what 3.0 means.
const SCALE = /\b(?:on (?:a |the )?)?4(?:\.0+)?[ -](?:point )?scale\b|\bout of (?:a )?4(?:\.0+)?(?![.\d]|\s+[a-z])/gi;
const limitOf = (text) => `${(String(text).replace(SCALE, '').replace(/(\d)\.0+\b/g, '$1').match(/\d+/g) ?? []).join(' ')}${/\b(?:below|under|less|lower|fewer)\b/i.test(text) ? ' less' : ''}`;
// True when a key's name asks what a label asks, on the same side: "not_willing_to_relocate" is no "willing to relocate",
// and neither is "Would you rather stay than relocate?". A word the plain question does not use must be in both; a place or
// company the label names may be missing from the key.
const keyAsks = (key, label, canonical, lookup, value) => {
  const bare = bareKey(key);
  if (canonical === null || ![bare, KEY_CANONICAL[bare] ?? lookup.canonicalKey?.(keyText(key))].includes(canonical)) return false;
  if (!YES_NO_TOPICS.has(canonical) && limitOf(keyText(key)) !== limitOf(label)) return false;
  const [held, stance] = [questionStance(keyText(key), canonical), questionStance(label, canonical)];
  if (held !== stance && !ageCovers(held, stance, canonical, value)) return false;
  const name = keyText(key).toLowerCase().split(' ');
  const added = bare === canonical || KEY_CANONICAL[bare] === canonical ? [] : otherWords(keyText(key), canonical);
  const asked = otherWords(label, canonical);
  return otherWords(label, canonical, { named: true }).every((w) => name.includes(w)) && added.every((w) => asked.includes(w));
};
// True when two wordings of one yes or no topic ask the same thing of it, or the saved value (a Yes) covers the later age.
const sameAsk = (a, b, key, value) => (questionStance(a, key) === questionStance(b, key) || ageCovers(questionStance(a, key), questionStance(b, key), key, value)) && otherWords(a, key).join(' ') === otherWords(b, key).join(' ');

const YES_NO_WORD = /^(yep|yeah|yup|nope|nah|sure|correct|(not )?(needed|required)|n a)$/;
const ONLY_YES_NO = /^(i (am|m|do|will|have|ve)( not)?|i (don|won|haven|wasn|didn) t|(do|will|am|have) not)$/;
// An opening yes or no set apart from the rest ("No, I am not"), unlike "No preference" or a name ("N. Example").
const OPENS_YES_NO = /^\s*(?:(?:yes|yep|yeah|true|false|nope|never|no)\s*(?:[^\s\p{L}\p{N}]|$|(?:i|it|we|not|never|thanks)\b)|(?:yes|true|false|nope)\b|[yn]\b(?!\.\s?\p{L}))/iu;
// True when an answer is a yes, a no, a decline or an unsure, which means nothing without its question. The saved text
// repeated word for word is text when it says more ("I am available from May", "No preference"): never text about a visa
// or work authorization, and never on a question about them (strict), where only "None" and a name are. On a question
// that asks for text (open: "Describe a project") a whole sentence is text whatever it opens with or mentions.
const OPEN_LABEL = /^(?:(?:in|from|to|at|for) )?(?:what|which|where|why|how|(?:please )?(?:describe|explain|list|share|tell))\b/;
function saysYesNo(answer, found, { strict = false, open = false } = {}) {
  const text = norm(answer);
  if (YES_NO_WORD.test(text)) return true;
  if (polarity(text) === null) return false;
  if (text !== norm(asText(found))) return true;
  if (text === 'none' || /^\s*[YN]\.\s?\p{Lu}/u.test(String(answer))) return false;
  if (!strict && open && text.split(' ').length > 5) return false;
  return strict || !text.includes(' ') || ONLY_YES_NO.test(text) || OPENS_YES_NO.test(String(answer)) || ['decline', 'unsure'].includes(polarity(text)) || AUTH_VOCABULARY.test(text);
}

// True when a named saved or profile key may answer a field. On a work authorization, sponsorship or citizenship field
// (auth): a work authorization or sponsorship key only when the field's own key is of that kind; a citizenship key only on
// that same key or its own question, since a green card is no citizenship; a key of no known kind only on that same key; any other key on that same key, or with worded text given
// word for word. On any other field a yes or no needs a known mapping from the key to the question: the field's own key,
// the same canonical screening key, or the same words. No list of names decides it, since users name their own keys.
function namedKeyFits(key, { field, chosen, found, auth, open, canonical, lookup }) {
  const names = field.key ? [field.key, ...(lookup.keyNames?.(field.key) ?? [])].map(bareKey) : [];
  const same = names.includes(bareKey(key));
  if (auth) {
    const kind = keyKind(key);
    if (kind === OTHER_AUTH) return same;
    if (kind === CITIZEN_KEYS) return same || sameWords(key, field.label);
    if (kind) return kind === keyKind(field.key);
    return same || (!saysYesNo(chosen, found, { strict: true }) && norm(asText(found)) === norm(chosen));
  }
  if (!saysYesNo(chosen, found, { open }) || same) return true;
  return keyAsks(key, field.label, canonical, lookup, found) || sameWords(key, field.label);
}

// True when a saved question may answer a label: the same text, or the question the field's own key names (a match the
// user confirmed). A question about work authorization, sponsorship or citizenship, on either side, also needs to be the
// same question for the caller (lookup.sameQuestion) or the field's own key as a known wording; a yes or no to any other
// question needs the same canonical screening key, side and words of its own (sameAsk), or the same words in the same
// order; any other answer keeps the usual reworded reuse.
function questionFits(question, { field, learned, chosen, found, auth, open, worded, canonical, lookup }) {
  if (norm(question) === norm(field.label) || (learned !== undefined && norm(question) === norm(learned))) return true;
  const asked = lookup.canonicalKey?.(question) ?? null;
  if (auth || isAuthQuestion(question, asked, worded && OPEN_LABEL.test(norm(question)))) {
    if (lookup.sameQuestion?.(question, field.label) === true) return true;
    const known = lookup.knownKey?.(question) ?? null;
    return known !== null && known === field.key;
  }
  return !saysYesNo(chosen, found, { open }) || (YES_NO_TOPICS.has(asked) && asked === canonical && sameAsk(question, field.label, asked, found)) || contentWords(question) === contentWords(field.label);
}

export const SOURCE_KINDS = Object.freeze(['saved', 'profile', 'cv', 'rule', 'handling', 'user']);

// parseSource('saved:<key>' | 'profile:<key>' | 'cv' | 'rule:<category>' | 'handling:<category>' | 'user') -> { kind, key } or null.
export function parseSource(text) {
  const s = String(text ?? '').trim();
  if (s === 'cv' || s === 'user') return { kind: s, key: null };
  const m = /^(saved|profile|rule|handling):([^\r\n]{1,300})$/.exec(s);
  return m && m[2].trim() ? { kind: m[1], key: m[2].trim() } : null;
}

const asText = (v) => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v === null || v === undefined ? null : String(v));
const fieldName = (field) => JSON.stringify(String(field?.label ?? field?.selector ?? 'field').replace(/\s+/g, ' ').trim().slice(0, 120));
const optionList = (options) => (Array.isArray(options) ? options : []).map((o) => String(typeof o === 'object' && o ? (o.text ?? o.label ?? o.value ?? '') : o).trim()).filter(Boolean);

// True when a looked-up value is the answer given: equal after normalizing, or picking the same option. combo is set for
// a combobox read with no options (a react-select lists them only while its menu is open), whose plan keeps the saved
// text ("US citizen", "decline") for the session to pick by: the option typed is that saved answer when it is the one
// the answer means, the same match apply-gate's kept() accepts (comboPickFits): exact, or a decline or a clear yes or no
// with no added condition ("Yes, but I will require sponsorship" is not a saved "Yes"), or combo.means(text) (the
// caller's work authorization read as Yes). Never a containment guess.
function sameAnswer(found, typed, chosen, options, strict, combo = null) {
  const text = asText(found);
  if (text === null || !norm(text)) return false;
  if (norm(text) === norm(typed) || norm(text) === norm(chosen)) return true;
  if (!options.length && combo) return [text, combo.means?.(text)].some((v) => v && comboPickFits(v, typed, combo.question));
  return options.length > 0 && pickOption(text, options, { strict }) === chosen;
}

const AUTHORIZATION = 'work_authorization';
// True when a worded saved work authorization ("No sponsorship needed", "US citizen") grounds the answer given: its own
// text, picked or typed, or on a field keyed work_authorization the Yes or No the caller reads it as
// (lookup.authorization, else its means rule), picked among the options or on a combobox read with none. Never its first
// word: "No sponsorship needed" is no No to "Are you authorized?".
function sameAuthorization(text, { field, typed, chosen, options, combo, lookup }) {
  if (norm(text) === norm(options.length ? chosen : typed)) return true;
  if (field.key !== AUTHORIZATION || !(options.length || combo)) return false;
  const yesNo = lookup.authorization ? lookup.authorization(text) : lookup.means?.(AUTHORIZATION, text);
  if (yesNo !== 'Yes' && yesNo !== 'No') return false;
  return options.length ? pickOption(yesNo, options, { strict: true }) === chosen : comboPickFits(yesNo, typed, field.label);
}

/**
 * checkSessionAnswer({ field, value, source, lookup, eeo }) -> { ok: true, value, source } with value the option text
 * it picks, or { ok: false, reason }. lookup = { saved(key), profile(key), cvText, ruleValue(field), sensitive(field),
 * means(key, text), authorization(text), knownKey(label), canonicalKey(label), keyNames(key),
 * sameQuestion(question, label) }; means gives the option a saved answer stands for on a combobox read with no options
 * (the caller's authorizationYesNo), or null; authorization gives the Yes or No a worded work authorization plainly says, or null; knownKey gives the field key
 * of a wording the caller knows, or null; canonicalKey gives a question's canonical screening key, or null; keyNames
 * gives the other names a field key's answer is saved under; sameQuestion says whether two wordings ask the same work
 * authorization or sponsorship question. Without them the check refuses more, never less. eeo is the caller's EEO key for
 * the label. asker names who a refusal says to ask (each repo passes its own wording).
 */
export function checkSessionAnswer({ field = {}, value, source, lookup = {}, eeo = null, asker = 'the user' } = {}) {
  const name = fieldName(field);
  const refuse = (rule) => ({ ok: false, reason: `${name}: ${rule}` });
  const src = typeof source === 'string' ? parseSource(source) : source && SOURCE_KINDS.includes(source.kind) ? source : null;
  if (!src) return refuse('unknown source; use saved:<key>, profile:<key>, cv, rule:<category>, handling:<category> or user');
  if (lookup.sensitive?.(field)) return refuse('sensitive question; only the user answers it, on the form');
  // A group whose own question the read did not find (questionRead: false, or a choice group named by one of its own
  // options) is guarded like a protected question: its name is no question, so no saved answer, rule or handling
  // grounds it. A select whose placeholder repeats its label is named by its own label and is not guarded for it.
  const unread = questionNotRead(field);
  if (unread && src.kind !== 'user') return refuse("the read did not find this group's own question; only the user's answer on this form is taken (source user)");
  const guarded = isProtectedQuestion(field.label) || Boolean(eeo) || unread;
  // The saved EEO answer to this question is grounded: eeo.<item> must be the item the caller's EEO key names.
  const eeoItem = String(eeo ?? '').replace(/^eeo\./, '');
  const savedEeo = src.kind === 'saved' && Boolean(eeoItem) && src.key === `eeo.${eeoItem}`;
  if (guarded && src.kind !== 'user' && !savedEeo) {
    return refuse("protected question; only the user's answer on this form is taken (source user). An exact saved answer fills by code when the plan is built (fill-plan)");
  }
  const canonical = lookup.canonicalKey?.(field.label) ?? null;
  // A field with no key of its own, or one that only names a saved question, takes the key of its known wording.
  const learned = questionOf(field.key);
  if (!field.key || learned !== undefined) field = { ...field, key: lookup.knownKey?.(field.label) ?? null };
  const typed = String(value ?? '').trim();
  const options = optionList(field.options);
  let chosen = typed;
  if (options.length) {
    chosen = pickOption(typed, options, { strict: guarded });
    if (chosen === null) return refuse('not one of the options the field offers');
  }
  const kind = String(field.kind ?? field.type ?? '').toLowerCase();
  // The saved answer's meaning is read by the field's own key (or known wording) only: an unkeyed question
  // ("Will you require sponsorship?") read by the saved answer's key (work_authorization) would take "US citizen" as Yes. With no field key only the exact
  // or strict text match counts.
  const combo = kind === 'combobox' && !options.length ? { question: field.label, means: (text) => (field.key ? lookup.means?.(field.key, text) ?? null : null) } : null;
  const max = Number(field.maxlength ?? field.maxLength);
  if (Number.isFinite(max) && max > 0 && chosen.length > max) return refuse(`longer than the field's ${max}-character limit`);
  switch (src.kind) {
    case 'saved':
    case 'profile': {
      // Checked from three sides, since no word list catches every wording: what the label asks, what the cited key holds
      // and the field's own key. A refusal there names no saved key: another key's answer means the opposite.
      // "Which region would you like to work in?" takes the saved text word for word ("No preference"), though it opens like
      // a no; text about a visa or work authorization is never an ordinary answer to a question that names work and a country.
      const found = lookup[src.kind]?.(src.key);
      const open = OPEN_LABEL.test(norm(field.label)) && !STATUS.test(norm(field.label));
      const worded = !AUTH_VOCABULARY.test(norm(chosen)) && (!saysYesNo(chosen, null) || (open && !saysYesNo(chosen, found)));
      const auth = !savedEeo && (isAuthQuestion(field.label, canonical, worded) || isAuthAnswerKey(src.key) || isAuthAnswerKey(field.key));
      const refuseSaved = auth ? () => refuse(`a work authorization, sponsorship or citizenship question takes only its own saved answer; ask ${asker} (source user)`) : refuse;
      if (asText(found) === null) return refuseSaved(`${src.kind}:${src.key} holds no answer`);
      const question = questionOf(src.key);
      const facts = { field, learned, chosen, found, auth, open, worded, canonical, lookup };
      if (!savedEeo && !(question === undefined ? namedKeyFits(src.key, facts) : questionFits(question, facts))) {
        return refuseSaved(`a saved answer to another question; ask ${asker} (source user)`);
      }
      // An answer of no known kind (location.visa_status) grounds only its own text, never read by its first word.
      const ownText = keyKind(src.key) === OTHER_AUTH;
      const wordedAuth = keyKind(src.key) === AUTH_KEYS && !['yes', 'no'].includes(norm(asText(found)));
      const matches = ownText ? norm(asText(found)) === norm(chosen)
        : wordedAuth ? sameAuthorization(asText(found), { field, typed, chosen, options, combo, lookup })
          : sameAnswer(found, typed, chosen, options, guarded, combo);
      if (!matches) return refuseSaved(`does not match ${src.kind}:${src.key}`);
      break;
    }
    case 'cv': {
      if (TRAP_Q.test(norm(field.label))) return refuse('a question only the user answers (criminal record, salary history and the like); cv is never its source');
      if ([typed, chosen].some((v) => ['yes', 'no', 'decline', 'unsure'].includes(polarity(norm(v))))) return refuse('a yes/no answer is never grounded in cv.md; use the saved answer or the user');
      const cv = ` ${norm(lookup.cvText)} `;
      const hit = [typed, chosen].map(norm).some((v) => v.length >= 4 && cv.includes(` ${v} `));
      if (!hit) return refuse('not found in cv.md as a whole word or phrase of 4 or more characters');
      break;
    }
    case 'rule':
      if (!sameAnswer(lookup.ruleValue?.(field), typed, chosen, options, guarded)) return refuse(`does not match the saved rule ${src.key}`);
      break;
    case 'handling':
      // Only a fixed handling answer the user saved for this category grounds a value; an instruction never does.
      if (!sameAnswer(lookup.handlingValue?.(field, src.key), typed, chosen, options, guarded)) return refuse(`does not match the saved handling ${src.key}`);
      break;
    default:
      if (!chosen) return refuse('empty answer');
  }
  return { ok: true, value: chosen, source: src };
}

/**
 * markSession(plan, labels, at) -> a new plan whose session is { changed: true, at, fields }: the labels of every field
 * a session write changed, never values. A previous session.commit is dropped, so an approval given before this write
 * no longer covers the plan; the submit side reads only this key.
 */
export function markSession(plan, labels = [], at) {
  const fields = [];
  for (const raw of [...(plan?.session?.fields ?? []), ...labels]) {
    const label = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (label && !fields.includes(label)) fields.push(label);
  }
  return { ...plan, session: { changed: true, at, fields } };
}

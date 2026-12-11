// Free job-text filters that run before any model call. Each rule reads only the posting text and the student's config
// and returns its rule name when the posting cannot fit, so a row the student could never take costs no tokens. The
// rules are conservative: a phrase that only prefers a qualification never fails a row.
import { seniorityAbove } from './shared/job-filters.mjs';
import { metroOf } from './shared/metros.mjs';

const PREFERRED = /\b(preferred|a plus|nice to have|bonus|ideally|desired)\b/i;

const sentences = (text) => String(text ?? '').split(/(?<=[.!?;])\s+|\n+/);

// Requirement forms only: "N+ years", "at least / minimum (of) N years", "N or more years", "requires N years" and an
// "N-M years of experience" range. Company blurbs ("over 20 years of experience serving", "for 10 years", "a team with
// 10+ years", "founded") and ages ("18 years of age") are not requirements.
const YEARS_FORMS = [
  /\b(\d{1,2})\s*\+\s*years?\b/gi,
  /\b(?:at least|minimum(?: of)?|min\.)\s+(\d{1,2})\s+years?\b/gi,
  /\b(\d{1,2})\s+or more years?\b/gi,
  /\brequires?\s+(\d{1,2})\s+years?\b/gi,
  /\b(\d{1,2})\s*(?:-|to)\s*\d{1,2}\s+years?\s+(?:of\s+)?(?:[\w-]+\s+){0,4}?experience\b/gi,
];
const BLURB_SENTENCE = /\b(founded|in business|serving|track record|our history|since \d{4})\b/i;
const BLURB_BEFORE = /\b(team|company|organization|firm|group|we|our|us|has|over|for)\b[^.]{0,30}$/i;
// Years other people hold are not asked of the student: "mentored by engineers with 10+ years", "work alongside senior
// staff who have 8+ years". They count as someone else's only in a mentoring frame (mentored, coached, led... by;
// alongside; learn from; work with) or as "<staff noun> who have" with no reader-facing requirement word before it, so
// "Qualifications: Software engineers with 4+ years", "Applicants should be engineers with 5+ years" and "Data
// scientists with 3+ years ... are encouraged to apply" stay requirements. A requirement verb before them still wins.
// "Alongside" and "work(ing) with" frame other people only when a people word follows: "working with large datasets,
// having 5+ years" and "working with cross-functional teams with 5+ years" are the reader's own requirement.
const PEOPLE_NEXT = String.raw`(?=[^.]{0,40}\b(?:engineers?|staff|mentors?|colleagues|teammates|peers|experts|veterans|professionals|scientists|leaders|managers|developers|researchers)\b)`;
const MENTOR_FRAME = new RegExp(String.raw`\b(?:(?:(?:mentor(?:ed|s)?|coach(?:ed|es)?|led|supervised|guided|trained|taught|surrounded) by|learn(?:ing)? from)\b|(?:alongside|work(?:ing)? with)\b${PEOPLE_NEXT})[^.]{0,40}\b(with|who have|who bring|having)\s+(?:over\s+|more than\s+)?$`, 'i');
const HOLDER_BEFORE = /\b(engineers|staff|colleagues|teammates|peers|experts|veterans|professionals|scientists|leaders|managers)\b[^.]{0,30}\b(who have|who bring)\s+(?:over\s+|more than\s+)?$/i;
const ASKED_OF_READER = /\b(qualifications?|ideal|should be|applicants?|candidates?|minimum|preferred|you)\b/i;
const othersHold = (before) => MENTOR_FRAME.test(before) || (HOLDER_BEFORE.test(before) && !ASKED_OF_READER.test(before));
// A requirement verb just before the number outweighs a blurb word ("We require 15+ years", "We are looking for 5+
// years", "Requirements for this role: 5+ years").
const ASKS_BEFORE = /\b(require[sd]?|requirements?|looking for|seek(ing)?|need(ed|s)?|want|expect|must have|should have|you have|you bring)\b[^.]{0,20}$/i;
const NOT_EXPERIENCE = /^[^.]{0,12}\byears?\s+(of age|old|remaining|left)\b/i;
// What the years are about, read from the few words after "years": school, study, commitment and residency years are not
// experience; an experience word counts; "N+ years of <skill>" (or in, as, at a role or setting) counts in a requirement
// sentence.
const YEARS_TAIL = /^[^.;,()]{0,60}/;
const STUDY_TAIL = /\b(study|studies|coursework|college|undergraduate|university|school|program|commitment|degree|enrolled|remaining|graduation|eligibility|residen\w*|lived|living|citizen\w*|age|old)\b|\bin the (us|u\.s\.|united states|country)\b/i;
const EXPERIENCE_TAIL = /^\s*(?:of\s+)?(?:[\w'+#./-]+\s+){0,4}?(experience|industry|professional|work|hands-on|relevant)\b/i;
const REQUIREMENT_SENTENCE = /\b(requir\w*|qualifications?|must|minimum|at least|need(ed|s)?|you have|you bring|should have|looking for|seek\w*|expect\w*)\b/i;

function aboutExperience(sentence, tail) {
  const words = YEARS_TAIL.exec(tail)?.[0] ?? '';
  if (STUDY_TAIL.test(words)) return false;
  if (EXPERIENCE_TAIL.test(words)) return true;
  return /^\s*(of|in|as|at|with|doing|working)\s+\S/i.test(words) && REQUIREMENT_SENTENCE.test(sentence);
}

// Highest number of years of experience a requirement sentence asks for, ignoring preferred qualifications, company
// blurbs and years of study.
export function requiredYears(text) {
  let max = 0;
  for (const s of sentences(text)) {
    if (PREFERRED.test(s) || BLURB_SENTENCE.test(s)) continue;
    for (const re of YEARS_FORMS) {
      for (const m of s.matchAll(re)) {
        const before = s.slice(0, m.index);
        if (((BLURB_BEFORE.test(before) || othersHold(before)) && !ASKS_BEFORE.test(before)) || NOT_EXPERIENCE.test(s.slice(m.index))) continue;
        if (!/experience$/i.test(m[0]) && !aboutExperience(s, s.slice(m.index + m[0].length))) continue;
        max = Math.max(max, Number(m[1]));
      }
    }
  }
  return max;
}

const DEGREE_RANK = { bachelor: 1, master: 2, doctorate: 3 };
const DEGREE_REQ = [
  ['doctorate', /\b(ph\.?d\.?|doctorate|doctoral degree)\b[^.]{0,40}\b(required|must have)\b|\b(requires?|must have)\b[^.]{0,40}\b(ph\.?d\.?|doctorate)\b/i],
  ['master', /\b(master'?s|m\.s\.|mba)\b[^.]{0,40}\b(required|must have)\b|\b(requires?|must have)\b[^.]{0,40}\b(master'?s|mba)\b/i],
];
// "Bachelor's or Master's", "or equivalent", "or related experience": the sentence accepts more than one path.
const DEGREE_ALTERNATIVE = /\bor\b|\bequivalent\b/i;

// Scans sentences for a required degree; preferred and either/or sentences are skipped.
export function requiredDegree(text) {
  for (const s of sentences(text)) {
    if (PREFERRED.test(s) || DEGREE_ALTERNATIVE.test(s)) continue;
    for (const [level, re] of DEGREE_REQ) if (re.test(s)) return level;
  }
  return null;
}

// "Open until this position is filled", "reviewed until the position has been filled", "open until a candidate is
// selected or this position has been filled" and "filled on a rolling basis" describe a live posting: a closing word
// after until, unless, once or when (also through an "or"/"and" back to an earlier until or unless in the sentence), or
// "filled" followed by a rolling or timing phrase, does not close it. "Closed until further notice" is still closed.
const NOT_CLOSED_BEFORE = String.raw`(?<!\b(?:until|till|unless|once|when|after|before|if)\s+(?:the\s+|this\s+)?)(?<!\b(?:until|unless)\b[^.]{0,80}\b(?:or|and)\s+(?:the\s+|this\s+)?)`;
export const CLOSED = new RegExp(String.raw`${NOT_CLOSED_BEFORE}\b(no longer accepting applications|this (job|position|posting) (has been|is) (closed|filled(?!\s+(on a rolling|as soon|as applications|once|when)))|posting has expired|applications (are|have) closed|position has been filled)\b`, 'i');

const REMOTE = /\b(remote|work from home|anywhere)\b/i;
const ONSITE_ONLY = /\b(on-?site only|must (work|be) on-?site|fully on-?site|in-office five days|(on-?site|in[- ]office) (5|five) days( a week| per week)?)\b|\bno remote( work| option)?(?=\s*([.;,)]|$))/im;
const STATES = {
  AL: 'alabama', AK: 'alaska', AZ: 'arizona', AR: 'arkansas', CA: 'california', CO: 'colorado', CT: 'connecticut', DE: 'delaware',
  DC: 'district of columbia', FL: 'florida', GA: 'georgia', HI: 'hawaii', ID: 'idaho', IL: 'illinois', IN: 'indiana', IA: 'iowa',
  KS: 'kansas', KY: 'kentucky', LA: 'louisiana', ME: 'maine', MD: 'maryland', MA: 'massachusetts', MI: 'michigan', MN: 'minnesota',
  MS: 'mississippi', MO: 'missouri', MT: 'montana', NE: 'nebraska', NV: 'nevada', NH: 'new hampshire', NJ: 'new jersey',
  NM: 'new mexico', NY: 'new york', NC: 'north carolina', ND: 'north dakota', OH: 'ohio', OK: 'oklahoma', OR: 'oregon',
  PA: 'pennsylvania', RI: 'rhode island', SC: 'south carolina', SD: 'south dakota', TN: 'tennessee', TX: 'texas', UT: 'utah',
  VT: 'vermont', VA: 'virginia', WA: 'washington', WV: 'west virginia', WI: 'wisconsin', WY: 'wyoming',
};
const STATE_BY_NAME = new Map(Object.entries(STATES).map(([code, name]) => [name, code]));
// Big cities written without a state; a whole-string match only, so "NYC metro" stays a region. A city name shared by
// two states (Portland) is left out, so it stays an unknown name and passes.
const CITY_STATE = new Map([
  ['new york city', 'NY'], ['nyc', 'NY'], ['manhattan', 'NY'], ['brooklyn', 'NY'], ['san francisco', 'CA'], ['los angeles', 'CA'],
  ['san diego', 'CA'], ['san jose', 'CA'], ['seattle', 'WA'], ['boston', 'MA'], ['chicago', 'IL'], ['austin', 'TX'],
  ['dallas', 'TX'], ['houston', 'TX'], ['atlanta', 'GA'], ['denver', 'CO'], ['miami', 'FL'], ['philadelphia', 'PA'],
  ['pittsburgh', 'PA'], ['phoenix', 'AZ'], ['minneapolis', 'MN'], ['detroit', 'MI'], ['nashville', 'TN'],
  ['washington dc', 'DC'], ['washington, dc', 'DC'], ['washington d.c.', 'DC'],
]);

// The US state one place names ("Austin, TX", "Texas", "Seattle"), or null when it is a country, region or unknown name.
function stateOf(place) {
  const s = String(place ?? '').trim().replace(/\s+/g, ' ');
  const low = s.toLowerCase().replace(/[.]$/, '');
  if (CITY_STATE.has(low)) return CITY_STATE.get(low);
  if (STATE_BY_NAME.has(low)) return STATE_BY_NAME.get(low);
  const coded = /,\s*([A-Za-z]{2})(?:\s+\d{5})?$/.exec(s)?.[1]?.toUpperCase();
  if (coded && STATES[coded]) return coded;
  const named = /,\s*([A-Za-z ]+)$/.exec(s)?.[1]?.trim().toLowerCase();
  return named && STATE_BY_NAME.has(named) ? STATE_BY_NAME.get(named) : null;
}

// Places in one posting location: split on ; | / & and a lowercase "or" or "and" (an upper-case OR is Oregon), and on a
// comma that follows a state, as a two-letter code or a full name ("Austin, TX, Seattle, WA", "Austin, Texas, Seattle,
// Washington"). A part still holding two states is not understood, so the rule passes it.
const titleCase = (name) => name.replace(/\b[a-z]/g, (c) => c.toUpperCase());
const STATE_NAMES = Object.values(STATES).flatMap((n) => [n, titleCase(n)]).join('|');
const PLACE_SPLIT = new RegExp(`\\s*(?:;|\\||\\/|\\bor\\b|\\band\\b|&)\\s*|(?<=,\\s*(?:[A-Za-z]{2}|${STATE_NAMES}))\\s*,\\s*`);
const STATE_CODE = new RegExp(`,\\s*(?:[A-Z]{2}|${STATE_NAMES})\\b`, 'g');

// Countries and regions a remote posting's location cell can limit it to. US names count as the United States.
const COUNTRIES = [
  // A bare "US" counts only in capitals, so "join us" names no country.
  ['US', { test: (t) => /\b(?:US|U\.S\.A?\.?)(?![\w.])/.test(t) || /\b(?:usa|united states|(?<!(?:latin|north|south|central) )america)\b/i.test(t) }],
  ['Canada', /\bcanada\b/i],
  ['United Kingdom', /\b(uk|u\.k\.|united kingdom|england|scotland|great britain|britain)\b/i],
  ['Ireland', /\bireland\b/i],
  ['Mexico', /\bmexico\b/i],
  ['Brazil', /\bbrazil\b/i],
  ['Argentina', /\bargentina\b/i],
  ['Colombia', /\bcolombia\b/i],
  ['India', /\bindia\b/i],
  ['Pakistan', /\bpakistan\b/i],
  ['Philippines', /\bphilippines\b/i],
  ['Germany', /\bgermany\b/i],
  ['France', /\bfrance\b/i],
  ['Spain', /\bspain\b/i],
  ['Portugal', /\bportugal\b/i],
  ['Netherlands', /\b(netherlands|holland)\b/i],
  ['Poland', /\bpoland\b/i],
  ['Romania', /\bromania\b/i],
  ['Ukraine', /\bukraine\b/i],
  ['Israel', /\bisrael\b/i],
  ['Australia', /\baustralia\b/i],
  ['Singapore', /\bsingapore\b/i],
  ['Japan', /\bjapan\b/i],
  ['Nigeria', /\bnigeria\b/i],
  ['South Africa', /\bsouth africa\b/i],
  ['Europe', /\b(europe|emea|eu)\b/i],
  ['Latin America', /\b(latam|latin america)\b/i],
  ['Asia Pacific', /\b(apac|asia pacific)\b/i],
];
// A US state or region name ("New Mexico", "New England") names the United States, never the country inside it, and
// "North America" or "the Americas" names both the United States and Canada.
const US_PLACES = new RegExp(`\\b(?:${Object.values(STATES).join('|')}|new england|midwest|pacific northwest)\\b`, 'gi');
const NORTH_AMERICA = /\b(?:north america|the americas|americas)\b/i;
function countriesIn(text) {
  const t = String(text ?? '').replace(US_PLACES, ' USA ').replace(NORTH_AMERICA, ' USA, Canada ');
  return COUNTRIES.filter(([, re]) => re.test(t)).map(([name]) => name);
}

// A remote posting limited to countries none of the student's locations name: a US city or state names the United
// States. A remote posting that names no country, names one the student lists, or a list that names no country at all
// (only "Remote") is no mismatch.
function remoteCountryMismatch(place, locations) {
  const posted = countriesIn(place);
  if (!posted.length) return false;
  const named = new Set(locations.flatMap((l) => [...countriesIn(l), ...(stateOf(l) ? ['US'] : [])]));
  return named.size > 0 && !posted.some((c) => named.has(c));
}

// A posting place shares a metro with a listed place (lib/shared/metros.mjs plus the config's metro extras).
function sameMetro(places, locations, metroExtra) {
  const listed = new Set(locations.map((l) => metroOf(l, metroExtra)).filter(Boolean));
  return places.some((p) => listed.has(metroOf(p, metroExtra)));
}

// A located posting fails only on a clear mismatch: every place the student listed is a US state or city, every place
// the posting names is a US state or city, none of them shares a state or a metro, and the posting is not remote. A
// multi-city posting is read as all of its places. Countries ("United States"), regions ("Bay Area", "NYC metro") and
// unknown names on either side pass. A posting in another city of a listed state passes too: that is for the model to
// weigh. A remote posting fails only when its location limits it to a country the student's locations do not name
// ("Remote - Canada" for a student who lists US places). metroExtra: { metro name: [cities] } from config.
export function locationMismatch(rowLocation, jobText, locations = [], { metroExtra = {} } = {}) {
  if (!locations.length) return null;
  const wantRemote = locations.some((l) => REMOTE.test(l));
  const wantsOnlyRemote = locations.every((l) => REMOTE.test(l));
  const place = String(rowLocation ?? '').trim();
  const postingRemote = REMOTE.test(place) || (REMOTE.test(jobText ?? '') && !ONSITE_ONLY.test(jobText ?? ''));
  if (wantsOnlyRemote && ONSITE_ONLY.test(jobText ?? '')) return 'work mode';
  if (REMOTE.test(place) && remoteCountryMismatch(place, locations)) return 'location';
  if (!place || /^unknown$/i.test(place) || postingRemote) return null;
  if (wantRemote && !ONSITE_ONLY.test(jobText ?? '')) return null;
  const listed = locations.filter((l) => !REMOTE.test(l)).map(stateOf);
  if (!listed.length || listed.includes(null)) return null;
  const places = place.split(PLACE_SPLIT).map((p) => p?.trim()).filter(Boolean);
  if (places.some((p) => (p.match(STATE_CODE) ?? []).length > 1)) return null;
  const posted = places.map(stateOf);
  if (!posted.length || posted.includes(null)) return null;
  if (sameMetro(places, locations, metroExtra)) return null;
  return posted.some((st) => listed.includes(st)) ? null : 'location';
}

// A keyword as a plain whole word or phrase, case-insensitive: 'java' never matches 'javascript', and no regex is needed
// (the personal rule).
const keywordRe = (word) => new RegExp(`(^|[^a-z0-9])${String(word).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`, 'i');
const anyKeyword = (words, text) => words.some((w) => String(w ?? '').trim() && keywordRe(w).test(text ?? ''));
// A dealbreaker is a regex in config/student.yml ("commission[- ]only", "night shift|nights only"); it must match as
// whole words, so 'java' never fires on 'JavaScript'. Shared with scripts/prefilter.mjs so both steps agree.
export const anyDealbreaker = (patterns, text) =>
  (patterns ?? []).some((p) => String(p ?? '').trim() && new RegExp(`(^|[^a-z0-9])(?:${p})($|[^a-z0-9])`, 'i').test(text ?? ''));

// The first failing rule for one posting, or null. student = { experienceYears, degree, locations, never, mustHave }; a
// null degree skips the degree rule.
export function jdRule({ text, location }, student = {}) {
  if (CLOSED.test(text ?? '')) return 'closed';
  const years = requiredYears(text);
  if (years && years >= (student.experienceYears ?? 0) + 3) return 'years';
  const degree = requiredDegree(text);
  if (degree && DEGREE_RANK[student.degree] && DEGREE_RANK[degree] > DEGREE_RANK[student.degree]) return 'degree';
  const place = locationMismatch(location, text, student.locations, { metroExtra: student.metroExtra });
  if (place) return place;
  if (anyDealbreaker(student.never, text)) return 'never keyword';
  if ((student.mustHave ?? []).length && !anyKeyword(student.mustHave, text)) return 'must-have keyword';
  return null;
}

// degree is the config's optional level; unset (or absent) turns the degree rule off. metroExtra adds metros the shared
// table lacks (config metro_extra).
export const studentFromConfig = (config = {}) => ({
  experienceYears: config.experience_years ?? 0,
  degree: DEGREE_RANK[config.degree] ? config.degree : null,
  locations: config.locations ?? [],
  never: config.dealbreakers ?? [],
  mustHave: config.must_have ?? [],
  metroExtra: config.metro_extra ?? {},
  maxSeniority: config.job_prefs?.max_seniority ?? 'any',
});

// The level facts of one posting for the likelihood level part (lib/shared/likelihood.mjs levelPart): the student's own
// years and degree beside the years and degree the posting requires, and whether its title sits above the level the
// student targets (only when job_prefs.max_seniority is entry). A posting that states no years, no degree and no title
// above that level gives null, so the level part stays unknown and a legacy TRIAGE fit is written unchanged.
export const levelFacts = ({ text = '', title = '' } = {}, student = {}) => {
  const facts = {
    ownYears: student.experienceYears ?? 0,
    requiredYears: requiredYears(text),
    degree: student.degree ?? null,
    requiredDegree: requiredDegree(text),
    seniorityAbove: Boolean(seniorityAbove(title, student.maxSeniority)),
  };
  return !facts.requiredYears && !facts.requiredDegree && !facts.seniorityAbove ? null : facts;
};

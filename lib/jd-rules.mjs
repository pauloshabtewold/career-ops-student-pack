// Free job-text filters that run before any model call. Each rule reads only the posting text and the student's config
// and returns its rule name when the posting cannot fit, so a row the student could never take costs no tokens. The
// rules are conservative: a phrase that only prefers a qualification never fails a row.
import { closedNotice, freeRuleNote, seniorityAbove } from './shared/job-filters.mjs';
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
// staff who have 8+ years", "works with a senior engineer with 8+ years", "shadow attorneys with 10+ years", "report to a
// Director with 12+ years", "sit with underwriters averaging 6+ years", "collaborate with product managers (5+ years)".
// They count as someone else's only in a mentoring frame (mentored, coached, led... by; learn from) or a working frame
// (alongside; work, collaborate, partner or sit with; shadow; report to) whose people word the years attach to with no
// comma between, or as "<staff noun> who have" with no reader-facing requirement word before it. So "Qualifications:
// Software engineers with 4+ years", "Applicants should be engineers with 5+ years", "Data scientists with 3+ years ...
// are encouraged to apply", "working with large datasets, having 5+ years", "working with cross-functional teams with 5+
// years" and "working with engineers and product managers, with 3+ years" stay the reader's own requirement. A
// requirement verb before them still wins.
const PEOPLE = String.raw`(?:engineer|staff|mentor|colleague|teammate|peer|expert|veteran|professional|scientist|leader|manager|developer|researcher|attorney|lawyer|underwriter|director|analyst|accountant|designer|specialist|consultant|supervisor|architect|executive|nurse|physician|clinician)s?`;
const BY_FRAME = String.raw`(?:(?:mentor(?:ed|s)?|coach(?:ed|es)?|led|supervised|guided|trained|taught|surrounded) by|learn(?:ing)? from)\b[^.]{0,40}`;
const WITH_FRAME = String.raw`(?:alongside|(?:work(?:s|ing)?|collaborat(?:e|es|ing)|partner(?:s|ing)?|sit(?:s|ting)?)\s+(?:with|alongside|next to)|shadow(?:s|ing)?|report(?:s|ing)?\s+to)\b[^.,;]{0,40}?\b${PEOPLE}\b[^.,;(]{0,20}`;
const MENTOR_FRAME = new RegExp(String.raw`\b(?:${BY_FRAME}|${WITH_FRAME})(?:\b(?:with|who have|who bring|who average|having|averaging|bringing)\s+(?:over\s+|more than\s+)?|\(\s*)$`, 'i');
// "<people> who have N+ years" reads as other people's years only for the staff nouns a posting uses for a team the
// reader joins ("partners who average 20+ years", "mentors bringing 10+ years"); a role noun ("Designers who have 3+
// years", "Nurses who have 2+ years") is a bulleted requirement.
const HOLDER_BEFORE = /\b(engineers|staff|colleagues|teammates|peers|experts|veterans|professionals|scientists|leaders|managers|partners|mentors)\b[^.]{0,30}\b(who have|who bring|who average|averaging|bringing)\s+(?:over\s+|more than\s+)?$/i;
// "You" asks the reader only as the subject of being or having ("you are", "you should be"): "you will support account
// managers who have 5+ years" asks nothing of the reader.
const ASKED_OF_READER = /\b(qualifications?|ideal|should be|applicants?|candidates?|minimum|preferred|you(?:'re|\s+are|\s+should|\s+must))\b/i;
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
// Years that name the readers a sentence sends elsewhere state no requirement of this posting: "If you have 3+ years of
// experience, please apply to our Software Engineer II opening instead", "Professionals with 5+ years ... should visit
// our experienced hire page", "Candidates with 4+ years ... will be considered for a more senior role". The years must
// sit in that conditional or subject phrase: "Senior Engineer: 7+ years of experience required (see the engineering
// page for team info)" and "6+ years building native apps instead of hybrid web apps" still ask for them.
// The reader-address forms count too: "those of you with", "if you bring", "if you've got", "candidates who have". The
// redirect must sit in the same clause as the years (up to a semicolon or a spaced dash; a dash right after the years
// phrase opens the redirect itself, as in "5+ years of experience - see our lateral hiring page") and the words between
// the years and the redirect must not call them required: "Candidates who have 5+ years of experience are required; see
// our benefits page" still asks for them. A must or required that governs the redirect verb ("you must apply through our
// experienced hire portal instead", "are required to apply via our experienced hires page instead") asks nothing of this
// posting. The redirect must name another role or level (instead, senior, experienced, lateral, other): "Candidates
// having 4+ years ... should apply through our online portal" points to where to apply for this role.
const REDIRECT_HOLDER = /\b(?:if you(?:['\u2019]ve got| have got| have| bring| already have| possess)|(?:candidates|professionals|applicants|graduates|those|people|anyone|engineers|hires)(?:\s+of\s+you)?\s+(?:with|who have|who bring|having)|experienced (?:hires|candidates|professionals))\b[^.]{0,40}$/i;
const REDIRECT = /\binstead\b|\b(?:considered|eligible) for (?:an?|our) (?:more )?(?:senior|experienced)\b|\b(?:visit|see|check|explore|browse|apply (?:to|for|through)) (?:our|the) (?:[\w-]+\s+){0,3}?(?:page|site|portal|listings?|openings?|roles?|positions?)\b/i;
const REDIRECT_CLAUSE = /^[^;]*?(?=;|\s[-\u2013\u2014]\s|$)/;
const REQUIRED_HERE = /\b(?:required|requirement|must|mandatory|necessary)\b/i;
const DASH_AFTER_YEARS = /^\s*(?:of\s+(?:[\w'+#./-]+\s+){0,3}?experience\b)?\s*[-\u2013\u2014]\s/i;
const GOVERNS_REDIRECT = /\b(?:must|(?:required|mandatory|necessary)\s+to)\s+(?:also\s+)?(?:apply|visit|see|check|explore|browse|go|use)\b/gi;
const OTHER_LEVEL = /\b(?:instead|senior|experienced|lateral|other)\b/i;
const redirected = (after, years) => {
  const rest = after.slice(years.length);
  const dash = DASH_AFTER_YEARS.exec(rest);
  const clause = dash ? ' ' + (REDIRECT_CLAUSE.exec(rest.slice(dash[0].length))?.[0] ?? '') : REDIRECT_CLAUSE.exec(rest)?.[0] ?? '';
  const r = REDIRECT.exec(clause);
  return Boolean(r) && OTHER_LEVEL.test(clause) && !REQUIRED_HERE.test(clause.slice(0, r.index + r[0].length).replace(GOVERNS_REDIRECT, ' '));
};
const REQUIREMENT_SENTENCE = /\b(requir\w*|qualifications?|must|minimum|at least|need(ed|s)?|you have|you bring|should have|looking for|seek\w*|expect\w*)\b/i;

// A line that opens with the years ("6-8+ years in data engineering") names no requirement itself, so it counts only under
// a requirements heading; "25+ years at the forefront of fintech" under "About Acme" is a company line. Job text often
// comes with no bullets, and headings have no fixed wording ("Nice to haves", "What sets you apart", "More about us"), so
// a line with no bullet keeps the section open only when it reads like an item ("Strong SQL and Python skills"). Any other
// line ends it, which refuses nothing.
const OPENS_LINE = /^\s*(?:[-*\u2022\u00b7]\s*)?(?:\d{1,2}\s*(?:-|\u2013|to)\s*)?$/i;
const REQ_WORD = '(?:requirements?|qualifications?|experience|skills|education)';
const REQ_HEADING = new RegExp(`^(?:(?:minimum|basic|required|key|your|job) )?${REQ_WORD}(?: (?:and|&) ${REQ_WORD})?$|^what you(?:'ll| will)? (?:bring|need|have)$|^what we(?:'re| are) looking for$|^must[- ]haves?$|^(?:about you|who you are|you have|your profile|candidate profile|(?:the )?ideal candidate)$`);
const BULLET = /^[-*\u2022\u00b7\d]/;
const ITEM = new RegExp([
  String.raw`^(?:currently |actively )?(?:pursuing|enrolled|working toward)\b`,
  String.raw`^(?:an? |the )?(?:(?:bachelor|master|associate)(?:'?s)?\b|(?:bs|ba|ms|b\.s\.|b\.a\.|m\.s\.|ph\.?d\.?|mba|undergraduate|college|university|high school)(?:\/\w+)? (?:degree|diploma|student|in|or)\b|degree in\b)`,
  String.raw`^(?:(?:hands-on|prior|previous|relevant|practical|professional|working|basic|good|solid|strong|deep|advanced|some|demonstrated|proven) )*(?:experience|familiarity|familiar|knowledge|proficien\w+|expertise|skilled|fluen\w+|comfort\w*|understanding|background|coursework|interest|competen\w+) (?:with|in|of|using|working|building|writing)\b`,
  String.raw`^(?:(?:proven|demonstrated|strong) )?(?:ability|able|willing\w*|eligible|authorized) to\b`,
  String.raw`^(?:strong|solid|excellent|outstanding|proven|demonstrated|effective|good|great)\b(?! to have).*\b(?:skills?|communicat\w+|knowledge|understanding|abilit\w+|foundation|work ethic|attention to detail)$`,
].join('|'));
// A preferred list or an either/or line: what follows is not asked of everyone.
const NOT_ASKED = /\b(?:plus|prefer\w*|bonus|nice|(?:good|great)[- ]to[- ]have|helpful|optional|desir\w+|an asset|an advantage)\b|[\s,]or$/;
// Only the start of a line is read: no heading or item needs more, and a run of thousands of spaces would be slow to trim.
const LINE_CHARS = 400;
const headingText = (line) => line.slice(0, LINE_CHARS).replace(/\u2019/g, "'").replace(/^[\s#*_\-\u2022\u00b7]+|[\s*_:]+$/g, '').replace(/\s+/g, ' ');
const endsSection = (line) => {
  if (/^#|^\*\*.*\*\*:?$/.test(line)) return true;
  if (!line || BULLET.test(line)) return false;
  const words = headingText(line).toLowerCase().replace(/[.,;]$/, '');
  return /[:?]$/.test(line) || !ITEM.test(words) || NOT_ASKED.test(words);
};
// Each line of a job text with whether it stands under a requirements heading.
const requirementLines = (text) => {
  let isUnder = false;
  return String(text ?? '').split(/\n+/).map((raw) => {
    const line = raw.trim();
    if (REQ_HEADING.test(headingText(line).toLowerCase())) isUnder = true;
    else if (endsSection(line)) isUnder = false;
    return [raw, isUnder];
  });
};

function aboutExperience(isRequirement, tail) {
  const words = YEARS_TAIL.exec(tail)?.[0] ?? '';
  if (STUDY_TAIL.test(words)) return false;
  if (EXPERIENCE_TAIL.test(words)) return true;
  return /^\s*(of|in|as|at|with|doing|working)\s+\S/i.test(words) && isRequirement;
}

// Highest number of years of experience a requirement sentence asks for, ignoring preferred qualifications, company
// blurbs, redirects and years of study; a line opening with the years under a requirements heading asks too. The words before and after a number are read from a bounded window, so a
// sentence of thousands of numbers stays linear.
const YEARS_WINDOW = 200;
export function requiredYears(text) {
  let max = 0;
  for (const [s, isUnder] of requirementLines(text).flatMap(([line, under]) => sentences(line).map((x, i) => [x, under && i === 0]))) {
    if (PREFERRED.test(s) || BLURB_SENTENCE.test(s)) continue;
    const isRequirement = REQUIREMENT_SENTENCE.test(s);
    for (const re of YEARS_FORMS) {
      for (const m of s.matchAll(re)) {
        const before = s.slice(Math.max(0, m.index - YEARS_WINDOW), m.index);
        const after = s.slice(m.index, m.index + m[0].length + YEARS_WINDOW);
        if (((BLURB_BEFORE.test(before) || othersHold(before)) && !ASKS_BEFORE.test(before)) || NOT_EXPERIENCE.test(after)) continue;
        if (REDIRECT_HOLDER.test(before) && redirected(after, m[0])) continue;
        if (!/experience$/i.test(m[0]) && !aboutExperience(isRequirement || (isUnder && OPENS_LINE.test(before)), after.slice(m[0].length))) continue;
        max = Math.max(max, Number(m[1]));
      }
    }
  }
  return max;
}

const DEGREE_RANK = { bachelor: 1, master: 2, doctorate: 3 };
// A degree word that names a group a rule is about ("PhD candidates must have completed their qualifying exams", "MBA
// candidates must have one year remaining", "Master's students required to be available", "Doctoral degree holders
// must have obtained their degree") sets a rule for that group, not a degree for everyone; "PhD holders required" is
// still the ask.
const NOT_A_GROUP = String.raw`(?!\s+(?:students?|candidates?|holders?|applicants?|interns?|fellows?)\s+(?:must|should|will|need|(?:are\s+|is\s+)?required\s+to)\b)`;
const DEGREE_REQ = [
  ['doctorate', new RegExp(String.raw`\b(ph\.?d\.?|doctorate|doctoral degree)\b${NOT_A_GROUP}[^.]{0,40}\b(required|must have)\b|\b(requires?|must have)\b[^.]{0,40}\b(ph\.?d\.?|doctorate)\b`, 'i')],
  ['master', new RegExp(String.raw`\b(master'?s|m\.s\.|mba)\b${NOT_A_GROUP}[^.]{0,40}\b(required|must have)\b|\b(requires?|must have)\b[^.]{0,40}\b(master'?s|mba)\b`, 'i')],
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

// "Open until this position is filled", "reviewed until such time as the position has been filled", "close early if we
// receive many applications or the position has been filled", "in the event the position has been filled", "if the job
// posting has expired" and "filled on a rolling basis" describe a live posting: a closing phrase right after a condition
// (until, unless, once, when, whenever, after, before, if, upon, as soon as, until such time as, in the event), or after
// an "or"/"and" that follows a condition earlier in the same clause, does not close it; nor does "applications have
// closed" for an earlier cohort when the sentence says hiring is open now for a named term, year or cohort. "After
// careful review, the position has been filled", "If you applied, thank you, and the position has been filled" (a comma
// ends the condition, except one right before "or": "close early if we receive many applications, or the position has
// been filled" is the same live boilerplate), "Applications have closed for the 2026 Summer Internship", "... now hiring for other teams" and
// "not now accepting" are still closed. Present-tense "is filled" closes only at the end of its clause: "This position is
// filled." is a notice, "This position is filled at the GS-05 level" or "under Schedule A authority" says how a
// government job is filled. The notice may name the role, internship, opening, vacancy or requisition, or say "the job
// you are looking for is no longer available". The condition may govern any position: "once a position has been filled",
// "when each position has been filled", "if any position has been filled".
const CLOSED_LEAD = String.raw`(?:(?:the|this|a|an|each|any|every)\s+(?:job\s+)?)?`;
const NOT_CLOSED_BEFORE = String.raw`(?<!\b(?:until|till|unless|once|when|whenever|after|before|if|upon|as soon as|such time as|in the event(?: that)?)\s+${CLOSED_LEAD})(?<!\b(?:until|till|unless|once|when|whenever|if|in the event)\b(?:[^.,;]|,(?=\s+or\b)){0,80}\b(?:or|and)\s+${CLOSED_LEAD})`;
// One noun list for every notice form, and a present-tense "is (now) closed/filled" only at the end of its clause: "This
// position is filled - thank you" and "This position is now filled." are notices, "The vacancy is closed when 50
// applications have been received" and "This posting is closed at 5 p.m. on March 1" state when a live posting closes.
// "Closed until further notice", "until spring" or "to new applicants" is closed now.
// A notice that goes on to say the posting is live in some other way is no notice: hiring open now for a named term,
// year or cohort ("The position has been filled for Summer 2026; we are now accepting applications for Summer 2027"),
// a fill in past years ("has been filled internally in past years, so ... apply early"), the same role open elsewhere
// ("no longer available in Chicago, but is open in Denver"), only paper channels closed ("no longer accepting
// applications by mail; please apply online") and only internal applicants turned away ("Applications are closed to
// current employees"). "Applications have closed. We are now hiring for 2027." stays closed: the period ends the notice.
// A filled notice is live this way only when it names the term it was filled for first ("filled for Summer 2026; we are
// now accepting applications for Summer 2027"): "This position has been filled; we are now recruiting for upcoming
// openings" closes this posting. The same role open elsewhere takes a verb and a place ("but is open in Denver"), so
// "but available roles are listed on our careers page" is still a notice. "Remains open at our Denver office", "remains
// available for our Portland site" and "filled for this summer ... accepting applications for next summer" are live too.
const LATER_OPEN = String.raw`[^.]{0,60}\b(?<!\bnot\s)now (?:hiring|accepting|recruiting|open)\b(?![^.]{0,30}\bother\b)[^.]{0,40}\b(?:(?:19|20)\d\d|cohort|class|summer|fall|autumn|winter|spring|next|upcoming)\b`;
const NOW_OPEN_LATER = `(?!${LATER_OPEN})`;
const OWN_TERM = String.raw`\s+for\s+(?:the\s+(?:current\s+)?|this\s+)?(?:(?:summer|fall|autumn|winter|spring)\s+)?(?:(?:19|20)\d\d|summer|fall|autumn|winter|spring)\b`;
const FILLED_BEFORE = String.raw`(?![^.;]{0,30}\bin (?:past|previous|prior) (?:years?|cycles?|seasons?|terms?)\b)`;
// After "at" or "for", only a place counts ("at our Houston plant", "for the Columbus site"): "still open for the internal
// candidates", "available for the public to view" and "at the hiring manager's discretion" leave the notice closed.
const PLACE_NOUN = String.raw`(?:offices?|sites?|campus(?:es)?|locations?|plants?|branch(?:es)?|stores?|facilit(?:y|ies)|hubs?|headquarters|hq)\b`;
const OPEN_ELSEWHERE = String.raw`(?![^.;]{0,60}\bbut (?:it |(?:this|the|the same) (?:role|position|job|internship) )?(?:is|remains) (?:still )?(?:open|available) (?:in\b|(?:at|for) (?:our|the) (?:[\w-]+\s+){0,2}?${PLACE_NOUN}))`;
const PAPER_ONLY = String.raw`(?!\s+(?:by|via|through)\s+(?:(?:postal\s+)?mail|post|e-?mail|fax|paper|hand|in person)\b)`;
const INTERNAL_ONLY = String.raw`(?!\s+to\s+(?:current|internal|existing)\s+(?:employees|staff|associates|team members|candidates|applicants)\b)`;
const FILLED = String.raw`has been filled(?!${OWN_TERM}${LATER_OPEN})${FILLED_BEFORE}`;
const CLOSED_NOUN = String.raw`(?:job|position|posting|role|internship|opening|vacancy|requisition|opportunity)`;
const CLAUSE_ENDS = String.raw`(?=\s*(?:[.!;,()]|$|and\b|until\b|to\b|[-\u2013\u2014](?:\s|$)))`;
export const CLOSED = new RegExp(String.raw`${NOT_CLOSED_BEFORE}\b(no longer accepting applications${PAPER_ONLY}|(?:this|the) (?:job\s+)?${CLOSED_NOUN} (?:has been closed|${FILLED}|is (?:now\s+)?(?:closed|filled)${CLAUSE_ENDS}|is no longer (?:available|open)${OPEN_ELSEWHERE}|has expired)|${CLOSED_NOUN} you are (?:looking for|trying to apply (?:for|to)) (?:is no longer (?:available|open)${OPEN_ELSEWHERE}|has been (?:filled|closed))|posting has expired|applications (are|have) closed${INTERNAL_ONLY}${NOW_OPEN_LATER}|position ${FILLED})\b`, 'i');

// The line fetch-jd (upstream browser-extract.mjs) writes into the text when the ATS's own data says the posting is
// closed (Workday canApply false, SmartRecruiters active false, UltiPro OpportunityIsClosed, a filled Zoho record); fetch-jd
// still exits 0 with that text, so without this the closed posting reached the model. Only a whole line counts, so a
// sentence quoting it is not a notice.
export const FETCH_CLOSED = /^Applications closed \((?:canApply: false|active: false|OpportunityIsClosed: true|the career site shows the posting as filled)\)$/m;

const REMOTE = /\b(remote|work from home|anywhere)\b/i;
const ONSITE_ONLY = /\b(on-?site only|fully on-?site|in-office five days|(on-?site|in[- ]office) (5|five) days( a week| per week)?)\b|\bno remote( work| option)?(?=\s*([.;,)]|$))/im;
// "Must be on-site" makes a posting on-site only unless its sentence limits it to a bounded occasion: "must be on-site
// for the first week of orientation", "for the final presentation day", "for quarterly team meetings", "for a two-day
// kickoff" are trips a fully remote internship asks for. A weekly schedule ("for three days a week", "Monday through
// Friday"), the whole term ("for the duration of the 12-week program", "for all 10 weeks", "the full 12 weeks", "the
// whole summer") and day-to-day work are on-site work still. Full, whole or entire before a single day or week, or before
// days of orientation, onboarding or training ("two full days of orientation", "the whole week of onboarding", "the
// entire day of the kickoff"), names a trip, not the term.
const MUST_ONSITE = /\bmust (?:work|be) on-?site\b/i;
const ONSITE_OCCASION = /\b(?:for|during)\b[^.;]{0,60}?\b(?:(?:first|final|last|one|single|a|two|three|1|2|3)[- ](?:week|day)s?|meetings?|orientation|onboarding|presentations?|events?|offsites?|kick-?offs?|retreats?)\b|\b(?:quarterly|occasionally|occasional|once a|twice a|periodically|as needed)\b/i;
const ONSITE_WEEKLY = /\b(?:days?|times?)\s+(?:a|per|each|every)\s+week\b|\b(?:monday|daily|every day|each day)\b/i;
const NOT_TRAINING = String.raw`(?!\s+of\s+(?:orientation|onboarding|training)\b)`;
const ONSITE_TERM = new RegExp(String.raw`\b(?:all|each|every)\s+(?:of\s+the\s+)?(?:\d+[- ]?|the\s+)?(?:weeks?|days?|summer|term|program|internship|semester)\b|\b(?:entire|full|whole)\s+(?:\d+[- ]?(?:weeks?|months?)\b${NOT_TRAINING}|(?:of\s+the\s+)?(?:summer|term|program|internship|semester|co-?op)\b)|\bduration\b|\bday-to-day\b`, 'i');
const onsiteOnly = (text) => ONSITE_ONLY.test(text) || sentences(text).some((s) => MUST_ONSITE.test(s) && (!ONSITE_OCCASION.test(s) || ONSITE_WEEKLY.test(s) || ONSITE_TERM.test(s)));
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
export function countriesIn(text) {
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
  const postingRemote = REMOTE.test(place) || (REMOTE.test(jobText ?? '') && !onsiteOnly(jobText ?? ''));
  if (wantsOnlyRemote && onsiteOnly(jobText ?? '')) return 'work mode';
  if (REMOTE.test(place) && remoteCountryMismatch(place, locations)) return 'location';
  if (!place || /^unknown$/i.test(place) || postingRemote) return null;
  if (wantRemote && !onsiteOnly(jobText ?? '')) return null;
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
// A hit the posting negates in the same clause is no hit: "we do not offer unpaid positions", "not commission-only",
// "no security clearance required", "unpaid overtime is never expected", "clearance is not required". The clause ends
// at . ; , : ! ? or a line break, so "No relocation help; active clearance required" and "Unpaid, no stipend" still hit.
// The negator governs the hit directly: at most an offering verb, an article and two more words sit between ("do not
// offer unpaid", "no security clearance", "no active security clearance", "doesn't require an active security
// clearance", "not required to hold a clearance"). "No compensation for this unpaid
// position" and "no stipend and is unpaid" negate another noun, so the hit stands.
const NEGATED_BEFORE = /\b(?:no|not|never|without|don't|doesn't|won't|isn't|aren't)\s+(?:(?:offer|have|require|need|provide|hire|use|accept|involve)\w*\s+)?(?:to\s+(?:hold|have|obtain|possess)\s+)?(?:(?:a|an|any|the)\s+)?(?:[\w-]+\s+){0,2}$/i;
// A clause that turns the reader away for lacking the word is a requirement: "candidates without an active security
// clearance will not be considered", "no candidates will be considered without clearance", "please do not apply without
// an active Secret clearance", "not open to candidates without...", "...need not apply", "you cannot start without...",
// "unable to consider applicants without...", "applications without ... will be rejected", "should not apply", "do not
// submit an application without...", "not suitable for candidates without...", "this role cannot be filled without...".
// Without this the "without" negator plus two modifier slots reads those turn-away clauses as negations.
const EXCLUDES = /\bneed not apply\b|\b(?:do not|don't) apply\b|\bnot open to\b|\b(?:cannot|can't|can not|may not) (?:start|begin|be hired|be placed)\b|\b(?:will not|won't|cannot|can't|can not|will never|not) be (?:considered|accepted|eligible)\b|\b(?:no|none)\b[^.;,:!?\n]{0,30}\b(?:will|can|shall) be (?:considered|accepted|hired)\b|\b(?:ineligible|not eligible|disqualif\w*)\b|\bunable to (?:consider|hire|accept)\b|\b(?:will be|are|is) (?:rejected|declined|screened out)\b|\bshould not apply\b|\b(?:do not|don't) submit\b|\bnot suitable for\b|\b(?:cannot|can't|can not) be (?:filled|performed|considered)\b/i;
// A form field that says the word is not needed: "Security clearance: Not required", "Clearance required: No",
// "Security Clearance: None", "Clearance Level Required: None", "Clearance: No clearance required", "Weekend work: Not
// expected". Up to two label words follow the word, then a colon, one line break (the USAJOBS field layout) or a spaced
// dash ("Security clearance - not required"); the value must end its clause, so "Clearance: None at hire; must obtain
// a clearance" still hits on its second clearance.
const NEGATED_FIELD = /^(?:\s+[\w-]+){0,2}?\s*(?::|\s[-\u2013\u2014]|\n)\s*(?:not\s+(?:required|needed|necessary|applicable|expected)\b|(?:none(?:\s+(?:required|needed))?|no(?:\s+[\w-]+)?\s+(?:required|needed)|no|n\/a)(?=\s*(?:$|[.;,)\n])))/i;
const NEGATED_AFTER = /^[\w\s-]{0,30}?\b(?:(?:is|are|will be)\s+never|not\s+(?:required|needed|necessary|expected|offered))\b/i;
const CLAUSE_END = /[.;,:!?\n]/;
const unnegatedHit = (re, text) => {
  const t = String(text ?? '');
  for (const m of t.matchAll(re)) {
    const start = m.index + m.groups.pre.length;
    const end = m.index + m[0].length - m.groups.post.length;
    // A window around the hit, not the whole prefix: a long posting full of hits stays linear.
    // Dots inside an abbreviation ("No U.S. security clearance") end no clause.
    const before = t.slice(Math.max(0, start - 200), start).replace(/\b(?:[A-Za-z]\.){2,}/g, (a) => a.replace(/\./g, '_')).split(CLAUSE_END).pop();
    const after = t.slice(end, end + 200).split(CLAUSE_END)[0];
    if (NEGATED_FIELD.test(t.slice(end, end + 40))) continue;
    if (EXCLUDES.test(`${before} ${after}`)) return true;
    if (!NEGATED_BEFORE.test(before) && !NEGATED_AFTER.test(after)) return true;
  }
  return false;
};
// A dealbreaker is a regex in config/student.yml ("commission[- ]only", "night shift|nights only"); it must match as
// whole words, so 'java' never fires on 'JavaScript', and not in a clause that negates it. Shared with
// scripts/prefilter.mjs so both steps agree.
export const anyDealbreaker = (patterns, text) =>
  (patterns ?? []).some((p) => String(p ?? '').trim() && unnegatedHit(new RegExp(`(?<pre>^|[^a-z0-9])(?:${p})(?<post>$|[^a-z0-9])`, 'gi'), text));

// Every failing rule for one posting, in order. student = { experienceYears, degree, locations, never, mustHave }; a
// null degree skips the degree rule.
export function jdRules({ text, location }, student = {}) {
  const out = [];
  if (CLOSED.test(text ?? '') || FETCH_CLOSED.test(text ?? '')) out.push('closed');
  const years = requiredYears(text);
  if (years && years >= (student.experienceYears ?? 0) + 3) out.push('years');
  const degree = requiredDegree(text);
  if (degree && DEGREE_RANK[student.degree] && DEGREE_RANK[degree] > DEGREE_RANK[student.degree]) out.push('degree');
  const place = locationMismatch(location, text, student.locations, { metroExtra: student.metroExtra });
  if (place) out.push(place);
  if (anyDealbreaker(student.never, text)) out.push('never keyword');
  if ((student.mustHave ?? []).length && !anyKeyword(student.mustHave, text)) out.push('must-have keyword');
  return out;
}

// The first failing rule for one posting, or null.
export const jdRule = (posting, student = {}) => jdRules(posting, student)[0] ?? null;

// Which job-text rule hits are clear, so they fail a posting with no model call: the closed line fetch-jd writes from
// the ATS's own data or a sentence that is a closed notice and nothing else (shared closedNotice), a place the location
// cell alone names outside every listed place (a place mismatch that needed the text, such as an on-site reading
// for a job seeker who also lists Remote, is unclear), and a must-have word the text never names. The rest (any other closed wording,
// years, degree, an on-site requirement read from the text, a dealbreaker word) go to the model with a hint.
const CLEAR_JD_RULES = new Set(['location', 'must-have keyword']);
const cellOnlyPlace = (posting, student) => locationMismatch(posting.location, '', student.locations, { metroExtra: student.metroExtra }) === 'location';
export const jdRuleHits = (posting, student = {}) =>
  jdRules(posting, student).map((rule) => ({
    rule,
    reason: freeRuleNote(rule),
    clear: rule === 'closed' ? FETCH_CLOSED.test(posting.text ?? '') || closedNotice(posting.text) : rule === 'location' ? cellOnlyPlace(posting, student) : CLEAR_JD_RULES.has(rule),
  }));

// True when a posting location names US places only, for a work authorization or sponsorship answer about the posting's
// country. It is an allow-list over the whole string and fails closed, since an extra question costs little and a wrong
// statement about the right to work does not. It works by:
// 1. NFKC and lower case, then removing US names (united states [of america], usa, u.s., us as a whole word), work-mode
//    words (remote, hybrid, on-site, in office), a ZIP code, ASCII punctuation and the separators scanners join places
//    with (a middle dot, a bullet, long dashes);
// 2. reading the words left entirely, left to right, as US places: a known US city with its own state right after it
//    ("atlanta ga", "paris texas", "portland or"), or a full state name that is no country's name ("texas", never
//    "georgia"); "or" and "and" join places where no city takes them as its state. A city alone is never a place, and
//    any other word (dublin, berlin, de, company, worldwide, a word in another script) ends the read;
// 3. needing a US name or a US place, and no word left over. Empty text is not US only, nor is one cut short ("New York,
//    NY, ...") or with more than it shows ("US+").
// An unknown city stays unknown with its state written out and the country named: "<words>, Texas, United States" is also how
// a list of places or a place abroad can read.
// A two-letter code is never a place alone: IL, IN, CA and DE are also countries, MI, CT, NH, UT and WA also provinces
// or states abroad. stateOf keeps its own, wider reading for the location rules.
const US_CITY_PAIRS = [
  ...CITY_STATE,
  ...Object.entries({
    CA: ['sunnyvale', 'mountain view', 'palo alto', 'menlo park', 'redwood city', 'san mateo', 'cupertino', 'oakland', 'irvine', 'sacramento', 'santa monica'],
    TX: ['plano', 'paris', 'fort worth', 'san antonio', 'irving'], OH: ['dublin', 'columbus', 'cleveland', 'cincinnati'], NC: ['raleigh', 'durham', 'charlotte'],
    CO: ['boulder'], OR: ['portland'], UT: ['salt lake city'], WI: ['madison', 'milwaukee'], MO: ['st louis', 'kansas city'], IN: ['indianapolis'], MD: ['baltimore'],
    VA: ['richmond', 'arlington', 'reston', 'mclean'], MA: ['cambridge', 'somerville'], NJ: ['princeton', 'jersey city', 'newark', 'hoboken'], MI: ['ann arbor'],
    FL: ['tampa', 'orlando'], NV: ['las vegas'], WA: ['bellevue', 'redmond'], DC: ['washington'],
  }).flatMap(([state, cities]) => cities.map((city) => [city, state])),
  // Large cities, tech and college towns. A pair that is also a real place abroad under that code stays out: Richmond in
  // Canada (CA), Salem in India (IN), Pasadena and Emeryville in Canada.
  ...Object.entries({
    CA: ['fremont', 'berkeley', 'san bruno', 'los gatos', 'south san francisco', 'culver city', 'el segundo', 'santa barbara', 'santa cruz', 'burlingame', 'milpitas', 'pleasanton', 'anaheim', 'fresno', 'stanford'],
    MA: ['waltham', 'burlington', 'lexington', 'worcester', 'amherst', 'lowell', 'framingham', 'quincy'], PA: ['state college'], IN: ['bloomington', 'west lafayette', 'south bend', 'fort wayne'],
    IL: ['champaign', 'urbana', 'evanston', 'naperville'], CO: ['colorado springs', 'fort collins'], DE: ['wilmington', 'newark'], AL: ['birmingham', 'huntsville', 'tuscaloosa'],
    AR: ['bentonville', 'little rock'], ID: ['boise'], GA: ['athens', 'alpharetta', 'savannah'], CT: ['hartford', 'stamford', 'new haven'], RI: ['providence'],
    NY: ['buffalo', 'rochester', 'ithaca', 'syracuse'], WA: ['tacoma', 'kirkland'], TX: ['round rock', 'frisco', 'college station', 'richardson'], AZ: ['tempe', 'scottsdale', 'tucson'],
    TN: ['memphis', 'knoxville'], KY: ['louisville'], NE: ['omaha', 'lincoln'], MN: ['saint paul', 'st paul', 'rochester'], MD: ['bethesda', 'columbia', 'college park'],
    VA: ['herndon', 'alexandria', 'blacksburg', 'charlottesville'], IA: ['des moines', 'iowa city'], OK: ['tulsa', 'oklahoma city'], OH: ['dayton'], MO: ['saint louis', 'columbia'],
    NC: ['chapel hill', 'cary'], SC: ['charleston'], NM: ['albuquerque'], LA: ['new orleans'], OR: ['hillsboro', 'beaverton', 'corvallis'], UT: ['lehi', 'provo'],
    MI: ['grand rapids', 'dearborn', 'east lansing'], FL: ['jacksonville', 'gainesville'], KS: ['overland park'],
  }).flatMap(([state, cities]) => cities.map((city) => [city, state])),
  ...Object.entries({
    CA: ['san ramon', 'walnut creek', 'foster city', 'thousand oaks', 'costa mesa', 'newport beach', 'san luis obispo', 'la jolla', 'bakersfield'],
    TX: ['arlington', 'el paso', 'lubbock', 'waco', 'the woodlands', 'mckinney', 'corpus christi', 'sugar land', 'denton'], OH: ['akron', 'toledo'], OK: ['norman', 'stillwater'],
    FL: ['tallahassee', 'fort lauderdale', 'st petersburg', 'saint petersburg', 'boca raton', 'west palm beach', 'pensacola'], GA: ['augusta', 'marietta'], NV: ['reno'], HI: ['honolulu'], AK: ['anchorage'],
    NC: ['greensboro', 'winston salem', 'asheville', 'wilmington', 'morrisville'], SC: ['greenville', 'columbia', 'clemson'], AL: ['montgomery', 'mobile', 'auburn'], TN: ['chattanooga', 'oak ridge'], LA: ['baton rouge', 'lafayette'],
    NY: ['albany', 'white plains', 'poughkeepsie', 'stony brook', 'long island city'], NJ: ['trenton', 'new brunswick', 'edison', 'piscataway', 'parsippany', 'morristown'], PA: ['allentown', 'harrisburg', 'king of prussia'],
    CT: ['storrs', 'greenwich', 'norwalk', 'danbury'], NH: ['manchester', 'nashua', 'hanover'], VT: ['burlington'], ME: ['portland', 'bangor'], MA: ['needham', 'marlborough', 'andover', 'natick'],
    MD: ['rockville', 'gaithersburg', 'silver spring', 'annapolis'], VA: ['norfolk', 'virginia beach', 'chantilly', 'tysons', 'newport news', 'falls church'], IL: ['schaumburg', 'peoria', 'springfield'], IN: ['notre dame', 'evansville'],
    MI: ['lansing', 'kalamazoo', 'southfield', 'auburn hills'], WI: ['green bay'], MN: ['st cloud', 'saint cloud', 'duluth'], IA: ['cedar rapids', 'ames'], KS: ['wichita', 'lawrence', 'manhattan'], KY: ['lexington'], MO: ['springfield'],
    CO: ['broomfield', 'golden'], AZ: ['mesa', 'chandler', 'flagstaff'], UT: ['ogden', 'orem'], NM: ['santa fe', 'las cruces', 'los alamos'], ID: ['coeur d alene', 'idaho falls'], MT: ['bozeman', 'missoula'], ND: ['fargo'], SD: ['sioux falls'],
    WA: ['spokane', 'olympia', 'bothell', 'pullman'], OR: ['eugene'], WV: ['morgantown'], WY: ['cheyenne'],
  }).flatMap(([state, cities]) => cities.map((city) => [city, state])),
];
const COUNTRY_STATE_NAMES = new Set(['georgia']);
const US_NAME = /\bunited states(?: of america)?\b|\bu\.s\.(?:a\.?)?(?![a-z])|\bu\.s(?:\.a)?\b|\busa\b|\bus\b/g;
const WORK_MODE = /\bremote\b|\bhybrid\b|\bon-?site\b|\bon site\b|\bin[- ]office\b/g;
const splitWords = (text) => text.split(' ').filter(Boolean);
// City words -> the states it is a known US city of; a state's name counts as its own city ("new york ny").
const CITY_STATES = new Map();
const addCity = (city, state) => CITY_STATES.set(city, new Set([...(CITY_STATES.get(city) ?? []), state]));
for (const [city, state] of US_CITY_PAIRS) addCity(city.replace(/[.,]/g, '').trim(), state);
for (const [code, name] of Object.entries(STATES)) if (!COUNTRY_STATE_NAMES.has(name)) addCity(name, code);
const CITY_WORDS = [...CITY_STATES.keys()].map(splitWords);
const STATE_WORDS = Object.entries(STATES).map(([code, name]) => [code, splitWords(name)]);
const startsAt = (list, at, part) => part.every((w, k) => list[at + k] === w);
const joins = (word) => word === 'or' || word === 'and';
// Where the US places that start at list[at] end: every position the words after them can be read from.
function placeEnds(list, at) {
  const ends = joins(list[at]) ? [at + 1] : [];
  for (const city of CITY_WORDS) {
    if (!startsAt(list, at, city)) continue;
    const next = at + city.length;
    const states = CITY_STATES.get(city.join(' '));
    if (states.has(list[next]?.toUpperCase())) ends.push(next + 1);
    for (const [state, name] of STATE_WORDS) if (states.has(state) && startsAt(list, next, name)) ends.push(next + name.length);
  }
  for (const [, name] of STATE_WORDS) if (!COUNTRY_STATE_NAMES.has(name.join(' ')) && startsAt(list, at, name)) ends.push(at + name.length);
  return ends;
}
// Only ASCII punctuation and the listed separators split words. A letter of any other script stays in its word, which no
// US place reads, so "東京" or a look-alike letter leaves the location asked.
const SEPARATORS = /[\x00-\x2f\x3a-\x40\x5b-\x60\x7b-\x7f\u00b7\u2022\u2013\u2014]+/g;
// Countries beside the ones a location rule needs (COUNTRIES).
export const OTHER_COUNTRIES = /\b(?:european union|eea|schengen|wales|northern ireland|switzerland|swiss|italy|austria|belgium|sweden|norway|denmark|finland|iceland|luxembourg|greece|turkey|hungary|czech\w*|slovakia|bulgaria|croatia|serbia|estonia|latvia|lithuania|new zealand|china|hong kong|taiwan|south korea|korea|vietnam|thailand|malaysia|indonesia|bangladesh|sri lanka|united arab emirates|uae|saudi arabia|qatar|egypt|kenya|ghana|chile|peru|costa rica|canadian|british|european|australian|indian)\b/;
const CUT_SHORT = /\.{2,}|\+/;
export function usOnlyLocation(location) {
  const low = String(location ?? '').normalize('NFKC').toLowerCase().replace(/\bd\. ?c\.?(?![a-z])/g, 'dc');
  if (CUT_SHORT.test(low)) return false;
  const usNamed = low.search(US_NAME) >= 0;
  const rest = splitWords(low.replace(US_NAME, ' ').replace(WORK_MODE, ' ').replace(/\b\d{5}(?:-\d{4})?\b/g, ' ').replace(SEPARATORS, ' '));
  const reached = new Set([0]);
  for (let at = 0; at < rest.length; at += 1) if (reached.has(at)) for (const end of placeEnds(rest, at)) reached.add(end);
  return reached.has(rest.length) && (usNamed || !rest.every(joins));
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

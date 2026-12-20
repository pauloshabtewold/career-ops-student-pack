// Work authorization and sponsorship questions about the posting's country. A wording that asks about "the country" of
// the job, or that names no country, takes the saved US answer only when the posting's location names US places alone;
// anywhere else, or with no location, it is asked. A saved answer to such a wording is reused only when it was given for
// a US-only posting and the current one is US-only too. A wording that names the United States keeps its saved answer
// whatever the posting. Fake people and companies only; temp roots, no model, no network.
//
// Run:  node --test --test-concurrency=1 tests/scripts/posting-country.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as ats from '../../lib/ats-fields.mjs';
import * as jd from '../../lib/jd-rules.mjs';
import * as bank from '../../lib/profile-answers.mjs';
import { parsePipeline, parseRow, sectionRows, serializePipeline } from '../../lib/pipeline-md.mjs';
import { parseBoard } from '../../lib/ats-boards.mjs';
import { ingestJobs, rowLine } from '../../scripts/fresh-scan.mjs';
import { mergePost } from '../../scripts/merge-post.mjs';
import { applyTriageFile, parseResults } from '../../scripts/apply-triage.mjs';
import { autoResolve, resolvePendingRow } from '../../scripts/flagged.mjs';
import { fastLaneResolve } from '../../scripts/fast-lane-resolve.mjs';
import { findAtEmployer, resolveAggregator } from '../../plugins/github-lists/_resolve.mjs';
import { SIDECAR_HEADER } from '../../lib/sidecar.mjs';
import { serializeTsv } from '../../lib/tsv.mjs';
import { readMatches } from '../../lib/shared/form-answers.mjs';
import { saveDecision } from '../../lib/shared/answer-rules.mjs';
import { kept } from '../../scripts/apply-gate.mjs';
import { againTarget, easyApplyPlan, fillPlans, formNeeds, runMain, resolveFields } from '../../scripts/fill-plan.mjs';
import { rankQueue } from '../../scripts/rank-queue.mjs';
import { main as answersMain } from '../../scripts/profile-answers.mjs';
import { leftoversOf } from '../../scripts/session-fill.mjs';
import { pipelineState } from '../../scripts/setup-flow.mjs';
import { BATCH, PLAN, PROFILE, URL, sessionRoot } from '../helpers/session-fill-fixture.mjs';
import { PACK_ROOT } from '../helpers/script-harness.mjs';
import { parseAlertEmail } from '../../lib/shared/alert-parsers.mjs';
import { classifyMail } from '../../lib/mail-classify.mjs';
import { runInbox } from '../../scripts/inbox.mjs';
import { urlKey } from '../../lib/url-key.mjs';
import { echoReply } from '../helpers/tailor-stubs.mjs';

const COUNTRY = [
  'Are you legally authorized to work in the country for which you are applying? *',
  'Are you legally authorized to work in the country where this job is located? *',
  'Are you legally authorized to work in the country where this job is located (e.g., Canada)?',
];
const SPONSOR = [
  'Will you now or in the future require sponsorship for employment visa status?',
  'Will you now or in the future require visa sponsorship?',
  'Do you require sponsorship?',
  'Will you now or in the future require sponsorship for employment visa status (e.g. H-1B visa status)?',
  'Will you now or in the future require immigration sponsorship?',
  'Do you now, or will you in the future, require sponsorship?',
  'Will you require visa sponsorship?',
  'Do you require visa sponsorship?',
  'Do you need visa sponsorship now or later? *',
  'Will you require sponsorship now or in the future? *',
  'Will you now or in the future require sponsorship for employment visa status (e.g., H-1B, etc.)? *',
];
// Wordings about the posting's country that no map knows.
const UNMAPPED = [
  'Do you have the right to work in this country?',
  'Are you authorized to work?',
  'Will you need a sponsor to work in this location?',
  'Are you a citizen or permanent resident of the country where this job is located?',
  'Can you work in this country without a visa?',
  'Are you able to legally work in the location of this job?',
  'Do you have permission to work here?',
  'Will you need immigration support for this role?',
  'Are you a national of the country of employment?',
  'WILL YOU REQUIRE US TO SPONSOR YOU?',
  'We are a US company. Are you legally authorized to work in the country where this job is located?',
  'Do you require visa sponsorship from us?',
  'Will you require visa sponsorship from us now or in the future?',
  'Will you now or in the future require sponsorship from us to work?',
  'Can you provide documentation of your eligibility to work?',
  'Do you have a valid visa?',
  'Do you hold a valid work visa?',
  'Are you on a student visa?',
  'Are you a citizen?',
  'Are you a permanent resident?',
  'Are you a citizen, national or permanent resident?',
  'Do you need help with immigration?',
  'Will the company need to file paperwork for you to work here?',
  'What is your visa status?',
  'What is your immigration status?',
  'Are you subject to any restrictions on working here?',
  "Do you meet the legal requirements to work in the job's country?",
  'Do you have the legal documents required to work at this location?',
  'Work eligibility',
  'Employment eligibility: are you eligible?',
  '\u00cates-vous autoris\u00e9 \u00e0 travailler dans ce pays?',
];
// Wordings that name a US status themselves, and no place of the job: they ask about the US whatever the posting.
const US_STATUS = [
  'Are you currently on F-1 OPT?',
  'Do you have STEM OPT eligibility?',
  'Will you be on CPT or OPT during this internship?',
  'Are you eligible for OPT or CPT?',
  'Do you currently hold an H-1B?',
  'Are you an H-1B holder?',
  'Are you on an F-1 visa?',
  'Do you have a green card?',
  'Are you a green card holder?',
  'Will you be using CPT for this internship?',
  'Do you require H-1B sponsorship?',
  'Will you require sponsorship for an H-1B visa?',
  'Will you need an H-1B transfer?',
  'Are you authorized to work on OPT?',
  'Do you have CPT work authorization?',
  'Do you need H-1B sponsorship?',
  'Will you now or in the future require H-1B sponsorship?',
  'Do you have work authorization through OPT or CPT?',
  'Are you on OPT? If so, when does it end?',
  'Are you an international student on an F-1 visa?',
  'Do you require H-1B visa sponsorship?',
];
// Wordings that only give a US status as an example, name it beside any other one or beside a general question, or name
// the place of the job.
const STATUS_ELSEWHERE = [
  'Will you now or in the future require sponsorship for a work visa, such as an H-1B?',
  'Do you require visa sponsorship (H-1B, TN, etc.)?',
  'Do you require visa sponsorship (H-1B)?',
  'Will you require sponsorship now or in the future (H-1B)?',
  'Will you require H-1B or other visa sponsorship?',
  'Do you need sponsorship for an employment visa, for example an H-1B?',
  'Do you need visa sponsorship or an H-1B transfer?',
  'What is your visa status (F-1, OPT, H-1B)?',
  'What is your immigration status (citizen, green card, H-1B)?',
  'Are you on a student visa (e.g., F-1)?',
  'Are you authorized to work (citizen, green card holder, etc.)?',
  'Do you have a green card or other work authorization?',
  'Do you hold a green card or Stamp 1G?',
  'Do you hold a green card or P.R.?',
  'Do you need an H-1B to work in the country where this job is located?',
  'Do you need an H-1B to work in this country?',
  'Do you need an H-1B to work at this location?',
  'Are you on OPT or CPT in the country of employment?',
  'Do you hold a green card for the country?',
  'Do you need an H-1B to work here?',
  'Are you currently in OPT, CPT or on a student visa?',
  // A general question with the status in a note, a second clause or a list.
  'Will you now or in the future require sponsorship? Answer yes if you are on OPT or CPT.',
  'Are you on OPT or CPT, or will you require sponsorship?',
  'Do you require sponsorship for H-1B or Skilled Worker visa status?',
  'Will you now or in the future require sponsorship? Candidates on F-1, CPT or OPT should answer yes.',
  'Do you require sponsorship? Note that we do not sponsor for H-1B.',
  'Are you legally authorized to work? Students on CPT or OPT may answer yes.',
  'Will you require sponsorship to continue working after your OPT expires?',
  'Are you authorized to work under OPT, or do you need a visa?',
  'Do you require sponsorship for an H-1B, Tier 2 or Blue Card?',
  'Are you on an H-1B, L-1 or O-1 visa?',
  'Do you hold a green card or permanent residency?',
  'Are you a citizen, or do you hold a green card?',
  'Do you have permission to work? Answer yes if you are on OPT or CPT.',
  'Are you on F-1 OPT, or do you have permission to work?',
  'Do you have a green card or work permission?',
  'Do you have working papers or a green card?',
  'Are you on F-1 OPT or do you have work papers?',
  'Do you hold a green card or ILR?',
  'Do you hold a green card or leave to remain?',
  'Are you on OPT, CPT or PGWP?',
  'Are you a green card holder or PR?',
  'Do you have a green card, a BRP or Stamp 4?',
  'Do you require sponsorship for an H-1B, TN or E-3?',
  'Are you on F-1 or J-1 status?',
  'If you are on F-1 OPT, will you require sponsorship?',
  'Are you able to work without sponsorship for an H-1B?',
  'Are you able to work once your OPT expires?',
  'Do you need an H-1B to work in this role?',
  'Will you need an H-1B to work overseas?',
];
// Visa as a word before a person, in another sentence, in brackets or in capitals: the document, not the company.
const VISA_DOCUMENT = ['Do you require a visa? Interns must tell us now.', 'Will you need a visa (interns only)?', 'DO YOU NEED A VISA? INTERNS MUST ANSWER.', 'ARE YOU A VISA CARDHOLDER?', 'Do you need a visa card to work?'];
const US_AUTH = ['Are you legally authorized to work in the United States?', 'Are you authorized to work in the US?', 'Are you legally authorized to work in the U.S.? *', 'Are you legally eligible to work in the United States?'];
const US_SPONSOR = ['Will you now or in the future require visa sponsorship to work in the United States?'];

// Every location string that an earlier reading of "US only" got wrong, plus the plain ones.
const US_ONLY = [
  'New York, NY', 'Remote - US', 'Austin, TX or Seattle, WA', 'United States', 'Atlanta, GA', 'Atlanta, Georgia', 'Dublin, OH', 'Seattle, WA', 'Boston, MA', 'Los Angeles, CA',
  'Austin, Texas', 'Sunnyvale, CA', 'Sunnyvale, CA, USA', 'Paris, TX', 'Plano, TX', 'Denver, CO', 'Texas', 'New York, USA / Austin, TX', 'Remote (United States)', 'New York, NY · San Francisco, CA', 'Remote, US',
  'US-Remote', 'New York City, NY', 'San Francisco, CA 94105', 'Washington, DC', 'Portland, OR', 'Portland, OR, USA', 'Portland, OR or Seattle, WA', 'Washington', 'New Mexico', 'Indiana', 'US', 'U.S.',
  'Texas or', 'USA or', 'Seattle, WA or USA', 'New York, New York, United States',
  // A known city with its state written out and the country named.
  'Dearborn, Michigan, United States', 'Fremont, California, United States', 'Winston-Salem, North Carolina, USA', "Coeur d'Alene, Idaho, United States", 'St. Cloud, Minnesota, U.S.', 'Bentonville, Arkansas, United States of America',
  // More well known cities with their state code.
  'Fremont, CA', 'Pittsburgh, PA', 'Ann Arbor, MI', 'Ithaca, NY', 'Champaign, IL', 'West Lafayette, IN', 'Waltham, MA', 'Boise, ID', 'Round Rock, TX', 'Saint Paul, MN', 'Fremont, CA; Austin, TX', 'Washington, D.C.', 'Washington D.C., USA',
  'San Ramon, CA', 'Fort Lauderdale, FL', 'Honolulu, HI', 'Greenville, SC', 'Baton Rouge, LA', 'Albany, NY', 'Spokane, WA', 'Reno, NV', 'Arlington, TX', 'Rockville, MD', 'Storrs, CT', 'Trenton, New Jersey, United States', 'Santa Fe, New Mexico, USA',
];
const NOT_US_ONLY = [
  '', undefined, null, '-', 'unknown', 'London, UK', 'Toronto, ON', 'New York or Toronto', 'Remote', 'Remote - Canada',
  // Two-letter codes that are also country, province or region codes, and Georgia.
  'Tel Aviv, IL', 'Bangalore, IN', 'Hyderabad, IN', 'Delhi, IN', 'Berlin, DE', 'Toronto, CA', 'Bogota, CO', 'Buenos Aires, AR', 'Jakarta, ID', 'Casablanca, MA', 'Perth, WA', 'Baku, AZ', 'Tunis, TN', 'Tirana, AL',
  'Libreville, GA', 'Tbilisi, Georgia', 'Georgia', 'Georgia, USA', 'Milano, MI', 'Milan, MI', 'Amsterdam, NH', 'Utrecht, UT', 'Catania, CT', 'CA', 'Remote - CA',
  // A soft mention of the US.
  'Remote - Worldwide (US time zones)', 'Remote - Global (US hours)', 'Remote (US preferred)', 'Remote - Anywhere (US timezone)', 'International (US preferred)', 'Tel Aviv, IL (US hours)', 'Berlin, DE (US company)',
  'Remote US/EU', 'US-based, EMEA', 'Remote US (excluding CA)', 'Remote - US only', 'Remote - America', 'Remote - Americas', 'North America',
  // Several places, one of them abroad, whatever joins them.
  'New York, USA / Tel Aviv, IL', 'Tel Aviv, IL; New York, US', 'Bangalore, IN | San Francisco, CA, USA', 'Toronto, CA or Seattle, WA, USA', 'Berlin, DE & Austin, TX, USA', 'Tbilisi, Georgia / Remote US', 'Remote - US / Perth, WA',
  'New York, NY, USA · Tel Aviv, IL', 'Remote - US · Bangalore, IN', 'San Francisco, CA, USA · Berlin, DE', 'United States · Toronto, CA', 'Remote - US, Bangalore, IN', 'United States, Tel Aviv, IL', 'New York, USA, Tel Aviv, IL',
  'USA, Milano, MI', 'Remote US - Tel Aviv, IL', 'US Remote, Bangalore, IN', 'Austin, TX & Mexico City, MX', 'Remote - US, Canada', 'USA, Canada', 'US or Canada', 'US/Canada', 'US or UK', 'Seattle, WA · Vancouver, BC',
  'Austin, TX · Toronto, ON, CA', 'New York, NY or Tel Aviv, IL', 'Toronto, ON, USA', 'Remote - US; Remote - Canada',
  // A bare city beside a US name.
  'Seattle, WA, USA · Dublin', 'San Francisco, CA; Dublin; Remote - US', 'New York, NY, USA · Paris', 'United States or Cambridge', 'Remote US, Durham', 'USA / Dublin', 'USA · Richmond', 'Remote - US / Portland', 'US & Arlington',
  'USA, Princeton', 'Remote - US · Boston', 'Remote US, 75001 Paris', 'Remote US, 10115 Berlin', '10115 Berlin', 'Paris 75001, US',
  // Other scripts, look-alike letters and unusual separators.
  'United States, Москва', 'New York, NY · תל אביב', 'USA / 北京', 'Remote - US · 東京', 'Remote - US · बेंगलुरु', 'Austin, TX ＆ 東京', 'Remote US · Dublin, ІЕ', 'Toronto, СА', 'Dublin, ОН', 'Tеl Aviv, IL, USA', 'New York, NY、Tokyo',
  'Remote US · München', 'Berlin, ＤＥ', 'ＵＳＡ ｜ 東京', 'Seattle, W\u200bA', 'New York, NY\u200b · Tel Aviv', 'Dublin, ÓH', 'New York, NY\u3000Tokyo', 'USA，Toronto', 'Seattle, WA，London',
  // "or" and "and".
  'Portland or Toronto', 'Portland, OR or Toronto', 'Seattle, WA and London', 'Portland, OR and Dublin', 'Portland, OR, USA or Tel Aviv, IL', 'PORTLAND, OR OR TORONTO', 'Portland or Dublin', 'or', 'and', 'Remote or', 'Texas and Ontario',
  'Trinidad and Tobago', 'Bosnia and Herzegovina',
  // Names shared with a US place.
  'Paris', 'Paris, France', 'Paris, FR', 'Paris, Texas, France', 'London, ON', 'Cambridge', 'Cambridge, UK', 'Cambridge, MA, UK', 'Portland', 'San Jose, Costa Rica', 'San Jose, CR', 'Boston, UK', 'Birmingham, UK', 'Dublin', 'Dublin, IE', 'Mexico',
  'India', 'Jersey', 'Jersey City', 'New South Wales', 'Victoria, TX', 'Victoria, BC', 'Washington, UK', 'Washington, Tyne and Wear', 'Richmond, BC', 'Durham, UK', 'Florida, Uruguay', 'Montana, Bulgaria', 'Delaware, ON', 'Los Angeles, CL',
  'San Juan, PR', 'Puerto Rico, US', 'Guam, USA', 'US Virgin Islands',
  // A city and state code that is also a real place abroad under that code, and a city no list holds.
  'Richmond, CA', 'Salem, IN', 'Pasadena, CA', 'Emeryville, CA', 'Fontana, CA',
  // Any words before a state and a US name: a list, a region, a scope or a place abroad.
  'London - Austin, Texas, United States', 'Toronto - Dallas, Texas, United States', 'Worldwide, California, United States', 'Toronto-Dallas, Texas, United States', 'London. Austin, Texas, United States', 'Windsor - Detroit, Michigan, United States',
  'Toronto with travel to Austin, Texas, United States', 'Toronto..., Texas, United States', 'Anywhere, Texas, USA', 'Multiple locations, Texas, United States', 'Non-US, Texas, USA', 'Quebec, Texas, United States', 'Asia, California, United States',
  'Toronto, California, United States', 'Bangalore, Texas, United States', 'Ontario, California, United States', 'Smallville, Kansas, United States', 'Near Austin, Texas, United States',
  // Three parts that may be a list, name a country or a work mode, or are not the whole string.
  'Toronto, New York, United States', 'Tbilisi, Georgia, United States', 'Vancouver, Washington, United States', 'Toronto or Dearborn, Michigan, United States', 'Toronto and Dearborn, Michigan, United States', 'Canada, Michigan, United States',
  'Lebanon, Ohio, United States', 'Peru, Indiana, United States', 'England, Arkansas, USA', 'Remote Toronto, Texas, United States', 'Dearborn, Michigan, Canada', 'Fontana, California', 'Dearborn, Michigan, United States; London', 'Toronto, Dearborn, Michigan, United States', 'Tōkyō, Texas, United States', 'Dearborn 2, Michigan, United States', 'Dearborn, MI, United States and Canada',
];
// A list cut short, or with more to it than it shows.
const CUT_SHORT = ['New York, NY, …', 'New York, NY, ...', 'New York, NY...', 'New York, NY · …', 'US+', 'US + ', 'New York, NY, USA (+)', 'New York, NY (+2)', 'Dearborn, Michigan, United States...'];
const ELSEWHERE = ['London, UK', 'Tel Aviv, IL', 'New York, NY, USA · Toronto, CA', 'Remote', '', undefined];

const radio = (label, extra = {}) => ({ label, type: 'radio', required: true, options: ['Yes', 'No'], selector: `#${bank.normalize(label).replace(/ /g, '_')}`, ...extra });
const ANSWERS = { work_authorization: 'Yes', requires_sponsorship: false };
const LEVER = 'https://jobs.lever.co/example/1';
function resolve(fields, postingLocation, answers = ANSWERS, ctx = {}) {
  const out = resolveFields({ url: LEVER, fields: fields.map((f) => (typeof f === 'string' ? radio(f) : f)) }, { answers, candidate: {}, postingLocation, ...ctx });
  return { by: Object.fromEntries(out.fields.map((f) => [f.label, f.value ?? null])), ...out };
}
const stamped = (entries) => ({ questions: Object.fromEntries(Object.entries(entries).map(([q, v]) => [bank.normalize(`${q} [US posting]`), v])) });
const plain = (entries) => ({ questions: Object.fromEntries(Object.entries(entries).map(([q, v]) => [bank.normalize(q), v])) });

test('a location is US only when it names US places and nothing else', () => {
  assert.equal(typeof jd.usOnlyLocation, 'function', 'jd-rules exports usOnlyLocation');
  for (const place of US_ONLY) assert.equal(jd.usOnlyLocation(place), true, String(place));
  for (const place of NOT_US_ONLY) assert.equal(jd.usOnlyLocation(place), false, String(place));
});

test('a location cut short, or with more places than it shows, is not US only', () => {
  for (const place of CUT_SHORT) assert.equal(jd.usOnlyLocation(place), false, place);
});

test('every wording in the map that names no country has a posting-country key; the US wordings keep the US keys', () => {
  for (const label of COUNTRY) assert.equal(ats.knownLabelKey(label), 'work_authorization_posting_country', label);
  for (const label of SPONSOR) assert.equal(ats.knownLabelKey(label), 'requires_sponsorship_posting_country', label);
  for (const label of US_AUTH) assert.equal(ats.knownLabelKey(label), 'work_authorization', label);
  for (const label of US_SPONSOR) assert.equal(ats.knownLabelKey(label), 'requires_sponsorship', label);
});

test('a label is about the posting country by its wording, not by one list of known labels', () => {
  assert.equal(typeof ats.isPostingCountryQuestion, 'function', 'ats-fields exports isPostingCountryQuestion');
  for (const label of [...COUNTRY, ...SPONSOR, ...UNMAPPED, ...STATUS_ELSEWHERE, 'Do you work for an American company, and are you authorized to work?', 'Do you hold a current visa?']) {
    assert.equal(ats.isPostingCountryQuestion(label), true, label);
    assert.equal(ats.isPostingCountryQuestion(bank.normalize(label)), true, `as saved: ${label}`);
  }
  const own = [...US_AUTH, ...US_SPONSOR, 'Will you require sponsorship to work in the US?', 'Do you have US work authorization?', 'Are you authorized to work in Canada?', 'Are you authorized to work in Switzerland?',
    'Are you a US citizen or permanent resident?', 'What is your country of citizenship?', 'Are you a citizen of any other country?', 'Are you willing to relocate to the country where this job is located?', 'Are you able to work weekends?', 'Are you able to work on site at this location?', 'Are you willing to relocate?', 'Do you hold an active security clearance?', 'Which programming language do you like best?', 'Country',
    'Are you a U.S. citizen?', 'Do you require visa sponsorship from the US?', 'Are you authorized to work from the US?', 'Do you hold a valid US work visa?', 'Do you hold a valid work visa for Canada?', 'Citizen of which country?', 'Have you ever worked for Visa?', 'Do you want to opt in to text messages?', 'Are you eligible for rehire?', 'Are you eligible to obtain a security clearance?',
    'Do you have experience with CPT coding?', 'Are you bound by a non-compete with restrictions on working here?', 'Does the job at this location have dress requirements?',
    'Are you a current Visa employee?', 'Are you a current Visa employee or contractor?', 'Are you CPT certified?', 'Are you eligible for work-study?', 'Are you eligible for Federal Work-Study?', 'Are you an American citizen?', 'Are you an American citizen or permanent resident?', ...US_STATUS];
  for (const label of own) {
    assert.equal(ats.isPostingCountryQuestion(label), false, label);
    assert.equal(ats.isPostingCountryEntry(bank.normalize(label)), false, `as saved: ${label}`);
  }
});

test('Visa names the company only with its capital, right before the person or the card', () => {
  for (const label of VISA_DOCUMENT) {
    assert.equal(ats.isPostingCountryQuestion(label), true, label);
    for (const place of ['London, UK', 'Remote']) assert.equal(resolve([label], place, plain({ [label]: 'No' })).by[label], null, `${label} @ ${place}`);
  }
  for (const label of ['Are you a current Visa employee?', 'Do you have a Visa card?']) assert.equal(resolve([label], 'London, UK', plain({ [label]: 'No' })).by[label], 'No', label);
});

test('a US-only posting fills the mapped wordings from the US answers; any other location asks them', () => {
  for (const place of US_ONLY) {
    const { by, unknown, fields } = resolve([...COUNTRY, ...SPONSOR], place);
    for (const label of COUNTRY) assert.equal(by[label], 'Yes', `${label} @ ${place}`);
    for (const label of SPONSOR) assert.equal(by[label], 'No', `${label} @ ${place}`);
    assert.deepEqual(unknown, [], place);
    assert.equal(fields[0].source, 'saved work_authorization (US-only posting)');
    assert.equal(fields.at(-1).source, 'saved requires_sponsorship (US-only posting)');
  }
  for (const place of NOT_US_ONLY) {
    const { by, unknown } = resolve([...COUNTRY, ...SPONSOR], place);
    for (const label of [...COUNTRY, ...SPONSOR]) {
      assert.equal(by[label], null, `${label} @ ${place}`);
      assert.ok(unknown.includes(label), `${label} is asked @ ${place}`);
    }
  }
});

test('the US wordings fill from the US answers whatever the posting location', () => {
  for (const place of [...US_ONLY, ...NOT_US_ONLY]) {
    const { by } = resolve([...US_AUTH, ...US_SPONSOR], place);
    for (const label of US_AUTH.slice(0, 2)) assert.equal(by[label], 'Yes', `${label} @ ${place}`);
    assert.equal(by[US_SPONSOR[0]], 'No', String(place));
  }
});

test('a worded saved authorization answers a country wording only when it plainly says yes or no', () => {
  const text = { label: COUNTRY[0], type: 'text', selector: '#t', required: true };
  for (const [saved, want] of [['US citizen', 'Yes'], ['No sponsorship needed, authorized to work in the US', 'Yes'], ['F-1 OPT, authorized until 2028', null], ['Authorized only with CPT', null], ['F-1 with OPT', null], ['No sponsorship needed', null], ['No', 'No']]) {
    assert.equal(resolve([COUNTRY[0]], 'Austin, TX', { work_authorization: saved }).by[COUNTRY[0]], want, `${saved}: options`);
    assert.equal(resolve([text], 'Austin, TX', { work_authorization: saved }).by[COUNTRY[0]], want, `${saved}: text box`);
    assert.equal(resolve([text], 'London, UK', { work_authorization: saved }).by[COUNTRY[0]], null, `${saved}: abroad`);
  }
  // Nobody's authorization answers sponsorship, and the other way round.
  assert.equal(resolve([SPONSOR[2]], 'Austin, TX', { work_authorization: 'Yes' }).by[SPONSOR[2]], null);
  assert.equal(resolve([COUNTRY[0]], 'Austin, TX', { requires_sponsorship: false }).by[COUNTRY[0]], null);
});

test('a saved answer to a posting-country wording is reused only from one US-only posting to another', () => {
  for (const label of [...COUNTRY, ...SPONSOR, ...UNMAPPED]) {
    for (const place of ['New York, NY', ...ELSEWHERE]) assert.equal(resolve([label], place, plain({ [label]: 'Yes' })).by[label], null, `saved with no mark: ${label} @ ${place}`);
    assert.equal(resolve([label], 'Remote - US', stamped({ [label]: 'Yes' })).by[label], 'Yes', `marked: ${label}`);
    for (const place of ELSEWHERE) assert.equal(resolve([label], place, stamped({ [label]: 'Yes' })).by[label], null, `marked: ${label} @ ${place}`);
  }
  // Neither reaches a wording that names a country, and a US answer saved as a question does not leave the US.
  const names = ['Are you authorized to work in Canada?', 'Will you require sponsorship to work in the US?', US_AUTH[0]];
  for (const saved of [plain, stamped]) for (const place of ['New York, NY', 'London, UK']) for (const label of names) {
    assert.equal(resolve([label], place, saved({ 'Are you authorized to work?': 'Yes', 'Do you require sponsorship?': 'Yes', [COUNTRY[0]]: 'Yes' })).by[label], null, `${label} @ ${place}`);
  }
  for (const label of [...COUNTRY, ...SPONSOR, ...UNMAPPED]) assert.equal(resolve([label], 'London, UK', plain({ [US_AUTH[0]]: 'Yes', [US_SPONSOR[0]]: 'No' })).by[label], null, label);
  // A saved answer to a wording that names its country keeps filling that very wording.
  assert.equal(resolve(['Are you authorized to work in Canada?'], 'London, UK', plain({ 'Are you authorized to work in Canada?': 'No' })).by['Are you authorized to work in Canada?'], 'No');
});

test('a question that names a US status keeps its exact saved answer on any posting; one that names it as an example does not', () => {
  for (const place of ['New York, NY', ...ELSEWHERE]) {
    for (const label of US_STATUS) assert.equal(resolve([label], place, plain({ [label]: 'Yes' })).by[label], 'Yes', `${label} @ ${place}`);
    for (const label of STATUS_ELSEWHERE) assert.equal(resolve([label], place, plain({ [label]: 'Yes' })).by[label], null, `${label} @ ${place}`);
    // Nothing but that saved answer fills them.
    for (const label of US_STATUS) assert.equal(resolve([label], place, { ...ANSWERS, ...plain({ 'Do you require sponsorship?': 'No', 'Are you authorized to work?': 'Yes', [US_AUTH[0]]: 'Yes' }) }).by[label], null, `${label} @ ${place}: other answers`);
  }
});

const FORGED = ['[US posting]', '[us posting]', '( US posting )', '(US posting)?', '【US posting】', '［US posting］', '〔US posting〕', 'US posting', '- us posting', '[US  posting]', '[US-posting]', '{US Posting}', '<US posting>', '* [US posting]', '"US posting"', 'US posting.', 'us_posting', 'US posting US posting'];

test('a page label that carries the US-posting mark never reads the marked answer abroad', () => {
  const bare = COUNTRY[0].replace(/\s*\*$/, '');
  for (const mark of FORGED) for (const place of ELSEWHERE) {
    const label = `${bare} ${mark}`;
    assert.equal(resolve([label], place, { ...ANSWERS, ...stamped({ [bare]: 'Yes' }) }).by[label], null, `${label} @ ${place}`);
  }
  for (const label of ['Do you require sponsorship? (U.S. posting)', 'Are you authorized to work in the US posting']) assert.equal(resolve([label], 'London, UK', stamped({ 'Do you require sponsorship?': 'Yes', 'Are you authorized to work?': 'Yes' })).by[label], null, label);
  // Neither the answer bank's own lookups read a marked or unmarked entry.
  const answers = { questions: { ...stamped({ [bare]: 'Yes' }).questions, ...plain({ [bare]: 'Yes' }).questions } };
  for (const q of [bare, `${bare} [US posting]`, `${bare} us posting`]) {
    assert.equal(bank.matchQuestion(answers, q), undefined, q);
    assert.equal(bank.exactQuestion(answers, q), undefined, q);
  }
});

test('a learned field map follows the posting rule, whatever key it gives the label', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-posting-map-'));
  try {
    const role = 'Will you need visa sponsorship to work in this role?';
    const here = 'Are you authorized to work in this country?';
    const visa = 'Can you work in this country without a visa?';
    const us = 'Will you require sponsorship to work in the US?';
    const map = { [role]: 'requires_sponsorship', [here]: `questions.${bank.normalize(US_AUTH[0])}`, [visa]: 'work_authorization', [us]: 'questions.do you require sponsorship', 'Work permit status': 'questions.are you authorized to work' };
    writeFileSync(join(dir, ats.LEARNED_FILE), JSON.stringify({ lever: Object.fromEntries(Object.entries(map).map(([k, v]) => [bank.normalize(k), v])) }));
    const answers = { ...ANSWERS, ...plain({ [US_AUTH[0]]: 'Yes', 'Do you require sponsorship?': 'No', 'Are you authorized to work?': 'Yes' }) };
    const form = ats.mapForm(Object.keys(map).map((l) => radio(l)), { url: LEVER, dataDir: dir, learnedOn: true });
    assert.equal(form.fields[0].key, 'requires_sponsorship', 'the learned map applies');
    for (const place of ELSEWHERE) assert.deepEqual(resolve(form.fields, place, answers).by, Object.fromEntries(Object.keys(map).map((l) => [l, null])), String(place));
    // A confirmation never makes such a label a learned map again.
    assert.equal(ats.learnField(dir, { ats: 'lever', label: here, key: 'work_authorization', learnedOn: true }), false);
    assert.equal(ats.learnField(dir, { ats: 'lever', label: us, key: 'requires_sponsorship', learnedOn: true }), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a rule or a handling never answers a posting-country wording abroad, and no such label goes to the matching call', () => {
  const label = 'Which location are you legally authorized to work in for this job?';
  const field = { label, type: 'text', selector: '#w', required: true };
  const handling = { location_preference: { value: 'Any listed location' } };
  assert.equal(ats.isPostingCountryQuestion?.(label), true, label);
  assert.equal(resolve([field], 'London, UK', {}, { handling }).by[label], null);
  const needs = formNeeds([radio(UNMAPPED[1]), radio('Do you have a driving licence?')], { answers: { questions: { 'do you require sponsorship': 'No', 'are you authorized to work us posting': 'Yes', 'do you drive': 'Yes' } } });
  assert.deepEqual(needs.matches.unknown.map((x) => x.label), ['Do you have a driving licence?']);
  assert.deepEqual(needs.matches.saved.map((x) => x.label), ['do you drive']);
});

// One item whose plan has no fields yet; import-read answers the read's fields from the plan.
async function imported(location, { profile = PROFILE, labels } = {}) {
  const s = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), url: URL, fields: [], uploads: [], unknown: [], session: undefined, ...(location === undefined ? {} : { location }) }), profile });
  const file = join(s.root, 'read.json');
  writeFileSync(file, JSON.stringify({ url: URL, form: '#f', submit: '#go', submitText: 'Submit Application', fields: labels.map((label, i) => ({ selector: `#q${i}`, name: `q${i}`, label, type: 'radio', required: true, options: ['Yes', 'No'] })) }));
  const code = await s.run(['import-read', '--read', file, '--batch-id', BATCH, '--item', '1']);
  assert.equal(code, 0, s.lines.join('\n'));
  s.lines.length = 0;
  const item = ['--batch-id', BATCH, '--item', '1'];
  s.answer = (field, value, source) => s.run(['answer', ...item, '--field', field, '--value', value, '--source', source]);
  s.values = () => Object.fromEntries(s.read().fields.map((f) => [f.selector, f.value ?? null]));
  s.profile = () => readFileSync(join(s.root, 'config', 'profile.yml'), 'utf8');
  s.item = item;
  return s;
}
const withAnswers = (lines) => PROFILE.replace('  questions:\n', `  requires_sponsorship: false\n  questions:\n${lines.map(([q, v]) => `    "${bank.normalize(q)}": "${v}"\n`).join('')}`);
const noUsAnswers = (lines = []) => withAnswers(lines).replace('  work_authorization: "Yes"\n', '').replace('  requires_sponsorship: false\n', '');

test('import-read, leftovers and saved-answers follow the plan location', async () => {
  const labels = [COUNTRY[0], SPONSOR[8], US_AUTH[0]];
  for (const [location, want] of [['New York, NY', ['Yes', 'No', 'Yes']], ...ELSEWHERE.map((p) => [p, [null, null, 'Yes']])]) {
    const s = await imported(location, { profile: withAnswers([]), labels });
    try {
      assert.deepEqual(Object.values(s.values()), want, String(location));
      assert.equal(s.read().location, location, 'the plan keeps its location');
      assert.equal(await s.run(['leftovers', ...s.item]), 0);
      const asked = s.lines.join('\n');
      for (const [i, label] of labels.entries()) assert.equal(asked.includes(JSON.stringify(label)), want[i] === null, `${label} @ ${location}: ${asked}`);
      if (want[0] === null) assert.match(asked, /posting's country, and the pack cannot tell from its location that it is in the US only, so it is not saved/);
      s.lines.length = 0;
      assert.equal(await s.run(['saved-answers', ...s.item]), 0);
      assert.doesNotMatch(s.lines.join('\n'), /^  match /m, 'nothing saved is offered abroad');
    } finally {
      s.cleanup();
    }
  }
  // A US-only plan whose fields were left blank finds the US answers, and answer takes each one it prints.
  const fields = [COUNTRY[0], SPONSOR[2], SPONSOR[0]].map((label, i) => ({ ...radio(label), selector: `#q${i}`, ...(i === 2 ? { key: 'requires_sponsorship' } : {}) }));
  for (const [location, found] of [['Austin, TX', 3], ['London, UK', 0], [undefined, 0]]) {
    const s = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), fields, unknown: [], ...(location ? { location } : {}) }), profile: withAnswers([]) });
    try {
      assert.equal(await s.run(['saved-answers', '--batch-id', BATCH, '--item', '1']), 0);
      const hits = s.lines.filter((l) => l.startsWith('  match '));
      assert.equal(hits.length, found, s.lines.join('\n'));
      for (const [i, line] of hits.entries()) {
        const [, option, source] = /-> "(\w+)"; record with --source (\S.*)$/.exec(line);
        assert.equal(option, i === 0 ? 'Yes' : 'No', line);
        assert.equal(await s.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', `#q${i}`, '--value', option, '--source', source]), 0, s.lines.join('\n'));
      }
    } finally {
      s.cleanup();
    }
  }
});

test('answer: abroad only the student answers a posting-country wording, and nothing is saved', async () => {
  const label = COUNTRY[0];
  const q = bank.normalize(label);
  const profile = withAnswers([[label, 'Yes'], [`${label} [US posting]`, 'Yes'], [US_AUTH[0], 'Yes'], [SPONSOR[2], 'No'], [`${SPONSOR[2]} [US posting]`, 'No']]);
  const sources = ['saved:work_authorization', 'saved:requires_sponsorship', 'profile:application_answers.work_authorization', `saved:questions.${label}`, `saved:questions.${q}`, `saved:questions.${q} us posting`, `profile:application_answers.questions.${q}`,
    `profile:application_answers.questions.${q} us posting`, `saved:questions.${bank.normalize(US_AUTH[0])}`, 'saved:questions.do you require sponsorship', 'saved:questions.do you require sponsorship us posting', 'cv'];
  for (const location of ['London, UK', undefined]) {
    const s = await imported(location, { profile, labels: [label, SPONSOR[2], UNMAPPED[4]] });
    try {
      const before = s.profile();
      for (const field of ['#q0', '#q1', '#q2']) for (const value of ['Yes', 'No']) for (const source of sources) assert.equal(await s.answer(field, value, source), 3, `${field} ${value} ${source} @ ${location}: ${s.lines.at(-1)}`);
      assert.doesNotMatch(s.lines.join('\n'), /not US only/);
      assert.match(s.lines.join('\n'), /the pack cannot tell from its location that it is in the US only, so no saved answer is used/);
      for (const field of ['#q0', '#q1', '#q2']) {
        assert.equal(await s.answer(field, 'No', 'user'), 0, s.lines.join('\n'));
        assert.match(s.lines.at(-1), /the pack cannot tell from its location that it is in the US only, so the answer is not saved/);
      }
      assert.equal(await s.run(['change', BATCH, '1', '--label', label, '--value', 'Yes', '--save', 'exact']), 2, s.lines.join('\n'));
      assert.equal(s.values()['#q0'], 'No', 'a refused save changes nothing');
      assert.equal(await s.run(['change', BATCH, '1', '--label', label, '--value', 'Yes']), 0);
      assert.equal(s.profile(), before, 'the profile is untouched');
    } finally {
      s.cleanup();
    }
  }
});

test('answer: a forged label takes no saved answer abroad, in any spelling of the mark', async () => {
  const bare = COUNTRY[0].replace(/\s*\*$/, '');
  const labels = FORGED.map((mark) => `${bare} ${mark}`);
  const s = await imported('London, UK', { profile: withAnswers([[`${bare} [US posting]`, 'Yes'], [bare, 'Yes']]), labels });
  try {
    for (const [i, label] of labels.entries()) {
      assert.equal(s.values()[`#q${i}`], null, label);
      for (const source of [`saved:questions.${label}`, `saved:questions.${bank.normalize(label)}`, `saved:questions.${bank.normalize(bare)} us posting`, `saved:questions.${bare}`]) assert.equal(await s.answer(`#q${i}`, 'Yes', source), 3, `${label} from ${source}: ${s.lines.at(-1)}`);
    }
  } finally {
    s.cleanup();
  }
});

test('answer: on a US-only plan the student answer is saved with the mark, read there, and never answers a US wording', async () => {
  for (const label of [COUNTRY[0], SPONSOR[2], UNMAPPED[1], UNMAPPED[4], UNMAPPED[5]]) {
    const s = await imported('New York, NY', { profile: noUsAnswers([[label, 'No']]), labels: [label, US_AUTH[0], US_SPONSOR[0]] });
    try {
      assert.equal(s.values()['#q0'], null, 'an answer saved earlier with no mark is not read');
      assert.equal(await s.answer('#q0', 'No', `saved:questions.${label}`), 3, 'nor cited');
      assert.equal(await s.answer('#q0', 'Yes', 'user'), 0, s.lines.join('\n'));
      const saved = bank.readProfileAnswers(s.root).questions;
      assert.equal(saved[`${bank.normalize(label)} us posting`], 'Yes', JSON.stringify(saved));
      assert.equal(saved[bank.normalize(label)], 'No', 'the earlier saved answer is never rewritten');
      assert.equal(await s.answer('#q0', 'Yes', `saved:questions.${label}`), 0, s.lines.join('\n'));
      for (const field of ['#q1', '#q2']) for (const value of ['Yes', 'No']) for (const source of [`saved:questions.${label}`, `saved:questions.${bank.normalize(label)} us posting`]) assert.equal(await s.answer(field, value, source), 3, `${field} from ${source}`);
      assert.equal(resolve([label], 'Austin, TX', { questions: saved }).by[label], 'Yes');
      assert.equal(resolve([label], 'London, UK', { questions: saved }).by[label], null);
    } finally {
      s.cleanup();
    }
  }
});

test('change --save exact saves the marked answer on a US-only plan', async () => {
  const s = await imported('Austin, TX', { profile: noUsAnswers(), labels: [UNMAPPED[3]] });
  try {
    assert.equal(await s.run(['change', BATCH, '1', '--label', UNMAPPED[3], '--value', 'Yes', '--save', 'exact']), 0, s.lines.join('\n'));
    assert.equal(bank.readProfileAnswers(s.root).questions[`${bank.normalize(UNMAPPED[3])} us posting`], 'Yes');
  } finally {
    s.cleanup();
  }
});

test('a label under a learned US key is judged by its wording in the session too', async () => {
  const label = 'Will you need visa sponsorship to work in this role?';
  const field = { ...radio(label), selector: '#q0', key: 'requires_sponsorship' };
  const s = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), location: 'London, UK', fields: [field], unknown: [label] }), profile: withAnswers([]) });
  try {
    assert.equal(await s.run(['answer', '--batch-id', BATCH, '--item', '1', '--field', '#q0', '--value', 'No', '--source', 'saved:requires_sponsorship']), 3, s.lines.join('\n'));
  } finally {
    s.cleanup();
  }
});

test('save and learn refuse a posting-country wording with no posting; a US wording is still saved', async () => {
  const s = sessionRoot({ profile: noUsAnswers() });
  try {
    const before = readFileSync(join(s.root, 'config', 'profile.yml'), 'utf8');
    for (const label of [COUNTRY[0], SPONSOR[2], UNMAPPED[3], UNMAPPED[4], `${SPONSOR[2]} [US posting]`]) {
      assert.equal(await s.run(['save', '--question', label, '--value', 'Yes']), 2, label);
      await assert.rejects(answersMain(['learn', label, 'Yes', '--root', s.root], { out: () => {} }), /posting's country/, label);
    }
    assert.equal(readFileSync(join(s.root, 'config', 'profile.yml'), 'utf8'), before);
    assert.equal(await s.run(['save', '--question', 'Will you require sponsorship to work in the US?', '--value', 'No']), 0, s.lines.join('\n'));
  } finally {
    s.cleanup();
  }
});

test('one answer for the whole batch never crosses a border', async () => {
  const label = SPONSOR[2];
  const planOf = (location) => ({ company: 'Example Robotics', location, fields: [radio(label)], unknown: [label] });
  const offer = (location) => leftoversOf(planOf(location), {}, {}, saveDecision).rows[0].offer;
  assert.equal(offer('Austin, TX'), 'saved');
  for (const place of ELSEWHERE) assert.equal(offer(place), 'posting-only', String(place));
  const s = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), ...planOf('Austin, TX') }), profile: noUsAnswers() });
  try {
    const second = join(s.dataDir, 'fill-plans', BATCH, '2.json');
    writeFileSync(second, JSON.stringify({ ...planOf('London, UK'), batchId: BATCH, item: 2, url: LEVER }));
    const file = join(s.dataDir, 'batches', `${BATCH}.json`);
    const batch = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...batch, items: [...batch.items, { company: 'Example Robotics', role: 'Intern', link: LEVER, plan: second }] }));
    assert.equal(await s.run(['answer', '--batch-id', BATCH, '--all-items', '--label', label, '--value', 'No', '--source', 'user']), 0, s.lines.join('\n'));
    assert.equal(s.read().fields[0].value, 'No');
    assert.equal(JSON.parse(readFileSync(second, 'utf8')).fields[0].value, undefined, 'the London form is still asked');
    // The open question on the London form stays in the count; one on a US-only form that a marked answer covers does not.
    const answers = bank.readProfileAnswers(s.root);
    assert.deepEqual(pipelineState(s.dataDir, { answers }).questions, [label]);
    writeFileSync(second, JSON.stringify({ ...planOf('Boston, MA'), batchId: BATCH, item: 2, url: LEVER }));
    assert.deepEqual(pipelineState(s.dataDir, { answers }).questions, []);
  } finally {
    s.cleanup();
  }
});

test('a reused posting-country answer leaves no match waiting for a confirmation', async () => {
  const s = await imported('Austin, TX', { profile: noUsAnswers([[SPONSOR[2], 'No'], [`${SPONSOR[2]} [US posting]`, 'No']]), labels: [SPONSOR[6]] });
  try {
    assert.equal(await s.answer('#q0', 'No', `saved:questions.${bank.normalize(SPONSOR[2])}`), 0, s.lines.join('\n'));
    assert.deepEqual(Object.keys(readMatches(s.dataDir).pending ?? {}), []);
  } finally {
    s.cleanup();
  }
});

test('the page script and the gate read a posting-country field as the US question it was answered from', async () => {
  const options = ['Yes, I am authorized to work', 'No'];
  const field = { ...radio(COUNTRY[0], { options, type: 'select' }), key: 'work_authorization_posting_country', value: 'Yes' };
  assert.equal(kept({ ...field, kind: 'select' }, { kind: 'select', text: options[0], value: '1' }), true);
  assert.equal(kept({ ...field, kind: 'combobox', options: undefined }, { kind: 'combobox', text: 'Yes, but I will require sponsorship' }), false);
  const scriptOf = async (f) => {
    const s = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), fields: [f], location: 'Austin, TX' }) });
    try {
      assert.equal(await s.run(['page-script', BATCH, '1']), 0);
      return s.lines.join('\n');
    } finally {
      s.cleanup();
    }
  };
  assert.equal(await scriptOf(field), await scriptOf({ ...field, key: 'work_authorization' }));
});

// A root fill-plan can build a package in with stubs for the model, the render and the letter.
const POSTING = 'Example Robotics hires a Software Engineering Intern. Requirements: Python, SQL and testing for robot tools.';
function planRoot() {
  const root = mkdtempSync(join(tmpdir(), 'pack-posting-plan-'));
  const dataDir = join(root, 'data');
  for (const dir of [dataDir, join(root, 'config')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
  writeFileSync(join(root, 'config', 'profile.yml'), 'candidate:\n  full_name: "Jordan Testwell"\n  email: "jordan.testwell@example.com"\napplication_answers:\n  work_authorization: "Yes"\n  requires_sponsorship: false\n');
  writeFileSync(join(root, 'cv.md'), '# Jordan Testwell\n\njordan.testwell@example.com\n\n## Experience\n- Software Intern, Example Robotics: built a Python tool\n\n## Skills\nPython, SQL\n');
  const deps = {
    fieldsFor: () => [{ id: 'resume', name: 'resume', label: 'Resume/CV', type: 'file', required: true, selector: '#resume' }, radio(COUNTRY[0]), radio(SPONSOR[2]), radio(US_AUTH[0])],
    fetchJob: () => POSTING,
    headless: async (opts) => ({ text: opts.step === 'tailor-resume' ? echoReply(opts.prompt) : opts.step === 'review' ? 'VERDICT: CLEAN' : '', usage: null, model: 'sonnet' }),
    buildResume: async (o) => {
      mkdirSync(o.outDir, { recursive: true });
      writeFileSync(join(o.outDir, 'resume.html'), '<html><body>Jordan Testwell</body></html>');
      writeFileSync(join(o.outDir, 'resume.pdf'), '%PDF-1.4\n%%EOF\n');
      return { code: 0, html: join(o.outDir, 'resume.html'), pdf: join(o.outDir, 'resume.pdf') };
    },
    atsCheck: async () => ({ ok: true, problems: [] }),
  };
  return { root, dataDir, paths: { root, dataDir, packRoot: PACK_ROOT }, deps, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('every plan carries the posting location, --again keeps it, and a row with none is asked', async () => {
  for (const [location, want] of [['Toronto, ON', [null, null, 'Yes']], ['New York, NY', ['Yes', 'No', 'Yes']], [undefined, [null, null, 'Yes']]]) {
    const r = planRoot();
    try {
      const row = { url: 'https://boards.greenhouse.io/examplerobotics/jobs/7312', company: 'Example Robotics', title: 'Software Engineering Intern', score: 41, triage: 3.8, track: 'intern', ...(location ? { location } : {}) };
      const said = [];
      const res = await fillPlans({ paths: r.paths, rows: [row], today: '2026-12-14', deps: r.deps, say: (l) => said.push(l) });
      assert.equal(res.ids.length, 1, said.join('\n'));
      const read = () => JSON.parse(readFileSync(join(r.dataDir, 'fill-plans', res.ids[0], '1.json'), 'utf8'));
      const values = () => [COUNTRY[0], SPONSOR[2], US_AUTH[0]].map((l) => read().fields.find((f) => f.label === l).value ?? null);
      assert.equal(read().location, location ?? '');
      assert.deepEqual(values(), want, String(location));
      const target = againTarget(r.dataDir, read().resume);
      assert.equal(target.row.location, location ?? '');
      const again = await fillPlans({ paths: r.paths, rows: [target.row], limit: 1, into: target, today: '2026-12-14', deps: r.deps, say: (l) => said.push(l) });
      assert.ok(again.replaced, said.join('\n'));
      assert.equal(read().location, location ?? '');
      assert.deepEqual(values(), want, `--again ${location}`);
      assert.ok(existsSync(read().resume));
    } finally {
      r.cleanup();
    }
  }
});

test('a row whose one city stands for a list of locations is planned with no location', async () => {
  const url = 'https://example.wd5.myworkdayjobs.com/jobs/job/Austin-TX/Software-Engineering-Intern_R1';
  const doc = (note) => parsePipeline(`# Pipeline\n\n## Pending\n\n- [ ] ${url} | Example Robotics | Software Engineering Intern | Austin, TX | note: triage=4.2${note}\n\n## Processed\n`);
  for (const [note, location, want] of [['; check=location', '', null], ['', 'Austin, TX', 'Yes']]) {
    const r = planRoot();
    try {
      const { picks } = rankQueue({ doc: doc(note), config: {}, today: '2026-12-14', n: 1 });
      assert.equal(picks.length, 1);
      const said = [];
      const res = await fillPlans({ paths: r.paths, rows: picks, today: '2026-12-14', deps: r.deps, say: (l) => said.push(l) });
      assert.equal(res.ids.length, 1, said.join('\n'));
      const plan = JSON.parse(readFileSync(join(r.dataDir, 'fill-plans', res.ids[0], '1.json'), 'utf8'));
      assert.equal(plan.location, location, note);
      assert.equal(plan.fields.find((f) => f.label === COUNTRY[0]).value ?? null, want, note);
    } finally {
      r.cleanup();
    }
  }
});

test('an Easy Apply plan answers each step from the card location', async () => {
  const card = { url: 'https://www.linkedin.com/jobs/view/4801', company: 'Example Robotics', title: 'Software Engineer', score: 4 };
  for (const [location, want] of [['New York, NY', 'No'], ['Toronto, ON', undefined], [undefined, undefined]]) {
    const s = sessionRoot({ plan: () => ({ ...easyApplyPlan({ ...card, location }, { base: null, item: 1 }), batchId: BATCH }), profile: withAnswers([]) });
    try {
      const file = join(s.root, 'read.json');
      writeFileSync(file, JSON.stringify({ url: card.url, form: '.jobs-easy-apply-modal', submit: null, fields: [{ selector: '#s', label: SPONSOR[0], type: 'radio', required: true, options: ['Yes', 'No'] }] }));
      assert.equal(await s.run(['import-read', '--read', file, '--batch-id', BATCH, '--item', '1', '--page', '1']), 0, s.lines.join('\n'));
      assert.equal(s.read().fields.find((f) => f.label === SPONSOR[0]).value, want, String(location));
    } finally {
      s.cleanup();
    }
  }
});

// ---- postings whose board names more places than the row's location cell holds ----

const TITLE = 'Software Engineering Intern';
const WD = { slug: 'example.wd5.myworkdayjobs.com/jobs', today: '2026-12-14' };
const lever = (location, allLocations) => ['lever', [{ text: TITLE, hostedUrl: 'https://jobs.lever.co/example/7', categories: { location, ...(allLocations ? { allLocations } : {}) } }]];
const ashby = (location, secondaryLocations) => ['ashby', { jobs: [{ title: TITLE, jobUrl: 'https://jobs.ashbyhq.com/example/7', location, ...(secondaryLocations ? { secondaryLocations } : {}) }] }];
const recruitee = (locations) => ['recruitee', { offers: [{ title: TITLE, careers_url: 'https://example.recruitee.com/o/7', location: 'New York, NY', locations }] }];
const workable = (...places) => ['workable', { jobs: places.map(([city, state, country, locations]) => ({ title: TITLE, shortlink: 'https://apply.workable.com/j/7', city, state, country, ...(locations ? { locations } : {}) })) }];
const workday = (extra) => ['workday', { jobPostings: [{ title: TITLE, externalPath: '/job/Austin-TX/Software-Engineering-Intern_R7', ...extra }] }];
// [name, board answer, the cell, whether the row is marked]
const BOARDS = [
  ['lever, London second', lever('New York, NY', ['New York, NY', 'London']), 'New York, NY', true],
  ['lever, a city the pack does not know second', lever('New York, NY', ['New York, NY', 'Fontana, CA']), 'New York, NY', true],
  ['lever, two US places', lever('New York, NY', ['New York, NY', 'Austin, TX']), 'New York, NY', false],
  ['lever, the one place repeated', lever('New York, NY', ['New York, NY']), 'New York, NY', false],
  ['lever, no list', lever('New York, NY'), 'New York, NY', false],
  ['ashby, London second', ashby('New York, NY', [{ location: 'London' }]), 'New York, NY', true],
  ['ashby, a second place named by its address alone', ashby('New York, NY', [{ address: { postalAddress: { addressLocality: 'Toronto', addressCountry: 'Canada' } } }]), 'New York, NY', true],
  ['ashby, a second place with no name', ashby('New York, NY', [{}]), 'New York, NY', true],
  ['ashby, two US places', ashby('New York, NY', [{ location: 'San Francisco, CA' }]), 'New York, NY', false],
  ['ashby, none', ashby('New York, NY', []), 'New York, NY', false],
  ['recruitee, Germany second', recruitee([{ name: 'New York, NY' }, { city: 'Berlin', country: 'Germany' }]), 'New York, NY', true],
  ['recruitee, one place', recruitee([{ name: 'New York, NY' }]), 'New York, NY', false],
  ['workable, one entry per place', workable(['New York', 'NY', 'United States'], ['London', '', 'United Kingdom']), 'New York, NY, United States', true],
  ['workable, a list on the entry', workable(['New York', 'NY', 'United States', [{ city: 'New York', region: 'NY', country: 'United States' }, { city: 'Paris', country: 'France' }]]), 'New York, NY, United States', true],
  ['workable, one place', workable(['New York', 'NY', 'United States']), 'New York, NY, United States', false],
  ['workday, a city from the link', workday({}), 'Austin TX', true],
  ['workday, a fully remote city from the link', workday({ remoteType: 'Fully Remote' }), 'Austin TX · Remote', true],
  ['workday, its own place', workday({ locationsText: 'Austin, TX' }), 'Austin, TX', false],
  ['greenhouse, its one display text', ['greenhouse', { jobs: [{ title: TITLE, absolute_url: 'https://boards.greenhouse.io/example/jobs/7', location: { name: 'New York, NY' } }] }], 'New York, NY', false],
];
const parsed = ([kind, body]) => parseBoard(kind, body, 'Example Robotics', WD);
const pipe = (...lines) => `# Pipeline\n\n## Pending\n\n${lines.join('\n')}\n\n## Processed\n`;
const marked = (row) => row.notes.get('places') === 'partial';

test('a board posting with places its cell leaves out is marked; the cell, and a posting in the US only, stay as they were', () => {
  for (const [name, answer, cell, want] of BOARDS) {
    const [row] = parsed(answer);
    assert.equal(row.location, cell, `${name}: the location cell`);
    const line = parseRow(rowLine(row, '2026-12-14'));
    assert.equal(line.location, cell, name);
    assert.equal(marked(line), want, `${name}: ${JSON.stringify([...line.notes])}`);
    assert.equal(row.check, undefined, `${name}: the location filter still reads the cell`);
  }
});

test('the mark goes from the hourly scan through triage, the ranked list, the rows file, the batch and --again', async () => {
  for (const [name, answer, cell, want] of BOARDS.filter(([n]) => /London second|two US places|from the link|its own place/.test(n))) {
    const r = planRoot();
    try {
      writeFileSync(join(r.root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
      await ingestJobs({ paths: r.paths, config: {}, today: '2026-12-14', jobs: parsed(answer) });
      const file = join(r.dataDir, 'pipeline.md');
      const pending = () => sectionRows(parsePipeline(readFileSync(file, 'utf8')), 'Pending').map(({ row }) => row);
      assert.equal(pending().length, 1, name);
      // A verdict with its own check= note, which a check= mark would have kept out.
      await applyTriageFile({ pipelineFile: file, verdicts: parseResults(`TRIAGE: PASS | ${pending()[0].url} | 4.2/5 | strong fit check=deadline`), today: '2026-12-14' });
      assert.equal(marked(pending()[0]), want, name);
      assert.equal(pending()[0].notes.get('check'), 'deadline', name);
      const { picks, spares } = rankQueue({ doc: parsePipeline(readFileSync(file, 'utf8')), config: {}, today: '2026-12-14', n: 1, spares: 1 });
      assert.equal([...picks, ...spares].length, 1, name);
      const rowsFile = join(r.root, 'rows.json');
      writeFileSync(rowsFile, JSON.stringify(picks));
      const said = [];
      const run = (args) => runMain([...args, '--root', r.root, '--today', '2026-12-14'], { ...r.deps, isLive: async () => 'live', say: (l) => said.push(l) });
      assert.equal(await run(['--rows', rowsFile]), 0, said.join('\n'));
      const planFile = join(r.dataDir, 'fill-plans', '2026-12-14-apply-1', '1.json');
      const check = (step) => {
        const plan = JSON.parse(readFileSync(planFile, 'utf8'));
        assert.equal(plan.location, want ? '' : cell, `${name}: ${step}`);
        assert.equal(plan.fields.find((f) => f.label === COUNTRY[0]).value ?? null, want ? null : 'Yes', `${name}: ${step}`);
        return plan.resume;
      };
      const resume = check('the batch');
      assert.equal(await run(['--again', resume]), 0, said.join('\n'));
      assert.notEqual(check('--again'), resume, 'the item was prepared again');
    } finally {
      r.cleanup();
    }
  }
});

test('a Workday row the daily scan wrote with the city of its link is planned with no location, mark or not', async () => {
  const jobs = 'https://example.wd5.myworkdayjobs.com/jobs/job/Austin-TX/Software-Engineering-Intern_R7';
  const site = 'https://wd5.myworkdaysite.com/recruiting/example/jobs/job/Austin-TX/Software-Engineering-Intern_R7';
  for (const [url, cell, location] of [[jobs, 'Austin TX', ''], [site, 'Austin TX', ''], [jobs, 'Austin TX · Remote', ''], [jobs, 'Austin, TX', 'Austin, TX']]) {
    const r = planRoot();
    try {
      const res = await fillPlans({ paths: r.paths, rows: [{ url, company: 'Example Robotics', title: TITLE, location: cell, score: 4, track: 'intern' }], today: '2026-12-14', deps: r.deps, say: () => {} });
      assert.equal(JSON.parse(readFileSync(join(r.dataDir, 'fill-plans', res.ids[0], '1.json'), 'utf8')).location, location, cell);
    } finally {
      r.cleanup();
    }
  }
});

test('a job-alert row keeps or gains the mark when its employer posting replaces it', async () => {
  const alert = '- [ ] needs-url:linkedin-alert-4001 | Example Robotics | Software Engineering Intern | New York, NY | note: src=linkedin-alert; check=employer-url';
  for (const [location, note, want] of [['New York, NY · London', '', true], ['New York, NY', '; places=partial', true], ['New York, NY', '', false]]) {
    const r = planRoot();
    try {
      const file = join(r.dataDir, 'pipeline.md');
      writeFileSync(file, pipe(alert));
      writeFileSync(join(r.dataDir, 'pipeline.staging.md'), `- [ ] https://jobs.ashbyhq.com/example/7 | Example Robotics | Software Engineering Intern | ${location} | note: src=ats-sweep${note}\n`);
      await mergePost({ dataDir: r.dataDir, today: '2026-12-14' });
      const [{ row }] = sectionRows(parsePipeline(readFileSync(file, 'utf8')), 'Pending');
      assert.equal(row.url, 'https://jobs.ashbyhq.com/example/7');
      assert.equal(row.location, 'New York, NY', 'the cell is not changed');
      assert.equal(marked(row), want, `${location}${note}`);
    } finally {
      r.cleanup();
    }
  }
  const doc = parsePipeline(pipe(`${alert}; places=partial`));
  resolvePendingRow(doc, 'needs-url:linkedin-alert-4001', 'https://jobs.ashbyhq.com/example/7');
  assert.match(serializePipeline(doc), /ashbyhq\.com\/example\/7 .*places=partial/);
});

// One alert message per layout: [name, sender, body, the location cell, whether the row is marked].
const ALERTS = [
  ['handshake, London second', 'no-reply@joinhandshake.com', 'Software Engineering Intern\nExample Robotics\nInternship \u00b7 Seattle, WA \u00b7 London, UK', 'Seattle, WA', true],
  ['handshake, a bare city second', 'no-reply@joinhandshake.com', 'Software Engineering Intern\nExample Robotics\nInternship \u00b7 Seattle, WA \u00b7 London', 'Seattle, WA', true],
  ['handshake, two US places', 'no-reply@joinhandshake.com', 'Software Engineering Intern\nExample Robotics\nInternship \u00b7 Seattle, WA \u00b7 Austin, TX', 'Seattle, WA', false],
  ['handshake, one place and a work mode', 'no-reply@joinhandshake.com', 'Software Engineering Intern\nExample Robotics\nInternship \u00b7 Seattle, WA \u00b7 Hybrid', 'Seattle, WA', false],
  ['handshake, one place', 'no-reply@joinhandshake.com', 'Software Engineering Intern\nExample Robotics\nInternship \u00b7 Seattle, WA', 'Seattle, WA', false],
  ['glassdoor, London second', 'noreply@glassdoor.com', 'Example Robotics\nSoftware Engineering Intern\nFull-time \u00b7 Seattle, WA \u00b7 London, UK', 'Seattle, WA', true],
  ['indeed, London before the last place', 'alert@indeed.com', 'Software Engineering Intern\nExample Robotics - London, UK \u00b7 Seattle, WA', 'Seattle, WA', true],
];

async function stagedAlert(from, body) {
  const r = planRoot();
  try {
    writeFileSync(join(r.root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
    const file = join(r.root, 'mail.json');
    writeFileSync(file, JSON.stringify([{ id: 'm1', from, subject: 'New jobs for you', snippet: '', text: `${body}\n`, links: [], date: '2026-12-14T12:00:00Z' }]));
    const said = [];
    await runInbox(['--backend', 'connector', '--input', file, '--root', r.root, '--data-dir', r.dataDir, '--today', '2026-12-14'], { out: (l) => said.push(l), now: () => Date.parse('2026-12-14T15:00:00Z') });
    const staging = join(r.dataDir, 'pipeline.staging.md');
    assert.ok(existsSync(staging), said.join('\n'));
    const line = readFileSync(staging, 'utf8').trim();
    await mergePost({ dataDir: r.dataDir, today: '2026-12-14' });
    const text = readFileSync(join(r.dataDir, 'pipeline.md'), 'utf8');
    const row = ['Pending', 'Flagged'].flatMap((name) => sectionRows(parsePipeline(text), name)).map((x) => x.row)[0];
    return { line, row };
  } finally {
    r.cleanup();
  }
}

test('a job-alert row whose line names a place outside the US its cell leaves out is marked, through staging and the merge', async () => {
  for (const [name, from, body, cell, want] of ALERTS) {
    const [job] = parseAlertEmail({ from, subject: 'New jobs for you', text: body, links: [] }).jobs;
    assert.equal(job?.location, cell, `${name}: the parsed cell`);
    const { line, row } = await stagedAlert(from, body);
    assert.equal(row.location, cell, `${name}: ${line}`);
    assert.equal(marked(row), want, `${name}: ${line}`);
  }
  // Jobs the mail reader lists itself carry the places the same way, and an ordinary job has no such field.
  const [given] = classifyMail({ id: 'm', from: 'alert@indeed.com', subject: 'New jobs', snippet: '', jobs: [{ title: 'Analyst', company: 'Example Robotics', location: 'Seattle, WA' }] }, { companies: [] }).jobs;
  assert.deepEqual(Object.keys(given).sort(), ['company', 'jobId', 'location', 'site', 'title']);
});

test('one job listed twice in an alert with two places keeps the first cell and is marked', () => {
  const body = 'Software Engineering Intern\nExample Robotics\nSeattle, WA\n\nSoftware Engineering Intern\nExample Robotics\nLondon, UK';
  const { jobs } = parseAlertEmail({ from: 'alert@indeed.com', subject: 'New jobs for you', text: body, links: [] });
  assert.deepEqual(jobs.map((j) => [j.location, j.places]), [['Seattle, WA', ['Seattle, WA', 'London, UK']]]);
});

test('a duplicate posting the merge drops leaves its mark on the row that stays', async () => {
  const row = (url, location, note) => `- [ ] ${url} | Example Robotics | Software Engineering Intern | ${location} | note: ${note}`;
  const ashby = 'https://jobs.ashbyhq.com/example/7';
  const lever = 'https://jobs.lever.co/example/7';
  const alert = row('needs-url', 'New York, NY', 'src=linkedin-alert');
  for (const [name, pending, staged, want] of [
    ['the same link', [row(ashby, 'New York, NY', 'src=ats-sweep')], [row(ashby, 'New York, NY', 'src=fresh-scan; places=partial')], [true]],
    ['the same title on another board', [row(ashby, 'New York, NY', 'src=ats-sweep')], [row(lever, 'New York, NY', 'src=fresh-scan; places=partial')], [true]],
    ['both rows in one merge', [], [row(ashby, 'New York, NY', 'src=ats-sweep'), row(ashby, 'New York, NY', 'src=fresh-scan; places=partial')], [true]],
    ['an alert after the posting', [row(ashby, 'New York, NY', 'src=ats-sweep')], [`${alert}; places=partial`], [true]],
    ['no mark', [row(ashby, 'New York, NY', 'src=ats-sweep')], [row(ashby, 'New York, NY', 'src=fresh-scan')], [false]],
    ['another posting of that title on the board', [row(ashby, 'New York, NY', 'src=ats-sweep'), row('https://jobs.ashbyhq.com/example/8', 'Austin, TX', 'src=ats-sweep')], [row(ashby, 'New York, NY', 'src=fresh-scan; places=partial')], [true, false]],
  ]) {
    const r = planRoot();
    try {
      const file = join(r.dataDir, 'pipeline.md');
      writeFileSync(file, pipe(...pending));
      writeFileSync(join(r.dataDir, 'pipeline.staging.md'), `${staged.join('\n')}\n`);
      await mergePost({ dataDir: r.dataDir, today: '2026-12-14' });
      const rows = sectionRows(parsePipeline(readFileSync(file, 'utf8')), 'Pending').map((x) => x.row);
      assert.deepEqual(rows.map(marked), want, `${name}: ${rows.map((x) => x.url).join(' ')}`);
      assert.equal(rows[0].location, 'New York, NY', name);
      assert.equal(rows[0].url, ashby, name);
    } finally {
      r.cleanup();
    }
  }
});

// ---- an Easy Apply plan of a row whose cell is not the whole list ----

const CARD = { url: 'https://www.linkedin.com/jobs/view/4801', company: 'Example Robotics', title: 'Software Engineer', location: 'New York, NY', score: 4, via: 'easy-apply', kind: 'easy-apply' };
const eaRead = (s, labels) => {
  const file = join(s.root, 'read.json');
  writeFileSync(file, JSON.stringify({ url: CARD.url, form: '.jobs-easy-apply-modal', submit: null, fields: labels.map((label, k) => ({ selector: `#q${k}`, label, type: 'radio', required: true, options: ['Yes', 'No'] })) }));
  return ['import-read', '--read', file, '--batch-id', BATCH, '--item', '1', '--page', '1'];
};

test('an Easy Apply plan of a marked row asks on every route and keeps the card location for the location rule', async () => {
  for (const [mark, want] of [[{ places: 'partial' }, [undefined, undefined, 'Yes']], [{ check: 'location' }, [undefined, undefined, 'Yes']], [{}, ['Yes', 'No', 'Yes']]]) {
    const name = JSON.stringify(mark);
    const s = sessionRoot({ plan: () => ({ ...easyApplyPlan({ ...CARD, ...mark }, { base: null, item: 1 }), batchId: BATCH }), profile: withAnswers([]) });
    try {
      assert.equal(s.read().location, 'New York, NY', `${name}: the Easy Apply check reads the card location`);
      assert.equal(await s.run(eaRead(s, [COUNTRY[1], SPONSOR[0], US_AUTH[0]])), 0, s.lines.join('\n'));
      assert.deepEqual(s.read().fields.map((f) => f.value), want, name);
      if (want[0]) continue;
      const item = ['--batch-id', BATCH, '--item', '1'];
      assert.equal(await s.run(['answer', ...item, '--field', '#q0', '--value', 'Yes', '--source', 'saved:work_authorization']), 3, `${name}: ${s.lines.join('\n')}`);
      assert.equal(leftoversOf(s.read()).rows.find((l) => l.selector === '#q0')?.offer, 'posting-only', name);
      s.lines.length = 0;
      assert.equal(await s.run(['answer', ...item, '--field', '#q0', '--value', 'Yes', '--source', 'user']), 0, s.lines.join('\n'));
      assert.match(s.lines.join('\n'), /form only/, name);
      await s.run(['change', BATCH, '1', '--label', SPONSOR[0], '--value', 'No', '--save', 'exact']);
      assert.doesNotMatch(readFileSync(join(s.root, 'config', 'profile.yml'), 'utf8'), /us posting/i, `${name}: nothing is saved for US-only postings`);
    } finally {
      s.cleanup();
    }
  }
});

test('the mark of an Easy Apply row goes from the ranked list into the batch, and --again keeps it', async () => {
  const r = planRoot();
  try {
    const base = join(r.root, 'base.pdf');
    writeFileSync(base, '%PDF-1.4\n%%EOF\n');
    const said = [];
    const res = await fillPlans({ paths: r.paths, rows: [{ ...CARD, places: 'partial' }], today: '2026-12-14', deps: { ...r.deps, freshBase: async () => ({ path: base }) }, say: (l) => said.push(l) });
    assert.equal(res.ids.length, 1, said.join('\n'));
    const planFile = join(r.dataDir, 'fill-plans', res.ids[0], '1.json');
    const plan = JSON.parse(readFileSync(planFile, 'utf8'));
    assert.equal(plan.location, 'New York, NY');
    const pkg = join(r.root, 'package');
    mkdirSync(pkg);
    writeFileSync(join(pkg, 'manifest.json'), JSON.stringify({ url: CARD.url }));
    const { row } = againTarget(r.dataDir, join(pkg, 'resume.pdf'));
    assert.equal(row.location, 'New York, NY');
    for (const [step, marks] of [['the batch', plan], ['--again', row]]) assert.equal(marks.places, 'partial', step);
  } finally {
    r.cleanup();
  }
});

// ---- every route that writes a link or merges rows keeps what the pack read about further places ----

const LEVER_JOB = 'https://jobs.lever.co/examplerobotics/7';
const leverBody = (location, allLocations) => [{ id: '7', text: TITLE, hostedUrl: LEVER_JOB, createdAt: Date.parse('2026-12-14'), categories: { location, allLocations } }];
const boardFetch = (body) => async (url) => (/lever/.test(String(url)) ? new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('{}', { status: 404 }));
const pendingOf = (file) => sectionRows(parsePipeline(readFileSync(file, 'utf8')), 'Pending').map((x) => x.row);
// [name, the posting's board answer, whether the row is marked]
const FOUND = [
  ['a second place abroad', leverBody('New York, NY', ['New York, NY', 'London']), true],
  ['another place than the row', leverBody('New York, NY or London', undefined), true],
  ['two US places', leverBody('New York, NY', ['New York, NY', 'Austin, TX']), false],
  ['the one place', leverBody('New York, NY', undefined), false],
];

test('an employer lookup marks the alert row whose posting lists further places, in Pending and in Flagged', async () => {
  for (const [name, body, want] of FOUND) {
    for (const portals of ['tracked_companies:\n  - name: Example Robotics\n    careers_url: https://jobs.lever.co/examplerobotics\n', 'tracked_companies: []\n']) {
      const r = planRoot();
      try {
        const file = join(r.dataDir, 'pipeline.md');
        writeFileSync(join(r.root, 'portals.yml'), portals);
        writeFileSync(file, `# Pipeline\n\n## Pending\n\n- [ ] needs-url:linkedin-alert-4001 | Example Robotics | ${TITLE} | New York, NY | note: src=linkedin-alert; check=employer-url\n\n## Flagged\n\n- https://www.linkedin.com/jobs/view/4002 | Example Robotics | ${TITLE} | New York, NY | note: src=linkedin-alert; flag=needs-url; flagged=2026-12-13\n\n## Processed\n`);
        const pendingOnly = readFileSync(file, 'utf8').replace(/^- https:.*\n/m, '');
        const flaggedOnly = readFileSync(file, 'utf8').replace(/^- \[ \] needs-url.*\n/m, '');
        for (const [section, text] of [['Pending', pendingOnly], ['Flagged', flaggedOnly]]) {
          writeFileSync(file, text);
          const said = [];
          await autoResolve({ dataDir: r.dataDir, portalsFile: join(r.root, 'portals.yml'), fetch: boardFetch(body), today: '2026-12-14', say: (l) => said.push(l) });
          const [row] = pendingOf(file);
          assert.equal(row?.url, LEVER_JOB, said.join('\n'));
          assert.equal(row.location, 'New York, NY');
          assert.equal(marked(row), want, `${name}, ${section}, ${/name/.test(portals) ? 'a tracked board' : 'a guessed board'}`);
        }
      } finally {
        r.cleanup();
      }
    }
  }
});

test('the fast lane and the alert reader mark a row from the posting they looked up', async () => {
  for (const [name, body, want] of FOUND) {
    const r = planRoot();
    try {
      const file = join(r.dataDir, 'pipeline.md');
      writeFileSync(join(r.root, 'portals.yml'), 'tracked_companies: []\n');
      writeFileSync(file, pipe(`- [ ] https://www.linkedin.com/jobs/view/4801 | Example Robotics | ${TITLE} | New York, NY | note: src=fresh-linkedin; imported=2026-12-14; posted_at=2026-12-14T12:00:00Z`));
      const config = { fast_lane: { enabled: true }, outreach: { linkedin_risk_ack: '2026-12-01' } };
      const lane = await fastLaneResolve({ paths: { ...r.paths, portalsFile: join(r.root, 'portals.yml') }, config, today: '2026-12-14', now: new Date('2026-12-14T15:00:00Z'), deps: { fetch: boardFetch(body) } });
      assert.equal(lane.resolved, 1, lane.lines.join('\n'));
      assert.equal(marked(pendingOf(file)[0]), want, `fast lane, ${name}`);
      writeFileSync(join(r.root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
      const mail = join(r.root, 'mail.json');
      writeFileSync(mail, JSON.stringify([{ id: 'm1', from: 'jobalerts-noreply@linkedin.com', subject: 'New jobs for you', snippet: '', date: '2026-12-14T12:00:00Z', jobs: [{ title: TITLE, company: 'Example Robotics', location: 'New York, NY', job_id: '4001', site: 'linkedin' }] }]));
      const find = (row) => findAtEmployer(row, { fetch: boardFetch(body), sleep: async () => {} });
      await runInbox(['--backend', 'connector', '--input', mail, '--root', r.root, '--data-dir', r.dataDir, '--today', '2026-12-14', '--resolve'], { out: () => {}, now: () => Date.parse('2026-12-14T15:00:00Z'), findAtEmployer: find });
      const staged = parseRow(readFileSync(join(r.dataDir, 'pipeline.staging.md'), 'utf8').trim());
      assert.equal(staged.url, LEVER_JOB);
      assert.equal(marked(staged), want, `alert reader, ${name}`);
    } finally {
      r.cleanup();
    }
  }
});

test('a list row resolved to a posting with further places is marked at the next merge', async () => {
  for (const [name, body, want] of FOUND) {
    const [found] = await resolveAggregator([{ company: 'Example Robotics', title: TITLE, location: 'New York, NY', url: 'https://simplify.jobs/p/7', source: 'example-list' }], { fetch: boardFetch(body), sleep: async () => {}, today: '2026-12-14', dryRun: true });
    assert.equal(found.url, LEVER_JOB, name);
    const { listNotes } = await import('../../plugins/github-lists/_io.mjs');
    assert.equal(typeof listNotes, 'function', 'the list plugin writes the posting places into its row notes');
    const r = planRoot();
    try {
      const file = join(r.dataDir, 'pipeline.md');
      writeFileSync(file, pipe(`- [ ] ${LEVER_JOB} | Examplerobotics | ${TITLE} | New York, NY`));
      writeFileSync(join(r.dataDir, 'student-rows.tsv'), serializeTsv([...SIDECAR_HEADER], [{ url_key: urlKey(LEVER_JOB), url: LEVER_JOB, src: 'github:example-list', imported: '2026-12-14', extid: '', notes: listNotes(found) }]));
      await mergePost({ dataDir: r.dataDir, today: '2026-12-14' });
      const [row] = pendingOf(file);
      assert.equal(row.company, 'Example Robotics', name);
      assert.equal(marked(row), want, name);
    } finally {
      r.cleanup();
    }
  }
});

test('a dropped duplicate whose own cell names more places marks the row that stays', async () => {
  const row = (url, location, note) => `- [ ] ${url} | Example Robotics | ${TITLE} | ${location} | note: ${note}`;
  const ashbyUrl = 'https://jobs.ashbyhq.com/example/7';
  for (const [name, kept, dropped, want] of [
    ['the same link', 'New York, NY', row(ashbyUrl, 'New York, NY \u00b7 London, UK', 'src=ats-sweep'), true],
    ['another board', 'New York, NY', row(LEVER_JOB, 'New York, NY \u00b7 London, UK', 'src=ats-sweep'), true],
    ['one city of a longer list', 'New York, NY', row(ashbyUrl, 'New York, NY', 'src=ats-sweep; check=location'), true],
    ['two US places', 'New York, NY', row(ashbyUrl, 'New York, NY \u00b7 Austin, TX', 'src=ats-sweep'), false],
    ['no place named', 'New York, NY', row(ashbyUrl, 'unknown', 'src=ats-sweep'), false],
    ['a kept row that is asked anyway', 'London, UK', row(ashbyUrl, 'New York, NY \u00b7 London, UK', 'src=ats-sweep'), false],
  ]) {
    const r = planRoot();
    try {
      const file = join(r.dataDir, 'pipeline.md');
      writeFileSync(file, pipe(row(ashbyUrl, kept, 'src=ats-sweep')));
      writeFileSync(join(r.dataDir, 'pipeline.staging.md'), `${dropped}\n`);
      await mergePost({ dataDir: r.dataDir, today: '2026-12-14' });
      const rows = pendingOf(file);
      assert.deepEqual(rows.map((x) => [x.url, x.location, marked(x)]), [[ashbyUrl, kept, want]], name);
    } finally {
      r.cleanup();
    }
  }
});

test('a list row the merge drops from Pending, and a duplicate triage fails, mark the row that stays', async () => {
  const ashbyUrl = 'https://jobs.ashbyhq.com/example/7';
  const r = planRoot();
  try {
    const file = join(r.dataDir, 'pipeline.md');
    const listed = `- [ ] ${LEVER_JOB} | Example Robotics | ${TITLE} | New York, NY \u00b7 London, UK`;
    const own = `- [ ] ${ashbyUrl} | Example Robotics | ${TITLE} | New York, NY | note: src=ats-sweep`;
    writeFileSync(join(r.dataDir, 'student-rows.tsv'), serializeTsv([...SIDECAR_HEADER], [{ url_key: urlKey(LEVER_JOB), url: LEVER_JOB, src: 'github:example-list', imported: '2026-12-14', extid: '', notes: '' }]));
    for (const lines of [[listed, own], [own, listed]]) {
      writeFileSync(file, pipe(...lines));
      await mergePost({ dataDir: r.dataDir, today: '2026-12-14' });
      assert.deepEqual(pendingOf(file).map((x) => [x.url, marked(x)]), [[ashbyUrl, true]]);
    }
    for (const reason of [`duplicate of ${ashbyUrl} (same posting)`, `rule duplicate: same company and title as ${ashbyUrl} on another board`]) {
      writeFileSync(file, pipe(own, listed));
      await applyTriageFile({ pipelineFile: file, verdicts: parseResults(`TRIAGE: FAIL | ${LEVER_JOB} | 0.0/5 | ${reason}`), today: '2026-12-14' });
      assert.deepEqual(pendingOf(file).map((x) => [x.url, marked(x)]), [[ashbyUrl, true]], reason);
    }
  } finally {
    r.cleanup();
  }
});

test('the hourly scan marks a Pending or Flagged row whose posting it reads with further places', async () => {
  const row = (url, note = 'src=linkedin-alert; triage=4.2') => `${url} | Example Robotics | ${TITLE} | New York, NY | note: ${note}`;
  const jobs = (...allLocations) => parseBoard('lever', leverBody('New York, NY', ['New York, NY', ...allLocations]), 'Example Robotics', WD);
  for (const [name, read, seen, want] of [
    ['London second', jobs('London'), false, true],
    ['London second, read on an earlier scan', jobs('London'), true, true],
    ['two US places', jobs('Austin, TX'), false, false],
    ['a job card with no place', [{ url: LEVER_JOB, company: 'Example Robotics', title: TITLE }], false, false],
  ]) {
    for (const section of ['Pending', 'Flagged']) {
      const r = planRoot();
      try {
        writeFileSync(join(r.root, 'config', 'student.yml'), 'timezone: America/Chicago\nonboarding:\n  complete: true\n');
        const file = join(r.dataDir, 'pipeline.md');
        writeFileSync(file, `# Pipeline\n\n## Pending\n\n${section === 'Pending' ? `- [ ] ${row(LEVER_JOB)}` : ''}\n\n## Flagged\n\n${section === 'Flagged' ? `- ${row(LEVER_JOB, 'src=linkedin-alert; flag=browser-jd')}` : ''}\n\n## Processed\n`);
        const seenRows = seen ? [{ url_key: urlKey(LEVER_JOB), title_key: 'x', first_seen: '2026-12-13', board: 'lever:examplerobotics' }] : null;
        await ingestJobs({ paths: r.paths, config: {}, today: '2026-12-14', jobs: read, ...(seenRows ? { seenRows } : {}) });
        const rows = sectionRows(parsePipeline(readFileSync(file, 'utf8')), section).map((x) => x.row);
        assert.deepEqual(rows.map((x) => [x.url, marked(x)]), [[LEVER_JOB, want]], `${name}, ${section}`);
        // A posting the title or location filter kept out of the queue still says where it is.
        if (!want || section === 'Flagged') continue;
        writeFileSync(file, pipe(`- [ ] ${row(LEVER_JOB)}`));
        await ingestJobs({ paths: r.paths, config: {}, today: '2026-12-14', jobs: [], read });
        assert.equal(marked(pendingOf(file)[0]), true, `${name}, filtered out`);
      } finally {
        r.cleanup();
      }
    }
  }
});

test('a posting location the pack cannot read is not called a place abroad', async () => {
  const s = sessionRoot({ plan: (dir) => ({ ...PLAN(dir), location: 'Fontana, CA', fields: [radio(COUNTRY[1])] }) });
  try {
    await s.run(['leftovers', '--batch-id', BATCH]);
    const said = s.lines.join('\n');
    assert.match(said, /the pack cannot tell from its location that it is in the US only/);
    assert.doesNotMatch(said, /not US only here/);
  } finally {
    s.cleanup();
  }
});

test('a perk beside the place in an alert line is not a second place', async () => {
  for (const perk of ['Paid', 'Unpaid', 'Paid internship', 'Benefits']) {
    const body = `Software Engineering Intern\nExample Robotics\nInternship \u00b7 Seattle, WA \u00b7 ${perk}`;
    const { row } = await stagedAlert('no-reply@joinhandshake.com', body);
    assert.equal(row.location, 'Seattle, WA', perk);
    assert.equal(marked(row), false, perk);
  }
});

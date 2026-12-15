// Shared module. Source of truth: career-ops-student-pack lib/shared/metros.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The largest US metro areas as core city plus member cities, for the location rule in each repo's jd-rules port: a
// posting in a city of a metro the user listed (by any of its cities or by the metro's name) is not a location mismatch,
// even across a state line (Jersey City for New York, Arlington for Washington DC). A metro the table lacks is added in
// config (pack metro_extra, personal triage.metro_extra: metro name -> list of cities). Cities are matched by name, with
// the state checked when the place gives one, so a same-named city in another state never matches. Pure.

// name -> { states, cities }. Each city is matched whole, case-blind; states are the metro's two-letter codes.
export const METROS = Object.freeze({
  'new york': { states: ['NY', 'NJ', 'CT'], cities: ['new york', 'new york city', 'nyc', 'manhattan', 'brooklyn', 'queens', 'bronx', 'staten island', 'jersey city', 'newark', 'hoboken', 'yonkers', 'white plains', 'stamford', 'long island city', 'paterson', 'edison'] },
  'los angeles': { states: ['CA'], cities: ['los angeles', 'santa monica', 'long beach', 'pasadena', 'burbank', 'glendale', 'irvine', 'anaheim', 'santa ana', 'culver city', 'el segundo', 'torrance', 'costa mesa', 'playa vista'] },
  chicago: { states: ['IL', 'IN', 'WI'], cities: ['chicago', 'evanston', 'naperville', 'schaumburg', 'oak brook', 'aurora', 'joliet', 'elgin', 'deerfield', 'northbrook', 'gary'] },
  dallas: { states: ['TX'], cities: ['dallas', 'fort worth', 'arlington', 'plano', 'irving', 'frisco', 'richardson', 'garland', 'mckinney', 'addison', 'denton'] },
  houston: { states: ['TX'], cities: ['houston', 'the woodlands', 'sugar land', 'katy', 'pasadena', 'pearland', 'spring', 'conroe', 'baytown'] },
  washington: { states: ['DC', 'VA', 'MD'], cities: ['washington', 'washington dc', 'washington d.c.', 'arlington', 'alexandria', 'reston', 'mclean', 'tysons', 'herndon', 'fairfax', 'bethesda', 'rockville', 'silver spring', 'chantilly', 'falls church', 'gaithersburg', 'columbia', 'vienna'] },
  philadelphia: { states: ['PA', 'NJ', 'DE'], cities: ['philadelphia', 'camden', 'cherry hill', 'king of prussia', 'wilmington', 'conshohocken', 'malvern', 'norristown'] },
  miami: { states: ['FL'], cities: ['miami', 'fort lauderdale', 'west palm beach', 'boca raton', 'hollywood', 'coral gables', 'doral', 'miami beach'] },
  atlanta: { states: ['GA'], cities: ['atlanta', 'alpharetta', 'marietta', 'sandy springs', 'duluth', 'roswell', 'norcross', 'decatur', 'kennesaw'] },
  boston: { states: ['MA', 'NH'], cities: ['boston', 'cambridge', 'somerville', 'waltham', 'burlington', 'quincy', 'newton', 'woburn', 'lexington', 'framingham', 'bedford', 'needham'] },
  phoenix: { states: ['AZ'], cities: ['phoenix', 'scottsdale', 'tempe', 'mesa', 'chandler', 'gilbert', 'glendale', 'peoria'] },
  'san francisco bay area': { states: ['CA'], cities: ['san francisco', 'oakland', 'san jose', 'berkeley', 'palo alto', 'mountain view', 'sunnyvale', 'menlo park', 'redwood city', 'cupertino', 'fremont', 'san mateo', 'south san francisco', 'emeryville', 'milpitas', 'foster city', 'san carlos', 'burlingame', 'pleasanton'] },
  'riverside': { states: ['CA'], cities: ['riverside', 'san bernardino', 'ontario', 'corona', 'temecula', 'rancho cucamonga'] },
  detroit: { states: ['MI'], cities: ['detroit', 'dearborn', 'troy', 'ann arbor', 'southfield', 'warren', 'auburn hills', 'novi', 'livonia'] },
  seattle: { states: ['WA'], cities: ['seattle', 'bellevue', 'redmond', 'kirkland', 'tacoma', 'everett', 'renton', 'bothell', 'issaquah'] },
  minneapolis: { states: ['MN', 'WI'], cities: ['minneapolis', 'saint paul', 'st. paul', 'st paul', 'bloomington', 'eden prairie', 'plymouth', 'eagan', 'edina', 'minnetonka'] },
  'san diego': { states: ['CA'], cities: ['san diego', 'la jolla', 'carlsbad', 'chula vista', 'oceanside', 'escondido', 'sorrento valley'] },
  tampa: { states: ['FL'], cities: ['tampa', 'st. petersburg', 'st petersburg', 'clearwater', 'brandon', 'lakeland'] },
  denver: { states: ['CO'], cities: ['denver', 'aurora', 'boulder', 'lakewood', 'englewood', 'centennial', 'broomfield', 'littleton', 'golden', 'westminster'] },
  baltimore: { states: ['MD'], cities: ['baltimore', 'towson', 'columbia', 'annapolis', 'linthicum'] },
  'st. louis': { states: ['MO', 'IL'], cities: ['st. louis', 'st louis', 'saint louis', 'clayton', 'chesterfield', 'creve coeur'] },
  orlando: { states: ['FL'], cities: ['orlando', 'kissimmee', 'lake mary', 'winter park', 'sanford'] },
  charlotte: { states: ['NC', 'SC'], cities: ['charlotte', 'concord', 'gastonia', 'rock hill', 'matthews'] },
  'san antonio': { states: ['TX'], cities: ['san antonio', 'new braunfels'] },
  portland: { states: ['OR', 'WA'], cities: ['portland', 'beaverton', 'hillsboro', 'vancouver', 'lake oswego', 'tigard', 'gresham'] },
  austin: { states: ['TX'], cities: ['austin', 'round rock', 'cedar park', 'georgetown', 'san marcos', 'pflugerville'] },
  pittsburgh: { states: ['PA'], cities: ['pittsburgh', 'cranberry township', 'canonsburg'] },
  sacramento: { states: ['CA'], cities: ['sacramento', 'roseville', 'folsom', 'davis', 'elk grove', 'rancho cordova'] },
  'las vegas': { states: ['NV'], cities: ['las vegas', 'henderson', 'north las vegas'] },
  nashville: { states: ['TN'], cities: ['nashville', 'franklin', 'brentwood', 'murfreesboro'] },
  'raleigh-durham': { states: ['NC'], cities: ['raleigh', 'durham', 'cary', 'chapel hill', 'morrisville', 'research triangle park', 'rtp'] },
  'salt lake city': { states: ['UT'], cities: ['salt lake city', 'lehi', 'provo', 'sandy', 'draper', 'south jordan', 'ogden'] },
  columbus: { states: ['OH'], cities: ['columbus', 'dublin', 'westerville', 'worthington'] },
  indianapolis: { states: ['IN'], cities: ['indianapolis', 'carmel', 'fishers', 'noblesville'] },
  cleveland: { states: ['OH'], cities: ['cleveland', 'akron', 'beachwood', 'independence'] },
  'kansas city': { states: ['MO', 'KS'], cities: ['kansas city', 'overland park', 'olathe', 'lenexa', 'lees summit'] },
  cincinnati: { states: ['OH', 'KY'], cities: ['cincinnati', 'mason', 'covington', 'florence'] },
});

const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.]$/, '');

// Full state names as postings write them ("Arlington, Virginia"), to the two-letter codes the table uses.
const STATE_CODES = Object.freeze({
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE',
  'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA',
  kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
  'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR',
  pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT',
  vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
});

// "Jersey City, NJ" or "Jersey City, New Jersey" -> { city: 'jersey city', state: 'NJ' }; "Jersey City" ->
// { city: 'jersey city', state: null }.
function splitPlace(place) {
  const s = String(place ?? '').trim().replace(/\s+/g, ' ');
  const m = /^(.*?),\s*([A-Za-z]{2})(?:\s+\d{5})?$/.exec(s);
  if (m) return { city: norm(m[1]), state: m[2].toUpperCase() };
  const full = /^(.*?),\s*([A-Za-z][A-Za-z .]+?)(?:\s+\d{5})?$/.exec(s);
  const code = full ? STATE_CODES[norm(full[2])] : null;
  return code ? { city: norm(full[1]), state: code } : { city: norm(s.split(',')[0]), state: null };
}

// A work-mode word and the separators before a place ("Hybrid - Jersey City, NJ", " - Jersey City, NJ") name no city.
const LEAD_MODE = /^[\s\-\u2013\u2014,:|]*(?:(?:hybrid|remote|on-?site|in[- ]office|in[- ]person)\b[\s\-\u2013\u2014,:|]*)?/i;

/**
 * metroOf(place, extra) -> the metro name a place lies in, or null. place: a city with an optional state code ("Jersey
 * City, NJ") or a metro name ("New York", "San Francisco Bay Area"). extra: { metro name: [cities] } from config, checked
 * before the table and with no state check. A city in two metros of the table (Arlington TX and Arlington VA) is told
 * apart by the state; without one the first metro listed wins. A leading work-mode word and separators are dropped first.
 */
export function metroOf(place, extra = {}) {
  const { city, state } = splitPlace(String(place ?? '').replace(LEAD_MODE, ''));
  if (!city) return null;
  for (const [name, cities] of Object.entries(extra ?? {})) {
    if (norm(name) === city || (Array.isArray(cities) && cities.some((c) => splitPlace(c).city === city))) return norm(name);
  }
  if (Object.hasOwn(METROS, city) && !state) return city;
  for (const [name, m] of Object.entries(METROS)) {
    if (m.cities.includes(city) && (!state || m.states.includes(state))) return name;
  }
  return null;
}

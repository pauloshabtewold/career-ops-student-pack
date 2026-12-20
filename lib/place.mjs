// Where the student lives, as config/profile.yml says it, and whether a city box that completed the typed city
// ("Portland" -> "Portland, Oregon, United States") completed it to the right place. apply-gate.mjs reads a city field
// with it, so a form that names the region is not reported as a wrong answer, and one that picked the same city name in
// another state is.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';

const US_STATES = Object.freeze({
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico',
  NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
  SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
});
const UNITED_STATES = 'united states';
const COUNTRY_NAMES = Object.freeze({ 'united states of america': UNITED_STATES, usa: UNITED_STATES, us: UNITED_STATES, uk: 'united kingdom' });

const text = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const plain = (v) => text(v).toLowerCase().replace(/\./g, '');
const partsOf = (v) => text(v).split(',').map(plain).filter(Boolean);
const regionName = (v) => plain(US_STATES[plain(v).toUpperCase()] ?? v);
const countryName = (v) => COUNTRY_NAMES[plain(v)] ?? plain(v);
const US_REGIONS = new Set(Object.values(US_STATES).map(plain));
const block = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const first = (...values) => values.map(text).find(Boolean) ?? '';

/**
 * placeOf(profile) -> { city, region, country }: where the student lives, '' for each part the profile does not hold.
 * An answer saved for forms comes first, then the location block, then the parts of candidate.location ("City, Region,
 * Country").
 */
export function placeOf(profile) {
  const doc = block(profile);
  const answers = block(doc.application_answers);
  const location = block(doc.location);
  const candidate = block(doc.candidate);
  const line = text(candidate.location).split(',');
  return {
    city: first(answers.city, location.city, candidate.city, line[0]),
    region: first(answers.state, answers.state_province, answers.province, location.state, location.region, location.province, candidate.state, line[1]),
    country: first(location.country, candidate.country, answers.country, line[2]),
  };
}

/** profilePlace({ configDir }) -> placeOf config/profile.yml; every part is '' when the file is missing or broken. */
export function profilePlace({ configDir }) {
  const file = join(configDir, 'profile.yml');
  if (!existsSync(file)) return placeOf(null);
  try {
    return placeOf(yaml.load(readFileSync(file, 'utf8')));
  } catch (err) {
    if (err instanceof yaml.YAMLException) return placeOf(null);
    throw err;
  }
}

/**
 * cityFit(planValue, pageValue, place) -> null when the page value is not the planned city completed (another city,
 * region or country, no region shown, or a longer address), 'ok' when its region is the student's, 'check' when nothing on file says which
 * region that is. The region is the plan's own second part, else the profile's when the profile is about that same city;
 * a country alone never settles it, since a city name repeats within one.
 */
export function cityFit(planValue, pageValue, place = {}) {
  const plan = partsOf(planValue);
  const page = partsOf(pageValue);
  if (!plan.length || page.length < 2 || page.length > 3 || plan[0] !== page[0] || /^(yes|no)$/.test(plan[0])) return null;
  const [, pageRegion, pageCountry] = page;
  // "Toronto, Canada" names the country second: it is no region to compare.
  const countrySecond = plan.length === 2 && pageCountry !== undefined && countryName(plan[1]) === countryName(pageCountry);
  const sameCity = !plain(place.city) || plain(place.city) === plan[0];
  const region = plan[1] && !countrySecond ? plan[1] : sameCity ? plain(place.region) : '';
  if (!region) return 'check';
  if (regionName(region) !== regionName(pageRegion)) return null;
  const country = plan[2] ?? (US_REGIONS.has(regionName(region)) ? UNITED_STATES : plain(place.country));
  if (pageCountry !== undefined && country && countryName(country) !== countryName(pageCountry)) return null;
  return 'ok';
}

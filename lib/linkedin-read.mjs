// One LinkedIn read ingest for the session's browser queue and the scheduled read runner: both read the same pages, so
// both end here and parse them the same way. beginFresh picks the next saved search and marks the rotation read; every
// finish* takes the page as frame text ('URL:'/'TITLE:' lines, page-capture.mjs readOutputFromCapture) and starts with
// the LinkedIn guard, so a signed-out or checkpoint page changes the guard state and is never parsed as data. Callers
// check the acknowledgement, the guard and the budget before the page opens.
import { join } from 'node:path';
import { writeAtomic } from './tsv.mjs';
import { splitFrame } from './shared/linkedin-guard.mjs';
import { companyIdFrom, peopleAt } from './shared/outreach-plan.mjs';
import { inboxMessages, parseAcceptedConnections, parseLinkedInInbox } from './shared/reply-watch.mjs';
import { markCards, markOk, markRead, pickSearch } from './shared/search-rotation.mjs';
import { readArchetypes, savedSearches } from '../scripts/alert-plan.mjs';
import { parsePeople, saveCompanyId, saveFound } from '../scripts/contact-search.mjs';
import { ROTATION_FILE, ingestJobs, linkedinJobs, readRotation } from '../scripts/fresh-scan.mjs';
import { FEED_URL, observeLinkedIn } from '../scripts/linkedin-guard.mjs';
import { poll, recordAccepted } from '../scripts/reply-watch.mjs';

export const LINKEDIN_MESSAGING_URL = 'https://www.linkedin.com/messaging/';
export const LINKEDIN_ACCEPTED_URL = 'https://www.linkedin.com/mynetwork/invite-connect/connections/';
export const LINKEDIN_FEED_URL = FEED_URL;

// The next saved search, with the rotation marked read: the read spends its place whether or not the page loads.
export function beginFresh({ paths, config, now = new Date() }) {
  const searches = savedSearches({ config, archetypes: readArchetypes(paths.dataDir) });
  const pick = pickSearch(searches, readRotation(paths.dataDir), now);
  writeAtomic(join(paths.dataDir, ROTATION_FILE), `${JSON.stringify(markRead(readRotation(paths.dataDir), pick.search, now, searches))}\n`);
  return { search: pick.search, url: pick.url, windowS: pick.windowS, index: pick.index, count: searches.length, at: now.toISOString() };
}

// The guard reads the page first: { mode, state, page }; anything but mode run means the caller stops its LinkedIn work.
async function observe({ paths, config, output, url = '', now = new Date(), today, deps = {} }) {
  const page = splitFrame(output, url);
  const seen = await observeLinkedIn({ paths, config, page, now, ...(today ? { today } : {}), deps });
  return { mode: seen.mode, state: seen.verdict?.state ?? 'unknown', page };
}

// A saved-search page: rotation marked ok, job cards queued in Pending like the fresh scan's.
export async function finishFresh({ paths, config, output, pick, now = new Date(), today, deps = {} }) {
  const seen = await observe({ paths, config, output, url: pick?.url, now, today, deps });
  if (seen.mode !== 'run') return { mode: seen.mode, state: seen.state };
  const jobs = linkedinJobs(seen.page.text);
  // The zero-card count goes with the rotation: a loaded page with no card and no "no matching jobs" notice counts
  // toward the broken-page warning in the daily feed health (shared/search-rotation.mjs brokenSearches).
  if (pick?.search) {
    const searches = savedSearches({ config, archetypes: readArchetypes(paths.dataDir) });
    const next = markCards(markOk(readRotation(paths.dataDir), pick.search, new Date(pick.at ?? now), searches), pick.search, jobs.length, seen.page.text, searches);
    writeAtomic(join(paths.dataDir, ROTATION_FILE), `${JSON.stringify(next)}\n`);
  }
  const { added, failed } = await ingestJobs({ paths, config, today, jobs });
  return { mode: 'run', state: seen.state, read: jobs.length, added, failed };
}

// The messaging page: conversations go to reply-watch poll, which matches them to contacts and drafts answers.
export async function finishMessages({ paths, config, output, now = new Date(), today, deps = {}, say = () => {} }) {
  const seen = await observe({ paths, config, output, url: LINKEDIN_MESSAGING_URL, now, today, deps });
  if (seen.mode !== 'run') return { mode: seen.mode, state: seen.state };
  const threads = parseLinkedInInbox(seen.page.text);
  await poll({ paths, config, today, now, messages: inboxMessages(threads, now.toISOString()), deps, say });
  return { mode: 'run', state: seen.state, read: threads.length };
}

// The connections page: invitations that were accepted are recorded on the contact rows.
export async function finishAccepted({ paths, config, output, now = new Date(), today, deps = {} }) {
  const seen = await observe({ paths, config, output, url: LINKEDIN_ACCEPTED_URL, now, today, deps });
  if (seen.mode !== 'run') return { mode: seen.mode, state: seen.state };
  const recorded = await recordAccepted(paths, parseAcceptedConnections(seen.page.text), today);
  return { mode: 'run', state: seen.state, recorded };
}

// A people search page for one company: the people found are saved for the outreach lanes.
// tag: fields every person found gets (the alumni search passes { school }).
export async function finishPeople({ paths, config, output, company, url = '', now = new Date(), today, deps = {}, tag = {} }) {
  const seen = await observe({ paths, config, output, url, now, today, deps });
  if (seen.mode !== 'run') return { mode: seen.mode, state: seen.state };
  // peopleAt: under the currentCompany facet LinkedIn already filtered by employer, so only a headline naming another
  // employer or a former tag is dropped; without the facet a lane search also returns people employed elsewhere, so the
  // headline must name the company as employer.
  const people = peopleAt(parsePeople(seen.page.text, company), company, url);
  // The company id a result links is kept, so the next search for the company uses the currentCompany facet.
  const learned = companyIdFrom(seen.page.text, company);
  if (learned) saveCompanyId(paths.dataDir, company, learned);
  await saveFound(paths.dataDir, people.map((p) => ({ ...p, ...tag, source: 'linkedin' })), today);
  return { mode: 'run', state: seen.state, read: people.length };
}

// The guard's sign-in probe: the page only moves the guard state.
export async function finishProbe({ paths, config, output, now = new Date(), today, deps = {} }) {
  const seen = await observe({ paths, config, output, url: FEED_URL, now, today, deps });
  return { mode: seen.mode, state: seen.state };
}

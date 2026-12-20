// Zero-model employer lookup (the personal local/v2/lib/employer-lookup.mjs contract) for a Flagged or alert row that names a company and a title but points at an aggregator,
// a LinkedIn /jobs/view/ page or no URL. A board the user already tracks in portals.yml (any list of { name,
// careers_url } entries: tracked companies and the sweep, research and big-tech blocks) is read first, because it is
// known to be that employer; only then are the Greenhouse, Lever and Ashby slug guesses of findAtEmployer tried. The
// answer is always an employer URL or null: an aggregator or short-link URL is never returned, because a Flagged row
// exists exactly because such a link cannot be applied through.
import { boardOf, lookupMark, readBoard } from './ats-boards.mjs';
import { classifyUrl, findAtEmployer, normTitle, pickPosting } from '../plugins/github-lists/_resolve.mjs';

// portals.yml may hold top-level lists that are not company entries (a list of strings such as skip_tiers), so only
// entries with a name are read.
const entriesOf = (portals) => Object.values(portals ?? {}).filter(Array.isArray).flatMap((list) => list.filter((e) => typeof e?.name === 'string'));
const text = (v) => String(v ?? '');

/** boardsFor(company, portals) -> [{ kind, slug, ..., company }] the portals.yml entries naming this company. */
export function boardsFor(company, portals) {
  const want = normTitle(text(company));
  if (!want) return [];
  const boards = [];
  for (const e of entriesOf(portals)) {
    if (e.enabled === false || normTitle(e.name) !== want) continue;
    const board = boardOf(text(e.careers_url));
    if (board) boards.push({ ...board, company: e.name });
  }
  return boards;
}

const employerUrl = (url) => (url && classifyUrl(url) === 'employer' ? url : null);

/**
 * findEmployerPosting({ company, title, location }, { portals, fetch, deadline }) -> { url, how, places? }. url is null when
 * no board answered with exactly one matching posting; how names the board or the reason. places is 'partial' when the
 * posting is in places the row's location leaves out (lib/ats-boards.mjs lookupMark): the caller marks the row with it.
 */
export async function findEmployerPosting(given, { portals = {}, fetch: fetchFn, deadline = Infinity } = {}) {
  const row = { company: text(given?.company).trim(), title: text(given?.title).trim(), location: text(given?.location), url: text(given?.url) };
  if (!row.company || !row.title) return { url: null, how: 'no company or title to look up' };
  const misses = [];
  for (const board of boardsFor(row.company, portals)) {
    if (Date.now() > deadline) return { url: null, how: 'deferred: time budget reached' };
    try {
      const jobs = await readBoard(board, fetchFn);
      const hit = pickPosting(jobs.map((j) => ({ url: j.url, title: text(j.title), loc: text(j.location), places: j.places, check: j.check })), row.title, row.location);
      const url = employerUrl(hit?.url);
      if (url) return { url, how: `${board.kind} board in portals.yml`, ...lookupMark(hit, row.location) };
      misses.push(`${board.kind} board had no single match`);
    } catch (err) {
      // One unreadable board is not an answer about the employer: it is named in `how` and the guesses still run.
      misses.push(err instanceof Error ? err.message : String(err));
    }
  }
  const res = await findAtEmployer(row, { fetch: fetchFn, deadline });
  const url = employerUrl(res?.url);
  return url ? { url, how: res.how, ...lookupMark(res, row.location) } : { url, how: [...misses, res?.how ?? 'not found at employer'].join('; ') };
}

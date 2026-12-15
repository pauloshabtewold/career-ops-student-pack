// Shared module. Source of truth: career-ops-student-pack lib/shared/job-rank.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The daily ranker both repos use. Order: rows with a referral, then rows with a warm contact, then everyone else, unless
// there is a strong reason not to apply (a likely ghost posting or a very low score), which drops the row back to the
// main list. Inside a tier: the score, nudged by soft preferences and the repo's own nudges, plus a boost for a posting
// 3 days old or less by its real posted date (no boost when the date is unknown), minus a penalty for a likely ghost.
// A row with no job text (fitUnknown) has no real fit score, so it sorts after every scored row of its tier.
// The pick takes at most perCompany rows per company and holds companies the user is already in process with. The role
// mix is opt-in (opts.roleMix, from rank.role_mix): capping a role type let weaker rows of another type outrank better
// ones, so with no setting the picks follow the score alone. A posting whose text addressed the AI (anomaly) is held for the person
// and never picked. Spares are the next rows that still fit the company limits, so the repo's live check right before
// applying can give a dead row's slot to the next one without breaking a cap. Scores only rank: nothing here cuts a row for
// its score.
// Pure: rows and settings in, ordered rows out; the repos read the files and run the live check.

export const DEFAULTS = Object.freeze({ n: 10, perCompany: 2, freshDays: 3, freshBoost: 0.3, ghostPenalty: 0.5, mixShare: null, strongNoScore: 2.0, ghostReposts: 2, ghostAgeDays: 45 });

const round2 = (n) => Math.round(n * 100) / 100;
const lower = (s) => String(s ?? '').toLowerCase();

// A broad role type from a title, for the daily mix. A repo may pass its own (track, family) instead.
export function roleType(title) {
  const t = lower(title);
  const kind = /\b(intern(ship)?|co-?op)\b/.test(t) ? 'intern' : /\b(new ?grad|graduate|entry[- ]level|junior|associate)\b/.test(t) ? 'early' : 'role';
  const field = /\b(test|qa|quality|sdet)\b/.test(t)
    ? 'test'
    : /\b(data|analytics?|analyst|scientist|machine learning|ml|ai)\b/.test(t)
      ? 'data'
      : /\b(software|developer|engineer(ing)?|swe|frontend|backend|full[- ]?stack)\b/.test(t)
        ? 'software'
        : 'other';
  return `${field}-${kind}`;
}

// A likely ghost posting: reposted ghostReposts times or more, or open longer than ghostAgeDays by its real date.
// The free filters already dropped the clear stale reposts; this is the softer signal that only lowers the rank.
export const likelyGhost = ({ reposts = 0, ageDays = null } = {}, opts = {}) => {
  const o = { ...DEFAULTS, ...opts };
  return (Number(reposts) || 0) >= o.ghostReposts || (ageDays !== null && ageDays > o.ghostAgeDays);
};

// Soft preference nudges: [{ match: regex text, weight: score points }] read against title, company and location.
export function softNudge(row, prefs = []) {
  const hay = `${row.title ?? ''} ${row.company ?? ''} ${row.location ?? ''}`;
  let sum = 0;
  const hits = [];
  for (const p of prefs) {
    let re;
    try {
      re = new RegExp(p.match, 'i');
    } catch {
      continue;
    }
    if (re.test(hay) && Number.isFinite(Number(p.weight))) {
      sum += Number(p.weight);
      hits.push(p.label ?? p.match);
    }
  }
  return { nudge: sum, hits };
}

// Ranks rows. Each row: { url, company, title, location, score (0-5, or a repo's weighted score), triage (the raw 0-5
// fit, when score is weighted), key (company key), ageDays (real posted age or null), reposts, referral, warm, anomaly,
// nudge (repo's own score points), nudgeWhy, roleType, fitUnknown (no job text, so no fit) }. opts: DEFAULTS plus { inProcess: Set of company keys, softPrefs,
// appliedToday: Map key -> count, maxPerCompany: Map key -> room, spares: count, roleMix: share of n per role type or
// null for no mix }. n is the daily count: the role mix is
// measured against it. Returns { picks, bench, spares, held }: picks in order (with rank fields), bench the eligible rows
// that did not fit (in order), spares the first `spares` bench rows that fit the company limits together with the picks,
// held the in-process and anomaly rows with their reason.
export function rankJobs(rows, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  if (opts.roleMix !== undefined && opts.roleMix !== null) o.mixShare = opts.roleMix;
  const inProcess = o.inProcess ?? new Set();
  const held = [];
  const scored = [];
  for (const r of rows) {
    if (inProcess.has(r.key)) {
      held.push({ ...r, why: 'company in process' });
      continue;
    }
    if (r.anomaly) {
      held.push({ ...r, why: 'held for your review: the posting text addressed the AI' });
      continue;
    }
    const ghost = r.ghost ?? likelyGhost({ reposts: r.reposts, ageDays: r.ageDays }, o);
    const fresh = r.ageDays !== null && r.ageDays !== undefined && r.ageDays <= o.freshDays;
    const soft = softNudge(r, o.softPrefs ?? []);
    const adjusted = round2(Number(r.score) + soft.nudge + (r.nudge ?? 0) + (fresh ? o.freshBoost : 0) - (ghost ? o.ghostPenalty : 0));
    // The triage fit, not the weighted score, decides a strong no: the weighted score mixes in freshness.
    const strongNo = ghost || Number(r.triage ?? r.tri ?? r.score) < o.strongNoScore;
    const tier = !strongNo && r.referral ? 0 : !strongNo && r.warm ? 1 : 2;
    const why = [r.fitUnknown && 'fit unknown (no job text)', r.referral && 'referral ready', r.warm && 'warm contact', strongNo && (r.referral || r.warm) && 'contact kept in line (weak fit or likely ghost)', fresh && 'fresh', ghost && 'likely ghost', ...soft.hits.map((h) => `prefers ${h}`), r.nudgeWhy].filter(Boolean);
    scored.push({ ...r, fitUnknown: r.fitUnknown === true, ghost, fresh, tier, adjusted, roleType: r.roleType ?? roleType(r.title), why: [...why, ...(r.whyExtra ?? [])].join(', ') });
  }
  scored.sort((a, b) => a.tier - b.tier || Number(a.fitUnknown) - Number(b.fitUnknown) || b.adjusted - a.adjusted || (a.tiebreak ?? 0) - (b.tiebreak ?? 0) || Number(b.score) - Number(a.score) || String(a.url).localeCompare(String(b.url)));
  const { picks, bench, spares } = pick(scored, o);
  return { picks, bench, spares, held };
}

// Two passes: with a role mix set, the first keeps each role type to mixShare of n while more than one type is eligible;
// the second fills what is left in order. Company limits hold in both.
function pick(sorted, o) {
  // perCo counts today's applications plus this list's picks; picked counts this list only, against maxPerCompany (the
  // room a repo's own company cap leaves).
  const perCo = new Map(o.appliedToday ?? []);
  const picked = new Map();
  const room = (k) => Math.min(o.perCompany - (perCo.get(k) ?? 0), (o.maxPerCompany?.get?.(k) ?? Infinity) - (picked.get(k) ?? 0));
  const types = new Set(sorted.map((r) => r.roleType));
  const mixOn = Number.isFinite(Number(o.mixShare)) && o.mixShare !== null && Number(o.mixShare) > 0;
  const typeCap = mixOn && types.size > 1 ? Math.max(1, Math.ceil(o.n * o.mixShare)) : Infinity;
  const perType = new Map();
  const taken = new Set();
  const picks = [];
  const tryTake = (r, capTypes) => {
    if (picks.length >= o.n || taken.has(r) || room(r.key) <= 0) return;
    // Referral and warm rows are never deferred for the mix: they go first by design.
    if (capTypes && r.tier === 2 && (perType.get(r.roleType) ?? 0) >= typeCap) return;
    taken.add(r);
    picks.push(r);
    perCo.set(r.key, (perCo.get(r.key) ?? 0) + 1);
    picked.set(r.key, (picked.get(r.key) ?? 0) + 1);
    perType.set(r.roleType, (perType.get(r.roleType) ?? 0) + 1);
  };
  for (const r of sorted) tryTake(r, true);
  for (const r of sorted) tryTake(r, false);
  // Keep the ranked order in the output: the second pass may have added rows that sort above first-pass picks.
  const order = new Map(sorted.map((r, i) => [r, i]));
  picks.sort((a, b) => order.get(a) - order.get(b));
  const bench = sorted.filter((r) => !taken.has(r));
  // Spares count against the same limits as the picks, so whichever of picks plus spares get used, no company passes its
  // limit for the day.
  const spares = [];
  for (const r of bench) {
    if (spares.length >= (o.spares ?? 0)) break;
    if (room(r.key) <= 0) continue;
    spares.push(r);
    perCo.set(r.key, (perCo.get(r.key) ?? 0) + 1);
    picked.set(r.key, (picked.get(r.key) ?? 0) + 1);
  }
  return { picks: picks.map((r, i) => ({ ...r, rank: i + 1 })), bench, spares };
}

// The line users read about the daily count, shown with the ranked list and in the daily summary.
export const dailyCountLine = (n) => `Top ${n} a day get a full application (applications per day: ${n}). Ask to lower it any time, for example "5 applications a day".`;

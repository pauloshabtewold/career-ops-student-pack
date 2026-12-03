// Shared module. Source of truth: career-ops-student-pack lib/shared/lookalike.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// Look-alike companies: employers that resemble the ones the user liked, as suggestions only. "Liked" is read from the
// tracker (applied, heard back, interviewed, offered, or scored high). "Resembles" is plain word overlap between what
// each company posts: the domain words in its posting titles, the tags it carries and the lists or boards it was found
// on. No model and no network; nothing is added to portals.yml or the pipeline. It takes rows as inputs and reads no
// file.

// How much each tracker status says the user liked the company. A high score adds HIGH_SCORE_WEIGHT on top.
export const STATUS_WEIGHT = Object.freeze({ hired: 4, offer: 4, interview: 3, assessment: 2, responded: 2, applied: 1 });
const HIGH_SCORE_WEIGHT = 1;

// Words every posting title shares; they say nothing about what a company does.
const STOP = new Set(('a an and or of for to in at on with by the from as is are be new grad graduate early career entry level junior senior sr staff ' +
  'principal lead intern internship interns co op coop summer fall spring winter full time part remote hybrid onsite site us usa ' +
  'united states i ii iii iv 1 2 3 engineer engineering engineers developer development associate assistant specialist analyst ' +
  'role position job jobs opportunity program team rotational rotation university student students campus hire hiring apply ' +
  'based all any our your you we').split(' '));

const compact = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function scoreOf(v) {
  const n = Number.parseFloat(String(v ?? '').split('/')[0]);
  return Number.isFinite(n) ? n : null;
}

/**
 * Liked companies from tracker rows [{ company, status, score }], strongest first: [{ company, weight, reasons }].
 * A company's weight is its best row's status weight plus HIGH_SCORE_WEIGHT when any row scored minScore or more.
 */
export function likedCompanies(rows, { minScore = 4.0 } = {}) {
  const by = new Map();
  for (const r of rows ?? []) {
    const company = squash(r?.company);
    if (!company || company === '?') continue;
    const key = compact(company);
    const status = String(r?.status ?? '').trim().toLowerCase();
    const score = scoreOf(r?.score);
    const e = by.get(key) ?? { company, status: 0, high: false, reasons: [] };
    const w = STATUS_WEIGHT[status] ?? 0;
    if (w > e.status) e.status = w;
    if (w && !e.reasons.includes(status)) e.reasons.push(status);
    if (score !== null && score >= minScore && !e.high) {
      e.high = true;
      e.reasons.push(`score ${score}`);
    }
    by.set(key, e);
  }
  return [...by.values()]
    .map((e) => ({ company: e.company, weight: e.status + (e.high ? HIGH_SCORE_WEIGHT : 0), reasons: e.reasons }))
    .filter((e) => e.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.company.localeCompare(b.company));
}

const words = (text) => String(text ?? '').toLowerCase().split(/[^a-z0-9+#]+/).filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w));

/**
 * Word sets per company from records [{ company, title, source, tags }]: title words, tag:<tag> and src:<source>.
 * Returns Map(compact name -> { company, tokens: Set, postings }).
 */
export function companyProfiles(records) {
  const out = new Map();
  for (const r of records ?? []) {
    const company = squash(r?.company);
    if (!company || company === '?') continue;
    const key = compact(company);
    const p = out.get(key) ?? { company, tokens: new Set(), postings: 0 };
    for (const w of words(r.title)) p.tokens.add(w);
    for (const t of Array.isArray(r.tags) ? r.tags : []) if (squash(t)) p.tokens.add(`tag:${squash(t).toLowerCase()}`);
    if (squash(r.source)) p.tokens.add(`src:${squash(r.source).toLowerCase()}`);
    if (squash(r.title)) p.postings += 1;
    out.set(key, p);
  }
  return out;
}

// Cosine overlap of two word sets, and the shared words.
function overlap(a, b) {
  const shared = [...a].filter((t) => b.has(t));
  return { sim: a.size && b.size ? shared.length / Math.sqrt(a.size * b.size) : 0, shared };
}

/**
 * Suggestions: [{ company, score, like, shared, postings }] for companies in profiles that are not liked and not in
 * exclude (names already tracked, applied to or blocked), sharing at least minShared words with some liked company.
 * score sums weight times overlap over the liked companies; like names the closest liked companies and shared their
 * common words, so the user sees why each one was suggested.
 */
export function suggestLookalikes({ liked, profiles, exclude = [], limit = 10, minShared = 2 }) {
  const skip = new Set([...exclude.map(compact), ...liked.map((l) => compact(l.company))]);
  const likedProfiles = liked.map((l) => ({ ...l, profile: profiles.get(compact(l.company)) })).filter((l) => l.profile?.tokens.size);
  const out = [];
  for (const [key, p] of profiles) {
    if (skip.has(key) || !p.tokens.size) continue;
    let score = 0;
    const near = [];
    for (const l of likedProfiles) {
      const { sim, shared } = overlap(p.tokens, l.profile.tokens);
      if (shared.length < minShared) continue;
      score += l.weight * sim;
      near.push({ company: l.company, sim: l.weight * sim, shared });
    }
    if (!near.length) continue;
    near.sort((a, b) => b.sim - a.sim);
    const shared = [...new Set(near.flatMap((n) => n.shared))].map((t) => t.replace(/^(tag|src):/, '')).slice(0, 6);
    out.push({ company: p.company, score: Math.round(score * 100) / 100, like: near.slice(0, 2).map((n) => n.company), shared, postings: p.postings });
  }
  return out.sort((a, b) => b.score - a.score || a.company.localeCompare(b.company)).slice(0, limit);
}

// One line per suggestion for a digest or the terminal.
export function suggestionLines(suggestions) {
  return suggestions.map((s, i) => `${i + 1}. ${s.company}: like ${s.like.join(' and ')} (shared: ${s.shared.join(', ')})`);
}

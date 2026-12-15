// Reply rates from the tracker: the share of applications that got any response (by the furthest stage they reached), grouped by resume version, role family
// and source. Groups with fewer than MIN_GROUP applications return null, because a rate from four applications is noise
// and must not move the ranking.

export const MIN_GROUP = 5;
const RESPONDED = /^(responded|assessment|interview|offer|hired)$/i;
const INTERVIEWED = /^(interview|offer|hired)$/i;
const SENT = /^(applied|responded|assessment|interview|offer|hired|rejected)$/i;

// An application counts once it was sent (its status, or a furthest stage the status ledger knows). Its answer is read
// from the furthest stage when known, so a row that reached Interview and was then rejected counts as replied. With
// byStage the credit is weighted by the stage reached: a reply counts half, one that reached Interview, Offer or Hired
// counts whole, which is what the ranking's history part reads.
const sent = (a) => SENT.test(a.status ?? '') || Boolean(a.stage);
const credit = (a, byStage) => {
  const reached = a.stage ?? a.status ?? '';
  const replied = RESPONDED.test(reached) ? 1 : 0;
  return byStage ? (replied + (INTERVIEWED.test(reached) ? 1 : 0)) / 2 : replied;
};

// apps = [{ status, stage?, resume, family, track?, source }]; track is the family split by intern and new-grad
// (scripts/rank-queue.mjs trackFamily), an app without one is left out of that group; stage is the furthest stage (lib/shared/outcome-stats.mjs).
export function replyRates(apps, { byStage = false } = {}) {
  const out = { resume: {}, family: {}, track: {}, source: {} };
  for (const dim of Object.keys(out)) {
    const groups = new Map();
    for (const a of apps) {
      if (!sent(a) || !a[dim]) continue;
      const g = groups.get(a[dim]) ?? { n: 0, replied: 0 };
      g.n++;
      g.replied += credit(a, byStage);
      groups.set(a[dim], g);
    }
    for (const [k, g] of groups) out[dim][k] = g.n >= MIN_GROUP ? g.replied / g.n : null;
  }
  return out;
}

// Mean rate across all applications sent, the baseline a group is compared with; null with none.
export function baseRate(apps, { byStage = false } = {}) {
  const all = apps.filter(sent);
  return all.length ? all.reduce((n, a) => n + credit(a, byStage), 0) / all.length : null;
}

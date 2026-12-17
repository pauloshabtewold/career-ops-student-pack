// Reply rates from the tracker: the share of applications that got any response (by the furthest stage they reached), grouped by resume version, role family
// and source. Groups with fewer than MIN_GROUP applications return null, because a rate from four applications is noise
// and must not move the ranking.

export const MIN_GROUP = 5;
// An applied row younger than MATURITY_DAYS with no answer yet is left out of the rates: most answers take more than a
// few days, so counting it as unanswered would pull a group's rate down for applications that simply have not had time.
export const MATURITY_DAYS = 14;
const RESPONDED = /^(responded|assessment|interview|offer|hired)$/i;
const INTERVIEWED = /^(interview|offer|hired)$/i;
const SENT = /^(applied|responded|assessment|interview|offer|hired|rejected)$/i;

// An application counts once it was sent (its status, or a furthest stage the status ledger knows). Its answer is read
// from the furthest stage when known, so a row that reached Interview and was then rejected counts as replied. With
// byStage the credit is weighted by the stage reached: a reply counts half, one that reached Interview, Offer or Hired
// counts whole, which is what the ranking's history part reads.
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * mature(app, today) -> false only for an app still waiting: no answer reached, not closed (rejected or discarded), and
 * applied (app.date) fewer than MATURITY_DAYS before today. Without today or a real date every app counts.
 */
export function mature(a, today) {
  if (!ISO.test(String(today ?? '')) || !ISO.test(String(a.date ?? ''))) return true;
  if (RESPONDED.test(a.stage ?? a.status ?? '') || /^(rejected|discarded)$/i.test(a.status ?? '')) return true;
  return (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${a.date}T00:00:00Z`)) / 86400000 >= MATURITY_DAYS;
}

const sent = (a, today) => (SENT.test(a.status ?? '') || Boolean(a.stage)) && mature(a, today);
const credit = (a, byStage) => {
  const reached = a.stage ?? a.status ?? '';
  const replied = RESPONDED.test(reached) ? 1 : 0;
  return byStage ? (replied + (INTERVIEWED.test(reached) ? 1 : 0)) / 2 : replied;
};

// apps = [{ status, stage?, resume, family, track?, source, lane? }]; lane is the apply lane from a lane= tracker note
// (fast24 for the LinkedIn last-24-hours fast lane); an app with no lane counts in the group 'other', so the two compare. track is the family split by intern and new-grad
// (scripts/rank-queue.mjs trackFamily), an app without one is left out of that group; stage is the furthest stage (lib/shared/outcome-stats.mjs).
// With today (YYYY-MM-DD) an unanswered app applied (date) fewer than MATURITY_DAYS ago is not counted yet (mature).
export function replyRates(apps, { byStage = false, today } = {}) {
  const out = { resume: {}, family: {}, track: {}, source: {}, lane: {} };
  for (const dim of Object.keys(out)) {
    const groups = new Map();
    for (const a of apps) {
      const value = dim === 'lane' ? a.lane || 'other' : a[dim];
      if (!sent(a, today) || !value) continue;
      const g = groups.get(value) ?? { n: 0, replied: 0 };
      g.n++;
      g.replied += credit(a, byStage);
      groups.set(value, g);
    }
    for (const [k, g] of groups) out[dim][k] = g.n >= MIN_GROUP ? g.replied / g.n : null;
  }
  return out;
}

// Mean rate across all applications sent, the baseline a group is compared with; null with none.
export function baseRate(apps, { byStage = false, today } = {}) {
  const all = apps.filter((a) => sent(a, today));
  return all.length ? all.reduce((n, a) => n + credit(a, byStage), 0) / all.length : null;
}

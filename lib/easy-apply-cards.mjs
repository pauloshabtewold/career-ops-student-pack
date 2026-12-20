// Which pipeline rows are Easy Apply cards the fast-lane filler could pick now. daily-triage.mjs scores only these from
// the card, and browser-queue.mjs leaves a scored one to the filler; one predicate, so the two never disagree.
import { effectiveLimits } from '../scripts/budget.mjs';
import { easyApplyEligibility, fastLaneSettings, isLinkedinJob } from './shared/fast-lane.mjs';
import { ackGiven } from './shared/linkedin-guard.mjs';

/**
 * easyApplyCards(config, now) -> (row) => whether the row is an Easy Apply card the filler could pick now, on the terms
 * rank-queue uses: the fast lane and its filler on with a daily cap above 0, the LinkedIn notice acknowledged, and a card
 * that passes easyApplyEligibility but for its score. Any other card could never be picked, so a call for it would be
 * wasted. now: () => epoch ms.
 */
export function easyApplyCards(config, now = Date.now) {
  const settings = fastLaneSettings(config?.fast_lane);
  if (!settings.enabled || !settings.easyApply || !ackGiven(config?.outreach?.linkedin_risk_ack)) return () => false;
  if (Math.min(settings.easyApplyPerDay, effectiveLimits(config).values.easy_apply_per_day) <= 0) return () => false;
  return (row) => easyApplyEligibility({
    triage: 5, likelihood: 5,
    easyApply: row.notes?.get('easy_apply') === '1',
    linkedinJob: isLinkedinJob(row.url),
    postedAt: row.notes?.get('posted_at') ?? null,
    reposted: row.notes?.get('li_reposted') === '1',
  }, { now: new Date(now()), settings }).ok;
}

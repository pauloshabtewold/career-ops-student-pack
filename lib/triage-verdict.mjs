// The verdict-line grammar the model writes: TRIAGE: <verdict> | <url> | <score>[/5] | <reason>.
// Read by scripts/apply-triage.mjs (parsing a results file) and scripts/daily-triage.mjs (keeping only well-formed lines).
import { NEUTRAL_FIT } from './shared/job-score.mjs';

export const VERDICT_RE = /^TRIAGE:\s*(PASS|MARGINAL|FAIL|SKIP|EXPIRED|BROWSER)\s*\|\s*(\S+)\s*\|\s*([\d.]+)(?:\/5)?\s*\|\s*([^|]*)/;

// Whether a verdict is the code's own unknown fit (scorePosting, or a row with no job text): the neutral score and a
// reason that starts 'fit unknown'. A model's reason may open with the same words on a posting the code did score.
export const isFitUnknown = (score, reason) => Number(score) === NEUTRAL_FIT && /^fit unknown/i.test(String(reason ?? ''));

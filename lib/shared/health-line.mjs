// Shared module. Source of truth: career-ops-student-pack lib/shared/health-line.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The one-line daily health report. It is read back from the day's digest, not built from fresh facts, so it can
// never say something the digest does not: every digest label prints even on an empty day, and a label the line
// cannot find is reported as missing. It adds the day's model usage against the usage cap (shared usage-cap capStatus
// output). Reads both digest layouts: personal ("- applied since the last digest: N", "- failed steps: ...") and the
// pack ("- applied: N", "## Failures"), plus the personal scheduled.mjs failure notes ("- daily step <name> failed
// (...)", "- the daily run was stopped by <signal>"); the pack scheduled.mjs writes the first for a step after daily.mjs. A digest
// may also name the time its scheduled run was expected ("- expected run: HH:MM", written by the personal digest when
// its config sets one); the line shows it when present, and its absence is never a missing label, because a digest
// without a recorded time is complete. Pure: takes the digest text and the cap status.

const firstMatch = (text, re) => re.exec(text)?.[1]?.trim() ?? null;

// The reason of the day's last inbox pass line when that pass was skipped ("- inbox pass skipped: <why>"), else null
// (no pass line, or the last pass read the mailbox: "- inbox pass: read ...").
function latestSkip(text) {
  const last = [...text.matchAll(/^- inbox pass( skipped)?: (.+)$/gm)].at(-1);
  return last?.[1] ? last[2].trim() : null;
}

function failedSteps(text) {
  const personal = firstMatch(text, /^- failed steps: (.+?)(?:; the run went on.*)?$/m);
  const inside = personal ? personal.split(/,\s*(?![^()]*\))/).filter(Boolean).length : 0;
  // The personal scheduled.mjs notes a child step that crashed or timed out, and a run a signal stopped, on lines of
  // their own; daily.mjs never got to write its failed-steps line for a step it did not finish.
  const crashed = new Set([...text.matchAll(/^- daily step (\S+) failed \(/gm)].map((m) => m[1])).size;
  const stopped = /^- the daily run was stopped by /m.test(text) ? 1 : 0;
  const notes = inside + crashed + stopped;
  const at = text.search(/^## Failures$/m);
  const section = at === -1 ? undefined : text.slice(at).split('\n').slice(1).join('\n').split(/^## /m)[0];
  // The personal digest writes its failed-steps note only when a step failed.
  if (section === undefined) return notes > 0 ? notes : /^## v2 \(/m.test(text) ? 0 : null;
  // The pack scheduled.mjs writes a later step's failure in the personal wording after the Failures section, so a pack
  // digest can hold both, and both count.
  return notes + section.split('\n').filter((l) => /^- /.test(l) && l.trim() !== '- none').length;
}

// Labels a digest may leave out without the line reporting them as missing (no inbox pass skip is the usual day).
const OPTIONAL = new Set(['expectedRun', 'inboxSkipped']);

/**
 * digestHealth(text) -> { applied, replies, missed, failed, blocked, warnings, chromeWaiting, expectedRun, inboxSkipped }
 * read from a digest; a value whose label is absent is null (the line then reports it as missing, except the optional
 * expectedRun and inboxSkipped).
 */
export function digestHealth(text) {
  const t = String(text ?? '');
  // Both digests print every label every day; a pack digest written before that printed the missed-runs and
  // waiting-for-Chrome lines only when there was something to say, so in a pack Today section an absent label means none.
  const pack = /^## Today$/m.test(t);
  const absent = pack ? 'none' : null;
  const waiting = firstMatch(t, /^- waiting for Chrome: (.+)$/m);
  return {
    applied: firstMatch(t, /^- applied(?: since the last digest)?: (.+)$/m),
    replies: firstMatch(t, /^- replies to answer: (.+)$/m),
    missed: firstMatch(t, /^- missed runs?: (.+)$/m) ?? absent,
    failed: failedSteps(t),
    blocked: t.split('\n').filter((l) => /^blocked-on-[a-z]+:/i.test(l)).length,
    warnings: t.split('\n').filter((l) => /^warning:/i.test(l)).length,
    chromeWaiting: waiting === null ? absent : waiting.startsWith('none') ? 'none' : waiting.split(/[;(]/)[0].trim(),
    expectedRun: firstMatch(t, /^- expected run: (\d{2}:\d{2})\s*$/m),
    // Both inbox passes end a run they could not do (Gmail not connected, the agent missing, an answer that does not
    // read) with exit 0 and one "inbox pass skipped: <why>" line, so the step reads ok; the line makes the day WARN, or
    // a mailbox left unread for days would still read OK. Only the day's latest pass counts: a later pass that read
    // the mailbox (a rerun or the catch-up run) clears an earlier skip.
    inboxSkipped: latestSkip(t),
  };
}

const pct = (share) => `${Math.round((Number(share) || 0) * 100)}%`;
const millions = (n) => `${(Number(n || 0) / 1e6).toFixed(2)}M`;

/** usageText(status) -> "usage 42/180 calls (23%), 0.51M/2.40M tokens (21%)", or "usage not read" without a status. */
export function usageText(status) {
  if (!status?.cap) return 'usage not read';
  const stop = status.stop ? ', model calls stopped for today' : status.ping ? ', past the 80% ping' : '';
  return `usage ${status.calls}/${status.cap.callsPerDay} calls (${pct(status.callShare)}), ${millions(status.tokens)}/${millions(status.cap.tokensPerDay)} tokens (${pct(status.tokenShare)})${stop}`;
}

/**
 * healthLine({ date, digestText, usage }) -> one line: "health <date>: OK|WARN|FAIL | ...". FAIL: no digest, a failed
 * step, or the usage net reached. WARN: a blocked item, a warning, a missed run, the usage ping, a skipped inbox pass, or
 * a label the digest lacks.
 */
export function healthLine({ date, digestText, usage = null }) {
  if (!String(digestText ?? '').trim()) return `health ${date}: FAIL | no digest for ${date} (the daily run did not write one) | ${usageText(usage)}`;
  const h = digestHealth(digestText);
  const missing = Object.entries(h).filter(([k, v]) => v === null && !OPTIONAL.has(k)).map(([k]) => k);
  const fail = (h.failed ?? 0) > 0 || Boolean(usage?.stop);
  const warn = h.blocked > 0 || h.warnings > 0 || (h.missed !== null && h.missed !== 'none') || Boolean(usage?.ping) || h.inboxSkipped !== null || missing.length > 0;
  const parts = [
    `health ${date}: ${fail ? 'FAIL' : warn ? 'WARN' : 'OK'}`,
    `applied ${h.applied ?? 'missing'}`,
    `replies ${h.replies ?? 'missing'}`,
    `failed steps ${h.failed ?? 'missing'}`,
    `missed runs ${h.missed ?? 'missing'}`,
    `blocked ${h.blocked}`,
    `Chrome waiting ${h.chromeWaiting ?? 'missing'}`,
    ...(h.expectedRun ? [`expected run ${h.expectedRun}`] : []),
    ...(h.inboxSkipped !== null ? [`inbox pass skipped (${h.inboxSkipped})`] : []),
    usageText(usage),
    ...(missing.length ? [`digest lacks: ${missing.join(', ')}`] : []),
  ];
  return parts.join(' | ');
}

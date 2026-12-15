// Pings to the student: a new outreach reply with its draft waiting, the LinkedIn guard pausing or stopping LinkedIn
// jobs, or the morning count of items due today (kind due, sent by scripts/daily.mjs after its after-apply step). Every
// ping is kept in data/outreach/pings.md (the digest and health line read it). With outreach.ping set to push, the ping
// also goes to the push URL held in the environment variable named by outreach.ping_push_url_env (for example an ntfy
// topic): its body is fixed text with counts only, never a name, company or reply text. With email-self the ping stays
// in pings.md and the digest: career-ops has no sender for it, and this module sends no email. Kind failure is the
// scheduled run's count of failed steps (scripts/scheduled.mjs); its push names no step, only the count. Kind urgent is
// the inbox pass's count of new OAs and interview invites (scripts/inbox-pass.mjs pushUrgent), counts only; kind missed
// the count of scheduled runs missed while the computer was off (scripts/scheduled.mjs catchUp).
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pingFor } from './shared/reply-watch.mjs';

const GUARD_PUSH = 'career-ops: LinkedIn jobs need your attention (open your Chrome).';
const urgentPush = (oa, invite) => `career-ops: ${[oa ? `${oa} new online assessment${oa === 1 ? '' : 's'}` : '', invite ? `${invite} new interview invite${invite === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ') || 'new mail to act on'} in your mail; see your digest.`;
const missedPush = (n) => `career-ops: ${n} scheduled run${n === 1 ? '' : 's'} missed while this computer was off or asleep; see your digest.`;
const failurePush = (n) => `career-ops: ${n} scheduled step${n === 1 ? '' : 's'} failed today; see your digest.`;

// One rule for the run alerts that push on their own (kind failure, missed and urgent): they push when outreach.ping is
// push, or when outreach.ping_push_url_env names a push URL and outreach.ping is not off. ping: off turns every push off.
export function pushSetUp(config) {
  const channel = config?.outreach?.ping ?? 'off';
  if (channel === 'off') return false;
  return channel === 'push' || Boolean(config?.outreach?.ping_push_url_env);
}

/**
 * ping({ dataDir, config, kind: 'reply' | 'guard' | 'due' | 'failure' | 'urgent' | 'missed', line, count, oa, invite, fetchFn, env, now }) -> { kept, pushed }
 * line is the full local text (it may name people; it stays on this machine). A push failure is recorded, never thrown.
 */
export async function ping({ dataDir, config = {}, kind = 'reply', line, count = 1, oa = 0, invite = 0, fetchFn = globalThis.fetch, env = process.env, now = new Date() }) {
  const dir = join(dataDir, 'outreach');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'pings.md'), `- ${now.toISOString()} ${kind}: ${line}\n`);
  const out = { kept: true, pushed: false };
  const channel = config.outreach?.ping ?? 'off';
  if (channel === 'push') {
    const name = config.outreach?.ping_push_url_env ?? '';
    const url = name ? env[name] : '';
    if (!url || !/^https:\/\//.test(url)) {
      appendFileSync(join(dir, 'pings.md'), `- ${now.toISOString()} push skipped: ${name ? `${name} is not an https URL` : 'no ping_push_url_env set'}\n`);
      return out;
    }
    const body = kind === 'guard' ? GUARD_PUSH : kind === 'urgent' ? urgentPush(oa, invite) : kind === 'missed' ? missedPush(Math.max(1, Math.floor(count))) : kind === 'failure' ? failurePush(Math.max(1, Math.floor(count))) : pingFor({ channel: 'push', count, kind: kind === 'due' ? 'due' : 'reply' }).body;
    try {
      const res = await fetchFn(url, { method: 'POST', body, headers: { 'content-type': 'text/plain' } });
      out.pushed = Boolean(res?.ok);
      if (!out.pushed) appendFileSync(join(dir, 'pings.md'), `- ${now.toISOString()} push failed: HTTP ${res?.status ?? '?'}\n`);
    } catch (err) {
      appendFileSync(join(dir, 'pings.md'), `- ${now.toISOString()} push failed: ${String(err?.message ?? err).split('\n')[0]}\n`);
    }
  }
  return out;
}

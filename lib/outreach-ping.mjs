// Pings to the student: a new outreach reply with its draft waiting, the LinkedIn guard pausing or stopping LinkedIn
// jobs, or the morning count of items due today (kind due, sent by scripts/daily.mjs after its after-apply step). Every
// ping is kept in data/outreach/pings.md (the digest and health line read it). With outreach.ping set to push, the ping
// also goes to the push URL held in the environment variable named by outreach.ping_push_url_env (for example an ntfy
// topic): its body is fixed text with counts only, never a name, company or reply text. With email-self the ping stays
// in pings.md and the digest: career-ops has no sender for it, and this module sends no email. Kind failure is the
// scheduled run's count of failed steps (scripts/scheduled.mjs); its push names no step, only the count. Kind urgent is
// the inbox pass's count of new OAs and interview invites (scripts/inbox-pass.mjs pushUrgent), counts only; kind missed
// the count of scheduled runs missed while the computer was off (scripts/scheduled.mjs catchUp); kind stale-daily the
// hourly job's alert that no daily run has happened for 30 hours (scripts/scheduled.mjs). A scheduled job does not
// inherit the shell's environment, so a push URL variable missing from it is read from the .env file beside the data
// folder (setup-flow.mjs --push-url writes it there).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseEnv } from 'node:util';
import { pingFor } from './shared/reply-watch.mjs';

const GUARD_PUSH = 'career-ops: LinkedIn jobs need your attention (open your Chrome).';
// fast is the count of strong LinkedIn fast-lane picks posted in the last 2 hours: a count only, never a company or title.
const fastPart = (fast) => (fast ? `${fast} strong new job${fast === 1 ? '' : 's'} posted in the last 2 hours` : '');
const urgentPush = (oa, invite, fast = 0) => {
  const mail = [oa ? `${oa} new online assessment${oa === 1 ? '' : 's'}` : '', invite ? `${invite} new interview invite${invite === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
  if (fast && !mail) return `career-ops: ${fastPart(fast)}; see your digest.`;
  return `career-ops: ${mail || 'new mail to act on'} in your mail${fast ? `, and ${fastPart(fast)}` : ''}; see your digest.`;
};
const missedPush = (n) => `career-ops: ${n} scheduled run${n === 1 ? '' : 's'} missed while this computer was off or asleep; see your digest.`;
const failurePush = (n) => `career-ops: ${n} scheduled step${n === 1 ? '' : 's'} failed today; see your digest.`;
const STALE_DAILY_PUSH = 'career-ops: no daily run for 30 hours; the schedule may have stopped. Open a session or see your digest.';

// The named variable from the environment, else from the .env file (a scheduled job's environment has no shell profile).
function envValue(name, env, envFile) {
  if (!name) return '';
  if (env[name]) return env[name];
  try {
    return existsSync(envFile) ? (parseEnv(readFileSync(envFile, 'utf8'))[name] ?? '') : '';
  } catch {
    return '';
  }
}

// One rule for the run alerts that push on their own (kind failure, missed and urgent): they push when outreach.ping is
// push, or when outreach.ping_push_url_env names a push URL and outreach.ping is not off. ping: off turns every push off.
export function pushSetUp(config) {
  const channel = config?.outreach?.ping ?? 'off';
  if (channel === 'off') return false;
  return channel === 'push' || Boolean(config?.outreach?.ping_push_url_env);
}

/**
 * ping({ dataDir, root, config, kind: 'reply' | 'guard' | 'due' | 'failure' | 'urgent' | 'missed' | 'stale-daily', line, count, oa, invite, fast, fetchFn, env, envFile, now }) -> { kept, pushed }
 * envFile (default: <root>/.env, the file setup-flow --push-url writes; with no root given, .env beside the data folder)
 * is read for the push URL variable when env lacks it.
 * line is the full local text (it may name people; it stays on this machine). A push failure is recorded, never thrown.
 */
export async function ping({ dataDir, root = null, config = {}, kind = 'reply', line, count = 1, oa = 0, invite = 0, fast = 0, fetchFn = globalThis.fetch, env = process.env, envFile = join(root ?? dirname(dataDir), '.env'), now = new Date() }) {
  const dir = join(dataDir, 'outreach');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'pings.md'), `- ${now.toISOString()} ${kind}: ${line}\n`);
  const out = { kept: true, pushed: false };
  const channel = config.outreach?.ping ?? 'off';
  if (channel === 'push') {
    const name = config.outreach?.ping_push_url_env ?? '';
    const url = envValue(name, env, envFile);
    if (!url || !/^https:\/\//.test(url)) {
      appendFileSync(join(dir, 'pings.md'), `- ${now.toISOString()} push skipped: ${name ? `${name} is not an https URL` : 'no ping_push_url_env set'}\n`);
      return out;
    }
    const body = kind === 'guard' ? GUARD_PUSH : kind === 'urgent' ? urgentPush(oa, invite, fast) : kind === 'missed' ? missedPush(Math.max(1, Math.floor(count))) : kind === 'failure' ? failurePush(Math.max(1, Math.floor(count))) : kind === 'stale-daily' ? STALE_DAILY_PUSH : pingFor({ channel: 'push', count, kind: kind === 'due' ? 'due' : 'reply' }).body;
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

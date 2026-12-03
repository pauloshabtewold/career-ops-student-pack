// Pings to the student about outreach: a new reply with its draft waiting, or the LinkedIn guard pausing or stopping
// LinkedIn jobs. Every ping is kept in data/outreach/pings.md (the digest and health line read it). With outreach.ping
// set to push, the ping also goes to the push URL held in the environment variable named by outreach.ping_push_url_env
// (for example an ntfy topic): its body is fixed text with counts only, never a name, company or reply text. With
// email-self the email is built by lib/shared/reply-watch.mjs pingFor, which only ever addresses the student's own
// ping_address, and is left in data/outreach/ping-outbox/ for the student's own mail step: this module sends no email.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pingFor } from './shared/reply-watch.mjs';

const GUARD_PUSH = 'career-ops: LinkedIn jobs need your attention (open the automation Chrome).';

/**
 * ping({ dataDir, config, kind: 'reply' | 'guard', line, count, fetchFn, env, now }) -> { kept, pushed, outbox }
 * line is the full local text (it may name people; it stays on this machine). A push failure is recorded, never thrown.
 */
export async function ping({ dataDir, config = {}, kind = 'reply', line, count = 1, fetchFn = globalThis.fetch, env = process.env, now = new Date() }) {
  const dir = join(dataDir, 'outreach');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'pings.md'), `- ${now.toISOString()} ${kind}: ${line}\n`);
  const out = { kept: true, pushed: false, outbox: null };
  const channel = config.outreach?.ping ?? 'off';
  if (channel === 'push') {
    const name = config.outreach?.ping_push_url_env ?? '';
    const url = name ? env[name] : '';
    if (!url || !/^https:\/\//.test(url)) {
      appendFileSync(join(dir, 'pings.md'), `- ${now.toISOString()} push skipped: ${name ? `${name} is not an https URL` : 'no ping_push_url_env set'}\n`);
      return out;
    }
    const body = kind === 'guard' ? GUARD_PUSH : pingFor({ channel: 'push', count }).body;
    try {
      const res = await fetchFn(url, { method: 'POST', body, headers: { 'content-type': 'text/plain' } });
      out.pushed = Boolean(res?.ok);
      if (!out.pushed) appendFileSync(join(dir, 'pings.md'), `- ${now.toISOString()} push failed: HTTP ${res?.status ?? '?'}\n`);
    } catch (err) {
      appendFileSync(join(dir, 'pings.md'), `- ${now.toISOString()} push failed: ${String(err?.message ?? err).split('\n')[0]}\n`);
    }
  }
  // email-self: the ping waits in data/outreach/ping-outbox/ and nothing here sends it. It reaches the student only when
  // they send it themselves (or a later approved-send step does); pings.md and the digest always carry the same line.
  // A missing or wrong ping_address never stops the caller: the ping stays in pings.md with a note why.
  if (channel === 'email-self') {
    try {
      const mail = pingFor({ channel: 'email-self', ownAddress: config.outreach?.ping_address ?? '', count });
      const boxDir = join(dir, 'ping-outbox');
      mkdirSync(boxDir, { recursive: true });
      out.outbox = join(boxDir, `${now.toISOString().replace(/[:.]/g, '-')}.json`);
      writeFileSync(out.outbox, `${JSON.stringify({ ...mail, body: kind === 'guard' ? line : mail.body }, null, 2)}\n`);
    } catch (err) {
      appendFileSync(join(dir, 'pings.md'), `- ${now.toISOString()} email ping skipped: ${String(err?.message ?? err).split('\n')[0]} (set outreach.ping_address)\n`);
    }
  }
  return out;
}

// Live read-only run of fix-all G3/G4 pack code on real public boards. Reads only; writes nothing outside a temp dir.
import { readBoard } from '../../../lib/ats-boards.mjs';
import { createRobotsChecker, politeFetch } from '../../../lib/robots.mjs';
import { jdRule, studentFromConfig } from '../../../lib/jd-rules.mjs';
import { riskRules } from '../../../lib/posting-risk.mjs';
const today = new Date().toISOString().slice(0, 10);
const fetchFn = politeFetch({});
console.log(`date ${today} (UTC)`);
for (const b of [{ kind: 'greenhouse', slug: 'stripe', company: 'Stripe' }, { kind: 'lever', slug: 'palantir', company: 'Palantir' }]) {
  try {
    const jobs = await readBoard(b, fetchFn, { today });
    const interns = jobs.filter((j) => /intern|new grad/i.test(j.title));
    console.log(`${b.kind} ${b.slug}: ${jobs.length} postings read through the robots.txt gate; ${interns.length} intern/new-grad titles; first: ${jobs[0]?.title} | ${jobs[0]?.url}`);
  } catch (e) {
    console.log(`${b.kind} ${b.slug}: ERROR ${e.message}`);
  }
}
const robots = createRobotsChecker({});
for (const u of ['https://boards-api.greenhouse.io/v1/boards/stripe/jobs', 'https://api.lever.co/v0/postings/palantir']) {
  const v = await robots.check(u);
  console.log(`robots ${new URL(u).host}: allowed=${v.allowed}${v.reason ? ` (${v.reason})` : ''}`);
}
// Real posting text: one Greenhouse job with content.
const list = await (await fetch('https://boards-api.greenhouse.io/v1/boards/stripe/jobs?content=true')).json();
const job = list.jobs.find((j) => /intern/i.test(j.title)) ?? list.jobs[0];
const text = job.content.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
console.log(`real posting: ${job.title} | ${job.absolute_url} | ${text.length} chars`);
console.log(`riskRules (scam rules on real text): ${JSON.stringify(riskRules({ text, company: 'Stripe' }))}`);
const student = studentFromConfig({ dealbreakers: ['java'], must_have: ['python', 'sql'], locations: [] });
console.log(`jdRule with dealbreaker 'java' and must_have python/sql: ${jdRule({ text, location: job.location?.name ?? '' }, student) ?? 'no rule fails'}`);
console.log(`text names JavaScript: ${/javascript/i.test(text)}; names whole word java: ${/(^|[^a-z0-9])java($|[^a-z0-9])/i.test(text)}`);

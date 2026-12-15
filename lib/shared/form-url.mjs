// Shared module. Source of truth: career-ops-student-pack lib/shared/form-url.mjs; a byte-identical copy lives in
// career-ops-personal local/v2/shared/ and SHA256SUMS in both checks it. Edit only in the pack, regenerate SHA256SUMS,
// then run node local/v2/tools/sync-shared.mjs in the personal repo.
//
// The URL of the application form for a posting URL. Lever and Ashby keep the form on a route under the posting (public
// URL conventions), so the posting page itself holds no form and a form read taken there never matches the plan. Both
// repos write plan.tab.url from this and the apply gate accepts it, so one table serves the two.

export const FORM_ROUTES = Object.freeze([
  Object.freeze({ host: /^jobs(\.eu)?\.lever\.co$/i, suffix: 'apply' }),
  Object.freeze({ host: /^jobs\.ashbyhq\.com$/i, suffix: 'application' }),
]);

// A Lever posting /<company>/<id> gets /apply, an Ashby posting /<company>/<id> gets /application (query kept); a URL
// already on the form route, a Greenhouse or any other posting, and a value that is not a URL come back unchanged. The
// posting URL itself stays the key for saved forms and job text.
export function formUrlOf(url) {
  let u;
  try {
    u = new URL(String(url ?? ''));
  } catch {
    return url;
  }
  const route = FORM_ROUTES.find((r) => r.host.test(u.hostname));
  const parts = u.pathname.split('/').filter(Boolean);
  if (!route || parts.length !== 2) return url;
  u.pathname = `/${parts.join('/')}/${route.suffix}`;
  return u.toString();
}

// The job ids a posting URL names: each run of letters and digits in its path or query, four or more long with a digit
// (Greenhouse 4001001, Workday R12345, a Lever or Ashby id's parts, a Greenhouse embed token).
const jobIds = (u) => [...`${u.pathname}${u.search}`.matchAll(/[a-z0-9]+/gi)].map((m) => m[0].toLowerCase()).filter((t) => t.length >= 4 && /\d/.test(t));
// The site a host belongs to (boards.greenhouse.io and job-boards.greenhouse.io are one site; a two-letter country
// domain keeps one more label).
function siteOf(host) {
  const p = host.toLowerCase().split('.');
  const keep = p.length > 2 && p.at(-1).length === 2 && p.at(-2).length <= 3 ? 3 : 2;
  return p.slice(-keep).join('.');
}
// True when readUrl is a page on the same site as one of the posting URLs but names none of their job ids: another
// posting's form on a shared ATS ("boards.greenhouse.io/othercorp/jobs/5002002" for a plan of /exampleco/jobs/4001001)
// rather than this posting's form at another address (an iCIMS login step, a Workday locale path, a Greenhouse embed
// with token=4001001 all keep the id). A read on another site, or postings with no id, cannot be told apart: false.
// Some ATS apply steps drop the posting id: SmartRecruiters' one-click form (/oneclick-ui/company/<company>/publication/
// <uuid>) and Taleo's login step (<tenant>.taleo.net/.../accessmanagement/login.jsf). Such a read is this posting's form
// when it names the same company: the company path segment on SmartRecruiters, the same tenant host on Taleo. Another
// company on the same site still counts as another posting's form (QR1B-8). A step that names a job of its own does
// not drop the id, so it is this posting's form only when that job is one of the posting's ids: a Taleo "job=" in the
// read URL or its decoded redirectionURI, a SmartRecruiters numeric id of ten or more digits outside the publication
// uuid. Taleo's reqNo is its internal requisition number, which the posting URL never shows, so it is compared only
// with a reqNo seen before on the same tenant: in one of the posting URLs, or in seenUrls, the addresses this posting's
// form was read at before (the page address import-read saved at the first form visit). A different reqNo is another
// posting's form, the same one is this form, and with none seen a login step stays this posting's form (QR2-4).
const decodedText = (u) => {
  let t = `${u.pathname}${u.search}`;
  for (let i = 0; i < 2; i++) {
    try {
      t = decodeURIComponent(t);
    } catch {
      break;
    }
  }
  return t.toLowerCase();
};
const ownJobs = (read) => {
  const t = decodedText(read);
  if (/\.taleo\.net$/i.test(read.hostname)) return [...t.matchAll(/[?&]job=([a-z0-9]+)/g)].map((m) => m[1]);
  // The one-click publication uuid is no posting id and may end in a run of digits.
  const noUuid = t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, ' ');
  return [...noUuid.matchAll(/(?<![a-z0-9])\d{10,}(?![a-z0-9])/g)].map((m) => m[0]);
};
const reqNos = (u) => (/\.taleo\.net$/i.test(u.hostname) ? [...decodedText(u).matchAll(/[?&]reqno=([a-z0-9]+)/g)].map((m) => m[1]) : []);
const segments = (u) => u.pathname.split('/').filter(Boolean).map((p) => {
  try {
    return decodeURIComponent(p).toLowerCase();
  } catch {
    return p.toLowerCase();
  }
});
function sameCompanyIdlessStep(posting, read, seenReqNos) {
  const host = read.hostname.toLowerCase();
  const ids = jobIds(posting);
  if (ownJobs(read).some((id) => !ids.includes(id))) return false;
  if (seenReqNos.length && reqNos(read).some((id) => !seenReqNos.includes(id))) return false;
  if (/(?:^|\.)smartrecruiters\.com$/.test(host)) {
    const r = segments(read);
    return r[0] === 'oneclick-ui' && r[1] === 'company' && Boolean(r[2]) && r[2] === segments(posting)[0];
  }
  if (/\.taleo\.net$/.test(host)) return host === posting.hostname.toLowerCase() && /\/accessmanagement\/|\/login\.jsf$/i.test(read.pathname);
  return false;
}
const parsed = (raw) => {
  try {
    return new URL(String(raw ?? ''));
  } catch {
    return null;
  }
};
export function otherPostingForm(postingUrls, readUrl, seenUrls = []) {
  const r = parsed(readUrl);
  if (!r) return false;
  const seenReqNos = [...(postingUrls ?? []), ...(seenUrls ?? [])].map(parsed).filter((u) => u && u.hostname.toLowerCase() === r.hostname.toLowerCase()).flatMap(reqNos);
  const readText = `${r.pathname}${r.search}`.toLowerCase();
  let other = false;
  for (const raw of postingUrls ?? []) {
    const u = parsed(raw);
    if (!u) continue;
    if (siteOf(u.hostname) !== siteOf(r.hostname)) continue;
    const ids = jobIds(u);
    if (!ids.length) continue;
    if (ids.some((id) => readText.includes(id)) || sameCompanyIdlessStep(u, r, seenReqNos)) return false;
    other = true;
  }
  return other;
}

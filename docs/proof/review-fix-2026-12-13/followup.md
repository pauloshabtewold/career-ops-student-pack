# Review fix 2026-12-13, qr-3 follow-up: live proof (pack)

Items: QR3-1, QR3-2, QR3-3, QR3-4, QR3-5, QR3-6, QR3-8, QR3-10, QR3-11, QR3-12, QR3-13 from quality review qr-3
(QR3-7 and QR3-9 were fixed in 396a60a / 9c503e6). Before = branch claude/project-thread-nnwji4 (personal 396a60a,
pack da1a3dc) in detached worktrees, after = branch fu6. Fixture data only, under /tmp/fu/; no network, no model call.

Rules changed: scam-payment (posting-risk), closed and never words (jd-rules), language and agency (shared
job-filters), posted base range behind the salary answer (shared form-answers). Every reviewed sentence and about ten
fresh sentences per rule (must fire and must pass) are rows in the per-rule tables: 155 rows added (scam 53, closed 24,
never 19, language 19, agency 23, salary 17). With the tables run against the before code: `pass 0 fail 6` (red); after:
6/6.

## Fixture postings

```js
// Fixture postings for the qr-3 follow-up live proof; fake URLs, no network. One posting per reviewed sentence kind.
export const PROFILE = { workModes: ['onsite', 'hybrid'], languages: ['english'], gradDate: '2027-05', maxSeniority: 'entry', minHourly: 30, dropAgencies: true };
const base = 'Software engineering intern on our platform team. Pay is $45/hr.';
export const CASES = [
  ['QR3-1', 'Contoso Bank', 'Treasury Intern', 'Austin, TX', `${base} Monitor wire transfer activity for anomalies.`],
  ['QR3-1', 'Contoso Retail', 'Marketing Intern', 'Austin, TX', `${base} Create gift card promotions for the holiday season.`],
  ['QR3-2', 'Contoso Bank', 'Treasury Intern', 'Austin, TX', `${base} Confirm the wire transfer details with the treasury team before release.`],
  ['QR3-2', 'Contoso Retail', 'Operations Intern', 'Austin, TX', `${base} Send gift card orders to the fulfillment vendor each morning.`],
  ['QR3-1/2 keep', 'Fabrikam', 'Data Entry Intern', 'Austin, TX', `${base} Send the payment by wire transfer to our vendor.`],
  ['QR3-3', 'Fabrikam', 'Admin Intern', 'Austin, TX', `${base} A $40 application processing fee is required.`],
  ['QR3-3 keep-pass', 'Fabrikam', 'Admin Intern', 'Austin, TX', `${base} Direct deposit is required for payroll.`],
  ['QR3-4', 'Fabrikam', 'Clinic Intern', 'Austin, TX', `${base} New hires must purchase a tablet for the site.`],
  ['QR3-5', 'Department of the Interior', 'IT Intern', 'Austin, TX', `${base} This position is filled under Schedule A authority.`],
  ['QR3-5 keep', 'Fabrikam', 'Software Engineer Intern', 'Austin, TX', `${base} This position is filled.`],
  ['QR3-6', 'Fabrikam', 'Software Engineer Intern', 'Austin, TX', `${base} This role has been filled.`],
  ['QR3-8', 'Department of the Interior', 'IT Intern', 'Austin, TX', `${base}\nSecurity clearance\nNot Required`],
  ['QR3-8 keep', 'Fabrikam', 'Software Engineer Intern', 'Austin, TX', `${base} Active clearance required.`],
  ['QR3-10', 'Contoso Health', 'Data Analyst Intern', 'Austin, TX', `${base} Fluent English required (Spanish preferred).`],
  ['QR3-10 keep', 'Contoso Health', 'Data Analyst Intern', 'Austin, TX', `${base} Fluency in Spanish (required) and Portuguese (preferred).`],
  ['QR3-11', 'Ogilvy', 'Social Media Intern', 'Austin, TX', `${base} We are hiring a social media intern to support our client, a national retailer.`],
  ['QR3-11 keep', 'Fabrikam', 'Data Analyst Intern', 'Austin, TX', `${base} We are hiring a Data Analyst Intern for our client, a fintech in Austin.`],
  ['QR3-12', 'U.S. Army Recruiting Command', 'IT Intern', 'Austin, TX', base],
  ['QR3-12 keep', 'City Staffing Partners', 'IT Intern', 'Austin, TX', base],
].map(([id, company, title, location, text], i) => ({ id, row: { url: `https://example.test/jobs/${i + 1}`, company, title, location }, text }));
```

## The real pre-model stage

`node k-pre.mjs <checkout>` runs `scripts/daily-triage.mjs` `preModel` (T16 on) over the fixture postings; dealbreakers:
`clearance`. "keep" rows are true positives (or a must-pass fee) that must give the same answer after the fix.

```
== K /tmp/fu-k0
QR3-1             | Contoso Bank | FAIL rule scam: scam-payment
QR3-1             | Contoso Retail | FAIL rule scam: scam-payment
QR3-2             | Contoso Bank | FAIL rule scam: scam-payment
QR3-2             | Contoso Retail | FAIL rule scam: scam-payment
QR3-1/2 keep      | Fabrikam | FAIL rule scam: scam-payment
QR3-3             | Fabrikam | kept (goes on to the model)
QR3-3 keep-pass   | Fabrikam | kept (goes on to the model)
QR3-4             | Fabrikam | kept (goes on to the model)
QR3-5             | Department of the Interior | FAIL rule closed
QR3-5 keep        | Fabrikam | FAIL rule closed
QR3-6             | Fabrikam | kept (goes on to the model)
QR3-8             | Department of the Interior | FAIL rule never keyword
QR3-8 keep        | Fabrikam | FAIL rule never keyword
QR3-10            | Contoso Health | FAIL rule language: asks for spanish
QR3-10 keep       | Contoso Health | FAIL rule language: asks for spanish
QR3-11            | Ogilvy | FAIL rule agency: posted by an agency for an unnamed client
QR3-11 keep       | Fabrikam | FAIL rule agency: posted by an agency for an unnamed client
QR3-12            | U.S. Army Recruiting Command | FAIL rule agency: company name reads as an agency (U.S. Army Recruiting Command)
QR3-12 keep       | City Staffing Partners | FAIL rule agency: company name reads as an agency (City Staffing Partners)
== K /tmp/fu-k
QR3-1             | Contoso Bank | kept (goes on to the model)
QR3-1             | Contoso Retail | kept (goes on to the model)
QR3-2             | Contoso Bank | kept (goes on to the model)
QR3-2             | Contoso Retail | kept (goes on to the model)
QR3-1/2 keep      | Fabrikam | FAIL rule scam: scam-payment
QR3-3             | Fabrikam | FAIL rule scam: scam-payment
QR3-3 keep-pass   | Fabrikam | kept (goes on to the model)
QR3-4             | Fabrikam | FAIL rule scam: scam-payment
QR3-5             | Department of the Interior | kept (goes on to the model)
QR3-5 keep        | Fabrikam | FAIL rule closed
QR3-6             | Fabrikam | FAIL rule closed
QR3-8             | Department of the Interior | kept (goes on to the model)
QR3-8 keep        | Fabrikam | FAIL rule never keyword
QR3-10            | Contoso Health | kept (goes on to the model)
QR3-10 keep       | Contoso Health | FAIL rule language: asks for spanish
QR3-11            | Ogilvy | kept (goes on to the model)
QR3-11 keep       | Fabrikam | FAIL rule agency: posted by an agency for an unnamed client
QR3-12            | U.S. Army Recruiting Command | kept (goes on to the model)
QR3-12 keep       | City Staffing Partners | FAIL rule agency: company name reads as an agency (City Staffing Partners)
```

## Salary answer

`node k-salary.mjs <checkout>` calls `lib/shared/form-answers.mjs` `postedRange` and `salaryAnswer`, the calls
`scripts/fill-plan.mjs` makes, for a "Desired salary" field and a $120K - $140K target (lib/shared is byte-identical to
the personal copy proven through fill-plan's `resolveFields`).

```
== K /tmp/fu-k0
$120K - $140K  | Salary range: $90,000 - $110,000, bonus-eligible.
$120K - $140K  | Base salary: $90,000 - $110,000, eligible for an annual bonus.
$120K - $140K  | Salary range: $90,000 - $110,000, eligible for bonus and equity.
$120K - $140K  | Salary: $90,000 - $110,000 (bonus not included)
$120K - $140K  | Base salary: $90,000 - $110,000 (relocation assistance available)
$120K - $140K  | Pay: $10,000 - $20,000 sign-on bonus
$120K - $140K  | Compensation: $10,000 - $20,000 (relocation allowance)
== K /tmp/fu-k
$110,000       | Salary range: $90,000 - $110,000, bonus-eligible.
$110,000       | Base salary: $90,000 - $110,000, eligible for an annual bonus.
$110,000       | Salary range: $90,000 - $110,000, eligible for bonus and equity.
$110,000       | Salary: $90,000 - $110,000 (bonus not included)
$110,000       | Base salary: $90,000 - $110,000 (relocation assistance available)
$120K - $140K  | Pay: $10,000 - $20,000 sign-on bonus
$120K - $140K  | Compensation: $10,000 - $20,000 (relocation allowance)
```

## Table test, red then green

`node --test tests/scripts/review-fix-2026-12-13-qr2.test.mjs` with the new rows, before code:

```
not ok 1 - QR2-1 QR2-7 scam-payment table: the seeker's money fires, the job's own purchasing, payments and teller work pass
not ok 2 - QR2-2 closed table: live boilerplate (", or the position has been filled" included) is not closed; real notices are
not ok 3 - QR2-3 dealbreaker table: a negation with up to two modifiers negates; an exclusion or another noun's negation hits
not ok 4 - QR2-4 language table: a requirement fires only for the language in its own clause
not ok 5 - QR2-5 agency table: staffing names and unnamed-client hiring fire; consulting client work and named employers pass
not ok 6 - QR2-6 salary table: a base range with an exclusion or eligibility note is read; bonus, stipend and relocation ranges never are
# pass 0
# fail 6
```

After: `# pass 6`, `# fail 0`.

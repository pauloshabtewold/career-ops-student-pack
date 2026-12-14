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

# qr-fu follow-up (FU-1 to FU-17), 2026-12-14

Before = the qr-3 commit (P 4b125b3, K 927dc91, as git archive copies under /tmp/qrfu/p and /tmp/qrfu/k); after = this commit. Harness: /tmp/fv-proof/harness (cases.mjs, k-pre.mjs, p-free.mjs, k-salary.mjs, p-salary.mjs, k-slow.mjs, p-slow.mjs); fake URLs, stub fetch and liveness, no network.

## Fixture postings

```js
// Fixture postings for the qr-fu live proof; fake URLs, no network. One posting per reviewed sentence kind; "keep" rows
// are true positives that must give the same answer after the fix.
export const PROFILE = { workModes: ['onsite', 'hybrid'], languages: ['english'], gradDate: '2027-05', maxSeniority: 'entry', minHourly: 30, dropAgencies: true };
const base = 'Software engineering intern on our platform team. Pay is $45/hr.';
export const CASES = [
  ['FU-1', 'Fabrikam', 'Admin Intern', 'Austin, TX', `${base} Scratch off the back of each gift card and report the numbers to your supervisor.`],
  ['FU-2', 'Fabrikam', 'Admin Intern', 'Austin, TX', `${base} Confirm the wire transfer to our onboarding team to finalize your start date.`],
  ['FU-3', 'Contoso Bank', 'Teller Intern', 'Austin, TX', `${base} No application fee is required.`],
  ['FU-3 keep', 'Fabrikam', 'Admin Intern', 'Austin, TX', `${base} A $40 application processing fee is required.`],
  ['FU-4', 'Contoso Bank', 'Treasury Intern', 'Austin, TX', `${base} Escalate wire transfer exceptions to the supervisor on duty.`],
  ['FU-4', 'Contoso Retail', 'Guest Services Intern', 'Austin, TX', `${base} Load gift cards for customers at the service desk.`],
  ['FU-4 keep', 'Fabrikam', 'Data Entry Intern', 'Austin, TX', `${base} Send the payment by wire transfer to our vendor.`],
  ['FU-5', 'Fabrikam', 'Software Engineer Intern', 'Austin, TX', `${base} This position is filled - thank you to everyone who applied.`],
  ['FU-6', 'Fabrikam', 'Software Engineer Intern', 'Austin, TX', `${base} This role is no longer available.`],
  ['FU-7', 'Contoso Health', 'IT Intern', 'Austin, TX', `${base} The vacancy is closed when 50 applications have been received.`],
  ['FU-8', 'Department of the Interior', 'IT Intern', 'Austin, TX', `${base}\nClearance Level Required: None`],
  ['FU-8 keep', 'Fabrikam', 'Software Engineer Intern', 'Austin, TX', `${base}\nClearance: Required`],
  ['FU-9', 'Fabrikam', 'Software Engineer Intern', 'Austin, TX', `${base} We are unable to consider applicants without an active Secret clearance.`],
  ['FU-10', 'Contoso Health', 'Data Analyst Intern', 'Austin, TX', `${base} Spanish required, Portuguese not required.`],
  ['FU-10 keep', 'Contoso Health', 'Data Analyst Intern', 'Austin, TX', `${base} Fluent English required (Spanish preferred).`],
  ['FU-11', 'Fabrikam', 'Claims Intern', 'Austin, TX', `${base} On behalf of our client, a leading insurer, we are seeking a Claims Intern.`],
  ['FU-12', 'Government Staffing Group', 'IT Intern', 'Austin, TX', base],
  ['FU-12 keep', 'U.S. Army Recruiting Command', 'IT Intern', 'Austin, TX', base],
  ['FU-13', 'Accenture', 'Developer Intern', 'Austin, TX', `${base} We are seeking a developer intern to build dashboards for our client, a healthcare network.`],
  ['FU-17', 'Fabrikam', 'Admin Intern', 'Austin, TX', `${base} We will mail you a cashier's check. Once it clears, buy the equipment and send the remaining balance back via Zelle.`],
].map(([id, company, title, location, text], i) => ({ id, row: { url: `https://example.test/jobs/${i + 1}`, company, title, location }, text }));
```

## The real pre-model stage (K) and zero-token stage (P)

`node k-pre.mjs <checkout>` runs `scripts/daily-triage.mjs` `preModel` (T16 on); `node p-free.mjs <checkout> <temp root>` runs `local/v2/scripts/daily-triage.mjs` `freeStage`. Never word / dealbreaker: `clearance`. "keep" rows are true positives that must give the same answer after the fix.

```
== K /tmp/qrfu/k
FU-1              | Fabrikam | kept (goes on to the model)
FU-2              | Fabrikam | kept (goes on to the model)
FU-3              | Contoso Bank | FAIL rule scam: scam-payment
FU-3 keep         | Fabrikam | FAIL rule scam: scam-payment
FU-4              | Contoso Bank | FAIL rule scam: scam-payment
FU-4              | Contoso Retail | FAIL rule scam: scam-payment
FU-4 keep         | Fabrikam | FAIL rule scam: scam-payment
FU-5              | Fabrikam | kept (goes on to the model)
FU-6              | Fabrikam | kept (goes on to the model)
FU-7              | Contoso Health | FAIL rule closed
FU-8              | Department of the Interior | FAIL rule never keyword
FU-8 keep         | Fabrikam | FAIL rule never keyword
FU-9              | Fabrikam | kept (goes on to the model)
FU-10             | Contoso Health | kept (goes on to the model)
FU-10 keep        | Contoso Health | kept (goes on to the model)
FU-11             | Fabrikam | kept (goes on to the model)
FU-12             | Government Staffing Group | kept (goes on to the model)
FU-12 keep        | U.S. Army Recruiting Command | kept (goes on to the model)
FU-13             | Accenture | FAIL rule agency: posted by an agency for an unnamed client
FU-17             | Fabrikam | kept (goes on to the model)
== K /tmp/fv-k
FU-1              | Fabrikam | FAIL rule scam: scam-payment
FU-2              | Fabrikam | FAIL rule scam: scam-payment
FU-3              | Contoso Bank | kept (goes on to the model)
FU-3 keep         | Fabrikam | FAIL rule scam: scam-payment
FU-4              | Contoso Bank | kept (goes on to the model)
FU-4              | Contoso Retail | kept (goes on to the model)
FU-4 keep         | Fabrikam | FAIL rule scam: scam-payment
FU-5              | Fabrikam | FAIL rule closed
FU-6              | Fabrikam | FAIL rule closed
FU-7              | Contoso Health | kept (goes on to the model)
FU-8              | Department of the Interior | kept (goes on to the model)
FU-8 keep         | Fabrikam | FAIL rule never keyword
FU-9              | Fabrikam | FAIL rule never keyword
FU-10             | Contoso Health | FAIL rule language: asks for spanish
FU-10 keep        | Contoso Health | kept (goes on to the model)
FU-11             | Fabrikam | FAIL rule agency: posted by an agency for an unnamed client
FU-12             | Government Staffing Group | FAIL rule agency: company name reads as an agency (Government Staffing Group)
FU-12 keep        | U.S. Army Recruiting Command | kept (goes on to the model)
FU-13             | Accenture | kept (goes on to the model)
FU-17             | Fabrikam | FAIL rule scam: scam-payment
== P /tmp/qrfu/p
FU-1              | Fabrikam | kept (goes on to the model)
FU-2              | Fabrikam | kept (goes on to the model)
FU-3              | Contoso Bank | FAIL rule scam: scam-payment
FU-3 keep         | Fabrikam | FAIL rule scam: scam-payment
FU-4              | Contoso Bank | FAIL rule scam: scam-payment
FU-4              | Contoso Retail | FAIL rule scam: scam-payment
FU-4 keep         | Fabrikam | FAIL rule scam: scam-payment
FU-5              | Fabrikam | kept (goes on to the model)
FU-6              | Fabrikam | kept (goes on to the model)
FU-7              | Contoso Health | FAIL job-text rule: closed
FU-8              | Department of the Interior | FAIL job-text rule: never keyword
FU-8 keep         | Fabrikam | FAIL job-text rule: never keyword
FU-9              | Fabrikam | kept (goes on to the model)
FU-10             | Contoso Health | kept (goes on to the model)
FU-10 keep        | Contoso Health | kept (goes on to the model)
FU-11             | Fabrikam | kept (goes on to the model)
FU-12             | Government Staffing Group | kept (goes on to the model)
FU-12 keep        | U.S. Army Recruiting Command | kept (goes on to the model)
FU-13             | Accenture | FAIL rule agency: posted by an agency for an unnamed client
FU-17             | Fabrikam | kept (goes on to the model)
== P /tmp/fv-p
FU-1              | Fabrikam | FAIL rule scam: scam-payment
FU-2              | Fabrikam | FAIL rule scam: scam-payment
FU-3              | Contoso Bank | kept (goes on to the model)
FU-3 keep         | Fabrikam | FAIL rule scam: scam-payment
FU-4              | Contoso Bank | kept (goes on to the model)
FU-4              | Contoso Retail | kept (goes on to the model)
FU-4 keep         | Fabrikam | FAIL rule scam: scam-payment
FU-5              | Fabrikam | FAIL job-text rule: closed
FU-6              | Fabrikam | FAIL job-text rule: closed
FU-7              | Contoso Health | kept (goes on to the model)
FU-8              | Department of the Interior | kept (goes on to the model)
FU-8 keep         | Fabrikam | FAIL job-text rule: never keyword
FU-9              | Fabrikam | FAIL job-text rule: never keyword
FU-10             | Contoso Health | FAIL rule language: asks for spanish
FU-10 keep        | Contoso Health | kept (goes on to the model)
FU-11             | Fabrikam | FAIL rule agency: posted by an agency for an unnamed client
FU-12             | Government Staffing Group | FAIL rule agency: company name reads as an agency (Government Staffing Group)
FU-12 keep        | U.S. Army Recruiting Command | kept (goes on to the model)
FU-13             | Accenture | kept (goes on to the model)
FU-17             | Fabrikam | FAIL rule scam: scam-payment
```

## Salary answer

`node k-salary.mjs <checkout>` (lib/shared/form-answers.mjs postedRange + salaryAnswer) and `node p-salary.mjs <checkout>` (local/v2/scripts/fill-plan.mjs resolveFields), "Desired salary", target $120K - $140K. Owner rule: posting max below the target, posting min above it, never a bonus, stipend or relocation figure.

```
== K /tmp/qrfu/k
$20,000        | Compensation: $10,000 - $20,000 (sign-on bonus, available to new graduates)
$20,000        | Pay: $10,000 - $20,000 (relocation stipend, additional to salary)
$120K - $140K  | Salary range: $90,000 - $110,000 (relocation provided)
$120K - $140K  | Base salary: $90,000 - $110,000, annual bonus of up to 10%
$120K - $140K  | Salary: $90,000 - $110,000, 10% annual bonus
$120K - $140K  | Base salary: $90,000 - $110,000 (bonus target 10%)
$120K - $140K  | Salary: $90,000 - $110,000 (bonus and equity offered)
$120K - $140K  | Salary range: $90,000 - $110,000, relocation offered
$110,000       | Salary: $90,000 - $110,000 (bonus not included)
$120K - $140K  | Pay: $10,000 - $20,000 sign-on bonus
== K /tmp/fv-k
$120K - $140K  | Compensation: $10,000 - $20,000 (sign-on bonus, available to new graduates)
$120K - $140K  | Pay: $10,000 - $20,000 (relocation stipend, additional to salary)
$110,000       | Salary range: $90,000 - $110,000 (relocation provided)
$110,000       | Base salary: $90,000 - $110,000, annual bonus of up to 10%
$110,000       | Salary: $90,000 - $110,000, 10% annual bonus
$110,000       | Base salary: $90,000 - $110,000 (bonus target 10%)
$110,000       | Salary: $90,000 - $110,000 (bonus and equity offered)
$110,000       | Salary range: $90,000 - $110,000, relocation offered
$110,000       | Salary: $90,000 - $110,000 (bonus not included)
$120K - $140K  | Pay: $10,000 - $20,000 sign-on bonus
== P /tmp/qrfu/p
$20,000        | Compensation: $10,000 - $20,000 (sign-on bonus, available to new graduates)
$20,000        | Pay: $10,000 - $20,000 (relocation stipend, additional to salary)
$120K - $140K  | Salary range: $90,000 - $110,000 (relocation provided)
$120K - $140K  | Base salary: $90,000 - $110,000, annual bonus of up to 10%
$120K - $140K  | Salary: $90,000 - $110,000, 10% annual bonus
$120K - $140K  | Base salary: $90,000 - $110,000 (bonus target 10%)
$120K - $140K  | Salary: $90,000 - $110,000 (bonus and equity offered)
$120K - $140K  | Salary range: $90,000 - $110,000, relocation offered
$110,000       | Salary: $90,000 - $110,000 (bonus not included)
$120K - $140K  | Pay: $10,000 - $20,000 sign-on bonus
== P /tmp/fv-p
$120K - $140K  | Compensation: $10,000 - $20,000 (sign-on bonus, available to new graduates)
$120K - $140K  | Pay: $10,000 - $20,000 (relocation stipend, additional to salary)
$110,000       | Salary range: $90,000 - $110,000 (relocation provided)
$110,000       | Base salary: $90,000 - $110,000, annual bonus of up to 10%
$110,000       | Salary: $90,000 - $110,000, 10% annual bonus
$110,000       | Base salary: $90,000 - $110,000 (bonus target 10%)
$110,000       | Salary: $90,000 - $110,000 (bonus and equity offered)
$110,000       | Salary range: $90,000 - $110,000, relocation offered
$110,000       | Salary: $90,000 - $110,000 (bonus not included)
$120K - $140K  | Pay: $10,000 - $20,000 sign-on bonus
```

## FU-16: one 200 KB posting through the real stage

Text: 200 KB of "(Spanish preferred (English required " (unclosed brackets, no sentence break), spoken languages english and spanish. Capped at 60 s.

```
== K /tmp/qrfu/k
killed after 60 s (exit 124)
== K /tmp/fv-k
preModel on 200 KB: 67 ms, decided 0
== P /tmp/qrfu/p
killed after 60 s (exit 124)
== P /tmp/fv-p
freeStage on 200 KB: 47 ms, lines 0
```

## FU-16: every rule on 200 KB adversarial texts (ms)

Each rule on each unit of the ADVERSARIAL table in the test file, 200 KB, one child process per run, capped at 30 s. Columns: K before | K after | P before | P after. The table test fails any run over 1000 ms.

```
scam | "application fee deposit fee deposit is " | 2784 | 40 | 2693 | 49
scam | "you must pay buy send wire purchase deposit " | 15 | 17 | 8 | 12
scam | "Send wire transfer notifications gift card orders cashier check " | 10 | 10 | 12 | 11
scam | "buy gift cards customers scratch send the codes pay for your " | 10 | 5 | 4 | 6
scam | "no application fee is required by the company deposit " | 5 | 16 | 5 | 13
scam | "send you a check deposit it buy from our vendor balance " | 11 | 10 | 10 | 13
scam | "(gift card (wire transfer (" | 10 | 23 | 10 | 18
closed | "this position is filled " | 6 | 5 | 8 | 9
closed | "until the position the position has been filled or and " | 1 | 1 | 1 | 1
closed | "this position is now filled this role is no longer the job you are looking for " | 7 | 7 | 8 | 7
closed | "applications have closed now hiring " | 1 | 1 | 1 | 1
closed | "(this job is closed (" | 1 | 1 | 1 | 1
never | "without no not clearance weekend " | 63 | 69 | 69 | 76
never | "security clearance: " | 1 | 2 | 8 | 9
never | "clearance level required: none clearance - not " | 3 | 2 | 8 | 10
never | "without clearance unable to consider will be rejected " | 18 | 1 | 15 | 9
never | "(clearance (not required (" | 1 | 2 | 8 | 9
language | "(Spanish preferred (English required " | >30000 | 33 | >30000 | 41
language | "English proficiency required and Spanish proficiency " | 9786 | 41 | 11784 | 32
language | "fluent fluent Spanish Spanish required " | >30000 | 64 | >30000 | 80
language | "Spanish (Portuguese not required) (French " | 1355 | 48 | 1567 | 73
language | "Spanish not Portuguese not required, " | 1478 | 26 | 1492 | 25
agency | "We are hiring for our client, a bank, and seeking interns to support our client, a utility " | 8 | 8 | 7 | 5
agency | "on behalf of our client, our client, hiring seeking looking for " | 7 | 7 | 8 | 9
agency | "our client, a bank, we are looking to hire for our client to build " | 8 | 7 | 9 | 8
agency | "seeking an intern to support our client, a utility " | 4625 | 13 | 5572 | 11
agency | "Command Staffing Recruiting Bureau of (" | 2 | 2 | 3 | 3
salary | "Salary: $90,000 - $110,000, bonus eligible " | 15 | 16 | 16 | 16
salary | "$1 - $2 ( ( ( sign-on bonus, " | 24 | 23 | 16 | 20
salary | "Salary: $90,000 - $110,000 (sign-on bonus, ( " | 14 | 14 | 19 | 14
salary | "Base pay $1 - $2 10% bonus target up to " | 24 | 12 | 17 | 15
salary | "$1 - " | 83 | 63 | 80 | 64
```

## Table test, red then green

Tables with the new rows on the before code (`--test-name-pattern=QR2-`; the timing test is left out there because the before code does not finish it), K then P:

```
not ok 1 - QR2-1 QR2-7 scam-payment table: the seeker's money fires, the job's own purchasing, payments and teller work pass
not ok 2 - QR2-2 closed table: live boilerplate (", or the position has been filled" included) is not closed; real notices are
not ok 3 - QR2-3 dealbreaker table: a negation with up to two modifiers negates; an exclusion or another noun's negation hits
not ok 4 - QR2-4 language table: a requirement fires only for the language in its own clause
not ok 5 - QR2-5 agency table: staffing names and unnamed-client hiring fire; consulting client work and named employers pass
not ok 6 - QR2-6 salary table: a base range with an exclusion or eligibility note is read; bonus, stipend and relocation ranges never are
# pass 0
# fail 6
not ok 1 - QR2-1 QR2-7 scam-payment table: the seeker's money fires, the job's own purchasing, payments and teller work pass
not ok 2 - QR2-2 closed table: live boilerplate (", or the position has been filled" included) is not closed; real notices are
not ok 3 - QR2-3 never-word table: a negation with up to two modifiers negates; an exclusion or another noun's negation hits
not ok 4 - QR2-4 language table: a requirement fires only for the language in its own clause
not ok 5 - QR2-5 agency table: staffing names and unnamed-client hiring fire; consulting client work and named employers pass
not ok 6 - QR2-6 salary table: a base range with an exclusion or eligibility note is read; bonus, stipend and relocation ranges never are
# pass 0
# fail 6
```

After, all six tables and the timing test, K then P:

```
ok 1 - QR2-1 QR2-7 scam-payment table: the seeker's money fires, the job's own purchasing, payments and teller work pass
ok 2 - QR2-2 closed table: live boilerplate (", or the position has been filled" included) is not closed; real notices are
ok 3 - QR2-3 dealbreaker table: a negation with up to two modifiers negates; an exclusion or another noun's negation hits
ok 4 - QR2-4 language table: a requirement fires only for the language in its own clause
ok 5 - QR2-5 agency table: staffing names and unnamed-client hiring fire; consulting client work and named employers pass
ok 6 - QR2-6 salary table: a base range with an exclusion or eligibility note is read; bonus, stipend and relocation ranges never are
ok 7 - QR-FU-16 timing: every free rule reads a 200 KB adversarial text in well under a second
# pass 7
# fail 0
ok 1 - QR2-1 QR2-7 scam-payment table: the seeker's money fires, the job's own purchasing, payments and teller work pass
ok 2 - QR2-2 closed table: live boilerplate (", or the position has been filled" included) is not closed; real notices are
ok 3 - QR2-3 never-word table: a negation with up to two modifiers negates; an exclusion or another noun's negation hits
ok 4 - QR2-4 language table: a requirement fires only for the language in its own clause
ok 5 - QR2-5 agency table: staffing names and unnamed-client hiring fire; consulting client work and named employers pass
ok 6 - QR2-6 salary table: a base range with an exclusion or eligibility note is read; bonus, stipend and relocation ranges never are
ok 7 - QR-FU-16 timing: every free rule reads a 200 KB adversarial text in well under a second
# pass 7
# fail 0
```

## Earlier probe sets

Every probe sentence of /tmp/qr6a and /tmp/qr6c (scam.txt, legit.txt, legit2.txt, s4.txt, scam2.txt, scam3.txt, tr23.txt, closed.txt, live.txt, years.txt) gives the same answer before and after in K and P: `node /tmp/fv-drv/txt.mjs` prints `diffs 0`. The qr-fu drivers (/tmp/qrfu/drv, copied to /tmp/fv-drv/rd and pointed at the worktrees) change only on the reviewed sentences and on lines that move to the right answer ("Follow the instructions to purchase gift cards for our clients." now fires; "The opening is closed out each quarter, and the role reports to the CFO." is now live), and agfresh changes on one line only, "On behalf of our client, we are looking for a bilingual customer service intern.", which fires again as it did before qr-3; scam2, scam3, scam4, scamfresh, items, qr2, langfresh, lang2, neverfresh, closedfresh and salfresh are unchanged.


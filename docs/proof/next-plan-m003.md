# Next plan M-003 proof: interviewers, thank-yous and reminders (fixture data), 2026-12-08

Cloud run on fake fixture data only: a temp student root with two fake interviewers (example.com addresses) and two
fake tracker rows. The real `scripts/after-apply.mjs` ran `interview`, `interviewed` and `due` with the clock pinned,
the real `lib/digest.mjs` built the Today section, the real `scripts/daily.mjs` `sendDuePing` posted to a recording fetch
(and to one that throws), and the real `scripts/budget.mjs` CLI checked the queued thank-you before and after a fixture
batch approval. No mail, LinkedIn message, calendar invite or network request was made.

Rerun it with:

```bash
node docs/proof/next-plan-m003/fixture-run.mjs
```

What the run shows:

- `interview` with two `--interviewer` flags records both people, keeps their contact type (`interviewer` when it was
  empty), writes one intro draft per person to data/drafts/after-apply and puts each on an outreach batch marked
  `interviewer=1`. The intros ask for nothing and expire at the round's start.
- `interviewed` with one `--note` per person queues one thank-you email per person, due 24 hours after the round ends,
  plus one connection request each. The thank-you holds the code-written thanks sentence and the user's note verbatim,
  nothing else.
- `due` on the next day puts `thank-you ... by 10:45` and `replies 2` in the due-today block and writes the thank-you
  (timed before the send-by time, alarm 1 hour before), follow-up and closing-date events (the Evaluated row's
  `closes=` date) to pending.json, with uids built from company and role.
- The push carries the count only and goes out at most once a day. A failing push is kept in pings.md
  (`kept: true, pushed: false`) and does not throw.
- budget.mjs refuses the thank-you until the batch is approved, then allows it.

## Transcript

```text
$ after-apply.mjs interview --company 'Northwind Robotics' --at 2026-12-09T10:00 --minutes 45 --interviewer 'Ana Ruiz:Engineering Manager' --interviewer 'Li Wei'   (today 2026-12-07, clock 2026-12-07T18:00:00Z)
interview: Northwind Robotics on Wednesday, December 9, 10:00 AM to 10:45 AM PST; reminders 1 day and 1 hour before; prep pack written; thank-you due 2026-12-10; interviewers Ana Ruiz, Li Wei, 2 intro(s) drafted for your OK
contacts: 2 interviewer(s) in data/contacts.tsv (0 new)
outreach: 2 interviewer item(s) in 2026-12-07-outreach-1; nothing is sent before you approve the batch
wrote <root>/data/drafts/after-apply/2026-12-07-northwind-robotics-intro-ana-ruiz.md
wrote <root>/data/drafts/after-apply/2026-12-07-northwind-robotics-intro-li-wei.md
wrote <root>/data/prep/2026-12-09-northwind-robotics.md
wrote <root>/data/calendar/interview.northwind-robotics.software-engineer-intern.ics
[exit 0]

$ after-apply.mjs interviewed --company 'Northwind Robotics' --date 2026-12-09 --note 'Ana Ruiz: I liked hearing how your team tests firmware' --note 'Li Wei: Thanks for explaining the deploy pipeline'   (today 2026-12-09, clock 2026-12-09T19:30:00Z)
interview: Northwind Robotics done 2026-12-09; 2 thank-you(s) drafted for your OK (send by Thursday, December 10, 10:45 AM), 2 LinkedIn connect request(s) after the round; debrief with the interview/debrief mode; first follow-up 2026-12-19
contacts: 2 interviewer(s) in data/contacts.tsv (0 new)
outreach: 4 interviewer item(s) in 2026-12-09-outreach-1; nothing is sent before you approve the batch
wrote <root>/data/drafts/after-apply/2026-12-09-northwind-robotics-thank-you-ana-ruiz.md
wrote <root>/data/drafts/after-apply/2026-12-09-northwind-robotics-thank-you-li-wei.md
[exit 0]

data/contacts.tsv after:
date	company	name	stage	email	type	role
2026-11-01	Northwind Robotics	Ana Ruiz	accepted	ana.ruiz@example.com	interviewer	Engineering Manager
2026-11-02	Northwind Robotics	Li Wei	accepted	li.wei@example.com	interviewer

outreach batch items (waiting for approval; nothing sent):
- 2026-12-07-outreach-1 #1 intro linkedin -> Ana Ruiz interviewer=1
- 2026-12-07-outreach-1 #2 intro linkedin -> Li Wei interviewer=1
- 2026-12-09-outreach-1 #1 thanks email -> Ana Ruiz <ana.ruiz@example.com> interviewer=1 due_by=2026-12-10T18:45:00.000Z
- 2026-12-09-outreach-1 #2 connect linkedin -> Ana Ruiz interviewer=1
- 2026-12-09-outreach-1 #3 thanks email -> Li Wei <li.wei@example.com> interviewer=1 due_by=2026-12-10T18:45:00.000Z
- 2026-12-09-outreach-1 #4 connect linkedin -> Li Wei interviewer=1

thank-you draft to Ana Ruiz:
Subject: Thank you: Software Engineer Intern at Northwind Robotics
Hi Ana,

Thank you for taking the time to talk with me about the Software Engineer Intern role at Northwind Robotics. I enjoyed the conversation and I am excited about the chance to join the team.

I liked hearing how your team tests firmware.

Best,
Riley

$ after-apply.mjs due --replies-waiting 2   (today 2026-12-10, clock 2026-12-10T15:00:00Z)
due: thank-you to Northwind Robotics by 2026-12-10
today: thank-you Northwind Robotics to Ana Ruiz, Li Wei by 10:45
today: replies 2
calendar: 3 event(s) written to <root>/data/calendar for the Google Calendar connector
[exit 0]

data/calendar/pending.json events:
- thank-you-northwind-robotics.software-engineer-intern-2026-12-10: Thank-you due: Northwind Robotics (2026-12-10T18:15:00.000Z) alarms 60
- follow-up-northwind-robotics.software-engineer-intern-2026-12-19: Follow-up due: Northwind Robotics (2026-12-19) alarms 900
- closing-tailspin-toys.data-intern-2026-12-11: Closes: Tailspin Toys, Data Intern (2026-12-11) alarms 2340,900

digest Today section (lib/digest.mjs summaryLines):
## Today
- due today:
  - thank-you Northwind Robotics to Ana Ruiz, Li Wei by 10:45
  - replies 2

sendDuePing -> {"kept":true,"pushed":true}; recorded fetch: [{"url":"https://push.example.invalid/topic","body":"2 career-ops items are due today."}]
sendDuePing again the same day -> {"kept":false,"pushed":false,"skipped":"already pinged today"}; fetch calls so far: 1
sendDuePing the next day with a failing fetch -> {"kept":true,"pushed":false}

$ budget.mjs check gmail.send --target 'Ana Ruiz' --company 'Northwind Robotics' --email ana.ruiz@example.com --batch-id 2026-12-09-outreach-1 --item 1 --approval 'send all' --today 2026-12-10
refused: item 1 of batch 2026-12-09-outreach-1 has no unused logged approval
[exit 3]
(fixture approval of the batch, standing in for the user's own "approve all")
$ budget.mjs log batch.approve --batch-id 2026-12-09-outreach-1 --items 1,2,3,4 --approval 'approve all' --today 2026-12-10
logged batch.approve 2026-12-09-outreach-1: items 1,2,3,4
[exit 0]
$ budget.mjs check gmail.send --target 'Ana Ruiz' --company 'Northwind Robotics' --email ana.ruiz@example.com --batch-id 2026-12-09-outreach-1 --item 1 --approval 'send all' --today 2026-12-10
ok: within budget (9 left)
[exit 0]
```

// Scam and ghost-job signals in a posting, by plain rules with zero model calls. A scam rule hit means the posting asks
// the student for money, moves the student off the employer's channels, or gives an application contact on a domain that
// is not the employer's; a ghost rule hit means the same posting has been reposted for months. The rules stay narrow so
// legitimate postings do not fail (the quality bar allows 2% false positives on the legitimate fixtures): an employer
// paying for equipment, an accommodation or benefits email and an optional chat-app line are all normal.
import { explicitPaymentAsk, freeRuleNote } from './shared/job-filters.mjs';

const PAY_VERB = /\b(pay|purchase|buy|deposit|send|wire)\b/gi;
// The words after a verb that are read: a window keeps a long run of verbs in untrusted text linear.
const VERB_WINDOW = 300;
// "Pay close attention", "pay meticulous attention", "pay particular attention": attention is no payment.
const NOT_A_PAYMENT = /^(pay\s+(?:[\w-]+\s+){0,2}?attention|pay\s+(close|careful)|deposit\s+slip)/i;
// The words just before the verb name the employer as the payer ("we provide and pay for", "our company will buy").
const EMPLOYER_PAYS = /\b(we|our company|the company|our team|the employer|employer|they)\b(?:\s+\w+){0,3}\s*$/i;
// The words just before the verb oblige the student ("you must", "selected candidates must").
const STUDENT_OBLIGED = /\b(you|candidates?|applicants?|new hires?|interns?|trainees?|hires?)\b[^.;]{0,25}\b(must|will need to|need to|have to|are required to|is required to|will be required to|are expected to|will be asked to|are asked to)\s+(?:(?:first|then|also)\s+)?$/i;
// An obliged verb is a payment ask only when what follows is the student's own money or something a scam sells them:
// a fee, a deposit, an amount, equipment, a kit or training. "Deposit customer checks", "pay vendor invoices",
// "purchase orders in SAP", "buy into our mission" and "wire funds between company accounts" are the job's own work
// in banking, accounting and procurement, so the employer's or a client's money, documents and accounts never count.
const STUDENT_OBJECT = /^[^.;]{0,60}?(\$\s?\d|\b(fees?|deposits?|money|funds|payments?|cash|equipment|laptops?|tablets?|ipads?|macbooks?|chromebooks?|computers?|printers?|monitors?|software|licen[cs]es?|kits?|supplies|materials|training|courses?|certifications?|devices?|phones?|tools?|uniforms?|starter|packs?|packages?|memberships?|subscriptions?|insurance|background checks?|exams?|books|textbooks?|permits?)\b|\b(your|their) own\b)/i;
const WORK_OBJECT = /^\s*(?:(?:the|our|all|any)\s+)?(?:[\w-]+\s+){0,2}?(customers?|clients?|vendors?|suppliers?|company|corporate|business|patients?|members?|invoices?|orders?|confirmations?|receipts?|statements?|payroll|transactions?|accounts?|reminders?|notices?|requests?|checks|cheques|reconciliations?)\b|^\s*into\b/i;
// A work word after the verb never clears an explicit ask: a fee, deposit, kit, uniform, training, equipment or "your
// own" is the student's money even in "pay the company training fee", "purchase the company laptop" or "pay the vendor
// for your onboarding kit". Money, funds and payments are left out, since "wire funds between company accounts" and
// "send payment confirmations to clients" are the job's own work.
const ITEM_ASK = /^[^.;]{0,60}?(\b(fees?|deposits?|equipment|laptops?|tablets?|ipads?|macbooks?|chromebooks?|computers?|printers?|monitors?|software|licen[cs]es?|kits?|supplies|materials|training|courses?|certifications?|devices?|phones?|tools?|uniforms?|starter|packs?|packages?|memberships?|subscriptions?|insurance|background checks?|exams?|books|textbooks?|permits?)\b|\b(your|their) own\b)/i;
// An amount is an explicit ask too ("pay 49.99 to activate", "buy the kit for $129"), unless an invoice, payment, check,
// refund or other work-document word comes before it in the clause: "pay vendor invoices of up to $10,000" and "deposit
// client payments of $5,000" state the size of the job's own work.
const AMOUNT_ASK = /^([^.;]{0,60}?)(\$\s?\d|\b\d[\d,]*\.\d{2}\b|\b\d+\s?(dollars|usd)\b)/i;
const WORK_DOCUMENT = /\b(invoices?|payments?|checks?|cheques?|refunds?|transactions?|orders?|statements?|bills?|payroll|reimbursements?|purchases?)\b/i;
const explicitAsk = (after) => {
  if (ITEM_ASK.test(after)) return true;
  const amount = AMOUNT_ASK.exec(after);
  return Boolean(amount) && !WORK_DOCUMENT.test(amount[1]);
};
// The team's own purchasing is the job, not the student's money: "purchase materials and supplies for the lab within
// budget", "buy supplies for team events", "purchase software licenses through our procurement system", "purchase parts
// and tools for the maintenance crew", "purchase lab equipment as needed". Safety boots, scrubs and work clothes the
// student buys are normal in trades, warehouses and clinics. Neither holds next to a fee, deposit, kit or amount, and
// the purchasing reading needs no "your" ("equipment for your home office").
const FEE_OR_AMOUNT = /\b(fees?|deposits?|kits?)\b|\$\s?\d|\b\d[\d,]*\.\d{2}\b/i;
// A laptop, equipment, software or training is what the fake-equipment scam sells, so buying one clears only with a
// purchasing cue or for a place or people it serves ("for the new research lab", "for new hires", "lab equipment",
// "through our procurement system", "within the approved budget"). A bare "for the team", "for the project" or "as
// needed" clears supplies, materials and parts only: "purchase a starter laptop for the team" and "buy equipment for
// the project as needed" are the scam's own wording. One personal device ("a laptop", "a phone") is what the scam asks
// each hire to buy, so a place clears it only next to a purchasing cue: "purchase a laptop for the site" is the scam,
// "purchase equipment for the client site" and "buy software licenses for the department" are the team's buying.
const SCAM_ITEM = /\b(laptops?|tablets?|ipads?|macbooks?|chromebooks?|computers?|equipment|devices?|software|training|phones?|printers?|monitors?|starter)\b/i;
const USE_FOR = String.raw`\bfor\s+(?:(?:the|our|a|an|each|every|all|new)\s+)?(?:[\w'\u2019-]+\s+){0,2}?`;
const OTHERS_PLACE = new RegExp(String.raw`${USE_FOR}(?:labs?|laborator(?:y|ies)|department|crew|sites?|hires|staff|employees|patients|classrooms?|stores?|plant|facility|shop|warehouse|units?)\b|\b(?:lab|laboratory|site|plant|shop|warehouse|facility|classroom|field)\s+(?:equipment|supplies|software|devices)\b`, 'i');
const PURCHASING_CUE = /\b(?:procurement|purchasing (?:system|process|policy|card)|within (?:the |a |an )?(?:\w+ )?budget|(?:company|corporate) (?:card|account)|p-?card)\b/i;
const ONE_DEVICE = /\b(?:a|an|one)\s+(?:[\w-]+\s+)?(?:laptop|computer|phone|tablet|ipad|macbook|chromebook)\b/i;
const TEAM_USE = new RegExp(String.raw`${USE_FOR}(?:teams?|office|projects?|events?|company|business|clients?|customers?|patient|groups?|programs?)\b|\bas needed\b`, 'i');
// The student's own setup: "for their home office", "the onboarding equipment", "a starter laptop", "before training
// begins", "before they start". Such a purchase is never the team's.
const STUDENT_USE = /\b(your|their own|home office|onboarding|starter|before (?:training|orientation|you|your|starting|the start|day one|(?:they|he|she) (?:start|begin)s?|(?:their|the) first day))\b/i;
// A trade's own small tools are bought like work wear: a bartender's wine key and server book, a nurse's stethoscope.
const WORK_WEAR = /^\s*(?:(?:your|their)\s+own\s+|(?:a|the)\s+(?:pair\s+of\s+)?)?(?:[\w-]+\s+){0,2}?(?:boots|shoes|footwear|scrubs|attire|clothing|clothes|ppe|wine\s+keys?|corkscrews?|server\s+books?|aprons?|stethoscopes?)\b/i;
// "Pay for the company-issued equipment" names what the student pays for: the "for" must follow an object.
const teamPurchase = (after) =>
  !FEE_OR_AMOUNT.test(after) && !/^\s*for\b/i.test(after) && !STUDENT_USE.test(after) &&
  (PURCHASING_CUE.test(after) || (!ONE_DEVICE.test(after) && OTHERS_PLACE.test(after)) || (!SCAM_ITEM.test(after) && TEAM_USE.test(after)));
const workWear = (after) => !FEE_OR_AMOUNT.test(after) && WORK_WEAR.test(after);
const studentObject = (after) =>
  !teamPurchase(after) && !workWear(after) && (explicitAsk(after) || (STUDENT_OBJECT.test(after) && !WORK_OBJECT.test(after)));
const STUDENT_COST = /\b(your own (money|funds|expense|card)|with your own|upfront|up front|out of pocket|before (you start|your first day|onboarding|you begin|starting)|to (?:secure|confirm|reserve|hold) (your|a|the) (spot|place|position|seat))\b/i;
const REIMBURSE_AFTER = /\breimburs\w*\b[^.]{0,60}\b(after|later|once|when|upon)\b/i;
// "Buy it and get reimbursed after" counts only for things a scam sells: equipment, software, kits, training and fees.
const SOLD_OBJECT = /^[^.;]{0,50}\b(equipment|laptops?|tablets?|ipads?|macbooks?|chromebooks?|computers?|printers?|monitors?|software|licen[cs]es?|kits?|supplies|materials|training|courses?|certifications?|fees?|devices?|phones?|tools?)\b/i;
// Travel, parking, transit, commuting and moving costs are normal to front and claim back; they are not a payment ask.
const TRAVEL_OBJECT = /^[^.;]{0,40}\b(travel|flights?|airfare|hotels?|lodging|parking|transit|commut\w*|relocat\w*|moving|mileage|(bus|train|metro|subway) (pass|fare|tickets?)|housing|meals?|lunch(es)?|gas|fuel)\b/i;
// The passive form of a student purchase: "Equipment must be purchased", "a fee is paid by each trainee". A fee or
// deposit stated as a noun is the same ask: "A $40 application processing fee is required", "a refundable equipment
// deposit of $300 is due", "a deposit is required to reserve your seat". Only fees a hire pays to start count, or a
// fee due before the start or to hold a place: "direct deposit is required for payroll", "a security deposit is
// required for company housing", "a parking permit fee is required" and "membership fees are due monthly" are not the
// ask, and a bare "registration fee" is left out since conference fees use it.
const PASSIVE_PAY = /\b(?:application|processing|onboarding|training|equipment|background[- ]check|starter|kit)\s+(?:fee|deposit)s?\b[^.;]{0,40}\b(?:is|are)\s+(?:required|due|payable)\b|\b(?:fee|deposit)s?\b[^.;]{0,60}\b(?:is|are)\s+(?:required|due|payable)\b[^.;]{0,20}\b(?:reserve|secure|hold)\s+your\b|\b(?:fee|deposit)s?\b[^.;]{0,40}\b(?:is|are)\s+(?:required|due|payable)\s+before\s+(?:your|you)\b|\b(must|has to|have to|is required to|are required to|will need to) be (purchased|bought|paid)\b|\b(is|are) (paid|purchased|bought) by (each |the |every |a )?(new hire|trainee|intern|candidate|applicant|student|hire)s?\b/gi;
// A fee or deposit the posting negates or the employer pays is no ask: "No application fee is required", "no fee or
// deposit is required before you start", "Training fees are payable by the company". The negation sits at most three
// words before the fee, deposit or pay verb.
const NEGATED_PAY = /\b(?:no|not|never|without|free of)\s+(?:[\w-]+\s+){0,2}$/i;
const PAID_BY_EMPLOYER = /^\s*by\s+(?:the\s+|our\s+)?(?:company|employer|firm|us|organization|university|school)\b/i;
const passivePay = (chunk) => [...chunk.matchAll(PASSIVE_PAY)].some((m) =>
  !NEGATED_PAY.test(chunk.slice(Math.max(0, m.index - 40), m.index)) && !PAID_BY_EMPLOYER.test(chunk.slice(m.index + m[0].length, m.index + m[0].length + 40)));
// The student picks the item ("the monitor you like", "any course"): an employer benefit claimed back with a receipt.
const STUDENT_PICKS = /\b(you (like|want|choose|prefer|pick)|of your choice|any)\b[^.]*?\breimburs/i;
// An imperative fee at the start of a sentence: "Pay a $60 registration fee", "Buy the starter kit".
const IMPERATIVE_FEE = /^(pay|purchase|buy)\s+(?:(?:a|an|the|your|our)\s+)?(?:\$\s?\d[\d,.]*\s+)?(?:[\w-]+\s+){0,2}?(fee|kit|equipment|deposit|materials)\b/i;
const MONEY_OBJECT = /^(send|wire)\b[^.]{0,30}\b(money|payment|funds)\b/i;
// A fee or deposit sent or wired is money too: "candidates must wire the onboarding fee upfront". A document about one
// ("fee schedules", "deposit slips") is not, nor is one sent to the employer's own work ("deposits to the bank"), unless
// the sentence names an amount, "your" or a fee a hire pays to start.
const FEE_SENT = /^(send|wire)\b[^.]{0,30}\b(fees?|deposits?)\b(?!\s+(?:schedule|quote|quotation|slip|statement|report|record|receipt|invoice|notice|form|estimate|proposal|summary|summaries|breakdown|waiver|agreement|disclosure|table|sheet|list|log|request|letter)s?\b)/i;
const WORK_DESTINATION = /\bto\s+(?:(?:the|our)\s+)?(?:accounting|customers?|clients?|patients?)\b|\bto\s+the\s+bank\b(?!\s+(?:account|details))/i;
const HIRE_PAYS = /\$\s?\d|\byour\b|\b(?:application|processing|onboarding|training|equipment|background[- ]check|starter|kit)\s+(?:kit\s+)?(?:fee|deposit)s?\b/i;
// "Candidates must send the fee to accounting": an applicant has no such duty yet, so the destination clears nothing, unless
// it is the recurring duty of taking deposits to the bank ("Successful candidates will send deposits to the bank each
// day"), which ends the sentence. A fee is never that duty, however often it is sent.
const APPLICANT_SUBJECT = /\b(?:candidates?|applicants?)\s+(?:must|need|will|should|have|are)\b/i;
const BANK_DEPOSITS = /^send\s+(?:(?:the|all|our|cash|daily|store)\s+){0,3}deposits?\s+to\s+the\s+bank\s+(?:daily|weekly|(?:each|every)\s+(?:day|week|shift|night|evening|morning)|at\s+closing)\s*(?:[.;]\s*)?$/i;
const sendsMoney = (rest, before) => MONEY_OBJECT.test(rest) || (FEE_SENT.test(rest) && (!WORK_DESTINATION.test(rest) || HIRE_PAYS.test(rest) || (APPLICANT_SUBJECT.test(before) && !BANK_DEPOSITS.test(rest))));
// An imperative fee joined to an imperative first step: "Send your resume to ... and pay the $25 background check fee".
const IMPERATIVE_START = /^\s*(?:please\s+)?(send|submit|email|apply|complete|fill|reply|text|call|contact)\b/i;
const AND_THEN = /\b(?:and|then)\s+(?:also\s+)?$/i;
// The joined step is the job's own buying on the company card, or for the team or its events, unless the first step is
// applying ("Submit your application and pay the registration fee for the event"). "Apply" is applying for the job unless
// its object is the work itself ("Apply vendor credits and ...").
const APPLIED_WORK = String.raw`\s+(?:(?:the|all|any|approved|correct|vendor|supplier|customer|client|early|late|payment|two|three|\d+)\s+){0,3}(?:(?:customer|client|vendor|supplier)\s+payments?|credits?|discounts?|adjustments?|coupons?|coats?\s+of\s+(?:paint|primer|varnish)|paint|primer|labels?)\b`;
const APPLY_STEP = new RegExp(String.raw`^\s*(?:please\s+)?(?:apply\b(?!${APPLIED_WORK})|(?:send|submit|email|complete|fill\s+(?:in|out))\s+(?:in\s+)?your\s+(?:[\w-]+\s+){0,2}(?:application|resume|cv)\b)`, 'i');
const COMPANY_CARD = /\bon\s+(?:the|a|our)\s+(?:company|corporate)\s+(?:credit\s+)?card\b/i;
const FOR_TEAM = /\bfor\s+(?:(?:the|our)\s+)?(?:team|events?)\b/i;
const joinedWork = (rest, chunk) => !APPLY_STEP.test(chunk) && (COMPANY_CARD.test(rest) || (FOR_TEAM.test(rest) && !HIRE_PAYS.test(rest)));
const MONEY_FORMS = String.raw`\bgift cards?\b|\bwire transfer\b|\bcashier'?s? check\b`;
const MONEY_ANY = new RegExp(MONEY_FORMS, 'i');
// Gift cards, wire transfers and cashier's checks are a scam only where the sentence shows an act of paying with them:
// the job's own work names them in open-ended ways ("Escalate wire transfer exceptions", "Track gift card inventory",
// "process wire transfer requests", "earn a gift card for our survey"), so no list of duty words decides, and none can
// clear a sentence that has one of the acts below.
// An acceptance, fee, deposit, kit or code cue ("payment accepted only by wire transfer", "send us the codes"; a bare
// "code" is the engineer's own), a purpose on the seeker's place or account ("to secure your spot", "to activate your
// account", "to finalize your start date"), "confirm your ..." or "confirm the position", and a confirm sent to the
// employer ("confirm the wire transfer to our onboarding team"). "Confirm the wire transfer details with the treasury
// team" and "help customers confirm the balance on their gift card" are the job.
const MONEY_SCAM_CUE = new RegExp(String.raw`\b(accept(ed|s)?|only|due(?!\s+diligence)|fees?|deposits?|card numbers?|kits?)\b|\b((the|card|redemption|activation|pin|claim)\s+codes|(card|redemption|activation|pin|claim)\s+code|codes?\s+(on|from)\s+the)\b|\b(reserve|secure)\s+(your|a|the)\b|\b(?:activate|finalize|unlock)\s+your\b|\bconfirm\s+(?:your\b|(?:a|the)\s+(?:spot|place|seat|position|offer|role|start)\b|(?:a|the)\s+(?:${MONEY_FORMS})\s+to\s+(?:us|me|our)\b)`, 'i');
// A sentence that opens with a pay, send or buy verb is the ask unless the verb's object is the job's own ("Pay vendor
// invoices by wire transfer", "Load gift cards for customers") or every money form only modifies a work document: a
// money form followed by a document word or any other plural noun ("Send wire transfer confirmations to clients",
// "Send wire transfer notifications to the controller"), except its own codes, numbers, pins, photos, funds or
// payments. "Your" keeps the money the seeker's ("send your wire transfer confirmation").
const MONEY_START = /^(please\s+)?(pay|send|buy|purchase|wire|deposit|load|get|reply|email|text)\b/i;
const SERVE_OBJECT = /^\s*(?:[\w-]+\s+){0,3}?(?:for|to)\s+(?:(?:our|the|each)\s+)?(?:customers?|clients?|guests?|patrons?|shoppers?)\b/i;
const MONEY_DOCUMENT = new RegExp(String.raw`(?<!\byour\s)(?:${MONEY_FORMS.replace(/\\b/g, '')})s?\s+(?:(?:confirmation|order|report|request|instruction|record|log|volume|reconciliation|detail)\b|data\b|liabilit\w*|sales\b|(?!(?:codes|numbers|pins|photos|pictures|images|screenshots|funds|payments)\b)[a-z]{3,}s\b)`, 'gi');
const moneyStart = (c) => {
  const m = MONEY_START.exec(c);
  if (!m) return false;
  const after = c.slice(m[0].length, m[0].length + VERB_WINDOW);
  return !WORK_OBJECT.test(after) && !SERVE_OBJECT.test(after) && MONEY_ANY.test(c.replace(MONEY_DOCUMENT, ' '));
};
// "Must", "need to", "required" and "mandatory" mark it a scam only when they govern paying with it ("you must pay by
// wire transfer", "you must wire transfer $300", "payment by wire transfer is required", "gift card payment is
// mandatory"): "must be able to process a cashier's check" names the job.
const MONEY_OBLIGED = new RegExp(String.raw`\b(must|need to|have to|required to|requires? you to|expected to|ask(?:s|ed)? you to)\s+(?:\w+\s+){0,3}?(pay|send|buy|purchase|wire|deposit|load|mail|provide|submit)\b[^.;]{0,40}(?:${MONEY_FORMS})|\b(?:must|need to|have to|required to)\s+(?:(?:first|then|also)\s+)?wire\s+transfer\b|(?:${MONEY_FORMS})[^.;]{0,30}\b(is|are)\s+(?:required|mandatory|needed)\b|\brequired\s+(?:via|by|through|in|with)\s+(?:an?\s+)?(?:${MONEY_FORMS})`, 'i');
// The fake-check and gift-card asks: "confirm that you received the wire transfer", "send the balance to our vendor",
// "return the rest back". "Confirm receipt of the incoming wire transfer" is an accounts-receivable or treasury duty,
// so it counts only with a send-back cue beside it. Confirming transfer details or requests and sending a balance sheet, a balance report or "the remainder of the cash drawer to the vault" are finance and teller
// duties: the balance counts only as the money itself, sent back or to us, our people or a vendor.
const LEFT_OVER = String.raw`(?:the\s+)?(?:balance|rest|difference|remainder)(?:\s+of\s+(?:the\s+)?(?:funds|money|payment|check))?`;
const MONEY_SPEND_CUE = new RegExp(String.raw`\bconfirm\s+(?:that\s+)?you\s+(?:have\s+)?(?:received|deposited)\b|\b(?:send|return|forward|wire)\s+back\s+${LEFT_OVER}\b(?!\s+(?:sheets?|reports?|of)\b)|\b(?:send|return|forward|wire)\s+${LEFT_OVER}(?:\s+back\b|\s+to\s+(?:us|me|our|the\s+(?:\w+\s+)?(?:vendor|supplier|sender)s?)\b)`, 'i');
// Buying gift cards is the gift-card scam's ask ("buy $500 in gift cards", "after purchasing the gift cards"), unless
// customers buy them ("help customers purchase gift cards") or the team buys through procurement.
const BUY_CARDS = /\b(?:buy|buying|bought|purchas(?:e|es|ed|ing))\s+(?:[\w$,.-]+\s+){0,3}?gift\s+cards?\b/gi;
const BUYER_NOT_SEEKER = /\b(?:customers?|clients?|guests?|shoppers?|patrons?|visitors?)\b[^.;]{0,25}$/i;
const buysCards = (c) => !PURCHASING_CUE.test(c) && [...c.matchAll(BUY_CARDS)].some((m) => !BUYER_NOT_SEEKER.test(c.slice(Math.max(0, m.index - 30), m.index)));
// Scratching a card, or sending, texting or reporting its codes, numbers or photos, hands the money over: "scratch off
// the back of each gift card", "text photos of them to me", "report the numbers to your supervisor".
const CARD_HANDOVER = /\bscratch(?:es|ed|ing)?[\s-]+off\b|\b(?:send|sent|sending|text|texting|texted|email|emailed|e-mail|report|reporting|share|forward|submit|read)\s+(?:(?:us|me|them|him|her)\s+)?(?:(?:the|a|all|clear|those|these|their)\s+)?(?:photos?|pictures?|screenshots?|images?|numbers|pins?|codes)\b/i;
// Paying with it for the seeker's own item ("gift cards will be used to pay for your training materials"); a perk paid
// for the seeker's lunch or commute is no item a scam sells.
const PAY_FOR_YOUR = /\bpay(?:s|ing)?\s+for\s+(?:your|their)\b/gi;
const paysOwnItem = (c) => [...c.matchAll(PAY_FOR_YOUR)].some((m) => ITEM_ASK.test(c.slice(m.index + m[0].length, m.index + m[0].length + VERB_WINDOW)));
const moneyScam = (c) => MONEY_ANY.test(c) && (MONEY_SCAM_CUE.test(c) || moneyStart(c) || MONEY_OBLIGED.test(c) || MONEY_SPEND_CUE.test(c) || buysCards(c) || CARD_HANDOVER.test(c) || paysOwnItem(c));
// The fake-check scam: the employer sends a check, the student deposits it and buys from "our vendor", buys something in
// the same or the next sentence, or sends the rest back. A check alone (a stipend check, a paycheck) is not the scam, and
// "check-in" or "check-up" is not a check.
const CHECK = '(check|cheque)(?![-\\w])';
// "Mail you a cashier's check", "send you a certified check" are the same sent check.
const CHECK_KIND = "(?:(?:cashier(?:'|\u2019)?s?|certified|personal|bank)\\s+)?";
const CHECK_SENT = new RegExp(`\\b(send|mail|give|issue)\\s+you\\s+a\\s+${CHECK_KIND}${CHECK}|\\b(receive|get)\\s+a\\s+${CHECK_KIND}${CHECK}|\\ba\\s+${CHECK_KIND}${CHECK}\\s+will\\s+be\\s+(mailed|sent|issued|given)\\s+to\\s+you|\\b(deposit|cash)\\s+(it|the\\s+${CHECK})`, 'i');
// A place the employer names: "our partner store", "our shop", "the store we name".
const EMPLOYER_PLACE = /\b(partner|our)\s+(store|shop)s?\b|\bthe (store|shop) we\b/i;
const VENDOR_NAMED = new RegExp(`\\b(our|approved|designated|preferred|the|a)\\s+(\\w+\\s+)?(vendor|supplier)s?\\b|\\bthe (employer|company|firm|team)'s\\s+(\\w+\\s+)?(vendor|supplier)s?\\b`, 'i');
const CHECK_SPEND = new RegExp(`${VENDOR_NAMED.source}|\\b(send|return|wire|forward|transfer|pay)\\b[^.]{0,30}\\b(balance|rest|difference|excess|remaining|leftover)\\b`, 'i');
const SPEND_VERB = /\b(buy|purchase)\b/i;
// Buying parts, components, reagents or consumables from approved suppliers is engineering and lab procurement: "order
// and buy components from approved suppliers for the prototype build". A laptop, equipment, kit, fee or amount, or the
// seeker's own setup, keeps the vendor ask a scam.
const PROCURED = /^[^.;]{0,40}?\b(?:components?|parts|reagents?|consumables|chemicals|samples|ingredients)\b/i;
// Sending leftover money back is the fake-check scam's ask, so it keeps a supplier purchase a scam: "buy components from
// our approved supplier, then send the remaining balance back to the office". The thing sent must be money: returning
// leftover reagents or the remaining parts to the stockroom is lab practice, "the unused amount of each sample" is
// stock, and "the department will pay the difference" is the employer paying. Paying a balance, or sending the rest,
// back or to us or our people is the ask again ("pay the leftover balance back to our accountant", "send the rest to our
// office manager").
const LEFT_MONEY = String.raw`(?:(?:remaining|leftover|excess|unused)\s+)?(?:balance|funds|money|amount|cash|difference)\b(?!\s+of\s+(?!(?:the\s+)?(?:money|funds|cash|checks?|cheques?|payments?)\b))`;
const TO_US = String.raw`[^.]{0,20}?\b(?:back|to\s+(?:us|me|our))\b`;
const SEND_BACK = new RegExp(String.raw`\b(?:send|return|wire|forward|transfer)\b[^.]{0,30}?\b${LEFT_MONEY}|\b(?:send|return|wire|forward|transfer)\b[^.]{0,30}?\b(?:rest|remainder)\b(?=${TO_US})|\bpay\b[^.]{0,30}?\b(?:${LEFT_MONEY}|rest\b|remainder\b)(?=${TO_US})`, 'i');
const procurement = (after, sendsBack) => PROCURED.test(after) && !SCAM_ITEM.test(after) && !FEE_OR_AMOUNT.test(after) && !STUDENT_USE.test(after) && !sendsBack;
// A fee the seeker pays to a public body or testing service for a license or exam ("the state board intern license
// fee", "the state certification exam fee ... to the testing vendor"), or a screening the employer reimburses ("pay for
// their own drug screening, which is reimbursed on the first paycheck"), is a real job's cost. Not when the money goes
// to us or our office, by a gift card or wire, holds a place, or pays for training, a kit, equipment or a deposit.
const PUBLIC_FEE = /\b(?:state|board|licensing|licensure)\b[^.;]{0,30}\b(?:license|licence|licensure|licensing|certification|registration|exam|examination)\b|\b(?:license|licence|certification|exam|examination)\b[^.;]{0,40}\b(?:to|with)\s+the\s+(?:state\b|board\b|testing\s+(?:vendor|center|centre|service))/i;
const SCREENING_REIMBURSED = /\b(?:drug\s+(?:screen\w*|test\w*)|physical\s+exam\w*|tb\s+tests?|immuni[sz]ations?|vaccinations?|fingerprint\w*)\b[^.;]{0,60}\breimburs/i;
// The same fee paid to a person ("to the hiring manager") or through a person-to-person app or crypto (Venmo, CashApp,
// Bitcoin) is the scam's ask, whatever license it names. A money order or PayPal is how many state boards take a fee
// ("by money order payable to the Board of Nursing", "the board accepts PayPal"), so those count only with an email
// address as the payee (PayPal to a personal mail address); a person payee is caught above either way. A company or an
// address named as the payee right after the channel ("via PayPal to Acme Talent Partners", "by money order to
// Brightpath Staffing LLC", "to payments at acme-hr dot com"), and PayPal Friends and Family, are no board either; the
// state, a board, a testing service or a public department is.
const NOT_PUBLIC = /\b(?:us|our|we|training|kits?|equipment|starter|onboarding|deposits?)\b|\bto\s+(?:secure|confirm|reserve|hold)\b|\bto\s+(?:the|a|an|your)\s+(?:[\w-]+\s+)?(?:hiring\s+manager|recruiter|coordinator|director|supervisor|manager|hr|representative|agent|mentor|trainer)s?\b|\b(?:zelle|venmo|cash\s?app|bitcoin|btc|crypto\w*|usdt|western\s+union|moneygram)\b/i;
const BOARD_CHANNEL = /\b(?:paypal|money\s+orders?)\b/i;
const EMAIL_PAYEE = /\S@[a-z0-9-]+\.[a-z]/i;
const CHANNEL_AT = /\b(?:paypal|money\s+orders?)\b/gi;
// Case-sensitive: a capitalized name, "<name> at <domain>" or an address after "to" is the payee.
const PRIVATE_PAYEE = /^[^.;]{0,30}?\bto\s+(?!(?:the\s+)?(?:[Ss]tate|[Bb]oard|[Tt]esting|[Dd]epartment|[Dd]ivision|[Cc]ommonwealth|[Ss]ecretary|[Oo]ffice\s+of)\b)(?:the\s+)?(?:[A-Z]|[\w.-]+\s+at\s|[\w.%+-]+@)/;
const FRIENDS_FAMILY = /\bfriends\s+(?:and|&)\s+family\b/i;
const privateChannel = (chunk) =>
  BOARD_CHANNEL.test(chunk) && (EMAIL_PAYEE.test(chunk) || FRIENDS_FAMILY.test(chunk) || [...chunk.matchAll(CHANNEL_AT)].some((m) => PRIVATE_PAYEE.test(chunk.slice(m.index + m[0].length))));
const realJobCost = (chunk) =>
  (PUBLIC_FEE.test(chunk) || SCREENING_REIMBURSED.test(chunk)) && !NOT_PUBLIC.test(chunk) && !privateChannel(chunk) && !MONEY_ANY.test(chunk);
const VENDOR = /\b(vendors?|suppliers?)\b/i;
// Employer funding in the sentence ("with your $1,000 stipend", "a budget to buy books", "the team covers the cost")
// means the student spends the employer's money, not their own. It does not hold when the same sentence also says their
// own money, obliges the student, names a start-date deadline, names a vendor, or asks for a fee, deposit or kit: "an
// equipment stipend" is the usual wording of the fake-equipment scam.
const EMPLOYER_FUNDED = /\b(stipends?|allowances?|budgets?|we (cover|provide|pay for)|covers? the cost|covered by (us|the company|the employer)|(company|employer)-(provided|paid|funded)|provided by (us|the company|the employer))\b/i;
const OWN_MONEY = /\b(your own (money|funds|card)|out of pocket|upfront|up front)\b/i;
const OBLIGATION = /\b(must|requires? you to|required to|need to|have to)\b/i;
const FEE_OBJECT = /\b(fees?|deposits?|kits?)\b/i;
const employerFunded = (chunk) =>
  EMPLOYER_FUNDED.test(chunk) && ![OWN_MONEY, OBLIGATION, STUDENT_COST, VENDOR, FEE_OBJECT].some((re) => re.test(chunk));

// "signalapp" stands for Signal the messenger after signalApp() has told it apart from the word signal.
const CHAT_APPS = 'telegram|whatsapp|wickr|google hangouts|wechat|signalapp';
const CHAT_EXCLUSIVE = new RegExp(`\\b(only|exclusively|solely)\\b[^.]{0,30}\\b(${CHAT_APPS})\\b|\\b(${CHAT_APPS})\\b[^.]{0,15}\\b(only|exclusively)\\b`, 'i');
const CHAT_CONTACT = new RegExp(`\\b(contact|message|text|reach|interview)\\b[^.]{0,40}\\b(on|via|through|using)\\s+(${CHAT_APPS})\\b`, 'i');
// Signal is also a common word ("RF signal processing", "mixed-signal"), so it counts as the messenger only as "Signal
// app" or "Signal messenger", as a capitalized Signal after a contact verb ("text us on Signal"), or as a capitalized
// Signal next to a handle or phone number. A capitalized word after it ("Signal Processing Slack") makes it a name.
const SIGNAL_NAMED = /\bsignal(?=\s+(app|messenger)\b)/gi;
const SIGNAL_CONTACT = /(\b(?:contact|message|text|reach|interview|chat|talk)\w*\b[^.]{0,40}?\b(?:on|via|through|using|over)\s+(?:the\s+)?)Signal\b/gi;
const SIGNAL_HANDLE = /\bSignal\b(?=[^.]{0,20}(@[\w.]+|\+?\d[\d\s().-]{6,}\d))/g;
const signalApp = (text) =>
  String(text ?? '')
    .replace(SIGNAL_NAMED, 'signalapp')
    .replace(SIGNAL_CONTACT, (m, lead, at, all) => (m.slice(lead.length) === 'Signal' && !/^\s+[A-Z]/.test(all.slice(at + m.length)) ? `${lead}signalapp` : m))
    .replace(SIGNAL_HANDLE, 'signalapp');
const OTHER_CHANNEL = /\b(apply (on|through|via|at|online)|careers? (site|page|portal)|application portal|our (site|website|portal)|e-?mail|phone|call us)\b|@[a-z0-9-]+\.[a-z]{2,}/i;

const FREE_MAIL = /\b[A-Z0-9._%+-]+@(gmail|yahoo|outlook|hotmail|aol|proton(mail)?|icloud)\.[a-z.]+\b/i;
const EMAIL = /\b[A-Z0-9._%+-]+@([A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,})\b/gi;
const SHARED_HOSTS = /(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|workday\.com|smartrecruiters\.com|icims\.com|jobvite\.com)$/i;
// Suffixes stripped before the organization label is read: RFC 2606's reserved example domains act as a suffix, so
// fixtures written as <org>.example.com compare like <org>.com.
const SUFFIX = /\.(example\.(com|org|net|edu)|(com?|ac|org|net|edu|gov)\.[a-z]{2}|[a-z]{2,})$/i;
// An email in one of these sentences is an HR side channel, not the application contact.
const SIDE_CHANNEL = /\b(accommodations?|disabilit(y|ies)|eeo|equal (employment )?opportunity|benefits|privacy|accessib\w*|reasonable adjustments?)\b/i;

export const REPOST_MAX = 3;
export const AGE_DAYS_MAX = 60;

const compact = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const chunks = (text) => String(text ?? '').split(/(?<=[.!?])\s+|\n+/);

// True when a sentence asks the student, not the employer, to pay, buy or send money. Each verb reads VERB_WINDOW
// characters after it and the sentence-wide cues are read once.
function studentPays(chunk) {
  if (employerFunded(chunk) || realJobCost(chunk)) return false;
  if (passivePay(chunk) && !TRAVEL_OBJECT.test(chunk)) return true;
  const benefitClaim = STUDENT_PICKS.test(chunk) && ![OBLIGATION, VENDOR, FEE_OBJECT, STUDENT_COST].some((re) => re.test(chunk));
  const studentCost = STUDENT_COST.test(chunk);
  const vendorNamed = VENDOR_NAMED.test(chunk);
  const sendsBack = SEND_BACK.test(chunk);
  for (const m of chunk.matchAll(PAY_VERB)) {
    const rest = chunk.slice(m.index, m.index + VERB_WINDOW);
    if (NOT_A_PAYMENT.test(rest)) continue;
    const before = chunk.slice(Math.max(0, m.index - 40), m.index);
    // "No fee or deposit is required": a negated deposit is the noun, not the verb. Other verbs keep their negation
    // ("applicants who do not pay the fee will be removed" is still the ask).
    if (EMPLOYER_PAYS.test(before) || (/^deposit/i.test(m[0]) && NEGATED_PAY.test(before))) continue;
    const money = /^(send|wire)/i.test(m[0]) ? sendsMoney(rest, before) : true;
    if (!money || TRAVEL_OBJECT.test(rest)) continue;
    const imperative = m.index === 0 || (IMPERATIVE_START.test(chunk) && AND_THEN.test(before) && !joinedWork(rest, chunk));
    if (imperative && IMPERATIVE_FEE.test(rest) && !teamPurchase(rest)) return true;
    if ((STUDENT_OBLIGED.test(before) && studentObject(rest.slice(m[0].length))) || studentCost || (!benefitClaim && REIMBURSE_AFTER.test(rest) && SOLD_OBJECT.test(rest))) return true;
    // "after you purchase the laptop from our approved vendor", "from our approved vendor you will purchase": buying
    // from the employer's vendor is the scam's ask.
    if (SPEND_VERB.test(m[0]) && vendorNamed && !procurement(rest.slice(m[0].length), sendsBack)) return true;
  }
  return false;
}

// A sentence that spends a sent check: vendor or send-back wording, or a buy verb once the check is deposited, cashed
// or cleared, or from a place the employer names. A bare buy next to a bonus or stipend check is a benefit.
const DEPOSITED = /\b(deposit|cash)\s+(it|the\s+(check|cheque))\b|\b(after|once|when)\s+(it|the\s+(check|cheque))\s+clears\b/i;
const USE_TO_BUY = /\buse\s+(it|the\s+(check|cheque)|the\s+funds)\s+to\s+(buy|purchase)\b/i;
const BENEFIT_CHECK = /\b(bonus|stipends?|allowances?|tuition|relocation|reimburs\w*|budgets?|semester|paycheck|final pay)\b|\$\s?\d/i;
const BUY_FROM_US = /\b(from|through|via|at|on)\s+(the\s+)?(link|site|store|website|portal|shop)\b[^.]{0,20}\b(we|our)\b|\bwe\s+(send|name|assign|choose|pick)\b/i;
const spendsCheck = (s, deposited, benefit) =>
  CHECK_SPEND.test(s) || (SPEND_VERB.test(s) && (deposited || BUY_FROM_US.test(s) || VENDOR.test(s) || (!benefit && EMPLOYER_PLACE.test(s))));
const fakeCheck = (list, i) => {
  if (!CHECK_SENT.test(list[i])) return false;
  const pair = [list[i], list[i + 1]].filter((s) => s !== undefined);
  const benefit = pair.some((s) => BENEFIT_CHECK.test(s));
  const deposited = pair.some((s) => DEPOSITED.test(s) || (!benefit && USE_TO_BUY.test(s)));
  return pair.some((s) => spendsCheck(s, deposited, benefit));
};
const paymentAsked = (text) => {
  const list = chunks(text);
  return list.some((c, i) => moneyScam(c) || studentPays(c) || fakeCheck(list, i));
};

// Chat-app contact counts only when the posting says it is the only channel, or names no other way to apply or reach it.
function chatOnly(raw) {
  const text = signalApp(raw);
  return CHAT_EXCLUSIVE.test(text) || (CHAT_CONTACT.test(text) && !OTHER_CHANNEL.test(text.replace(CHAT_CONTACT, '')));
}

// Company words' initials ("Example University Hospital" -> euh), for employers whose domain is an abbreviation.
const initials = (company) => String(company ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !/^(of|the|and|inc|llc|co|corp)$/.test(w)).map((w) => w[0]).join('');

// Two initials are too loose as a prefix ("Capital One" -> co would pass corp-hiring.net), so two must match the whole
// label; three or more may start it.
const initialsMatch = (label, abbr) => (abbr.length >= 3 && label.startsWith(abbr)) || (abbr.length === 2 && label === abbr);

// An application email on a domain that shares nothing with the company name (and is not an ATS host) suggests an
// impersonator. Unknown companies and HR side-channel sentences are skipped: there is nothing to compare or it is no lead.
function domainMismatch(text, company) {
  if (!String(company ?? '').trim() || /^unknown$/i.test(String(company).trim())) return false;
  const name = compact(company).replace(/(inc|llc|corp|corporation|company|co|group)$/, '');
  if (name.length < 3) return false;
  const abbr = initials(company);
  for (const chunk of chunks(text)) {
    if (SIDE_CHANNEL.test(chunk)) continue;
    for (const m of chunk.matchAll(EMAIL)) {
      const domain = m[1].toLowerCase();
      if (FREE_MAIL.test(m[0]) || SHARED_HOSTS.test(domain)) continue;
      const label = compact(domain.replace(SUFFIX, '').split('.').pop());
      if (label.includes(name.slice(0, 6)) || (label.length >= 3 && name.startsWith(label)) || initialsMatch(label, abbr)) continue;
      return true;
    }
  }
  return false;
}

// Rule names for one posting: scam-* rules fail the row, ghost-* fail it as a stale repost. repostCount and ageDays come
// from fresh-scan's seen file through the row's reposts= and posted= notes, else 0.
export function riskRules({ text, company, repostCount = 0, ageDays = 0 }) {
  const out = [];
  if (paymentAsked(text)) out.push('scam-payment');
  if (chatOnly(text)) out.push('scam-chat-only');
  const personal = FREE_MAIL.test(text ?? '');
  if (domainMismatch(text, company)) out.push('scam-domain');
  // A recruiter on a free mail address is common at small employers, so it counts only next to another scam signal.
  if (personal && out.length) out.push('scam-personal-email');
  if (repostCount > REPOST_MAX && ageDays > AGE_DAYS_MAX) out.push('ghost-stale-repost');
  return out;
}

// A contact domain that does not spell the company name is common at real employers (lmco.com for Lockheed Martin,
// ngc.com for Northrop Grumman, a background-check vendor's address), so alone it leaves the posting to the model. An
// off-brand domain next to a free mail address (scam-personal-email) is two signals and still fails the posting.
export const WEAK_RULES = Object.freeze(['scam-domain']);
export const isRisky = (rules) => rules.some((r) => !WEAK_RULES.includes(r));
export const riskReason = (rules) => `rule scam: ${rules.join(', ')}`;
// A FAIL reason that named only weak rules, written before they stopped failing a posting alone; the fail audit
// re-checks those rows instead of leaving them dropped.
export const WEAK_ONLY_REASON = new RegExp(`^rule scam: (?:${WEAK_RULES.join('|')})(?:, (?:${WEAK_RULES.join('|')}))*$`, 'i');

// The scam and ghost hits split by how sure they are: clear is a failing hit whose posting explicitly asks the applicant
// to pay a fee, send money or buy equipment (shared explicitPaymentAsk), and fails the posting with no model call; every
// other failing hit (a payment reading of ordinary wording, a chat-only contact, a free mail address, a stale repost)
// is one of hits ([{ rule, reason, clear: false }]) and goes to the model as a hint. Weak-only hits give neither.
export function riskSplit(rules, text) {
  if (!isRisky(rules)) return { clear: false, hits: [] };
  if (rules.includes('scam-payment') && explicitPaymentAsk(text)) return { clear: true, hits: [] };
  return { clear: false, hits: rules.filter((r) => !WEAK_RULES.includes(r)).map((rule) => ({ rule, reason: freeRuleNote(rule), clear: false })) };
}

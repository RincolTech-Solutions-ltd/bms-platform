# ADR-179: The credit collector: reminders written by our code, sent from the owner's phone, only with the buyer's yes

## Status

Accepted (issue #1151, the lead's "beyond AppSheet" set of 16 Dec 2026). First slice: the list of who to chase, the buyer's yes
or stop, the reminder written from the records and sent from the owner's own phone, at most one in three days, and promises
to pay marked kept or broken. Builds on ADR-033 (credit buyers and their accounts), the Call, Text and WhatsApp buttons of
#817, ADR-037 and ADR-096 (the app's AI never calls Claude, and only through the assistant's gate) and ADR-169 (a report page
is only a report). The later slice (the evening report's promise lines and the reminder on the promise day, an optional
Luganda reminder, the lending side named in the issue comment) is issue #1183.

## Context

A shop sells on credit to people it knows. The owner's old app had a list of who owes and Call, Text and WhatsApp buttons
(#817); what it lacked, and what the owner asked for, is the order to chase in, the words to send, and a record of "I'll pay
Friday" that says afterwards whether the buyer did. The issue asks for a short polite reminder in plain words that uses only
the buyer's real balance and last purchase, edited by the owner before sending through the existing buttons, a promise to pay
with a day and an amount, kept or broken, and the same for lenders (the issue comment: borrowers by days in arrears, reminders
before and after the due date, guarantors named only when the lender chooses).

Collecting a debt touches a person who is not our user. The rules that the industry and regulators converge on, as we read
them:

- **Consent and a way out.** WhatsApp's business messaging policy asks for an opt-in before a business messages a person and
  honours an opt-out. Uganda's Data Protection and Privacy Act 2019 lets a person object to the use of their data and bars
  messages to one who asked for none. The United States' Regulation F (the debt collection rule under the FDCPA) asks every
  electronic message to carry a plain way to opt out.
- **Not too often, not at night.** Regulation F presumes harassment above seven calls in seven days and treats messages before
  08:00 or after 21:00 as inconvenient. The United Kingdom's consumer credit rules (CONC 7) ask that contact is not excessive
  and that the tone is not threatening.
- **Plain, polite and true.** No threat, no blame, no figure that is not in the books.

World-class apps that do this, from their public help pages: **Square Invoices** sends reminders on a schedule the seller sets
(before, on and after the due date), with the seller's own message, and the invoice's real amount. **Zoho Invoice** sends
automatic and manual payment reminders from templates whose placeholders are filled from the invoice (customer name, balance
due, due date), and a reminder can be stopped for a customer. **Khatabook**, the closest to our shops (a ledger app for small
shops in India), has a one-tap "Remind" that sends the customer's balance on WhatsApp or SMS from the shop's side, in the
shop's language, and lets the shop schedule reminders. None of them lets a model write the amount, and all of them put the
seller's name on the message.

An AI-written reminder (the issue's first idea) could read more naturally, but it would send buyers' names and balances to a
provider and could change a figure or the tone. Our code can write a short, correct, polite reminder from the records.

## Decision

1. **Our code writes the reminder; no model does** (`CollectorRules.draft`). Plain English, short: "Hello {name}, this is
   {business}. Your balance with us is UGX 150,000, from your last purchase on 3 Dec 2026. Please pay when you can, or reply with
   a day that suits you. Thank you. Reply STOP if you would rather not get these reminders." It adds "It was due on {day}" when
   a sale is past its due date, thanks the buyer for a live promise ("Thank you for saying you will pay UGX 50,000 on Fri 18 Dec
   2026") and, after a broken one, asks for a new day without blame. Every figure is read from the books: the balance and the
   oldest due date over the caller's branches, the last credit purchase, the live promise. The owner may change the words
   before sending; the app keeps no copy of them. The last line, how to stop, is not part of the words the owner edits: the
   page shows it fixed under the box and always adds it to what is sent, even when the owner retyped or cleared the rest, and
   an empty reminder is refused. A model is not used, so ADR-037's gate and ADR-096's provider chain are not
   touched; if a later slice offers a model-written variant, it goes through that gate and is checked against these figures.
2. **A reminder needs the buyer's yes, for the number on their record.** The owner records the yes and how it was given (in
   person, on the phone, in writing), or the buyer's stop (`PUT /retail/credit-collector/{id}/consent`). One row per buyer in
   `retail_reminder_consents`, changed in place and audited without the number; the yes keeps a SHA-256 hash of the
   number's digits (`0700 000 031`, `+256 700 000 031` and `256700000031` are one number), so a changed number shows
   `number_changed` and needs a new yes, and the number is not copied out of the buyer's record. The hash is pseudonymous,
   not anonymous: a Uganda mobile number has few enough digits to be guessed from it, so the row is treated as personal data
   and deleted with the business, as the buyer's record is cleared. A stop holds until a new yes, and may be recorded for a
   buyer who was never asked. No number, no yes.
3. **At most one reminder to a buyer in three calendar days, and only from 08:00 to 20:00 of the business's day.** Calendar
   days, not 72 hours: a reminder sent on Monday evening lets the next one go on Thursday from 08:00. Stricter than
   Regulation F's seven in seven and its 21:00, since our buyers are neighbours and the owner sends by hand. Checked by the
   server under a per-buyer lock when the owner records a send, and shown on the list as the first day the next one may go.
4. **The platform sends nothing.** The owner's own phone sends, through WhatsApp (`wa.me/{number}?text=`) or the phone's texts
   (`sms:+{number}?body=`), the #817 buttons with the reminder typed in: the message is in the owner's voice and from the number
   the buyer knows. Pressing send in the app records the reminder (`retail_credit_reminders`, append-only: who, when, channel,
   the balance named; no text and no number) first, and the phone's app opens only once the server has said yes: a refusal
   (reminded meanwhile from another phone, a stop recorded elsewhere, 20:00 passed while the box was open) sends nothing. For
   WhatsApp a blank tab is opened in the tap, which a phone allows, and pointed at WhatsApp after the answer, or closed on a
   refusal. Our business line's sender (ADR-170) is
   not used for buyers.
5. **A promise to pay is a day and an amount**, today to 60 days ahead, more than zero and at most what is owed
   (`retail_credit_promises`, with the business day it was made, `made_on`, and the buyer's credit sales still owing then,
   `owed_sale_ids`). Kept or broken is worked out when read, never
   stored: kept once the payments on the buyer's completed credit sales only (a cash or mobile money purchase pays nothing
   toward a debt), and only on the sales owed when the promise was made or a sale that replaced one by Edit a sale (followed
   through `replaces_sale_id`; a down payment on a new credit sale is not money toward the old debt, and no sale's own time
   stamp is compared, since a replacement sale is stamped at the edit; a credit sale with a payment cannot be edited, so no
   earlier payment is carried into a replacement), recorded after the promise and dated from its `made_on` to its day, reach its amount (opening balance
   payments, reversed payments on account and payments dated before the promise, as an edited sale keeps, never count); otherwise waiting before its day, due today on it, and broken after it. One
   live promise per buyer (a unique partial index); a new one replaces it and the owner may cancel it; a closed one is never
   deleted.
6. **Who first: the amount owed times the days since the oldest unpaid credit sale** (at least one day), then the larger amount,
   then the name. A large old debt comes before a large new one and before a small old one; days from the sale date, not the
   due date, because most credit sales in our shops carry no due date (credit control's ageing, by due date, is unchanged).
7. **The owner's tool.** Every route is `retail.credit.manage` (the administrator's), read over the branches that permission
   covers; no new permission. Buyers typed in by name have no record, so no number and no consent: they stay on credit control
   and are not listed here. Page: Collect credit (`/staff/retail/credit-collector`), the list alone (ADR-169), no menu row, a link
   row at the foot of Credit control and a feature search action; a row opens the buyer's yes or stop, the reminder and the
   promise.

## Consequences

**Better:** the owner sees who to chase first and has the words ready, with the real balance, in one tap from their own
WhatsApp; no buyer gets a reminder without a recorded yes, more than one in three days, at night, or after saying stop; promises
are kept track of without anyone ticking them; nothing about a buyer leaves our servers.

**Worse:** the app cannot know that the owner pressed send in WhatsApp, only that they opened it with the reminder; a reminder
recorded and not sent still counts toward the three days (the safe side). A buyer who replies STOP reaches the owner, who
records it; the app cannot read the reply. English only in this slice.

**Watch for:** owners asking for a Luganda reminder (issue #1183 has it, written and checked by a Luganda speaker, never
machine-translated); a business whose buyers share one phone (one yes per buyer record, the hash is per record); the evening
report's promise lines (issue #1183), which must read the same rule as this list; and the lending side, which must keep
guarantors out of every reminder unless the lender turns them on.

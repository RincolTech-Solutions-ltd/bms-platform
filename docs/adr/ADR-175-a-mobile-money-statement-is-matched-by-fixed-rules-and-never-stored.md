# ADR-175: A mobile money statement is matched by fixed rules and never stored

## Status

Accepted (issue #1147, the lead's list of 16 Dec 2026, after the owner asked for the mobile money line in #987; the comment of
17 Dec 2026 adds lenders). First slice: pasted text, deterministic reading, a read that stores nothing. Builds on ADR-022 (the
cash book is derived from the records), ADR-044 decision 7 (Edit this sale), ADR-055 (the cash book is the till's), ADR-030 (the
lending insights read model) and ADR-172 (the cash book says why a day looks wrong).

## Context

A shop takes mobile money all day on one MTN MoMo or Airtel Money line. When a seller saves a mobile money sale as cash, the
drawer is short at banking and the owner cannot see why without going through the phone's messages by hand. A lender has the
same problem with repayments and savings deposits paid by mobile money. The networks give no interface we can use; what the
owner has is the statement the account exports (CSV or PDF) and the SMS of each payment. Their exact layouts are not documented
to us and change. Reading them with an AI model would cope with odd layouts but could invent an amount, a name or a date, and
a statement holds the names and numbers of the business's customers.

## Decision

1. **One reader and one matcher in the kernel**, `kernel.MobileMoneyStatement` and `kernel.MobileMoneyMatch`, pure code with no
   network, clock or database, used by retail and lending alike. The kernel is the only module both verticals may use, and the
   reading has nothing of either vertical in it.
2. **Reading is by fixed rules only.** A CSV is recognised by its header (an amount and a date column under their usual names;
   the id, type, status, network, sender name, sender number and a separate time are read when present; a row's line is the
   physical line it starts on, counting the line breaks inside quoted cells). A CSV id comes only from a column the network
   fills (`Transaction ID`, `TID`, `Financial Transaction Id`, `Receipt No`), never from a reference or external id column,
   which holds what the payer typed, so two payments both marked "goods" are never one duplicate. In a file with a status
   column, a row whose status is blank or holds no completed word ("Successful", "Transaction Successful", "Completed successfully", any case), or holds a failed, pending,
   reversed or "not" word, which wins, is `not_completed`. A CSV row's network comes from a provider or network column,
   else from the header row (MTN's `Financial Transaction Id`), never from a name, a type or a description. Otherwise the text is SMS: a message per line when there is no
   blank line; with blank lines a message per block, except that a line opening a payment (a received or sent word with an
   amount and its currency) starts a new message inside a block that already holds one, so messages pasted one a line above a
   blank line stay apart. The words of the transaction are the message without the reason or message the sender typed
   (`Reason:`, `Message:`, `Note:` up to the next sentence or the next field name with its colon), so "Reason: sent for sugar"
   never hides a payment. The transaction phrase, the first sentence of those words holding an amount with its currency,
   decides the direction: a money-out word there (sent, withdrawn, paid to and the rest, but not "has sent you") makes the
   message `not_money_in` even when a later sentence says "received", and a money-out word in a later sentence ("Withdraw
   charges apply") never hides a payment. One whose transaction words say failed, unsuccessful, cancelled, declined, reversed
   or reversal is `not_completed`. An SMS's network is read from the transaction words without the sender's name (after
   "from", or before "has sent you"), so "Reason: airtel airtime" or a sender called "MOMO SHOP" never names the wrong network
   and drops a true repayment at the network check. One whose transaction phrase says received (or "sent you", or "credited
   with") gives the first amount with its currency, the sender after "from", the date and time (AM and PM honoured) and the transaction id,
   all from the transaction words; the id is read only from the field the network writes (`Financial Transaction Id:`,
   `Transaction Id:`, `TID:`, a value holding a digit), never from a bare "id" or "ref" and never from what the sender typed,
   so "Reason: id card" cannot make a real payment a duplicate. Any number of sentences may say money came in ("You have
   received UGX 5,000 ... Your account has been credited with UGX 5,000" is one payment). One where two such sentences give
   different amounts, senders or times, or whose typed text holds an amount with its currency, may hold two payments and is
   `unreadable`, never read as one. A full stop after a currency word with its amount next ("Shs. 5,000", "UGX. 5,000")
   or after a title ("from Mr. TEST BUYER") never ends a sentence, a typed text or the sender's name, so "Reason: Shs. 2,000"
   is a typed amount (`unreadable`) and the name keeps its title. A slash or hyphen date is day first. A repeated
   transaction id, or for a CSV row or an SMS without one the same amount, time of day and sender, is a `duplicate`. A line
   with a date only and no id is never a duplicate: without a time or an id, not even a regular customer's name tells two
   payments of one price apart, so when in doubt both are kept and the later one is flagged `possible_duplicate` for the
   person to check. In a CSV with separate debit and credit columns, a row with a blank credit cell and an amount in the
   debit cell is `not_money_in`; a CSV amount may carry UGX, USH, SHS or USHS before or after it. A description, details or narration cell, which the payer can fill, never decides a row's direction when the file has a type or a debit column; with neither, a positive row whose description holds a money-out word and no money-in word is `unreadable`, never guessed. Each line not read is listed with its reason (`not_money_in`, `not_completed`, `unreadable`,
   `no_date`, `future_date`, `duplicate`), never guessed and never silently dropped. There is no AI reading in this slice: an
   odd layout shows as unreadable lines. The routes are shared by every tenant, so no paste may hold a request for long: a
   message over 2,000 characters (a real SMS is under 500) is `unreadable` before any pattern runs, a CSV amount, status or
   name cell over 200 characters is not read, and every pattern scans in time linear in its text (possessive quantifiers, an
   amount starting only where its digits start, the payer's name before "has sent you" found by a plain scan back to the
   full stop, never a lazy pattern tried from every position).
3. **Matching is exact and deterministic.** A payment may pair with a record of exactly the same amount, whose day is the
   payment's (a shop) or within one day either side (a lender, whose repayment is often taken the next morning), and whose
   network agrees when both name one. The pairs are ranked by the sender's number equal to the record's (+4), a shared word of
   the name (+2), the same day (+1) and within 30 minutes (+1), then the nearer time, the statement line and the reference,
   and taken greedily, each payment and record once. The records are indexed by amount, so a payment is compared only with
   the records of its own amount, never with every record of two busy months. Mobile money records are matched first (`matched`); a payment left that
   pairs with a cash record whose number agrees, or whose time is within 15 minutes, as well as the amount and the day is
   `wrong_method`, shown as a maybe with what agreed (the amount and the day alone are not enough: a shop selling many items
   at one price would have every payment paired with an arbitrary cash sale, and the owner sent to change a genuine one; a
   shared word of the name is not enough either, since common names and words like "shop" repeat, so it only ranks); the rest is `unmatched`; mobile money records left are "not on the statement". A payment on a credit sale is its own
   record (its own id, with the sale's id to open), so two payments on one sale are never one.
4. **Retail: `POST /retail/momo-match`** in the cash book module, under `retail.cashbook.read` and the till (ADR-055). It reads
   the shop's completed cash and mobile money sales, the mobile money payments on credit sales not allocated from a payment
   on account, and the posted mobile money payments on account, through the sales port `CashSales.receivedBetween`. A payment on
   a credit sale needs no void or status filter: its table is append-only with no status, and a credit sale with payments
   cannot be voided (`sale_has_payments`); one made from a payment on account, which can be reversed, is left out and that
   payment is read while posted. An edited sale (ADR-044 decision 7) is read on the sale date it keeps, the day the buyer
   paid, and its voided original is not read, so a sale edited from cash to mobile money is matched when the check is run
   again; its money day only keeps a counted cash day unchanged in the cash book. Only a cash
   sale can be a wrong method, since Edit this sale corrects its way of paying, so no cash payment is read, and the service
   itself keeps only mobile money records and cash sales of what the port returns; the screen opens the sale for that one tap, or
   tells a till without the sale history to ask the owner.
5. **Lending: `POST /lending/momo-match`** in the insights read model, which already reads the loan and savings tables:
   repayments from the branches of `lending.loans.read` (the route's permission) and deposits from those of
   `lending.savings.read`, each list narrowed to the branches its own permission covers when a `branch_id` is named. A wrong
   method is corrected by the reversal (its maker-checker, ADR-026) and a new record, never by
   the match.
6. **Nothing is stored.** The statement, its names and numbers live only in the request; the answer is `no-store`, the
   sender's number leaves masked to its last four digits, and nothing is logged or audited. No migration and no permission.

## Consequences

**Better:**
- The owner sees in one screen which mobile money payments are in the books, which were saved as cash and which are missing,
  and goes to the sale in one tap.
- Every pairing can be explained (`reasons`) and the same paste always gives the same answer.
- Holding no statement means no new personal data to keep, erase or export.

**Worse:**
- A PDF statement must be exported or copied as text first; a layout the rules do not know shows as unreadable lines.
- The result is not kept, so it does not yet feed the cash book's Why? (ADR-172) or the evening close report (ADR-170); both
  would need a stored match, which is a later slice with its own retention decision.
- Float moves and the company and shop accounts of #987 are not matched: they are not recorded in BMS yet.
- Banking is not matched: a bank deposit or a mobile money line's sweep to the bank, which the issue's title names, is a
  later slice of #1147; only sales, credit payments, payments on account, repayments and deposits are matched here.
- A reversal that comes as its own SMS after the payment's SMS is skipped as `not_completed`, but the payment it takes back
  is still read from its own message; a person sees both lines and checks.

**Watch for:**
- The SMS layouts in the tests are fabricated: an incoming wording whose transaction phrase holds a money-out word the
  rules do not know as money in would be listed as money sent out. Add the phrase with a fabricated test line.
- Real statements whose columns or wording the rules miss: add the column name or the phrase to the reader with a fabricated
  test line, never a real one.
- Split payments are not matched: one payment covering two sales, or a repayment and a deposit together, pairs with no
  record of its exact amount, so it shows `unmatched` and each record shows "not on the statement". A person sees both
  and checks; matching a sum of records is a later slice.
- Two equal payments on one day with no number or name to tell them apart are paired by time and line order; the screen says
  what agreed, so a person can check.
- The AI fallback for odd layouts the issue asks for must stay grounded (every figure it returns found in the pasted text)
  before it is added.

# ADR-195: Where money is leaking: fixed rules first, plain words second, and Explain this for a period's profit

## Status

Accepted (2026-12-18, issue #1152), the AI half of decisions 3 and 5 ended by ADR-212 (issue #1375). Builds on ADR-037 (the AI assistant's gate, caps and call log), ADR-050 (a notice on a
lock screen carries a count, never a figure or a name), ADR-055 (what a seller who sees only their own figures may see),
ADR-170 (the evening report's WhatsApp relay and numbers) and ADR-186 (cheap AI only where fixed checks have done the work,
checked answers kept by hash); it supersedes none of them. No migration and no permission are added. The requirements are
FR-RET-136 (the leakage card and the weekly note), FR-RET-137 (Explain this) and FR-AIA-14 (the AI half of both). The
number 195 is still free on main after #1244, #1250, #1251, #1260, #1261, #1266 and #1284 (18 Dec 2026), and no open pull
request holds it.

The parts of decision 1 on a seller's margin, voids, returns and cash short days are ended by the amendment of 22 Dec 2026 at the end (issue
#1382).

Amended by ADR-210 (issue #1364): what fewer than five buyers owe is no longer sent.

## Context

An owner of several shops cannot read every void, discount, expense, count and credit sale. The patterns that cost money
are the ones nobody looks for: one category of expenses creeping up faster than sales, one seller's discounts or late voids,
the same item counted short again and again, cash short on the same person's days, credit given faster than it comes back,
items still sold at the old price after the cost rose. The records to see each of these are already in the app; what is
missing is a place that looks at all of them against the shop's own normal and says, in plain words with the figures, what
is worth a look.

The owner asked (16 and 18 Dec 2026) for this on Business evaluation, private to the owner and the people who see profit,
neutral in its words ("patterns, not accusations", "facts, never 'lazy'"), deterministic first, with the cheap AI only to put
the top findings in plain words, and an Explain this beside a period's profit (issue #1248) that says why profit moved
against the period before, including cash against profit because of credit.

A model that works out figures can be wrong and cannot be checked; a model that names a person can repeat what it was told
about them. The AI assistant's gate (ADR-037) already holds the switch, the operator's list, the caps, the breaker and the
call log every caller uses.

## Decision

1. **Fixed rules find everything, and our code writes every figure.** `retail.leakage` (a new module that depends on the
   kernel, `core.ai`, `core.jobs`, `core.notifications`, `core.tenancy` and `retail.catalogue` only) runs one read-only
   aggregate per check over the last 4 weeks and the 8 weeks before (counts and items below zero over all 12), leaving out
   imported history, which nobody did in this system. The two credit checks of what is owed now (overdue, and buyers over
   their limit) are the exception: they count imported credit sales too, because an imported debt is still owed. The two
   stock checks (items counted short, and items below zero) are exceptions too: they read every committed count and every
   stock movement of the 12 weeks, imported or not, because the balance after each movement is worked back from today's
   balance through every later movement, and leaving one out would put every balance before it wrong. The rules (`LeakageRules`) are a pure function of those aggregates:
   - **Expenses:** a category growing at least 25 points faster than the shop's sales; one expense at least 3 times its
     category's usual size (the median of at least 5 earlier ones); at least 8 small repeats of one category, twice the
     usual count.
   - **Sellers (facts only; replaced by the amendment at the end, issue #1382):** discounts and changed prices below the usual price, voids more than 30 minutes after the
     sale (a void an edit replaced is the edit), returns, each at least twice the normal rate; a margin 5 points or more
     below the normal; cash banked short on that seller's days at least 3 times and twice as often as on the other days.
     The normal is the other sellers of the same shop over all 12 weeks, else the seller's own 8 weeks before. A seller is
     named only to the owner, and only by the records' own figures.
   - **Stock:** own use or damage at least half again above the usual, scaled by sales; an item counted short in 2 or more
     counts; an item going below zero 3 or more times (at most 3 items a shop each).
   - **Credit:** overdue, over the limit (the whole business only), and credit growing faster than collections.
   - **Prices:** items sold below cost or the minimum profit, and items of Prices to check (ADR-171) that still
     sell below them, valued at the last 4 weeks' sales.
   No finding is worth less than UGX 20,000; at most 20 are listed, largest money first, each with a severity against the 4
   weeks' sales, one sentence of facts and figures, and the screen that shows its records.

2. **Owner and profit readers only, in their own scope.** Both routes need `retail.profit.read` in the shops asked for
   (ADR-017); credit limits and item prices, which belong to the whole business, are read only for a caller over every
   shop. The card is not drawn for anyone else.

3. **Plain words by the cheapest AI, checked, or the rules' own words.** The write-up asks the AI assistant through
   `AiGateway.complete` (purpose `leakage`, at most 12 calls a business a day, counted with the reservation). The fixed
   instructions are the system message, first, so a provider's prompt cache serves the prefix (D111); only the top three
   sentences follow, worded with codes (`Shop 1`, `Seller A`), with item and category names and figures. Item and category names are the business's own words and go as typed:
   no name of a seller or a customer we hold is sent, but a person's name typed into an item or an expense category is (unlike
   lending's FR-AIA-13, which codes the accounts a business named itself; coding these too is a follow-up if one is found).
   A caller who sees only their own figures (no `retail.sale.all_sellers` in every shop covered, ADR-055) gets no seller
   finding at all, so a colleague is never named to them. The model answers
   one JSON object naming each finding; a line is shown only when every number in it is a number of its finding (a code's
   digits do not count, so `Shop 1` never lets an invented "1 customer" through), every shop or seller code in it is
   exactly a code of its finding (so a swapped `Seller B` never puts a finding on another person, and a near code in
   another case or spacing such as `seller a` or `Shop1` fails rather than showing unmapped, while the plain word "sellers"
   is not a code), its numbers are its finding's in the same order (so two amounts or two periods are never swapped), it
   carries the same directions as its finding in the same order, with no `not`, `no` or `never` before one, (a loss; up, rose, above, more; down,
   fell, below, less), so a loss never becomes a profit and "down" never becomes "up", it holds no minus sign on a figure
   (`UGX -50,000`, `-10%`; a hyphen inside a word such as "T-shirts" is not one, a hyphen between spaces is a dash), and it holds no dash and no
   word of blame (`lazy`, `stealing`, `suspicious` and the like), with the codes mapped back by our code in one pass over
   the line, so a real name that holds a code (a shop named "Shop 2 Annex") is never rewritten. Any other line shows the rules' sentence; an answer with no good line, a refusal, a cap used or the assistant off
   shows the rules' words with the reason (`unavailable`, `refused`, `daily_cap`, `off`). An answer is kept per business by
   the hash of exactly what was sent, so the same findings are never paid for twice; a request that misses while the same
   hash is already being asked waits for that call instead of making its own, so two tabs opened at once use one of the
   day's calls (logged under the first asker). What is kept is the coded lines only:
   they are mapped back to the real names on every request with that request's own codes and today's names, so two callers
   of different shops whose coded findings happen to match each read their own shop and people, and a renamed shop or
   person shows the new name at once.

4. **A private weekly note.** Every Sunday at 18:00 Kampala time (`retail.leakage-weekly`), a business with findings gets an
   in-app notice to the Owner (or, with no Owner, the administrators who read profit) with the count only ("4 things to look
   at this week"), as every lock-screen notice (ADR-050). When the evening report is on (ADR-170), the top three go as
   WhatsApp text to its numbers, with the shops by name and a person never ("one seller"), once per week by idempotency key.
   The WhatsApp goes only to a business the operator lists in `BMS_EVENING_REPORT_TENANTS`, read as the evening job reads
   it (section 7.11.21): a business taken off the list, or the list set to `off`, gets the in-app notice only. The text
   carries the whole business's top three, so a number the owner gave the evening report for chosen shops also reads the
   figures of the other shops; the owner chose those numbers as their own.

5. **Explain this.** Under a period's profit, one tap asks `GET /retail/leakage/explain-profit` for the period (this month
   to today by default, at most 366 days, a `to` after today read as today) against the period of the same length just before it. Our code reads the figures
   as Business evaluation counts profit (sales less the cost the items had when sold, imported history included), with the
   expenses, own use and damage, credit sold and collected on credit sales, and the category whose profit moved most, and
   writes at most five fixed sentences (`ProfitExplainer`): profit, sales and margin, expenses and what is left, cash against
   profit because of credit, the category. A loss is "a loss of UGX ...", never a sign. With the assistant on, the same
   sentences go through the gate (purpose `profit_explain`, at most 20 calls a day) with the same checks and the same keeping
   by hash, so a period is paid for once until its figures change. Only business totals, dates and category names are
   sent: never a shop's or a person's name. Nothing is asked until the button is tapped, and a new period puts it back.

## Consequences

**Better:**

- The owner sees, on one screen, the patterns that cost money, each with its figures and one tap to the records.
- Every figure shown is our code's; the AI can only reword a sentence, and a reworded line with a number it was not given
  is not shown.
- The words stay neutral: the rules write facts, the model is told not to blame, and a line with a word of blame is dropped.
- No migration, no permission, no new provider: the gate, the caps and the call log of ADR-037 serve both callers.

**Worse:**

- The checks are thresholds a person chose; a small shop with a steady leak under UGX 20,000 a month is not told, and a busy
  one may see a finding it already knows about.
- The kept answers live in the instance's memory (at most 500), so a restart or a second instance may pay once more for the
  same figures.
- The seller checks compare people in the same shop; in a shop with one seller the comparison is that seller's own past,
  which hides a pattern that was always there. A seller with no past and no other sellers to compare with (a new shop,
  or a new seller beside sellers who sold little) gets no seller finding at all until a normal exists.

**Watch for:**

- Owners reading a seller finding as an accusation: the card's words, the help article and the weekly note say "patterns,
  not accusations"; a complaint about the words is a change to the sentences in `LeakageRules`, not to the thresholds.
- The `ai_calls` rows of purposes `leakage` and `profit_explain` against the caps; the daily limits are 12 and 20.
- The floors (UGX 20,000 a finding, the severity bands) and the instructions' "with UGX" assume a currency with no minor
  unit, as every business today; a business in a currency with cents needs the floors scaled before it is switched on.
- A check that fires on every business on staging: raise its floor or its ratio in `LeakageRules`, with a test.
- The weekly note runs at 18:00 Kampala time for every business, while each business's 4-week windows and days follow its
  own time zone. Every business on the platform today is in East Africa, so the two agree; a business far from Kampala
  would get its note at another hour of its Sunday, and the job would need to run per time zone.

## Amendment: cash banked short, and the net figures of Explain this (issue #1382, 2026-12-22)

Two sentences could be untrue. Each banking keeps the whole day's expected amount, and the finding added them up, so a day banked
in two parts counted as short and a named seller stood beside it. And Explain this left out goods taken back.

1. **Cash is told as the cash book has it, and nothing is inferred.** `cash_not_banked` replaces `seller_cash_short`: the ledger's cash on
   hand (`ShopDayCash.notBanked`), which is the closing cash of the Cash summary, and the day of the last banking. Three rules that worked
   out a shortage from expected and banked amounts each called some honest shop short, because the books do not say which day's money a
   banking was. It never names a person, and the owner is asked to check that the money is in the shop.
2. **It is told only when it is worth the owner's time:**
   - above 7 days of the shop's usual cash takings, since a shop that banks once a week holds up to seven in the ordinary way; or
   - above one day of them, when nothing was banked for longer than the longest gap between bankings of the 12 weeks, and a day more for
     money banked the next morning. Four bankings show a habit.

   Both need seven days of takings. A shop with no banking recorded in the app gets one line that says so (`cash_no_bankings`), with no
   amount, and not in the weekly note; imported bankings do not count, since they say nothing of what was banked after them. Cash
   below zero is told as such (`cash_below_zero`): something is not recorded.

   The weekly note tells either of the two with an amount once for each last banking, so a shop that stopped recording is not told of a
   growing sum every Sunday. An audit row, `retail.leakage.told`, remembers it.
3. **A person needs 10 days of their own at the shop in the 8 weeks before** (a sale, a cancel or a return that day) to be named in any
   finding. With fewer there is no usual to compare with. Both periods are told as an average a week.
4. **A person is named only for what the record says they did:**

   | Finding | Who is named | The record |
   |---|---|---|
   | `seller_discounts` | who changed the price on their own sale | `price_overridden_by`, or `created_by` of a sale typed as it stands |
   | `seller_late_voids` | who cancelled the sale, whoever sold it | `retail_sales.voided_by`, with no approval |
   | `seller_returns` | who recorded the return, whoever sold the goods | `retail_sale_returns.created_by`, with no approval |

   A cancel or a return that needed an approval counts for nobody: one person asked and another decided. Nor does a price that came with a
   corrected sale, a quotation or a sale made without the internet. Cancelled sales and
   returns are set against the same person's 8 weeks before. `seller_margin` is gone: what the goods earned is no act of whoever sold
   them, and items sold under the lowest price have their own finding.
5. **Explain this reads `NetSales`**, the lines Business evaluation, the dashboard and the sales analysis count. The credit line is left
   out when money was paid out for goods of a credit sale, and a period with only a return is told, not called empty.

Worse: a shop that banks a little less than it takes is told only once the difference has grown past a week's takings. The Cash summary
shows each day's own shortfall.

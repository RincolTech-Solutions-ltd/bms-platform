# ADR-198: Business evaluation opens with a one-screen summary per shop and together, the detail closed below

## Status

Accepted (parent issue #1248, slice issue #1254; the owner's asks of 18 Dec 2026). Amends the screen of issue #149 (Business
evaluation); the report's formulas are unchanged. Slice 2 (#1255) adds the profit drill and its chart under Made so far, with its
own decision record. No migration and no permission added; one optional query parameter and one field on the existing route.

## Context

A business owner used to read one short AppSheet screen, Stock valuation: for each shop and for all shops, the stock at cost, the
expected sales at price, and the expected profit with its % over cost. BMS has the same figures and more in Business evaluation,
but the page ran every category and item of every shop under them, about 112,000 px tall on a phone for a business of three
shops, so the figures that matter were hard to find. Two more problems: a person kept to one branch saw their own shop under the
heading All shops together, which reads as the whole business; and the page showed only the profit the stock is expected to make,
so the owner asked whether it showed the profit already made at all.

## Decision

1. **Cards first.** The page opens with one card per shop, then one for the shops together. Each card has two blocks in this
   order: **Made so far** (the profit of the chosen period at the display size, with the period in words such as "1 Dec to 18 Dec
   2026"; today's profit; the profit a day over the last 30 days), then **If you sell today's stock** (stock at cost, stock at
   price, and the expected profit with its % over cost). Profit already made comes first and is the bigger number. The period is
   the shared days choice (since ADR-230 the days button beside the title), this month by default.
2. **Who sees which shops.** The report follows the `retail.profit.read` scope (ADR-017), not the header's `all_branches`: a
   Supervisor may choose All branches for sales and stock yet read profit in one shop only. Someone whose `retail.profit.read`
   scope on `/me` (`permission_scopes`) covers every branch always sees every shop and All shops together, whatever branch the
   header shows. A person whose profit read is kept to some branches sees only theirs; with one shop it is a single card titled
   Your shop with the shop's name under it, with several the last card is Your shops together. The word All is never shown to a
   person who cannot see all. A business with one shop gets one card, titled with the shop's name, not that card twice.
3. **A light read for the cards.** `GET /retail/reports/business-evaluation` takes `detail` (default true, as before). With
   `detail=false` it reads one item a category and leaves `categories` out of every branch; the shop and total figures are the
   same, since the category sums come from every row. Each branch and the total carry `today`, the period shape for the business's
   today alone, from the same sale line snapshots as `period`.
4. **The detail closed below.** Under By category and item, each shop is a closed header (the category groups' header button,
   48px, with its state in `aria-expanded`). Opening a shop reads its detail (`branch_id`, `top`); each category then opens on its
   own. Rows to show (`top`) sits there, not above the cards.
5. **A way in by the question.** The Retail page's Reports group starts with **What my stock is worth**, which opens Business
   evaluation, for a reader of profit only. The help article and walkthrough script "How much is my stock worth?" (ADR-183,
   ADR-185) show the cards and the detail.
6. **House style.** Tabular figures for every amount, two weights (regular and semibold), a 1px border and no stripe, a loss said
   in words ("(loss)"), no colour for status. An empty `LeakageCard` slot (`leakage-card.tsx`) sits under the cards for the leakage
   watch of #1152, which owns that file.

## Consequences

**Better:** the owner reads every shop and the whole business on one phone screen, with the profit made beside the profit
expected; a branch-scoped person is never told a shop is the whole business; the first read is small and the detail costs a read
only when someone wants it.

**Worse:** opening a shop is a second read, so the detail appears a moment after the tap; What my stock is worth and Business
evaluation are two rows to one page; a person who may see all branches can no longer narrow the cards to one shop from the header
(they read that shop's card instead).

**Watch for:** the stock figures still use the moving average cost and the current selling price, so they will not equal a
spreadsheet that values stock at another cost or holds other quantities; the profit in
the cards is gross (sales less the cost of the goods), so expenses, own use and bad debts are not in it until slice 2 (#1255)
adds the statement.

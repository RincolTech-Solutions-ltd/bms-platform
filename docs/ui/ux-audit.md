# UX audit of every staff route (issue #336)

The audit of every staff route against the three rules of `docs/ui/ux-rules.md`: (1) show little, let people open more;
(2) every name opens its record, breadcrumbs always; (3) no training needed. It was in `docs/specs/retail-ui-notes.md`
("Navigation and tour coverage" and "The three rules, screen by screen"), where it began on 2026-10-20 with 105 routes; it
moved here on 2026-11-14 and now covers all 179 staff routes in `frontend/src/app/router.tsx` (the sign-in, sign-up,
platform console, member area and style routes are not staff screens). A new screen adds its row here.

## How to read it

- **Rule 1** meets when a list that can grow is grouped with a summary on each header, paged with Show more, or bounded by
  a date range or a top count, and a record keeps its long sections closed. A one record page or a short form meets it.
- **Rule 2** meets when each sale number, item name, branch name, buyer name and total the screen shows opens its record
  for a person who may open it (`retail/screen-link.tsx`, `retail/analytics-ui.tsx`). Breadcrumbs are structural: every
  route declares a `crumb` and a test fails without one, so all 157 have them and the column does not repeat it.
- **Rule 3** meets when the words are plain (a word a shop owner would not use has a help tip), each view has one brand
  filled primary action, and an empty list says what to do next.
- **Tour** is the page tour of ADR-049 (`frontend/src/tour/`), with its version.
- "gap: ..." names what breaks the rule; the tickets at the end take the gaps in order.

## Result

Counted over the 156 work routes (the component kit is a review page, outside the rules):

| Rule | Meets | Gap |
|---|---|---|
| 1 Progressive disclosure | 156 of 156 | None since #941 |
| 2 Cross links | 155 of 156 | 1: the buyer name on Documents, since the documents list does not carry the buyer's record (#936). Every other sale number, item name, branch name and buyer name opens its record |
| 3 No training needed | 156 of 156 | None since #941 |

**Closed by #941 (tickets 2 and 3, rules 1 and 3).** Frontend only, no endpoint and no migration:

- Unallocated payments (ticket 2): the receipts sit under one header per month they came in (`GroupedCards`, as on Stock
  moves), each with how many and how much, one total per currency, open only while the loaded list is short
  (`OPEN_UP_TO`). The list is the server's own pages, 50 receipts oldest first under the same `core.payments.read`, ordered
  by the time they came in (`ReceiptStore.page`), which is why the months follow it: Show more asks for the next page with
  its `next_cursor`, only the last month can still grow, and it says "so far" while another page exists. The row buttons are plain and one form opens at
  a time, so its Ask for approval is the one brand button. With nothing waiting the line says where a payment comes from:
  "Nothing is waiting. A payment comes here when a member pays by mobile money or card and the loan or account it was meant
  for will not take it."; another filter says "None of these yet. Choose another under Show above." Tested in
  `payments/unallocated-months.dom.test.tsx` and `payments/unallocated.dom.test.tsx`.
- Payment reconciliation (ticket 3): the differences are one closed row per kind (a `details` whose summary keeps its open
  and close triangle on a 48px row) with the report's full count, the most serious kind first in the server's own order
  (`ReconciliationService.SEVERITY`), listed or only counted, and no row for a kind counted zero; opened, it says what to
  check and lists 20 at a time; only when the server cut the list at its first 500 does a kind say how many more are not
  listed yet, and a count that differs from the rows otherwise is said plainly ("The count is 3, and 2 of them are listed
  here."). A statement's lines show 50 at a time ("Showing 50 of 120 lines.", or "of the first 1,000" when the server cut
  them), starting again for each statement opened; the statements uploaded before show 10 at a time. Upload and a line's
  Save are plain, so Run it now is the one brand button.
  The empty lines: "No statement yet. Export the merchant statement from your payment provider's dashboard as a CSV file and
  upload it above." and "No reconciliation has run yet. It runs every night, or tap Run it now below." (without the last
  part for someone who may not run it). Tested in `payments/reconciliation-groups.dom.test.tsx` and
  `payments/reconciliation.dom.test.tsx`.
- Page tours `page-unallocated` and `page-reconciliation` are v2 and say so.

**Closed by #936 (ticket 5, rule 2).** A buyer's name opens the buyer's account `/staff/retail/accounts/$customerId`
through one shared `BuyerLink` beside `SaleLink` (`retail/screen-link.tsx`), on the sale page and a sale opened from a list
(the Buyer fact), the All sales and Credit sales rows, Customer returns, Quotations, Orders and an Order, the cancelled
orders of Delivery fees and cancellations, and the saved sale on Sell. It links only a buyer with a customer record
(a `customer_id` in the payload) and only for a person who may open accounts (`canOpenAccount`: customer accounts on and
sales read, the account page's own test), so it never leads to a refusal; any other name is plain text. A name alone in a
Facts cell or on a line of its own (`.target-line`: a list row's or card's title line, and the saved sale's Buyer line,
which left its sentence because the link's chevron wrapped it) is 48px; inside a sentence (Customer returns, the cancelled
order) it keeps its text height (rule 12 of `docs/ui-rules.md`). Measured at 412px in `layout/record-links.layout.test.ts`.

- The cancellations report gained `customer_id` (`RetailCancelledOrder`): it reads the same `retail_customer_orders` row
  that `GET /retail/orders/{id}` already answers with `customer_id`, under the same permission `retail.order.manage`.
  Tested in `RetailCustomerOrdersIT.theReportsGroupFeesAndCancellationsBySource`.
- Documents stays a gap: `GET /retail/documents` (`retail.document.issue`) reads no customer id. The buyer's record is on
  the document's sale or quotation, read under `retail.sale.read`, another permission, so it is not added here.
- Tested in `retail/buyer-links.dom.test.tsx`: the href from each place's API shape, a buyer with no record as plain text,
  and plain text for a person with the feature off or without sales read.

**Closed by #933 (tickets 1, 4 and 6 to 10).** Frontend only, no endpoint and no migration:

- All sales (ticket 1, rule 2): a sale opened from the list goes to `/staff/retail/sales/$saleId`, and an old
  `/staff/retail/sales?sale=<id>` address is taken there in place of itself. The browser's Back to the list finds the
  same groups open, the same days, searches and Paid by: the list is kept for the history entry it was left on, so
  reaching All sales from the menu or a link starts it fresh, and so does Back on a later business day. The sale page's
  See all sales always lands on All sales: it is Back only on the very entry the list opened, with the list just before
  it; anywhere else (the same sale reached again from a credit note, say) it opens All sales, with what the list kept
  when that is still today's. It is kept in memory for this tab and this person, never in the address or the history
  entry, since the buyer search can hold a name or a phone. The row stayed a rule 2 gap only for the buyer names of
  ticket 5, closed by #936. Tested in `retail/sales-address.dom.test.tsx`, `retail/sales-address-routes.dom.test.tsx` (the real route
  tree and staff layout) and `retail/record-links.dom.test.tsx`.
- Orders (ticket 4, rule 3): while a delivery is being recorded, New order and the new order's Save are plain buttons, so
  Save: delivered and paid is the one primary, and one delivery is recorded at a time: opening a second closes the first
  for good. Tested in `retail/orders-primary.dom.test.tsx`.
- Delivery fees and cancellations (ticket 9, rule 3): each empty list ends "Choose other days above." Tested in
  `retail/orders-primary.dom.test.tsx`.
- Feedback (ticket 6, rule 1): What you sent shows the last ten, newest first (sorted on the screen, whatever order the
  list arrives in), each closed to its first line with its kind, date and status (and "with a reply" when there is one) on
  a 48px row that keeps its open and close triangle; Show more adds ten. Page tour `page-feedback` v2 says so. Tested in
  `feedback/feedback-history.dom.test.tsx`; the triangle is held by the design guard, which fails any rule that hides a
  summary's marker. The four older rows it listed (Insights tables, Cannot scan on two-step sign-in, the explained
  differences of an import, a report card) are list items again since #935, and `layout/disclosure-markers.layout.test.ts`
  checks at 412px that each draws its triangle, closed and open, on a 48px row.
- Notifications and app (ticket 7, rule 3): with no device, the line is said once the list and this device's state are
  both read, so it never changes under the eye. With the switch off it is "No device yet: turn on Notifications on this
  device above to add this one."; with it on, "This device is not listed yet: turn the switch above off and on again to
  add it."; where notifications are blocked, not possible or not offered, "No device receives notifications for you yet."
  and the card above says why. Tested in `notifications/notifications.dom.test.tsx`.
- Bring in your data (ticket 8, rule 3): "No import yet. Start a new import to bring in your first sheets.", naming the one
  primary below it. Tested in `imports/runs.dom.test.tsx`.
- Imports to sign off (ticket 10, rule 3): the opening line says "This reconciliation compares your sheet with what BMS now holds,
  check by check." with a help tip on reconciliation (`help-tips.ts`, held by the help tips guard): "... Every difference
  must be explained before you can sign.", in the words of the refusal for a difference that is not explained
  (`unitemised_difference`, #874). Tested in `imports/imports.dom.test.tsx`.

**Closed by this change (rule 2).** A sale number, an item name and a branch name could not open their record, because the
routes took no id (triage of 2 Nov 2026). Now:

- `/staff/retail/sales/$saleId` is the sale's own page (the sale view of All sales: lines, payments, documents, returns and
  the actions), with page tour `page-sale-record`. `SaleLink` opens it for a person who may read sales; a person who may
  only open Credit sales keeps `/staff/retail/credit-sales?sale=<id>`.
- `/staff/retail/items/$productId` (the item page of #813) takes `?branch=` and starts on that shop's movements. `ItemLink`
  and `ToStock` with `item` open it, with `branch` when the row is of one branch.
- `/staff/retail/branches/$branchId` is the branch page: what the branch is, See its stock (the one primary), its past
  usage and damage, and every store and shop; page tour `page-branch`. `BranchLink` and `ToStock` with `branch` open it.
  It reads the branches of the session (`me.branches`), so no endpoint was needed; a branch the person does not work at is
  said in plain words.
- Newly linked: the lines of a delivery, a purchase order, a supplier invoice, a supplier credit note, a landed cost, a past
  purchase, a move on the way, a saved stock move, a price list and Past usage and damage open the item; Stores and shops
  links each item and each branch column; the branch of a sale, of a customer order, of a payment on account, of each shop
  on the item page and its movements, of each size's stock, of the shop rows on Retail home, and the shop names on Stock
  health, slow movers and Daily profit open the branch page; the sale of a delivered order and of a delivery fee on an
  account open the sale. After review: the item of each line of a sale, the items named on a move on the way, the branch on
  the saved summary of Advances, Banking, Expenses, Savings and Cash withdrawals, the branch facts of a purchase order, a
  delivery, a supplier invoice, a supplier credit note, a supplier payment and a landed cost, the branch headings of
  What my stock is worth, Sells better at on slow movers, and the two branches of each Stock moves row (beside its button).
- `BranchLink` is drawn only for a branch the person works at (`me.branches`), so a link never ends on a refusal. The branch
  page tells an unknown address from a branch the person does not work at when it can (someone who works at every branch).
- The sale page says "This sale was not found" in plain words for an unknown sale and for one at a branch the person may not
  read; the server answers 404 for both (`SalesService.get`, proven for another branch in `RetailOwnerDecisionsIT`).
- A name that stands alone (the first thing in a table cell or head, a section heading, or a line of its own: `.target-line`,
  such as a stock move's From and To and the name on a shop card) is at least `--tap` (48px) tall and
  takes that room in the layout, so it never overlaps the button or link beside it. A name inside a sentence keeps the height
  of its text, so a hint line does not grow (`docs/ui-rules.md` rule 12; both proven in `layout/record-links.layout.test.ts`
  at 412px). The design guard fails a `::before` or `::after` that would widen a target by an invisible box.
- After the second review: the lines of a customer order, a credit note and a quotation open their item, and the branch on
  a quotation, a delivery row, a credit note row, a supplier payment row and a document row opens the branch page. A sale's
  lines keep one link each (the name); the separate Open the item button there is gone. Documents show no item lines, so
  there is nothing there to link.
- Tested in `retail/record-pages.dom.test.tsx`, `retail/record-names.dom.test.tsx`, `retail/record-review.dom.test.tsx`,
  `retail/cash-saved-links.dom.test.tsx`, `retail/record-links.dom.test.tsx`, `retail/links-retail-reports.dom.test.tsx`
  and the page tour test `tour/tours-retail-reports.test.tsx`; the 48px targets and the text-height names at 412px in
  `layout/record-links.layout.test.ts`; the tap overlay rule in `app/ui/design-guard.test.ts`.
  `tour/ux-audit-coverage.test.ts` fails when a staff route has no row here, or a row names a route that is gone.

No backend change: every record already had its id endpoint (`GET /retail/sales/{sale_id}`, the item page's endpoints of
#813), and the branch page needs none.

## The audit

| Route | Screen | Tour | Rule 1 | Rule 2 | Rule 3 |
|---|---|---|---|---|---|
| `/staff` | Home | `page-staff-home` v9 | meets: today in the shop first, one figure, four quick buttons and only the rows that need somebody (#1511); then summary cards, each opens its page | meets: member name opens the member; each row and card opens its page | meets: KYC has a tip (#798); a new shop's one next step first, Add your first item then Record your first sale (#1153) |
| `/staff/my-requests` | My requests | `page-my-requests` v1 | meets: rows with Cancel under each | meets: opened from the record that waits | meets |
| `/staff/approvals` | Approvals | `page-approvals` v1 | meets: cards, paged | meets: Open the item on collateral releases | meets |
| `/staff/agency` | Agent banking, Today (#1878) | `page-agency` v1 | meets: one thing to do next, the sums under the answer | meets: Days and Banks and networks open their pages | meets: plain words, one primary button, a wrong count put right from a quiet link |
| `/staff/agency/days` | Agent banking days | `page-agency-days` v1 | meets: bounded by a month, the month's totals on top | meets: each day opens its page | meets: Not closed said in words |
| `/staff/agency/days/$dayId` | One agent banking day | `page-agency-day` v1 | meets: a one record page | meets: reached from its row | meets: each count says who and when, and a count put right keeps the earlier one |
| `/staff/agency/lines` | Banks and networks | `page-agency-lines` v1 | meets: a short list and one field | meets | meets: a stopped line says what it held |
| `/staff/assistant` | AI assistant | `page-assistant` v2 | meets | meets: no record shown | meets: one primary per state (#798) |
| `/staff/feedback` | Feedback | `page-feedback` v2 | meets: the last ten sent, each closed to its first line, Show more (#933) | meets: no record shown | meets: one primary, Send |
| `/staff/whats-new` | What is new | `page-whats-new` v1 | meets: at most the 20 newest changes of the last 60 days (#1623) | meets: no record shown | meets: a list, its rows lead to their screens |
| `/staff/help` | How do I...? | `page-help` v1 | meets: answers grouped by job | meets: each answer opens | meets: no answer offers Ask us |
| `/staff/help/$articleId` | Answer | `page-help-article` v1 | meets: one answer | meets: a missing answer offers All the answers | meets |
| `/staff/insights` | Insights | `page-insights` v1 | meets: bounded by the filter; on a phone the figures first, the range in one button, the other choices in a sheet (#1410) | meets: loan and member numbers open their record (#863) | meets: tips on the terms (#798) |
| `/staff/kit` | Component kit | none (exempt, ADR-049) | not a work screen | not a work screen | not a work screen |
| `/staff/lending` | Loans | `page-loans` v2 | meets: paged | meets: each loan opens | meets: no match says what to do (#798) |
| `/staff/lending/applications/new` | New loan application | `page-application-new` v1 | meets: one form | meets: member opens the member | meets: one primary |
| `/staff/lending/collateral` | Collateral | `page-collateral` v1 | meets: paged | meets: each item opens | meets |
| `/staff/lending/collateral/$collateralId` | Item | `page-collateral-item` v1 | meets: one record | meets | meets |
| `/staff/lending/collateral/$collateralId/edit` | Change collateral | `page-collateral-edit` v1 | meets: one form | meets: Cancel returns to the item | meets |
| `/staff/lending/collateral/new` | Register collateral | `page-collateral-new` v1 | meets: one form | meets | meets |
| `/staff/lending/requests` | Loan requests | `page-loan-requests` v1 | meets: New, Taken and Refused, paged with Load more; the link in one row once it is on (#1823) | meets: each row opens its request | meets: one main button, Switch on or Copy; an empty list says to share the link |
| `/staff/lending/requests/$requestId` | Loan request | `page-loan-request` v1 | meets: one record page (#1823) | meets: the member and the loan open their records | meets: one main button that fits the number, and Refuse |
| `/staff/lending/existing-loans` | Existing loans | `page-existing-loans` v1 | meets | meets | meets: Check is plain once there is something to record (#798) |
| `/staff/lending/existing-loans/import` | Import existing loans | `page-existing-loans-import` v2 | meets | meets | meets (#798) |
| `/staff/lending/investments` | Investments | `page-investments` v1 | meets: paged | meets: each investment opens | meets (#798) |
| `/staff/lending/investments/$investmentId` | Investment | `page-investment` v1 | meets: one record | meets: member and certificate open | meets: Return earned so far (#798) |
| `/staff/lending/investments/$investmentId/certificate` | Certificate | `page-investment-certificate` v1 | meets | meets | meets |
| `/staff/lending/investments/maturities` | Maturities | `page-investment-maturities` v1 | meets: bounded by dates | meets: largest investors open their investments | meets |
| `/staff/lending/investments/member/$memberId` | Member investments | `page-member-investments` v1 | meets | meets: member and savings links | meets |
| `/staff/lending/investments/member/$memberId/new` | New investment | `page-investment-new-member` v1 | meets: one form | meets: member opens the member | meets |
| `/staff/lending/investments/new` | New investment | `page-investment-new` v1 | meets: one form | meets: member opens the member | meets |
| `/staff/lending/investments/products` | Investment products | `page-investment-products` v1 | meets: short list | meets | meets (#798) |
| `/staff/lending/loans/$loanId` | Loan | `page-loan` v2 | meets: one record | meets | meets |
| `/staff/lending/loans/$loanId/appraise` | Appraise | `page-loan-appraise` v1 | meets: one form | meets: back to the loan | meets |
| `/staff/lending/loans/$loanId/decide` | Decision | `page-loan-decide` v1 | meets: one form | meets: back to the loan | meets |
| `/staff/lending/loans/$loanId/edit` | Change the application | `page-application-edit` v1 | meets: one form | meets | meets |
| `/staff/lending/members` | Members | `page-members` v1 | meets: paged | meets: each member opens | meets |
| `/staff/lending/members/$memberId` | Member | `page-member` v1 | meets: one record | meets: loans, savings, investments open | meets: one primary per state (#798) |
| `/staff/lending/members/$memberId/edit` | Change member details | `page-member-edit` v1 | meets: one form | meets | meets |
| `/staff/lending/members/$memberId/savings` | Member savings | `page-member-savings` v1 | meets | meets: member and investments links | meets |
| `/staff/lending/members/new` | Add a member | `page-member-new` v1 | meets: one form | meets | meets |
| `/staff/lending/momo` | Check mobile money | `page-lending-momo-match` v1 | meets: one paste, then a count and the payments in three groups, the ones to act on first; lines not read are one counted 48px row per reason (#1355); a line with no time shows the day alone (#1360) | meets: each matched or cash record opens its loan or savings account | meets: one primary, Check, in the bottom bar; each group says what it means and what to do |
| `/staff/lending/performance` | How my lending is doing | `page-lending-performance` v1 | meets: one level of the drill at a time, a card per branch (#1256); All branches in the picker's place (#1401) | meets: each row and bar opens its period; the statement links to Insights and Reports | meets: a ? on every card word and statement line, What these mean closed (#1256) |
| `/staff/lending/savings` | Savings | `page-lending-savings` v1 | meets: paged | meets: each account opens | meets (#798) |
| `/staff/lending/savings/accounts/$accountId` | Savings account | `page-savings-account` v1 | meets: one record | meets | meets |
| `/staff/lending/savings/accounts/$accountId/statement` | Statement | `page-savings-statement` v1 | meets: bounded by dates | meets: account number opens the account | meets |
| `/staff/lending/savings/products` | Savings products | `page-savings-products` v1 | meets: short list | meets: account count opens the list | meets (#798) |
| `/staff/money` | Money | `page-money` v4 | meets: four shortcut tiles for the evening entries (#1276), then a short list of links | meets | meets |
| `/staff/more` | More | `page-more` v2 | meets: links grouped by section | meets | meets |
| `/staff/notifications` | Notifications and app | `page-notifications` v3 | meets: four short cards | meets: no record shown | meets: the empty device line points to the switch above it (#933) |
| `/staff/payments` | Receive payments | `page-payments` v1 | meets | meets | meets: one primary per state (#798) |
| `/staff/payments/reconciliation` | Payment reconciliation | `page-reconciliation` v2 | meets: one closed row per kind of difference with its full count, 20 differences at a time when opened; statement lines 50 at a time, past statements 10 at a time (#941) | meets: no sale, item or branch shown | meets: Run it now is the one brand button (Upload and Save are plain); the empty lines say what to upload and that it runs every night; the opening line says what it compares (#941) |
| `/staff/payments/unallocated` | Unallocated payments | `page-unallocated` v2 | meets: the receipts under one header per month with how many and how much, open only while short; the server's next page behind Show more (#941) | meets: no sale, item or branch shown | meets: the row buttons are plain and one form opens at a time, so its Ask for approval is the one brand button; the empty line says where a payment comes from (#941) |
| `/staff/reports` | Reports | `page-reports` v3 | meets: a list of reports | meets: each report opens | meets |
| `/staff/retail` | Retail | `page-retail-home` v5 | meets: summary cards | meets: each shop row opens the branch page (this change) | meets: no paragraph under the title; a new shop opens on its one next step, Add your first item then Record your first sale, and the figures wait for the first item (#1153, ADR-180) |
| `/staff/retail/accounts` | Customer accounts | `page-accounts` v1 | meets: paged | meets: each buyer opens the account | meets |
| `/staff/retail/accounts/$customerId` | Customer account | `page-account` v3 | meets: payments paged by month (#798) | meets: sales and delivery fees open the sale; the branch of a payment opens the branch (this change) | meets |
| `/staff/retail/credit-sales/pay/$customerId` | Record payment | `page-customer-payment` v1 | meets: one form (#1510) | meets: a delivery fee opens its order | meets |
| `/staff/retail/advances` | Advances | `page-advances` v3 | meets: only the list, the period first, Show as its one control (#1142) | meets: the button at the bottom (#1506) opens New advance; Repay on an advance opens Repay an advance | meets |
| `/staff/retail/advances/new` | New advance | `page-advance-add` v1 | meets: one form (#1142) | meets: the saved summary's branch opens the branch page | meets |
| `/staff/retail/advances/repay` | Repay an advance | `page-advance-repay` v1 | meets: one form (#1142) | meets: the receiving branch opens the branch page | meets |
| `/staff/retail/banking` | Banking | `page-banking` v2 | meets: grouped in the person's Group by order; fixed #1142: the form left the list page, Add banking is the button at the bottom (#1506) | meets: Banking report row under the list | meets |
| `/staff/retail/banking/new` | Add banking | `page-banking-add` v1 | meets: one form (#1142) | meets: the saved summary's branch opens the branch page | meets |
| `/staff/retail/banking-report` | Banking report | `page-banking-report` v6 | meets: Still to bank first, then one row for each day that opens in place on its figures and records (#1511, #1406); bounded by dates | meets: the button at the bottom (#1506) opens Add banking | meets |
| `/staff/retail/branch-roles` | Branch roles | `page-branch-roles` v2 | meets: one row per branch | meets: each branch opens Stores and shops | meets |
| `/staff/retail/branches/$branchId` | Branch (new) | `page-branch` v1 | meets: one record | meets: stock, past usage, every store and shop | meets: one primary, See its stock; an unknown branch is said |
| `/staff/retail/cash-summary` | Cash book | `page-cash-summary` v6 | meets: opens on today with the cash that should be in the shop, then the money in and out; the lines with nothing, the banking and the profit folded (#1511); more days by shop, year, month and day, at most three figures a day (#1164, #1406) | meets: each figure opens the rows behind it; a day that looks wrong opens its likely causes (#1146) | meets: Close the day is the one main button |
| `/staff/retail/close-day` | Close the day | `page-close-day` v1 | meets: how many things are left today, then only those, the done ones under Done (#1511) | meets: each thing opens its form or its records | meets: one primary, the next thing to do |
| `/staff/retail/cash-summary/why` | Why the cash looks wrong | `page-cash-why` v1 | meets: what looks wrong, then at most five likely causes (#1146) | meets: each cause is one tap to its record | meets |
| `/staff/retail/cash-summary/momo` | Check mobile money | `page-momo-match` v1 | meets: one paste, then a count and one line per payment read (#1147) | meets: a payment maybe saved as cash opens its sale | meets: one primary, Check; lines not read are one counted row per reason, the line numbers on request |
| `/staff/retail/catalogue` | Items and categories | `page-catalogue` v4 | meets: tiles | meets: each tile opens its list | meets |
| `/staff/retail/catalogue/buyers` | Customers who owe | `page-buyers` v3 | meets: paged; on a phone a row a customer with what they owe, which opens a sheet with every action (#1402) | meets: Open account | meets |
| `/staff/retail/catalogue/categories` | Categories | `page-categories` v4 | meets: short list | meets: each opens its page and its items | meets |
| `/staff/retail/catalogue/categories/$categoryId` | Category | `page-category` v2 | meets: one record | meets: each item's Stock | meets |
| `/staff/retail/catalogue/tidy-names` | Tidy my names | `page-tidy-names` v1 | meets: the suggested changes alone, categories then items, nothing ticked at first; the AI check only on a tap (#1207, ADR-186) | meets: no menu row; the Categories page's link row and search open it | meets |
| `/staff/retail/catalogue/import` | Import items | `page-import` v5 | meets | meets | meets: one primary after a check |
| `/staff/retail/catalogue/labels` | Barcode labels | `page-labels` v2 | meets: only the items added | meets | meets: empty says to type an item |
| `/staff/retail/catalogue/products` | Items | `page-products` v12 | meets: grouped by category; on a phone the items start under one row on top, one search with Filter and the categories as chips; adding is Quick add at the bottom (#1402, #1506) | meets: each item's Stock; `?category=` and `?unit=` | meets |
| `/staff/retail/catalogue/products/sizes/$familyId` | Sizes and colours | `page-sizes` v5 | meets: one record | meets: each shop's stock opens the branch (this change) | meets: the photos (up to 8, a photo per colour, a colour chip shows that colour's photo, a tap opens it full screen, #1196) |
| `/staff/retail/catalogue/products/sizes/join` | Put items together as sizes of one item | `page-sizes-join` v4 | meets: one form | meets | meets |
| `/staff/retail/catalogue/products/sizes/new` | Add an item with sizes and colours | `page-sizes-new` v4 | meets: one form | meets | meets |
| `/staff/retail/catalogue/set-up` | Set up your shop | `page-shop-setup` v1 | meets: a fixed checklist | meets | meets: one primary |
| `/staff/retail/catalogue/suppliers` | Suppliers | `page-suppliers` v3 | meets: searched | meets: each supplier opens | meets |
| `/staff/retail/catalogue/suppliers/$supplierId` | Supplier | `page-supplier` v1 | meets: deliveries paged | meets: each delivery opens | meets (#798) |
| `/staff/retail/catalogue/units` | Units | `page-units` v3 | meets: short list | meets: Items on each unit (#863) | meets |
| `/staff/retail/controls` | Controls | `page-controls` v1 | meets: grouped; on a phone only the checks that found something, else one line (#1410) | meets: Open on each sale row | meets |
| `/staff/retail/credit-control` | (old address) | none: leads to `/staff/retail/credit-sales/late` | meets: the old Credit control address opens the By how late view with its search, also offline (#1889) | meets | meets |
| `/staff/retail/credit-sales/late` | Customers who owe, By how late | `page-credit-control` v4 | meets: the Credit control page as it was, one view of Customers who owe in the View control of the title row (#1889); top lists; on a phone what is owed first, the days beside the payments they choose (#1410); Customer ageing one row under it | meets: buyer opens the account, sale opens the sale | meets |
| `/staff/retail/credit-collector` | Collect credit | `page-credit-collector` v1 | meets: the list alone, first to chase first; All shops in the picker's place (#1401); a row opens its yes, reminder and promise (#1151, ADR-179, ADR-169) | meets: no menu row; Credit control's link row and search open it | meets |
| `/staff/retail/credit-sales` | Customers who owe | `page-credit-sales` v9 | meets: the one page of who owes (#1889): By customer first (the total, how much is late, a row a customer), By sale in the View control, All customers and Customer accounts one row each under By customer; grouped by year, month, day (#328) | meets: each row's buyer opens the account (#936); `?sale=` opens a sale | meets |
| `/staff/retail/customer-ageing` | Customer ageing | `page-customer-ageing` v2 | meets: grouped by age | meets: buyer opens the account | meets |
| `/staff/retail/customer-groups` | Customer groups | `page-customer-groups` v2 | meets: short list | meets: Credit buyers and Price lists links | meets |
| `/staff/retail/documents` | Invoices and delivery notes | `page-documents` v2 | meets: paged; on a phone a line a document, which opens a sheet (#1402) | gap: the buyer name is plain text, since the list reads no customer id (#936; each document's branch opens; no item lines are shown) | meets |
| `/staff/retail/evaluation/items` | What my stock is worth, By item | `page-valuation` v6 | meets: the Stock value page as it was, one view of What my stock is worth, chosen in the View control of the title row; grouped by category (#798, #1889) | meets: items, branches and categories open | meets |
| `/staff/retail/evaluation` | What my stock is worth | `page-evaluation` v3 | meets: By shop or kind, with By item in the View control of the title row for whoever may see it (#1889); a card per shop and one together on one screen; All shops in the picker's place (#1401); the categories and items closed under them, each shop read when opened (#1248); the profit drill one level at a time, every level in the address, Back one level up (#1255) | meets: each shop card's heading opens the branch page; See it by year, month and day opens the drill on the card's shop; a bar or a row opens its period; items and categories open | meets: Made so far and If you sell today's stock in plain words, a loss said in words; What my stock is worth on the Retail page's Reports (#1248); gross and net with a "?" on each statement line, Customers still owe said apart, credit counted when sold said in words, What these mean closed (#1255) |
| `/staff/retail/expense-lists` | Expense lists | `page-expense-lists` v2 | meets: closed until tapped (#798) | meets: link to Expenses | meets |
| `/staff/retail/expenses` | Expenses | `page-expenses` v5 | meets: grouped shop, year, month, category, day in the person's Group by order; fixed #1142: the form left the page, Add expense is the button at the bottom (#1506) | meets: Expenses report and Expense lists rows under the list; Edit opens the form page | meets |
| `/staff/retail/expenses/new` | Add expense | `page-expense-add` v1 | meets: one form (#1142); `?edit=` opens one expense | meets: the saved summary's branch opens the branch page | meets |
| `/staff/retail/expenses-report` | Expenses report | `page-expenses-report` v4 | meets: only the report, the period first, Group by, Totals behind one small button (#1142) | meets: the button at the bottom (#1506) opens Add expense | meets |
| `/staff/retail/goods-received` | Goods received | `page-goods-received` v1 | meets: paged; on a phone a line a delivery under one search and its chips (#1402) | meets: each row opens the delivery | meets |
| `/staff/retail/goods-received/$receiptId` | Delivery | `page-goods-receipt` v1 | meets: one record | meets: supplier opens; each item opens the item page (this change) | meets |
| `/staff/retail/goods-received/new` | Receive goods without an order | `page-receive-blind` v1 | meets: one form | meets | meets |
| `/staff/retail/in-transit` | On the way | `page-in-transit` v2 | meets: forms open on a tap (#798) | meets: both branches and each item open (this change) | meets |
| `/staff/retail/items/$productId` | Item | `page-item` v4 | meets: how many at the shop in use is the one figure, the others a line each (#1472, #1512); movements paged, by shop and days | meets: Change is its button at the bottom (#1472, #1512); each shop opens the branch; `?branch=` | meets |
| `/staff/retail/landed-costs` | Landed costs | `page-landed-costs` v1 | meets: paged | meets: each opens | meets |
| `/staff/retail/landed-costs/$landedCostId` | Landed cost | `page-landed-cost` v1 | meets: one record | meets: supplier, delivery and each item open (this change) | meets |
| `/staff/retail/landed-costs/new` | New landed cost | `page-landed-cost-new` v1 | meets: one form | meets | meets |
| `/staff/retail/margins` | Margins | `page-margins` v3 | meets: top lists; amounts whole, each beside its label (#1409); profit first, then one part at a time by chips (#1410, #1512) | meets: sales total opens All sales; items open the item page | meets |
| `/staff/retail/orders` | Orders | `page-orders` v2 | meets: by step, Show more; on a phone the five counters are chips over the orders and New order is in the bar at the foot (#1402) | meets: the customer opens the account (#936), the shop the branch, each line its item, a delivered order's sale | meets: while a delivery is recorded, Save: delivered and paid is the one primary, one delivery at a time (#933) |
| `/staff/retail/orders-report` | Delivery fees and cancellations | `page-orders-report` v1 | meets: bounded by dates, grouped; amounts whole, each beside its label (#1409); on a phone the fees first, the links last (#1410) | meets: each order opens, and a cancelled order's customer opens the account (#936) | meets: both empty lists say to choose other days (#933) |
| `/staff/retail/orders/$orderId` | Order | `page-order` v2 | meets: one record | meets: the customer opens the account (#936), Open sale, the shop the branch and each line its item | meets |
| `/staff/retail/price-lists` | Price lists | `page-price-lists` v1 | meets: one list at a time | meets: each item opens the item page (this change) | meets |
| `/staff/retail/prices-to-check` | Prices to check | `page-prices-to-check` v1 | meets: the list alone, ticked, one Update button, nothing above it (#1145, ADR-169); amounts whole, each beside its label (#1409) | meets: no menu row; a delivery's note opens it with what that delivery made dearer, a link row on Margins and search (as a step of Margins) find it, a link row under the list shows every item | meets: an empty list is one line |
| `/staff/retail/profit` | Daily profit | `page-profit` v2 | meets: bounded by dates, grouped; on a phone lines of UGX 0 left out (#1410) | meets: branches open the branch page; See the sales behind it | meets |
| `/staff/retail/evening-report` | Evening report | `page-evening-report` v1 | meets: one day, picked at the top; All shops in the picker's place (#1401), live figures with a small As sent switch for the copy sent; a report only, no form (ADR-170); under Money, only where the operator opened it; on a phone No sales yet today in place of zeros (#1410) | meets: Share picture and Save PDF; the settings live in Retail settings | meets |
| `/staff/retail/purchase-orders` | Purchase orders | `page-purchase-orders` v2 | meets: paged; on a phone a line an order, the statuses as chips (#1402) | meets: each order opens | meets |
| `/staff/retail/reorder` | Running out | `page-reorder` v2 | meets: a report, no form: one read-only list grouped by supplier; each supplier's card has a plain Make this order, and the one primary, Make all draft orders, shows only while the whole list fits one request (else a line says to use the cards); a refused tap says nothing was made; numbers change on each draft order, delivery days on their own page (#1150, ADR-177, review of #1173) | meets: no menu row; a link row on Purchase orders and search find it; a link row at the top opens Delivery days of your suppliers; each item opens the item page, each supplier's Change delivery days opens its page, each order made opens its order | meets: an empty list is one line |
| `/staff/retail/reorder/suppliers` | Delivery days of your suppliers | `page-reorder-suppliers` v1 | meets: a list, no form: every supplier in use by name with their days, or the 7 used while none are set (review of #1173) | meets: under Running out in the trail; each supplier opens its Delivery days page | meets: no suppliers is one line |
| `/staff/retail/reorder/suppliers/$supplierId` | Delivery days | `page-reorder-lead-days` v1 | meets: one field and Save; saving makes no order, bad input shows a field error and is never sent (#1150, ADR-177) | meets: under Running out in the trail, with the supplier's name; Cancel and Save go back to the list | meets |
| `/staff/retail/purchase-orders/$orderId` | Purchase order | `page-purchase-order` v1 | meets: one record | meets: supplier and each item open (this change) | meets |
| `/staff/retail/purchase-orders/$orderId/edit` | Change purchase order | `page-purchase-order-edit` v1 | meets: one form | meets | meets |
| `/staff/retail/purchase-orders/$orderId/receive` | Receive goods | `page-order-receive` v1 | meets: one form | meets | meets |
| `/staff/retail/purchase-orders/new` | New purchase order | `page-purchase-order-new` v1 | meets: one form | meets | meets |
| `/staff/retail/quick-add` | Quick add | `page-quick-add` v3 | meets: one form | meets: next steps open the item | meets: no paragraph above the form; after the shop's first item Sell it is the one primary (#1153) |
| `/staff/retail/quotations` | Quotations | `page-quotations` v2 | meets: paged; on a phone a line a quotation, which opens a sheet with its actions (#1402) | meets: the buyer opens the account (#936), each line's item, the branch and a converted quotation's sale | meets |
| `/staff/retail/restock` | Buy stock | `page-restock` v7 | meets: one form | meets | meets |
| `/staff/retail/restocks` | Past purchases | `page-restocks` v3 | meets: grouped by a chain (#350) | meets: each item opens the item page (this change) | meets |
| `/staff/retail/restocks/$purchaseId` | Purchase | `page-purchase` v1 | meets: one record | meets: each item opens the item page (this change) | meets |
| `/staff/retail/returns` | Customer returns | `page-returns` v1 | meets: paged; All shops in the picker's place (#1401) | meets: the buyer opens the account (#936), the sale and the branch | meets |
| `/staff/retail/returns/$returnId` | Credit note | `page-credit-note` v1 | meets: one record | meets: buyer, sale and each line's item open (this change) | meets |
| `/staff/retail/returns/new/$saleId` | Take goods back | `page-return-new` v1 | meets: one form | meets: buyer opens the account | meets |
| `/staff/retail/sale` | Sell | `page-sale` v4 | meets: one form | meets: the buyer named on the saved sale opens the account (#936) | meets: a shop with no item shows Add your first item, one primary, above the search (#615, #1153); Search or Pictures switches the search to a grid of item photos, an item with sizes and colours asking both as chips (#1196) |
| `/staff/retail/sales` | All sales | `page-sales` v4 | meets: grouped by year, month, day (#328, #341) and by how it was paid (#970); a shop list with each shop's total and a Cash or Profit switch (#975); the sales under a group grouped by their amount or profit (#983); on a phone Filter, Cash or Profit and Group by in one row, a single year said once (#1410) | meets: each row's buyer opens the account (#936); a sale opens at its own address `/sales/$saleId`, and `?sale=` is taken there (#933) | meets |
| `/staff/retail/sales-analysis` | Sales analysis | `page-sales-analysis` v1 | meets: top lists; a shop list with each shop's total and a Cash or Profit switch (#975); on a phone sales first, the shop and the switch in Filter (#1410) | meets: totals open All sales; items and branches open their page | meets |
| `/staff/retail/sales/$saleId` | Sale (new) | `page-sale-record` v1 | meets: one record | meets: the buyer opens the account (#936), the branch and each line's item | meets: an unknown sale, or one at a branch the person does not work at, reads as not found |
| `/staff/retail/savings` | Shop savings | `page-savings` v3 | meets: grouped in the person's Group by order; fixed #1142: the form left the list page, Add savings is the button at the bottom (#1506) | meets | meets |
| `/staff/retail/savings/new` | Add savings | `page-savings-add` v1 | meets: one form (#1142) | meets: the saved summary's branch opens the branch page | meets |
| `/staff/retail/settings` | Retail settings | `page-retail-settings` v5 | meets: sections | meets | meets |
| `/staff/retail/prices-and-stock` | Prices and stock | `page-prices-and-stock` v1 | meets: one line per item (name, in stock, buying price, selling price) under one search box and nothing else; each shop's quantity opens on a tap with All branches (#1384) | meets: a line opens the item; first link on Stock, a menu row under Stock, search finds it by "cost price" and "price list" | meets: an unset price, no stock, stock below zero and a price below the buying price are said in words |
| `/staff/retail/stock` | My stock | `page-stock` v10 | meets: grouped by category; Grouped says You paid and You can sell it for under a heading that stays and names the shop (#1397); on a phone one line a category under a total, chosen with one tap (#1444); on a phone the list is on the first screen, under one row on top, one search with Filter in it and one row of chips (#1395, ADR-216); All, Low and Out say how many, and only what is low or finished has a colour (#1512, ADR-235) | meets: Open the item on each row (on a phone in the opened line); `?item=` and `?branch=` | meets |
| `/staff/retail/stock-by-location` | Stores and shops | `page-stock-by-location` v1 | meets: branches behind Show branches on a phone | meets: each item and each branch open (this change) | meets |
| `/staff/retail/stock-health` | Stock health | `page-stock-health` v6 | meets: top lists, grouped by shop, one part at a time by chips (#1512); on a phone what to buy first, the days beside the part they choose (#1410) | meets: items and shops open their page; counts open the rows (#798, #863) | meets |
| `/staff/retail/stocktake` | Count stock | `page-stocktake` v8 | meets: one sheet | meets | meets |
| `/staff/retail/supplier-bills` | Supplier invoices | `page-supplier-bills` v1 | meets: paged; on a phone a line an invoice with what is still owed (#1402) | meets: each opens | meets |
| `/staff/retail/supplier-bills/$billId` | Supplier invoice | `page-supplier-bill` v1 | meets: one record | meets: supplier, delivery and each item open (this change) | meets |
| `/staff/retail/supplier-bills/new` | New supplier invoice | `page-supplier-bill-new` v1 | meets: one form | meets | meets |
| `/staff/retail/supplier-credits` | Supplier credit notes | `page-supplier-credits` v1 | meets: paged | meets: each opens | meets |
| `/staff/retail/supplier-credits/$creditId` | Supplier credit note | `page-supplier-credit` v1 | meets: one record | meets: supplier and each item open (this change) | meets |
| `/staff/retail/supplier-credits/new` | New supplier credit note | `page-supplier-credit-new` v1 | meets: one form | meets | meets |
| `/staff/retail/supplier-payables` | What I owe suppliers | `page-supplier-payables` v2 | meets: one row per supplier; All shops in the picker's place (#1401) | meets: Pay and Statement per supplier | meets |
| `/staff/retail/supplier-payments` | Supplier payments | `page-supplier-payments` v2 | meets: paged; on a phone a line a payment under one search and its chips (#1402) | meets: each opens | meets |
| `/staff/retail/supplier-payments/$paymentId` | Supplier payment | `page-supplier-payment` v2 | meets: one record | meets: supplier opens | meets |
| `/staff/retail/supplier-payments/new` | Pay a supplier | `page-supplier-payment-new` v2 | meets: one form | meets: payables, payments, statement | meets |
| `/staff/retail/suppliers/$supplierId/statement` | Supplier statement | `page-supplier-statement` v1 | meets: bounded by dates | meets: Pay this supplier | meets |
| `/staff/retail/transfer` | Move stock | `page-transfer` v4 | meets: one form | meets: the saved move's branches and items open (this change) | meets |
| `/staff/retail/transfers` | Stock moves | `page-transfers` v1 | meets: by month, Show more (#798) | meets: each row's two branches open the branch page, beside the row button (this change) | meets |
| `/staff/retail/usage` | Usage and damage | `page-usage` v3 | meets: one form | meets: See the stock | meets |
| `/staff/retail/usage-history` | Past usage and damage | `page-usage-history` v1 | meets: grouped, Show older records | meets: each item opens the item page at that branch (this change) | meets |
| `/staff/retail/valuation` | (old address) | none: leads to `/staff/retail/evaluation/items` | meets: the old Stock value address opens the By item view with its search, also offline (#1889) | meets | meets |
| `/staff/retail/withdrawals` | Cash withdrawals | `page-withdrawals` v2 | meets: grouped in the person's Group by order; fixed #1142: the form left the list page, Add withdrawal is the button at the bottom (#1506) | meets | meets |
| `/staff/retail/withdrawals/new` | Add withdrawal | `page-withdrawal-add` v1 | meets: one form (#1142) | meets: the saved summary's branch opens the branch page | meets |
| `/staff/setup` | Business set-up | `page-setup` v2 | meets: sections | meets: each opens its page | meets |
| `/staff/setup/approvals` | Approval rules | `page-approval-rules` v1 | meets: short list | meets | meets |
| `/staff/setup/billing` | Plan and billing | `page-billing` v2 | meets | meets | meets (#798) |
| `/staff/setup/branches` | Branches | `page-branches` v4 | meets: one row per branch | meets | meets |
| `/staff/setup/close` | Close the business | `page-close` v1 | meets: one step at a time | meets | meets: one action per step |
| `/staff/setup/imports` | Imports to sign off | `page-imports-sign-off` v1 | meets: item lists closed | meets | meets: "reconciliation" has a help tip (#933) |
| `/staff/setup/imports/runs` | Bring in your data | `page-import-runs` v1 | meets: a short list | meets: each run opens | meets: the empty line names Start a new import (#933) |
| `/staff/setup/imports/runs/$runId` | Import | `page-import-run` v1 | meets: findings closed | meets: Problems opens | meets |
| `/staff/setup/imports/runs/$runId/problems` | Problems | `page-import-problems` v1 | meets: grouped by kind, closed | meets | meets |
| `/staff/setup/notifications` | Notifications for the business | `page-business-notifications` v1 | meets: a fixed set | meets | meets |
| `/staff/setup/referrals` | Referrals | `page-referrals` v1 | meets | meets | meets (#798) |
| `/staff/setup/two-step` | Two-step sign-in | `page-two-step` v1 | meets: one form | meets | meets |
| `/staff/sms` | Text messages | `page-sms-settings` v1 | meets | meets | meets (#798) |
| `/staff/sms/opt-outs` | No texts to | `page-sms-opt-outs` v2 | meets: paged | meets | meets (#798) |
| `/staff/sms/wording` | Wording | `page-sms-wording` v1 | meets | meets | meets |
| `/staff/two-step` | Your two-step sign-in | `page-own-two-step` v1 | meets: one form | meets | meets |
| `/staff/users` | Staff | `page-users` v5 | meets | meets | meets |
| `/staff/users/new` | Invite someone | `page-invite-user` v3 | meets: one form | meets | meets |

The routes the audit of 2026-11-03 and #798 checked keep that verdict here; the twenty routes added since, or not named
there (Feedback, Help, Money, More, Notifications and app, the two payment screens, Set up your shop, Close the business,
the imports screens, business notifications, Past usage and damage, Orders, its report, Barcode labels and Quick add), were
read in the code on 2026-11-14 for this audit.

## Screen tickets, in order

Each is one screen ticket, most valuable first: the gaps that a new person meets on a daily screen come before the rare
ones. Tickets 1, 4 and 6 to 10 are done (#933), tickets 2 and 3 (#941), and ticket 5 (#936) but for the buyer name on
Documents.

1. All sales: a sale opened from the list goes to `/staff/retail/sales/$saleId`, so the address is the record (rule 2).
2. Unallocated payments: page the receipts by month with Show more, one brand button per view, and an empty line that says where a payment comes from (rules 1 and 3).
3. Payment reconciliation: group findings by kind with closed rows, page the statement lines, keep Run it now the one primary, say what to upload when empty (rules 1 and 3).
4. Orders: New order is plain while a delivery is being recorded, so Save: delivered and paid is the one primary (rule 3).
5. Buyer names: where the buyer has an account, the name opens it, through one shared `BuyerLink` beside `SaleLink`. It covers the sale page, the All sales and Credit sales rows, Customer returns, Quotations, Documents, Orders and an Order, Delivery fees and cancellations, and the saved sale on Sell (rule 2).
6. Feedback: What you sent shows the last ten with Show more, each message closed to its first line (rule 1).
7. Notifications and app: the empty device line points to the switch above it (rule 3).
8. Bring in your data: the empty line names Start a new import (rule 3).
9. Delivery fees and cancellations: the empty lines say to choose other days (rule 3).
10. Imports to sign off: "reconciliation" gets a help tip, or a plainer word (rule 3).

## A new shop's first day (issue #1153, slice 1)

Walked at 412 px as an owner who has never seen the app, from the invitation to the first sale (ADR-180). Each stuck point and
what fixed it:

1. Invitation, step 1: the install card's brand Install sat under Save and continue, two primaries. The card waits for later.
2. Invitation, step 2: Turn on two-step sign-in was the brand button, with a badge and a paragraph about authenticator apps.
   Now Your password is set, one line, Go to my shop the one primary and Turn on two-step sign-in plain.
3. First sign-in: the shell sent an owner who had not dismissed Business set-up to the checklist (logo, colour, footer) on
   every start, and the forty-step welcome tour started by itself. Both wait for the first sale.
4. Retail, where a phone owner lands: thirty and more page rows, figures of nothing and no next step. Now Add your first item
   first, one primary, with the figures back after the first item.
5. The first-items card offered five ways to start. Now one action (Quick add) and Add many at once as a plain row.
6. After the first item, Add another was the primary. Now Sell it leads, and Retail and Home say Record your first sale until
   there is one.
7. Quick add's Paid with started on Cash, so a new shop's first items came out of the till before any sale. While the shop
   has no item it starts on Stock I had before using the app (narrows ADR-174 decision 5 for that case).
8. Copy: Staff sign-in is Sign in, the Retail title's paragraph and Quick add's paragraph are gone, and no tour says contact us
   or who to call.

## A new shop's first day (issue #1153, slice 2)

Found with a real new trial owner on her phone on 17 Dec 2026 (ADR-181):

1. Quick add: the Category was needed and a new shop has none, so the first item meant finding + Add a category inside the
   picker. Now the Category starts on General (the server makes it with the item) and is needed only if the owner switched
   General off.
2. Sell opened with the location question above the item search. Now Sell opens on the search, and the question is a small
   line under the first saved sale, with the same reason and the same privacy rules (ADR-122).

## A new business names its shop first (issue #1153, slice 3)

Activation makes only Head Office, which stocks and sells, so a new owner's first items went into the office (ADR-182). The dev
lead, 17 Dec 2026: a first time user must name her shop(s) the right name.

1. Home and every retail page (everything under Retail, deep links too) open on Name your shop while a retail business (no
   lending) has no item and only its head office still called Head Office. Money, Insights, Help, More and Settings stay open. A seller sees one line,
   Ask the owner to set up the shop first.
2. The step: one shop box started on the business name, Where is it? (optional, Helps tell your shops apart.), Add another shop
   as a plain button and one primary, Save my shop. Placeholder names (Shop 1, Main, HQ, Head Office, Test and the like), names
   under three letters and the same name twice are refused under the field.
3. With room on the plan each shop is added and Head Office keeps no goods; on a one-branch plan Head Office becomes the shop and
   the form says the plan has one shop. The first shop is the branch in use and the page asked for opens.

## Download all my data (issue #1241, slice A of #1240)

Found by the dev lead on a live business on 18 Dec 2026 (ADR-188):

1. Download my data did not download: it started a build of about 30 seconds and a second button, Save the workbook, came
   later with no explanation. Now one primary action at a time in one place: Get my data in Excel, then "Preparing your Excel
   file, about N seconds" (from the last build, no button, no spinner over the page), then Save to my phone, which starts by
   itself when the page that asked is still open. The last file shows with its date and size.
2. Nobody was told when the file was ready after leaving the page. Now an information notice on every other screen and a push
   both say "Your Excel file is ready. Tap to save." and open the card.
3. A second tap rebuilt the same file. Now an up-to-date file is saved at once ("Your Excel file from <time> is up to date",
   Make a fresh one as a quiet link); after a change the card says "Your data changed since <time>".
4. The card was lost among the settings. Now it is its own section, Your data, in the menu and on More as Download all my data,
   linked from Reports, and found by search and Ask (export, excel, backup, sheets).
5. Rules touched: one primary action per view, no glow, no full-screen spinner over content, information never red, plain words.
## Ask that answers from the app itself (issue #1242, slice B of #1240)

Found by the dev lead on a live business on 18 Dec 2026 (ADR-189): "How do I download my app data to excel" got "I could not
find this in the help yet. Tap Ask us", while Find a screen knew the screen.

1. When no article answers, Ask now shows the screens to open, from the app map (feature search's names, hints and words, and
   the help tips), only those the person may open, with one plain line when the assistant is on. Ask us shows only when nothing
   fits.
2. Every miss is kept with the app's own words only, and the operator portal lists the week's most asked, so the team writes
   the missing articles first.
3. A small ? after How this page works on each screen opens Ask about that screen, its name filled in. 48px, the link colour, no glow.
4. Rules touched: one primary action per view (Ask stays the one button), no glow, information never red, plain words.

## The loan pages on a phone (issue #1405, ADR-218)

From the phone audit of 23 Dec 2026 and a walkthrough filmed on the demo lender the same day:

1. The decision named a loan, a member number and a product, never the borrower; Approve started 846px down. Now the page is headed
   by the name, then the amount, the time, the purpose, what the person already owes and what is late, then Approve and Decline.
2. A loan opened on its number, and the payments table was 1,104px wide. Now it opens on what is still to pay, what is late and
   by how many days, and the next payment; each payment is one row that opens to its parts. The statements, the investment and the
   credit note follow the same rule.
3. "Call the borrowers" opened a table with the amount and the days late off the screen and no number. Now each row is the name,
   the amount and the days late, with Call for whoever may call that branch's borrowers.
4. An application marked appraised said "No appraisal is on record." It was the fabricated seed's; the page now says what is
   missing and what to do.
5. Rules touched: name first, no table wider than the screen, one date format, status in words as well as colour, 48px targets.

## A lender's tabs and lists on a phone (issues #1404 and #1418, ADR-219)

1. Loans and Members were rows inside More. They are tabs now, one tap from any lending screen.
2. Loans opened on one closed loan. It opens on the loans to collect, the most days late first, with the days late on the row and
   the total still to pay with its branch; Late, Applications and Ended are chips.
3. Members said nothing of what a person owes. The row says it, to whoever may read those loans.
4. How my lending is doing jumped to the top of the page on every period opened, and its chart was black. What was opened stays in
   view, down and back, and the chart has the colours of Insights on any screen.
5. Rules touched: content on the first screen, one row on top, name first, a total says what it covers, 48px targets.

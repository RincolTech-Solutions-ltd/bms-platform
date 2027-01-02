# Retail UI notes

**Status:** Draft · **Tasks:** #56 (R6), #65 (R6b) under story #50, #84 (stock transfers), #103, #105, #112 (walk-through fixes), #145 and #144 (parity), #121 and #146 (catalogue management) · **Requirements:** FR-RET-15, FR-RET-16 · **Scope:** `docs/specs/retail-mvp-scope.md`

Phone-first staff screens for the retail vertical, in `frontend/src/areas/staff/retail/`. Since #65 they run on the
real retail API (`docs/sdd/07-api-design.md` section 7.11.20, `docs/api/openapi.json`), which replaced the contract
draft: names are snake_case and the client is typed by the generated `src/api/schema.d.ts`.

## Screens and routes

| Route | Screen | Permissions needed |
|---|---|---|
| `/staff/retail` | Landing: one tile per screen the user may use | any `retail.*` permission |
| `/staff/retail/sale` | Sell, then the receipt summary; a shop with no items starts with the card Get your shop ready (Quick add an item, the one primary action, then Set up your shop, Add your first items and Import a list, or Ask the owner to add the items first), and a search that finds nothing offers Not in the list? Add it here with what was typed and How many you have here (more than 0), the new item counted and going on the sale; an existing item chosen with Use this item is never counted (issue #615) | `retail.sale.create` (Add it here: `retail.catalogue.manage`, others read Ask the owner to add it; the count: `retail.stocktake.commit` at the branch) |
| `/staff/retail/restock` | Buy stock: (on a phone the item search first, the date before how it is paid, what saving does to the prices over Save and Past purchases after the form, issue #1407) the lines and their per-branch quantities first, then How is it paid? (`HowPaid`, ADR-231) and the total, then the Supplier last (the shared data picker since issue #1049, FR-RET-119, ADR-138 as amended: a tap opens every supplier A to Z, full screen on a phone in 48px rows, typing filters, + Add a supplier last in the same add sheet, nothing chosen at open; offline it lists the copy the phone kept; `supplier-picker.dom.test.tsx`), right before Save the purchase, which carries the live total like the Sell button, for example "Save the purchase UGX 540,000" (issue #1045, ADR-084 decisions 6 to 8, FR-RET-107: one supplier for the whole purchase, needed on every purchase whatever the payment, never filled in from the last purchase; a press of Save or Enter with none chosen sends nothing, says "Choose the supplier." under the field and scrolls to and focuses it; kept in the draft and in a delivery kept on the phone; `layout/supplier-last.layout.test.ts` at 360 and 412px); under the item search, Not in the list? Add it here (issue #505): Item code shown as text, made by the app from the category (never typed, issue #562), Category, Description, Counted in, Buying price, Selling price and the quantity at this branch, one Save that makes the item and puts it on the purchase; the search says the price and, where the person reads stock, what the branch in use holds, from the server while online (issue #1508, ADR-233); a line has the head of a sale's line, and Bought by is the row of units of Sell with the last buying price of each for whoever reads it; a line bought in a pack asks How many pieces in each carton? (issue #554, ADR-082: required, filled with the usual size or by a scanned carton barcode, and Use 30 from now on for a different size, offered with `retail.catalogue.manage`); under the lines, in the total's box, Total cost, Should sell for and Expected profit (Expected loss when below the cost), updated as the lines change, for someone who reads profit at every branch on the form, and the same three under each row's lines on Past purchases, from the server's `sell_worth_minor` (issue #821, ADR-126); anyone else has the total cost on the button alone (issue #1508); Receipt photo and Clear this purchase are rows over the Supplier; under each branch quantity (with minus and plus, issue #967, FR-RET-94) In stock now and after this, live, for a branch whose stock the person reads, and the Amount for that branch and the expected profit on cost in the total's box for a profit reader | `retail.purchase.create` (the three figures, the amount per branch and the profit on cost: `retail.profit.read`; the stock now and after: `retail.stock.read` at that branch; Add it here: `retail.catalogue.manage`, others read Ask your manager to add this item) |
| `/staff/retail/usage` | Usage and damage: What happened? (Used in the shop, Damaged or lost) first, then the search with the price and the stock and the Scan box (a pack counts what it holds), the lines with minus and plus, the reason, a row for the receipt photo and Clear this form, and Record usage or Record damage (issue #1508) | `retail.usage.report` |
| `/staff/retail/credit-sales/pay/$customerId` | Record payment from one customer (issue #1510, ADR-232), opened from Customers who owe, Collect credit, the customer in Credit sales and the account | `retail.sale.create` and `retail.sale.read` |
| `/staff/retail/credit-sales` | Credit sales, grouped by a chain of levels the user chooses (issues #328, #341): buyer, date, amount, due date, state; open a sale | `retail.sale.read` |
| `/staff/retail/sales` | All sales, grouped by a chain of levels the user chooses (issues #328, #341): filters by dates, buyer, paid by and item; open a sale | `retail.sale.read` |
| `/staff/retail/stock` | Stock per branch or All branches, search, category filter, Out of stock and Low stock tabs, negative flag | `retail.stock.read` |
| `/staff/retail/stocktake` | Count stock: (the search says the price, and what the app holds only to whoever sees it on the count, ADR-157 and issue #1508) (on a phone the item search first and the help after the list, issue #1407) count (each count saved as it is typed and restored after a reload, issue #681), review the difference, commit, then Stock updated for N items; the same Add it here as Buy stock, for a first count, with How many you counted (the buying price only with `retail.profit.read`) (issue #505) | `retail.stocktake.commit` and `retail.stock.read` (Add it here: `retail.catalogue.manage`) |
| `/staff/retail/quick-add` | Quick add (issue #632, ADR-101; the owner's layout of issue #1161, ADR-174), top to bottom: Name, Category (needed, the last category chosen at this shop chosen again, + Add a category in a sheet; issue #688), the Single unit (the shop's piece unit; needed while Piece is switched off), with packs on "Do you also buy or sell it in boxes, cartons or rolls?" (issue #1508, ADR-233: before the prices, the stock and the payment) whose package rows (`NewItemPackages` `plain`) ask only the package, the pieces in one and its selling price, with what one costs, Buying price per piece (needed) with the kit's Segmented Buying price per right before it once a package is typed (the price of one carton is typed and the hint says the piece cost; a price typed per a package that goes away, or whose Buying price per or package changes, is cleared, with a warning under the price, and Add waits), Selling price per piece (needed), How many pieces at each shop (one box per shop this person may stock, empty is 0; one box named for the shop with one shop; the kit's EmptyChoice when there is no branch to add stock at), How is it paid? (Cash, Mobile money, On credit with the supplier picker, Stock I had before using the app; for whoever holds `retail.purchase.create` at a shop), with each shop's money and the total before Add, then Photo, one Add that carries what is paid; it opens with no field focused, so a tour over it never shows an error before the person types (issue #642); then the line "Added 10 pcs at Test Shop and 5 at Test Store. Test Tube is saved." with Add another (category and How is it paid? kept) and Sell it (the sale opens at the branch the stock was added at; when another branch is in use it says so, with Switch to that branch and Sell here without it; an item the branch's list does not return says "Search for it to add it", never dropped in silence, issue #641); while an Add is not confirmed every field is locked and Add sends exactly the same again (the line names the button that sends again: Add, or the name panel's button while the panel shows, issue #641), and Start again shows only after a certain refusal; a repeated name offers Use the existing one and just add stock, which adds the number typed ("8 pc added at Test Store, 58 pc now"), or Keep the existing one for someone who may not add stock; offline, stock the shop had at one shop with no packages or photo is kept on the phone (ADR-153), and anything else says it needs the internet. The answer names the purchase and what left each shop's till; a shop given pieces where the person may not buy holds Add with a line saying so. Reached from the Stock menu and More, the first-run card (Quick add an item, its first action), the catalogue home, the Items page and Sell's not-found line (with what was typed) | `retail.catalogue.manage`, `retail.stock.read` and `retail.profit.read` (issue #1161: anyone else reads "Only someone who sees the profit can add items. Ask the owner."; the stock: `retail.stocktake.commit` at each shop, without which the item is added with no stock; paid: also `retail.purchase.create` at each shop given pieces) |
| `/staff/retail/catalogue/import` (the rows) | Add many items on Import items (issue #870, FR-RET-93; no route of its own since the Lead's review): Stock goes to (the kit's AddsTo, the branch in use first), Paste a list (a box for lines from Excel, Google Sheets or WhatsApp and Fill the rows, which fills the empty rows first, then adds rows, for checking), then the rows, five to start, each a card on a phone (Name, Group, Single unit, How many now, Buying price for whoever may see it, Selling price, Remove) and one line of cells from 720px, and Add another row; Tab or Enter moves to the next cell, Enter on the last adds a row. Each row's problems show under its fields after Save or when the field is left; the import's check marks a row it refuses with its words and finds a name already in the items, which offers Add to its stock instead (the row then reads "Adds to the stock of Test Rice 1kg (GNR-0009) at Test Shop" and takes only How many to add); selling below buying and a group or unit the shop does not have yet are hints, never a block. The sticky bar holds "N ready, M need a look" and Save the list, the one primary action; after a save "18 items added, 2 need a look." and only those rows stay. While a save is not confirmed the rows are locked and Save sends the same list again; offline the list is one entry on the phone with its state, checked by the import when it arrives. Reached from Items (Add many items), the first-run card (Import a list), the catalogue home (Import items) and Quick add ("Adding many? Add them as a list") | `retail.catalogue.manage` and `retail.stock.read` (the stock: `retail.stocktake.commit` at the shop, without which the items are added with no stock) |
| `/staff/retail/transfer` | Move stock: to which branch, items with the price and the source's stock, minus and plus on each line, date, then a row for the note and Clear this form (issue #1508) | `retail.stock.transfer` and `retail.stock.read` |
| `/staff/retail/transfers` | Stock moves from or to the branch; open one; cancel it | `retail.stock.read` (cancel: `retail.stock.transfer`) |
| `/staff/retail/stock-by-location` | Stores and shops: every product in each branch, stores first, a subtotal per role, stock on the way, the combined total (#193); only while `branch_roles` is on | `retail.stock.transfer` and `retail.stock.read` (the API needs only the read; value: `retail.profit.read`) |
| `/staff/retail/in-transit` | On the way: transfers sent and not yet received, the longest wait first; check what arrived and mark received, or take back (#193); only while `transfer_receipt` is on | `retail.stock.transfer` and `retail.stock.read` (receive at the destination, take back at the source) |
| `/staff/retail/valuation` | Stock at price; at cost too with `retail.profit.read` | `retail.stock.read` (cost columns: `retail.profit.read`) |
| `/staff/retail/profit` | Daily profit per branch, with the stock-take difference as its own column (#121) | `retail.profit.read` |
| `/staff/retail/sales-analysis` | Sales analysis: totals by day, week or month, top items as bars, by branch, category, item and seller, slow movers, items with no sale (#149) | `retail.sale.read` (profit columns: `retail.profit.read`) |
| `/staff/retail/margins` | Margins: profit and margin by item and category, items under a margin target, price change impact (#149) | `retail.profit.read` |
| `/staff/retail/stock-health` | Stock health: days of cover, reorder suggestions, slow movers (#414), dead stock, used, damaged and found missing (#149); Damage and use as a share of stock (#822, ADR-127): its own period picker on This month, the hint "Out of the stock that passed through: the stock at the start plus what came in.", per shop a Shop total and each item damaged or used, the highest first, each share in words with the quantities ("Damaged 10%, 5 of 50 piece", "under 1%", "no stock came in to compare with"), kept for offline | `retail.stock.read` (cost: `retail.profit.read`; the damage and use section only with `retail.profit.read`) |
| `/staff/retail/credit-control` | Credit control: what credit buyers owe by age, the overdue list, payments received (#149) | `retail.sale.read` |
| `/staff/retail/evaluation` | What my stock is worth: summary first (#1248, ADR-198), a card per shop and one together, Made so far (period, today, a day over 30 days) over If you sell today's stock (You paid, You can sell it for, expected profit and % over cost); categories and items closed below, read per shop when opened (#149); under the cards the profit drill (#1255, ADR-194): All, year, month, week, day with the trail and `?drill=`, bars like Home's (tap to open, best and worst in words), Gross \| Net (`?profit=`), the statement with a "?" on each line and Customers still owe apart, What these mean closed; each card opens it on its shop (`?shop=`) | `retail.profit.read` |
| `/staff/retail/catalogue` | Items and categories: links to the screens below the session may use | any one of the catalogue screens' permissions |
| `/staff/retail/catalogue/products` | Items: list with search, category and on sale filters; add, edit, change price, price history (#146); the Item code is shown as text on add (the category's next code, made by the app) and on edit (it never changes), never an input (issue #562); Add an item ends with an optional Photo (Take a picture or Choose a photo, sent right after the item is made, issue #617), and Edit shows the photo first, under the name | `retail.catalogue.manage` and `retail.stock.read` (Change price: `retail.price.edit`; cost: `retail.profit.read`) |
| `/staff/retail/catalogue/categories`, `/units` | Add, rename, switch off or on, with the number of items using each; a category shows its code start and next code and opens the category page (issue #493); the add form does not ask for a code start, it shows the one the app makes from the name (issue #562) | `retail.catalogue.manage` and `retail.stock.read` |
| `/staff/retail/catalogue/categories/$categoryId` | One category (issue #493, ADR-081): how its item codes are made, its items, Add an item with the category fixed (no dropdown; the Item code is shown as text, the next code such as BLB-0001, made by the app and never typed, issue #562), Change the code start (items made before keep their codes) | `retail.catalogue.manage` and `retail.stock.read` |
| `/staff/retail/catalogue/suppliers` | Add, edit, switch off or on | `retail.catalogue.manage` and `retail.purchase.create` |
| `/staff/retail/catalogue/buyers` | Credit buyers with what each owes; add, edit name and contact | `retail.customer.manage` and `retail.sale.read` |
| `/staff/retail/catalogue/import` | Import items. Issue #870 (Add many items, FR-RET-93): first the rows, typed or pasted with Paste a list, each with how many there are now at the shop of Stock goes to, and Save the list in the sticky bar, the page's one main action (the import's check of the good rows, then one apply of the rows it passed under the list's key); then From a file, folded away, the CSV file or pasted rows: check first, then add (#146), its Check and Add buttons plain; the tick Let the app make the codes, unticked by default, makes every item's code and leaves out the file's, and a file already checked is checked again when the tick changes (owner decision D45, issue #562) | `retail.catalogue.manage` and `retail.stock.read` (issue #870: as Quick add; administrators only before; the stock: `retail.stocktake.commit` at the shop) |

Sale, usage, stock, stock-take, Move stock, valuation and profit work on the branch chosen in the staff header;
with "All branches" they ask for one branch. Restock takes a quantity per branch the user can see. Stock moves
lists the transfers from or to the chosen branch, or every branch the user may read with "All branches".

**Move stock (#84).** The branch in the header is the one the stock leaves. The destination is chosen from the
user's other branches in `/me` (the API accepts any active branch of the tenant, but the PWA has no tenant-wide
branch list for a branch-scoped user yet). Items are added with the same product picker as the sale screen
(`ProductPicker` in `ui.tsx`, now shared), which shows what the source branch holds, and each line hints when its
quantity is above that. The date starts on today in the business's timezone (#112) and the note is optional. The form keeps its draft and
one `Idempotency-Key` in `sessionStorage` like the sale form, and a refusal for stock shows the plain
`insufficient_stock` message. No cost is shown, except the value at cost on the saved summary for a user with
`retail.profit.read`. Stock moves opens a transfer and offers "Undo this move" (the void) with a reason to a user who may
move stock; the server refuses with `transfer_stock_moved` once the destination has sold, used or moved part of
it, and that message (naming the branch and the item codes) is shown as the server wrote it. A voided move reads
"Undone" and a two-step move taken back before it arrived reads "Taken back", so the two never share a word (issue
#239). Undoing a received move that arrived short sends all of what was sent back to the source, the lost part too;
this is accepted, and the screen says so above the reason and asks for a count at the source afterwards.

Behaviour worth knowing: the sale, restock and usage forms generate one `Idempotency-Key` per draft and keep it,
with the draft, in the tab's `sessionStorage` (per user and, for sale and usage, per branch) for every re-render,
retry and reload, until the server answers with success or the user taps "Clear this sale" (or form, or restock),
which starts a fresh draft with a fresh key (#77). While what was sent
may be recorded, the form says so and Clear asks first, as Sell does (ADR-152 decision 7, #1571); a form without Clear says the same (#1576), and the unchanged form is sent again exactly as it first went. A reload in the middle of a
save therefore posts the same entry once. "New sale" mounts a fresh form with a fresh key. A supplier added inside a restock is kept in the draft once
created, so a retry does not add it twice. Money is integer minor units
(`UGX`, no decimals) and quantities are integer thousandths in the forms, so no float touches an amount. The
totals shown while typing are a preview; the server's response is the receipt.

## Branches, dates and the walk-through fixes (#103, #105, #112)

- **Starting branch (#103).** The branch in use (`useActiveBranch` in `areas/staff/branch-picker.tsx`, switched from the title of
  the top bar since #526) starts on the last
  branch this user chose in this browser, kept in `localStorage` per tenant (the host) and user, read and
  written inside try/catch. Without one it starts on the user's only branch, else the default branch when it
  holds stock, else the first branch that holds stock, and never on a head office without stock while other
  branches exist. "Holds stock" is any quantity above zero in the stock value report
  (`GET /retail/reports/valuation` without a branch), read once for a session with `retail.stock.read`; a
  session without it starts on the default branch as before. The staff area waits for that read (one retry)
  before showing a screen, so a screen never opens on the wrong branch.
- **No stock here (#103).** Stock, Sell and Move stock say "This branch holds no stock. Switch
  branch?" when the chosen branch holds nothing, with a button for each of the user's branches that does.
- **Branch names (#105).** Every branch name the retail screens and the picker print goes through
  `branchLabel` (`auth/branch.ts`): the name alone when the code equals the name ignoring case (an imported
  "GAYAZA Gayaza" reads "Gayaza"), otherwise "Name (CODE)".
- **Dates (#112 items 3 and 9).** The tenant's timezone is not on `/me` or the settings yet, so the forms use
  `businessToday()` in `api/retail.ts`: today in Africa/Kampala, the server's default business zone
  (`BusinessClock`). Move stock's date and Restock's "Bought on" start on it, and Daily profit's range is the
  last seven days ending on it. Before #112 Restock and Daily profit used the UTC date, which is yesterday
  between midnight and 03:00 in Kampala. Usage, sale and stock-take send no date and take the server's.
  Since #667 it is the one helper for today in the whole app: the lending forms, the insights quick ranges and
  the operator screens (`todayInKampala`) take it too, so no screen mixes it with the device's date between
  21:00 and 24:00 UTC. It takes the business's own zone, `tenant_timezone` on `/me`, which the staff shell
  passes to `setBusinessZone` once the profile loads (Africa/Kampala until then, or for an unknown zone).
  `src/api/business-today.test.ts` pins that boundary and guards the app against the device's calendar day: a
  local date part (`getDate()` and the like), a UTC day cut from an instant (`toISOString().slice(0, 10)`,
  `split('T')[0]`, also split across lines), `toDateString()`, a date or time formatted without a `timeZone`
  (`toLocaleString` counts on a `new Date(...)` or with date options), and date-fns on now. A hit that means
  it (a calendar sum on a UTC midnight, a moment of this phone's own) carries `business-day-ok: <reason>` at
  the end of its own line or alone in a comment on the line above; an empty reason does not count. The same file
  finds a date or number formatted with the browser's language where the formatter is called (no language, `undefined`,
  `'default'`, `navigator.language`); a language that comes in a variable, an array or a function it does not find. The staff
  screens show the business's own moments (approvals, payments, reports, notifications, feedback, referrals,
  SMS, price history, cash times) in `businessZone()`. The operator area keeps Africa/Kampala or the operator's
  own clock, since it spans every business, and the mock server is not scanned (its today is `businessToday`).
  `business-zone.dom.test.tsx` draws the real staff shell for a business in Africa/Lagos at 22:30 UTC and checks
  that Insights' To and a savings statement's last day are the 28th.
  Since #670 the zone goes back to Africa/Kampala on sign out and when the staff shell unmounts. A repayment,
  disbursement or investment funding draft notes the business day it was started; read back from the tab on a
  later day its date starts again from today (a date after today becomes today), keeping the amount and the key,
  and the form says the date is now today. A draft whose key was already sent (the form marks it as it posts) is
  never changed, so a retry after a lost answer posts the same body under the same key once; restored on a later
  day, it says above the form "This repayment was sent on 28 Oct 2026 and may already be saved. Send it again to
  check." with its own kind and day.
  Since #672 the line that the date is now today goes once the date is changed, and a sent draft's date field has
  no latest date, so a date after today (sent from a business in a zone ahead) does not stop the retry that posts
  it as it went. The shell sets the zone as it draws and again in an effect whose cleanup forgets it, so
  StrictMode's mount, unmount and mount ends on the business's zone.
  Since #674 a draft restored with its key already sent and dated after today takes that date as its latest, so the
  retry goes but the date cannot be moved later; any other draft's latest is today, also once it is sent from the
  form. A successful post, or Clear this form, takes both lines and that later latest date away, so a fresh form
  shows neither. A zone that only changes goes straight to the new one, with no moment on Kampala; only leaving the
  shell goes back to Kampala.
  The guard also counts `toLocaleString` on a name the file declares as a Date (`x = new Date(...)`, `x: Date`)
  and date-fns on `Date.now()` or `now`; it reads brackets, comments and reasons with strings blanked, so a
  bracket or URL in a string does not throw off a call's options and a reason counts only in a comment. Its known
  limits (a Date it cannot see by name, a template literal with `${...}`) are listed at the top of the guard.
- **Stock moves (#112 item 1).** A row reads the date ("6 Oct 2026", on one line), "From X to Y", the item
  count with the first two item names, and "by you" for the user's own moves; tapping it opens the move. The
  API gives a transfer no number of its own and `created_by` is an id, so no number or other name is shown.
  Since #798 the rows sit under one header per month ("November 2026", "12 moves"), open while 30 or fewer are
  loaded and closed above that, and Show more moves loads the next 50.
- **Move stock hint (#112 item 2).** A line above the source branch's stock says "Only N piece in stock at
  this branch.", the words of the sale screen, and Move stock stays disabled; a refusal from the server still
  shows as the plain `insufficient_stock` message.
- **Restock saved (#112 items 10 and 11).** The confirmation names the supplier, the restock number
  (`purchase_no`) and date, and lists each line whose sell price changed ("sell price changed from X to Y")
  and, for a user with `retail.profit.read`, whose cost changed.
- **Daily profit and stock-takes (#112 item 8, decided in #121).** The report counts sales, their cost, usage and
  damage reports, and the net stock-take difference as its own column "Stock-take difference" (negative for a
  loss, positive for a gain, at cost, on the day the stock-take was committed), included in the profit. It is the
  same figure the ledger holds in `stock_shrinkage`.

## Look and navigation (#95)

The screens draw with the shared design layer (`docs/ui/design-system.md`); their own classes
(`.rt-card`, `.rt-row`, `.rt-total`, `.rt-flag`, `.rt-primary`) are styled in `src/app/ui/retail.css`.
The inline `<style>` element the screens used to render (`RetailStyles`) is gone: the production CSP
(`style-src 'self'`) refused it, so on a server the screens had no styles at all. `RetailStyles` stays as
a no-op export.

- The retail home (issue #1026, ADR-143) shows every shop screen the session may use as a plain list first (`Card` and
  `RowList` of `ListRow`: title and one-line hint, no icon, no tile grid), grouped like the staff menu: Sell and sales,
  Stock, Buying, Money, Reports, Controls (`HOME_GROUPS`, `homeGroupOf` in `retail/permissions.ts`), then the owner's
  dashboard (or a seller's own sales): a tap on the Retail tab shows the list without scrolling past figures first. The
  wholesale tools' screens keep their own Wholesale heading after the groups, unchanged (issue #424). The catalogue tiles
  (`TILE_ICONS`) are unaffected: Catalogue is still a tile grid of its own, one level down.
- The staff menu lists the shop's pages in groups (issue #564, ADR-086): Today (Sell, Orders with the open count),
  Stock (My stock with "N low", Prices and stock since issue #1384, Buy stock, Count stock, Move stock, Items and
  categories) and Money (Cash book, Expenses,
  Customers who owe, What I owe suppliers, Shop savings, Advances), then Retail under Business (named Reports before issue
  #1026), which opens this retail home with the figures and every shop page. Each row shows only when the session may use
  its page, with no cap (the five retail shortcuts of issue #455 and the Retail item they hung under are gone). On a phone
  the bottom tabs hold the daily jobs (issue #539): Sell, My stock (with the count of items low on stock), Retail (in
  Buy's old place since issue #1026, shown for anyone who may use any retail screen; Buy stock is its Buying group's first
  row), Money and More, each shown only when the session may use it, and the sale's sticky total sits on top of them. Money
  opens with four big tiles, Add banking, Add savings, Add expense and New advance, each straight to its entry page and shown only to who may
  record it (issue #1276, ADR-200), then the list of money pages; the
  menu button at the top left opens the same menu as the laptop's sidebar.
- Tables sit in a `.table-wrap` that scrolls sideways inside its card on a phone, with a shadow on the
  side that has more columns; quantities and money are right-aligned in tabular figures.
- Forms end with the main action full width. On Sell, Buy stock, Move stock and Usage, Clear is the last of the folded rows above it
  (issue #1508); on any other form a secondary action stands under it.
- Choice rows (payment method, usage kind) are full-width 44px tap targets.

## Permission gating

`retail/permissions.ts` is the one place that maps screens to the permissions the API routes declare, read
from `/me`. The Retail menu entry shows when the user holds a retail permission (`/me` does not list modules
yet; if it carries `modules` later, it is honoured). A user without `retail.profit.read` sees no profit menu
entry, no cost column, no cost hint and no profit line, and the server never sends those fields (they are
absent from the body, not null). Stock value is a stock read, so a sales user sees it at selling price only. The
API stays the authority.

## Errors

`src/api/retail-errors.ts` maps the problem `code` to plain words: `insufficient_stock`, `price_below_cost`,
`idempotency_key_reused`, `idempotency_in_progress`, `idempotency_key_missing`, `permission_denied`,
`module_not_enabled`, `branch_required`, `sale_voided`, `stocktake_committed`, `transfer_voided`, `payment_exceeds_balance`, expired
sessions, and the field messages of `validation_failed`. A code it does not know shows the server's own message,
so a new refusal (for example a price floor code spelled differently) is never hidden.

A sale line's quantity is the kit's Stepper (issue #520): minus and plus either side of the number, from 1 up, and the
number can still be typed (1.5 for a part of a kilo). Minus and ArrowDown never go below 1, so on 1.5 kg minus gives 1, and
below 1 (a typed 0.5 kg) minus is greyed out and ArrowDown does nothing: a part below 1 is typed, never stepped to. This is on
purpose, not a fault. The Stock screen's All items, Out of stock and Low stock, and every other
row of pick-one buttons in the retail screens, is the kit's Segmented control.

The sale form also gives early hints that only save a round trip: a quantity above the branch balance, and a
price not above cost (below it on a line priced from a price list, issue #1787) when the cost is known (only with `retail.profit.read`; for anyone else only the server can
refuse a price). The server refuses both itself, always: overselling is refused with `insufficient_stock` (there is
no setting, ADR-020 decision 4, #64) and a price at or below cost with `price_below_cost` unless the caller holds
`retail.price.below_cost` (#64). The hints only save a round trip; the server stays the authority.

## The mock switch

`VITE_RETAIL_MOCK=1 npm run dev` (in `frontend/`) serves fabricated products, branches and balances from
`src/api/retail-mock.ts`, signs in a fake user (no backend needed) and runs every screen. Any value other than
empty, `0` or `false` turns it on; leave it unset for the real API. `VITE_RETAIL_MOCK_ROLE=sales` gives the sales
role; the default is admin. `retail-mock.ts` is imported dynamically only when `VITE_RETAIL_MOCK` is set at build
time, so a production build contains none of it (#77: `npm run build` without the flag emits no mock chunk and no
mock data). The mock returns the real response shapes, omits cost and profit without
`retail.profit.read`, replays a repeated `Idempotency-Key`, refuses a reused key and a sale above the balance
with the server's codes, and updates prices on a restock. It also moves stock between its two fabricated branches,
refuses a transfer above the source's balance (`insufficient_stock`) and a cancel once the destination no longer
holds the stock (`transfer_stock_moved`), and lists and opens transfers; the mock admin holds
`retail.stock.transfer`, the mock sales role does not. The vitest suites use it as the test adapter.

## Verification (#65)

Against the real API: the stack was brought up as in `AGENTS.md` (PostgreSQL, migrate, API, web, proxy), with
the fabricated `demo` tenant from `make seed`, then a fabricated retail tenant created through the platform API
as in `docs/runbooks/onboard-tenant.md` (retail module on, admin with TOTP, a sales user with the `retail_sales`
role at the head office, a second branch, four products with opening stock). A scripted headless Chromium at
360px wide drove, as admin: sale (cash and credit), the stock and price-floor hints, restock with a second
branch, usage, stock view, stock-take with commit, valuation and daily profit; and as the sales user: sale
without a profit line, stock and valuation without cost, no Restock, Stock-take or Profit entry, and "no access"
on those URLs. Every retail response seen by the sales session was checked for the words cost and profit
(none). A sale refused by the server after the form had been filled (stock sold meanwhile) showed the plain
message, and the codes `insufficient_stock`, `idempotency_key_reused` and `permission_denied` were seen from the
real server. No page overflowed sideways. Screenshots and the script are not committed.

Sandbox notes: Docker Hub answered 429, so base images came from `mirror.gcr.io` and were retagged locally, and the
image builds cannot trust the egress proxy's CA, so the API jar was built on the host and wrapped in local images
outside the repository. That run predates the price floor (#64).

## Verification on the integrated branch (#71)

The walk was repeated against the combined backend (loan PRs, retail R1 to R4, #64, #68 and the importer) with
the same shape of stack: `docker compose up --no-build` with the API image wrapping the jar built by `mvn verify`
and the web image wrapping `npm run build`, both built on the host (outside the repository), and a fresh fabricated
retail tenant created with `deploy/sql/create-tenant.sql`, `platform_set_tenant_modules` and
`deploy/sql/invite-tenant-admin.sql` (admin and a `retail_sales` user at the head office, both with TOTP, a
second branch, four products counted in by stock-take). A Playwright script drove Chromium at 360px; 38 of 38
steps passed, among them:

- the admin flows above (cash and credit sale with the profit line, stock and price-floor hints, restock to two
  branches, usage, stock with cost, stock-take commit, valuation, daily profit);
- the sales user's tiles, "no access" on Restock, Stock-take and Daily profit by URL, a sale without profit, and
  stock and valuation without cost; none of the 20 retail responses that session received carried cost or profit;
- **price floor:** the sales user, who does not see cost, entered 3,500 and 3,499 for an item costing 3,500; the
  form allowed it, the server answered 422 `price_below_cost` without the cost in the body, and the form showed
  the plain message; 3,501 was accepted;
- **oversell, default tenant settings:** the form was filled with the whole branch balance, another till sold one
  unit, and Save was refused with 422 `insufficient_stock` and the plain message; the balance stayed at zero or
  above;
- no screen overflowed sideways at 360px.

A TOTP code is accepted once, so a script that enrols and then signs in must wait for the next 30 second window.
The script and its screenshots are not committed.

## Verification of stock transfers (#84)

The same shape of stack (`docker compose up --no-build`, the API image wrapping the jar built by `mvn verify` and
the web image wrapping `npm run build`, both built outside the repository), migrated to V22, with a fresh fabricated
retail tenant created with `deploy/sql/create-tenant.sql`, `platform_set_tenant_modules` and
`deploy/sql/invite-tenant-admin.sql`: an admin with TOTP, a `retail_sales` user at the head office, a second branch
`BR2`, two products counted in at the head office. A Playwright script drove Chromium at 360px; 35 of 35 steps
passed, among them:

- the admin sees Move stock and Stock moves; the form names the source branch and the picker its stock; three
  units move from head office to `BR2` and the summary shows the branches and the value at cost; both balances
  moved;
- a quantity above the source's balance shows the hint and disables Move stock;
- **refusal:** the form was filled with the whole balance, another till moved one unit meanwhile, and Move stock
  was refused with 422 `insufficient_stock` and the plain message; nothing moved;
- Stock moves lists both transfers; cancelling the first moves the stock back; after `BR2` sold what the second
  brought, its cancel is refused with `transfer_stock_moved` and the server's message naming `BR2` and the code;
- valuation at cost equals the stock left at cost, unchanged by the moves;
- the sales user has no Move stock tile, gets "no access" on its URL, sees transfers without a cancel form or any
  cost (no retail response to that session carried cost), and the sales column gets 403 on `POST /retail/transfers`;
- no screen overflowed sideways at 360px.

The script and its screenshots are not committed.

## Verification of the walk-through fixes (#103, #105, #112)

The API jar from `mvn package` ran on the host against the compose PostgreSQL (migrated to V22) with the
`dev` profile, and both bundles (`main` and this branch, `npm run build`) were served with a small static
server that proxies `/api` with the Host header kept, so `shop.localhost` resolves the tenant. A fabricated
tenant "Sample Shop (fabricated)" was made with `deploy/sql/create-tenant.sql`, `platform_set_tenant_modules`
and `deploy/sql/invite-tenant-admin.sql`, with branches HQ Head Office, SECOND Second Shop, TOWN Town and MKT
Market Kiosk, three products restocked to the three shops only (the head office holds nothing) and one move
from Town to Second Shop. A Playwright script drove Chromium at 360px and 390px; 43 of 43 steps passed
(`docs/ui/design-system/walkthrough-fixes/walk-log.txt`, screenshots beside it):

- after signing in with TOTP, a reload of `/staff/retail/stock` stayed signed in, and a new tab holding only
  the refresh cookie opened signed in, on `main` and on this branch;
- on `main` the picker started on "HQ Head Office" (no stock) and listed "SECOND Second Shop"; on this branch it
  started on "Market Kiosk (MKT)", listed "Town" for the branch whose code is its name, said "This branch holds
  no stock. Switch branch?" on the head office, switched with the button and kept the choice over a reload;
- the stock moves row read "2026-10-06" over two lines then ": TOWN Town to SECOND Second Shop, 2 items" on
  `main`, and "6 Oct 2026 / From Town to Second Shop (SECOND) / 2 items: LED bulb 9W screw, Socket double, by
  you" on this branch, and opened the move when tapped;
- Move stock's date was empty on `main` and today's date on this branch; with 50 of an item the branch held
  12 of, both disabled Move stock, `main` saying "Only 12 piece at the branch you are moving from." and this
  branch "Only 12 piece in stock at this branch.";
- no page overflowed sideways.

## The parity pass (#145, #144)

`docs/specs/retail-ui-parity.md` lists every AppSheet view against its screen. What this pass added:

- **Categories.** Stock has a Category column and a category select ("All categories"); search matches the
  category text; the sale, restock, usage, Move stock and stock-take pickers show the category as a small grey
  label (`CategoryLabel` in `ui.tsx`) and search it. The API: `category_id` and the category on stock rows,
  `query` matches the category name on stock and products.
- **Expected profit.** Stock value shows Expected profit and Profit % (over cost, from `expected_profit_bp`) in
  the total, per item and per branch, and a By category table; all of it only with `retail.profit.read`, since the
  server sends none of it otherwise (the same rule as cost, PR #78). Without that permission the screen shows the
  prices and the By category table at selling price only.
- **All branches (#144).** With "All branches" in the Branch box, Stock calls `GET /retail/stock/all-branches`:
  a column per branch, a Total, the Negative flag on each cell; below 720px (`useIsPhone`) each item is a card
  with the total and a Show branches button. Stock value adds a By branch table (the server's branch totals) and
  names the branch on each item row; Daily profit adds a By branch table and sums the days across branches. The
  write screens (sale, usage, stock-take, Move stock; Restock already chose its branches per line) still need one
  branch, and now say "Choose a branch to continue:" with a button for each of the user's branches.
- **Out of stock and Low stock.** Tabs on Stock (`stock_level=out|low`): out is zero or less, low is at or below
  the item's minimum (the branch's own, else the one for every branch) or 10 or fewer without one (issue #830), and so includes
  out of stock. Both keep only items the branch has held (issue #490, ADR-077). The threshold is a constant in the
  API (`StockService.LOW_STOCK_MILLI`, ADR-029); in All branches an item is low when it is low at any listed branch and out
  when its total is zero or less. The hints say
  "Items you have stocked with none left, or less than none." and "Items you have stocked that are at or below their
  minimum, or 10 or fewer without one, including those out of stock."; the dashboard's Low stock figure says "at their
  minimum, or 10 or fewer without one".
- **Credit sales and All sales.** Two screens on the sales list API (new filters `payment_method`, `product_id`,
  `buyer`, `status`, `newest_first`), linked from the retail home. A card shows the buyer, date and amount; a
  credit sale adds the due date, what is still owed and a state badge (Paid, Part paid, Unpaid, Overdue; the
  words carry the meaning). Tapping a sale shows its lines. Profit shows only when the server sent it.

### Verification of the parity pass

The same shape of stack as the walkthrough fixes (real API on the dev profile, the built PWA, headless Chromium, a
real sign-in with TOTP) on a fabricated tenant with three branches, five categories and twelve products
(`docs/ui/design-system/parity/`, with a README). Stock, Stock value, Daily profit, Credit sales, All sales and the
write-screen branch message were opened at 360px and 1280px with "All branches" and with one branch: no screen
overflowed sideways, and the first pass led to these changes: on a phone the category sits under the item name and the
cost and usage of a day under its name (so quantity, price, sales and profit stay in view), Stock value's headline
is a two column table instead of large wrapping text, branch and category totals are one card each on a phone, and a
sale in a list is a card with an Open button instead of a blue link-like row. The backend suite (`mvn verify`: 119
unit and 330 integration tests, including `RetailParityIT`) is green.

## Catalogue management (#146)

A shop keeps its own lists without an operator. The retail home has a **Catalogue** tile when the session may use any
of the screens under it; the Catalogue home lists only those it may use (a sales user, who holds
`retail.customer.manage`, sees Credit buyers alone). `retail/permissions.ts` holds the permissions of each
(`CATALOGUE_LINKS`); the API stays the authority.

- **Items** (`catalogue-products.tsx`): the list takes search (code, description, category), a category and a
  "Items on sale, switched off, all" choice, 50 at a time with "Show more items". A card shows the code, category,
  unit and selling price, and the cost only with `retail.profit.read`. Add and Edit change code, description,
  category, unit and whether the item is on sale (`PATCH` under `If-Match` with the version just read, so a change
  by someone else is refused with a plain message). Prices are never edited there: **Change price** (with
  `retail.price.edit`) takes a new selling price, a cost price only with `retail.profit.read`, and a required
  reason; it warns, without blocking, when the selling price is not above the cost the user can see, and the server
  accepts a price at or below cost (the price floor is enforced when a sale is made, `price_below_cost`, unless the
  seller holds `retail.price.below_cost`), so the form only warns, and only when the user may see profit. Under the form, the **price
  history** of the item lists each change with the date and time in the business's time zone (`showWhen`,
  Africa/Kampala like `businessToday`), what changed, why, and the cost only when the server sent it. A new item
  asks for a selling price; its cost is asked only with `retail.profit.read` (else 0, and a restock sets it).
- **Categories and Units** (`catalogue-lists.tsx`, one component twice): Add, Rename, Switch off or Switch on (issue #830: the
  buttons say Delete, asked first, and Bring back; a deleted row is hidden until Show deleted),
  with "Used by N items". Nothing is deleted. A switched-off row stays on the items that use it and is not offered
  for a new item (the server refuses it with 422 `inactive_category`, `inactive_unit`). A switched-on unit also has
  Usual pack (issue #637), offered unless another unit's usual pack counts it (one level only): a Sheet
  (`unit-usual-pack.tsx`) with It holds (units that are not packs themselves; with none, the kit's EmptyChoice and Add a
  new unit), How many in one, Used for (Segmented, `PURPOSES`), Save and Remove usual pack; items keep their packs.
- **Suppliers and Credit buyers** (`catalogue-people.tsx`): Add and Edit name and contact; a supplier can also be
  switched off (it is then refused on a new restock). Credit buyers show what each owes on credit sales in the
  branches the user may read (`balance_minor`). The contact is shown as typed and is not written to the audit log.
- **Import items** (`catalogue-import.tsx`): choose a CSV file or paste rows (comma, semicolon or tab separated; a
  spreadsheet paste works). **Check the file** runs a dry run and lists each row as Add, Skip (the code exists, or
  repeats in the file) or Problem with a plain message; **Add N items** appears only after a clean check of the text
  as it stands now. A file with a problem row adds nothing. Adding again skips everything already there. The cost
  price column is accepted only with `retail.profit.read`.
- **Messages.** Every save shows a green on-screen message (`Success`, `role="status"`) and a toast above the
  bottom bar (`useToast` in `ui.tsx`, four seconds, hidden from assistive technology since the on-screen message
  carries the same words). There was no toast helper in the app before this (only the `.toast` style), so
  `useToast` is the first and the other retail screens do not use it yet. Refusals use the existing `Problem` alert
  with the server's plain message.

### Verification of the catalogue screens (#146, #121)

The real stack as in `docs/ui/design-system/catalogue/README.md` (API jar from `mvn verify`, V28, the built PWA, headless
Chromium at 360px and 1280px, a real sign-in with TOTP, a fabricated tenant with three branches): the walk added, edited,
switched off and re-priced items, renamed and switched off categories, added and edited a supplier and a credit buyer, checked
and applied an item import and opened Daily profit. No screen overflowed sideways. It found one defect, fixed with a test: the
price history crashed on the `null` the server sends for a first price. The price edit accepts a price below cost (the floor is
enforced on a sale), so the form warns instead of refusing. A shop that counts in its opening stock with a stock-take will see
that stock as a stock-take difference, and so as profit, at cost, on that day: bring opening stock in with a restock instead.

## Analytics screens (#149)

The analytics pass is reports only, on existing data (`docs/sdd/07-api-design.md` section 7.11.20, `GET /retail/reports/...`).
Each screen is a date range (the last 30 days, at most 366, checked on the screen as the server checks it), a
"Rows to show" choice (the `top` limit of every list) and its own few choices, then sections. They share
`analytics-ui.tsx` (date range, choice, section, `Bars`, `Sparkline`) and read through `api/retail-analytics.ts`.

- **Phone first.** A table with a name and one or two figures; on a phone a second figure goes under the first or into
  the grey line under the name (a profit under the sales, the quantity and margin under an item), because two money columns
  of seven digits do not fit in 360px. A price change, a shrinkage line and a number of stat tiles are cards on a phone.
  Dates are written year first (2026-10-07) so they sort as they read.
- **Drawn, not charted.** The top ten items are `Bars` (a track and a fill as inline SVG, scaled to the largest), the
  sales over time and the 7 and 30 day trend are `Sparkline` (a polyline). Both are decoration beside the figures, which are
  always in text, and have no inline style: the colours are classes on the tokens (`.bar-fill`, `.spark-line` in
  `retail.css`). No chart library.
- **Profit is only what the server sent.** Every profit, margin and cost column is drawn when its field is in the body
  and not otherwise. The component tests strip those keys the way the server does and check that no word of cost, profit or
  margin is left on the page. Margins and What my stock is worth need `retail.profit.read` as a whole and the other screens show
  their profit parts only for it.
- **The retail home is the owner dashboard (#149 step 6).** Today (sales, cash and mobile money, credit, profit), the 7
  and 30 day sparklines, stock at price and at cost with the out of stock and low stock counts, and a table by shop; the
  tiles of the screens follow, each only with its permission. For an owner (a profit reader) the dashboard comes first. For a
  seller the tiles come first (Sell is one tap away) and the sales and stock parts follow. Two dashed slots,
  "Banked against expected" and "Savings", were placeholders for the cash book until the range of #428 filled them.
- **The home follows one range (#428, ADR-060).** A row of buttons under the heading: Today, 7 days, 30 days, This year,
  1 year, All and Choose days (the one days sheet, From above To and Show these days, issue #988; at most
  366 days and none after today, checked before asking). The choice is kept per
  person in this browser (`bms.homeRange.<host>.<user>`), 7 days at first. Under it: one quiet line that says what every change
  is set against ("Compared with the 7 days before", "Compared with yesterday", "Compared with the 30 days before"; #732); the
  total of the range in large type with its change in words, "Up UGX 300 (12%)", "Down 20 (95%)" or "No change" (green up, red
  down, with an arrow, in tabular figures; a screen reader also hears what it is compared with on each line); the chart,
  320 by 150 in SVG, the range as a line and the period before dashed, a step picked by hover, tap or the arrow keys and read out
  under it ("Wed 21 Oct UGX 3,600 (before: UGX 1,500)"); then cards for the number of sales, average sale, profit (profit
  readers), money collected and on credit now (`on_payment`), busiest day, best shop, best seller and top salesperson (profit
  readers), each with its change; links to Sales analysis and All sales; the shops in the range with the period before; the stock
  now (it does not follow the range, and says so); and, for a person who closes the till, the cash book of the range (banked,
  expected to bank, savings set aside, expenses) up to 31 days, with links to the Cash book and the Banking report. A seller's
  Your sales card has the same row and chart from their own sales only. The home tour (version 3) has the step on the row.
- **What my stock is worth says what it is.** The page opens with "an estimate from today's prices and the last 30 days
  of sales; not a forecast or a promise" (the server sends the same sentence as `note`), and repeats it at the end.
- **Credit control** counts days from the due date; a sale with no due date counts as not yet due, as the line under the
  title says.

### Verification of the analytics screens (#149)

The real stack as in `docs/ui/design-system/analytics/README.md` (API jar from `mvn package` at V28, the built PWA served
by a small static server that proxies `/api`, headless Chromium at 360px and 1280px, a real invitation, password and TOTP
sign-in as the tenant administrator): a fabricated tenant with three shops, fifteen items in four categories, 44 days of
sales by three sellers (cash, mobile money and credit), restocks, usage and damage, a stock-take that found two items
missing, three price changes with sales after them, and credit sales part paid. All six screens (and the home) loaded
with no console error and no failed request; none overflowed sideways at either width. The first pass found and fixed:
tables with a sales and a profit column cut off on a phone, the price change table (now a card each), the dead stock
and shrinkage tables, a "Biggest amount first" choice cut short, the By shop table beyond the column on a wide screen
(the home is the wide column when it carries the dashboard), and "1 reports". Not walked: a seller session (its
screens are covered by the component tests and the API tests for the permission and the profit gating).

## The cash book screens (#147)

Savings, Banking, Banking report, Expenses, Expenses report, Expense lists, Cash withdrawals, Advances and Cash
summary, each shown only with its permission (`docs/specs/retail-cash-book.md`). A real-stack run: the API on
the dev profile over PostgreSQL migrated to V34, the PWA from the Vite dev server, headless Chromium at 360px and
1280px, a real sign-in with TOTP, on a fabricated tenant ("Sample Shop (fabricated)", one head office, three
products, five days of cash and mobile money sales, a cash restock, expenses, savings, two bankings, a
withdrawal and an advance with a repayment). The cash book screens were opened at 360px and 1280px and none
overflowed sideways; only ten captures are committed in `docs/ui/design-system/cashbook/` (not every screen at both
widths: see its README), and the script is not committed. Notes:

- The savings, banking and expenses screens follow the sale screen: one branch from the Branch box
  (`BranchRequired` otherwise), the date in the business time zone, a success message and a toast. The toast is
  its own small helper in `retail/toast.tsx`; the catalogue screens (#146) added `useToast` to `retail/ui.tsx`
  meanwhile, and the two should be reconciled.
- A caller without `retail.profit.read` sees the day's total sold and "Cash expected" only: no savings amount,
  suggestion, profit, cash purchases, net expected amount, difference or running unbanked total, and the savings
  form sends no amount.
- Banking with the Owner's savings switch on (issue #814, ADR-115 decision 11): a person who banks without
  `retail.profit.read` (the Till role) sees "Cash expected", "Savings set aside" and "Expected to bank" with the
  hint "Cash expected less the savings set aside.", and the amount banked is filled with Expected to bank less
  what is already banked that day. Stock bought with cash, the difference and the flag stay hidden. The server
  sends these lines; the form only shows what the answer carries, online and from the read kept on the phone.
  When the savings are more than the cash expected, Expected to bank shows 0 with the plain line "Savings are
  more than the cash in the till today." and the amount is filled with 0, never a negative amount. The read kept
  on the phone goes once the Owner turns the switch off (issue #847).
- The bottom bar now carries Retail plus up to five shortcuts in the pilot's order (Sale, Banked, Savings,
  Expenses, Advances), so an administrator's bar no longer shows Stock and Restock; both stay on the Retail home.
  Six items still fit at 360px.
- The receipt photo is skipped: the frontend has no documents upload client yet.
- The savings report endpoint (`GET /retail/reports/cash/savings`) is built but has no screen; the savings
  records list covers it. CSV export of the reports waits for the report runs.

## Retail settings and branch roles (#192, ADR-033)

The administrator's two screens for the trade capabilities, and the rule every capability screen follows.

- **Retail settings** (`/staff/retail/settings`, tile "Retail settings", `core.settings.manage`): the profile as a
  choice of Shop or Trade, and a switch for each of the eight features. Choosing a profile writes its preset over
  the switches (Trade: branch roles, pack sizes, price lists, customer accounts, returns, received transfers;
  documents and purchasing stay as they are, spec 1.2) and every switch stays editable. "Review changes" reads the
  change back in words (the features a preset switches on, the features switched off and that their data is kept);
  "Confirm" sends `PUT /retail/settings/capabilities` with the settings version as `If-Match`, and the server audits
  the old and new values. Afterwards `/me` is read again, so the menu follows at once. A feature whose pages are not
  released yet says so; it can be switched on and changes nothing visible.
- **Branch roles** (`/staff/retail/branch-roles`, tile "Branch roles", `retail.branch_role.manage`): one choice per
  branch (shop or both). A Store is shown as "Store: keeps stock, does not sell" with a link to Branches, where it is
  marked and unmarked (ADR-104); it has no choice here. It exists only while `branch_roles` is on.
- **The rule** (`SCREEN_CAPABILITY` in `retail/permissions.ts`): a screen of a capability is offered, in the tiles,
  the menu rows and the route gate, only while `/me` lists the capability, whatever permissions the user
  holds. A screen not listed there behaves as before capabilities existed, so a shop (every capability off) sees the
  same menu as today plus, for the administrator, the Retail settings tile. A later slice adds its screens to that
  map, sets `ready` for its capability in `retail/capabilities-state.ts` and adds its tour; `capabilities.test.tsx`
  fails if a ready capability has no tour.
- **Tours**: a tour with a `capability` starts by itself once, the first time a user it is for signs in with that
  capability on, after the first-run tour; a dismissal is for good and a new version shows once more. The Retail
  settings page has a page tour in Help. Built: the branch roles tour.

## Credit sales: when they count (#340, ADR-043)

- **Retail settings** gains one question under the features: "When does a credit sale count as income and profit?", two plain choices (When the sale is made, today's way and the default; When the buyer pays). A different choice is read back in words and confirmed before it is saved; the server audits it. The rule is one way: it starts the next day, a pending change can be cancelled by choosing the first answer, and once it has started the first choice is off and the page says "This rule cannot be switched off once it has started. Ask Rincol support." The page tour has a step for it (page tour version 3).
- **Payment date.** On a credit sale the server marks `counted_when_paid` (the later of its date and the day it was entered is on or after the first day of the rule); only then is the payment form's date fixed to today, and the date sent is always today, whatever a stored draft holds. A payment on account is dated today in the same way when any open sale it would pay is marked. A sale entered and dated before the start keeps a free date.
- **Profit and home figures** read the when-paid way once the rule has started and a report holds a day from the start on or a credit sale counted when the buyer pays; a report of earlier days keeps the plain layout, exactly as before. Received is the money recorded as collected on the day it was entered, by any method: sales paid at the sale and every payment recorded on a credit sale, old ones and imported ones included (not a claim that it equals the drawer). The credit profit tile leaves imported credit sales out. The report table has a Received column beside "Counted for profit", and a tile "Net credit profit counted at the sale" (from credit made before the rule started, after returns; in the profit, not taken off Received) when there is one. They say when the rule starts in one line (`credit_recognition_starts_on`).
- **Home cards** under "When the buyer pays": Sales today (everything sold, credit included, with the count), Money collected (money recorded as collected today by any method, less money paid back, payments on earlier and imported credit sales included), On credit (what buyers still owe and how many sales, with a hint that it is not profit) and Profit today (from the money received). The 7 and 30 day tiles keep Sold and add Received. With the default the cards are exactly as before.
- **Daily profit** under "When the buyer pays": Received (the cash) and "Counted for profit" are two columns, Sold is a column and a headline figure beside them, On credit now is a headline figure, and the profit line says it is from money received when nothing was counted at the sale. The savings screens read the same profit.

## Trade screens (#193, ADR-033)

Two screens and a changed one, all behind a tenant capability that `/me` lists as `module_capabilities.retail`;
with every capability off the menu, the tiles and every screen are today's (`trade-stock.test.tsx` proves it).

- **Stores and shops** (`/staff/retail/stock-by-location`, capability `branch_roles`). A wide screen draws a column
  per branch under its role (stores, then shops, then both), a Subtotal column where a role has several branches,
  then On the way and Combined; a phone draws a card per product with the combined total, a line per role and what is
  on the way, and a button that opens the branches. The stock on its way is in neither branch's count, so Combined is
  the balances plus that column. Value at cost, by role and combined, shows only with `retail.profit.read`.
- **On the way** (`/staff/retail/in-transit`, capability `transfer_receipt`). One card per open dispatch: the route, the
  date and how long it has waited, the item count with the first two names, and the value at cost with profit read.
  Since #798 the card opens on that summary, and its forms open on a tap, one at a time, with Close to fold them away.
  Where the user may act at the destination the card has the plain button "Check what arrived", which opens the items
  and the form (each item prefilled with what was sent; less than sent is allowed and says it is written off as a loss;
  more than sent is refused before the server is asked) with "Mark as received"; where they may act at the source it
  has "Take this back", which opens the reason. A user holding the permission at neither sees the summary, with Show
  every item when more than two moved. Someone who may see profit in every branch also sees whether the books agree with the list.
- **Move stock** says "Send stock" while `transfer_receipt` is on and tells the user that the other branch counts it
  once they receive it. **Stock moves** shows "on its way", "received" or "received, some short" (less arrived than was
  sent), "taken back" (the source cancelled it) and keeps "cancelled" for a void; a received or completed move can be
  cancelled as before, a move on its way is taken back from On the way.
- Tours: page tours for both new screens start only from Help, for a user who holds the permission on a tenant with the
  capability on (`tours.ts`, `tours.test.tsx` renders each anchor).
- The mock (`retail-mock.ts`) answers the same shapes; `setMockTransferReceipt(true)` and `setMockBranchRoles` switch the
  two capabilities for tests and `VITE_RETAIL_MOCK` sessions (`retail-two-step.test.ts`).

## Breadcrumbs and category groups (issue #240, FR-UXN-01 and FR-UXN-02)

Frontend only: no API, schema or permission change.

**Breadcrumbs.** One trail under the staff bar on every staff screen, drawn once by the staff layout
(`StaffBreadcrumbs` in `components/breadcrumbs.tsx`). It is not a second map of the app: each route in
`app/router.tsx` has a `crumb` label in its static data (`retailScreen(path, label)`,
`lendingScreen(path, label)`), and the trail is the labelled routes whose path is a prefix of the open one, for
example Home / Retail / Catalogue / Items. A new route gets its place by declaring a label;
`breadcrumbs.test.tsx` fails when a staff route has none.

- A routed detail page names its crumb after the entity the screen already loads (`useCrumbLabel`: loan,
  investment and savings account numbers) and shows the generic label while it loads. Nothing is requested for
  the name.
- A detail view inside a screen adds a last crumb (`useCrumbTail`): the open sale ("Sale <number>"), the open
  stock move, the item being edited or priced, and the whole-business stock view ("By location", the stock
  screen with All branches chosen). Where the screen can go back, its own crumb becomes the button that does.
- Markup: `<nav aria-label="Breadcrumb">` with an `<ol>`; the last item is a `<span aria-current="page">`, not a
  link. Labels longer than 16rem are cut with an ellipsis (the full text is the title). Below 720px the trail
  collapses to "Back to <parent>" and the current page.

**Category groups.** Stock per branch, stock across branches (table, and cards on a phone) and the catalogue
items group by category (`retail/category-groups.tsx`). The item pickers no longer do: since issue #534 they
list matches only while something is typed (see "Item pickers" below). The low and out of stock lists are the same Stock screen with its level filter,
so they group too.

- A header per category (a button with `aria-expanded` and `aria-controls`) shows the count and, on the stock
  lists, a subtotal: the quantity when every item of the group has the same unit, and what the group holds at
  the selling price. The catalogue shows the count only. Expand all and Collapse all sit above
  the list.
- Categories are A to Z; items without one are in "Uncategorised", last; items keep the order the server sent.
- Sections start open for 30 items or fewer and closed above that. A search (the stock and items search boxes)
  opens them, so a match inside a closed section shows. The default is decided when results first
  arrive for a search and filters and held while more load, so "Show more items" never opens or closes a section.
- The "Group by category" switch is remembered per screen (`stock`, `items`) in `localStorage`, inside
  try and catch: with storage blocked it defaults to on and is forgotten at reload.
- Grouping is within the items the screen holds. Stock is not paged. The catalogue items list is
  (cursor paging): its hint says "Grouped within the items loaded so far. Show more items loads the rest."
- Search and filters stay the screen's own (plain component state, sent to the server as before); the grouping
  takes the already filtered items. Grouped lists drop the Category column and the per-row category label,
  since the header says it.

## Units of measure (#194, ADR-033)

While `/me` lists the `units` capability for retail, an item that has pack sizes shows its units as a choice on the sale screen ("By the piece", "By the carton (24 pieces)", each with its price in this sale, issue #1502) and on the restock screen ("Bought by", each with its last buying price for whoever reads it, issue #1508) (an item without packs, and every screen while the capability is off, is exactly as before). Choosing a pack changes the labels to the
pack's unit (an item with packs may be added to the sale a second time, for cartons and loose pieces in one sale), sets the price or cost to the pack equivalent (`sell x factor`, rounded half up), and checks the stock and the price floor in base units, as
the server does (`units-state.ts`). The receipt and All sales show a pack line as "2 carton" at the pack price; an older line shows as it always did. The
item screen (Edit) has a Pack sizes group for a user who may manage the catalogue: add a pack (a unit other than the item's own and a number of items in
one pack), change the number, switch a pack off. The unit choice on the sale screen carries `data-tour="sale-unit"`. The pack sizes capability has a tour that starts once for
whoever manages the catalogue (`capability-units`: an introduction and the Catalogue tile); `units` is marked ready in `capabilities-state.ts`.
It adds no routes, so there is no new breadcrumb: the item screen already adds the item's name as its last crumb.

**Stock in packs and pieces (#650, ADR-103).** An item with a standard pack (the pack the shop counts and sells in, ADR-103, sent as `standard_pack` on the stock rows and `standard` on its packs) shows
its stock on Stock as "5 Cartons and 7 Pieces" with "(127 Pieces)" under it; less than a carton reads in pieces only, and below zero reads "1 Carton
and 3 Pieces short (27 Pieces short)"; on a wide screen each branch column reads the same way. On Count stock and Move stock the line has two boxes, Cartons and Pieces, each with its own label; the person types cartons and
the pieces left, or pieces alone, and the total in pieces shows under the boxes before Review the difference or Move stock. A scan still adds to the
pieces. What is sent is pieces. A count or a move keeps the pack its cartons were typed in: if the pack changes while the sheet is open, or a saved move is read again after the catalogue changed, the line says so and the quantity stays as typed. A big drop on the review says what it removes in cartons and pieces, and still asks for its tick (#635). One
formatter and one parser (`packsAndPieces`, `packsAndPiecesMilli` in `units-state.ts`) and one entry (`PacksAndPiecesFields` in `ui.tsx`) serve all
three screens; `layout/stock-packs.layout.test.ts` lays them out, All branches on a phone too, at 360px at font scale 1 and 2.

## Price lists (#195, ADR-033)

Two screens exist while `/me` lists `price_lists` and the user holds `retail.pricelist.manage` (and, for the first, `retail.stock.read`):
**Price lists** (`/staff/retail/price-lists`, crumb "Price lists") and **Customer groups** (`/staff/retail/customer-groups`, crumb "Customer groups"); both are
in `SCREEN_CAPABILITY`, so they are offered nowhere while the feature is off and a seller never sees them. Price lists: a card per list (rename, make strict, switch
off, never delete) and Prices, which opens the list's items with the usual search (`type="search"`, the debounced query of the other lists), "Show ended prices" and
Show more. Add a price finds an item with the product search, then the unit (its base unit or an active pack), the quantity break ("From how many rolls (leave empty for any number)"), the
price, whose label names the unit chosen ("Price for one roll", issue #1610), the first day (today or later) and the optional last day; a price below cost is flagged before saving, but only for a session that holds `retail.profit.read`.
A price is never edited: an open price is ended ("End" sets today as its last day, and stops one that starts today or later at once, shown as "Changed by its first day"; ADR-243). End asks once in a sheet, End this price?, and says first what the item sells at afterwards (issue #1624): "The price of UGX 900 goes on, with no last day.", or "From 7 Jan 2027 it sells at its retail price.". A price someone else ended or replaced meanwhile reads "This price was changed already, so there is nothing to end." with Close alone; with no internet it says "You are offline. Ending a price needs the internet." (issue #1646). A new open ended price takes over from the current one on its first day, also from one set the same day. The Credit
buyers screen shows each buyer's group and own list and, for `retail.pricelist.manage`, a Change prices form; the buyer's own list wins over the group's.

On the sale screen, while the feature is on, a customer can be named on any sale ("Customer (optional): sets the price list"); the form asks `POST /retail/prices/resolve`
for the lines (debounced) and shows the resolved price with its note ("Price list Wholesale, from 10", "Retail price") under each line (`data-tour="sale-price-source"`), the list
in force for the sale (`sale-price-list`) and, for a user holding `retail.pricelist.use`, the choice Prices for this sale above the items (issue #1502: the item's own price or an active list, up to three in sight, more in a sheet; not drawn when the shop has no active list). The list of the customer or of its group shows as chosen; a list the seller chose stays when the customer changes. While the customer has a list, the item's own price cannot be asked for, because the server then takes the customer's list; the choice says so, also while another list is chosen; a tap on the customer's own list undoes the seller's choice, so it does not stay for the next customer. A kept sale whose list was switched off since says so, with Use the normal prices (or the customer's list). A line whose list has no price for its unit says that the normal price is used. The prices of the units not chosen are asked by the same call, as lines of their own (`unit-prices.ts`), at most 200 in one question and the rest in more; a unit the server refuses is left out and said on that unit alone, and a question that failed can be asked again. A sale kept on the phone (offline, or with an item or a customer added on the phone and not sent yet) asks for no prices: it shows, and is kept at, the prices on the phone, and says so. A sale already sent whose answer was lost shows the prices it was sent with. A user without `retail.price.override` sees the price
read only and a sentence saying so; with it, typing another price shows the old one, asks for a reason of at least five characters and offers "Use the list price". Save waits
for the resolution and is refused for a line a strict list has no price for. The receipt and All sales show each line's note and, for a changed price, the old price and the
reason (`units-state.ts` and `price-state.ts` hold the pure rules). With the feature off none of this is drawn and the form is exactly what it was. `price_lists` is marked
ready in `capabilities-state.ts` with its tour (`capability-price-lists`: an introduction, the Price lists tile, the lists) and a Help page tour (`page-price-lists`).

Issue #1613 (ADR-243): a business with no list sees the card Wholesale, whose Prices makes the list. Quick add (under the selling price) and each item of Buy stock
(its first line) have one closed row, Wholesale prices, that says the prices set ("UGX 900 for one metre, UGX 85,000 for one roll") or None, and opens to one field
per unit, "Wholesale price for one roll". Inside, one line names the list, the choice of a list shows when several are on, and a price with days still to come
is read only with "This price has dates. Change it on Price lists." A unit left empty while another has a price says so under its field and on the closed row. A package follows the single unit (issue #1621, ADR-246):
"Left empty, one roll sells at UGX 90,000 (100 x UGX 900).", on the row "roll at UGX 90,000"; or "Left empty, one roll sells at its own retail price, UGX 85,000, which is lower."
With nothing to follow it is "Left empty, one roll sells at its retail price.", on the row "roll at the retail price", and on a strict list that it
cannot be sold there (`emptyWords`). A package priced only from 5 says "Under 5 rolls, one sells at UGX 90,000 (100 x UGX 900); from 5 the list has a price."
On Sell a line at such a price says how it is made under the item, "Wholesale: 100 x UGX 900" (`followedNote`), until the seller changes the price; a package at its own lower retail price says "The retail price of the roll is lower than Wholesale, so it is used."; End this price? says the same. Prices typed for a list that is not there any more hold Save: the row opens, says why, and offers Save them in the list shown, or Take them off
(`wholesale-state.ts`, `wholesale-fields.tsx`). Prices for this sale on Sell is not drawn until a list has a price that counts today.

New order and Change the items on an order price their lines the same way when the customer comes from the list (issue #1654, `order-prices.ts`): the search and the lines show
the prices of the customer's list, "..." while they are asked, and the total says "Checking the prices" or "Not known yet" until every price is known. A line left as it is on the
order keeps the price agreed, and "Use the price agreed" takes a typed price off it. Someone who may not ask for prices sees "Priced from the customer's list when saved" and no
figure. An item switched off, or a package not sold any more, stays as it was ordered or comes off; at another quantity the line says "Not sold like this" and the note under
the lines says why, and Put it back as it was ordered does that. A price typed stays when the customer is chosen or changed: the line says "Changed from UGX 4,400." and offers Use the list price.
With no network the lines say "Price not known", and Check the prices again asks once more.

Issue #1865: the Change sheet has the buying price in a box under the selling price, for whoever may change prices and sees profit. It is the
last price paid. Under it stand the average of the shop, which profit uses and only buying changes, the last purchase, and the link to
Past purchases. Someone who sees profit and may not change prices reads the average with no box. Both prices go in one change, and one
reason is asked for both where the business asks for reasons.

Issues #1628 and #1625: the Change sheet of an item has the same row under the selling price, one line high and with no edge of its own, saved by the sheet's Save as a part of
its own ("Saved. Wholesale price, UGX 900 for one piece."). A price too low is said under its field once the typing rests (300 ms): "Too low to sell at: the lowest
price allowed is UGX 950.", or without the figure for someone who may not see profit. A unit priced only from 10 says "Under 10 pieces sell at the retail price; from 10
the list has a price." Add many items has no such field: one line under the rows says to set them on each item's own page.

Issue #1641: with no price to show the closed row says None only when it is known that the item has none. While the prices are being read, after a read that failed,
and with no internet and no price lists on the phone it says "Not read yet"; with every list switched off, "Switched off". A price typed is shown in all of these.

Issue #1610: Add a price scrolls to its form under the bars and focuses the item to choose (the price, when the item is known). While a list or a customer is on
the sale, the search and the pictures on Sell show the price the sale takes for one of the item's own unit (`sale-search-prices.ts`): the rows on
the screen are asked for in one `prices/resolve` call once they have stood still for 150 ms, so rows scrolled past are not asked for, and the answer is kept for 30 seconds. The retail price never stands in for it: while it is asked the row shows "...", then the price, "(normal price)"
after it when the list has none, "No price in the list" on a strict list, or "Price not known". A sale kept on the phone is priced from the phone, so the rows
show the price of the chosen list in the phone's copy, in the same words, and the server is not asked. Where the phone does not hold that list the rows show the item's own price
and one line says that the sale uses the normal prices; so does a sale to a customer with a list of its own, which is applied only online.

## Customer accounts (#196, ADR-033)

Three places show it while `/me` lists `customer_accounts` (`SCREEN_CAPABILITY`, so none of them is drawn while it is off). **Customer accounts**
(`/staff/retail/accounts`, crumb "Customer accounts", tile `retail-customerAccounts`) is the administrator's page (it needs `retail.credit.manage`,
which the sales role lacks, so a seller sees the same tiles with the feature on and off): the credit buyers with the shared live search, each with what
they owe, the limit and the terms, and Open account. A seller reaches the same account from **Credit buyers** (each buyer shows the limit and terms and an
Open account link) and from **Credit control** (the buyer's name links to the account, a Limit column appears, and a buyer is marked above the limit only when the
server sends `over_limit`, which it does for a report over every branch, because the limit is measured across all of them; a branch's share is never compared with it). **The account** (`/staff/retail/accounts/$customerId`, crumb "Account", named after the buyer) is open to whoever reads sales: the summary (what
is owed over the branches the caller may read, the limit with what is left when the caller sees every branch, the terms, and for `retail.credit.manage` a
form to change the limit and terms under `If-Match`), **Record payment** (on a page of its own since issue #1510, see the last section: branch that received the money, amount, method, date; the oldest sales are paid
first and the form lists where the money would go before anything is saved; "Choose which sales it pays" lists the sales with an amount box each; imported
sales are never offered), **Payments taken** (fifty at a time under one header per month with its count, then "These are the latest payments. Older ones are not shown yet." and Show older payments, #798; each receipt with its allocations, each sale number opening that sale; Reverse, with a reason of at least five characters once trimmed, the rule the server applies too, for
`retail.sale.void`; each receipt has its own Idempotency-Key, repeated only on a retry of that receipt with the same reason; to allocate differently, reverse and take it again) and the **Statement** (From and To, 90 days by default ending today in the business
time zone; opening balance, each line with its running balance, closing balance, and imported sales apart under "Before system start", each sale number opening that sale, #798).

On the sale screen with the feature on, a credit sale needs a buyer from the list ("Add this buyer" creates one first); the buyer's limit and terms show under the
choice; the date is optional when the buyer has terms (the server dates the sale); a sale refused for the limit says by how much, and a user holding
`retail.credit.override` at the branch gets a reason box and saves again to sell above the limit. `customer_accounts` is marked ready in
`capabilities-state.ts` with its tour (`capability-customer-accounts`: an introduction, the tile, the list) and a Help page tour (`page-accounts`). **Customer ageing**
(`/staff/retail/customer-ageing`, crumb "Customer ageing", tile `retail-customerAgeing`, linked from Customer accounts; the administrator's tile like Customer
accounts, so a seller's menu does not change) reads `GET /retail/reports/customer-ageing`: the total by age bucket and one row a buyer with the limit, the terms,
the buckets and the days late ("Not overdue" when nothing owed is past its date, issue #1220), the Top number, the shared live search box narrowing the rows already loaded by name, and the account link. The limit and terms
form sends each field as a value or an explicit clear (`clear_credit_limit`, `clear_terms_days`). The
pure rules (the preview of an allocation, the checks of a payment and of a limit, the words of a statement) are in `account-state.ts`.

## Customer returns (#201, ADR-033)

Three places show it while `/me` lists `returns` (`SCREEN_CAPABILITY`, so none of them is drawn while it is off), and only to whoever holds `retail.sale.return`
(administrators), so a seller's menu is the same with the feature on and off. **Customer returns** (`/staff/retail/returns`, crumb "Customer returns", tile
`retail-returns`) lists the credit notes newest first with the shared live search (credit note number, sale number or buyer; the term is never put in the address) and a
Standing or Voided filter; each row shows the number, the date, the total, the sale and how it was settled, and Open. **Take goods back**
(`/staff/retail/returns/new/$saleId`, crumb "Take goods back", named after the sale) is reached from **Return goods** on an open sale in All sales or Credit sales (shown
for a completed sale at a branch where the caller holds the permission, together with a list of the returns already made against it). For each line it shows what was
sold, what has come back and what can still come back, and a quantity box; once a quantity is typed it asks why (the reason codes), what happens to the goods (put back
on the shelf at a branch or store, or damaged and written off, which names no branch) and, for a line sold in a pack, whether the quantity is counted in the pack or in
single units. The credit of each line and the credit note total are shown before saving with the server's maths (`returns-state.ts`: a share of what the line was charged,
the last piece taking the remainder). **How the customer is repaid** offers cash, mobile money, bank, or "Take it off what they owe" (only for a credit sale that owes; for a
cash sale, an imported credit sale or one that is paid up the option is shown and cannot be chosen, with the reason beneath); when the credit is more than is owed, the form says how much comes off the balance and asks how the rest is paid out. A "Pay the money out of the till of" box appears when money is paid out and the person may use more than one branch. The
button waits for a form the server would accept, and the draft and its Idempotency-Key survive a reload (`usePersistedDraft`). A return that takes the sale's returns to the tenant's
threshold answers "needs a second administrator" instead of a credit note, and so does voiding a return that was approved. **Retail settings** shows one neutral Hint line
while returns are on and no approval limit is set ("Returns need no second administrator yet.", the full explanation behind the Hint's More (its info button, "Show more"); issue #575: no amber on a normal screen, held by `design-guard.test.ts`). No screen sets the limit yet (the approval limits screen is issue #343), so the Hint has no link; it gains the link with #343. **The credit note** (`/staff/retail/returns/$returnId`, crumb "Credit note", named after
its number) shows the facts, each line with its reason and where the goods went, the total and how it was settled, and for `retail.sale.return` a Void form that needs a
reason of at least five characters and says what voiding does (the goods come off the shelf again, the money or balance goes back); the printable credit note is the
documents slice. The customer statement names a return "Goods returned, credit note" and its void "Credit note voided". `returns` is marked ready in
`capabilities-state.ts` with its tour (`capability-returns`: an introduction, the tile, the list) and a Help page tour (`page-returns`). The mock
(`retail-returns-mock.ts`) holds the server's rules in small for development and tests.
## Optional documents (#197, ADR-033)

Four places show it while `/me` lists `documents` (`SCREEN_CAPABILITY`, `canIssueDocuments`), and only to a user holding `retail.document.issue` (the
administrator's), so a seller's menu is the same with the feature on and off and a sale never needs any of it. **Documents** (`/staff/retail/documents`, crumb
"Documents", tile `retail-documents`) lists every invoice, delivery note and quotation in the branches the session may read, newest first, with the shared live
search (the number or the buyer), a type filter, Show more, and an Open PDF button on each card (a document whose PDF was never stored is rendered from its snapshot
first, in a tab opened before the waiting so it is not taken for a pop-up); a document whose sale or quotation was cancelled is marked Void and its PDF is said to stay
as issued. Under the list **Document numbers** shows each series (the prefix, and per branch the next number and how many were issued); whoever holds
`core.settings.manage` changes a prefix (capitals and digits, starting with a letter, as the server checks) and later numbers take it; a credit note has no
series (the return numbers it). **Quotations** (`/staff/retail/quotations`, crumb "Quotations", tile `retail-quotations`) lists them with a status filter and the same search;
New quotation (one branch chosen at the top; a store is refused by the server) takes the buyer (a credit buyer from the list or a typed name and phone), the last day (thirty
days ahead by default, never before today), notes and items added with the same picker and line cards as the sale (pack units, a typed price, no stock check because a quotation
reserves nothing), with one idempotency key per draft kept in the tab like a sale. With `price_lists` on and a customer from the list, the lines are priced while drafting by
`POST /retail/prices/resolve`, the call Sell makes, for that customer, item, pack and quantity, and the form says which list priced them; the saved quotation is priced
by the same server rules, so the price shown is the price saved (issue #1216). Choosing another customer reprices every line, a typed price included; a typed price that differs
is a changed price with its reason, as on a sale. Without a customer no list applies and the item's own price for the unit is shown. The check answers whoever may sell or issue documents at the branch;
with neither, the form shows no figure and says "Priced from the customer's list when saved". A changed price needs `retail.price.override`, as the server refuses
it otherwise, and its reason is kept on the quotation line (V176). A failed check offers "Check the prices again". An open quotation can be cancelled with a reason, or made into a sale (how it is paid, a
date for credit unless the buyer has terms, keep the quoted prices, also make the invoice) by a user who holds `retail.sale.create` at its branch; an expired one says it cannot be
converted. A quotation made into a sale stays where it was in the list until the filter or search changes (issue #1217), marked Made into a sale, with "Made into sale"
and the sale's number opening the sale and Open invoice for its invoice PDF; a card listed under Made into a sale reads the sale's invoice from its documents. **A sale** shows a Documents panel under the saved receipt and under an opened sale (All sales, Credit sales): the documents it has, and Make invoice and Make
delivery note for those it lacks (a checkbox shows the prices on the delivery note, off by default); a voided sale offers none. **A stock move** shows Make delivery note on its
detail (quantities only). **A credit note** (Customer returns, #201) shows "Open the credit note as a PDF" while `documents` is also on, for a user who may issue documents at its branch; the PDF carries the return's own number. **A buyer's account** shows "Open the statement as a PDF" under the on-screen statement while `customer_accounts` is also on. `documents` is marked
ready in `capabilities-state.ts` with its tour (`capability-documents`: an introduction, the tile, where documents are made) and Help page tours (`page-documents`,
`page-quotations`). The pure rules (the words and state of a document, the documents a sale may still be given, the prefix rule, the quotation form and its request, the
conversion choices) are in `documents-state.ts`; `retail-documents-mock.ts` is the fabricated server for `VITE_RETAIL_MOCK` and the tests.

## Optional purchasing (#198, ADR-033)

Everything here is offered only while `module_capabilities` lists `purchasing` (`SCREEN_CAPABILITY`), and the Restock screen is untouched. Orders and
receipts need `retail.purchase.create`; invoices, payments and the payables report need `retail.payable.manage` (administrators); the tolerances
need `core.settings.manage`. Each page has a breadcrumb and a live search where it lists (the shared search; the term is never in the address).

- **Purchase orders** (`/staff/retail/purchase-orders`): status chips (draft, sent, partly received, received, cancelled), search by order number or
  supplier, New purchase order. **New purchase order** and **Change order** (`/purchase-orders/new`, `/purchase-orders/$orderId/edit`, a draft only,
  saved under `If-Match`) take the supplier, the expected date, a note and lines (item, unit when pack sizes are on, quantity, cost per unit as entered)
  with the totals worked out as the server rounds them. The quantity and cost of a line are shared Fields: a line just added shows no error, each says what is
  wrong under itself once left or once Save draft order is pressed, and the order's own line follows Save (issue #1221). The pack choice reads as on Sell,
  "carton (25 pieces)", and every count on the purchasing pages, landed cost lines included, has its unit in the plural, "10 cartons" (issue #1218);
  the documents print the same words (`CatalogueNames.counted` on the server, as `quantityIn`), and a unit name ending in a digit stays as typed. **The order** (`/purchase-orders/$orderId`, crumb "Purchase order") shows each line as ordered,
  received and, for `retail.payable.manage`, billed, the receipts against it, and the actions Send, Change, Cancel (a reason of at least five characters) and Receive goods.
  A large order waits for a second administrator holding `retail.purchase.approve` (issue #1811). The server says so on the order, so everybody
  who opens it, also after a reload, reads the badge **Waits for approval** in place of Draft (on the list too) and a note that an administrator (or
  another administrator, for a reader who is one and may not decide it) approves it. Where nobody else may (`approver_available` is false: the only
  administrator sent it), it says so instead, with what to do: a second administrator, or the approval switched off in Approval rules. Send is left out while it waits and comes back once the request
  is refused, taken back or past its expiry, when the page is next read. Whoever may decide it has **Approve or reject** in the bar, which opens that
  request on Approvals, whatever branch is in use; whoever asked has a link to see or cancel it; nobody else is led there. A second Send from a page
  read earlier is refused right above the bar. On Approvals the row of an order has **Open the order**.
  A refused order says "This order was not approved.", who refused it, on which day and why, above Send, until it is sent again or changed (issue
  #1835). When somebody else's change closed the request, whoever asked reads "This order was not sent." and why in that place. Somebody who may not open
  the approvals finds on My requests what they sent and why one was closed (issue #1850); the page never says to ask again. The list has a chip **Waits for approval** beside Draft, which leaves those orders out. "Add a second administrator" leads whoever may manage staff to Staff.
  On Goods received "Held, not costed" and the number go under the supplier's name where a phone has no room for a readable part of it.
  On the list of orders the number of items and the expected day are each whole or left out (`parts` of `RecordLine`), never cut.
- **Receive goods** (`/purchase-orders/$orderId/receive`) and **Receive without an order** (`/goods-received/new`) are one form: the branch or store
  the goods go into (only branches in scope), the quantity of each line (pre-filled with what is still to come), its cost (pre-filled from the order)
  and an optional new selling price, the delivery note number and a note. The server's refusals are shown in plain words (more than ordered, not a
  whole number of base units). A line in a pack asks How many pieces in each carton? (issue #554, ADR-082), as Buy stock does. **Goods received** (`/goods-received`) lists the deliveries; a delivery (`/goods-received/$receiptId`, crumb "Delivery")
  shows its lines and what is billed, and voids with a reason, with the two refusals (an invoice bills it; some of it is sold) explained.
- **Supplier invoices** (`/supplier-bills`, open-only toggle) and **New supplier invoice** (`/supplier-bills/new`): choose the supplier, tick the goods
  received and not yet invoiced that the invoice is for, type the invoice number, dates, the supplier's price and the total as printed. The page asks
  the server to match it (`POST /retail/supplier-bills/match`) as the form changes and shows each line as invoice says, received at and difference,
  the tolerance, a warning when the total is not the sum of the lines and, when the difference is above the tolerance, a required reason. **A supplier
  invoice** (`/supplier-bills/$billId`) shows the lines, paid and open, and voids with a reason (refused while a payment stands).
- **Supplier payments** (`/supplier-payments`) and **Pay a supplier** (`/supplier-payments/new`): supplier, paying branch, cash, mobile money or
  bank, amount, reference and note, paid oldest first or by choosing what to pay (an amount against each open invoice or credit restock, the sum
  checked against the payment before saving). **A payment** (`/supplier-payments/$paymentId`) lists what it paid and reverses with a reason.
  **What you owe suppliers** (`/supplier-payables`) is the report: per supplier what is owed by days past due, the total, and the goods received
  and not yet invoiced beside it; a row starts a payment for that supplier.
- **Buy on credit and pay suppliers without purchasing** (issue #557, owner decision D15, ADR-084). Buy stock asks **How is it paid?** (required): Cash,
  Mobile money, Bank or On credit (owed to the supplier); On credit marked the supplier required and said "On credit needs a supplier"; since issue #1045 the
  supplier is asked last and needed on every purchase ("Choose the supplier." on Save, FR-RET-107). **What I owe suppliers** (`/supplier-payables`, under the Money tab, no capability) starts with "You owe suppliers UGX X in
  all." and lists each supplier owed something with the balance and two 48 px buttons, Pay and Statement; with the purchasing capability the
  ageing table stays, with a Statement link per row. **Pay a supplier** (`/supplier-payments/new`, no capability) marks the supplier, paying
  branch, How is it paid?, amount and **Date paid** required (today at first, nothing later; an earlier day lists only what was owed then) and links to
  What I owe suppliers and the supplier's statement. **Supplier statement** (`/suppliers/$supplierId/statement`): From and To (the last 90 days
  at first), owed at the start, a card per purchase on credit, payment, void or reversal with what is owed after it, owed at the end, Pay this
  supplier, and **Share the statement** (the phone's share options with the statement as text, or WhatsApp).
- **Retail settings** gains the two tolerances in percent (stored as basis points, shown to two decimals) under `If-Match`, and says when no
  order approval limit is set that any administrator can send any order.
- `purchasing` is marked ready in `capabilities-state.ts` with its tour (`capability-purchasing`) and a Help page tour (`page-purchase-orders`). The
  mock (`retail-purchasing-mock.ts`) holds the server's rules in small for development and tests.
- Follow-up, marked: the purchase order as a PDF to send to the supplier. It reuses the ADR-034 renderer once the documents slice (#197) is on main.

## Landed costs and supplier credit notes (#199, ADR-033)

Both are part of the `purchasing` capability (`SCREEN_CAPABILITY`) and need `retail.payable.manage` (administrators), in the branch of the goods;
there is no new permission. The tiles Landed costs and Supplier credit notes sit beside the other purchasing tiles, and each route has a crumb.

- **Landed costs** (`/staff/retail/landed-costs`): live search by our number, the payee's invoice number or the payee, a status filter, and for each
  row the total and what is paid and still owed on the payee's invoice. **A landed cost** (`/landed-costs/$landedCostId`, crumb "Landed cost") shows
  the facts, the charges, a link to the payee's invoice and the allocation table: per line the received line, its share of the charges and, for
  `retail.profit.read`, the part added to the stock still on hand, the part counted against what is already sold or moved, and what happened to the
  cost of one (or why it did not change). The share and the basis are sent only with `retail.profit.read`; without it the page says amounts are shown
  to people who may see profit and still shows the total. It voids with a reason; the server's refusals (paid invoice, stock moved, credit note
  standing) are shown in plain words.
- **New landed cost** (`/landed-costs/new`, optionally `?receipt=` from a delivery): choose who is owed (a supplier row, the forwarder), their invoice
  number and dates, add charges (kind, optional description, amount) with a running total beside the invoice total as printed, choose how to spread
  them (by value, quantity, weight, or amounts typed, each in one sentence), find posted deliveries and tick their lines (all ticked at first). A
  weight box shows only for the weight method, a share box only for typed amounts, with a live check that the shares add up. **Review** asks the
  server to work out the shares (`POST /retail/landed-costs/preview`) and shows them before **Save**. The draft survives a reload and one
  `Idempotency-Key` belongs to one attempt, like the other forms.
- **Supplier credit notes** (`/supplier-credits`, `/supplier-credits/$creditId`) list and show credit notes and void them with a reason. **New credit
  note** (`/supplier-credits/new`, optionally `?bill=`) finds a standing goods invoice, asks whether goods are sent back or a price is adjusted, and per
  invoice line takes a quantity (shown against what the invoice billed and what earlier credit notes took, with the credit for one starting at the
  billed price) or an amount, then the supplier's credit note number, date, reason and the total as printed. The checks on the page only repeat the
  server's; the server decides.
- **Other screens.** The supplier invoice shows what credit notes took off and what is still owed, a Credit note button for a standing goods invoice,
  and for the invoice of a landed cost a label, a link to the landed cost and no void (the landed cost is voided instead). Goods received shows a
  "Held, not costed" badge, the landed amount of each line, an Add landed cost button and a reason panel to release a hold (administrators). The
  receive form has a "Hold until the landed cost is in" box. Retail settings has the switch that stops goods on a held delivery being moved out.
- The tour `capability-purchasing` (now version 2) gains the two tiles, and the Help page tour `page-landed-costs` explains the landed costs page.
  The mock (`retail-purchasing-mock.ts`) holds the same rules in small, with a second fabricated supplier row for the forwarder.

## Sales lists grouped by year, month and day (issue #328)

Issue #341 (the next section) replaced the fixed year, month and day levels with a chain the user chooses, and nothing is open to
start with; the header, the filters, the payment buttons and the plain words below still hold for the groups it shows.

All sales and Credit sales are no longer one flat newest-first list. Each is a set of collapsible groups, year then month then
day, and every header is a figure the server summed (`GET /retail/sales/summary`, chapter 7 section 7.11.20), never a sum of
pages in the browser.

- **A header** shows the period in words (2026, October 2026, Monday 19 October 2026), the total, the number of sales, the
  profit when the server sent it (`retail.profit.read` in every branch shown; absent otherwise, so nothing is drawn), a note
  of voided sales that are not counted (All sales only), and on All sales the payment methods used with their counts and
  amounts (cash, mobile money, bank, credit). The header is the whole button, at least a tap high, with `aria-expanded`.
- **Opening a group** lists the level below it, asked for with the group's own days inside the range the screen is showing, so
  the figures above never change when a month or a day is opened. (Superseded by issue #341 below: nothing is open to start with.) A day loads its sales only when it is opened, from the existing list endpoint with a
  single-day range and the screen's filters, 50 at a time with Show more, in the same sale cards as before; tapping a sale
  opens it and the way back finds the same groups open (what is open is kept by the screen; in issue #341 that is `useChainView`).
- **Breadcrumbs.** An open day shows where it sits, All sales (or Credit sales), the year, the month, the day. Tapping a place
  shuts what is inside it and shows that place again. The staff bar crumbs for the sale itself are unchanged.
- **The choices still work.** All sales keeps From and To (From is empty to start with, so every year shows, and To is today; the old 30 day start would have cut the year and month figures short), the buyer search, Paid by and the
  item search; Credit sales keeps the buyer search and Show (all, still owing, overdue, paid) and covers every date. Each
  level is asked with the same filters, so a group and the sales under it agree. A period of more than the server's bound (20
  years, 12 months, 31 days) ends with Show earlier years, months or days, which asks again from the server's `next_to`.
- **Payment buttons stay.** The sales of an opened day, and the sales of the Still owing list, are the same cards with the same
  `PaySaleAction` under each (`action` on `DaySales`, as on `SaleList`; issue #326): Record payment and Mark as fully paid on an
  owing live credit sale, a note and no button on an imported one, nothing on a paid sale. `sales-lists-actions.dom.test.tsx`
  renders both grouped lists and fails if a day stops passing the action. The tours `retail-sales` (version 4) and `admin-welcome`
  (version 6) say "open the day of the sale, then tap Record payment".
- **Debts are not hidden in a collapsed month.** On Credit sales, when Show is Still owing or Overdue the grouping steps aside
  and every such sale is listed together, 50 at a time (a debt from an old month would otherwise sit inside a closed group);
  All credit sales and Paid stay grouped. The search box shows the sales counted by the top level (the years' sales counts).
- **Plain words for the odd cases.** While a level loads it says Loading; a failed level shows the message and Try again; a
  level with nothing says "No sales found." (or "No credit sales found."), "No sales in this month." or "No sales on this day.";
  a search with no match keeps the screen's no-results box with its Clear button.
- **Mobile first.** Headers are laid out for a 360px phone (period and total on one line, the figures under it) and need no sideways
  scroll; not yet checked on a device or in a browser, and the styles are the `rt-group` classes in `retail.css` on the shared tokens.
- **Files.** `sales-grouped-state.ts` (pure rules: what is open, titles, the days a group asks for, the methods of a group),
  `sales-grouped.tsx` (the groups; the day's sales are supplied by `sales.tsx` as `renderDay`), the mock in
  `api/retail-summary-mock.ts`, and tests `sales-grouped-state.test.ts`, `sales-grouped.dom.test.tsx` and
  `retail-summary-mock.test.ts`.
- **Tours.** Help pages `page-sales` (the day range, the groups) and `page-credit-sales` (Show, the groups), shown from the
  Help menu on each page for anyone who may read sales.
## Sale actions: record a payment, void a sale, Price and Cost (#326, #327, #330)

Frontend only: the routes `POST /retail/sales/{id}/payments` and `POST /retail/sales/{id}/void` already existed (FR-RET-05, FR-RET-04). The forms are
`sale-actions.tsx`; their rules (what a form refuses before it asks the server, the words of a result) are `sale-actions-state.ts`. The server decides every rule
again under the sale's lock; the screens only save a round trip and say each refusal in plain words (`api/retail-errors.ts`).

- **Record payment** (an opened sale, and each row of Credit sales and All sales; every list passes it to `SaleList` through the `action` prop, and
  `sales-wiring.dom.test.tsx` fails if a list stops doing so). Shown only for a live credit sale that is completed and still owes, to a holder of
  `retail.sale.create` at the sale's branch. The form asks for the amount (the whole balance to start with, any part allowed, never more than is owed), how it was paid
  (cash, mobile money or bank) and the date received (from the sale's date to today). **Mark as fully paid** is the shortcut next to it: the amount is fixed at the
  balance, the way of paying and the date are still chosen. One `Idempotency-Key` is made when the form opens and kept in the tab with the draft
  (`usePersistedDraft`), so a retry after a lost answer posts once; a successful payment starts the next form with a new key. The button waits while the request is on its
  way and a second press sends nothing. After a payment the sale and the lists are read again, so the state moves between Unpaid, Part paid and Paid, and a line says
  "Recorded UGX 4,000. Still owes UGX 6,000." or "This sale is now paid in full." The refusals say `payment_exceeds_balance` as "more than the buyer still owes" and
  `sale_not_payable` as "only a credit sale that is not voided takes payments".
- **Imported sales.** An imported (historical) credit sale that still owes shows a note instead of the buttons: one short line in a list row ("Imported from the old
  records; record this payment with your accountant.") and a fuller one on the opened sale. A payment on it would post cash against a debtor that was never recorded
  here (`docs/runbooks/import-retail.md`), so it is left to the accountant, as the issue asks. **The server enforces it too (issue #338):** `recordPayment` in
  `SalesService` refuses a historical sale with 422 `sale_historical`, as the account payment route does, so an old cached build or a hand-made request cannot post cash
  against it either. The message is the same plain line ("An imported sale cannot be paid from here. Record this payment with your accountant."); the screen maps the code
  to that wording in `retail-errors.ts`. How imported credit is finally settled stays with the accountant and the operator.
- **When the sale moves on.** If the balance changed since the screen read it (someone else took a payment), `payment_exceeds_balance`, `sale_not_payable` and
  `sale_voided` make the lists and the sale load again. In Mark as fully paid the message is "The balance has changed; check the new amount."; a typed amount above
  the new balance goes back to the balance. Record payment and Mark as fully paid keep separate drafts and keys, so a lost answer on one never blocks the other; Cancel
  forgets the form unless a payment that was sent may be recorded (ADR-152 decision 7); `idempotency_key_reused` resets the form with a new key instead of asking for a reload.
- **Void this sale** (an opened sale only; issue #830: the button says Delete this sale, see "Edit and delete buttons as in the old app"). Shown on a completed sale to a holder of `retail.sale.void` at the sale's branch. A credit sale that has had a payment or a return shows
  "A credit sale that has had a payment or a return cannot be voided." instead of the button (the server refuses it as `sale_has_payments`), and an imported sale
  shows a short note instead (its stock and entries predate this system). A void that already went through (`sale_voided`) counts as done, and the button stays away
  until the reloaded sale reads Voided. The form needs a reason of at least five
  characters and says plainly that the items go back into stock at the branch, the sale stops counting in reports and in what the buyer owes, and it cannot be undone.
  The schema gives this route no `Idempotency-Key`; a second void is refused by the server as `sale_voided`, and the button also waits while the request is on its way.
  A sale that has returns against it is refused by the server (`sale_has_returns`: "Void the returns first."). The sale then reads **Voided** with "Voided because" and
  its reason, and offers neither Return goods nor Record payment.
- **Wording (#330).** "Selling price" is now **Price** and cost comes first: My stock and its All branches table list Cost then Price (Cost only with
  `retail.profit.read`), the phone cards read "Cost UGX 3,500, price UGX 6,000 each", the home cards read Stock at cost, then Stock at price, and Stock value and the
  What my stock is worth say "At price" and "Stock at price". The catalogue's edit forms still say "Selling price" where a person types it; that is a field name, not a
  column, and is left for the catalogue pass.
- **Tours.** The administrator's welcome tour (version 5) and the selling tour (version 3) each gain a step on the Credit sales tile ("When a buyer pays what they owe"),
  and the administrator's tour a step on the All sales tile for voiding ("Fix a sale made by mistake"). A step is shown only to someone who holds the permissions it
  needs.
- **Mock.** `retail-mock.ts` answers both calls with the server's rules in small (balance, dates, the key replayed once, no void after a payment or twice) for
  `VITE_RETAIL_MOCK` and the tests. Tests: `sale-actions-state.test.ts` (the rules), `sale-actions.dom.test.tsx` (who sees what, validation, double submit,
  retry with the same key, error words, a moved-on balance, key reuse), `sales-wiring.dom.test.tsx` (the lists and the opened sale on the mock show the buttons and a payment refreshes the list), `screens.test.tsx` and `analytics.test.tsx` (Price and Cost order and words).

## Write off a debt (#340, ADR-043)

- **Write off** on an opened credit sale that still owes (`retail.credit.write_off` at the sale's branch; not on an imported, voided, paid or already written off sale). The form asks why the buyer will not pay (at least five characters where the business asks for reasons, else Add a note, issue #1865), says in plain words that the amount is treated as lost, that the sale stays on record and reads Written off, that it leaves the owing and overdue lists and that it cannot be undone, and has one button, Write off, and one way back, Keep the debt. The answer is "Sent to a second administrator to approve" when the business has a limit and the debt reaches it, or, with no limit set, whenever two or more administrators count; a business with one administrator writes off at once, and the screen says it was done without a second person. The Idempotency-Key is kept with the draft like the payment form's.
- The opened sale reads Written off with the day, the amount and the reason; a written off sale offers no payment, void or return. The customer statement lists the write-off as a credit. Daily profit shows a Debts written off column once there is one.
- Tests: `write-off.dom.test.tsx`, `sale-actions-state` helpers; the mock answers with the server's rules.

## Branches: close, reopen and keeps-no-goods (#329, ADR-041)

- **Screen.** `/staff/setup/branches` (crumbs Home, Business set-up, Branches; a link in Business set-up for whoever holds `core.branches.read`). One card per
  branch with its name and code, the badges Head office, Closed and Keeps no goods, a line in plain words, and for an administrator (`core.branches.manage`)
  the actions: Close this branch (head office excluded), Mark as keeping no goods or Keeps goods again, and on a closed branch Reopen this branch. Closed branches
  are hidden behind a Show closed branches box that states how many there are, and a closed branch that still holds stock says so in its row (items and value). Mark as keeping no goods asks for a confirmation in plain words first (goods left there can still be moved out); Keeps goods again is one tap. Progressive disclosure: Close opens a confirmation panel; if the server finds stock
  or a transfer on the road it answers `branch_close_needs_reason` and the panel shows the server's words (with the stock value), asks "Why are you closing it?"
  and enables Close it anyway only with a reason. Nothing is posted or written off. After any change `/me`, the branch list and the retail queries are read again,
  so the pickers and the stock list follow. A reader sees the list and the line "Only an administrator can close or reopen a branch."
- **Everywhere else.** The staff bar picker lists the open branches from `/me` and tags a branch that keeps no goods "(no stock)"; the staff area does not start on
  it unless it is all the user has or the user chose it last (cash book). The sale, move-stock, stock-take and usage screens use `useStockingBranch` and
  `BranchRequired stocking`: on a branch that keeps no goods they say so and offer the branches that do. The restock, purchase order and goods receipt forms, the move-stock
  destination and the restock branch of a return list only branches that keep goods. My stock in All branches leaves closed branches out, has the switch Show closed shops with "N closed shops
  with stock left out" under it when some are (issue #1810), and marks a closed column "(closed)"; the stock-by-location report keeps them with a Closed badge.
- **Tours.** The welcome tour is version 8 (a "Your branches" step for whoever may read branches); `page-branches` is the page tour.
- **Tests.** `branches/state.test.ts` (the rules), `branches/branches.dom.test.tsx` (hidden then shown closed branches, the badge and reason, confirm once, the warning
  and reason, refusals in plain words, reopen, the stocking switch, a reader sees no action), `retail/not-stocking.test.tsx`, `auth/branch.test.ts`, `tour/*`.

## Stores: a branch that holds stock and does not sell (#366, ADR-048)

- **Screen.** On the Branches screen an administrator sees, on each open branch that keeps goods, Mark as a store (does not sell). One tap only asks, in plain
  words: the branch keeps its stock and still takes restocks and transfers, but nothing can be sold, paid for or refunded there; Yes, make it a store sends it.
  A store carries the badge "Store (does not sell)" (and the ADR-033 role beside it as "Branch role: store" when roles are on) and the line "Store: holds stock and
  takes restocks and transfers in and out. Nothing is sold here. No takings, savings, banking or repayments here; expenses can still be paid." and offers Sells again (make it a shop), one tap; the Mark as keeping
  no goods button is not offered on a store. The confirmation says there are no takings, savings, banking or repayments there and that expenses can still be paid. A refusal over a credit sale still owing, or a branch that keeps no goods, shows the server's words.
- **Everywhere else.** The staff bar picker tags a store "(store)"; the staff area does not start on it while a shop exists. The sale screen on a store says "is a
  store, and a store does not sell" with a button for each shop (the same note as a store by branch role, ADR-033). The sale and quotation forms, the account
  payment's receiving branch and the return's "Pay the money out of the till of" list leave stores out (`sellingBranches`). The restock, purchase order, goods
  receipt, move-stock and stock-take forms, the restock branch of a return and the stock lists include a store, since it keeps goods. The Quotations page hides New
  quotation at a store and says why, and Make it a sale is not offered on a quotation made at one. A return for a sale made at a store drops "The usual branch" from the
  refund till and, when exactly one shop can pay, chooses and sends it.
- **Tours.** `page-branches` is version 2 with a Store step.
- **Tests.** `branches/state.test.ts`, `branches/branches.dom.test.tsx` (confirm once, the refusal in plain words, the badge and the way back),
  `retail/not-stocking.test.tsx`, `auth/branch.test.ts`.

## Add a branch (#581, ADR-089)

- **Screen.** On the Branches screen whoever holds `core.branches.manage` sees Add a branch at the top. The form (Fields marked * are needed) asks for the
  Name *, What is it? as a segmented control (Shop (sells), Store (keeps stock, does not sell), Head office (keeps no goods)) with a one-line hint for the
  chosen kind, and Where is it? (the branch `location`). No code is asked for (the owner's rule of #562): the Name's hint shows the code the app makes from
  it ("Code KASUBI, made by the app from the name", with a number when a listed branch has it). Add the branch sends `sells_goods` and `stocks_goods` for the kind. A full plan shows "Your plan has no room for another branch" with
  Open Plan and billing for whoever holds `core.billing.read`, else "Ask the owner to change the plan"; a taken code shows its refusal in plain words.
  On success the form closes, a dark toast says what was added ("Gayaza Store added. It is a store: it keeps stock and does not sell.") and `/me`, the branch
  list and the retail queries are read again, so the picker and Move stock carry it at once. A reader sees "Only an administrator can add, close or reopen a branch."
- **Tours.** `page-branches` is version 4 with an Add a branch step.
- **Business set-up.** The Branches tile reads "Add a shop or a store, close or reopen one, or say a branch keeps no goods".
- **Tests.** `branches/branches.dom.test.tsx` (each kind with its flags and toast, no code box and the code made from the name, the needed name, the plan limit with and without the billing link, the button only for `core.branches.manage`), `branches/state.test.ts`; backend `AddBranchIT`.

## Entry warnings and name hints (#353, ADR-093)

Rule based only (no AI call): each check is a sentence from the item's own records that the person can check.

- **Before saving, on Buy stock, Sell, Move stock and Count stock.** Each screen reads an item's norms once
  (`GET /retail/products/{id}/entry-norms`, kept five minutes). On Save, a line that looks wrong shows one plain warning next to its field,
  a tinted note with the warning icon, Confirm and Change (48px buttons; no stripe, no gradient, no emoji): "You usually buy this in rolls;
  you entered 200 metres. Is that right?" (a unit really rare for the item, ADR-241: 10 lines or more were read and at most 1 is in it; Buy stock and Sell only, where a unit is chosen), "You usually
  buy about 3.5 rolls of this at a time; you entered 40 rolls. Is that right?" (ten times the usual or a tenth of it, on Buy stock and Sell against the lines in the same unit), "The records show 10
  pieces here; you counted 1,000 pieces. Is that right?" (Count stock; where the records hold nothing, against the usual purchase), and on
  Sell, for a price the seller typed, "You last sold this at UGX 6,000 a piece; you entered UGX 60,000. Is that right?". Confirm checks
  the screen as it is now (a line edited since loses its warning, a new one shows) and, once none is open, saves what the screen shows;
  the confirmations are recorded (`POST /retail/entry-warnings/confirmations`) once that save succeeds (Count stock: once the
  count is committed), and the next entry is asked about afresh; Change takes the warning away and puts the
  cursor in the field; nothing is saved. The save button is never disabled by a warning. With no history (under 3 lines), offline, or
  while the norms are still loading, nothing is asked. The price floor stays a refusal, as before.
- **While naming a new item** (Add an item, the item form in a category, and Not in the list? Add it here on Buy stock and Count stock):
  from 3 letters, a neutral note "Did you mean this item?" lists up to 5 existing items (case and spacing ignored), each with Open (Items) or
  Use this item (Buy stock and Count stock, which puts the existing item on the line instead), and a hint "Items like this are in Lighting,
  such as LED bulb 9W screw." with Choose Lighting, which chooses the category only when tapped (not offered when the form is inside a
  category). Not shown while an item is changed. The save-time name check of #352 below is unchanged.
- **Tours.** The page tours of Buy stock (version 5), Move stock (version 4) and Count stock (version 5) say in their save step that an
  unusual line is asked about first. The selling tour, which starts by itself, is left at its version so sellers are not shown it again.

## Correcting entry mistakes (#351, #352, ADR-044)

The owner fixes a mistake where he sees it, with a trail the spreadsheet never had. Everything below is phone first, in plain words, and
shows an action only to someone who may take it; the server decides again.

- **One name per item (#352).** On the Items form (add and change), pressing Save first asks the server for similar names
  (`GET /retail/products/similar`). The same name in the same unit shows "This product already exists: <name> (code). Open it?" with Open it,
  Change the name and, for an administrator (`core.settings.manage`) only, Add anyway: one tap, with Add a note under it, or, where the business
  asks for reasons, "Why is this a different item?" (5 characters at least). What was said is kept with the item (issue #1865). Anyone else sees no Add anyway. A close name shows "An item with a similar name exists. Check you
  are not adding the same item twice." with each neighbour, an Open button on each, "This is a different item, save it" and Change the name; the
  same name in another unit is listed there as "the same name in another unit". Editing the description or unit clears the panels and asks
  again; an edit that leaves both alone saves at once. If the server refuses at the moment of saving (someone else added the name), the same
  panel appears from its answer. One request however often Save is pressed (`sending` ref). Open it and Open go to the Items edit screen of that item.
  The CSV import reports a repeated name as skipped ("An item with this name exists already (code ...)").
- **Past restocks (`/staff/retail/restocks`, crumbs Home, Retail, Past restocks; a link on the Restock screen).** Every restock, newest first, a
  voided one marked Voided with its date and reason and never hidden; filters From, To and Show (all, not voided, voided). Each card shows the
  number, date, supplier, payment, total and each line with its quantity; a line entered in a unit that is not the item's usual one adds "Entered in
  metre but this item is kept in roll? If that is wrong, correct this restock and enter it again in the right unit." **Correct this restock**
  (for someone who holds `retail.purchase.create` at every branch it touched; otherwise a line says why not) opens a form with what a void does
  in plain words, a reason (5 characters at least where the business asks for reasons, else Add a note) and three buttons: **Void and enter it again**, **Void only** and Keep the restock. The reason
  and the `Idempotency-Key` are kept per restock in the tab (`usePersistedDraft`), so a lost answer and a retry send the same key; one request
  however often a button is pressed. A refusal shows the server's words (stock sold or moved, paid, imported). Void and enter it again goes to
  `/staff/retail/restock?again=<id>`: the restock form opens with the same supplier, date, payment and lines (quantities in the unit they were
  entered in) dated today (the old date may be banked in the cash book; a plain warning shows if it is moved back), in a draft of its own, so a restock in progress is never overwritten, under "You are entering restock RP... again, which you
  voided. Check each quantity, unit and price, then save." On the restock form a line whose chosen pack unit is not the item's usual unit shows the same
  hint.
- **Correct on a stock row.** On the stock list of one branch (not All branches) each row has Correct, for someone who holds
  `retail.stocktake.commit` at that branch or `retail.catalogue.manage`. It opens four small choices, each on its own: *The quantity is wrong*
  (In stock now, the right quantity, "That takes away 4 roll.", a reason: Entry mistake or Miscount, an optional note, a hint that the old figure
  stays in the history and is not counted as shrinkage, Save the right quantity; one request, one key kept in the tab), *The category is wrong*
  (the right category; "<item> is now in <new>. It was in <old>."; audited with both), *The unit, name or price is wrong* (where to go:
  Past restocks for a restock entered in the wrong pack unit or at the wrong price, Items for a name or price; a unit in use is never converted, so the way out is a new item in the right unit, this one corrected to none, and a restock of the new one) and *See its history* (the item at this branch, newest first: date, what it was, the quantity with its sign,
  "Corrected from 10 to 6. Entry mistake.", the note, "By you" or "By a colleague"). Nothing is edited underneath.
- **Tours.** `retail-sales` is version 7 and `admin-welcome` version 10 (a Correct step on the stock list for whoever may count stock, and for the
  welcome tour a Past restocks step); `page-stock` is version 2; `page-restocks` is new (version 1). Anchors: `stock-list`, `restock-past`,
  `restocks-filters`, `restocks-list`.
- **Mock.** `api/retail-mock.ts` implements `similarProducts`, the duplicate refusal (`sameNameCheck`), `listPurchases`, `getPurchase`,
  `voidPurchase`, `correctStock` and `stockHistory` in memory, with the server's codes and words.
- **Tests.** `catalogue-names.dom.test.tsx`, `restocks.dom.test.tsx`, `change-item.dom.test.tsx`, `tour/*`.

## Inactive items (#342, ADR-045)

An item that is no longer sold is switched off, never deleted.

- **Items screen.** The edit form of an item shows an Inactive tick to a holder of `retail.catalogue.manage` (the server decides again), with a hint that it
  is never deleted and that its history and reports stay. While it is ticked and any branch you can see still holds a quantity (`stock_branches`, `stock_on_hand` of `GET /retail/products/{id}`), a plain warning
  says "This item still has stock in the branches you can see ..." (`inactiveWarning`). The stock-take count sheet keeps an inactive item that holds stock (`countableStock`). The list badge and the
  filter say Inactive.
- **Pickers and lists.** The sale, restock, usage and transfer pickers already ask for active items only. My stock has a Show inactive items tick
  (`include_inactive`, off by default) on the one branch and the All branches view; with it off an inactive item is not listed even while it holds stock.
- **Refusals.** Through the API a sale, restock, purchase order line or transfer of an inactive item is 422 `product_inactive` in plain words.
- **Tour.** `page-catalogue` is version 2 with an Items you stopped selling step.
- **Tests.** `catalogue.test.tsx` (the warning, the lists), `RetailProductInactiveIT` (backend, CI only).
- **Issue #830.** The Inactive tick is now **Delete this item** (see the next section); the badge and the filter say Deleted.

## Edit and delete buttons as in the old app (issue #830)

The owner's old app let people edit and delete records directly. BMS still corrects by voiding and switching off (the void model,
ADR-044 and ADR-045, is unchanged); the screens now use the old app's buttons and words, and every one keeps the record and the audit
trail underneath. No migration; two endpoints were added for the edits (review of #830), so an edit is one transaction:
`POST /retail/purchases/{id}/replace` and `POST /retail/expenses/{id}/replace` void the old record and save the new one together, and
any refusal changes nothing. A typed reason shorter than five characters is kept after the plain default ("Deleted from the sale
screen: dup"), so a void always has a full reason.

- **Delete this sale** (`VoidSaleAction`, an opened sale; `retail.sale.void` at the sale's branch, the owner's, as before). It asks
  "Delete this sale? The stock goes back to <branch>." with a line that the sale stays in the lists marked Deleted, and an optional
  reason; Yes, delete it sends the void (`POST /retail/sales/{id}/void`) with the typed reason or, when none is typed, "Deleted from the
  sale screen". Toast: "Sale deleted. The stock went back." A voided sale reads **Deleted** in the lists and "Deleted because" on the
  sale; the refusals say deleted (`sale_voided`, `sale_has_payments`).
- **Edit this sale** (issue #1010, ADR-044 decision 7; `EditSaleAction` and `EditSaleFormView` in `edit-sale.tsx`, rules in `edit-sale-state.ts`),
  on an opened completed sale, above Delete this sale, for a holder of `retail.sale.void` and `retail.sale.create` at the sale's branch (the
  owner and the administrators). It shows a note instead of the button for an imported sale, a written-off sale and a credit sale that has had a
  payment. The form lists each line with its Quantity and Selling price (the pack the line was sold in, when it has one), How is it paid? (not for a credit
  sale), and Why is it being changed? (at least five characters, required). A review line reads "Total was X, will be Y (up Z). Dated 3 Dec 2026; the
  money is recorded today, 4 Dec 2026, in today's takings and deleted sales; that day's totals stay as they were." Two Hints say, in plain words, what an edit may change (price, quantity, how it was paid), that the
  sale keeps its date so that day shows the right sales and profit, that the money is recorded today, in today's takings and deleted sales, while the totals of the day it was sold stay as they were (there is no separate corrections line), and what is refused (a
  credit sale with a payment, a sale with returns, a written-off sale, a sale made from a customer order, an imported sale). Save the corrected
  sale (the busy button, one request however often it is pressed, the form's Idempotency-Key repeated on a retry) sends `POST
  /retail/sales/{id}/edit` with only the lines and fields that changed; the toast says "Sale RS... was replaced by sale RS..., with the same date.".
  The opened original reads Deleted, "Deleted because Edited: <reason>" and "Replaced by <sale no>"; the replacement reads "Replaces <sale no>"
  and "Money counted on <day>". A refusal is said in plain words (`sale_has_returns`, `sale_from_order`, `edit_needs_approval`,
  `credit_method_fixed`, `nothing_changed`, `insufficient_stock`, `price_below_cost`); one that means the sale moved on reloads it. Layout:
  `layout/edit-sale.layout.test.ts` (Chromium, 360 and 412 px, default and large font). Tour: the "Fix a sale made by mistake" step names it
  (welcome tour version 32). Tests: `edit-sale-state.test.ts`, `edit-sale.dom.test.tsx`.
  Issue #1022: each line's Selling price box gets the same live floor check as Sell (`price-floor-state.ts`, debounced about 300ms), the
  same red field error ("The selling price is too low. It must be above the buying price.", no cost shown), and the same block for
  whoever lacks `retail.price.below_cost`; a holder of it sees the message but confirms once more ("Sell below the buying price anyway")
  before Save the corrected sale actually sends.
- **Mark as paid** (was Mark as fully paid) on an unpaid credit sale: the whole balance, dated today, in cash unless another way is
  picked; it is the same payment as Record payment (`POST /retail/sales/{id}/payments`).
- **Edit a delivery** (Past purchases, beside Correct this purchase, for the same people). Edit goes to `/staff/retail/restock?edit=<id>`:
  Buy stock opens filled in with that delivery, its own date kept (the date warning says when that day may be banked), under "You are
  editing delivery RP...". **Save changes** is one call (`POST /retail/purchases/{id}/replace`): the old one is voided through the
  correct-this-purchase void with the reason "Edited: entered again with the changes" and the form is saved as a new delivery whose
  note is "Replaces RP..., edited", in one transaction; then Past purchases opens with the toast "Delivery updated". A refusal (its stock
  moved, an item deleted since) changes nothing, and the person stays on the edit form with the reason. A delivery found voided already
  is entered again instead and ends in the saved screen. The card shows the note, so the new delivery names the old one, which stays
  marked Voided.
- **Edit or delete an expense** (Expense records, in place of Void, where the expense may be voided: `retail.cashbook.void`, the
  owner's). **Delete** asks "Delete this expense? It stops counting in the cash book and the reports." with an optional reason (default
  "Deleted from the expenses screen") and voids it; the screen says "Expense deleted." **Edit** (also needs `retail.expense.record` there)
  opens the expense form filled in; Save changes is one call (`POST /retail/expenses/{id}/replace`) that voids the old one ("Edited:
  entered again with the changes") and saves the new one with "Replaces the <item> entry of <date>, edited." after any explanation, and
  says "Expense updated". An amount that would wait for an administrator is refused (`edit_needs_approval`: delete it and record it
  again), so an expense is never voided while its replacement waits; the form stays with the reason.
- **Delete an item, category or unit.** Categories and Units say **Delete** (asked first: "Delete <name>? It is hidden from lists and
  pickers. Items, history and reports keep it, and Show deleted brings it back.") and **Bring back**; the item's edit form says **Delete
  this item** (asked first, with the stock warning when it holds stock) and Bring back. Underneath each is the switch off
  (`PATCH ... {active: false}`). A deleted row is hidden from the list until **Show deleted (N)** is ticked, and from the category and
  unit pickers unless it is the row already chosen (a category filter, one with All categories, still lists it, so its history and
  reports can be found); the Items filter offers On sale, Deleted only and Show deleted too.
- **Low stock.** The default level for an item with no minimum of its own is 10, the old app's rule (ADR-029 amended); an item's own
  minimum still wins.
- **Tests.** `sale-actions.dom.test.tsx`, `sales-wiring.dom.test.tsx`, `edit-delivery.dom.test.tsx`, `edit-expense.dom.test.tsx`,
  `delete-catalogue.dom.test.tsx`, `expenses.test.tsx`; `RetailOldAppWordsIT` (backend, CI only) proves the safe effects through the API.

## Left to do

- Analytics: export to PDF and Excel and the daily WhatsApp summary (#149 items 8), and the cash view per shop per day (item 5), which need the cash book.
- The component tests render static markup (no DOM in the test setup); the browser run above covers behaviour.
- Offline use and receipts to SMS are out of the first release; barcode scanning is built (issue #345, below).
- The tenant's timezone and a transfer number are not in the API; when they are, use them (#112).

## Sales grouped by a chain of levels (issue #341)

Amended by issue #1019 ("One level at a time for every dated record list" below): a level no longer opens nested inside its own
row with its siblings still on the page; the whole flow in this section (the chain, what each line shows, what it asks for) still
holds, only how an opened level is drawn changed.

The grouped lists of issue #328 open from the shop down to the items, the way the old spreadsheet app did: shop, year, month,
salesperson, day, product category, item, with a summary on every line. The user chooses the order and the levels.

- **Group by.** A control above the groups on All sales and Credit sales (a `details` that shows the chosen order in one line:
  "Group by: Shop, Year, Month, Salesperson, Day, Product category, Item"). Opened, it lists the levels with Up, Down and Remove
  buttons (buttons, not dragging, so it works with a thumb and a keyboard), the levels not used as buttons to add, and Use the usual
  order. The last level cannot be removed. The choice is kept per user and per list (All sales and Credit sales each have their own)
  in `localStorage` (`bms.salesChain.<list>.<user>`, read and written in try/catch; blocked or garbled storage gives the usual
  order). The key holds the user's id from `/me` (never an email or a phone number). Changing it closes every open group. When one shop is chosen
  at the top of the page the shop level is left out (it would be one line). The salesperson level is shown only to someone who may read profit
  (a cashier sees no ranking of colleagues): it is left out of Group by, of the usual order and of any stored chain, and it is shown only where profit read covers every branch in view (one shop chosen, or all of them).
- **A line** is the same header as in issue #328 (name, total, number of sales, profit when the server sent it, voided note,
  payment methods on All sales), now for any level: a shop or a person or a category by name, a period in words. At the item level it
  adds the quantity sold ("4 sold, in 3 sales"). Under a category or an item the figures are its own lines, not whole sales, and the count reads
  "in N sales" (the sales that hold it). An item row shows product, quantity, amount and profit (only when sent); at the end of the chain it opens
  onto the sales that include the item.
- **Opening** a line asks the next level with what was opened above it as filters (shop, dates, person, category, item), so a
  figure never changes when a child opens. Nothing is open to start with (little at first, expand at will). What is open is kept by
  the screen (`useChainView`, keyed by the path, so the same day under two people is two groups), so coming back from an opened sale finds
  the same groups open.
- **Where the sales are.** The last level of the chain opens onto the sales themselves, in the same cards as before, 50 at a time,
  with the filters of the whole path (including `seller_id`, `category_id` and, for an item, `product_id` on the list). A group that opens onto
  more groups also offers "Show the sales of this day" (a day) or "Show the sales here" when it is a day, when the chain has no day at all,
  or when it is the level above a last Item, so every chain a person can make reaches a sale and the Record payment and Mark as fully paid
  buttons (the `action` of `DaySales`, issue #326) still sit under each sale. Under a category or an item the sales are whole sales, so a
  line says "Whole sales that include this category (or item)." and their totals can be more than the line above; this is the one place
  where a group and the sales under it do not add up the same way.
- **Breadcrumb.** The way to the group opened last shows above the list (All sales, the shop, the year, ...). A place in it shuts
  what is inside it and shows that place again.
- **Bounds.** A level shows at most 20 years, 12 months, 31 days, 100 shops, or 50 people, categories or items; the button under it
  reads Show earlier years (or months or days) for a period, and Show more shops (or salespeople, categories, items) otherwise. The levels
  other than periods are ordered by total, which can move between two requests, so the pages are merged by `key` and a group that comes
  twice is drawn once.
- **Plain words.** Loading; a failed level shows the message and Try again; an empty list says "No sales found." (or "No credit sales
  found."), and an empty group "No sales here."
- **Mobile first.** One column on a 360px phone; the header, the figures and the Group by buttons wrap and need no sideways scroll; each
  button is at least a tap high. Not yet checked on a device or in a browser.
- **Files.** `sales-chain-state.ts` (pure rules: the levels and their words, move, drop, add, the remembered chain, what a group selects,
  the open paths and the breadcrumb), `sales-chain.tsx` (the levels and `useChainView`), `sales-group-by.tsx` (the control), the
  mock `api/retail-chain-mock.ts`, and tests `sales-chain-state.test.ts`, `sales-chain.dom.test.tsx` and `retail-chain-mock.test.ts`.
  `sales-grouped.tsx` keeps only `useRootFigures` (the search box count); the year, month and day components of issue #328 and their
  tests were removed.
- **Tours.** `retail-sales` (version 5) and `admin-welcome` (version 7) get a Group by step on the retail home; the Help pages
  `page-sales` and `page-credit-sales` (version 2) get a Group by step and a line about the breadcrumb.

## Sales grouped by how they were paid (issue #970)

All sales adds Paid by to the levels of Group by (`method`), between Day and Product category, so a chain such as Month, then Paid by
works as well as Paid by alone. It is not in the usual order: a person adds it from Not used, and Use the usual order takes it out
again. Credit sales do not offer it (every sale there is Credit), and a stored chain that holds it reads without it there.

- **A line** is Cash, Mobile money, Bank or Credit, in that order, with the amount, the number of sales and the share of the total
  of the lines beside it ("60% of the total"), which add up to the line above. The ways of paying under it are not repeated.
- **Credit** also says what is still unpaid ("UGX 600 still unpaid"), so the amount sold is not read as money received.
- **Credit payments received.** Cash, Mobile money and Bank add a second line "Credit payments received 1, UGX 400" when payments on
  credit sales came in that way in the period. It is never part of the line's amount, so the lines still add up to the period.
- **Opening** a line passes its way of paying to the next level and to the sales listed under it (`payment_method`), as the Paid by
  filter does.
- **Files.** `sales-chain-state.ts` (the level, `usualLevels`), `sales-chain.tsx` (the figures), `sales-grouped-state.ts` (`shareOf`),
  `sales-group-by.tsx` (`usual`), tests `sales-paid-by.dom.test.tsx`, `sales-chain-state.test.ts`, `sales-grouped-state.test.ts`.
- **Tours.** `page-sales` version 4 names how it was paid in its Group by step.

## The shop list and the Cash or Profit switch of the sales reports (issue #975)

The owner's AppSheet reports ("View sales Data by cash" and "View sales Data by profit margins") show the sales beside a list of
shops, All first, each with its total, and a tap on a shop shows only that shop. All sales and Sales analysis now read the same way.

- **The shop list** shows only with All branches chosen at the top (one shop chosen there is already that shop). It lists All and every
  shop the report itself reads (All sales: where the person holds `retail.sale.read`; Sales analysis: also
  `retail.sale.all_sellers`), never every branch of the session; a store is listed only when it has sales. Each has the total of the
  report's own period and filters; a shop with no sale shows UGX 0. A change of branch at the top starts the report on All again. A closed shop (the session lists active branches only) shows only when it has sales in the range, under its own name, so All is never short of it. Until the figures are whole and current the totals say Loading, and Not shown with a line saying so if they failed; never UGX 0 or an older range's totals. A page of shop totals that fails stops the reading. A tap narrows the
  report to that shop (All sales: the groups and the sales; Sales analysis: the whole report, asked again for that shop); the list
  keeps every shop's figures while one is shown. On All sales a tap also closes the open groups.
- **Cash or Profit** is a `Segmented` above the list, only for someone who may see profit; All sales starts on Cash, and Sales analysis on Profit, as it showed its Profit and Margin columns before. In the profit view the
  shop totals are the profit, a group of All sales leads with its profit and its sales follow ("UGX 55,000 profit, sales UGX 200,000"),
  and Sales analysis shows its Profit and Margin columns (on a phone, Profit is the figure column with the sales under it). In the cash
  view Sales analysis shows no profit column. On Sales analysis the switch also shows when only the one shop chosen carries profit. All in the profit view is a sum only when every shop has a profit figure.
- **Where the figures come from.** Nothing new is computed: All sales reads the shop level of the sales summary under the list's
  filters (the same figures as a Shop group), every page of it, Sales analysis its own `by_branch`, which now lists every shop that sold; its By branch table still shows only the Rows to show number.
- **Look.** On a phone and a tablet a row of chips, each 48px with the name and the total under it, 8px apart, scrolling inside the row;
  on a laptop (from 1024px) a rail at the left of the report, one 48px row per shop with the total at the right. The chosen shop is
  raised as a chosen Segmented option, with no coloured edge. All sales takes the wide page when the list shows.
- **Files.** `shop-rail.tsx` (`ShopRail`, `ReportViewSwitch`, `railEntries`, `shopsWithFigures`), `sales.tsx` (`useShopFigures`),
  `sales-analysis.tsx`, `sales-chain.tsx` (`profitView`), `.shop-rail` in `retail.css`; tests `shop-rail.dom.test.tsx`,
  `layout/shop-rail.layout.test.ts`.

## Group by amount on All sales (issue #983)

The owner's AppSheet reports group the sales by the value of one figure per sale: in "View sales Data by profit margins" each
header is a sale's profit (10, 20, 40 and so on) and in "View sales Data by cash" the sale amount, smallest first. All sales now
offers the same.

- **The choice** is a Group by amount checkbox under Group by, off to start with and kept with the rest of the list when a sale is
  opened and Back is pressed (issue #933). It works with the Cash or Profit switch of #975: in the cash view the sales are grouped
  by their sale amount, in the profit view by their profit. A one line hint says which.
- **Where.** It groups the sales under an opened group of the chain (#341, #970), the rows the list already loaded; the groups of
  the chain above are unchanged. With Show more the new sales join their groups. While more sales can be loaded a hint says the
  groups hold only the sales loaded so far.
- **The headers.** Each distinct value is a header in the look of the chain's groups: the amount as "UGX 10,000", "Total UGX 20,000"
  at the right and the count under it ("2 sales"). In the profit view the sales with no profit figure come last as "No profit
  figure", with no total (never UGX 0 read as a figure, and never a dash). A deleted sale is listed but not counted ("1 sale, 1
  deleted, not counted"). Under each header are the list's own sale cards with their Open and Record payment buttons.
- **Many values.** Up to 12 distinct values every group starts open; above that every group starts closed, and a closed group draws
  no rows, so a long list costs one header per value. Whether they start open is decided when the sales first come and held while
  Show more adds sales. Expand all and Collapse all change every group.
- **Where the figures come from.** Each sale's `total_minor` and `profit_minor` as the sales list sends them; a group's total is
  their sum. No figure is calculated differently.
- **Look.** 48px headers 8px apart, Expand all and Collapse all 48px and 8px apart, tabular figures, one border all round.
- **Files.** `sales-amount-groups.tsx` (`amountGroups`, `AmountGroups`), `sales.tsx` (`DaySales`, `AllSales`), `.rt-amounts-controls`
  in `retail.css`; tests `sales-amount-groups.test.ts`, `sales-amount-groups.dom.test.tsx`, `layout/sales-amounts.layout.test.ts`.

## Stock and past restocks grouped by a chain (issue #350)

Amended by issue #1019 ("One level at a time for every dated record list" below): "what is open is kept in the screen" now means
one level drawn at a time, an All row first, with a breadcrumb back to the others; the chain, its levels and what each line shows
are unchanged.

The Group by chain of the sales lists (issue #341) is offered on My stock and on Past restocks. Both stay as they were until
the person chooses **Grouped** (a switch of two buttons, Flat list and Grouped, remembered per person and list in `localStorage`
under `bms.listView.<list>.<user id>`). Then the Group by control and the groups appear; what is open is kept in the screen, so a
restock opened for correction and closed finds the same groups open. Nothing is open to start with.

- **Stock:** levels shop and product category (`bms.listChain.stock.<user id>`, default category then shop
  since issue #1397, so the first screen is each category over all the shops; an order a person chose is kept). Every block is the
  server's summary of its group (`GET /retail/stock/summary`): how many items, You paid and You can sell it for side by side when
  the server sent them, how many items have no buying or no selling price and how many are below zero (never taken off). The first block is the server's total of
  the level and opens everything. The heading over them sticks under the top bar and the search, and names the shop, or All shops
  (Your shops for a person kept to some), and the category once one is opened; closed shops and inactive items with stock are named as not
  counted (FR-RET-143). It sticks at `--under-the-bars`, set in one place (`under-the-bars.ts`). The items of the last opened group are the screen's own stock table (flat, no
  category sections) for that shop and category, so **Change** on a stock row works inside the groups; with no shop in the
  chain the all-branches table or cards for the category. With one shop chosen at the top of the page the shop level is left out.
  The search, category, negative and stock-level filters apply to the groups and to the items. A "Include closed shops that still
  hold stock" box replaces the closed-shops hint while grouped.
- **Past restocks:** levels shop, year, month, day, supplier, product category and item (`bms.listChain.restocks.<user id>`, default
  in that order; the day straight after the month since issue #1139, ADR-168, and a remembered old usual order moves to it). Every line shows how many restocks, how many were voided and are not counted, what was bought at cost only when the
  server sent it, and at the item level the quantity bought with its unit. The restocks of the last opened group, and "Show the
  restocks here" on a day, on any level of a chain with no day and above a last item level, are the screen's own cards, so **Correct
  this restock** and its void work inside the groups. Under a shop, a category or an item the cards are whole restocks that include
  it (their totals can be more than the line above); under a shop the note also says each card shows the quantities and the total for
  every shop the person can see (#372). The From, To and Show filters of the page apply to the groups and the cards.
  Restocks with no supplier are one group, "No supplier".
- Components: `list-chain.tsx` (the view switch, Group by, the tree), `list-chain-state.ts` (levels, remembered choice, selection),
  `stock-grouped.tsx`, `restocks-grouped.tsx`. The tours `page-stock` (version 3) and `page-restocks` (version 2) have a Grouped step
  that explains Group by.

## Amount received and change to give (issue #346)

For a cash sale the seller types what the customer handed over and the form shows the change to give back, as at a supermarket
till. Barcode scanning is a separate ticket (#345) and is not part of this. PWA only: no migration, no API change.

- **Where it shows.** In the row Work out the change under How is it paid (issue #1502; before, a box under the Total), only while Cash is chosen. Folded, the row says the change, and it stays open while the amount is wrong. Mobile money, bank and
  credit hide it. The form has no reference field for mobile money or bank today, so none was added; credit is unchanged.
- **The field.** Amount received (UGX), numeric keyboard, whole shillings. Commas and spaces are allowed ("20,000"). The quick buttons
  are 1,000, 2,000, 5,000, 10,000, 20,000 and 50,000 (each sets the amount to that note) and Exact (sets it to the total, disabled while
  the total is 0). Change to give appears in large plain figures (the same style as the Total) once the amount covers the total; Exact
  shows UGX 0.
- **What is refused (Save stays off, the reason is in words).** An amount below the total: "Enter at least the total, UGX 15,500." (the
  backend has no part payment on a cash sale, so there is no "part paid" choice; a part payment is a credit sale or a payment recorded
  later). A negative: "The amount cannot be negative." A decimal: "Type whole shillings only, for example 20000." Letters or signs:
  "Type numbers only, for example 20000." More than UGX 100 billion: "That amount is too large. Check the figure." An empty field is allowed:
  the customer paid the exact amount and no change was asked for, so the quick sale is as fast as before.
- **Display only.** The sale is saved at its total. The amount received is not sent to the server, not stored in the saved draft
  (`usePersistedDraft`), and not in any storage; it lives in the form's own state, so a new sale starts empty, Clear this sale empties it and
  a reload loses it. The daily Cash book keeps counting the sale total, not the cash handed over.
- **Receipt.** After saving a cash sale where an amount was typed, the receipt adds "Received UGX 20,000. Change given: UGX 4,500". No
  amount typed, no line. Mobile money, bank and credit receipts are unchanged.
- **Several items.** The total is the sum of all lines, so the change follows every item added or removed.
- **Permission and double tap.** Whoever may record a sale (`retail.sale.create`) sees it; nothing new. One request however often
  Save is pressed, as before.
- **Mobile first.** One column at 360px; the note buttons wrap and are at least a tap high; the change is the largest figure on the form.
  Not yet checked on a device.
- **Files.** `sale-change-state.ts` (reading what was typed, the change, the refusals, the notes), `sale-change.tsx` (`ChangePanel`,
  `ReceiptChange`), tests `sale-change-state.test.ts` and `sale-change.dom.test.tsx`. `sale.tsx` only keeps the typed text in one
  `useState`, draws the panel under the Total, adds its refusal to the form's problem and passes the amount to the receipt, so a barcode
  scanner added to the same form does not collide with it.
- **Tours.** `retail-sales` (version 6) and `admin-welcome` (version 9) get a Cash and change step on the sale screen (skipped when the
  customer pays another way); the Help page `page-sale` shows it too.

## Navigation and tour coverage (issues #336 and #337, ADR-049)

Audit of 2026-10-20 over every staff route in `frontend/src/app/router.tsx` (the retail and lending routes and the staff routes beside them; the sign-in,
sign-up, platform console, member area and style routes are not staff screens and are outside this rule). One row per route: the breadcrumb label it
declares, its page tour in `frontend/src/tour/`, and the cross links this change added. Frontend only: no API, schema or permission change, no new screen.

**Result.** 105 staff routes. Breadcrumbs: 105 of 105 (they are structural: each route declares a `crumb`, a test fails without one, and the detail pages
name their last crumb after the entity they load). Page tours: 29 before this change, 105 after (76 added, each version 1; no existing tour's copy
changed, so no existing version was bumped). `tour/route-coverage.test.ts` now fails when a staff route has no page tour, and the `tour-guard` CI guard fails a
pull request that adds or renames a route without a change under `frontend/src/tour/` or a `TOUR-EXEMPT: <reason>` line in its body (ADR-049).

**Added after the first audit (merge of main, 2026-10-20).** The routes that arrived with the Controls page (`/staff/retail/controls`, tour `page-controls`), the two-step policy page (`/staff/setup/two-step`, `page-two-step`) and the user's own two-step page (`/staff/two-step`, `page-own-two-step`, added here) each have a page tour, so the count stays complete; `route-coverage.test.ts` is what keeps it so. The table of the first audit is now in `docs/ui/ux-audit.md`.

**Conventions the tours follow.** A tour is data in one of the slice files (`tours.ts`, `tours-customers.ts`, `tours-retail-reports.ts`, `tours-retail-cash.ts`,
`tours-retail-purchasing.ts`, `tours-lending-more.ts`), `page` is the route path (`$name` matches any one segment), plain words, one step per main action,
`optional: true` for a step a permission or setting can hide. Its anchors are `data-tour` attributes on markup the screen draws before any data
arrives, because `tour/test-kit.tsx` renders each step's screen statically and fails when the anchor is missing; a detail page exports the body it draws for
a given id so the test can render it. Cross links show only when the user may open the destination (`retail/screen-link.tsx`, `ToStock` and `ToSales` in
`analytics-ui.tsx`).

**Cross links that could not be added without a new screen or a search parameter** (left as they were, listed so a later slice can take them):
a sale number opens nothing by itself, because a sale opens in place inside All sales and Credit sales, which take no sale parameter, so a sale number on a
credit note, a return, an account statement or a credit control row stays plain; a product name opens the Stock list, not that item, because Stock takes no
item parameter; a branch name opens Stock for the session's branch, not the named one, so branch names in the cash records stay plain (the branch roles page opens
Stores and shops, which lists every branch); category and unit rows open the unfiltered items list, because the items page keeps its category in local
state; Insights drill-down rows carry no ids; the used, damaged and found-missing counts on Stock health have no list screen (since #798 Items takes
`?category=` and the used and damaged counts open Past usage and damage; since #863 unit rows, Insights ids and found missing
open their records too). A product opening "its stock and history" is
therefore as far as the existing routes go: Stock, and Past restocks and Stock moves for the history.

**The table of 105 routes moved** on 2026-11-14 (issue #336) to `docs/ui/ux-audit.md`, which now has every staff route
with a column per rule, the current tour versions and the screen tickets. Since then a sale number, an item name and a
branch name open their own record page (`/staff/retail/sales/$saleId`, `/staff/retail/items/$productId`,
`/staff/retail/branches/$branchId`), not the Stock list or All sales; the notes below keep the history of how that came.

**Stable addresses for one record (issue #336, task #794).** The three gaps named above are closed without a new route: a
route that opens one record reads it from the address. `/staff/retail/sales?sale=<id>` (and `/staff/retail/credit-sales?sale=<id>`)
opens that sale whatever branch is in use, Back to the list clears it, and a change of branch made after it opened closes it
as before (the branch settling while the page loads does not);
`/staff/retail/stock?item=<id>` shows that one item (found by its code, inactive included, the category chip ignored) with
Show every item, and typing a search leaves it; `/staff/retail/stock?branch=<id>` switches to that branch once when the person
works there, then drops it from the address, and says so otherwise; both together open that item at that branch, which is what a
row of one branch links to (Stock value, Stock health, slow movers, damage and use). `SaleLink` (`retail/screen-link.tsx`) now makes the sale number on a credit note, a return,
an overdue row of Credit control, a delivered order and a converted quotation open the sale; `ToStock` takes `item` or
`branch`, so the item and branch names on Sales analysis, Margins, Daily profit, Stock value, Stock health (its damage and use
section too), slow movers, What my stock is worth and a saved stock move open that item or branch. Tested in `retail/record-links.dom.test.tsx` and
`retail/links-retail-reports.dom.test.tsx`. Still plain: category and unit rows, Insights drill-down rows, the used, damaged
and found-missing counts on Stock health, and the allocations on an account's payments (listed in the follow-up issue #798).

**Closed by #798.** `/staff/retail/catalogue/products?category=<id>` chooses that category's chip once and leaves the address
(`ToItems` in `analytics-ui.tsx` draws the link), so the category names on Stock value's By category and on Business
evaluation open their items; the Stock link of an item row opens that item. `/staff/retail/usage-history?branch=<id>&from=&to=`
opens Past usage and damage on those days, switched to that branch the way Stock is (`useBranchFromAddress` in
`screen-link.tsx`), and `ToUsage` makes Stock health's Used and Damaged counts open it. The allocations of a payment on account
and the sales before system start on the statement carry the sale id already, so `SaleLink` opens them. Tested in
`retail/record-links.dom.test.tsx`. Left for #863, each needing the server or a new screen, all closed there:

- [x] Unit rows: `GET /retail/products` takes `unit_id` (the items whose own unit is that unit or that have an active package
  of it), and the Items link of a unit row on Units opens `/staff/retail/catalogue/products?unit=<id>`. Items shows that
  unit's items for the visit only, every category, the saved chip untouched (`useChosenChip.visit('')`), with Show every unit;
  a unit that is gone is said, and every unit shown. The link is drawn for a session that may open Items (`products`).
- [x] Insights drill-down ids: every table with a loan or member number carries `loan_id` and `member_id` as columns of
  kind `id`, from the same rows under the same filter; the screen does not draw them, and the CSV leaves them out. A loan
  number opens `/staff/lending/loans/<id>` for `lending.loans.read` (the gate of Loans), a member number
  `/staff/lending/members/<id>` for `lending.members.read` (the gate of Members, `showMembers`); plain text otherwise.
- [x] Found missing: a filter on an existing list fits, so no new screen. `GET /retail/stock/movements` takes
  `found_missing` (the short lines of committed stock counts, the rows Stock health counts), and Stock health's Found
  missing count opens `/staff/retail/usage-history?branch=<id>&from=&to=&kind=missing` (`ToUsage`, gated on `stock`, the
  gate of Past usage and damage), which lists those lines with Show used and damaged. Each line's item opens its stock at
  that branch (`ToStock` with `item` and `branch`); the cost shows only with `retail.profit.read`, as the server sends it.

Tested in `retail/record-links.dom.test.tsx`, `insights/screens.test.tsx`, `api/retail.test.ts`, at 412px in
`layout/usage-history.layout.test.ts` and `layout/buttons.layout.test.ts` (`items-unit`), and on the server in
`RetailNewItemPacksIT`, `InsightsGoldenIT`, `InsightsRulesTest` and `RetailStockHealthIT`.

## The three rules, screen by screen (issue #336, task #794)

The current audit, one row per staff route with a column per rule, is `docs/ui/ux-audit.md` (moved there on 2026-11-14);
this section is the record of the 2026-11-03 pass and its fixes.

Audit of 2026-11-03 over the staff routes in `frontend/src/app/router.tsx` (136 routes: the 105 of the first audit and those added since;
the same exclusions as above, and the component kit), brought up to date on 2026-11-05 with the three routes main gained since
(139 routes; see "Added since the audit" below). Rule 2, cross links, was the first audit's table, now a column of `docs/ui/ux-audit.md`. The rules are in
`docs/ui/ux-rules.md`. Rule 1 is "show little, let people open more": a list that can grow is grouped with a summary on each
group header, or paged, and a record keeps its long sections closed. Rule 3 is "no training needed": plain words (a word a
shop owner would not use has a help tip), one primary action per view, and an empty list that names the next step.

**Result.** Rule 1: 133 of 139 pass, 6 break. Rule 3: 101 of 139 passed before this change and 38 broke; this change fixes
27 of them (the empty states, and three screens with a second brand button), so 128 pass and 11 are left. `/staff` is in both tables below: its empty state is fixed, but its KYC heading still breaks
rule 3, so it counts among the 11 left. Issue #798 (2026-11-06) fixed the 6 rule 1 screens and the 11 rule 3 lines left, so
both rules now pass on all 139 routes (the lines are ticked below); the rule 2 links that needed the server or a new screen are closed by #863 (ticked in "Navigation and tour coverage" above). Every route not
named below passes both rules: the sales, stock, restock, controls and cash record lists are grouped; members, loans,
collateral, documents, opt-outs, the purchasing lists, buyers and suppliers are paged; the reports are bounded by a date
range or a top count.

**Rule 1: screens that broke it** (all larger, left for the follow-up issue #798, all fixed there; so 139 of 139 pass):

| Route | What broke it | Fixed in #798 |
|---|---|---|
| `/staff/retail/transfers` | The last 50 moves as one flat list, with no group by day and no Show more | [x] One header per month with the count of moves; Show more moves |
| `/staff/retail/in-transit` | Every move opens with its whole receive form and its take-back form, so each card carries a brand button | [x] The summary first; Check what arrived and Take this back are plain buttons that open their form |
| `/staff/retail/valuation` | By item lists every stock row of every branch, flat, under the category summary | [x] Grouped by category (`GroupedBodies`), each header with its count and stock at selling price, never a cost |
| `/staff/retail/cash-summary` | Every day and shop card shows about twenty money lines open; closing and expected cash first, the rest behind a button | [x] Shop, year, month, day drill-down with cash in, cash out, expected and closing on each row; a day opens every line (#1164) |
| `/staff/retail/expense-lists` | Every category card is fully open: rename, switch, every item and an add form | [x] Closed to the name and the item count until tapped |
| `/staff/retail/accounts/$customerId` | Payments taken lists up to 50 receipts open and stops at 50 with nothing said | [x] Paged by 50 under one header per month; says older ones are not shown and offers Show older payments |

**Rule 3: screens that broke it.** Fixed here (the empty text now names the next step, or the second brand button is gone):

| Route | Fixed |
|---|---|
| `/staff` | No members yet now points to New member (the KYC heading is left, below) |
| `/staff/retail/catalogue/products` | Empty: add one with Add an item, or choose another category |
| `/staff/setup/referrals` | Empty: share the link above |
| `/staff/setup/billing` | No payment yet: says a payment for the plan shows here |
| `/staff/retail` | By shop, when empty, says to buy stock or record a sale |
| `/staff/retail/sales`, `/staff/retail/credit-sales` | The empty list says how a sale or a credit sale gets there |
| `/staff/retail/orders` | The step tiles are chips, not brand buttons, so New order is the one primary; the empty list points to it |
| `/staff/retail/purchase-orders` | The status filter is chips, not brand buttons; the empty list points to New purchase order |
| `/staff/retail/quotations` | Empty: make one with New quotation |
| `/staff/retail/goods-received` | Empty: receive against an order, or without one |
| `/staff/retail/supplier-bills`, `/supplier-payments`, `/supplier-credits`, `/landed-costs` | Empty: names the button that adds one |
| `/staff/retail/returns` | Empty: open the sale and choose Return goods |
| `/staff/retail/accounts` | Empty: a buyer shows after a sale on credit |
| `/staff/retail/catalogue/suppliers`, `/catalogue/buyers` | Empty: add the first one above |
| `/staff/retail/price-lists`, `/staff/retail/customer-groups` | Empty: names the add button |
| `/staff/retail/transfers` | Empty: use Move stock to another branch |
| `/staff/retail/catalogue/import` | After a clean check, Check these items is a plain button and Add N items the one primary |
| `/staff/lending`, `/staff/lending/investments`, `/staff/lending/savings` | No match: change the search, or start one (savings: from the member's page) |
| `/staff/lending/savings/products`, `/staff/lending/investments/products` | Empty: add the first one with New product |

Left for the follow-up issue #798 (each needs a look at the flow, not only a sentence), all fixed there, so 139 of 139 pass:

| Route | What broke it | Fixed in #798 |
|---|---|---|
| `/staff/lending/existing-loans`, `/existing-loans/import` | After a check, Check and Record are both brand buttons | [x] Once there is something to record, Check is a plain button |
| `/staff/lending/members/$memberId` | For a checker, Change details and Details are correct are both brand buttons | [x] While the details wait for this checker, Change details is a plain button |
| `/staff/assistant` | With the assistant off, Switch on and Save the limit are both brand buttons; the daily limit ("Tokens a day" then) has no help tip | [x] Save the limit is plain while the assistant is off; Tokens a day has a tip |
| `/staff/payments` | With a key saved but not checked, Test connection and Save are both brand buttons | [x] Save the key and secret is plain while a saved key waits for its test |
| `/staff/sms`, `/staff/sms/opt-outs` | Two brand buttons in one state (Switch SMS on and Save changes; Add to the list twice) | [x] Save changes is plain while SMS is off; one number's Add is plain once a pasted list is checked |
| `/staff` | The column heading KYC has no help tip | [x] KYC has a tip |
| `/staff/lending/investments/$investmentId` | "Return accrued" is an accounting word; "Return earned so far" would do | [x] Return earned so far; the transaction reads Return earned |
| `/staff/insights` | "Portfolio at risk" and "From posted journal lines only" have no help tip | [x] Both have a tip |
| `/staff/retail/catalogue/suppliers/$supplierId` | No deliveries from this supplier yet: does not say a restock from them shows here | [x] "When you buy stock from them, the delivery shows here." |

The tips are in `frontend/src/app/help-tips.ts` and proven in `areas/staff/rule-three.dom.test.tsx` (named in the help tips
guard), with the one brand button of the assistant and payments forms; the existing loans test checks Check and Record; the
short cards of rule 1 are laid out at 412px in `layout/short-cards.layout.test.ts`.

**Added since the audit** (merged from main on 2026-11-05; the screens this change already covers keep their fixes):

| Route or section | Rule 1 | Rule 3 |
|---|---|---|
| `/staff/retail/items/$productId` (item page, #813) | Passes: movements are paged with Show older movements, and filtered by shop and days | Passes: no brand button competes, and the empty list offers Count it now or Show everything |
| `/staff/retail/restocks/$purchaseId` (one purchase) | Passes: one record | Passes: one primary (Void and enter it again) |
| `/staff/retail/catalogue/suppliers/$supplierId` (one supplier, #820) | Passes: deliveries are paged with Show older deliveries | Fixed in #798: the empty deliveries text, above |
| `/staff/retail/catalogue/suppliers` (now `suppliers.tsx`) | Passes: searched | Fixed here again: Empty: add the first one above |
| Damage and use on `/staff/retail/stock-health` (#822) | Passes: grouped by shop with the shop total on each header | Passes; its item and shop names now open Stock (`ToStock`) |

## Controls (issue #358, part of #357, ADR-047)

A read-only page for the tenant administrator and anyone given `retail.controls.read`: what deserves a second look, metrics first,
details on drill-down. `/staff/retail/controls`; breadcrumb Retail > Controls; a tile on the retail home for a holder of the permission.
No migration beyond the permission; no write anywhere on the page.

- **Days.** Today, This week (Monday to today), This month (the 1st to today) or Choose days (two dates, at most 366 days). Every count is
  set against the days just before ("the day before", "the 7 days before"). "Cancelled at once means within" is a choice of 2, 5, 10, 15, 30
  or 60 minutes.
- **Cards.** One tappable card per kind of thing, in a fixed order: Sales cancelled, Cancelled at once, Goods taken back, Credit written off,
  Prices changed, Discounts given, Purchases cancelled, Quantities corrected, and Sold below cost (only when the server sent it, that is for someone who may read profit in every shop shown; a line
  of words says so otherwise). Each shows the count (for a price, a discount or a cost it says "3 lines in 2 sales, lines worth ..."), what it is worth at sale prices, the rate ("2.5 per 100 sales", always sales with such an event per 100 sales entered, so the units match), the trend ("Up 3, from 5
  in the 7 days before"; "None, and none in ...") and its share of the value of sales. A card whose capability is off and never counted says
  "Not switched on for this business, so nothing is recorded" instead of a calm zero. A card is a button: the chosen one sets the table below.
  No red or green: the page lists, it does not judge.
- **Tables.** Under the cards, the chosen kind grouped by a chain of Shop, Person, Day, Reason and Approver, in the usual order, with the same Group
  by control as All sales (move, remove, add; kept per user in the browser; the shop level is left out when one shop is chosen at the top).
  Each line is a button with the count, the value and the rate; opening it shows the next level and, on the last, the individual records
  (sale number, time, person with "(deactivated)" when they are, shop, reason or "No reason recorded", item, amount) with Open sale, which
  shows the sale as the sales lists do and comes back to the same groups. A group that opens onto groups also offers Show the records here.
  The path shows as a breadcrumb above the groups. Imported history is not counted. **Person is whose sale it was**, also for a cancelled
  sale or a return, so the cashier whose sales were cancelled carries the count and the administrator who cancelled them does not; the
  administrator is the **Approver** level and the "Cancelled by ..." line of a record (the lines of a sale have no approver, so the level is
  left out for them). Shops, people and approvers are listed by name, never by count or rate. A person the server cannot name reads Unknown
  person, is counted and cannot be opened. Try again shows when the figures or the patterns could not be read.
- **Rates.** "per 100 sales" is the count over the sales that person, shop or day entered, so a busy person and a quiet one can be compared;
  a person who entered none has none ("no sales of their own to compare with").
- **Repeat patterns.** A strip under the tables in plain sentences, by shop and name: "5 of the 13 sales Test Seller One entered at Test Branch
  Gayaza were cancelled (38.5 per 100). The shop's own is 14.0, so 2.8 times." Only from 3 cases over 10 sales, and the page says it is a reason to look, not
  a finding; the approver is never in it. An item reads "5 of the 20 lines of Test Cable 2m sold at ... were on cancelled sales".
- **Export.** Export CSV under every list saves what is on screen (the groups, or the records with the time in words and the approver, or the patterns) from the browser, so it can
  never hold more than the person may see; a text that begins with `=`, `+`, `-` or `@` is written as plain text.
- **Permission and branch.** `retail.controls.read` only; the sales list is a separate permission, so Open sale is offered only to someone who
  may also read sales. The server limits every figure to the shops of the permission's scope.
- **Mobile first.** One column at 360px; the day buttons wrap, the cards are two across (four on a wide screen) and at least a tap high, each
  record is a card of its own; nothing needs sideways scroll.
- **Files.** `controls.tsx` (the page), `controls-state.ts` (the days, the words, the chain, the CSV; tests in `controls-state.test.ts`),
  `controls.dom.test.tsx`, `api/retail-controls.ts`. The Group by control (`sales-group-by.tsx`), the breadcrumb (`GroupTrail` in
  `sales-chain.tsx`) and the chain helpers (`sales-chain-state.ts`) are generic over the levels and shared with the sales lists.
- **Tours.** `admin-welcome` (version 10) has a Controls step on the retail home; the Help page `page-controls` (version 1) walks the days, the
  cards, Group by, the tables and the patterns.
- **Stock cards.** Restocks cancelled and Quantities corrected (#356) are cards too: a count and a value, no rate (not about sales), no Open sale
  on their records, and no Approver level for a correction.
- **Credit written off (issue #357, ADR-087).** A card after Goods taken back: the credit sales written off in the days, worth what the
  buyers still owed (never the loss, which can be a cost), with the rate per 100 sales and the share of sales like the other sale cards.
  Person is whose sale it was; the record reads "Written off by ..." and opens the sale. Not in the repeat patterns.
- **Menu.** Controls is a row of the Business group of the grouped menu (#564, ADR-086), after Reports, for a session that may
  open the page; on the page, Controls is the current row and Reports is not.
- **Not yet.** Groups 2 to 6 of #357 are separate pages.

## Sizes and colours (issue #384, ADR-051, FR-RET-51, FR-RET-52)

For a shop that sells one design in several sizes, colours or prints (a romper in 0-3m, 3-6m and 6-12m, in Blue and Pink; a cable in
1.5mm and 2.5mm). Each size and colour is an item of its own everywhere stock is touched, named with its size and colour: "Baby romper
(0-3m, Blue)". So a sale, a restock, Move stock, a stock-take, Usage and damage and Take goods back pick it like any item, and the
stock list shows it on its own row.

- **Items** has a second button, **Add an item with sizes and colours** (`/staff/retail/catalogue/products/sizes/new`). The owner types
  the name, the category, the unit and the prices once, then the sizes and the colours or prints, each list separated by
  commas. The list of what will be made shows at once, each with its item code made by the app from the category's next code
  (`BLB-0007-03M-BLUE`, shown as text, never typed: issue #562) and its price, which the owner may change (a bigger size that costs
  more); two that would share a code are flagged in plain words. **Make these 6** saves exactly that list.
- **The item's page** (`/staff/retail/catalogue/products/sizes/$familyId`, crumbs Catalogue, Items, then the item's name): the stock of
  every size and colour together, per shop or store the person may see and in all; each size and colour with its code, price, cost
  (with cost read) and stock, with **Change price** and **Change** (its size, colour, on sale; the code never changes); **Add more sizes or colours** (a
  new print is made in every size the item has, at the price of its first size); **Change the name or category** (every size and
  colour follows). Links to Items, Sell, Restock, Move stock, Stock and Sales.
- **Add an item asks too** (issue #697, ADR-111, FR-RET-83): after the smallest unit, "Does it come in different sizes, colours or
  types?" No or Yes. Yes shows "What kind of size?" (Clothes, Shoes, Bulbs (watts), Cable (mm), Other) as chips, that kind's
  ready sizes as chips, the sizes the shop typed before (Your sizes), the ready colours and the shop's own as chips, and beside
  each list a box with **Add** to type one more. Every chip is a 48px toggle (`.find-chip` in `.option-chips`), filled when
  chosen, with no stripe. Under the prices, "Price of each of the 3" is the preview of the sizes screen, each starting at the
  item's prices; at least two. The packages apply to every size and **Add item** saves it all in one request. Files:
  `new-item-sizes.tsx`, the ready lists in `api/retail-variants.ts`. Screenshots in `docs/ui/sizes-colours-697`.
- **An existing item** gets **Give this item sizes and colours** on its edit form: the owner says which size or colour its stock is
  now; it keeps its code, prices, stock and history, and the others are made at its prices.
- **Put items together as sizes of one item** (`/staff/retail/catalogue/products/sizes/join`, a third button on Items): for a shop
  that typed one item per size. Since issue #707 it is three plain steps with one search: **1. Pick the items** (each match says
  Tick or Ticked, the ticked items are listed with Remove, 2 or more are needed), **2. Name the item** ("What do customers call
  it?", suggested from the words the ticked items share, `joinSuggestion`), **3. Check the sizes** (each item's size suggested
  from the part of its name that differs, editable, with an optional colour or print), then **Put them together**. The success
  screen says "Twin cable now has 2 sizes" with **Open it** and **Put more together**. **Add more sizes to an item that already
  has sizes** is a small button under the steps: it asks for one size of that item, then the same three steps add to it (the item
  keeps its name and category). Each item keeps its code, price, stock and history. Tour `page-sizes-join` version 4 follows the
  steps; `page-products` is version 3 with a Join step.
- **A name another item has** (on Add an item with sizes and colours and on Join) is refused in plain words naming the one that
  exists; an administrator may use it anyway, with a reason only where the business asks for reasons.
- **A size's own edit form** shows its name, category and unit as the item's, with a link to change them on the item's page, and lets
  the size, colour, code and on sale change. A card in the Items list shows the size and colour and **All sizes and colours**.
- **All sales, Credit sales and Past restocks (grouped)**: the Item level shows an item with sizes once, every size and colour
  together; the new level **Size and colour** splits it. The level is offered in Group by only once the business has an item with
  sizes, so a shop without them sees the lists as before.
- **Files.** `catalogue-variants.tsx` (the new item screen, the panel for an existing item, the preview, the level hooks),
  `catalogue-family.tsx` (the item's page), `api/retail-variants.ts` (the same combination and code rules as the server; tests in
  `retail-variants.test.ts`), `catalogue-variants.dom.test.tsx`, `api/retail-variants-mock.test.ts`.
- **Tours.** `page-products` version 2 (a Sizes and colours step), `page-sizes-new` and `page-sizes`.
- **Photos (slice 2, ADR-053).** Add a photo on an item's edit form, on the item's page (for every size) and on a size's Change form
  (for that size alone). A PNG, JPEG or WebP up to 5 MB; a larger file or another type is refused in words before it is sent. The
  photo shows on the item cards, the item's page and in the item picker of the sale, restock and stock screens, so the right print
  is easy to pick. Take the photo off removes it from the screens; the file is kept. `item-photo.tsx`; tour `page-sizes` version 2.

## Orders (issue #385, ADR-052)

For shops that sell through WhatsApp, Instagram, Facebook and phone calls and deliver. BMS keeps no chat, storefront or checkout of its
own: the order is copied from the chat, so the form asks for the phone first and fills in the rest.

- **Orders** (`/staff/retail/orders`, `orders.tsx`, rules in `orders-state.ts`): the board (New, Packed, Out for delivery, To deliver today,
  Late, and Delivered today) as buttons that filter the list; New order for the chosen shop (a Store says it does not sell); the list by
  step, source and a search on the number, name or phone, newest first; each card shows who, the phone as a call link, where, when, the
  items at the prices agreed, the fee and the total, with Packed, Out for delivery (who takes it), Delivered and Cancel (why). Links to
  Delivery fees and cancellations, Stock and Credit sales.
- **New order**: the phone first; with nine digits or more an earlier customer is found (`/retail/orders/customer-lookup`), or one of the list
  with no order yet ("Test Buyer 01 is on your list.", issue #1658), and Use these details fills the name, the credit buyer, the place and the fee; where it came from as six choices; the items through the usual item
  search (with the shop's stock) and the sale's line cards (packs, a changed price); the place (empty: collects at the shop), the day, the fee
  and notes; the totals. Saving keeps the items aside; the draft and its Idempotency-Key survive a reload.
- **Delivered**: How is it paid?, in one row since issue #1507 with the full words of the way chosen on a line under it: Cash, all of it; Mobile money, all of it; Bank, all of it; Part now, the rest later (the amount, at least
  the fee, and how it was paid); All later (credit), fee paid now; and, for a credit buyer on the list, On account, delivery
  fee too (an optional amount paid now for the items). The figures show what is paid now and what goes on credit. Offered only to whoever
  may sell at the order's shop. The success line names the sale. A fee left on the account shows on the order with a Save: the fee is paid
  form.
- **One order** (`/staff/retail/orders/$orderId`, `order.tsx`): the summary and the step buttons, Change the items while
  the order is ordered or packed (issue #393: the same item picker and line cards as New order, the items at the price agreed, a new
  item or a new quantity at today's price (the price shown changes with the quantity), why a price changed, why the items changed for the history; a packed order
  goes back to ordered and says to pack it again; the picker adds an item once per item and unit, so a second unit of an item on the order is its own line; a line
  left as agreed sends the price agreed and keeps it; at the quantity agreed but another price it sends the price shown; each line sends its number on the order, or 0 when it is new (issue #1657); any other line sends a
  price only when the one shown differs from the sell price, as New order does, so with price lists on the server may charge the customer's list
  price or a quantity price break, which it then shows, issue #1654), Change the
  delivery details (name, phone, place, day, fee, notes), Open sale (the ordinary sale view, with its payments, returns and void) once delivered,
  and the history: each step with the time ("29 Dec 2026, 03:42", by `showWhen` in `api/business-day.ts`, issue #1663), the person and the note. Change the items
  and Change the delivery details are in one row that wraps with a gap; a form opened there takes the whole row. The breadcrumb names the order.
- **Delivery fees and cancellations** (`/staff/retail/orders-report`, `orders-report.tsx`): the days (the last 30 by default), the fees taken
  grouped by day, where the orders came from or who delivered, and the orders cancelled with the reason and the source, each opening the
  order, and the customer opening the account when the order names one (`BuyerLink`, issue #936).
- Stock kept aside: the Stock list and the item search of the sale, restock and order forms show "N free, M kept for orders" beside a
  balance that open orders hold part of (`reserved_qty`).
- Tours: `page-orders`, `page-order`, `page-orders-report` (`frontend/src/tour/tours-retail-orders.ts`). The retail menu has an Orders
  shortcut right after Sale, and the retail home an Orders tile, for whoever holds `retail.order.manage`.

## Slow movers on Stock health (issue #414, FR-RET-64)

- Stock health has a Slow movers section between Days of cover and Dead stock: items that sold in the branch in the last 90
  days, but whose stock lasts more than the business's months at that pace (or that sold fewer than its minimum). The title
  says the months; the hint says the minimum when one is set, and that items with no sale are under Dead stock.
- Each row: the item (opens Stock), its code and branch, the stock, the last day it sold, the months of stock ("over 120.0"
  when capped; "new, pace of N days" under it for an item in the branch less than 90 days) and, only when the body carries it, the money tied up at cost. On a phone the stock, the last sale and the money
  tied up move under the item. Below the table, for a caller with `retail.profit.read` in every branch, "Money tied up in slow
  stock" with the total at cost (only for such a caller, unlike the dead stock totals, which follow the branches shown). Units sold
  are counted before customer returns, as in Days of cover.
- "Sells better at Test Branch B (30 sold in 90 days). Move 8 piece there." under the item when another branch of the caller's
  sells it faster; only an open branch that stocks goods is named. A Move button follows for a person who may move stock from the row's branch; it opens Move stock at
  `/staff/retail/transfer?from=...&to=...&product=...&code=...&qty=...`, which uses that source branch when the person may move
  stock there and fills an empty form once (the destination and the item with the quantity, the item read with the source's
  stock so the usual "Only N in stock" hint shows). The person still reviews and saves; the server checks everything as for
  any stock move.
- Retail settings has a Slow movers card: the months (1 to 24) and the minimum sold in 90 days (0 for none), saved with the
  settings version like the other retail settings and audited as `retail.capabilities.changed`.
- Tours: `page-stock-health` v2 adds the Slow movers step (`health-slow`), `page-retail-settings` v4 the settings step
  (`retail-slow-movers`).

## Category picker (issue #578, FR-UXN-10)

The pilot tenant found the category select on Add an item a long list with no search and no way to add a category,
and showed the sheet of their old AppSheet app: Search, New, the list and Done. Every place a category is chosen now uses one
`CategoryPicker` (`frontend/src/areas/staff/retail/category-picker.tsx`).

- **Where.** Add an item and an item's own form (Items), the new item on Buy stock and Count stock, Add an item with sizes and
  colours, Change the name or category of an item with sizes, and the Category filters of Items and Stock (with All
  categories first and no Add). Expense categories are a different list and keep their select.
- **The field.** Looks like a select and names the chosen category, or "Choose a category". It is required where the
  category is, with the red asterisk; a Save with no category goes to it.
- **Phone (below 720px).** The kit's Sheet at full height, "Choose a category": the search box with the cursor in it, the
  list in rows of at least 48px with the chosen one tinted and ticked (no stripe), + Add a category at its foot (issue
  #688), and Done. A tap on a row chooses it and closes the sheet; Done or a swipe down closes it as it was.
- **Laptop.** The same search, list and Add row open under the field in a card (Radix Popover), as wide as the field or at
  least 280px.
- **Search.** Any part of the name, whatever the case, on the categories already loaded (no request per key). Names show as
  the owner typed them. Nothing matching says `No category called "Rice". Add it?` with an Add Rice button, or without the
  question and the button for someone who cannot add.
- **+ Add a category.** Only for `retail.catalogue.manage`. The list closes and the shared add sheet "Add a category" opens
  over the form (issue #688, below): Name of the new category (the search text filled in), and the line "Item codes here will start with RCE, like RCE-0001, made by the app." from the code start
  suggestion as the name is typed. No code is typed (#562). Add category creates it (`POST /retail/categories`), chooses it,
  closes the picker and shows the dark toast "Added the category Rice. Its item codes start with RCE." It is the screen's own
  toast (`ScreenToast` in `retail/toast.tsx`), so a screen never shows two; the picker says the same in a live region by the
  field. The new category goes
  into every category list the screens keep (the catalogue's and the Stock filter's) before they are fetched again, so the
  field and the item code line name it at once.
- **A name already used.** Checked against every category, switched-off ones too, whatever the case, before anything is
  sent: "There is already a category called Bulbs." with Choose Bulbs, or "There is already a category called Torches
  (switched off)." with Switch Torches on and choose it. A name another phone added a moment ago is refused by the server and
  reads "A category with this name already exists." in place.
- **Keyboard and screen reader.** The field is a combobox that opens with a press, Enter, Space or the down arrow. The search
  is a combobox over the listbox "Categories": Up, Down, Home and End move the highlight (aria-activedescendant), Enter
  chooses it (or the only match), Escape closes, and the focus goes back to the field. The number found is announced.

## My stock on a phone starts with the list (issue #1395, FR-UXN-19, ADR-216)

- **Where each control went.** The shop picker is the title of the top bar, once. Refresh, Find a screen, How do I...?, Ask about My stock,
  Ask BMS and Sales waiting on phones (a manager) are the first rows of the account menu. The categories, the stock level, Flat list
  or Grouped, negative, inactive, Show value, closed shops and the two price tips are in the Filter sheet. Group by and Export stand
  at the right end of the chips. Prices and stock, Items and Categories are in the menu under Stock. The back arrow shows only on
  `?item=`.
- **Grouped.** Its heading (FR-RET-143) names the shops and the two amounts, sticks under the header and slides with it. The items under a
  group have the header's columns, with the shop and the category named over them. The flat list has no category groups on a phone.
- **Notices.** Counts not finished and counts waiting for the owner are one row each over the search, which opens in place. The
  note of one item, a branch that cannot be opened and a branch with no stock stay in full.
- **The line and what it opens** are in `docs/ui/design-system.md`. An item a link came for starts open.
- **Same lines as Prices and stock.** With no filter on, the two screens now show a phone the same thing. Proposed, not decided:
  keep My stock and let its search words and menu row take the place of Prices and stock.

## My stock, Items, one item, Margins and Stock health (issue #1512, FR-UXN-37, ADR-235)

- **Where each control went.** All, Low and Out are one choice under the search, each with its count; on a laptop All items, Low stock, Out of
  stock and Not selling have the same counts. Not selling is in the Filter sheet on a phone, as before, and joins the row while it is chosen.
  The other filters that are on (a category, negative, inactive, closed shops) are chips after them. Show stock (Item by item, By category, By
  shop) is beside the title. How many a search found is the count on All. Change is the first thing in an opened row, and on the page of an
  item it is the button at the bottom.
- **Low and out come from the server.** The page reads its list, then `stock_level=low` and `stock_level=out` for the same shop, with no search
  and no category (`useStockLevels`), and keeps their ids only. The chips, their counts and the word on a row use those two lists, each only for
  quantities it is as new as; a changed quantity has them read again. There are no counts while the list is grouped, while Not selling is shown,
  for one item from a link, while another search is on its way, or while a list is older than a quantity on the screen. A read that fails says
  "We could not check which items are low or out of stock." with Check again.
- **What Low holds.** An item at or below its level that sold within the selling window (FR-RET-139). A finished item with no recent sale is in
  Out only.
- **The words.** Below zero, Below zero in a shop, Out of stock (red); Low, Low in a shop (amber); None yet (grey) for an item the shop never held.
- **Items on a phone** has the same row: the category and the selling price in the grey line, or the price at the right when no shop is chosen.
- **One item.** The quantity at the shop in use is the large figure, with the average buying price under it, All shops in one row (with no shop in use the figure is In stock in all shops), then a line
  for each other shop. A movement is a row: what it was, its day and shop, and at the right how many and what the shop held after it.
- **Margins** has the profit as its figure on a laptop too, with the same five rows under it, and the chips All, Below 20%, Price changes, By
  item, By category. **Stock health** has All, To buy now, How long it lasts, Slow movers, Not sold, Used or lost. The part stays when the days change.
- **What my stock is worth** is unchanged: it already opens on its figure, in the order the owner set (issue #1248).

## Find items on a phone (issue #690, FR-UXN-13)

On a phone My stock (issue #1395, above) and Items (issue #1402) have moved on from what this section says of them: Items has the
categories as chips, Show in the Filter sheet, a line an item (category, stock here, selling price) and Quick add in the bar at the bottom,
whose page leads to Add an item, with the other ways to add in one row over that form. The stock of an item just added says Not known yet until it is read. Export is at the end of the chips. Count stock and Buy stock are in the menu.

The owner, 29 Oct 2026: "On mobile I can't easily find items and categories. It doesn't feel natural."

- **Search first.** On Items and My stock the search box and the category chips sit in `FindBar`
  (`frontend/src/areas/staff/retail/phone-find.tsx`). Below 720px it is sticky under the top bar on the page's background
  with a hairline under it, so the list passes under it; its offset is the staff bar's measured height (`--find-top`, 56px
  until measured), so a bar that grows with a large font never covers it. From 720px it is in the flow.
- **Barcodes.** Digits only, 8 to 14 of them, are looked up first (`GET /retail/products/by-barcode/{code}`); a known barcode
  searches the list by its item's code, so typing or scanning a label finds the item. No server change.
- **Chips.** `CategoryChips`: All (no count: no list shows every item), then each category in the server's order with its item
  count (`product_count`, every item filed in it, inactive ones too, as the Categories page counts), in one row
  that scrolls sideways inside itself (the page never does). A switched-off category shows only while it still holds items or
  is chosen. Each chip is a 48px button with `aria-pressed`; the chosen one is filled. A chip sets the page's own category
  filter, so the list asks the server as the picker did; the chips replace the category picker of these two filters
  (FR-UXN-10). Each page remembers its chip on the device (`bms.findChip.items`, `bms.findChip.stock`, read and written
  inside try and catch); a remembered category that has gone reads as All.
- **One tap to Categories.** My stock starts with Items and Categories, two 48px rows side by side, for whoever may open
  them. The My stock tab stays current on Items and Categories.
- **Rows.** On a phone an item of Items is a `ListRow` (64px): the name, the category and the stock in the branch in use in
  packs and pieces (`packsAndPieces`, with the unit words of `quantityIn`), and the selling price at the right under the
  words Selling price. The row opens the item; the opened item has Change price above its form. The laptop keeps the cards.
  My stock on a phone is one plain list of its cards with the category under each name; the chips stand for the groups.
  Items asks `GET /retail/products` with `branch_id` only for a session that may read stock at that branch.
- **Nothing found.** Add it shows only when nothing narrowed the search, so an item a chip or a filter hid is never added
  twice. Nothing narrowed: `No item called "bulb".` with Add it, which opens Quick add with the name typed through its `name`
  route parameter (Quick add is the add form that takes a name from the link; Add an item has none; Quick add needs what
  Items and My stock need), and Clear search; the owner accepted Quick add here (round 2 of the #703 review). A chip chosen:
  `No item called "bulb" in Cables.` Another filter on (Out of stock, Low stock, negative only, Inactive): `No item called
  "bulb" with these filters.` Both offer Search all categories, whatever was typed, digits included: it clears the chip and the
  filters, shows inactive items too, and searches again. Digits of any length are a code or a barcode, never a name to add:
  `No item with the code or barcode "6001234567890".`, with ` in Cables` under a chip. A known barcode lists its own item alone
  (`onlyMatch`), not the items whose code only begins the same. The default of hiding inactive items is not a filter here:
  the server refuses a new item with the same name and unit as any item, switched off or not, so Quick add shows the one that
  exists instead of making a second.
- **A remembered chip** holds the list query until the categories arrive, so a category that has gone is never asked for;
  it then reads as All and its stored key is removed.
- **On a phone** the Items list follows the search, Quick add and Add an item; the sizes and colours ways to add come after it.
- **Layout check.** `layout/shop-lists.layout.test.ts` at 412 and 360px, and at double text size (issue #1402).

## The item page (issue #813, FR-RET-85, ADR-121)

The owner checks that stock tallies by opening one item, as the old app allowed.

- **Where.** `/staff/retail/items/$productId` (`item-page.tsx`), named by the item in the breadcrumbs; tour `page-item`. Open
  the item, a full size ghost button (`ItemPageLink`), sits on each item of My stock (the phone card, the table, every shop's
  table and cards), on each item of Items and on each line of a sale opened from the sales lists, for whoever may read stock.
- **Top.** The item code and category, then In stock: a card per shop with its quantity in tabular figures (below zero
  flagged in words) and All shops with the sum when there are two or more. A closed shop that still holds the item is not listed or
  summed; a line under them says how many are not counted (issue #1582).
  The owner sees the average buying price per shop under it.
- **Movements.** "Every movement, newest first": a card per movement with what it was in plain words (Delivery, Sale, Moved
  in, Moved out, Used in the shop, Damaged, Count, Correction, Customer brought back, Sale cancelled, Delivery cancelled), the
  day and the shop, In or Out with the quantity, and In stock after. The owner also sees its value at buying price and, on a
  sale, the profit. The Shop choice (two shops or more) and the days button (every day to start with) narrow the list; the
  balances stay those of the whole history. Show older movements loads the next page.
- **Offline.** Both reads are kept like My stock (ADR-116), so an item opened before shows offline.
- **Layout check.** `layout/item-page.layout.test.ts` at 412px, at both font scales, the owner's page and a seller's.

## Add it in place (issue #688, FR-UXN-12)

The owner, 29 Oct 2026 (D75): "if something is not there you have the option to add it in place and then continue with the
form you were on. That is how AppSheet works."

- **One component.** `PickerWithAdd` and its hook `useAddInPlace` (`frontend/src/app/ui/PickerWithAdd.tsx`). A picker of
  records ends its list with "+ Add a <thing>". It opens the kit's Sheet "Add a <thing>" over the form with only the fields
  that record needs. Saved, the record is chosen and named in the field at once and the sheet closes; cancelled, it closes.
  The form stays mounted under the sheet, so everything typed is still there either way, and nothing navigates.
- **Who.** The option shows only with the permission of the full add screen (`retail.catalogue.manage` for a category or a
  unit); anyone else does not see it, and an empty list tells them who to ask (rule 25).
- **An empty list.** The field is the EmptyChoice: "No units yet." and only + Add a unit, which opens the same sheet.
- **A list not loaded yet (issue #1584).** "Loading your units" and nothing else, no add; with no internet or a failed read, that
  in words with Try again. An owner on a weak line had seen only "Choose a unit" and "+ Add your own" and thought the units deleted.
- **Converted.** The category picker (its search list keeps its own look; its add row uses the hook), Counted in
  (`UnitPicker`, which held the first version of this inline), Buy stock's Supplier (the typed "Or add a new supplier" field is
  gone: + Add a supplier adds and chooses it at once), the purchasing `SupplierField` (purchase orders, goods received,
  supplier invoices), the customer of Sell's price list, of an order and of a quotation (`CustomerPicker`, by name, for
  whoever may use Customers), and the unit of an item's pack form (+ Add a unit, the size typed kept). There is no brand
  record in the app yet, so there is no brand picker to convert.
- **The guard.** `design-guard.test.ts` (rule 26) fails a hand-built `<select>` over a list of categories, units, suppliers,
  customers, brands, packs or branches unless it is listed as exempt with its reason. Exempt today: the branch fields (a branch
  is set up on the Branches screen with its own checks), the pack of a line (it needs a size, a use and a price, so it is
  added on the item's page), the price list's unit (the item's own unit and packs), the expense category and Sell's credit
  buyer (which already adds a buyer in place with a phone; both move onto `PickerWithAdd` next) and the offline sale's
  customers (adding one needs the internet).
- **Quick add (Part 1).** Category sits right under the Name and is needed: the red star, "Choose a group" in the box, and
  Add refuses with "Choose a group." and puts the focus on it. The group this person last chose at this shop is chosen for
  them (kept on the device per business, person and shop, `bms.quickAddGroup.*`). With no groups yet the field offers only +
  Add a group. The screen never leaves it out, so an item is never filed under General unasked; items already in General stay. The
  group is remembered once an item is added with it, at the shop the item was added at.
- **An optional customer.** On an order and a quotation the customer stays optional: with no customers on file the select
  offers only + Add a customer to whoever may add one, the field is left out for anyone else, it never shows "No customers
  yet" and Save never goes to it, so the name typed is enough.
- **Comes in cartons of (D76).** With packs on, an optional field under the unit: "Comes in cartons of how many pieces?". Filled,
  How many becomes How many full cartons (a whole number) and And how many loose pieces (optional), sent as their total in
  pieces; once the item is made it gets its own carton pack at that size for selling and buying (`addPack`), the Carton unit
  made first when the shop has none, and the line says "Test bulb added: 3 cartons and 5 pieces at Test Shop One". A pack that
  failed leaves the item and says to add it on the item's page. With packs off the field is the Turn on cartons line. A box,
  carton, dozen or pack is never the item's own unit here: those units are left out of Counted in, and one added in place is
  refused with a line saying to choose the single piece. Issue #695 later moves the field onto the package rows of #692.

## Item pickers (issue #534, FR-UXN-07)

The pilot shop's owner found the always-open list of items under the search box confusing, and asked for the AppSheet dropdown:
the items show only while you search, and go away once one is picked. Every item picker is now the one shared component
`ItemCombobox` (`frontend/src/app/ui/ItemCombobox.tsx`); `ProductPicker` (`retail/ui.tsx`) wraps it with the catalogue search.

- **Where.** Sell (and the offline picker, which searches the copy on the phone), restock, usage and damage, Move
  stock, count stock, price lists, orders and their items, quotations, labels, purchase orders, goods received without an
  order, joining sizes, and the item chosen for an unknown barcode. Correct stock opens from a line of My stock, which
  keeps its full list with Group by category, Expand all and Collapse all. No picker has the grouped browse list any more.
- **Empty box.** Only the label "Find an item by name, code or category" and the box: no list, and no request to the server.
- **Typing.** The term follows 250 ms after the last key (`useLiveSearch`). The matches open under the box, over the page, in
  a card with the larger shadow (no stripe), with a 150 ms fade and 4px rise that eases out and is off under reduced motion.
  Each option is a row at least 48px tall: the photo, the name and code with the typed words marked, then the category, the
  price where the screen shows one and the stock here (a negative balance flagged), and the verb of the screen (Add, Choose,
  Join this item, Add as a size). At most 10 show; with more the status line says "First 10 items shown. Type more to narrow."
  No match shows `No item matches "<text>".` in the list and the status line. The offline picker says `No item on this phone
  matches "<text>".` instead, or that nothing is saved on the phone yet. While more is typed, or the answer is on its way, the
  list says Searching and holds no option, so a quick tap or Enter can never pick a match of the earlier text; the status line
  stays quiet until the answer, so a screen reader hears it once per pause.
- **Picking.** A tap, or Up and Down then Enter, adds the item. The box empties, the list closes and the cursor stays in
  the box for the next item. Enter with nothing highlighted only settles the search; it never picks. Escape closes the list,
  and a second Escape empties the box; an Escape that closes the list or empties the box never reaches a panel around the picker, and one with nothing to close goes on to it. The list closes when the cursor leaves the picker and opens again on return.
- **Accessibility.** The input is `role="combobox"` with `aria-expanded`, `aria-controls` and `aria-autocomplete="list"`; the
  list is a `listbox` named by its box's label and its rows `option`s, the highlighted one `aria-selected` and named on the
  input by `aria-activedescendant`; the status line under the box is a polite live region. A second picker on a screen has its
  own label: the barcode assign panel's is "Find the item this barcode belongs to".
- **Count stock (owner decision on #535).** The search and Scan boxes sit on top. Below them, **Counted items (N)** holds the
  lines whose count is in, in the order done, and **Not counted yet (N)** holds every other item of the sheet (active items and
  inactive ones that still hold stock) with its count box and a **0** button for an item that is gone. A line moves to Counted
  items when its count is entered (on leaving the box, on Enter, or on 0) and back when the count is emptied. A found item that
  is not counted yet heads Not counted yet, marked, with the cursor in its count box (the one picker where a pick does not leave it in the search, since the count is the next step); a scan counts one more and moves the
  line to Counted items. With lines left, Review variance first says "12 items not counted. Review the difference anyway?"
  with **Keep counting** and **Review the difference anyway** (issue #629, which retired Finish here), as an inline warning, not a dialog. Only counted lines are sent, as before.
- **Count stock: a count that wipes stock (issue #629).** The count page's note ends "Leave an item empty if you did not count
  it.": an empty or blank box is never sent, so it never sets an item to 0. On **Review the difference**, a line that takes an
  item holding stock to 0, or to less than half of what it held, has a note under it in the entry warning's look, with its icon
  and words ("This removes 8 pieces. Is that right?"), and a 48px tick named for the item ("Yes, Test Plug is right"), so it
  never rests on colour alone. **Commit the count** passes `notReady` until every such line is ticked: a press sends nothing
  and goes to the first tick left, and a line under the list says how many are left. A count typed above zero that keeps half
  or more, and a count that adds, ask nothing. A new review (after **Back to the count**) asks again. The help article and the
  `page-stocktake` tour (version 6) say both, and name the button **Commit the count**, never Finish; the question before the
  review names the button it leads to, Review the difference anyway; the server's refusals that
  told a person to finish a count now say to commit it.
- **Count stock: every count is kept as it is typed (issue #681, owner 29 Oct 2026).** Each change is written at once to the
  device's local storage under `bms.count.<host>.<branch>.<user>` (the counts, the cartons with their pack, the lines found
  and done, and when each item's count last changed), written before the screen is drawn, and the page restores it when it
  opens again. Nothing goes to the server while counting (owner, round 2 of the review): the draft is made at **Review the
  difference** and committed only by **Commit the count**, as before. Each valid count shows **Saved** under its box once it
  is stored, and a polite status line at the top says **Saved on this phone, N items**, or **Not saved on this phone. Keep
  this page open.** when the device cannot store it. Two tabs of the same count hear each other through the `storage`
  event and merge item by item, the newer count of each item winning; the page then says "This count is also open in
  another tab" until that tab has been quiet for a minute. A commit takes away only the counts that went in (an item
  whose count still equals the committed line); a count changed or added since the review, here or in another tab, stays.
  The removal is stamped like any change and the stored count carries the commit time, so another tab drops exactly those
  items and says "Counted and saved in another tab" when nothing is left, or "2 counts were saved from another tab; your
  other counts are still here" when some of its counts did not go in, or "A count was saved from another tab; your newer
  counts on this page are kept" when none of its counts went in (each changed here after the other tab's review). Two
  counts of the same moment go to the greater value and the stored counts compare whatever their order, so two tabs settle
  after one write each. The page is keyed by branch, so a branch switch
  opens that branch's own saved count. An item found but not typed yet is kept too. A restored count of an item no longer
  on the sheet is dropped once the sheet is read. A count saved earlier the same business day (the business's time zone)
  is filled in with the line "Counted today at 14:05" ("Counted on Monday at 14:05" for an earlier day's count taken
  with Use them) and **Start again**, which asks "Clear all N
  counts? Your stock does not change." with **Clear the counts** and **Keep them**, and then removes the saved count (the
  other tab says "This count was cleared in another tab"). A count from an earlier business day is not filled in
  silently: the page shows only the question "You have counts from Monday. Use them or start again?" with **Use them** and
  **Start again**, so nothing is typed before it is answered, and keeps the saved count as it is until then. **Use them**
  takes the count as stored at that moment, with anything another tab added since the page opened, dates the line from it
  and drops its items no longer on the sheet; a count committed or cleared in another tab meanwhile starts empty with "Those
  counts were committed or cleared in another tab, so this count starts empty." A tab that merges a
  change from another tab writes the merge back when it holds more than that tab stored, so a reload anywhere keeps it. After Commit the count a success screen (the kit's
  `SuccessScreen`) says **Stock updated for N items** with how many went up, went down and matched and the first five
  changes in words ("Test Lamp: 2 pieces more"), with **Start another count** and **Back to My stock**, and a success toast.
- **Count stock: a count is saved once, whoever is looking (issue #1828, ADR-258).** A person who leaves the page during a save and comes back
  while it runs sees "Your last count is still being saved." above the button, which waits (the Review link at the top is away). When the
  save ends, the numbers it took leave the sheet, which says "The count you saved has left this page"; on another page the app's own message says
  "Stock updated for N items". A number typed during the save stays. When no answer came, the page finds out by itself when it opens and before the
  next review; the person does nothing. A number typed during that question is not reviewed unseen: "Your counts changed. Review them again." Items that moved since a save nobody could ask about come back empty, with the line that asks to count them again.
- **Count stock: the server checks big drops too (issue #636).** **Commit the count** sends the product ids of the ticked lines,
  and the server refuses a commit that leaves out a big drop with 409 `big_drop_not_acknowledged`, naming the lines, so a draft
  committed from another tab or the API never writes one unasked. The screen shows the server's words under the button.
  The count Sell makes of an item added there is of a new item, which holds nothing, so it is never a big drop; should the
  records ever hold more, Sell asks that line's tick itself (issue #656), from the balance it reads before any draft exists:
  the words of Count stock, **Yes, ... is right**, **Commit the count** (which only then makes the count and sends it
  acknowledged, and puts the item on the sale) and **Not now** (the item stays off the sale, nothing is left open). Each item
  asks its own tick, makes its own count and has its own press, so a tick or a busy button never carries to another item. A
  lost commit sends the same draft again, and one the server had already taken (409 `stocktake_committed`) counts as
  committed. Once a draft exists, **Not now**, **Clear this sale**, leaving the screen and
  switching branch discard it (`POST /retail/stocktakes/{id}/discard`); a count pressed before the sale was cleared or the
  branch switched is ignored when its answer comes, and its draft discarded, so the item never lands on another sale. Offline,
  Not now, Clear this sale and the branch switch wait, with the line "A count on this sale is not committed. Connect to the
  internet, then commit the count or press Not now, before you clear the sale or switch branch."; a discard lost to leaving the
  screen offline or a reload is sent again the next time Sell is open and online. A branch taken away from the person while the
  sale holds it is left once the hold lifts (issue #664). A refusal shows the server's words, discards
  the draft and leaves the item for Count stock. Stock that arrives between the read and the count, or a balance the search did
  not return, is never sent to be refused: that draft is discarded and the line has its tick on Count stock. The usual count of
  a new item (no tick asked) follows the same rules: an answer after **Clear this sale** or leaving the screen puts nothing on
  the sale (a draft not yet committed is discarded, a commit that landed stands), and a commit whose answer is lost is sent once
  more on the same draft; still lost, the draft is kept for a later discard and Sell says the count may not be committed. The
  later discard never takes a draft whose commit is still on its way, so a connection that comes back between the two tries
  leaves the count to be sent again, and Sell opened again (the screen left and come back to, or a branch switch) leaves the
  commit of the Sell it replaced to land and stand (issue #664). A sale cleared or a screen left before the lost answer hears nothing of it.
  Count stock shows a discarded count as cancelled, never as committed, with no tick and no Save the count; the refusal of
  a commit on it (409 `stocktake_discarded`) says cancelled too, so the owner reads one word for it (issue #664).
- **Scan box.** Unchanged (ADR-070 decision 11, owner decision D7): a scanner types only into the Scan box, which adds the item or one more.
- **Tours.** `retail-sales` version 16, `page-stocktake` 3 (the search on top and the list Not counted yet), `page-restock` 3, `page-usage` 2, `page-transfer` 3,
  `page-sizes-join` 2 and `page-labels` 2 word their search steps for the list that shows while you type.

## Share the receipt (issue #439, ADR-061, FR-RET-66)

A card **Send the receipt** under the receipt, right after a sale is saved (`sale.tsx`) and on an opened sale (`sales.tsx`, beside
Documents). It shows for a completed sale to someone who may read it: a seller for their own sales, a supervisor or an administrator
for every seller's (`receipt-share.tsx`, `canShareReceipt`). A voided or written-off sale has none. The card reads the receipt's
facts (`GET /retail/sales/{sale_id}/receipt`) and shows the server's refusal in plain words instead of the buttons, for a sale
whose goods were all taken back. The facts and the PDF are fetched again when the sale's version, paid amount or balance
changes, so after a payment on the same screen the next share sends the new receipt.

- **View receipt** (issue #500) shows the receipt on the screen as the PDF prints it, in the PDF's order: the logo (the one the PDF
  prints: the shop's when its stored file can be read, else the business's, by its public cacheable URL), the business, branch and address, the number and date, the title, Bill to, the
  sale, payment, due date and price list, the items as the PDF's table (No, Item with the code and price list line under it, Quantity with the pack under it, Unit
  price and Amount), the total in figures and
  words, the payment status with what was paid and the balance, the credit notes and the net after returns, the notes, Issued
  by, the received line and the receipt footer. Every one of these strings, the received line and the code and price list line
  included, is the server's own from the PDF's model; the screen joins and words none of them. It is fetched only when the button is tapped, from
  `GET /retail/sales/{sale_id}/receipt/printed`, which the server reads off the PDF's own model, so the receipt facts stay a
  cheap read for Share and WhatsApp and no PDF is fetched to show it: a phone's browser often cannot show a PDF inline (Android
  Chrome shows a blank box, iOS Safari only the first page). When the receipt cannot be laid out the preview says so and offers
  **Download the PDF**. The button keeps its label and says open or closed through `aria-expanded` and `aria-controls`; a
  payment or a return on the same screen closes the preview. Under it, **Download the PDF** fetches the real PDF; it and Share
  receipt share one fetch, so tapping both fetches the PDF once.
- **Share receipt** fetches `GET /retail/sales/{sale_id}/receipt/pdf` (never stored, documents capability on or off) and hands the
  PDF to the phone's share sheet as `Receipt <sale no>.pdf` with the caption as its text. On an iPhone (Safari or the installed
  app) and on an Android phone (Chrome or the installed app) the share sheet lists WhatsApp, Gmail, Messages, Telegram and the rest.
  A browser that cannot share files (some desktop browsers) downloads the PDF and says: "This browser cannot share files, so the
  receipt PDF was downloaded. Send it from your downloads." Cancelling the share sheet shows nothing. If the phone refuses the share
  because fetching took too long, the screen says "The receipt is ready. Tap Share receipt again to send it." and the second tap
  shares the fetched file at once; if the phone refuses again, the PDF downloads and the screen says so.
- **Customer's WhatsApp number**, prefilled from the buyer's record (read by id with the facts) or the number on the sale (an order delivered as a sale carries
  its phone), else empty. **Open WhatsApp chat** and **Save PDF** appear once a number is there (issue #993, correction of 1 Dec 2026: a typed number is
  often not saved in the seller's phone, and the share sheet lists only saved contacts and chats, so Share with the file alone
  cannot reach it). Open WhatsApp chat normalises the number (`receipt-share-state.ts`, rules in ADR-061) and opens
  `wa.me/<number>?text=<caption>` in a new window, the caption carrying the receipt link; that opens a chat with any number, saved or
  not. Save PDF downloads the receipt PDF (one fetch shared with Share receipt and Download the PDF) so the seller attaches it in
  that chat with the paperclip. Save PDF comes first, since the PDF must exist before the paperclip is used, and says "Saved. Look in your Downloads or Files, then attach it with the paperclip."
  One quiet line (announced to screen readers when the buttons appear) says the order: "Tap Save PDF, then Open WhatsApp chat, then
  attach the PDF with the paperclip." A number that could mean two things is refused under the box in plain words and nothing opens. Share receipt stays
  for a number saved in the phone. No bridge, no personal number and no Business API.
- **Save this number for <buyer>**, unticked, appears only when the buyer has a record with no number, the person may edit buyers
  (`retail.customer.manage` at the sale's branch) and a number was typed; ticked, the number is saved on the buyer through the existing edit when
  WhatsApp opens.
- The caption: `*<business name>*: Receipt <sale no>`, `Customer: <buyer>` (left out without one), `Amount paid: UGX <amount>
  (<way of paying>)`, after returns `Goods returned: UGX <amount> (credit note <numbers>)` and `Net after returns: UGX
  <amount>`, then `Balance outstanding: UGX <amount>` (the balance the sale carries) or `Fully settled, thank you!`, then `Thank you for your business.` The
  business name is the shop's own letterhead name, never the platform's; without one the first line is `Receipt <sale no>`.
  `*`, `_`, `~` and the backtick are taken out of the names so they cannot break WhatsApp's bold, and half an emoji is dropped.
- Nothing is written to the server except the optional number; the typed number is never logged. The tour `retail-sales` is
  version 27: its Save step names Share receipt, Open WhatsApp chat and Save PDF (issue #993).
- **On the sale-complete screen (issue #534)** Share receipt is the first of the receipt actions and the screen's one main
  action, right under the receipt; View receipt, the WhatsApp number, Open WhatsApp chat and Save PDF follow, then **New sale** as a full
  width secondary button 48px tall, and the sale's documents last, so the next sale needs no scroll past them. Until Share receipt is drawn (its facts loading or
  failed to load), or when the sale has no receipt to share, New sale is the main action, so the screen always has one.

## Sell offline (issue #458, ADR-067, FR-RET-67)

Sell works with no network for a cash, mobile money or bank sale. The phone keeps a copy of the active items of each
branch the person may sell at (with their pack sizes, prices and the stock when saved), the buyers list and the person's
profile, refreshed when the app comes online, at sign-in and every 15 minutes (`frontend/src/offline/`).

- **Offline**, the form shows "You are offline. This sale is kept on this phone and sent when the phone is back online." with
  "Prices as of 22 Oct 2026, 09:14", in the business's time zone (`showWhen`, issue #1663). The item search reads the copy ("in stock when saved"); Credit (pay later) is greyed with "A credit
  sale needs the internet."; a price list kept on the phone can be chosen (issue #1613, for whoever may choose and set lists), else a line is priced at the item's price or its pack price saved on the phone; only a holder of
  `retail.price.override` may type another, with a reason (at least 5 characters), as online; for anyone else the price field is
  read only with "The sale is kept on this phone, so the price saved here is used. You do not have permission to change it." and a **Use the price
  saved on this phone** button on a line typed before the phone went offline;
  too little stock on the copy does not stop the sale. **Buyer (optional)** offers the customers saved on the phone or a typed
  name. The button reads **Save on this phone**.
- After saving, **Sale saved on this phone** with receipt **OFF-0A1B2C3D (provisional)**, the lines and the total, and "Not yet sent."
  Once sent, the same receipt reads **Sale sent**, **Receipt RS00000042**. A refused sale says why and that a manager decides.
- **Online**, a save whose answer never came ("The server did not answer. The sale may or may not be saved.") offers **Keep it on
  this phone** and **Try again**: the form is locked ("The items and the payment cannot be changed now, so the same sale is
  sent."), and either sends the same request with the same client sale id, so it is recorded once. **Clear this sale** starts a
  new one.
- A sale a manager **discarded** shows in the sheet as "Discarded by a manager. It is not recorded and is not sent again." for a
  day, and on its receipt.
- **The dot** in the top bar, drawn only while offline, sending, or with sales waiting or failed, and always for a manager (#526): green online, grey
  offline, amber sending, always with the word **Online**, **Offline** or **Syncing** beside it (below 430 px the dot and the number waiting alone, "3", in every state, issue #605), and "3 waiting to sync" ("3 waiting" at 480 px and below); the button's name says it all. While an entry
  failed it is a warning icon with how many need attention ("2 need attention", "2" below 430 px; issue #1762), and while the sign-in has expired the same icon with **Sign in again**. A sale that a manager discarded shows as "1 discarded". The spoken name begins with the words on the button (issue #1766). Its sheet
  says in its heading how the entries stand ("2 entries need your attention", "3 entries are waiting to sync", "Nothing is waiting to sync", for a manager "Nothing is waiting on this phone") and **Online** or **Offline** below it. It lists the failed and
  then the waiting sales, a short explanation below them, **Sync now** and, for a failed one, **Send again**. It opens at its heading. When all of them failed there is nothing to send: with a failed sale among them the button is an
  outlined **Check again**, which reads what a manager decided and says "No manager has decided yet." or "This could not be checked. Try again.", else **Sync now** is switched off. A manager (`retail.offline.resolve`: administrators and
  Supervisors) also sees the sales other phones could not record, with **Send it again** and **Discard** (a reason of at least 5
  characters, never recorded, audited), and the open clashes with **Mark resolved** and a note.
- **A shared phone**: when someone else signs in on a phone that holds another person's queued sales, a notice says "2 sales
  from another person are waiting on this phone. They are sent when that person signs in here again." While online the phone
  tells the server in short, and a manager's sheet lists them under **Waiting on a phone**.
- **Sign out** with sales waiting asks first: "3 sales are waiting to sync." with Sync now, Keep them and sign out (Keep it and sign out for one), and Cancel.
  Kept sales go when the same person signs in on that phone again.
- **Opened with no network**, the app shows the last person signed in on this phone, with Sell and the outbox working;
  the screens a shop reads every day show the figures last loaded (below). Back online, the session is restored or the sign-in
  page shows. Since issue #1032 (ADR-146) start-up never waits more than 6 seconds on the network, whether the connection fails
  at once or simply never answers (the phone's own "connected" dot can be wrong): past that it opens on the last person and the
  figures last loaded, same as an actual failure. The Loading screen itself turns patient but finite 8 seconds after the app was opened, or later after 6 seconds of silence (issue #1587): "No
  internet. Opening what is saved on this phone."
- **The installed app opened with the data off** (issue #1053, ADR-150, NFR-OFF-01, NFR-OFF-12): the app's own files come
  from the service worker, never from the network. The worker keeps only a small shell in its install (the page, the start
  scripts, the styles, the icons), then saves every other screen file and the help pictures on the phone in the background
  while the internet is on. **More**, in the You card under the name: "Ready for offline: yes, saved today at 14:05." once
  all of it is saved; otherwise "Ready for offline: no. The app is saving itself on this phone now; keep it open with the
  internet on." (online) or "Ready for offline: no. Open the app once with the internet on to save it on this phone."
  (offline). After a new version it says no again until the new files are saved, usually within a minute. If the phone has
  cleared the app's files while it was offline, the app's address shows a plain page instead of Chrome's: **No internet**,
  "The app's own files are not on this phone right now (the phone cleared them), so it cannot open until the internet is
  back. Nothing you saved is lost.", then **Saved on this phone**: Signed in: Test Seller 01, Shop: Test Branch A, Items and
  prices saved 7 Dec, 14:05, and "2 sales are waiting on this phone. They are safe and send when the app opens with the
  internet.", and a **Try again** button. Once installed, the app asks the phone to keep its storage (`navigator.storage.persist`).
  With no service worker (iOS Chrome) or a screen never opened online, a screen whose file does not arrive within 15 seconds, while
  the server does not answer either (a slow link that still answers is waited on), says
  in its place "No internet, and this screen is not saved on this phone yet. It opens when the internet is back." with **Load the
  page again**, never Loading for ever; the main address goes into the app on the saved profile offline instead of waiting on
  the business's details. An update that is ready never applies while the app is offline, also when the phone still says it is
  connected but nothing answers (the offline banner is up).
- **Reading offline** (issue #763, ADR-116, NFR-OFF-09): Home and the Retail summary, All sales and Credit sales (the last 30
  days, and older credit sales still owing), Stock, Customers who owe, Customer accounts and ageing, Past usage and damage, and
  Download my data show what was last loaded on this phone for this person, read only. The one notice is the banner under the
  bar: "You are offline. You can still sell; your sales will send when you are back online. Figures are from today at 14:05."
  (neutral grey, the info icon; "You are offline. You see what was loaded before." for a person who does not sell). No red
  error under it for a read the network dropped, and the Refresh button says only **Offline**. The copy is per business and
  person, only as the server answered, capped, never lending, thrown away when the person's rights or branches change, and goes
  at sign-out.
- **My stock offline** (issue #1391, ADR-262): My stock and Prices and stock always open with no internet, on every shop, chip and search, also when
  nobody opened them on the phone: every list is made from one whole list the app reads by itself. One neutral line says what the copy does not hold:
  "Inactive items show when you are online.", "Totals show when you are online. Here is every item.", "With no internet, a buying price is the average
  of all your shops." Low and Out have no count until the server gave one; opened with nothing known they say "Which items are low is not on this phone
  yet. It shows when you are online. Tap All to see every item."
- **Every other report offline** (issue #1864, ADR-261): each money and stock report and list opens with the figures last seen on the phone for the
  same period and shop. `Gate` draws the line under the title, "Saved at 28 Nov 2026 14:05, you are offline. These are the figures this phone saw
  last." With nothing kept every `Loading` and `SkeletonList` says "There is no internet, and this is not saved on this phone yet. Open it once with
  internet and it is here next time." A new screen uses those two and never a loading line of its own. When This month (or another named choice) is
  not kept but older days are, the days button moves to those days and the line reads "Saved at 30 Nov 2026 18:05, you are offline. This shows 1 Nov
  to 30 Nov 2026 as it was then, not this month, which is not on this phone." (ADR-261 decision 7). A page says once that it is offline: a later note
  leaves out "You are offline." or "There is no internet, and" and keeps the rest; write a new note's offline words at its start and through `Reach`
  so it follows this by itself (decision 8).
- **Reports offline** (issue #976, ADR-133): All sales, Sales analysis, Daily profit and Cash book show the copy last loaded
  on this phone for the same period and shop, under one tinted line with the info icon at the top of the report: "Saved at
  28 Nov 2026 14:05, you are offline. You can read this but not change anything." Online, while the copy is still on
  screen, it reads "Saved at 28 Nov 2026 14:05. Getting the latest figures." until the new figures arrive, or "... The latest
  figures could not be loaded, so these may be old." if they fail. A sale opened from it carries the same line. Offline no
  Record payment, Mark as paid, Delete, Write off, Return goods or document on any sale. With nothing saved: "You are offline
  and this report is not saved on this phone yet. Open it once with internet and it will be here next time."; for the sales of
  a day more than 30 days ago, never kept: "You are offline. Sales older than 30 days are not saved on this phone, so these open
  when you are back online."; for a sale: "You are offline and this sale is not saved on this phone. A sale opens offline after
  you have seen it with internet, if it is from the last 30 days or still owes money."; for a person whose phone keeps no
  copy: "You are offline. This report opens when you are back online." Online, a sale still showing its saved copy offers no
  change until the server answers.
- **Home** says on the Shop card, to whoever may sell: "Sell works offline too: your sales send when you are back online."
- The tour `retail-sales` (version 13) and `page-sale` (version 2) gain the step **Online or offline** on the dot.

Tests: `outbox.test.ts`, `sync-engine.test.ts`, `catalogue.test.ts`, `offline-sale.dom.test.tsx`, `sync-status.dom.test.tsx`,
`read-cache.test.ts`, `offline-reading.dom.test.tsx`; backend `RetailOfflineSalesIT` and `PushPublishersIT`.

## The daily forms offline (issue #812, ADR-067 decisions 12 and 13, NFR-OFF-10)

Expenses, Savings (the till's and the sales staff's), Banking, Withdrawals, Buy stock (a delivery), Move stock and Usage and
damage keep working with no network, in the same outbox, count and dot as Sell.

- **Offline**, each form opens with "**You are offline.** This expense is kept on this phone and sent when the phone is back
  online." (savings record, banking, withdrawal, delivery, stock move, usage or damage record). No date is asked on Banking,
  Withdrawals, Buy stock, Move stock or Usage: the entry is dated when it was made. Expenses and Savings keep their Date box
  offline (issue #1041, ADR-137 decision 8), with the same limits and "Entry for ..." line as online, today being
  the server's day where it is known (ADR-257): a day chosen there travels with the entry, and one left on today is dated when it was made. Item search in Buy stock, Move stock and Usage reads the items saved on this phone. Savings needs the
  day's figures loaded once while online ("The day's figures are not saved on this phone. Open Savings once while online to
  save them."); Banking saves without its expected figures.
- After saving, the form gives way to **Saved on this phone**, what was kept ("Expense, Transport, Fuel, UGX 20,000") and its
  state: "Waiting to be sent", "Sending", "Waiting to try again: ...", then **Sent** with "Sent. It is recorded." or "Sent. It
  waits for an administrator to approve it." A refused one reads "Not recorded:" and the server's words, with **Fix** (the form
  opens on it), **Send again** and **Discard** ("Discard this entry? It is not recorded and is not sent again." **Discard** or
  **Keep it**). **Record another** (**Move more stock**, **Record another delivery**) opens a fresh form.
- **Before it is sent** (issue #1741, ADR-253): an entry that was certainly never sent has **Fix** and **Discard** beside "Waiting to be
  sent", there and in the sheet. Fix opens the form with what was typed. Discard asks "Discard this entry? It was not sent yet, so
  it is not recorded." **Discard** or **Keep it**. While it is sent it says "It cannot be changed while it is being sent."; after a try
  whose answer was lost, "It may already be recorded, so it cannot be changed here. Once it is sent, you can change it in its list."; and when it went just before the
  tap, "It was already on its way, so it was not changed. When it is recorded, you can change it in its list." One that others on the
  phone use says "1 sale or entry on this phone uses this item, so it cannot be discarded before it is sent." A sale has neither.
- **While it is changed** the entry stays in the list, without the red of a refused one, with "You are changing this entry. It is not sent until you
  save the change." and **Fix** (back to the form), **Send as it was** and **Discard**. The form says the same at its top, with **Send as it was**. The
  dot counts it as needing attention. A sign-out adds "An expense of UGX 20,000 from 3 Nov is still being changed. It is not sent until you finish the
  change: open the list of what waits, then tap Fix." and does not say of it that it is sent at the next sign-in. The changed entry keeps the first one's day and time, and its own day asks for no reason.
  When the entry went meanwhile, Save says "It was already on its way, so it was not changed. When it is recorded, you can change it in its list."
  and keeps what was typed, with the button to a new entry; Add many items says it too, with **Start a new list**. A count is saved all the same, and
  says "The first count was already sent. This is saved as a new count."
- **Fix opens the form as the entry is**: how it was paid, the shop, the day, the supplier and the amount, also what the form had filled in. With
  another shop in use it changes to the shop of the entry, and the message says which shop you are in now.
  When it cannot, no form opens and the entry says why (issue #1815): "This entry is of Test Shop A, and the shop cannot be switched now: a count on
  your sale is not saved. Connect to the internet, save the count in Sell or press Not now, then tap Fix again.", or "You no longer have Test Shop A,
  so this entry cannot be changed here. Ask the owner to give you that shop again." The owner reads "Test Shop A is not one of your shops now, so this
  entry cannot be changed here. If it was closed, reopen it in Branches, then tap Fix again." When no form opens, the shop in use stays as it was.
  **When the page of the form is open already**, the form takes the place of what stood there: the line that the last one is saved, Saved on this
  phone, or the two buttons of a sale. Count stock and the price of an item open again with what the entry holds.
  **Under Saved on this phone** Fix opens the entry in that same form, on the same page, with and without internet; only **Done** leaves the page. **In the
  list behind the dot** Fix closes the list, and opens the page of the form when it is not on the screen: one Back from there is the page the person was on.
  A payment taken on Record payment opens there again, with its sale (issue #1844).
  When something was typed in the price form, it says "You now see the price change that you are fixing, in place of what you had typed."
  **While a save of that form has no answer yet**, Fix does not open it. The entry says "The last entry from that form is still being saved. Wait a moment,
  then tap Fix again." (a count: "Your count is still being saved. ..."), and the line goes when that save has ended. When the save began just after the
  tap, the app's message says "The last entry from that form is still being saved. The one you are fixing opens after it.", and the form opens then (issue #1829).
  **Fix never takes a payment off the list** (issue #1829): a refused payment of a sale, payment on account or repayment stays there, marked as being changed,
  as one that waits does. The list says "Not recorded: ... You are changing this entry. It is not sent until you save the change.", with **Fix**, **Leave as it
  was** and **Discard**. The note in its form says "You are changing a payment of UGX 300 that was not recorded. It is not sent until you save the change.",
  with **Leave as it was**: it is then refused as before, and only **Send again** sends it. Saving puts the changed one in its place in one step.
  A payment refused for when it was made (the phone's clock was behind, it was kept for too long, or the phone was never online before) is saved as an entry of
  now, or it would be refused again. The note says "It will be saved as an entry of today.", or, when the form gives an earlier day, "It will be dated 7 Dec. Check
  the date before you save it." After any other refusal the change keeps the time of the first one, with no such line.
  **A payment that has no form** is named in the place of the form, with **Discard** ("Discard this payment?", **Discard it**, **Keep it**;
  `offline/not-saved.tsx`): "A payment of UGX 300 (cash) is not saved. This sale owes nothing more." The page works it out each time from what is on the phone
  and what is owed now, so it is the same in every tab and after the app was closed. A payment that is being changed does not count against what is owed. Other reasons:
  "Another payment that waits on this phone covers what this sale owes."; on account, "This customer owes nothing more."; with customer accounts switched off,
  "Payments are taken on one sale at a time now. Enter it again on its sale."; with them switched on, for a payment of one sale,
  "Payments are taken on the customer's account now. Enter it again here."; when the figures cannot be read, "It can be put right here once ... is read
  again."; and for one whose form was closed, or is in another tab, "It is being changed, and its form is not open here. Tap Fix in the list of what waits to go on."
  For what was only typed when the form closed: "The payment of UGX 300 (cash) you typed is not saved. This sale owes nothing more." One that was sent and has no
  answer: "A payment of UGX 300 (cash) was sent and may already be recorded. Check the payments before you enter it again."
  **Repay an advance**: after **Record another repayment** the form is empty; an advance chosen in it, or a waiting repayment opened by Fix, shows in it as
  on that advance's own page (issue #1829). When that advance is repaid by now, the form says "The advance it is for is not one that still owes."
  **After Send as it was**, a payment or a repayment shows **Saved on this phone** again, with **Fix**, **Discard** and **Done**, never a fresh form (issue #1824).
  A refused one after **Leave as it was** too, with **Send again**.
  **When the app closed in the middle of Fix** of a refused entry, the next start finishes it: the entry leaves the list and is in its form, and the app says "An
  expense of UGX 400 that you were fixing is in its form. It is not saved yet." When that cannot be done, or the entry may be
  recorded by then, it stays in the list and the form is empty. When nobody knows what became of the entry, the form has it and says "The app closed while you were
  fixing this. Check the list before you save it: it may be recorded already."
  **Savings for a day that has savings already**: "The savings of UGX 270 in this form cannot be saved, because this day has savings already.", with **Clear this
  form** (issue #1827). A day chosen anew in the date box is another way on, as before.
  **When the form holds another entry by the time an answer comes**, an expense that waits for an administrator is said by the app: "The expense of UGX 400 is sent for
  approval. It is not in the cash book until an administrator approves it." The receipt photo goes with the entry it was chosen for, and one chosen since stays.
- **What a change cannot keep is said first** (issue #1815). A payment of an earlier day on a sale counted when the buyer pays: "The money was taken on
  30 Dec. If you save the change, the payment is dated today. To keep the first day, tap Send as it was.", in the note at the top. Someone who may not
  enter earlier days reads after it "It must be sent today: tomorrow that day is too far back.", and for a day further back, in the place of both, "Send
  as it was would be refused, because that day cannot be kept." Savings left to the
  suggestion, under the amount: "The suggestion was UGX 400 when you first saved this. It is UGX 900 now, and that is saved if you leave the amount blank."
- **After Discard** the panel says "Discarded. It is not sent."; "This was discarded already" is for an entry that another tab or an earlier visit
  discarded. Fix and Discard stand as far above Done as Record another stands below it, and Fix is at least 72px wide.
- **The rows of the open list stay where they are** while entries go: a row keeps its height when its buttons go, and a sent one reads "Sent. It is
  recorded." in its place until the list is opened again. What is said of one entry stands under that entry.
- **Online**, a save with no answer within the 8 seconds a sale waits, or lost on the network, is kept on the phone the same
  way, under the same key. Measured on a slow phone: about 1 second on 3G, about 2.5 on Slow 3G.
- **Refused for its time**: an entry kept for more than 7 days, sent by anyone but the owner, reads "Not recorded: This entry
  was kept on the phone for more than 7 days. Only the owner can save it on its own day. Fix it on the phone to save it as an
  entry of today." One made while the phone's clock was behind reads "Not recorded: The phone's clock was behind when this
  entry was made, so its day is not known. Fix it on the phone to save it as an entry of today."
- **Fix** never writes over a form with work in it: "That form has other work in it. Save or clear it first, then tap Fix
  again." It is not shown when the server may hold the entry ("The server did not take this entry after ... tries" or "The
  server is still recording this entry"), and neither is **Discard**: only **Send again**, under the same key, with "This
  may already be recorded. Send again to check; it is never recorded twice." An entry that had any try without
  an answer shows the same after its first refusal; **Fix** and **Discard** appear once the server refuses it again.
- **The form it was typed in** says at its top, in the tinted box, what the outbox has of it: "An expense of UGX 20,000 is waiting to be
  sent.", or what it is and why it was not taken (issue #1734, ADR-251 decision 6; the day is there when it is not today). When it may
  already be recorded **Send again** is the main button in place of Save. A note of one sent more than 6 days ago reads "An expense was
  sent on 22 Dec. Check whether it was recorded before you enter it again." with **Remove this note**, which asks "Have you checked it?".
  On Sell the box stands alone with **Start a new sale**, below **Send again** when that is offered.
- A delivery opened from **Edit** is never kept on the phone, also one voided already that Edit enters again: offline it
  says "Changing a saved entry needs the internet.", and a connection lost during its save is an error on the form, as an
  edit's is.
- **A closed till**: an expense, savings, banking, withdrawal or delivery paid in cash or by mobile money kept on the phone that lands on a day whose till was closed
  (its cash banked) reads, for anyone but the owner, "Not recorded: That day's till is closed. Ask the owner to enter it."
- A draft left from an earlier day saves offline as an entry of the day it is kept for who may not choose a date, and on Usage. Who may
  (`retail.entry.backdate`) has the date box offline too on Banking, Withdrawals, Advances, Repayments, Buy stock and Move stock, and an earlier
  day asks for its reason before it is saved (issue #1864, ADR-261). On Expenses and Savings the
  draft's day shows in the Date box and is the entry's day (issue #1041); one older than the 7 days is today again, with the
  note under the box, as online.
- **A chosen day** (issue #1041): an expense or savings kept on the phone for an earlier day says so in what was kept
  ("Expense, Purchases, Supplies, for 30 Nov 2026, UGX 150,000"). The server judges that day when the outbox sends it, by the
  rules of the Date box, counted from the day the entry was made; a refusal reads "Not recorded:" and the server's words ("You
  can enter the last 7 days. An older day is the owner's to enter.", "That day is before this shop's first day in the app.",
  "That day's till is closed. Ask the owner to enter it."), with **Fix**, which opens the form on that day. It is never saved
  on another day without the person.
- Offline, an item search with nothing saved on the phone says "Items are not saved on this phone. Search for items when you
  are back online."
- **Toasts**: "Expense, Transport, Fuel saved on this phone. It is sent when the phone is back online." when kept, and
  "Expense sent" (or "Expense sent. It waits for an administrator to approve it.") when it reaches the server.
- **The sheet** lists entries beside sales, as "Expense, Transport, Fuel 3 Nov 10:12, Test Shop A, UGX 20,000", with the same
  state words and buttons, and the entries sent in the last day under **Sent in the last day**. Its words add: "So are expenses, savings, banking,
  withdrawals, deliveries, stock moves, usage and damage. An entry that was not sent yet can be fixed or discarded here. A sale cannot:
  change it in Sales once it is sent. (a seller who may not change sales reads "A sale cannot: once it is sent, ask a manager to change it.") Changing a saved entry needs the internet." A sale that was recorded first without its customer
  (issue #1803) says under **Sent in the last day**, and on its receipt, "It was recorded without the customer, so it is not in that
  customer's sales."
- **Edit** of a saved expense or delivery offline says "You are offline. Changing a saved entry needs the internet. Your change is
  not kept on this phone." and does not save.

Tests: `entries.test.ts`, `offline-forms.dom.test.tsx`, `layout/offline-forms.layout.test.ts` (412px, 48px targets, the time
to save on 3G and Slow 3G); backend `RetailOfflineEntriesIT`.

## Barcodes, scanning and labels (issue #345)

ADR-070, FR-RET-68, migration `V87`. Generic for every business; no capability switch.

- **Scan box** (`scan.tsx`, data-tour `scan-bar`) under the item search of the sale, restock, goods received without an order (purchasing), move stock and stock count forms
  (ADR-070 decision 11, owner decision D7): a box labelled **Scan here** ("Scan or type a barcode, then Enter"; "A barcode scanner
  types into this box. You can also type the barcode and press Enter.") and, beside it, a camera icon button **Scan with the
  camera** (data-tour `scan-camera`) shown only where the browser can open a camera (`navigator.mediaDevices.getUserMedia`). A USB
  or Bluetooth scanner types the code into the box and presses Enter, at any speed; a code typed by hand and Enter works the same.
  Enter in the box looks the code up and never submits the form. On the sale, restock, move stock and stock count forms the box
  takes the cursor when the form opens on a device with a mouse or trackpad (not on a phone, where it would open the keyboard);
  after each scan the box is empty and keeps the cursor for the next one (after the camera too, on such a device). Nothing reads keys
  anywhere else: with the cursor in a quantity, price or count field, whatever is typed stays in that field and Enter submits the
  form as usual (a scan made there types the code into the field, as any typing would). There is no scanner setting in
  Notifications and app. A found item is added at 1 or its line gains one, in the pack the barcode is on (the sale and the restock,
  with pack sizes on); on the stock count it adds one to the count, or the pack factor, and clears the search so the counted line shows, marked with an outline and scrolled into view; an item not on the branch's count sheet is refused with "<item> is not on the count sheet of this branch." On goods received the Scan box itself says "Added <item>." politely; on the
  sale, restock, move stock and stock count forms the form's dark toast says it instead (issue #498, below), so it is heard once. A
  scan gives a short beep and buzz where the device allows. On the restock the quantity goes to the branch chosen at the top; with none chosen a scan says "Choose the branch at the top of the page first".
- **Item added (issue #498, Hillary, 23 Oct 2026).** On Sell, Buy stock, Move stock and Count stock every add, picked from the
  search, scanned, or a new item made on the form, raises the dark toast (`useItemAdded` in `toast.tsx`, 2.5 seconds) with the
  quantity the line now has: "Added <item>, now 3" (the count on Count stock, the quantity at the chosen branch on Buy stock). A line
  with no quantity yet (a pick on Buy stock, an uncounted item picked on Count stock) says "Added <item>. Type how many." The line
  added or topped up flashes once (`.line-added`, a tint fading over 1.2s on `--ease-out`; under reduced motion a still tint that goes
  in one step), and a phone that can buzzes for 10ms. The toast is the live region a screen reader hears. An item already on the
  purchase or the move, picked again, gets an info toast ("<item> is already on the purchase. Change its quantity below.") with no
  flash, as on the sale.
- **Unknown code:** "No item has the barcode <code>." An administrator gets **Add this barcode to a product**: the item search
  opens, Choose puts the barcode on that item and adds it to the form. For a code that looks like spreadsheet damage (all digits of
  6, 7, 9, 10, 11 or 14, such as a GTIN-14 or a UPC-E) the search shows "This code is exactly as printed (Code 128)", as the item
  form does, and with it ticked the code is added as Code 128. Anyone else reads "Ask an administrator to add it to the
  item, or find the item by name above." A scanned code holding % ; ? # / or \ (a foreign Code 128) is
  never sent to the server: no item can hold it, so it gets the unknown code message at once, without the add button.
- **On a phone (issue #1407)** the scan button stands inside the end of the item search (`scan-button.tsx`, `scanBeside`, data-tour
  `scan-bar`) and opens the camera of the form's `ScanBar` (`inSearch`), which then draws only what was found. **Type the barcode or use a
  scanner** (first asked beside **Use the camera**, before the browser asks about it, and in the camera view) shows the Scan box, kept on that phone (`bms.scan-box`) until **Hide the Scan box**. Count stock with one
  item open keeps its Scan box. A device with a mouse keeps the box, also in a narrow window.
- **Camera** (`camera-scan.tsx`, loaded on Scan): the back camera full screen, "Hold the barcode inside the frame, about a hand
  away.", Close the camera. The browser's BarcodeDetector reads the frames; on an iPhone Quagga2 (loaded only then) reads a still
  four times a second. A blocked camera says how to allow it (on an iPhone: Settings, Safari, Camera); a missing or busy camera and
  an insecure address each have their own sentence.
- **Offline:** when the lookup cannot reach the server, only the items the screen has already read and cached (with their
  `barcodes`) are searched; the whole catalogue only once the offline catalogue cache of issue #463 carries `barcodes`.
- **Item form** (edit an item, `catalogue-barcodes.tsx`, data-tour `item-barcodes`): the barcodes with their format and pack, Remove,
  Add a barcode (the format and check digit are judged as you type, in the server's words), "This barcode is on" one unit or one
  pack, and **Make a barcode for labels** for an item with no made code. Administrators only.
- **Barcode labels** (`/staff/retail/catalogue/labels`, `labels.tsx`, a Catalogue tile, tour `page-labels`): find items and Add, how
  many labels of each, **Make the labels** (every label carries the item's own `IN` label code in Code 128, made for an item that has none, so one scanner setting reads every label), **Print**: an A4 sheet of 3 by 8
  labels of 70 by 37 mm with the name, the price and the barcode, black on white whatever the theme. The page states the label stock (A4, 3 by 8 labels of 70 by 37 mm, zero margin, actual size) and offers "My printer cannot print to the edge: keep 4 mm clear inside each label". Print takes everything else out of the layout (display none on the shell, not visibility hidden), so the sheet starts at the corner of the page.
- **Import:** the item file takes `barcode`, `pack barcode` and `barcode format` columns (several codes separated by spaces or `|`).
  A code a spreadsheet may have damaged (all digits of 6, 7, 9, 10, 11 or 14, or `4.00638E+12`) is an error row unless the
  row's `barcode format` is `code128`; on the item form the same code offers "This code is exactly as printed (Code 128)".
- Tours: a **Scan here** step on the Scan box in `retail-sales` (version 15, from version 14's Scan step), `page-sale` (version 3),
  `page-restock` (version 2), `page-transfer` (version 2) and `page-stocktake` (version 2); `page-labels` version 1.
- Tests: `barcode-state.test.ts`, `scan.dom.test.tsx`, `item-added.dom.test.tsx` (#498) (the Scan box; 1256 typed fast into a quantity, price or count field stays
  there, submits normally and is never looked up), `camera-scan.test.ts`; backend `BarcodesTest`, `RetailBarcodesIT`.

## Shop Home summary cards (issue #485, ADR-076, FR-UXN-06)

Since issue #1511 (ADR-236) the Shop card is gone: its figures are the first figure of Home and the rows of Needs your attention. See
"Today first" at the end of this file.

- **Where.** The staff Home (`/staff`), after the Shop card and before the Lending card. Every shop figure on Home, the Shop card's
  included, comes from one read, `GET /retail/reports/home`, under the branch chosen in the header (All branches sends none).
- **Takings today.** A line each for Cash and Mobile money, then Bank or any other way only when it moved money today (a way the
  PWA does not name yet reads Other, never its key; #489), and the Total. Read as the cash book reads a day, so it agrees with the Cash book: sales paid at the sale, payments on credit sales and
  delivery fees in; cancelled sales, reversed payments on account and refunds on goods taken back (yesterday's sale refunded today
  included) out. Nothing taken: "No money taken yet today." Link: Open the Cash book. The card is drawn
  only for a session that may read the Cash book (`retail.cashbook.read` in the branches covered and `retail.till.close`,
  ADR-076 decision 3), so it never waits on a figure the server will leave out.
- **Credit owed.** What customers owe, with "3 customers" as a hint, and Oldest due with the earliest due date of a sale still owing
  ("2 Oct 2026"). Nobody owes: "No customer owes you money." Link: Open credit control.
- **Top items.** Today and This week (from Monday) as two buttons; the five items that sold the most by value, each with its
  quantity and unit and the amount. Both lists come in the one read, so the switch asks nothing. Nothing sold: "Nothing sold yet
  today." or "Nothing sold yet this week." Link: Open sales analysis.
- **Each shop today.** One line per shop with its sales and number of sales, most first, and "No sales yet" for a shop that has
  sold nothing. Only with All branches chosen, for a session that sees every seller's sales in more than one branch; the server
  leaves the lines out over fewer than two shops. Link: Open the shop dashboard.
- **Who sees what.** The four cards and Sales today are money: they need `retail.sale.all_sellers` in the branches covered
  (ADR-055); Takings today needs besides what the Cash book needs (`retail.cashbook.read` in every branch the money covers, as the server checks, and `retail.till.close`; #489), so a
  Supervisor without the till sees no Takings card; a seller sees no money card, and now sees Low on stock (with `retail.stock.read`) and the open orders (with
  `retail.order.manage`) on the Shop card. A session with the orders permission and no sales read still reads the orders board.
- **States.** "Loading" while the read is on its way, "Could not load" in each card when it fails, the other cards unchanged. A
  part the server leaves out (no money permission over the branches covered, a branch outside the session's scope) takes its card
  or figure away instead of showing zeros. Recording a sale or moving an order refreshes the Home summary.
- **Tour.** `page-staff-home` v2: the step Your shop today on the Takings card (`data-tour="home-shop-today"`), for whoever sees
  everybody's money.
- **Screenshot description.** On a phone the cards stack: Shop (Sales today UGX 125,000, 7 sales; Low on stock 3 items; Open
  customer orders 4), Takings today (Cash 60,000, Mobile money 35,000, Bank 3,000, Total 98,000), Credit owed (450,000, 3
  customers; Oldest due 2 Oct 2026), Top items (Today pressed, Test Sugar 1kg 4 bag 24,000), Each shop today (Test Shop One
  100,000, 5 sales; Test Shop Two, No sales yet), each with its link underneath. On a wide screen they sit side by side in columns
  of at least 280px.

## Last paid and the average buying price (issue #523, ADR-079, FR-RET-69)

- The item's own buying price is the last one paid: the item card says "last paid UGX 750" and the Change price form calls the field
  **Last paid**, with a hint that profit uses the average buying price of the stock in each shop, which restocks keep up to date. The
  new item form still asks for the **Buying price**; it becomes the last paid price and the first average of a shop that has none.
- The stock lists call their cost column **Average cost**: on one shop, that shop's average per smallest unit; on all shops, the
  average of the shops that hold stock, weighted by what each holds. The phone cards say "Average cost UGX 769, price UGX 1,000 each".
- A restock line that changes the item's buying price says "Last paid will change from UGX 750 to UGX 800", and the restock's summary
  "last paid changed from UGX 750 to UGX 800". A line bought by a pack is compared by its cost per piece, the pack cost over this
  delivery's size, and names both units: "last paid changed from UGX 3,000 a piece to UGX 3,500 a piece (UGX 70,000 a carton of
  20)"; a carton bought at the same cost per piece changes nothing (issue #1110). Nothing else on the screens changes: sale lines, profit and the reports show the cost
  each sale line kept, which is now the shop's average at the moment of sale.

## One glossary of shop words (issue #547, D24)

- The words a person sees come from `frontend/src/app/glossary.ts` (spec `units-packs-and-costing.md` section 5, PR #513).
  Restock is now **Buy stock** (the screen) and a record of it is a **purchase** (Past purchases, Save the purchase,
  Correct this purchase, Stock bought on credit); Stock-take is **Count stock** (a stock count); Variance is
  **Difference**; Shrinkage is **Lost or damaged stock**; Credit buyers is **Customers who owe**; the Unit of an item is
  **Counted in**; Pack sizes is **Cartons, boxes and other packs**.
- Routes (`/staff/retail/restock`, `/restocks`, `/stocktake`, `/catalogue/buyers`), API fields, permission names and error
  codes are unchanged. The backend's plain-words refusals that a person reads use the same words.
- `glossary.test.ts` fails when SKU, variance, shrinkage, UOM or restock (any case), or a retired label, shows in the
  source strings or JSX text of a screen, in a tour or in the menu help. It reads source, not the rendered page: words
  built at run time and the backend's refusals are worded by hand. The tours whose words changed took a new version.

## Approval rules and actions that wait (issue #343, ADR-091, FR-APR-09)

- **Approval rules** (Business set-up, `/staff/setup/approvals`, administrators): the business's actions grouped as Shop and
  Lending, one card each. A retail action has a checkbox "Ask an administrator first" and, while on, "<action> from this amount"
  (the one money field; 0 means every one, or for credit write-offs "a second administrator when the business has two or more", ADR-043's rule). A lending action reads "Always on" and shows only its amount. One Hint line per card says
  what happens while it waits. Below the shop list: "Selling below cost is not an approval", with a link to Staff. Review and
  save reads each change back as "Sale voids: a second person from UGX 50,000 (was no second person).", says when the other
  administrators will be told, and asks for the administrator's own password, or the authenticator code when they have one.
- **While an action waits** (void a sale, correct a quantity, record an expense): a neutral note, not a success: "Sent for
  approval. <what> Nothing changes until an administrator approves it." and the row "See it, or cancel it, on Approvals". The void
  button stays away; the expense form offers Record another expense.
- **Approvals** names every action in words ("Delete a sale", "Correct a stock quantity", "Record an expense"); an unknown type keeps
  its identifier.
- **Retail settings** returns Hint (#575) now links to the returns row of the approval rules ("Set a returns limit in Approval
  rules").

## Next steps as big buttons (issue #700)

- After **Add an item** saves (on Items and on a category), a card under the toast offers **Count it now** (the one primary
  action, with a help tip), **Add another** and **Sell it**. Count it now opens Count stock at the branch in use with the item at
  the top of the sheet and its count box focused (`/staff/retail/stocktake?item=<id>&from=items`); the sheet then shows
  **Back to Items** next to Review the difference. Quick add keeps Add another and Sell it and adds Count it now when no
  quantity was typed.
- **Items**, **Buy stock** done, **Count stock** done and **Move stock** done each show a Next row of plain full size buttons
  (`NextSteps`, `.next-steps`; a stack of full width buttons on a phone), each only for someone who may use it there.
- The list, with who sees each button, is `docs/ui/next-steps.md`, the single source; `next-steps.dom.test.tsx` holds the code
  to it and fails on a success screen drawn with no next step.

## Every shop's stock on My stock (issue #807)

A business owner asked that everyone on My stock see how many of each item every shop has, in one view, the way the old
spreadsheet catalogue showed it, without the Switch button that moved them to the other shop (ADR-119, FR-RET-84).

- **Each card** (and the In stock cell on a wide screen) lists every active shop that keeps goods: "In stock here: 0 pieces"
  first and larger, then "Another shop: 1 piece", in the item's packs and pieces when it has a standard pack. A shop with none
  shows 0; a quantity below zero keeps its minus sign and adds "Below zero" in words. Quantities in tabular figures, no stripe.
- **Everyone** who may see My stock at the shop in use sees it, a seller scoped to one shop included. Only the counts: the
  buying price shows only to a person who may see buying prices, for this shop, as before; the selling price as before.
- **The owner's switch** is on Retail settings: "Show other shops' stock to everyone", on by default. Off, the card is as before
  issue #807, with the "0 here" note and no Switch button.
- The search, the filters, the category chips and their counts are those of the shop in use. The list comes in the same request
  as before, page by page, and is kept for reading offline with the rest of My stock.

## Out of stock and Only N left on Record sale (issue #815)

The owner's old app warned in red and orange when an item was running out; BMS showed the bare number. Record sale now says it
in words, as the old app did.

- **In the item picker** each match whose stock here is zero or below says **Out of stock**, and one at or below its low stock
  level says **Only N left** (for example "Only 4 left"); an item above its level says nothing more. The level is the one the
  Low tab of My stock uses: the shop's own minimum, else the item's, else the low stock threshold of ADR-029 (10 since issue #830, pull request #832). Like the Low tab, it
  judges the whole balance here, stock kept for customer orders included.
- **On the sale line** the same words sit beside the item's name, from the stock read when the item was picked or scanned.
  They describe the shop's stock, not the quantity typed on the line: 8 of an item with 4 left still says Only 4 left.
- **How it looks:** a tinted badge with an icon and the words (the circle with an exclamation mark for Out of stock on the
  danger tint, the triangle for Only N left on the warning tint). Never colour alone, no stripe, no gradient.
- **Selling past the stock is not changed:** the words only inform; the sale goes on as before and the server decides as before.
- **Offline** the words come from the copy of the items saved on the phone, which carries the level with the stock
  (`low_stock_level` on `GET /retail/products` with `branch_id`, and on the barcode lookup). A copy saved before the level was
  sent still says Out of stock at zero.

## Where is my stock (issue #728)

A shop owner added his items with Quick add at his store, looked at My stock in his main shop, saw 0 and thought his numbers
were lost; he also left two counts at Review the difference, because the last step said Commit. Pictures in
`docs/ui/where-is-my-stock`.

- **My stock and the item's page** say where an item is when the shop in use has none of it and another shop has some:
  "0 here. 456 at Test Store" (the **Switch to Test Store** button it had is gone since issue #807; with the owner's switch on,
  My stock lists every shop instead, see below).
  The other shops are those the all-branches stock list returns (cut by the server to the shops the person may read stock at)
  that are in the person's own branch list; the one holding the most is named. A negative balance keeps its own flag. The flat
  list and the grouped view both say it, and both read the all-branches list under one cache key (`allBranchesKey`).
- **Quick add** shows the shop beside How many: "Adds to Test Store", with **Change** (the phone's own picker in one tap,
  `AddsTo` in `branch-picker.tsx`, laid out as the shop under the title). Once added the line names it: "Added 70 pieces at Test
  Store. Test bulb is saved." **Add an item** inside Count stock ("Counted at") and Sell ("Adds to", no Change: a sale keeps its
  shop) shows the same line under its quantity; on Count stock Change switches the shop in use.
- **Counts not saved.** A count reviewed and left without saving (a draft, `GET /retail/stocktakes/unfinished`) shows on My stock
  and Count stock, to someone who may count at the shop: "You started a count here on 29 Oct and did not finish it" (today, or
  a weekday within the week; "Someone" for another person's count), with **Finish it** (its review again, ready to save; from My
  stock it opens `/staff/retail/stocktake?finish=<id>`) and **Throw it away**, which asks "Throw this count away? Your stock stays
  as it is." with **Yes, throw it away** and **Keep it**. A count Sell started of a new item says "from a sale", and throwing it
  away adds that the sale cannot save it any more. **Back to the count** throws away the review it leaves, so going back and
  reviewing again never leaves a count behind; a count opened with Finish it stays as it was. While Save the count is on its way
  Back to the count is not shown, and after a save whose answer failed it leaves the count, since the save may have landed.
- **Plain words.** The last step of a count, on Count stock and on Sell's count of a new item, is **Save the count**, with a help
  tip: "Your stock changes only when you save the count." Review the difference stays the step before. The tour
  `page-stocktake` is version 8.

## Call, Text and WhatsApp (issue #817)

Chasing a debt or ordering stock is one tap, as in the owner's old app. Wherever a phone number shows, three links stand under
it: **Call** (`tel:+256...`), **Text** (`sms:+256...`) and **WhatsApp** (`https://wa.me/256...`). They open the phone's own
dialler, messages or WhatsApp; the app sends nothing.

- **Where.** A sale (Sales and Credit sales), a credit buyer and a supplier (Credit buyers, Suppliers), a customer who owes
  (Customer accounts), a buyer's account page (its number is read from the customer list by the buyer's name, paging until
  that buyer is found, since the account carries none), an advance and each party on Who owes (the number saved on the
  party), a quotation and a customer order. Lists that show no number (the Credit sales and Advances rows, the pickers) get
  no links; the sale or advance they open has them.
- **The number.** It is read with the receipt sender's normaliser (`normalisePhone`): Uganda by default (`07...`, `7...`,
  `256...`, `+256...`), another country with its `+` and code. No number draws no links; a contact it cannot read (a
  landline, an email, a number with digits missing) stays text only, as it was.
- **Sizes.** `ContactLinks` (`contact-links.tsx`): 48 by 48px targets, `--tap-gap` (8px) apart, each as wide as its word on every
  screen, never stretched on a laptop; icons from the app's set (a round bubble for WhatsApp, no brand logo). The layout suite
  `layout/contact-links.layout.test.ts` measures them at 412 and 1366.

## My details and Change email or phone (issue #883, ADR-062)

A person changes their own sign-in email or phone, and an administrator changes someone else's, without the operator. No new
route: My details is a sheet, and the Users page gains one action. The server keeps every rule (`PATCH /users/{user_id}`,
`core.users.manage`); the screens only offer what can work and say any refusal in the client's plain words (`api/users.ts`).

- **My details.** In the person menu at the top right, under the name. A sheet with Full name (required, red star), Phone number
  and Email address, and Save. Someone without `core.users.manage` sees the three lines and "To change your name, phone or
  email, ask an administrator of your business", since the server would refuse them.
- **The Owner's own email or phone.** The button reads Next, and a second step asks for the authenticator code (with two-step
  sign-in) or the Owner's own password, shows the new email or phone, says ownership can be handed over only a day later, and
  saves with Save the change. Nothing typed as proof is kept; a wrong one empties the box. If the server asks for proof the
  screen did not expect (`/me` out of date: `password_required`, `totp_required`, `step_up_required`), the form moves to that
  step with the server's words.
- **Users page.** Change email or phone stands on every card that already offers Change roles (one's own included). On the
  Owner's card, and another administrator's for an administrator who is not the Owner, it is not offered and a line says
  "Only the owner can change ...". A list read before the Owner changed may still offer it; the refusal (`owner_protected`,
  `owner_only`) is shown in plain words under the form.
- **The notes.** A changed email is told at the new address and, except for the Owner, whose old address keeps its own note, at
  the old one, which names neither address (`identity.email_changed_new`, `identity.email_changed_old`).
- **Tests.** `users/contact-editor.dom.test.tsx`, against the real typed client with a stand-in server.

- **Item picker full screen on a phone (issue #996, ADR-135).** Under 720px a tap on the item search (Sell, Buy stock,
  Record damaged or used items, Move stock, Count stock, orders, quotations and the other places an item is picked) opens a full
  screen: Back and the search box at the very top, the matches loading as you type in short rows (name and code, price, stock,
  Out or Low), the list over the header, title and form until an item is picked or Back is pressed. A pick adds the item with the
  screen's own Add behaviour and closes the screen; Back, Escape and the phone's Back gesture add nothing. The screen is as tall as the visual viewport, so the list ends above the keyboard. A key typed on the button after a pick opens the screen with that key. The sizes join's tick box stays in the page. On a laptop the box and its list stay in the page. Tests:
  `item-screen.dom.test.tsx`, `layout/item-screen.layout.test.ts`.
- **Item picker holds the whole list (issue #999, ADR-136).** On a phone the full screen picker lists every active item of the branch
  before anything is typed, and each key filters it on the phone at once (words in any order on the name and category, any case; a code only whole, issue #1544). Where
  the phone keeps the branch's offline copy (ADR-067) that copy is the list, online or off, refreshed through its own path on opening
  past 2 minutes and after a sale or a stock change; a screen with no copy (Buy stock, damaged or used items, Move stock) reads the whole
  list once when the picker first opens (200 a page) and keeps it in memory. The rows are windowed so 5,000 items stay smooth. A read is whole
  or fails (a dropped page, a repeated cursor): no partial list is held or treated as complete, and the server search of #996 carries on; Count stock filters its sheet the same way. A laptop is unchanged. Tests: `itemFilter.test.ts`,
  `item-screen-all.dom.test.tsx`, `item-screen.dom.test.tsx`, `layout/item-list.layout.test.ts`, `layout/item-screen.layout.test.ts`.
- **Item search matches the start of words (issue #1544).** The phone's own item search (`itemFilter.ts`: every item picker,
  Count stock, Prices and stock, the offline sale, DataPicker and ChoicePicker) matches each typed word only at the start of a word
  of the name, the category or another name: at the start of the text or after a space or punctuation (- / ( ) . ,). Letters inside a
  word never match, so "aa" finds "PLUTO AA" and "Cell (AAA)", not "Saachi" nor an item coded AA13. The code finds an item when the
  whole typed text, case and accents folded, equals it (the stored code trimmed and its spaces collapsed the same way), and that item
  is first; then names that start with the first word, then the rest. When the typed text has a digit or a dash (issue #1546) an item
  whose code starts with it is found too, next, so "aa1" finds AA13 and AA12 and "bln-0" every BLN-000x; an item a name already found
  stays once, in its name place. Plain letters never match part of a code. Last come items found only by another name (#1286, same
  rule, and the "Also called" line follows it, not shown when the code explains the match). DataPicker's second line
  is a description, matched by word start like the name. Tests: `itemFilter.test.ts`, `item-screen-all.dom.test.tsx`.
- **One item search on both sides (issue #1548, ADR-039 decision 10).** The server's item search follows the same rule, so it no
  longer matters whether the phone or the server answers: a text the phone's list does not find is confirmed by the server with the
  same rule ("rake" finds no brake pads, "CBL" lists no cables by code), and a laptop's pickers, Items, Stock, Stock by location and
  the prices of a price list answer the same. On a laptop Count stock and the offline sale, which look in the list they hold, use
  `filterItems` too. The first 12 different words count on both sides, the rest is
  ignored. The last digits of a code alone ("0007") no longer find BLN-0007: type the start of the code, the whole code, or scan it.
  The boxes, tours and help say "the start of a word in the name, or the code". A few characters still differ (ADR-039 decision 10).
  Inside a rank the server keeps code order and the phone name order. The search box over the rows of a sales or
  stock report keeps finding any part of a row's title, since its rows are shops, days and people as well as items. Tests:
  `itemFilter.cases.json`, run by `itemFilter.cases.test.ts` and by `ItemSearchCasesIT` in the database.
- **Full item names in every search (issue #1068, ADR-156, FR-UXN-16).** An item search row never cuts the name: the name and code
  wrap onto as many lines as they need and the row grows to fit, so "... Sunbird Flex Coil - Black" and "... - Yellow Green" read
  apart. The phone's windowed list measures each drawn row and lays the window out from those heights, so a two line name never
  sits over the next row (Count stock's "category, unit" line did). Pictures at 412x900: `docs/ui/full-item-names/`
  (`frontend/scripts/full-item-names-screenshots.mjs`). Tests: `design-guard.test.ts`, `item-names-whole.dom.test.tsx`,
  `layout/item-list.layout.test.ts`.
  Issue #1072: the list keeps the row at the top of the view where it was when rows above it are measured (iOS Safari has no
  scroll anchoring), keeps an arrow key highlight in view as its row grows, and measures again after the phone is turned.
  #1087 review: the put back is tested by scrolling up through rows not yet measured in Chromium and in WebKit as an iPhone
  (`layout/item-scroll-checks.ts`, `layout/item-screen.html?wrap=1`), and typing new words lets go of an arrow key highlight.
- **One picker for every data list (issue #1008, ADR-138).** Every drop-down that chooses from data is meant to behave like the
  item search: all entries A to Z on open, typing filters. The audit of every select, datalist and custom dropdown, with what
  stays (fixed short lists) and the area that converts each, is `docs/specs/picker-audit.md`; the design guard (rule 27) holds
  the screens that still have one as an allowlist that may only shrink. This pull request is the audit, the ADR, the rule and the
  guard. `DataPicker` (`app/ui/DataPicker.tsx`) is the value field over `ItemCombobox`; the admin area (role, transfer
  ownership, plan, sender name) is converted, and the rest follow area by area (`picker-audit.md`).

- **Every amount box groups as it is typed (issue #1021, ADR-141).** The Sell screen's selling price and line price, Edit
  this sale, the Sell form's cash received, and every other UGX amount box in retail now show thousands separators live
  (3, 30, 300, 3,000) through the shared `MoneyAmountInput` (`app/ui/MoneyInput.tsx`), the bare input behind `MoneyInput`
  (issue #520); a quantity that may carry its own decimal point stays a plain number or the kit's `Stepper`, and a
  whole-number count of 1,000 or more (the stock count box in scan and the stock-take, every pack, carton and loose-pieces count on
  `ui.tsx`'s `PacksAndPiecesFields`) groups the same way through the shared `CountInput` (`groupedCount()`/
  `countChangeHandler()`, never a raw `<input>` itself), shown exactly as typed from the moment a decimal point
  appears, a single typed "," read as a "." on its own native `beforeinput`. A single typed "." does nothing, the same as a
  letter, with every digit typed after it swallowed too, so cents are never silently run into the whole number, filtered
  on the field's own native `beforeinput` rather than `keydown` so an Android soft keyboard is caught the same as a
  physical one, re-arming from a committed "." a non-cancelable composition let through rather than a paste, and
  clearing on blur, a pointerdown or a caret-moving keydown. The sale form's cash received (`sale-change.tsx`) reuses the
  shared grouping and caret logic directly rather than the full component, since `readReceived` must still see a typed
  "-", "." or letter to give its own plain-words error; an entry that reads as invalid groups its own digit runs too,
  through `groupDigitRuns()`/`nextCaretKept()`, the sign, the point and the letter kept exactly where they were.
  Design-guard rule 33 holds every other money-worded box to it as
  an allowlist that may only shrink (`MONEY_INPUT_ALLOWLIST`, pinned at exactly 21 lines by the literal count in one
  test, not an editable constant); the owner's scope decision on #1021 (5 Dec 2026) moves every currency-variable
  amount, including the platform's own add-on and plan prices (two of which were wrongly converted in an earlier
  round of this pull request and are reverted), which may take cents the shared input does not yet group, to #1029,
  which adds a `currency` prop and
  converts them.

## Entering a recent day, and typing a category or item (issue #1007, ADR-137)

On Expenses and Savings the Date is the one date row ("Date", "Today"; rule 22) for everyone, limited to today and the 7 days before it for
anyone but the owner. Under it, once another day than today is chosen: "Entry for 3 Dec 2026 (yesterday)", and the rule in plain words: "You can enter today or any of the
last 7 days. A day whose cash was banked, or a day before this shop's first day in the app, is refused." Choosing another day reads
that day's suggestion and totals, clears the typed amount, and offers "Cash book for 3 Dec 2026", which opens the summary on
that one day. A refusal is said in the server's words under the form. Offline the box stays (issue #1041): the chosen day is
kept with the entry on the phone and judged when it is sent, and a refusal then shows on the entry with Fix. The Category, the Item and the savings Reason are buttons that
open the full screen picker on a phone (a box at the top, the names below, the first letters narrow the list at once), and a box
with a list under it on a wider screen; the button then shows the name chosen. Checked at 360 and 412px wide in Chromium:
`layout/expense-item.layout.test.ts`, `layout/savings-date.layout.test.ts`.

### Savings: the line under Suggested savings (issue #1001)

Under Suggested savings the screen explains the figure in one plain line from the real figures of the shown day and shop: what is
left after expenses and the rate, or why nothing is suggested (with a link, See today's expenses, to `/staff/retail/expenses?day=&branch=`
that day), or that no sales are recorded yet. Only for a caller with profit access, from the suggestion response (`savings_rate_bp`),
never recomputed on the phone. The Amount to save box is unchanged. Tests: `savings-explain.dom.test.tsx`, `layout/savings-why.layout.test.ts`.

Since issue #1065 the line names the Owner's share and what it is taken from in words: "50% of profit after expenses is UGX S."
after the sum, or "Profit UGX P; expenses UGX E are not taken off first. 30% of profit before expenses is UGX S." With nothing to
suggest it adds "Savings are 50% of profit after expenses." (before expenses: "There is no profit today.", no expenses link). The
limit under the amount and the note on a saved day follow the basis too.

### Retail settings: the Savings card (issue #1065, ADR-080 decision 7)

For the Owner only (`me.is_owner`; the server answers `owner_only` to anyone else), under Minimum profit by cost. Title
Savings, a Hint ("The Savings screen suggests this share of the day's profit to put aside for the bank. No one can save more
than the figure you choose below (profit after or before expenses)."), then:

- **Share of profit to save (%)**: the kit's `Field`, decimal keypad, 0 to 100, a whole number or one decimal ("50", "12.5"),
  checked on blur ("Enter a share from 0 to 100, a whole number or with one decimal, such as 50 or 12.5."); sent as basis points.
- **Take it from**: a `Segmented` of two, "Profit after the day's expenses" (today's rule, the default) and "Profit before
  expenses", with one plain line under it on what the most that can be saved is.
- An example in tabular figures on a fabricated day (profit UGX 100,000, expenses UGX 30,000) that follows the draft before it is
  saved.
- **Save savings settings** in the kit's sticky `ActionBar`, shown only while something changed; `notReady` while the share is
  wrong. Saved through `PATCH /settings` with `If-Match`; a 409 says "Someone else changed the settings since you opened them..."
  and shows the saved values again. No coloured stripe, no status colour. Toast: "Savings settings saved". Tests:
  `savings-settings.dom.test.tsx`.
- **One settings version for the page.** The share and basis live in the same tenant settings row as the capabilities, credit
  sales, slow movers and other shops settings, so they share its version: a Savings save reads the capabilities again, and
  every capabilities save reads the Savings card again, so the Owner never gets a false 409 for their own earlier save. The mock
  keeps one version for both and refuses anyone but the Owner (403 `owner_only`).
- **Each card keeps its own typing.** Every card on the page is keyed by its own saved values, never the shared version: the
  Savings card by its share and basis, the kind and features card by its switches, Credit sales by its rule and start day, Slow
  movers by its two numbers, Stock in other shops by its switch. So saving one card never wipes what is typed in another; each
  save still sends the latest version. After a 409 the Savings card starts again from the saved values.

## An All row above a day's categories (issue #1018, ADR-139)

The owner asked for the old AppSheet's All row back: on All sales and Credit sales, opening a day shows only the categories
below it, with no way to see every item sold that day in one list, the way "View sales Data by cash" did.

- **The row.** The first row inside an opened day, above its categories, in the same look as a category row (48px, one border
  all round): All, drawing the day's own `Figures` (ADR-139), the same component the day's own header uses, so a Credit sales
  All row says what is still owed and a profit-view All row leads with profit, exactly as the header beside it does, never a
  total or count of its own. It opens and closes through the chain's shared open state under a reserved path key, not state of
  its own, so it survives exactly what a category row survives: a sibling category's own toggle, and the breadcrumb shutting
  what is inside the day (both proved in `sales-chain.dom.test.tsx`); neither it nor a category row pushes a browser history
  entry of its own, so that is as far as the parity goes. It does not wait on the categories to load, since it draws from the
  day's own group.
- **What it opens onto.** Every line sold that day, across every sale, newest sale first: the item (linking to its stock, as
  everywhere else, through the opened sale's own line table, `SaleLinesTable`, shared so the two never drift), the quantity and
  unit price in the unit it was sold in, the line amount, the time (the business's own clock, never the device's) and how it was
  paid. A voided sale's lines are left out, the same rule the day total already uses (the summary always counts
  `status = 'completed'`, never a filter, so the lines are asked for the same status, a constant the two share rather than each
  naming it). The day total is shown again above the lines, from the day's own figures; the lines are read whole, every page in
  before they show (ADR-139), so they always sum to exactly that total, never less while a later page is still on its way. On a
  phone the quantity, price, time and way of paying sit under the item name instead of their own narrow columns, as the opened
  sale's own item table already does.
- **No second data path.** The lines come from the existing sales list (`GET /retail/sales`, which already carries each sale's
  lines in one statement for a page, issue #107) with the day's own filters and `status=completed`, the same request "Show the
  sales of this day" already made; nothing new was added to the API.
- **Where.** Any screen built on `sales-chain.tsx`'s chain of levels offers it on a day that opens onto more groups
  (`LevelList`'s `coexistAll`, wired with `renderDayLines` on `SalesChain`); All sales and Credit sales both wire it. A chain without a Day level, or one
  where Day is the last level chosen, is unchanged (there is nothing below a day to put it above). Nor is it offered above a
  day reached under a category or an item (Category or Item placed above Day in the chosen chain, ADR-139 decision 5): there
  the day's own total is that category's or item's share of the day, summed over the matching lines
  (`SalesSummaryRepository.overLines()` is true), while the sales list still returns a matching sale's every line, so the two
  would disagree. The plain day-first chain the owner asked for never reaches this guard. It **is** still offered, and its
  lines still reconcile, under the screen's own item search, under Paid by, or under any other screen-level filter (buyer,
  owing, a chosen branch): none of these sets `overLines`, so the day's total under them stays the whole total of the sales
  that match, and `GET /retail/sales` under the same filter returns those same whole sales, every line of each; the two agree
  for the same reason they agree with no filter at all (ADR-139 decision 5, proved for the item search and Paid by by a test
  of each). If a later change ever makes the item search, Paid by or another screen filter narrow the summary by line the way
  Category or Item does, the guard in `LevelList` (`dayScoped`, read off the chain's own shape and the day's own `sel` rather
  than a loaded group, issue #1019 review) must grow to cover it too, or All will show a total the listed lines do not sum to.
- **Files.** `sales-chain.tsx` (`LevelList`'s `coexistAll`, `Figures` reused), `sales.tsx` (`DayLines`, `SaleLinesTable`), `sales-grouped-state.ts`
  (`saleTime`), `frontend/layout/sales-all-row.{tsx,html,layout.test.ts}` (the Playwright fixture); tests
  `sales-chain.dom.test.tsx`, `sales-grouped-state.test.ts`. Docs: `docs/adr/ADR-139-...md`, `docs/ui-rules.md` rule 28,
  `docs/sdd/03-functional-requirements.md` FR-RET-98.

## Minimum profit by cost band (issue #1022, ADR-020 decision 5 as amended)

Found from two more places since issue #1865: the app's search (minimum price, minimum profit, lowest price) and **Set the minimum profit** on
Prices and stock, beside the note on price lists so that the first screen keeps its 6 items. Both open this part of Retail settings
(`#minimum-profit`) for whoever may open the settings and change prices.

The pilot shop's owner showed the app side by side with AppSheet, which warns under the Selling price box at once; the new app only
refused at Record sale, and only against cost. Sell and Edit this sale now call a small server check (`price-floor-state.ts`,
`useFloorChecks`), debounced about 300ms after the last key, while the price, quantity or pack changes: it answers only yes or
no, never the cost. The red field error reads "The selling price is too low. It must be above the buying price." under the
Selling price box, with `aria-invalid` on the field so the existing required-field pattern (`focusFirstMissing`) takes Record
sale's press to it. A seller without `retail.price.below_cost` cannot record that sale: Record sale stays enabled (rule 6) but
explains itself ("Fix the price on 1 line." or "...on N lines.") instead of sending. A holder of the permission is not blocked,
but the first press shows a plain confirm ("Sell below the buying price anyway") in place of the action bar; a second press
sends. Offline, or where the check cannot be reached (a timeout, a 429 `rate_limited`), nothing is shown: the existing offline
clash behaviour is unchanged. Retail settings gains a Minimum profit by cost section (`profit-bands.tsx`, `retail.price.edit`):
a plain list of bands (cost from, minimum profit), Add a band, Remove, and Save profit bands, with the same validation the
server runs (no gap before the first band, no two starting at the same cost) shown as a field error before the save is even
tried. Tests: `sale-price-floor.dom.test.tsx`, `profit-bands.dom.test.tsx`, the floor tests in `edit-sale.dom.test.tsx`.

## Named band sets, the cost each band runs to, and the words of a refusal (issue #1064, ADR-020 amendment, FR-RET-116)

Minimum profit by cost now has a General section (the bands every item uses unless its category or the price list has its own
set) and one card per named set below it: Set name, its own rows, "Categories that use Cables" and, with price lists on and for
whoever may manage them, "Price lists that use Cables" (a line priced from one of them uses the set; a line on a list sale at the
item's own price does not), each a list with Remove per row and the shared `DataPicker` to add one
more (rule 27); an entry already in another set is marked "Now in Wholesale" and moves when picked. Add a set, Remove the Cables
set. Every row shows "cost to" between its two amounts, derived and never typed: the next band's start less one, "and above" on
the top band, so "0 to 2,000" reads as the owner writes it. One Save profit bands for the whole block, one version, one audit
entry. Under a band the field error never says "above the buying price": "The selling price is too low. The lowest price allowed
is UGX 5,500." when the server named the figure (a caller with `retail.profit.read`), otherwise "The selling price is below the
minimum profit set by the owner."; the confirm reads "Sell below the minimum profit anyway". With no band the old words stand.
Rules touched: 1 (no stripe), 10 and 33 (labelled `MoneyInput`), 17 (plain words, no dashes), 25 (an empty category or list
picker says so), 27 (`DataPicker`), 30 (the live field error). Tests: `profit-bands.dom.test.tsx`, `profit-bands-state.test.ts`,
`sale-price-floor.dom.test.tsx`, `edit-sale.dom.test.tsx`, `layout/profit-bands.layout.test.ts`.

## A wholesale price is the least staff may sell at (issue #1787, ADR-020 amendment, FR-RET-153)

There is no control for it. Under the wholesale boxes, on Quick add, Buy stock and an item's Change sheet, one quiet line says "Staff cannot sell below these
prices.", or with several lists on "Staff cannot type less than the lowest price your lists have."; it is left out for a list with a minimum profit of its own (a set of 0 is none, issue #1789), and until that is known (someone who may not read the bands never sees it). A price too low is said under its box, before the server answers only to whoever may see
profit ("This is below the buying price, UGX 700."), then "Too low to sell at: the lowest price allowed is UGX 700." On Sell and Edit this sale the
words under the price are "The selling price is too low. The lowest price in this price list is UGX 7,000." for staff, and name the buying price only to
whoever may see it; the confirm for `retail.price.below_cost` then reads "Sell below the price in the list anyway". On a line
not priced from a list they are "The selling price is too low. The lowest price allowed is UGX 7,000.", or "The selling price is below the lowest price the
owner allows." for someone who may not see the lists. Edit this sale asks only about lines that changed; for a changed quantity at the same price it sends the sale and the line, so the price is enough when the buying price saved there or today's allows it (issues #1790, #1804). A rule this version of the app does not know reads "The selling price is too low." with "Sell at this price anyway" (issue #1789). A refused save shows the server's own words.
In Retail settings General and each set are `FoldedRow`s that say what is set and whom it is for; a row with an
error stays open, and Undo beside Save takes typed changes back. One line there says "These do not apply to wholesale and other price lists without a set of their own." Rules touched: 17 (plain words), 25, 30, rows and not cards. Tests: `wholesale-item-page.dom.test.tsx`,
`wholesale-prices.dom.test.tsx`, `sale-price-floor.dom.test.tsx`, `profit-bands.dom.test.tsx`, `profit-bands-state.test.ts`, `layout/profit-bands.layout.test.ts`.

## The prices of a list opened to staff (issue #1808, ADR-254, FR-RET-155)

The owner's switch is one `SettingRow type="switch"`, "Everyone who sells can use these prices", with one line under it: "Staff see them beside the selling
price and can choose them on Sell. Keep it off for a list you made for one customer." It stands on the list's card in Price lists and nowhere else. It is not drawn for a list that is
switched off, or with a server that does not know it. On a list with its own minimum profit a line under it says "This list has its own minimum profit. Staff who may change a
price can go below these prices, down to that minimum."

Under the wholesale prices on Quick add and Change one quiet line says how the list stands: "Everyone who sells can use Wholesale prices." or "Only administrators can use
Wholesale prices.", and under it the row "Change in Price lists". With something typed and not saved, the row asks first, in place: "What you typed here is not
saved yet. If you leave, it is lost." with Stay here and Leave without saving. Buy stock has none of it, nor has any form offline.

Sell draws Prices for this sale for a seller as for the owner, with the open lists only. A list closed during a sale says "You can no longer sell at the
prices chosen for this sale. Choose others to save it." with Use the normal prices. A customer's own list that is closed to staff stands in the choice by its name while that customer
is on the sale, and Retail is not offered, so a seller who tapped Wholesale can go back to it. When the lists cannot be read a seller is told nothing: the sale is at the normal prices.

My stock says "Sell 3,000, Wholesale 2,500 a metre" on the row, and the opened row lists every price, one to a line: "Retail, one metre", "Wholesale, one metre",
"Wholesale, from 100 metres", "Retail, one box", "Wholesale, one box". Prices and stock has a column for the list beside Selling price: on a phone only when it is
the one open list and there is no buying price column; otherwise, as for the owner, the price is a grey line under the figures. "Same" means that the list has no price for the item, so it sells at its own; "Not in it"
that a strict list has none. Packages are a grey line, "One box: UGX 28,000, Wholesale UGX 24,000". Both pages read the copy on the phone (`staff-prices.tsx`), so they say the same
offline. Rules touched: 17 (plain words), 64 (one setting, one row). Tests: `staff-prices.dom.test.tsx`, `staff-lists.dom.test.tsx`, `layout/staff-prices.layout.test.ts`.

## The Beneficiary field is the shared data picker (issue #1030, pilot shop owner, ADR-138 amendment, FR-RET-102)

The pilot shop's owner asked for the Expenses Beneficiary field to search and type as the Item field already does, with many names he
could not otherwise find. `PartyPicker` (`frontend/src/areas/staff/retail/party-picker.tsx`) now moves onto `DataPicker`, exactly
as the Item field: a 48px button that opens full screen on a phone (a card from 720px) listing every active beneficiary A to Z,
typing narrows the list at once, case blind, matching anywhere in the name; a "No beneficiary" row stays at the top for the
optional field; "+ Add a beneficiary" ends the list for whoever may add one (the permission Expenses already checked), opening the
shared add sheet (name, and, where Advances' party field lets a session choose more than one kind, who the new party is as a
`Segmented`, a short fixed list) in place of the old separate "Add a new beneficiary" button, which is gone. Advances' two party
fields ("Who is the advance for?", "Who took the money?") move onto the same picker. A beneficiary switched off (`active: false`)
is left off the list a new entry offers, but one already chosen stays listed whatever its active flag or kind has since become
(editing an old expense, or an advance whose party was recategorised, still names it); a party with no id is never offered,
since it would collide with the blank row's own empty value. An expense record, an advance record and the
outstanding-advances-by-party report read `party_name` by the record's own `party_id` (`CashbookRepository` joins
`retail_cash_parties` without filtering to active ones), so a beneficiary switched off since keeps showing on every expense or
advance it was ever recorded against, old or new, even though the picker's own list leaves it out for a new one. This reads the
party's current name, not a copy taken at the time: switching a party off must stay `active = false`, never a delete or a rename
of its row, or every old record naming it would show something else (or nothing).

The 137 names the owner's operator is switching off on 5 Dec 2026 (a "clean sheet", done on the data, not by this pull request)
leave the picker open on "No beneficiary" and the add row alone until new ones are added; the Beneficiary field never shows an
empty-list dead end for this optional field, the way it would have for a required one with nothing in its list.

Tests: `party-picker.dom.test.tsx` (every active party A to Z, the filter, the blank row, a switched-off or recategorised party
kept only while it is the one chosen, an id-less party never offered, the add sheet, the clean sheet with every party switched
off), `advances-form.dom.test.tsx` (the real AdvanceForm's own listed kinds, not a copy of them), `expenses.test.tsx` (the closed
field's placeholder and label, an old expense still naming a switched-off beneficiary, including on the real edit form),
`expense-item.layout.test.ts` (the field and its list and add sheet at 360 and 412px wide in Chromium); the backend side
(`RetailCashbookExpensesIT`, `RetailCashbookAdvancesIT`) proves the same for the records and the report.

## A switched-off beneficiary typed again is offered back (issue #1039, pilot shop owner, ADR-147, FR-RET-105)

After the clean sheet of 5 Dec 2026 switched off all the old beneficiaries, the owner typed "Shop" in the Beneficiary field's add
sheet and was told "There is already someone with that name in the list", while the picker (active names only) could not find
it. Now a name that matches a switched-off party of the same kind, case blind and trimmed, is answered by the server with 409
`party_switched_off` (a party switched off under a sibling kind, a supplier "Shop" typed again as "other", counts too), and
the add sheet (`AddParty` in `party-picker.tsx`) shows, in place of the red refusal, "Shop is already
in the list, but switched off." For whoever may manage the expense lists (`retail.expense.manage`, the server's
`may_switch_on`) it offers one button, "Switch on and choose", with Cancel beside it; it sends the same name with
`switch_on: true`, the server switches that same party back on (same id, its name as it was), the field chooses it and the sheet
closes as after an ordinary add, with the toast "Shop switched back on". Every old expense that named "Shop" still names it,
since it is the same row. Anyone else (a seller who may add a beneficiary but not manage the lists) sees "Only the owner can
switch it back on." and no switch button; Add to the list stays disabled until the
name or the kind is changed, which clears the message. An active party of the name is still refused with the plain duplicate
words. Advances' two party fields share the sheet and behave the same way. The issue's other option, a "Switched off" row in
the picker itself, is not built (ADR-147 says why).

Tests: `party-picker.dom.test.tsx` (adding a name that is switched off: the offer and the switch for a manager, the words and
no switch for a seller, an active duplicate still refused, the toast, two managers switching at once),
`advances-form.dom.test.tsx` (the same through the real AdvanceForm), `RetailCashbookExpensesIT`
(`aSwitchedOffBeneficiaryIsOfferedBackAndSwitchedOnAsTheSameRecord`, `anActiveDuplicateIsStillRefusedEvenWithSwitchOn`,
`aNameSwitchedOffUnderASiblingKindIsOfferedBackNotSplit`). If another manager switched the party on a moment earlier, the
sheet simply chooses it.

## One level at a time for every dated record list (issue #1019, ADR-140)

Amended by issue #1060 ("Sales and other dated records as bare AppSheet lists" below, ADR-155): All goes on down the chain
instead of listing the rows, each row is the name, the count and one amount, the summary card above a level is gone, and All
sales ends on the items and their sale lines.

The owner (with AppSheet screen recordings) found the grouped lists of issues #341 and #350 crowded: opening a group
nested its children in the same list, and the other years and months stayed on the page, open or not. AppSheet's own flow is a
chain of full screens, one level at a time, each starting with an All row. This issue makes every dated record list behave that
way: Sales (All sales, Credit sales), Savings, Expenses, Purchases (past restocks), and the other lists that share the same
grouping engine (Stock, Usage).

- **One level on screen.** The first screen lists the top level's groups only (years, or shops where the chain starts with the
  shop); the other levels and groups are not drawn at all. Choosing a group replaces the whole screen with the next level's
  groups, narrowed by what was chosen; going back shows the level before it again, not both at once.
- **All, first, at every level.** The existing "Show the sales here" / "Show the restocks here" button (issue #341, #350: a
  group that opens onto more groups can also show its rows on request) is now the first row of every level, worded "All". Where
  a level has one above it, All reads that level's own already-summed figure (complete and exact regardless of how many of
  this level's own pages are in hand, or whether this level's own groups could count a record more than once, a category or an
  item which can share one with another of the same kind); only the first screen, with no level above it to ask, sums the
  groups already asked for, and only once every page of them is in hand, showing no total rather than an undercounted one
  (review of #1018). The exception is any level below a category or an item filter (a category or an item chosen anywhere
  above it, rule 28): its figures are only that share while All would list whole sales or whole restocks that include it,
  so no All is offered there; Purchases also offers All only where restocks can be listed (`offersRestocks`). On a day
  that opens onto categories (issue #1018), All still opens onto every line sold that day, item by
  item; this is unchanged, the richer All a day level alone offers.
- **Breadcrumb, back arrow, phone and browser Back.** The breadcrumb above the groups (All sales, the shop, 2026, June) is
  unchanged in what it shows and in a crumb jumping to what it opened onto, only what was chosen under it closing, the crumb's
  own level staying chosen; it now also carries a back arrow that goes up exactly one level the same way, undoing only the
  deepest choice, and the phone's own Back and the browser's do the same, through `window.history.pushState` and a counted
  cleanup on a crumb or Start again, the same pattern the item picker's full height screen (`ItemCombobox.tsx`) already uses,
  not a route of its own. A depth decrease a real phone or browser Back itself just made is never answered with a
  `history.back()` of our own in reply, since the browser already took that step by itself (`useDrillHistory`'s own real-pop
  flag, `drill-ui.tsx`); without this, two Back presses close together could lose the second one, the first one's own
  catch-up step consuming it (review of #1019). Each pushed entry also carries its own tag, so a foreign push and pop round
  tripping over us (the item picker's own full height screen, opened and closed from inside a drilled view) is told apart
  from an actual step through our own entries by the tag it lands back on, not merely by whether it was one of our own
  counted backs (review of #1019): without this, opening and closing that picker at any depth silently closed a level here
  too. A reload keeps the browser's own history, so a restored depth recognises the entry already there as its own instead
  of pushing fresh ones on top of it and duplicating every one still there (review of #1019).
- **A search box per level.** Filters the groups already asked for by their own words (no second request), shown once a level
  holds more than one group.
- **Today and Yesterday.** Two extra rows at the top of a day level only, opening straight onto that day as if its own row had
  been tapped, even before the server has sent it as a group; offered only where the day they name actually falls inside the
  year or month already chosen above it, so a month that holds neither shows neither (review of #1019). The breadcrumb (and
  the remembered place, read back on a different day) is given the day's own date, never the word "Today" or "Yesterday", so
  a path remembered today still reads as today's date once a later day has moved on (review of #1019).
- **The place is remembered per person.** A refresh or reopening a list returns to the same level, with a Start again link back
  to the top. Savings, Expenses and the rest of the cash book already open on the newest records on arrival (issue #816); that
  keeps doing so (it already answers "where the app restores place") and the newly remembered path is read only where a list has
  no such start (Sales, Purchases, Stock, Usage). A changed Group by order discards an old remembered path rather than show it
  somewhere it no longer fits. All sales' own handback of what was open when it opened a sale (issue #933) already starts fresh
  past the business day it was left on or when All sales is reached some other way than its own See all sales; a handback that
  does not continue now also clears the newly remembered path, or the stale place from before the sale was opened would
  otherwise reappear in the handback's place (review of #1019).
- **The current choice, one line.** Once a level is chosen, its own row (name and total) is drawn once, right above whatever it
  opens onto; it is not drawn again at every level under it, the breadcrumb alone carrying the rest of the path.
- **One engine, two call sites.** `drill-ui.tsx` holds what is shared (the breadcrumb and its back arrow and history wiring, the
  All row's key, the per-level search, Today and Yesterday, the remembered path): `list-chain.tsx` (`ListChain`, Savings,
  Expenses, the rest of the cash book, Purchases, Stock, Usage) and `sales-chain.tsx` (`SalesChain`, Sales) both draw to it, each
  still fetching and drawing its own kind of group, since Sales' figures (profit, Paid by's share, credit) are too particular to
  fold into the generic tree without either shape bending to fit the other. The Controls page (issue #357, #358) keeps its own
  older nested view of the chain idea for a different reading (what deserves a second look) and is unchanged; see ADR-140.
- **Not changed.** The chain of levels, their order, what each line's figures show, the permission, branch and sort rules behind
  every request, and the data path: no new endpoint, no second query.
- **Files.** `drill-ui.tsx` (new: the shared engine), `list-chain.tsx`, `sales-chain.tsx`, `cash-state.ts` (`allCashGroup`),
  `cash-ui.tsx`, `restocks-grouped.tsx`. Tests: `sales-chain.dom.test.tsx`, `list-grouped.dom.test.tsx`, `cash-totals.dom.test.tsx`,
  `usage-grouped.dom.test.tsx`, `sales-wiring.dom.test.tsx`.

## Sales and other dated records as bare AppSheet lists (issue #1060, ADR-155, FR-RET-115)

Amends "One level at a time for every dated record list" above. The owner recorded the shipped app on 8 Dec 2026 and
compared it frame by frame with his AppSheet recording of 5 Dec.

- **Why the chain stopped after the salesperson.** The default Group by was always the full chain (`DEFAULT_CHAIN`: shop,
  year, month, salesperson, day, category, item). What stopped it was All: on the day screen All is the first row, under Today
  and Yesterday, and it carried the salesperson's own figure; tapping it skipped the rest of the chain and listed that
  person's whole sales for the month (`SalesUnder`), days mixed and no item names. AppSheet's All means "every one of them"
  and the next screen still follows.
- **All goes on down.** All at a level that is not the last opens onto the next level with the same choice: All days, then
  the categories of every day, then every item. The breadcrumb names it ("All days"). Only the last level opens onto rows.
- **The end of the chain is the items, then the lines.** On All sales the last level is the items with their amounts; tapping
  an item, or All there, shows the sale lines: item, quantity and price, the day and time, how it was paid and the sale
  number, which opens the sale (its payment buttons, Delete this sale and the rest). Under a category or an item only that
  share's lines are listed (the product ids come from the summary's `variant` level), so the lines add up to the amount on
  the row; a phone stacks the extra columns under the item name. Credit sales ends the same way (Record payment on the
  sale a line opens). Over up to a month the lines are read whole under the row's total ("Sales UGX 8,000, profit UGX
  2,000" in the profit view); wider, the newest sales' lines come with Show more ("The lines of the newest 50 sales so far.
  Show more for older ones."). A Group by order that ends on another level and Group by amount still end on the sale
  cards (whole sales, with the note that says so). Today and Yesterday sit under a day level's rows.
- **One amount per row.** Each row is the name on the left, the count in small grey text under it ("3 sales", "in 3 sales"
  over lines) and one amount on the right: the money taken, or the profit with the Profit switch on. A Paid by row adds its
  share and the credit payments it took in; Credit adds what is still unpaid. The payment method breakdown, the voided count
  and the profit sentence are gone from the rows. A thin line between rows, no card per row (`.rt-drill-list`).
- **Only the current level on screen.** The chosen group's own summary card above the next level is gone; the breadcrumb names
  the path and the All row carries the chosen group's figure. A level's search box shows only above eight rows.
- **Filters out of the way.** All sales opens on the list: the days, the buyer, Paid by, the item, Group by and Group by amount
  sit behind one Filters button, closed by default, with a short line under it once one is on ("Paid by Cash"). Cash and
  Profit stay above the list on every level. With All branches at the top the shop is the first level of the list; the row
  of shop chips shows only when Shop was taken out of the Group by order.
- **Savings, Expenses, Purchases.** The same engine (`list-chain.tsx`): All goes on down, the same bare rows, no summary card,
  and at the last level below a category no All where the rows would be whole records. Purchases offers All on every level.
- **Not changed.** The data path and every total (All reads the chosen group's own server-summed figure), the saved copy on
  the phone (ADR-116, ADR-133), the service worker and boot path, permissions and branch rules.
- **Files.** `sales-chain.tsx`, `sales.tsx`, `list-chain.tsx`, `restocks-grouped.tsx`, `retail.css`, `tours.ts`. Tests:
  `sales-chain.dom.test.tsx`, `list-grouped.dom.test.tsx`, `sales-wiring.dom.test.tsx`, `sales-paid-by.dom.test.tsx`,
  `shop-rail.dom.test.tsx`, `layout/sales-bare-list.layout.test.ts`, `layout/sales-all-row.layout.test.ts`.

## Dated lists drawn with the catalogue's ListRow (issue #1062, ADR-155 amendment)

The owner, 8 and 9 Dec 2026: the items sold on a day were still not clear, while the catalogue's Items list "displays
properly"; the sales list should show them the same way.

- **Every level row is ListRow.** Sales (shop, year, month, salesperson, day, category, item) and the shared list chain
  (Savings, Expenses, Purchases, and the stock and usage lists on the same engine) draw each row as the catalogue's Items do
  (`ItemRow`): the name in full on its own line, wrapping when long; one muted line under it (the count, "3 sales", "in 3
  sales" over lines, and the few words a level keeps); the one amount at the right (cash, or profit with the Profit switch
  on); a chevron; at least 56px. All is the first row at every level.
- **The item level** shows the product name in full and its one amount; tapping it opens its sale lines as before. The item
  code is not on the row (the sales summary does not send it).
- **Not changed.** The full chain, the filters closed by default, the Cash and Profit switch, the breadcrumb, the saved copy
  offline and every total (equal to the sum of the rows). The service worker and boot path are untouched.
- **Files.** `ListRow.tsx` (a space between the parts, so a screen reader reads words), `sales-chain.tsx` (`Row`),
  `list-chain.tsx` (`RowFigures`), `cash-ui.tsx`, `restocks-grouped.tsx`, `stock-grouped.tsx`, `usage-history.tsx`,
  `retail.css` (the old `.rt-drill-list` grid removed). Tests: `layout/sales-bare-list.layout.test.ts` (360x640 and
  412x732, a 60 character item name whole beside its amount, All visible without scrolling), `sales-chain.dom.test.tsx`
  and the other chain tests moved to the ListRow classes, `ListRow.dom.test.tsx`.

## No typed reasons when the Owner turns them off (issue #1042, ADR-148, FR-RET-106)

The pilot shop's owner asked on 7 Dec 2026 that nobody be asked to type why a price, a sale or a record changed: his example
was Sell, a line of RPA USB T-C sold at another price, held by the red empty box "Why is the price changed? (at least 5
characters)" beside Use the list price. Business set-up gains, for the Owner only, a Reasons for changes box with one tick,
"Ask for a reason when something changes", unticked for every business (the owner's second decision: the pilot shop is the baseline for every client), and one line under it on what it does. Off, on every
screen that asked why (Sell's changed price, online and offline; the price form on an item; Edit this sale; the cash book's
Void; the date's "Why an earlier date"; Usage and its undo; Move stock's undo and Take this back; the order's and the
quotation's cancel; the customer order's changed price; Reverse on a customer account; the credit note's void; every
purchasing Void, Cancel, Reverse and Release panel; the supplier invoice that differs; the supplier credit) the box is
replaced by a small "Add a note" button that opens "Note (optional)"; the action is never held by an empty note, and the
server writes "Sold at another price", "Price changed", "Edited", "Voided" and so on in its place. Use the list price, the
price floor's red line and every permission line stay exactly as they were. Delete this sale already had an optional reason
with a default; with reasons off it sends only what is typed, so the server keeps "Voided" for every delete. A credit sale over the
buyer's limit is still stopped once: with reasons off the red box says "This sale is over the buyer's limit by UGX X.
Sell anyway?" with one Sell anyway button, nothing to type; with reasons on it asks why, as before. The new order and new quotation forms never had a reason box. The offline discard keeps its required words (ADR-148 decision 4); the
bad-debt write-off, the second item with the same name and Correct this purchase follow the setting since issue #1865, and the last
of the three was only ever asked by the page. An earlier date with no note sends "Earlier date", so an entry kept offline still says the day was
chosen. Tests: `change-reasons.dom.test.tsx`.

## Add an item right under the last line (issue #1048, pilot shop owner, ADR-149, FR-RET-109)

The owner, 7 Dec 2026: on a purchase or a sale of 5 to 20 items each line had Remove but nothing to add the next one, so every item
meant scrolling back up to "Find an item", then down again to its quantity. Now, once a list has a line, "Add an item" (a plus
and the words, a 48px target, full width on a phone) stands right under the last line, before whatever the screen has next
(the customer and payment on Sell, the payment, receipt and supplier on Buy stock, which keeps the supplier last as issue #1045
asks). With no lines it is not there: the search at the top is the start and stays where it is.

A tap opens the same item picker the search opens, full screen on a phone (ADR-135 and ADR-136: the whole list, filtered as you
type, Back at the top), and on a laptop the same picker as a card over the page, so the page never jumps back up. Choosing an
item adds it exactly as the search does (the same toast, the same flash, "already on the sale" for a repeat) and the page
scrolls to the new line with the cursor in its quantity box, ready to type; Back adds nothing and leaves the cursor on the
button. The scan box, the offline copy on Sell and the drafts kept on the phone work as before, since the lines are the screen's
own.

The screens: Sell (`qty-N`), Buy stock (the quantity for the branch in use, `q-N-<branch>`), Count stock (under Counted items;
the picked item heads Not counted yet with its count box focused, as from the search), Move stock (packs first for an item kept
in packs), Damaged or used items, New order, an order's Change the items, New quotation, Barcode labels (the number of labels),
Purchase order and Receive goods without an order. Sale edit and Returns have no item search, so no button.

On a laptop the card starts empty; the box at the top keeps what was typed in it, drawn still while the card is open, and has it
back afterwards. If a screen's picker were ever missing, the button scrolls to the search at the top instead of doing nothing.

On Buy stock each line says what every branch holds ("In stock now ...") a moment after the line is drawn. That hint is a block
two lines high from the first draw, empty until the stock arrives and when it cannot be read or has no rows, so the card never
changes height and Add an item stays where the thumb is going (it used to drop by about 58px with two branches, and a hint that
wrapped at 360px added 42px more). With no branch chosen at the top, the cursor goes to the first
quantity box the new line has.

Offline, or when that read fails, the hint says the quantity last saved on the phone, always with its time: "In stock 12 pieces,
as of 10:30 today · after this 17" (issue #1446). It is the newest of three: the items copy kept for selling, My stock's kept
reads, and this form's own last read. Entries still waiting on the phone are not counted, as on My stock. A shop whose stock was
never read on the phone has no hint, and the edit of a recorded delivery says no "after this" beside a saved quantity, which may be
older than that delivery. Tests: `buy-stock-quantity.dom.test.tsx`, `saved-stock.test.ts`, `delivery-worth.dom.test.tsx`.

Tests: `add-item-below.dom.test.tsx` (each screen: hidden with no lines, under the last line and below the search, opens the
same picker, adds the line and focuses its quantity box, Back; Count stock; an order's Change the items; hidden again once every
line is removed; offline Sell; a scan after an add; a Buy stock draft kept and restored; on Buy stock the line, the button, how it is paid and then the
supplier last; a laptop's card), `layout/add-item-below.layout.test.ts` (the real Sell and Buy stock with 20 lines at 360
and 412px: under the last line both as the 20th line lands and once still, never moving, before the payment, 48px, no sideways scroll, the 21st line in view with its quantity focused
and still in view with the keyboard up, Back leaves the page where it was; on Buy stock a failed stock read, no stock rows and a
wrapped hint keep every line the height it landed with).

## An item added offline, sold and bought offline (issue #1055, pilot shop owner, ADR-151, FR-RET-111, first slice)

- **Sell, offline:** under the item search on the phone's saved items, Not in the list? Add it here opens the same short form
  as online (Item code, Category, Description, Single unit, Buying price for someone who reads profit, Selling price), with an
  amber note at its top: "You are offline. The new item is kept on this phone and can be sold and bought at once. It is sent
  when the phone is back online, before the sales and deliveries that use it." No photo is offered offline, and no quantity:
  the item goes on the sale at once at its selling price; with no stock recorded yet, the server keeps the sale with the short
  stock clash of an offline sale. Save on this phone keeps the sale, which names the item's temporary id. A seller without
  `retail.catalogue.manage` reads "Not in the list? Ask the owner to add it." as online.
- **Buy stock, offline:** the same Add it here, with the quantity at this branch, keeps the item and puts it on the delivery;
  the item search (full screen on a phone) also finds every new item on the phone at once, under "New item" in place of a code.
- **Everywhere the phone searches its saved items** (Sell's saved list, Buy stock's list, the full screen picker), a new item on
  the phone shows first, until the next refresh after it is sent brings the real item and its code.
- **The sync sheet:** the new item is "New item, Test Soap"; a sale or delivery that uses it and waits says "Waits for the new
  item Test Soap to be sent first."; when the item was refused, the item shows the server's words with Fix, Send again and
  Discard, and what uses it says "Waits for the new item Test Soap, which was not recorded. Fix that item first; this is sent
  after it." Fix opens Description and Selling price in place with Send it again and Cancel; the item goes again under the same
  temporary id. Discard asks first and says "1 sale or entry uses this item: the server refuses it too." (or how many). Before it is sent
  (issue #1741) Fix opens the same with **Save**, and Discard is there while nothing on the phone uses the item.
- **Only Sell and Buy stock offer a new item** (review of #1056): their routes resolve a temporary id; Move stock, Count
  stock, orders, quotations, labels and the purchasing screens do not list one. Online, Sell and Buy stock list only a new item
  the server already has. A sale or delivery saved online that still names one not sent yet is kept on the phone and goes after
  it; a credit sale of one says "This sale has a new item that is not sent yet. Wait a moment for it to be sent, or choose cash,
  mobile money or bank." An administrator fixing an item refused for a name already in the list sees the tick "Add it
  anyway, it is a different item" under the price, or, where the business asks for reasons, "Or add it anyway: why it is a different item".
- **Said before anything is typed:** offline, Add it here on Count stock reads "Not in the list? You are offline, and adding a
  new item on this screen needs the internet. Connect, then add it here."; Quick add and Items show at the top "You are
  offline. Quick add needs the internet. To add an item now, use Not in the list? Add it here on Sell or Buy stock: it is kept
  on this phone." (Items: "Adding an item here needs the internet. ..."; Change this item: "Changing an item needs the
  internet. Your change is not kept on this phone.").
- **Next slices (issue #1055):** Quick add, Items, categories, beneficiaries, suppliers and customers in the shared add sheet,
  then stock counts, price changes and advances, on the same outbox and the same temporary ids.

## Payments, a price change and advances kept offline (issue #1055, pilot shop owner, ADR-152, FR-RET-112, second slice)

- **Record payment and Mark as paid on a credit sale (the sale page and Credit sales), offline:** the amber note at the top
  "You are offline. This payment is kept on this phone and sent when the phone is back online." above the same form; Save
  payment shows Saved on this phone ("Payment, sale RS-0001, UGX 1,000", Waiting to be sent) and Done. The Date received chosen
  in the form goes with the payment; under "when the buyer pays" it is the day it was taken, not the day it arrives. A sale
  opened from a saved list offline still offers no Record payment (ADR-133): with no network at all, take the payment on the
  buyer's account.
- **A customer's account, offline:** the account, what they owe and the payments taken show as last loaded; the same note sits
  above the form on Record payment (its own page since issue #1510); Save payment keeps it and shows Saved on this phone with Take another payment. Reverse on a payment
  taken keeps the reversal on the phone and says so in a toast ("Payment reversal, RC00000001, Test Buyer 01 saved on this
  phone. It is sent when the phone is back online."). Above the payments taken, offline: "You are offline. A reversal is kept on
  this phone and checked against this account when it is sent: if the payment was reversed or changed since, it is refused and
  shown in the bar."
- **Change price on Items, offline:** the Items list and its chips show as last loaded; Change price opens on the item as the
  phone has it, with the note "This price change is kept on this phone ..." and "The price history shows when the phone is back
  online." in place of the history. Saved on this phone, then Back to the items. An item not on the phone reads "You are offline
  and this item is not on this phone, so its price cannot be changed now. Change it when the phone is back online." before
  anything is typed.
- **A price changed since (409):** the entry in the sync sheet reads "Not recorded: The price of this item was changed after
  this change was made on the phone, so it was not saved. Tap Fix to see the price now and change it again." Fix opens Items on
  that item's price form with what was typed; the newer price stays until the person saves again. Such an entry offers no Send
  again (but while it may already be recorded, when that is its only button), and offline reads "Fix it when the phone is back online: the price is then read again."
- **A price change or delivery of the item still on the phone:** Change price says at the top, before anything is typed, "A
  price change or a delivery of this item is saved on this phone and not sent yet. Change the price again once it is sent (see
  the bar), so this change is made on the price it sets." and saves nothing. Repay counts repayments kept on the phone off what
  each advance still owes.
- **What waits is said where it matters (review of #1057):** a receipt whose reversal is saved on the phone shows "Reversal saved
  on this phone. It is sent when the phone is back online." in place of Reverse; payments kept for the buyer are said above the
  payment form ("UGX 1,000 of payments from this buyer is saved on this phone and not sent yet. What they owe above is as last
  loaded."); on a sale, a payment kept comes off what the form lets the person take ("UGX 1,000 paid on this sale is saved on
  this phone and not sent yet.").
- **On its way, sent and not read yet (issue #1551):** a form's own request on its way is not counted as kept, so nothing on the
  form changes while it saves, and an amount somebody typed is never changed by the app. Once a kept payment is sent it still
  comes off, with "UGX 1,000 that was saved on this phone is sent. What is owed is being loaded again.", until the figures are
  read again, which starts at once. A repayment of an advance says it too. A reversal that was sent
  says "The reversal is sent. The payments are being loaded again." A payment on a sale is dated today and goes to the shop of the
  sale; one on an account is dated today and taken in the shop in use. The person may choose another day, and on an account another shop.
- **Another entry under the same form (issue #1558):** "Not saved. This form already saved another entry on this phone: Payment,
  Test Buyer 01, UGX 800. Check it first. If this is one more, save it again." What was typed stays.
- **Advances, offline:** New advance and Repay show the note at the top and no Date (the day it is made is used, as on the other
  daily forms, and no earlier day left in a draft is sent unseen); the toast says the entry was saved on this phone, never
  "saved" as if the server had it; Repay lists the open advances the phone last loaded and says "Offline you repay an advance this phone last
  loaded. An advance saved on this phone is repaid once it is sent." Fix of a refused advance or repayment opens its form
  with the draft: since issue #1142 its own page (`/staff/retail/advances/new`, `/staff/retail/advances/repay`); an entry kept
  before that, still naming `?show=new` or `?show=repay`, is sent there too.
- **Count stock, offline:** at the top, before anything is counted, "You are offline. Your counts are kept on this phone as you
  type them. Review the difference and save the count when the phone is back online."
- **Next slice (issue #1055):** a whole count kept in the outbox and committed once online; Move stock and usage of a new item;
  New item here on Count stock; customers, suppliers and categories added offline; every remaining online-only screen (voids,
  approvals, users and roles, closing a day) says so before the person starts.

## Records added offline, Items and Quick add (issue #1055, pilot shop owner, ADR-153, FR-RET-113, last slice)

- **Buy stock, offline:** the Supplier field keeps "+ Add a supplier" at the foot of its list. The sheet "Add a supplier" takes the
  name; Add supplier keeps the supplier on the phone, closes the sheet and chooses it, with the toast "New supplier, Test Depot
  saved on this phone. It is sent when the phone is back online." The supplier stays in the list on this phone until it is sent.
  The delivery is saved on the phone as before and goes after the supplier. Edit of a saved delivery stays online only.
- **Expenses and Advances, offline:** "+ Add a beneficiary" (and the party on Advances) adds the name in the same sheet and
  chooses it; the toast says it is saved on this phone ("New beneficiary, Test Porter saved on this phone ..."). Switching a
  switched-off name back on (ADR-147) still needs the internet.
- **Category and Single unit on Add it here, Items and Quick add, offline:** "+ Add a category" and "+ Add your own" keep the new
  category or unit on the phone and choose it. A category added offline has no code start yet: the Item code line reads "made by
  the app once the new category is sent".
- **Items, Add an item, offline:** the amber note at the top before anything is typed: "You are offline. The new item is kept on
  this phone and can be sold and bought at once; it is sent when the phone is back online. Sizes and colours, packages and a
  photo need the internet: add them once it is sent." Add item keeps it and goes back to the list, the item at the top as
  "New item" until it is sent. With sizes, packages or a photo, Add item says "Sizes and colours, packages and a photo need
  the internet. Remove them to keep the item on this phone now, or save it when the phone is back online." and keeps nothing;
  a photo chosen before the network dropped is said not to be kept ("Add it on Items once the item is sent").
- **Quick add, offline:** the note at the top: "You are offline. The item and its stock are kept on this phone; the item can be
  sold and bought at once. They are sent when the phone is back online. Packages, a photo and paying from the till need the
  internet." Add shows Saved on this phone (Quick add, the item's name, Waiting to be sent) with Add another; the stock is
  dated the day it was added. With packages, a photo or "paid from the till", Add says "Packages, a photo and paying from the
  till need the internet. Remove them to keep the item on this phone now, or add it when the phone is back online." and keeps
  nothing; online, a Quick add with packages or paying is never kept on the phone, even if the network drops.
- **Sell, offline, Buyer (optional):** under "Or the buyer's name", once a name is typed, "Keep Test Buyer as a new customer"
  keeps the customer on the phone and chooses it in "Customer saved on this phone"; the line under it says it is saved on this
  phone.
- **The bar's list:** a delivery, expense, item or sale waiting for a new record says "Waits for the new supplier Test Depot to
  be sent first."; when that record was refused, "Waits for the new supplier Test Depot, which was not recorded. Fix that
  supplier first; this is sent after it." Fix on a refused record opens its Name in place ("Fix the new supplier") with Send it
  again and Cancel; Discard says how many entries use it.

## The whole count, new items moved and used, and a kept advance repaid, offline (issue #1055, pilot shop owner, ADR-154, FR-RET-114, final slice)

- **Count stock, offline:** the amber note at the top before anything is counted: "You are offline. Your counts are kept on this
  phone as you type them. Review the difference and save the count here: it is kept on this phone and saved when the phone is
  back online." Review the difference works the difference out on the phone; under the title one line says "System is what
  this phone last loaded. Save the count to keep it on this phone: it is saved when the phone is back online. If someone else
  sells or moves a counted item meanwhile, you are asked to check it first, so their sale is never undone." A big drop asks its
  tick as online. Save the count shows Saved on this phone (Stock count, N items, Waiting to be sent) with Start another count;
  the counts leave the device.
- **A count refused once sent:** the bar's list shows the server's words ("After this count was made on the phone, someone else
  recorded stock of Test Rice (2 out) at this branch, so the count may no longer match the shelf. It was not saved, so nothing
  recorded is undone. Tap Fix, count those items again, and save the count."; for the counter's own later sale: "your own sale
  of Test Rice (3 out) made after the count reached the server first") with Fix, Send again and Discard. A sale,
  delivery, move or usage of a counted item made after the count waits for it: "Waits for the stock count to be sent first."
  A refused count no longer holds back the sales after it (deliveries, moves and usage of its items still wait for its Fix).
  Fix opens Count stock with the counts back (merged into a count already in progress there), the items the refusal names
  back on the list empty, and so do the items this phone sold, bought, moved or used after the count, the server's words, and
  an amber line (a line brought back as counted keeps the time it was counted, so a count with one is reviewed on the phone
  and refused again if that item moved since, until it is counted again): "These are the counts that were not saved. The items named
  below are back on the list empty: count them again, then review the difference and save the count."
- **New item here on Count stock, offline:** "Not in the list? Add it here" is offered offline; the item is kept on the phone,
  joins the sheet at once (holding nothing yet) with its count, and the count is sent after the item.
- **Move stock and Damaged or used items, offline:** the item search lists a new item added on this phone ("New item"); its stock
  is not judged on the phone. The move or usage waits for the item and goes after it.
- **Repay, offline or online:** the Advance being repaid list adds an advance kept on this phone as "New advance on this phone,
  Test Owner, owes UGX 30,000", less the repayments kept for it. The line under the offline note: "Offline you repay an advance
  this phone last loaded, or one saved on this phone: that repayment is sent after the advance." The repayment says "Waits for
  the new advance to Test Owner to be sent first." A refused advance is fixed in New advance (Fix), and its repayment keeps
  waiting.
- **What stays online, offline:** the button that starts it is not shown; one line takes its place, as "Deleting a sale needs the
  internet. It is not kept on this phone. Connect, then do it here." (Delete this sale, Write off, Edit this sale, Undo this
  entry, Undo this move, Check what arrived, Take this back, Edit and Correct this purchase, Void this credit note, Void on cash
  book rows, "To void this delivery needs the internet ..." on purchasing). Approvals, Staff, Branch roles, Take goods back and
  Correct an item say it at the top in the amber note "You are offline. ... needs the internet. ..." and show none of their
  buttons offline (Approve, Reject, Cancel my request, Invite someone, Change roles and the other person actions, Transfer
  ownership, Save the right quantity, Move to this category).

## Back one step at a time (issue #1075, ADR-159, FR-UXN-17)

The owner (12 Dec 2026, with the AppSheet "View sales Data by cash" screen and its back arrow circled) found that
going back jumped straight to Home, and asked for one step at a time on all screens, pages and views. Now:

- **The arrow.** Top left of the staff bar on every screen but the person's Home (`/staff` office, `/staff/retail` phone),
  before the menu button: `BackArrow` in `frontend/src/app/back.tsx`, the arrow icon with "Back" for a screen reader, 48px.
  On a phone the bar takes two lines while the arrow shows, and the "Back to" crumb under it is not drawn.
- **One step.** The previous step of this session (`stepBack`); with none, one drill-down level up in place, then the
  breadcrumb parent (Retail for All sales, Catalogue for Categories). The phone's Back and swipe-back are the same step.
- **Levels in the address.** Sales, Credit sales, Savings, Expenses, the rest of the cash book, Purchases, Stock, Usage and
  Controls keep the open path in `?drill=` (`useDrillOpen`, `drill-ui.tsx`): a JSON list of `[level:key, label]`, All as
  `*`, `[]` for the top. Each level opened, crumb tapped, All and Start again is one history step; a changed Group by
  replaces the step. A remembered place or the cash book's newest-first start opens only on a first arrival. A key the level
  no longer has is cut back. On Sales the header arrow is the only Back; the other lists keep their Back under the title.
- **Views and records.** All sales' period (`days`), way of paying (`paid`), item (`product`), Cash or Profit (`view`), Group
  by amount (`amounts`), shop chip (`shop`) and typed buyer and item words (`buyer`, `item`, replacing the step); Insights'
  tab (`tab`), range (`range`), Group by (`grain`), product (`product`), officer (`officer`) and the rows behind a figure
  (`rows`); Orders' step (`step`) and source (`source`); Advances' tab (`tab`) and the advance opened (`advance`); Controls'
  sale (`sale`); Stock moves' move (`move`); the counts waiting for the owner (`review`); Items' and a category's form
  (`item`); Price lists' list (`list`). A same-screen write keeps only the parameters of the screens open now, so one left
  by a screen visited earlier is cleared. Fix on a refused entry (`?price=`, `?show=`) opens its form in place of that
  step, so one Back leaves the screen.
- **Overlays first.** Sheets, the menu drawer, the person menu, the tour card, the sync sheet, the sign-out question, the
  camera and the item picker close on Back first; a drawer link replaces the drawer's step. The tour card closes first on
  every screen it moves to.
- **Pictures.** 412px phone screenshots of the sales drill-down from the shop to an item's sale lines, fixture data, with the
  arrow: `docs/ui/back-arrow-1075/` (`frontend/scripts/back-arrow-screenshots.mjs`).

## Few days are the days themselves (issue #1837, ADR-168 as amended)

With at most 31 days chosen (Last 7 days, This month, Last 30 days) every list that opens by levels shows those days, newest first, with no year
and no month over them, also on the 1st of a month or of a year. One tap opens a day, Back returns to the days. Today or any one day opens on its
records. Longer days keep the levels below.

- `few-days.ts` is the whole rule, pure: `spanOf` (one day, few, long), `levelsFor` (what is drawn of an order) and `fitPath` (a place written for
  other days, read as these draw it). `ListChain` and `SalesChain` apply it; a page passes its whole order and its days and does nothing else.
- Drawn with one shop chosen: the cash lists and the Cash book, days; expenses, day then category; repayments, person then day; past purchases, day,
  supplier, category, item; past usage, day, category, item; all sales, day, salesperson, category, item. By salesperson or by item, the days
  come under each. With every shop shown the shop stays first.
- A day's row is "Wed 30 Dec" (`dayTitle`), one line at 360 beside any amount; its year is said only where the list is longer than a month
  and of several years. A level's search still finds "december 2026".
- On a phone the Cash book's All row over days says the closing cash and, on one line under it, "In UGX 1,250,000, out UGX 980,000", with
  one shop too, so five days stand on the first screen (issue #1406).
- The amounts of a list end on one line, whichever lines a row has (`checkEnds` in `layout/amount-checks.ts` holds it).

## Every report opens by year, month and day (issue #1139, ADR-168)

The owner (16 Dec 2026, with a screenshot of the Expenses report) asked that the Expenses report, Savings and every other
report show the same way as the sales: year, month, day, then the records of that day. Now:

- **The usual chains.** Savings, Banked cash records, Cash withdrawals, Advances, Expense records and the Expenses report: shop,
  year, month, day, the day opening straight onto its records; the shop is left out when one shop is chosen at the top. Each list
  opens on its newest month's days (a month with one day opens that day too). Past purchases: shop, year, month, day, supplier, category, item (size and
  colour last where offered). Past usage and damage: shop, year, month, day, category, item. Past purchases and Past usage open
  grouped at the first level with nothing opened (the shops, or that shop's years with one shop chosen at the top); a flat choice
  stored before is read once as grouped, a later choice stands. Each level is the bare list of issue #1060
  (the name, the count in small grey text, one amount), All first, Today and Yesterday at the day level, and the day ends on the
  same record cards as before. A purchases chain remembered as the old usual order moves to the new one; one the person changed in
  Group by is kept.
- **The period stays at the top.** The days button beside the title (ADR-230), "Last 30 days" to start with, governs
  the drill-down on every one of these lists and on the Expenses report. Only the years, months and days in the period show, and
  every count and amount is for the period. Advances has the button too; under All advances a line says what advances from other
  days still owe ("2 advances from other days still owe UGX 100,000.") with Show Still owing; under Still owing the picker gives
  way to "Every advance with a balance, whatever its day." While the older advances are being checked the line reads "Checking
  older advances…"; if the check fails, "Could not check older advances." with the same button.
- **The Expenses report.** Under the period, Show: "By year, month and day" (first) or "Totals". The first opens at the top (the
  shops, or the years with one shop chosen) and remembers where the person left it; Totals is the old By category, By item, By shop,
  By month summary. The choice is in the address (`?view=totals`), so Back from a record keeps it. The tour `page-expenses-report` is version 2.

## A report page is only a report; the owner groups the money lists (issue #1142, ADR-169)

The owner (16 Dec 2026, 11:46 EAT, and two screen recordings at 11:47: his old app's Expense records, and BMS where he scrolls past
the form) asked for full reports grouped by shop, year, category and month, and for the expense entry apart from the report. The
lead widened it the same day: no page cluttered, a report is a report. Now:

- **Group by on every money list.** Expense records, the Expenses report, Savings, Banked cash records and Cash withdrawals have
  the Group by of Past purchases, remembered per person and list. Expenses open **shop, year, month, category, day** (the old
  app's order, amending ADR-168), with the item on offer; the others open shop, year, month, day. Every level shows the count and
  the total, All first, the shop left out with one shop chosen. Group by can make the report shop, year, category, month.
- **Only the list.** Each of those pages and the Banking report starts with the period picker; under it come Group by and the
  drill-down (the Expenses report's Totals is one small button under the period; its label stays "Totals" and it shows
  pressed while the totals are open). Related pages (Expenses report,
  Expense lists, Banking report) are link rows under the list. The headings "Expense records", "Savings records" and the like are
  gone from above the picker (each list keeps them as its region's name for a screen reader).
- **The button that adds.** In the bar at the bottom, on a phone and a laptop (issue #1506, ADR-229; it was a round + before), it says
  its name and opens the form's own page: Add expense (`/staff/retail/expenses/new`), Add savings, Add banking, Add withdrawal
  (`.../new`). The page keeps room under its last row so the bar never covers it.
- **Advances (review of #1143; what it opens on was changed by issue #1513, ADR-237, last section).** The list alone: the period, then Show (All, Owing, Who owes and, since #1277, Repaid: one line on a 412px phone,
  said in full to a screen reader) as its one small control, then the advances, the line about older advances that still owe kept. No Cash book link above the period. New advance
  is the button at the bottom (`/staff/retail/advances/new`); Repay is on an advance's own page and opens Repay an advance
  (`/staff/retail/advances/repay?advance=<id>`, which starts fresh when the tab kept a draft for another advance); a person who
  may take repayments but has no cash book access, or pays out no advances, has "Repay an advance" as one link row under the
  list, and Cash book is a link row under the list too. Old `?tab=new`, `?tab=repay` and `?tab=outstanding` links go to New
  advance, Repay and Who owes. Each page is guarded exactly as its old tab was.
- **AppSheet parity gaps 6, 8 and 9 (issue #1277).** Show on Advances adds Repayments: every repayment of the period
  (`GET /retail/repayments`, dated by the day it was paid) grouped by the person who repaid, then year and month
  (`REPAYMENT_ORDER`), with the total repaid at every level and the voided ones counted apart; each row says the day, amount,
  how it was paid, the person and the advance number, and Open the advance opens that advance (its Void stays there). The
  owner's Banking, Withdrawals and Savings lists offer a Person level in Group by, right after the shop (`CASH_PERSON_LEVELS`,
  `cashLevelsFor`): the records grouped by who entered them (`by`, `by_name`), "Not recorded" when the server sent no one; the
  usual order is unchanged and nobody else is offered it, and a remembered order with the person reads as the usual order for
  anyone not the owner. On an opened sale each line says "Left after this sale: N", the shop's stock of the item just after
  that line (`left_after_qty`, the movement's balance after, sent only on the read of one sale to a reader of that shop's
  stock), in base units; nothing shows when the server sent no figure. Tests: `cash-person.test.ts`,
  `sale-left-after.dom.test.tsx`, `RetailRepaymentsListIT`, `RetailSaleLeftAfterIT`.
- **The form pages.** The form exactly as before, then the done screen whose main button is Done (back to the list), Record
  another ... the secondary one; the Saved on this phone screen of an entry kept offline has Done too. Fix of an entry kept
  before the move, still naming the old list address, opens the form's page. Feature search finds each page ("add expense",
  "record expense", "add banking", "add savings", "add withdrawal", "new advance"). Edit
  on an expense opens Add expense filled in (`?edit=<id>&branch=&day=`, titled Change an expense), Cancel or Save goes back.
- **Group by with one shop chosen** does not list the shop; the report reopens where it was left (the remembered place follows
  the levels drawn).
- **Tours.** `page-expenses` v5, `page-expenses-report` v4, `page-savings` v3, `page-banking` v2, `page-banking-report` v3,
  `page-withdrawals` v2, `page-advances` v3, and new `page-expense-add`, `page-savings-add`, `page-banking-add`,
  `page-withdrawal-add`, `page-advance-add`, `page-advance-repay` (v1).

## Prices to check after a cost goes up (issue #1145, ADR-171, FR-RET-122)

- **Buy stock's done screen** (Purchase saved) and the **goods received page** a saved delivery opens on show, under the summary,
  one tinted warning note when that delivery made any item too cheap (it put up the item's last price paid from a cost the
  selling price then still cleared, and the item now sells below its cost or minimum profit): the warning icon, "N items now sell below their cost or
  minimum profit." and one Check prices button (48px), nothing more. An item that was already too low, or that the delivery
  bought at no higher cost, is not counted, nor one repriced or made too low again by a later delivery since (a page reopened
  months later names only what is still that delivery's doing), and a voided delivery counts none. Only a person with both `retail.price.edit` and `retail.profit.read` gets it (the
  list shows costs), and only when the count is not zero.
- **Prices to check** (`/staff/retail/prices-to-check`) has no menu row and no Retail tile: it opens from that note
  (`?delivery=<id>`, kept to what the delivery made dearer), from a link row at the foot of Margins (shown only to a holder of
  both permissions) and from feature search, as a step of Margins ("Prices to check", "below cost", "loss", "new price"). The page is the list alone (ADR-169): no hint or figures above it. Each row is a whole row to tap that ticks or
  unticks the item, all ticked at first: the item's name, "Now UGX 5,500, below its cost. Cost UGX 6,000." ("at its cost"
  when the two are equal, "under the minimum profit" when it clears the cost but not the minimum), and the new price on the
  right in tabular figures. Under the list, one muted line "Each item's own price is checked. Pack prices are not checked
  yet." and, opened from a delivery, the link row "Show every item to check". One sticky primary button, "Update N prices",
  which says "Tick at least one item to change its price." when none is ticked. It sends each chosen item through the item's own
  price change with a key of its own; the done toast says "N prices updated". An item that changed meanwhile (409) is named in
  a red alert ("It changed while you were looking") and listed again with its new suggestion; any other refusal shows the
  server's own words after the item's name. Empty: "No prices to check. Every item sells above its cost and minimum profit."
  Tour `page-prices-to-check` (the list, then Update).

## Today first: Home, the Cash book, the Banking report and Close the day (issues #1511 and #1406, ADR-236, FR-UXN-38)

- **Home** (`home-today.tsx`). Sold today with the number of sales (You sold today for a seller who sees only their own, with Loading and Could not load in words), then Sell, Buy
  stock, Expense and Count, one tap each, then Needs your attention: customers late to pay, items low on stock, open orders and approvals
  waiting, each only when there is one, and Close the day as the last row. Then the line that Sell works offline and Open the shop. The
  other cards of ADR-076 stand under it on a phone and beside it from 1200px, then the assistant's cards and Lending. All of it is hidden while the
  shop has no item (ADR-180). A figure that could not load says so, and Needs your attention then says that not everything could be checked.
- **The first page.** The main address opens Home for everyone. The menu's foot has Start on Retail, or Start on Home once Retail is the
  choice of that device. The kept values are the old ones, so a choice made before still holds.
- **Cash book** (`cash-day.tsx`, `cash-summary.tsx`). Opens on today. One shop: Cash that should be in the shop, Why this amount?, Started
  the day with, Money in, Money out and Other changes, each with the lines that moved, then two folded rows, Banking and profit and Nothing
  today for N others. Several shops: their cash together, then the All row with in, out, other changes and expected, on a phone too, and a row for each shop. Nothing recorded yet today: what the last day left and
  which day that is, with Yesterday and Last 7 days. More than one day: the rows of ADR-168 with In, Out and In the shop at most. On a
  phone the days are short rows: the day with Not banked yet under it, the cash beside it, and a longer word over the whole width; the All
  row over the days of a month says its days and its cash, since the month's own row one step up has the rest. So five days stand on the
  first screen at 360 by 760. Below zero: "Below zero: something was entered wrongly." on the row, and on the day the way to the likely causes.
- **Why the cash looks wrong.** The amount stands on top. A day with no cause found says so in one line.
- **Banking report.** Still to bank first, with the shops counted and the selling shops with no record in the days, each shop at zero or more. Then one
  row for each day: To bank and banked, or Banked as expected, a shortfall in words, and at the end, on the shop's last day, Still to bank with the amount or All
  banked. An earlier day says Unbanked by then or All banked by then, since it may have been banked later; so does the figure when the
  days end before today. A row opens in place on its figures and records. A day with nothing banked shows no difference: it is only not banked yet.
- **Close the day** (`close-day.tsx`, the steps in `close-day-state.ts`). One shop, today. Left to do today with the number, then To do, If
  you want, Done and Before you lock up (count the cash, expenses, the evening report). The button at the bottom is the next step, Add
  savings and then Add banking, and Done on the form comes back. Reached from Home, Money, search and the Cash book; the side menu keeps its rows.
- **When it says Nothing.** `justRead` in `close-day-state.ts`: every read answered, idle, no failed try, no copy kept on the phone, read
  less than 5 minutes ago and today. Else it says Checking, or Not sure offline and after a failed read. The page asks again each time
  it opens and every 4 minutes. Without the right to the savings or the banking it says Nothing for you; what was not checked is named.
- **Earlier days.** Cash up to a day is not all banked, with the amount, opens Add banking with that amount filled in and its day named (`?earlier=`; the form reads the amount from the cash book again; the day in the Cash book for a person who may
  not add one) and is the button at the bottom when it is all that is left: the cash book's own running
  total on the last day before today, less what today's banking took off it. Closing late? See yesterday is always there. Not banked for
  days (`unbanked_growing`) is this row, never The cash looks wrong.
- **Entries not sent.** The person's own, with how many did not go through, and other people's apart. Both open the bar's own waiting list
  (`openWaiting` in `sync-status.tsx`) and say that every shop's entries are counted.
- **Shared part.** `SyncStatus` opens its sheet on `openWaiting()`. `FoldedRow` takes an optional `meta`, one muted line over the whole width of the row, under its name and what is set.
- **Tours.** `page-staff-home` v9, `page-cash-summary` v6, `page-banking-report` v6, new `page-close-day` v1. The article and the video
  script Close the day start from the new page.

## The cash lists and the suppliers as rows (issue #1513, ADR-237, FR-RET-146)

- **One part, `CashRecords`** (`cash-records.tsx`), draws Banking, Expenses, Shop savings, Cash withdrawals, All advances, Still owing and
  Repayments: the total (`KeyFigure`, with the count, the days, and the voided and imported ones counted apart), the newest day as its
  records (the first ten, then "See all"), a row for each earlier day, and a day with one record as that record (the newest day too, so the list then has one card). A day's row says the day
  and what it was; who it was for and who entered it are in the record. Beside them on a laptop,
  under them on a phone: what the days are made of (the category of an expense, the shop when every shop is shown).
- **In the address:** `?record=` the record open, `?on=` the day open, `?by=levels` the levels, so Back closes one step at a time and the
  list comes back where it was left, after an advance too. A record that is gone from the days is closed.
- **The shop over a total** is the one that was read. A link (`?day=`, `?branch=`, from Add savings) keeps its shop until another is
  chosen at the top, and its day until other days are chosen. With every shop shown it says All shops, also when one shop alone has records.
- **An edited expense** opens as it was saved: saving voids the old one, so Back never lands on it. Cancel goes back to the old one.
- **Group by** has Day by day first (Largest first on Still owing). A person's own order of levels is kept, and so is the last choice.
  A person who saved an order and never chose the view opens on the levels, on every day (issue #1614); Day by day chosen is kept.
  A business that opens its reports by the levels comes before both (issue #1861, below).
- **Where each control went.** Void on Banking, Shop savings and Cash withdrawals: the row "Void this ..." at the end of the opened record.
  Edit and Delete on an expense: the rows "Edit this expense" and "Delete this expense" there. Open on an advance: the row itself. Repay:
  the bar of the opened advance. Void on an advance and on a repayment: rows at the end of the advance. The receipt photo: in the opened expense.
- **Advances:** Show is Who owes (first), Still owing, All advances, Repayments (`?tab=`). A person opens (`?who=`) with Call, Text and
  WhatsApp and their open advances. The groups of Still owing add up what is owed. A voided advance says what was advanced, and that nothing is owed.
  Who owes says how many people or companies in the line over the amount, and on a phone the search of Suppliers is one row with its words
  inside the box, so 7 rows stand on the first screen of 412 by 915 and 4 on 360 by 760.
- **Shop savings of sales staff:** Saved so far, then a row for each month, which opens on who saved and the days.
- **Expenses report, Totals:** the total of the days, then a row for each category, item, shop or month. Its days are remembered.
- **Suppliers:** a row with the type and the last delivery; the phone and the ways to reach them are on the supplier's page, which opens on
  what they are owed (when the person may see it), with Pay this supplier in the bar, and Edit and Switch off as rows at its end.
- **What I owe suppliers:** the total, then a row for each supplier, the most owed first, with what is late in words. It opens (`?who=`) on
  what is owed and how late it is, Statement, Phone and details, and Pay in the bar. With purchasing on, a laptop keeps the table. Pay a
  supplier is the main button; Supplier payments and Supplier invoices are link rows under the list.
- **Tours.** `page-banking` v7, `page-expenses` v10, `page-savings` v8, `page-withdrawals` v7, `page-advances` v9, `page-suppliers` v4,
  `page-supplier` v2, `page-supplier-payables` v3.

## Record payment where the customer is (issue #1510, ADR-232, FR-RET-145)

- **The button.** Record payment is on a customer who owes: their card in Customers who owe (on a phone, in the sheet their row opens),
  first under an opened buyer in Collect credit, under the amount of a customer opened in Credit sales, and under what is owed on their
  account. It shows only to a person who may record a payment and read sales. A buyer who is only a name typed in with a sale has no
  page: the payment is taken on the sale. `RecordPaymentLink`.
- **The page** (`customer-payment.tsx`, title Record payment, crumb under Credit sales): "Test Buyer 01 owes", the shops counted, the
  amount. Delivery fees are in the amount and on a line of their own, with a row to each order, where they are paid. A person who sees only
  their own sales elsewhere reads "Sales other people made count too".
- **What cannot be paid here** is said under the amount: "UGX 300 is on sales brought in from the old records. Ask your accountant to
  record a payment on those." and "UGX 1,000 is on sales of a shop where you may not take payments."
- **With customer accounts on:** Up to how much, Branch that received the money, Amount received, How is it paid?, Date received, Choose
  which sales it pays. The sales it pays show before it is saved, with the shop of each where the customer owes in more than one.
- **Without customer accounts:** Which sale is it for?, the open sales as rows, the oldest first; one tap opens the form of that sale with
  the whole balance typed in. A lone sale is open at once. After a payment the rows show again while something is left.
- **The button in the bar** says Save payment and the amount. After it a toast says what was saved, and the person is back on the page they
  came from (Credit sales when the page was opened by a link).
- **Offline** the payment is kept on the phone (Saved on this phone, Done), said under the amount, and taken off what may be paid next.
  Without customer accounts the open sales must have been loaded on this phone before, else the page says nothing is saved.
- **Just paid, sent, or changed in between:** a sale just paid shows what the server says is left while the sales are read again. A
  payment sent from the phone still comes off until then, under "What is owed is being loaded again." When the server paid other sales
  than the ones shown, the page stays, says "The payment is saved, on other sales than shown", lists them, and has Done in the bar.
- **Back and focus.** A sale tapped is a step of its own (`?sale=`): Back on a phone returns to the list. The focus goes to the line that
  names the sale, and back to the list.
- **Nothing payable.** Record payment is not on the account or on the customer in Credit sales when all that is owed is imported or in
  shops where the person may take no payments. Customers who owe and Collect credit only read totals, so there the button stays, and the
  page says "None of it can be paid here." with the reason.
- **One tab.** Credit sales, Record payment, Customers who owe, Credit control, Collect credit, Customer accounts, one account and Customer
  ageing all light Money on a phone. In the side menu a page with a row of its own keeps it; one without lights Credit sales.
- **Totals.** Customers who owe and Customer accounts say the shops after each amount ("Owes UGX 1,000, all shops."); a customer opened in
  Credit sales says the shop chosen at the top.
- Tour `page-customer-payment`. Pages `page-account`, `page-buyers`, `page-credit-sales` and `page-credit-collector` say Record payment.

## Set-up, messages, notifications and the pages before sign in (issue #1515, ADR-238)

- **Business set-up.** Rows: Business name, Logo, Theme colour and Receipt footer say what is set and open in place; then the short link, Your staff
  (the switches), Shop locations and the plan; then Dates (Go-live date for a lender, End of the financial year); then Your data. The other pages
  are rows in four groups. Undo and Save stand at the bottom only while something is typed; a switch, the logo and a date save at once.
- **Text messages.** Settings: the switch with its notice as before, the sender name, then Sending hours and Limits as rows. Wording: one row for each
  message, in groups, saying Usual words, Your own words or Not saved yet; a preview is asked only after typing. A shop is shown no message
  about loans, savings or investments. No texts to: each number is a row with Allow again; Add a number and Paste a list are rows under it.
- **Notifications.** First the switch of this device, then Your devices, Install the app and Appearance.
- **Before sign in.** Rule 71. Sign in, forgot, reset, invitation and find sign-in keep their steps and rules; their links are rows of 48px.
- **Tours.** `page-notifications` v4, `page-setup` v3, `page-sms-settings` v2, `page-sms-wording` v2 and `page-sms-opt-outs` v2.
- Tests: `setup.dom.test.tsx`, `sms.dom.test.tsx`, `state.test.ts`, `notifications.dom.test.tsx`, `app/public-pages.dom.test.tsx`,
  `layout/settings-pages.layout.test.ts`, `layout/public-pages.layout.test.ts`.

## All sales, All items (issue #1616)

A shop owner asked for an **All** choice on the sales report: every item sold in the period at once, instead of item lines sale by sale.
ADR-242, FR-RET-149.

- **Where.** Group by on All sales: Day by day, then **All items**, then By shop, By year and the rest, with More choices last. On a laptop it
  is the same button. The button then reads Group by: All items.
- **What it shows.** The big amount and the number of sales of Day by day for the same days and filters (the Paid by total), Sales or
  Profit beside it, Export, then one row per item, the item that took most first: its name; a muted line with the quantity sold ("12 sold")
  and the other figure ("profit UGX 3,000", or "for UGX 30,000" in Profit); the amount or the profit on the right in tabular figures. 50 rows,
  then Show more items. With All shops at the top, Which shop beside the list narrows it to one shop, as on Day by day.
- **Filters.** The days button, Paid by, the buyer and, new for the whole page, **Salesperson** (for whoever may see every seller's
  figures; Anyone, then who sold in these days; anyone else ignores one in a link). The item search is not there: every item is a row, and
  an item chosen on Day by day comes back on Day by day (review of #1617). The line under the head says what is on: "Showing: Test Shop One, Sold by Test
  Seller Two". Group by amount does not apply to items and is not offered there.
- **Kept.** In the address (`by=items`, `seller`) only. The next visit opens as before: the person's own order of levels, or Day by day
  (ADR-228 as amended, issue #1614).
- **Offline.** The saved copy, under the saved line; a phone that never opened it says so.
- **Export** at the item level: the item, its sales, the quantity sold, the amount and the profit; the Total counts each sale once.
- Tests: `sales-items.dom.test.tsx`, `sales-items-state.test.ts`, `offline-reports.dom.test.tsx`; the server's sums in `RetailSalesAllItemsIT`
  and the export in `ScreenExportsAllItemsIT`.

## Retail and wholesale apart (issue #1817, ADR-255, FR-RET-156)

- **All sales** has a card "Sold as" with one row for Retail and one for each price list used in the days on screen: the sales and the profit in the muted line, the
  amount on the right (the other way round in the Profit view). On a phone it stands between the total and the list; on a wide screen it is the first of the facts at the side.
  A row opens All items narrowed to what was sold that way (`by=items&sold=`), one step, so Back returns; the line "All > Wholesale" takes the filter off, and the big
  amount says "Wholesale, sold this week".
- **Sales analysis** has a part "Sold as" right under the totals, each row opening in place to its items, at most as many as Rows to show.
- **Both kinds in one sale** (issue #1821): only where the numbers of sales of the rows come to more than the total, one muted line under the rows, on all three
  pages: "A sale with both kinds counts in both rows."
- **The small word.** A sale with goods sold at a list says its name in the muted line, "Wholesale", or "part Wholesale" when other goods in it went at the
  shop's own price. Retail is never marked. The lines of an opened sale say "Price list Wholesale" as before.
- **Evening report.** "Wholesale sales" is a row under the total, and one line in the message; the picture and the PDF are as they were.
- Nothing of it is drawn when nothing was sold at a list, and Group by does not offer it. With an item chosen in Filters there is no "Sold as" card on the days, and no table of
  it in the file: the total is of whole sales there. In the All sales file "Sold as" is the last column.
- Code: `sold-as.tsx`, `soldAsWord` in `sale-row.tsx`, `SoldAsRows` in `sales-analysis.tsx`. Tests: `sold-as.test.ts`, `sales-items.dom.test.tsx`, `analytics.test.tsx`,
  `evening-report.dom.test.tsx`, `layout/sold-as.layout.test.ts`; the sums in `RetailSoldAsIT`.

## A day of another year (issue #1832)

- **On the rows that name a day** (`dayName`: banking, savings, withdrawals, advances and their repayments, All sales day by day) a day of this
  year is "Tuesday 22 Dec", as before. A day of another year has its year and the short weekday: "Wed 30 Dec 2026", so the name stays on one line at
  360px and the row at 72px. Today and Yesterday have no year, also on 1 January: "Yesterday, 31 Dec".
- **Who owes** on Advances says since when under the amount ("since 3 Dec", "since 3 Dec 2026"), and how many advances under the name.
- **Levels that open by themselves** are written to the address together, and the list does not read them back while it writes. It did, and a list whose
  rows came while a sheet was open stood one level above its address: the month instead of its days (`cash-summary-drill.dom.test.tsx`).
- Tests: `sales-days.dom.test.tsx`, `layout/cash-lists.layout.test.ts` (rows with days of last year), `layout/compact-header.layout.test.ts` (the 1st of a month).

## My requests (issue #1850, ADR-015)

- **Who**: somebody who may send a thing for approval (`asks_approval` of `/me`) and may not open Approvals has **My requests** under Today in the
  menu, on More on a phone, and in the search. Whoever opens Approvals finds their own there, as before, and has no second entry. An older notice
  that leads to Approvals goes on to My requests at the same request. A first request sent while `/me` still said no (a rule switched on during the
  visit) reads `/me` again, so the entry comes at once and not at the next start; the What's new line and the tour follow the same rule (issue #1877).
- **What**: Waiting for approval, each request with what was asked, its amount, when it was sent and **Cancel my request**; under it the requests that
  were closed, with the reason. Nothing to approve or refuse. "Nothing waiting." shows only once both lists are read (issue #1877). A cancel, an
  approval or a refusal reads everything again, so a sale or an expense open before no longer says it waits. Cancelled at the moment it was approved, the row says "This request was approved before
  you cancelled it, so it was not cancelled." and the button goes. An answer that got lost is read back from the list. Offline the button is left out
  and the note at the top says why.
- **The sentence after sending** ("See it, or cancel it, on My requests") leads to that request, for a sale, an expense, a quantity and a purchase
  order.
- **The record says that it waits**: a sale at its top, to everybody who may read it, for deleting it, a return and writing off its debt, and it is not
  offered to be deleted a second time, nor Return goods or Write off while a return or a write off of it waits (issue #1877); Expenses above the list, the person's own expenses of the shop in use, since an expense is in no record before
  it is approved.

## Today on a phone with the wrong date (issue #1842, ADR-257)

- **Today** is the business's day by the server's time, which each answer of the server tells. Only while that is not known does the phone's date count.
  A payment taken on a phone that is a day behind or ahead is saved on the day its form shows, and a form that is open when the time is heard is drawn again.
- **Offline with a wrong clock**, the note at the top of the form, and of Sell, ends with "The date or time on this phone is wrong. Set it right in the settings of the phone before you save."
  It shows only when it is certain: more than 2 minutes behind the server (now, or when it was last heard), or more than an hour ahead of it. It goes when the clock is put right.
- An entry that already waits on the phone keeps its time and its day.
- **A date nobody touched is the day the form was opened on**, by the server's time, also when that is heard after the form was opened. Left open past midnight the form shows "Yesterday" and is saved on that day. A day picked in
  the date box stays (`useDayDraft`, never `businessToday()` in the draft of a form). An advance or an invoice chosen after midnight does not move it either.
- **The lending forms, a new order and a quotation** follow the same rule (issue #1846): `useDayDraft` with `daily` (a lending draft opened again on a later day starts on today and says so), `from` (a quotation ends 30 days
  after the day it was opened on) and `none` (an order may go without a delivery day).
- **Fix of an entry that was refused for its time** opens on today when nobody chose the day. On a phone that was only minutes behind (the entry was made on the day the phone was last online, less than an hour before that by its own clock) it keeps the day it was made, with the same line to check the date. An entry or a draft left by an older version of the app does not say who chose: one that was today on the phone as it was kept nobody chose,
  and any other keeps its day and says "It will be dated 24 Dec. Check the date before you save it."
- **Save after the phone slept** waits up to 4 seconds for the server's time, with the button busy, and then saves without a second tap (`useOnTime`). When the answer changed the amount filled in, or the form
  asks for more, nothing is sent and the form says why in its error box: "It is another day now. Check the amount, then tap Save again.", "It is another day now. Check the form, then tap Save again.", or, on the same day, "The
  amount is another one now. Check it, then tap Save again." and "Not saved yet. Check the form, then tap Save again." Left meanwhile, the page saves when the answer is there; for another day than it showed it does not, and a
  notice says "The expense for Transport, Fuel was not saved. It is another day now. Open the form again and tap Save."
- A period that a report was opened with stays until it is chosen again.
- In code: `businessToday()` and `useBusinessToday()` for the day, `businessNow()` for the time of a new entry, never `new Date()`. `phoneClockWrong()` for the words.
- Tests: `offline/wrong-phone-date.dom.test.tsx` (a sale, an account, an advance; a day behind, a day ahead and right; online and offline), `offline/untouched-day.dom.test.tsx` (every dated form, opened before the server is heard, after a sleep and over midnight).

## Reports that open by shop, year, month and day (issue #1861, ADR-259)

- **No setting any more (issue #1873).** The day view is as it was. One button with words, in the pick-menu look without the arrow: **By shop** (**By year** with one shop) on the days, **By day** on the steps, the last tap kept per report on the phone. On All sales it takes the place of "Day by day" and its list (beside the amount on a phone, beside the days on a laptop, where the icon stood on the steps); on the other reports it stands with their tools beside the days, Past purchases and Past usage included (review of #1880). Its words name the step the tap really opens on (the order in the address, else the usual one), never an order a phone saved; its accessible name starts with its words and says what it does ("By shop: see totals by shop, year and month"). The order of the steps and All items are under Filter on All sales and Credit sales. On the steps of the money lists there is no icon to change the grouping (it stays on their day view); an address that names another order still opens in it. On Past purchases and Past usage By shop and By day are not in the Show sheets; on their steps the Show icon stays for which purchases, the item search and the flat list, which have no other place there. The Expenses report keeps its own levels and Group by. On the money lists By shop stands on the days also when they hold no record, for the steps count every shop and every day. On a phone it and the days beside it take 8px at their sides, so the title, the days, By shop and Export stay on one row, as with the icon.
- **Which reports:** All sales, Credit sales, Past purchases, Past usage and damage, and the Cash book (the last 12 months; a row shows the
  last closing, each shop's own added together, or Not counted). Issue #1868: the seven cash lists too (Expenses, the Expenses report,
  Shop savings, Banking, Cash withdrawals, Advances on All advances, Repayments), each step added up on the server
  (`GET /retail/reports/cash/steps`, `cash-steps.tsx`) and the records read only at the last step, narrowed by the path. Expenses go
  shop, year, month, category, day; Repayments shop, year, month, person, day; the rest shop, year, month, day. Still owing keeps its own view.
- **The screen of a level** is the way back, the level's name with what it covers, All, and the rows, each a name and one amount. Counts are in the records.
- **Beside the title:** By day with words; behind the small buttons Filter (Sales or Profit too), Export, and on a long level the search. No days button while every day is shown.
- **For the visit, in the address:** `by`, `show`, `order`, `days`, and `as=flat` for the flat list. Nothing is kept on the phone. An address with no view is the levels; the menu's link to the open report starts it at its first level.
- **Back undoes one change** (issue #1868): Day by day, another order, the flat list and other days are each a step, chosen in a sheet in place of the sheet's own step. An address with no `days` is the days the report opened on (every day on the steps), never the last ones taken. A record at the last step names its shop when the records there are of more than one.
- **A line of a Cash book day** (issue #1870, both kinds of business) opens its list with `?day=` and `?branch=` (`onTheDay` in `cash-day.tsx`, `useLinkedShop` in `cash-ui.tsx`), day by day: Banked the banking records (the Banking report for a person who may not record the banking; it reads `day` with `useWindow` and the shop with `useLinkedShop`, and a choice of days takes `day` out of the address), Advances paid out `tab=all`, repayments `tab=repayments&paid=cash`, Expenses `paid=cash` (`useCashOnly` in `cash-records.tsx`: the server's `cash_only`, a note at the top "Showing only the expenses paid from the cash drawer." or "Showing only the repayments paid in cash." with Show every expense or Show every repayment, in the look of Stock's one-item note; the list's Export sends `cash_only=true` so the file holds what is on screen; the Expenses report's Totals view is not narrowed and says "The totals count every expense, whatever it was paid from."; Show on Advances forgets `day`, `branch` and `paid`), Cash sales and payments All sales with `paid=cash` (cash sales only: the payments on credit sales and the delivery fees have no filter there, so with Cash chosen the list says under it "Payments on credit sales and delivery fees taken in cash are not in this list, so it can differ from the Cash book.", issue #1877). The Cash book keeps its days in the address, so Back finds the day.
- **Until the choice is known** the report shows Loading, never the days first.
- In code: `reports-open.ts` (`useOpensOnSteps`, `keepSteps`, `useVisitOrder`, `useVisitView`), `reportPage` around the page of each report, and `plain` on a list's view.

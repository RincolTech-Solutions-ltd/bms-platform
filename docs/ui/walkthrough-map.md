# Walkthrough map: every job, its help article, its video and its test

This is the job map of the walkthrough suite. Each row is one job a person does in the app, in plain words. For each job
there should be three things: a help article (`frontend/src/help/articles/<id>.md`), a how-to video script
(`frontend/src/help/videos/<id>.video.mjs`) with the same id, and a test. The video script is the test: it runs end to end
against the mock on every pull request, and against staging every night once the script names its staging tenant
(`staging`); until then it says why in `stagingSkip`. In slice 1 two scripts run nightly on staging: `record-a-sale`
(demoshop) and `add-an-item-with-sizes` (retaildemo). The thirteen wholesale scripts of slice 2 run on the mock only until
`tradedemo` holds the wholesaler seed and its walkthrough login is added (their `stagingSkip` says so), and the 34 lending scripts
of slice 3 likewise until `lendingdemo` holds the lending-group seed and its login is added. When a screen changes so that a job no longer
works the way the video shows, the test fails, so the video and the article are fixed in the same pull request.

Parent issue: Walkthrough suite (#1197). This map is part of slice 1 (#1198); slice 2 (#1213) filled the wholesale rows, and the
ten wholesale jobs it left are #1214; slice 3 (#1197) filled the lending rows, and the four lending jobs it left are #1293. The decision is in ADR-185.

The suite is built in four slices:

1. This job map, the end to end mode of the video scripts, and the clothes and bedding shop (sizes and colours).
2. Wholesale and trade.
3. Lending.
4. The rest of retail, and the jobs everyone does (sign-in, users, branches, settings).

Every job here comes from a screen that exists in `frontend/src/app/router.tsx`. Small screens that belong to one job (a
list, its form and its record) are one row.

## How priority is set

| Priority | Meaning |
| --- | --- |
| P1 | Daily. A shop owner, a seller or a loan officer does it most days. |
| P2 | Weekly. |
| P3 | Monthly, or once when the business or a person is set up. |
| P4 | Rare. |

In each table the daily jobs come first, then the weekly, monthly and rare ones. Inside a priority the most common job
comes first.

## Seeds and staging tenants

A seed is the made-up business a video starts from. The mock seeds live in `src/api/retail-mock-demo-shop.ts`, `src/api/retail-mock-clothes-shop.ts`,
`src/api/retail-mock-wholesaler.ts` and, for lending, `src/help/videos/lending-book.mjs`. Each video
script names its seed (`seed`, default `demo-shop`). The nightly staging run uses the staging tenant of the same kind.

| Seed | What it is | Staging tenant |
| --- | --- | --- |
| demo-shop | A running shop with a store, items, suppliers and the day's sales | demoshop (a copy of the demo-shop seed, reset every night) |
| new-shop | The demo shop on its first day, with no item yet | retaildemo |
| unnamed-shop | A retail business whose one branch is still called Head Office | retaildemo |
| clothes-shop | A clothes and bedding shop with items in sizes and colours | retaildemo |
| wholesaler | A distributor of drinks, food and soap selling by the carton and the piece: Retail and Wholesale price lists, customer groups on them, credit customers with limits, terms and sales of different ages, suppliers and a forwarder, and orders sent, received and billed. Its trade part is made through the mock's own API when the mock starts | tradedemo (once it holds this seed) |
| lending-group | Hillside Savings Group, a savings and loans group with two branches, Hillside and Lakeside: twelve members (traders, a boda boda rider, a teacher, farmers), three loan products (Business, Boda boda, School fees), loans in every state (a draft, sent, appraised, approved, paid on time, in arrears, more than 30 days late, closed, written off), two earlier seasons of loans paid in full and closed for most members (so a member's search finds their past loans too, and How my lending is doing has an income by month worked out from them), collateral, savings and investment products and accounts. The owner's session is `lendingGroupMe` in the retail mock; every lending screen is answered in the browser by the seed's in-memory lending server (`src/help/videos/lending-book.mjs` and its `lending-<area>.mjs` files), a fresh copy for each script | lendingdemo (once it holds this seed and its login is added) |
| none (signed out) | Pages before sign-in: sign up, sign in, invitations | any tenant's sign-in page |

## Retail shops

| Job | Role | Priority | Help article | Video script | Seed | Slice |
| --- | --- | --- | --- | --- | --- | --- |
| Record a sale (cash, mobile money, on credit) | Seller | P1 | record-a-sale | record-a-sale | demo-shop | done |
| Sell an item in a size and colour | Seller | P1 | sell-a-size-and-colour | sell-a-size-and-colour | clothes-shop | done |
| Close the day: what is left to do, savings, banking and the cash to count | Seller, Owner | P1 | close-the-day | close-the-day | demo-shop | done |
| Record stock I bought | Owner, Storekeeper | P1 | buy-stock | buy-stock | demo-shop | done |
| Add an item and its stock quickly | Owner | P1 | add-an-item-quickly | add-an-item-quickly | new-shop | done |
| Record an expense paid from the till | Seller, Owner | P1 | missing | missing | demo-shop | 4 |
| Take a payment from a customer who bought on credit | Seller | P1 | missing | missing | demo-shop | 4 |
| Move stock from a store to a shop | Storekeeper | P1 | move-stock-store-to-shop | move-stock-store-to-shop | demo-shop | done |
| See how much of an item each shop and store holds | Owner, Seller | P1 | missing | missing | demo-shop | 4 |
| Get the evening report on WhatsApp | Owner | P1 | get-the-evening-report | missing | demo-shop | 4 |
| See today's profit | Owner | P1 | missing | missing | demo-shop | 4 |
| Find a past sale and open its receipt | Owner, Seller | P1 | missing | missing | demo-shop | 4 |
| Buy stock in sizes and colours | Owner, Storekeeper | P2 | buy-stock-in-sizes | buy-stock-in-sizes | clothes-shop | done |
| See what sizes are running out | Owner | P2 | sizes-running-out | sizes-running-out | clothes-shop | done |
| Count stock | Storekeeper, Owner | P2 | count-stock | count-stock | demo-shop | done |
| Count stock by size | Storekeeper, Owner | P2 | count-stock-by-size | count-stock-by-size | clothes-shop | done |
| Add an item in a category, with its code | Owner | P2 | add-an-item | add-an-item | demo-shop | done |
| Add an item with sizes and colours | Owner | P2 | add-an-item-with-sizes | add-an-item-with-sizes | clothes-shop | done |
| Record stock used in the shop or damaged | Storekeeper, Seller | P2 | missing | missing | demo-shop | 4 |
| Fix a purchase entered wrongly | Owner | P2 | fix-a-purchase | missing | demo-shop | 4 |
| Change a sale entered wrongly | Owner | P2 | missing | missing | demo-shop | 4 |
| Find out why a day's cash looks wrong | Owner | P2 | missing | missing | demo-shop | 4 |
| Check mobile money payments against the sales | Owner | P2 | missing | missing | demo-shop | 4 |
| Check that an item's stock tallies, movement by movement | Owner | P2 | missing | missing | demo-shop | 4 |
| Check prices after stock came in dearer | Owner | P2 | missing | missing | demo-shop | 4 |
| See what to buy and what sells slowly (stock health) | Owner | P2 | missing | missing | demo-shop | 4 |
| See who owes and chase them (credit control) | Owner | P2 | missing | missing | demo-shop | 4 |
| See what I owe suppliers and pay a supplier | Owner | P2 | missing | missing | demo-shop | 4 |
| Record cash taken from the bank into the till | Owner | P2 | missing | missing | demo-shop | 4 |
| Look at what deserves a second look (controls) | Owner | P2 | missing | missing | demo-shop | 4 |
| Get the shop ready to sell on the first day | Owner | P3 | getting-your-shop-ready | getting-your-shop-ready | new-shop | done |
| Name my shop | Owner | P3 | name-your-shop | name-your-shop | unnamed-shop | done |
| Set up the shop quickly from a kind of shop | Owner | P3 | set-up-your-shop | missing | new-shop | 4 |
| Add many items at once from a list | Owner | P3 | add-many-items | missing | new-shop | 4 |
| Add a category | Owner | P3 | add-a-category | missing | demo-shop | 4 |
| Add a unit | Owner | P3 | add-a-unit | missing | demo-shop | 4 |
| Sell or buy in cartons | Owner | P3 | sell-or-buy-in-cartons | sell-or-buy-in-cartons | demo-shop | done |
| Sell a box and pieces at different prices | Owner | P3 | sell-packs-at-their-own-price | sell-packs-at-their-own-price | demo-shop | done |
| Add a photo to an item | Owner | P3 | add-a-photo | missing | demo-shop | 4 |
| Add a supplier and see their deliveries | Owner | P3 | missing | missing | demo-shop | 4 |
| Read a supplier's statement | Owner | P3 | missing | missing | demo-shop | 4 |
| Print barcode labels | Owner | P3 | missing | missing | demo-shop | 4 |
| See sales by day, shop, item and seller (sales analysis) | Owner | P3 | missing | missing | demo-shop | 4 |
| See profit and margin by item | Owner | P3 | missing | missing | demo-shop | 4 |
| See what the stock is worth | Owner | P3 | missing | missing | demo-shop | 4 |
| See the quantity, buying price and selling price of every item | Owner, Seller | P2 | see-prices-and-stock | missing | demo-shop | text first (#1384) |
| See the business evaluation (how much is my stock worth) | Owner | P2 | how-much-is-my-stock-worth | how-much-is-my-stock-worth | demo-shop | done (#1254) |
| See my profit by year, month and day (gross and net) | Owner | P2 | see-my-profit-by-year-month-and-day | see-my-profit-by-year-month-and-day | demo-shop | done (#1255) |
| Read the expenses report | Owner | P3 | missing | missing | demo-shop | 4 |
| Read the banking report | Owner | P3 | missing | missing | demo-shop | 4 |
| Record an advance to the owner and its repayment | Owner | P3 | missing | missing | demo-shop | 4 |
| Make a branch a store or a shop | Owner | P4 | store-or-shop | missing | demo-shop | 4 |
| Find out why a sale cannot be made at a branch | Seller | P4 | why-no-sale-at-a-store | missing | demo-shop | 4 |
| Answer "Is that right?" under a number | Seller, Storekeeper | P4 | entry-warnings | missing | demo-shop | 4 |
| Understand why the app notes where a sale is made | Seller | P4 | where-a-sale-is-made | missing | demo-shop | 4 |
| Put items I already have together as sizes | Owner | P4 | missing | missing | clothes-shop | 4 |
| Keep the expense lists (categories and items) | Owner | P4 | missing | missing | demo-shop | 4 |

## Wholesale and trade

These jobs use the trade features a business turns on in Retail settings (ADR-033): price lists, customer accounts,
documents, returns, two-step stock moves, purchasing, landed costs, and customer orders with delivery.

| Job | Role | Priority | Help article | Video script | Seed | Slice |
| --- | --- | --- | --- | --- | --- | --- |
| Sell to a trade customer at their price list price, by the carton and the piece | Seller | P1 | sell-at-a-price-list | sell-at-a-price-list | wholesaler | done |
| Sell on account within the credit limit, and what happens above it | Seller | P1 | sell-on-account | sell-on-account | wholesaler | done |
| Take a payment on a customer account | Cashier, Seller | P1 | take-a-payment-on-account | take-a-payment-on-account | wholesaler | done |
| Take a customer order and deliver it | Seller | P1 | missing | missing | wholesaler | 2b (#1214) |
| Make an invoice or delivery note for a sale | Seller | P1 | missing | missing | wholesaler | 2b (#1214) |
| Receive stock sent from another branch | Storekeeper | P1 | missing | missing | wholesaler | 2b (#1214) |
| Make a quotation and turn it into a sale | Seller | P2 | make-a-quotation | make-a-quotation | wholesaler | done |
| Receive goods against a purchase order | Storekeeper | P2 | receive-goods-against-an-order | receive-goods-against-an-order | wholesaler | done |
| Make or change a purchase order | Owner, Buyer | P2 | make-a-purchase-order | make-a-purchase-order | wholesaler | done |
| Record a supplier invoice | Owner, Accountant | P2 | record-a-supplier-invoice | record-a-supplier-invoice | wholesaler | done |
| See what each customer owes by age | Owner, Accountant | P2 | see-who-owes-by-age | see-who-owes-by-age | wholesaler | done |
| Take goods back and give a credit note | Seller, Owner | P2 | missing | missing | wholesaler | 2b (#1214) |
| Receive goods without an order | Storekeeper | P2 | missing | missing | wholesaler | 2b (#1214) |
| See what is running out and order it | Owner, Buyer | P2 | missing | missing | wholesaler | 2b (#1214) |
| Open a customer account with a credit limit and terms | Owner | P3 | open-a-customer-account | open-a-customer-account | wholesaler | done |
| Add a price list and its prices | Owner | P3 | add-a-price-list | add-a-price-list | wholesaler | done |
| Put customers in a group that shares a price list | Owner | P3 | put-customers-in-a-group | put-customers-in-a-group | wholesaler | done |
| Add transport and duty to a delivery (landed cost) | Owner, Accountant | P3 | add-a-landed-cost | add-a-landed-cost | wholesaler | done |
| Record a supplier credit note | Owner, Accountant | P3 | record-a-supplier-credit | record-a-supplier-credit | wholesaler | done |
| Read the delivery fees and cancellations report | Owner | P3 | missing | missing | wholesaler | 2b (#1214) |
| Find a past invoice, delivery note or quotation | Owner, Seller | P3 | missing | missing | wholesaler | 2b (#1214) |
| Turn on the trade features in Retail settings | Owner | P4 | missing | missing | wholesaler | 2b (#1214) |
| Set a supplier's delivery days | Owner | P4 | missing | missing | wholesaler | 2b (#1214) |

## Lending

Slice 3 (#1197) scripted these on the `lending-group` seed (`src/help/videos/lending-book.mjs`): the owner of a made-up savings
and loans group does every job, and the server's lending screens are answered in the browser by the seed's in-memory lending
server, one area per file (`lending-members.mjs`, `lending-applications.mjs`, `lending-servicing.mjs`, `lending-savings.mjs`,
`lending-investments.mjs`). The four jobs left are #1293. Collect credit, the reminder screen of the credit collector (#1151), is a
retail screen and has its row in slice 4; for a lending business the collector is Collect by mobile money or card on the loan.

| Job | Role | Priority | Help article | Video script | Seed | Slice |
| --- | --- | --- | --- | --- | --- | --- |
| Record a loan repayment | Loan officer, Cashier | P1 | record-a-loan-repayment | record-a-loan-repayment | lending-group | done (3) |
| Collect a repayment by mobile money or card (the lending collector) | Loan officer, Cashier | P1 | collect-a-repayment-by-mobile-money | collect-a-repayment-by-mobile-money | lending-group | done (3) |
| Find a loan and see what is due and in arrears | Loan officer | P1 | find-a-loan | find-a-loan | lending-group | done (3) |
| Record a loan application | Loan officer | P1 | loan-application | loan-application | lending-group | done (3) |
| Take a savings deposit | Cashier, Loan officer | P1 | take-a-savings-deposit | take-a-savings-deposit | lending-group | done (3) |
| Pay out a savings withdrawal | Cashier | P1 | pay-out-a-savings-withdrawal | pay-out-a-savings-withdrawal | lending-group | done (3) |
| Register a new member with next of kin, photo and documents | Loan officer | P2 | register-a-member | register-a-member | lending-group | done (3) |
| Check a new member's details (KYC) and verify them | Branch manager | P2 | check-a-members-details | check-a-members-details | lending-group | done (3) |
| Appraise a loan application | Credit officer, Loan officer | P2 | appraise-a-loan-application | appraise-a-loan-application | lending-group | done (3) |
| Approve or decline a loan application | Branch manager, Owner | P2 | decide-a-loan-application | decide-a-loan-application | lending-group | done (3) |
| Disburse an approved loan | Cashier, Branch manager | P2 | disburse-a-loan | disburse-a-loan | lending-group | done (3) |
| Register collateral for a loan | Loan officer | P2 | register-collateral | register-collateral | lending-group | done (3) |
| Renew a loan | Loan officer | P2 | renew-a-loan | renew-a-loan | lending-group | done (3) |
| Open a savings account for a member | Loan officer | P2 | open-a-savings-account | open-a-savings-account | lending-group | done (3) |
| Change an application before it is decided | Loan officer | P2 | change-an-application | change-an-application | lending-group | done (3) |
| See how my lending is doing: the loan book, income by period, the statement, Explain this | Owner, Branch manager, Accountant | P2 | see-how-my-lending-is-doing | see-how-my-lending-is-doing | lending-group | done (3) |
| Read Loans to watch, the week's early warning, and open the loan behind a finding | Owner, Branch manager | P2 | what-is-loans-to-watch | what-is-loans-to-watch | lending-group | done (3) |
| Give a payoff amount and close a loan early | Loan officer | P3 | pay-off-a-loan-early | pay-off-a-loan-early | lending-group | done (3) |
| Change a member's details | Loan officer | P3 | change-a-members-details | change-a-members-details | lending-group | done (3) |
| Change or release collateral | Loan officer, Branch manager | P3 | change-or-release-collateral | change-or-release-collateral | lending-group | done (3) |
| Waive a fee or interest | Branch manager | P3 | waive-fee-or-interest | waive-fee-or-interest | lending-group | done (3) |
| Reverse a repayment entered wrongly | Branch manager | P3 | reverse-a-repayment | reverse-a-repayment | lending-group | done (3) |
| Print a member's savings statement | Cashier, Loan officer | P3 | print-a-savings-statement | print-a-savings-statement | lending-group | done (3) |
| Take a new investment and fund it | Loan officer | P3 | take-a-new-investment | take-a-new-investment | lending-group | done (3) |
| Pay an investment's return | Cashier | P3 | pay-an-investment-return | pay-an-investment-return | lending-group | done (3) |
| Pay out or roll over an investment at maturity | Cashier, Branch manager | P3 | roll-over-an-investment | roll-over-an-investment | lending-group | done (3) |
| Print an investment certificate | Loan officer | P3 | print-an-investment-certificate | print-an-investment-certificate | lending-group | done (3) |
| Run the lending reports (loan book, collections, regulator) | Branch manager, Owner | P3 | missing | missing | lending-group | 3b (#1293) |
| Place payments that no loan or account would take | Accountant | P3 | missing | missing | lending-group | 3b (#1293) |
| Reconcile payments with the provider's statement | Accountant | P3 | missing | missing | lending-group | 3b (#1293) |
| Hand back a renewal fee that was not used | Cashier | P4 | hand-back-a-renewal-fee | hand-back-a-renewal-fee | lending-group | done (3) |
| Write off a loan | Branch manager, Owner | P4 | write-off-a-loan | write-off-a-loan | lending-group | done (3) |
| Withdraw an investment early | Cashier, Branch manager | P4 | withdraw-an-investment-early | withdraw-an-investment-early | lending-group | done (3) |
| Freeze, unfreeze or close a savings account | Branch manager | P4 | freeze-a-savings-account | freeze-a-savings-account | lending-group | done (3) |
| Stop reminders or text messages to a member | Loan officer | P4 | stop-text-messages-to-a-member | stop-text-messages-to-a-member | lending-group | done (3) |
| Bring in loans from the old system | Owner, Administrator | P4 | missing | missing | lending-group | 3b (#1293) |
| Set up savings products | Owner, Administrator | P4 | set-up-savings-products | set-up-savings-products | lending-group | done (3) |
| Set up investment products | Owner, Administrator | P4 | set-up-investment-products | set-up-investment-products | lending-group | done (3) |

## Everyone

These jobs are the same in every kind of business. The retail seeds are used for their videos.

| Job | Role | Priority | Help article | Video script | Seed | Slice |
| --- | --- | --- | --- | --- | --- | --- |
| Sign in, and get back in after forgetting the password | Everyone | P1 | sign-in | missing | none (signed out) | 4 |
| Switch branch | Everyone | P1 | switch-branch | missing | demo-shop | 4 |
| Approve or reject a request | Owner, Branch manager | P1 | approve-a-request | missing | demo-shop | 4 |
| Find how to do something (How do I...?) | Everyone | P2 | missing | missing | demo-shop | 4 |
| Invite someone to use BMS | Owner, Administrator | P3 | invite-someone | invite-someone | demo-shop | done |
| Open my invitation and choose a password | New staff member | P3 | open-my-invitation | missing | none (signed out) | 4 |
| Install BMS on my phone and turn on notifications | Everyone | P3 | install-bms | missing | demo-shop | 4 |
| Start using BMS for my business (sign up) | New owner | P3 | start-using-bms | missing | none (signed out) | 4 |
| Add a shop or a store | Owner | P3 | add-a-branch | missing | demo-shop | 4 |
| Change someone's role or branches | Owner, Administrator | P3 | change-roles | missing | demo-shop | 4 |
| Set the business name, logo, colour and receipt footer | Owner | P3 | missing | missing | new-shop | 4 |
| Run a report or the monthly pack and download it | Owner, Accountant | P3 | missing | missing | demo-shop | 4 |
| Read Insights and ask the advisor | Owner | P3 | missing | missing | demo-shop | 4 |
| Send feedback or ask the BMS team a question | Everyone | P3 | missing | missing | demo-shop | 4 |
| Turn on my own two-step sign-in | Everyone | P3 | missing | missing | demo-shop | 4 |
| Choose which actions need approval | Owner | P4 | choose-what-needs-approval | missing | demo-shop | 4 |
| Turn notifications on or off on a device | Everyone | P4 | turn-notifications-off | missing | demo-shop | 4 |
| Sign out a lost phone | Everyone | P4 | lost-phone | missing | demo-shop | 4 |
| Get a new invitation link when the old one was used or replaced | New staff member | P4 | invitation-link-used-or-replaced | missing | none (signed out) | 4 |
| Fill an empty list before choosing from it | Everyone | P4 | empty-list | missing | new-shop | 4 |
| Reset someone's sign-in | Owner, Administrator | P4 | missing | missing | demo-shop | 4 |
| Require two-step sign-in for the business | Owner | P4 | missing | missing | demo-shop | 4 |
| Bring in data from an old system and sign it off | Owner, Administrator | P4 | missing | missing | new-shop | 4 |
| Download all the business data to Excel (#1241) | Owner, Administrator | P4 | download-my-data | download-my-data | demo-shop | done (mock; staging skips: a real build and a download) |
| Connect the business's own payment account | Owner | P4 | missing | missing | demo-shop | 4 |
| Set text messages: sending, wording and opt-outs | Owner, Administrator | P4 | missing | missing | demo-shop | 4 |
| Choose the business's notifications | Owner | P4 | missing | missing | demo-shop | 4 |
| Set up the AI assistant | Owner | P4 | missing | missing | demo-shop | 4 |
| See the plan and pay the bill | Owner | P4 | missing | missing | demo-shop | 4 |
| Refer another business | Owner | P4 | missing | missing | demo-shop | 4 |
| Close the business | Owner | P4 | missing | missing | demo-shop | 4 |

## Counts

A video counts as existing when its script is in `frontend/src/help/videos/`. The five clothes shop videos of slice 1 are
published (#1223), and so are the thirteen wholesale videos of slice 2 (#1239); the 34 lending videos of slice 3 are published
too (#1294, recorded by the Help videos workflow and frame-checked at 412 px).

| Module | Jobs | Videos that exist | Videos missing | Articles missing |
| --- | --- | --- | --- | --- |
| Retail shops | 56 | 18 | 38 | 27 |
| Wholesale and trade | 23 | 13 | 10 | 10 |
| Lending | 38 | 34 | 4 | 4 |
| Everyone | 30 | 2 | 28 | 16 |
| Total | 147 | 67 | 80 | 57 |

Every help article of a job (the 37 before slice 1, the 5 clothes shop articles, the 13 wholesale articles of slice 2 and the
lending articles of slice 3) is on exactly one row, and so is every video script.

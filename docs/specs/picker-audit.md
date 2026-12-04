# Picker audit: every drop-down that chooses from a list (issue #1008)

**Date:** 4 Dec 2026 · **Decision:** ADR-137 · **Guard:** `frontend/src/app/ui/design-guard.test.ts`, rule 27

The owner's rule: every drop-down that chooses from data (items, categories, suppliers, customers, branches, accounts, parties,
units and so on) behaves like the sale item search. On open it shows every entry A to Z (name, case blind), typing filters, it
is full screen on a phone, and it is one shared component, `ItemCombobox` (`frontend/src/app/ui/ItemCombobox.tsx`, ADR-135 and
ADR-136). A short list that the code fixes (a payment method, a status, a calendar month) is not data and stays a segmented
control or a plain select.

The audit was read off `frontend/src` on 4 Dec 2026: 113 `<select>` elements in 71 files, 2 `<datalist>` elements, 2 hand-built
`role="combobox"` boxes (the category picker) and the `SelectField` wrapper of the lending forms. Of the 113 selects, 66 stay
(section 1) and 47 choose from data: 45 are converted by this work (section 2) and 2 belong to issue #1007 (section 3). With the
2 datalists, the 2 comboboxes and 2 `SelectField` callers over data, `PICKER_ALLOWLIST` holds 53 entries. Counts for a list read
from the server are what a shop or business can hold, not a fixed number.

## Where the list is kept

Each converted screen keeps what it has today: required fields, add on the spot (`PickerWithAdd`), the offline copy where the
screen has one (the sale), and, where there is no copy, one read of the whole list when the picker opens (ADR-136, decision 1).

## 1. Stay: a fixed list the code owns

These are not records a person searches. Each stays a plain select or a segmented control, and the design guard does not find
them (a constant list is not a run-time list), or names them as fixed. 66 selects. Lists over 7 options are marked, for the owner to confirm.

| Screen (file) | Control | Entries | Why it stays |
|---|---|---|---|
| Sign up (`onboarding/sign-up.tsx`) | country | 4 | the countries the product runs in, fixed in code |
| Platform business (`platform/business.tsx`) | payment months, method, status | 5, 4, 5 | fixed amounts of time, methods and states |
| Platform businesses (`platform/businesses.tsx`) | status, module filters | 5, 2 | fixed states and modules, each with an All |
| Platform application (`platform/application.tsx`) | activation term | 2 | fixed |
| Insights (`insights/page.tsx`) | period preset, 5 option select, hour of day | 7, 5, 24 | fixed presets; the hour is a clock, not data |
| Lending collateral, members, loans, investments, savings, documents | type, status, custody filters, document kind | 4 to 10 | fixed statuses and kinds; loans has 10 statuses and investments 8 (over 7, a filter, owner to confirm) |
| Lending forms (`lending/*`) | ID kind, gender, marital status, relationship, owner, purpose, payout, method, calculation, posting | 2 to 7 | fixed, through the `SelectField` wrapper |
| Payments (`payments/unallocated.tsx`) | purpose, refund method, status filter | 2, 5, 5 | fixed |
| Reports (`reports/page.tsx`) | enum parameter values, file type | 2 to 7 | the values come with the report; they are an enum |
| Retail payments and methods (`account.tsx`, `quotations.tsx`, `sales.tsx`, `sale-actions.tsx`, `orders.tsx`, `order.tsx`, `supplier-payment-new.tsx`, `return-new.tsx`) | Cash, Mobile money, Credit and the like | 3 to 4 | the owner's own example of a short fixed list |
| Retail status filters (`goods-received`, `landed-costs`, `restocks`, `returns`, `supplier-credits`, `supplier-payments`, `quotations`, `orders-report`) | status or grouping | 3 to 4 | fixed, each with an All |
| Retail reasons and kinds (`stock-correct.tsx` reason, `return-new.tsx` reason and disposition, `landed-cost-new.tsx`, `documents.tsx`, `branch-roles.tsx`) | reason, what happens, charge kind, document type, role | 2 to 7 | fixed in code |
| Orders (`orders.tsx` view and source) | view, source | 9, 6 | fixed views; the view list is over 7, owner to confirm |
| Setup (`setup.tsx`) | financial year end month | 12 | a calendar, not data; over 7 and still fixed |
| Two-step (`two-step/page.tsx`) | days to set up | 4 | fixed |
| SMS opt outs (`sms/opt-outs.tsx`) and settings | scope, kind, hour | 2 to 3, 24 | fixed |
| Style guide (`style/route.tsx`) | demo select | 2 | a demo of the kit |

The guard also names six run-time lists as fixed (`FIXED_RUN_TIME` in the design guard test): the lending `SelectField` wrapper (its
callers are guarded one by one), the collateral events, the analytics `Choice`, a report's enum values and file types, and the
two-step days.

## 2. Convert: a list read from data

Each row is one entry of `PICKER_ALLOWLIST`. The area is the pull request that converts it; the allowlist may only shrink.

### Area `records` (record pickers: customer, unit, supplier, category, party)

| Screen (file) | Data | Entries |
|---|---|---|
| Every `PickerWithAdd` (`app/ui/PickerWithAdd.tsx`): Counted in (`unit-picker`), Buy stock supplier (`purchasing-ui`), `supplier-field`, `customer-picker` (orders, quotations), the pack form's unit, the category add row | units, suppliers, customers, categories | tens to thousands |
| Party picker (`party-picker.tsx`) | parties (suppliers, customers, others) | tens to hundreds |
| Category picker (`category-picker.tsx`, two `combobox` roles) | categories | tens to hundreds |
| Correct stock (`stock-correct.tsx`) | categories | tens to hundreds |
| Suppliers form (`suppliers.tsx`, datalist) | supplier types used before | a few |
| Import (`imports/run.tsx`, datalist) | sheet layouts | a few to tens |

### Area `branches` (branches, shops, stores, tills)

| Screen (file) | Data | Entries |
|---|---|---|
| Top bar Branch, menu Switch branch, Shop here (`top-bar.tsx`, `branch-picker.tsx`) | branches the person may use | 2 to tens |
| Adds to Where (`branch-picker.tsx`) | places this person may add stock at | 2 to tens |
| Pay (`account.tsx`), Buy stock (`purchasing-ui.tsx`), Return (`return-new.tsx`, two), Item page Shop (`item-page.tsx`), Move stock (`transfer.tsx`), Member form Branch (`lending/member-form.tsx`) | branches | 2 to tens |

### Area `packs` (an item's packs and units)

| Screen (file) | Data | Entries |
|---|---|---|
| Sale, Restock, Receive goods, Purchase order, Barcodes (`sale.tsx`, `restock.tsx`, `goods-receive.tsx`, `purchase-order-form.tsx`, `catalogue-barcodes.tsx`) | the packs of one item | 1 to 10 (`MAX_PACKAGES` is 10) |
| Price lists (`price-lists.tsx`), Usual pack (`unit-usual-pack.tsx`), new item packages (`new-item-packs.tsx`, two), package ladder (`package-ladder.tsx`), single units (`catalogue-lists.tsx`) | units and the levels of the ladder being typed | 1 to 10 |

A pack list is per item and short, so the area may decide that some of these stay with a reason; that is named in its pull request,
and the entry moves from the allowlist to a fixed-list reason, with the owner told.

### Area `sales` (buyers, price lists, items in reports)

| Screen (file) | Data | Entries |
|---|---|---|
| Sale (`sale.tsx`): price list, offline customer, credit buyer | price lists, customers kept on the phone, customers | a few, tens to thousands |
| Sales report item (`sales.tsx`), Usage history item (`usage-history.tsx`) | items | up to thousands |
| Customer groups, Buyer pricing (`customer-groups.tsx`, `buyer-pricing.tsx`) | price lists, groups | a few to tens |
| Repay an advance (`advances.tsx`) | open advances | a few to tens |

### Area `lending` (loan, savings and investment products, officers)

| Screen (file) | Data | Entries |
|---|---|---|
| Insights filters (`insights/page.tsx`): product, officer | products, loan officers | a few to tens |
| New application (`lending/application-form.tsx`), Existing loans (`existing-loans.tsx`, `existing-loans-import.tsx`) | loan products | a few to tens |
| New investment (`investment-new.tsx`), Open savings (`member-savings.tsx`) | investment products, savings products | a few to tens |

### Area `admin` (people, plans, sender names): converted

Done in the pull request of this area; their `PICKER_ALLOWLIST` lines are gone.

| Screen (file) | Data | Entries | Now |
|---|---|---|---|
| Role, in Invite and Change roles (`users/role-pick.tsx`) | roles | a few | `ChoicePicker`, required kept, the error under it |
| Transfer ownership (`users/transfer-owner.tsx`) | other administrators | a few to tens | `ChoicePicker` |
| New plan (`platform/business.tsx`) | plans | a few | `ChoicePicker`, the limits and price as the second line |
| Sender name (`sms/settings.tsx`) | approved sender names | a few | `ChoicePicker` with the shared sender as the blank row; a name the platform withdrew is listed as "no longer approved" and stays chosen until another is |

## 3. Covered by issue #1007

Issue #1007 (another builder) owns the Expenses and Savings pickers and dates. They are listed so the audit is whole, and
`PICKER_ALLOWLIST` holds them under `#1007` so that this work does not touch them:

| Screen (file) | Data | Entries |
|---|---|---|
| Expenses (`retail/expenses.tsx`): category, expense item | expense categories, expense items | tens |
| Savings (`retail/savings.tsx`): reason | a fixed list of 5, which stays | 5 |

The lending Savings screens (`lending/savings.tsx`, `member-savings.tsx`, `savings-products.tsx`) are the lending vertical, not the
retail Savings screen of #1007; their one data list (the product on Open savings) is in the `lending` area above.

## 4. The shared picker

`ChoicePicker` (`frontend/src/app/ui/ChoicePicker.tsx`) is the field that holds a value: a 48px button that shows what is chosen,
which opens the `ItemCombobox` full screen on a phone (a card in the middle of the page from 720px), lists every entry A to Z
(name, case and accents blind, numbers as numbers), filters on the device at every key, and can end with a blank row ("Every
shop") and a "+ Add a thing" row. A screen with no copy of its list passes it once it has read it and uses `onOpen` to read it
when the picker opens. Tests: `ChoicePicker.dom.test.tsx`, `layout/choice-picker.layout.test.ts` (360 and 412px, font scale 1 and
2, and 1024px).

## 5. Already the shared item picker

The sale item search (`retail/ui.tsx` `ProductPicker`), Count stock (`stocktake.tsx`), variants (`catalogue-variants.tsx`), the
offline sale (`offline/offline-sale.tsx`) and the feature search (`feature-search.tsx`) use `ItemCombobox`.

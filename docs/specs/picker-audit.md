# Picker audit: every drop-down that chooses from a list (issue #1008)

**Date:** 4 Dec 2026 · **Decision:** ADR-138 · **Guard:** `frontend/src/app/ui/design-guard.test.ts`, rule 27

The owner's rule: every drop-down that chooses from data (items, categories, suppliers, customers, branches, accounts, parties,
units and so on) behaves like the sale item search. On open it shows every entry A to Z (name, case blind), typing filters, it
is full screen on a phone, and it is one shared component, `ItemCombobox` (`frontend/src/app/ui/ItemCombobox.tsx`, ADR-135 and
ADR-136). A short list that the code fixes (a payment method, a status, a calendar month) is not data and stays a segmented
control or a plain select.

The audit was read off `frontend/src` on 4 Dec 2026: 113 `<select>` elements in 71 files, 2 `<datalist>` elements, 2 hand-built
`role="combobox"` boxes (the category picker) and the `SelectField` wrapper of the lending forms. Of the 113 selects, 66 stay
(section 1, the Savings reason among them) and 47 choose from data: 45 are converted by this work (section 2) and 2 (the Expenses
category and item) were converted by issue #1007, which landed after the audit and also moved the Savings reason, a fixed list,
onto its picker (section 3). So 113 = 66 + 47. With the 2 datalists, the 2 comboboxes,
1 listbox and 2 `SelectField` callers over data, 52 entries were in `PICKER_ALLOWLIST` (the 45 selects, 2 datalists, 2 comboboxes,
1 listbox and 2 `SelectField` callers); each conversion removes its lines. Counts for a list read
from the server are what a shop or business can hold, not a fixed number.

## Where the list is kept

Each converted screen keeps what it has today: required fields, add on the spot (`PickerWithAdd`), the offline copy where the
screen has one (the sale), and, where there is no copy, one read of the whole list when the picker opens (ADR-136, decision 1).

## 1. Stay: a fixed list the code owns

These are not records a person searches. Each stays a plain select or a segmented control, and the design guard does not find
them (a constant list is not a run-time list), or names them as fixed with a reason. Appendix A lists every one, with its file
and line, its control, its entries and why. In short: payment methods (3 or 4), status filters (3 to 10), reasons and kinds (2 to
7), report parameters that are enums, a country (4), a term (2), a payout time (3), the hour of the day and the month a year ends.

Fixed lists over 7 options, for the owner to confirm (the rule says 7 or fewer): loan statuses (10, `lending/loans.tsx:84`),
investment statuses (8, `lending/investments.tsx:110`), order views (9, `retail/orders.tsx:420`), the hour of the day (24,
`insights/page.tsx:722`) and the month a year ends (12, `setup.tsx:453`). They are fixed, so they are left as plain selects until
the owner says otherwise.

## 2. Convert: a list read from data

Each row is one entry of `PICKER_ALLOWLIST`. The area is the pull request that converts it; the allowlist may only shrink.

### Area `records` (record pickers: customer, unit, supplier, category, party)

| Screen (file) | Data | Entries |
|---|---|---|
| Every `PickerWithAdd` (`app/ui/PickerWithAdd.tsx`): Counted in (`unit-picker`), the order and invoice supplier (`purchasing-ui`), `supplier-field`, `customer-picker` (orders, quotations), the pack form's unit, the category add row | units, suppliers, customers, categories | tens to thousands |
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
| Role, in Invite and Change roles (`users/role-pick.tsx`) | roles | a few | `DataPicker`, required kept, the error under it |
| Transfer ownership (`users/transfer-owner.tsx`) | other administrators | a few to tens | `DataPicker` |
| New plan (`platform/business.tsx`) | plans | a few | `DataPicker`, the limits and price as the second line |
| Sender name (`sms/settings.tsx`) | approved sender names | a few | `DataPicker` with the shared sender as the blank row; a name the platform withdrew is listed as "no longer approved" and stays chosen until another is |

## 3. Converted by issue #1030

The party picker (`party-picker.tsx`), ahead of the rest of the `records` area, by the owner's direct ask (ADR-138 amendment): the
Expenses Beneficiary field and Advances' two party fields now use `DataPicker`, with the add sheet's own name and, where there is a
choice of kind, a `Segmented` of them (a short fixed list, decision 2) in place of the native select and the separate "Add a new
beneficiary" button. `PICKER_ALLOWLIST` loses `party-picker.tsx select choices` and `party-picker.tsx select addable`; the ceiling
moves from 48 to 46.

## 3a. Converted by issue #1049

The Buy stock Supplier field (`restock.tsx`), ahead of the rest of the `records` area, split out of issue #1045 by the driver
(ADR-138 amendment, FR-RET-119): it now uses `DataPicker` with the same `useAddInPlace` sheet, through the one supplier list, in
place of `PickerWithAdd`'s native select. `PICKER_ALLOWLIST` is unchanged: its `PickerWithAdd.tsx select list` line stands for
every screen that still draws that select (the order and invoice supplier, units, customers).

Issue #1095 lifted the field's local wrapper into the shared `DataPickerWithAdd` (`app/ui/PickerWithAdd.tsx`): `DataPicker`, the
`useAddInPlace` sheet, the just-added record kept listed and `EmptyChoice` for an empty or unread list, so the next `records`
screen #1008 converts uses it instead of a fourth copy. Only Buy stock's Supplier uses it so far. The Beneficiary field
(`party-picker.tsx`) stays on its own copy, because moving it would change behaviour: it has an optional blank row, it drops the
just-added record once its list carries it, and with a record just added it keeps the picker even when the list could not be
read, where `DataPickerWithAdd` shows `EmptyChoice`. `PickerWithAdd` is still the native select. Both are for #1008 to move onto
`DataPickerWithAdd` when it converts them, deciding those differences on purpose.

## 4. Converted by issue #1007

Issue #1007 landed after the audit was written: the Expenses category and item and the Savings reason are its `ChoicePicker`
(`app/ui/ChoicePicker.tsx`, ADR-137), so those screens have no native select and the guard now covers their files like any other.
`ChoicePicker` and this work's `DataPicker` are the same pattern over `ItemCombobox` with different props; the two are to be
merged into one component (ADR-138).

The lending Savings screens (`lending/savings.tsx`, `member-savings.tsx`, `savings-products.tsx`) are the lending vertical, not the
retail Savings screen of #1007; their one data list (the product on Open savings) is in the `lending` area above.

## 5. The shared picker

`DataPicker` (`frontend/src/app/ui/DataPicker.tsx`) is the field that holds a value: a 48px button that shows what is chosen,
which opens the `ItemCombobox` full screen on a phone (a card in the middle of the page from 720px), lists every entry A to Z
(name, case and accents blind, numbers as numbers), filters on the device at every key, and can end with a blank row ("Every
shop") and a "+ Add a thing" row. A screen with no copy of its list passes it once it has read it and uses `onOpen` to read it
when the picker opens. Tests: `DataPicker.dom.test.tsx`, `layout/data-picker.layout.test.ts` (360 and 412px, font scale 1 and
2, and 1024px).

## 6. Already the shared item picker

The sale item search (`retail/ui.tsx` `ProductPicker`), Count stock (`stocktake.tsx`), variants (`catalogue-variants.tsx`), the
offline sale (`offline/offline-sale.tsx`) and the feature search (`feature-search.tsx`) use `ItemCombobox`.

## Appendix A: every `<select>` under `frontend/src` (113)

Read off the source on 4 Dec 2026 by a script over `<select`. Entries is the number of options as written (a blank "Choose" or
"All" row counts), the length of the constant it maps, or "from data" for a list read at run time. The 66 that stay are the rows
marked Stays plus the Savings reason; the converted ones are marked Convert with their area. A pull request that converts a
screen changes its verdict here (the line numbers are those of the audit, 4 Dec 2026).

| File:line | Control | Entries | Verdict | Why |
|---|---|---|---|---|
| `app/ui/PickerWithAdd.tsx:110` | (no id) | from data | Convert (records) |  |
| `areas/onboarding/sign-up.tsx:159` | country | 4 | Stays | constant list COUNTRIES |
| `areas/platform/application.tsx:190` | activate-term | 2 | Stays | constant list TERMS |
| `areas/platform/business.tsx:236` | pay-months | 5 | Stays | constant list [1, 2, 3, 6, 12] |
| `areas/platform/business.tsx:261` | pay-method | 4 | Stays | constant list METHODS |
| `areas/platform/business.tsx:640` | plan-pick | from data | Converted |  |
| `areas/platform/business.tsx:692` | status-pick | 5 | Stays | constant list STATUSES |
| `areas/platform/businesses.tsx:83` | biz-status | 5 | Stays | constant list STATUSES |
| `areas/platform/businesses.tsx:94` | biz-module | 2 | Stays | constant list MODULES |
| `areas/staff/branch-picker.tsx:172` | Shop: ${name | from data | Convert (branches) |  |
| `areas/staff/branch-picker.tsx:202` | Where: ${name | from data | Convert (branches) |  |
| `areas/staff/branch-picker.tsx:257` | Switch branch | from data | Convert (branches) |  |
| `areas/staff/setup.tsx:453` | year-end | 12 | Stays | constant list MONTHS |
| `areas/staff/top-bar.tsx:45` | Branch | from data | Convert (branches) |  |
| `areas/staff/insights/page.tsx:170` | (no id) | 7 | Stays | constant list PRESETS |
| `areas/staff/insights/page.tsx:187` | (no id) | 5 | Stays | hand-written options |
| `areas/staff/insights/page.tsx:198` | (no id) | from data | Convert (lending) |  |
| `areas/staff/insights/page.tsx:209` | (no id) | from data | Convert (lending) |  |
| `areas/staff/insights/page.tsx:722` | (no id) | 24 | Stays | hand-written options |
| `areas/staff/lending/collateral.tsx:81` | col-type | 6 | Stays | constant list TYPES |
| `areas/staff/lending/collateral.tsx:86` | col-custody | 6 | Stays | constant list CUSTODY_FILTER |
| `areas/staff/lending/existing-loans-import.tsx:159` | (no id) | from data | Convert (lending) |  |
| `areas/staff/lending/existing-loans.tsx:91` | (no id) | 4 | Stays | constant list PAYMENT_METHODS |
| `areas/staff/lending/existing-loans.tsx:162` | el-product | from data | Convert (lending) |  |
| `areas/staff/lending/form-fields.tsx:146` | (no id) | from data | Stays | the SelectField wrapper: its callers are guarded one by one as SelectField keys |
| `areas/staff/lending/investment-new.tsx:105` | iv-product | from data | Convert (lending) |  |
| `areas/staff/lending/investment-new.tsx:132` | iv-instruction | 3 | Stays | constant list ['payout', 'rollover_principal', 'rollover_all'] |
| `areas/staff/lending/investment-products.tsx:145` | ip-method | 2 | Stays | hand-written options |
| `areas/staff/lending/investment-products.tsx:150` | ip-payout | 3 | Stays | constant list of three payout times |
| `areas/staff/lending/investments.tsx:110` | inv-status | 8 | Stays | constant list STATUSES |
| `areas/staff/lending/loans.tsx:84` | loan-status | 10 | Stays | constant list STATUSES |
| `areas/staff/lending/member-documents.tsx:78` | doc-kind | 4 | Stays | constant list KINDS |
| `areas/staff/lending/member-savings.tsx:45` | sv-open-product | from data | Convert (lending) |  |
| `areas/staff/lending/members.tsx:74` | member-status | 4 | Stays | constant list STATUS |
| `areas/staff/lending/savings-products.tsx:166` | sp-calc | 3 | Stays | hand-written options |
| `areas/staff/lending/savings-products.tsx:175` | sp-posting | 3 | Stays | hand-written options |
| `areas/staff/lending/savings.tsx:99` | sv-status | 5 | Stays | constant list SAVINGS_STATUSES |
| `areas/staff/payments/unallocated.tsx:105` | purpose-${receipt.id | 2 | Stays | constant list ALLOCATE_PURPOSES |
| `areas/staff/payments/unallocated.tsx:117` | method-${receipt.id | 5 | Stays | constant list REFUND_METHODS |
| `areas/staff/payments/unallocated.tsx:218` | receipt-status | 5 | Stays | constant list STATUS_FILTERS |
| `areas/staff/reports/page.tsx:319` | (no id) | from data | Stays | a report parameter that is an enum: the values come with the report, 7 or fewer |
| `areas/staff/reports/page.tsx:337` | (no id) | from data | Stays | the file types of a report: PDF, CSV and the like |
| `areas/staff/retail/account.tsx:135` | pay-branch | from data | Convert (branches) |  |
| `areas/staff/retail/account.tsx:144` | pay-method | 3 | Stays | constant list METHODS |
| `areas/staff/retail/advances.tsx:135` | repay-advance | from data | Convert (sales) |  |
| `areas/staff/retail/analytics-ui.tsx:93` | (no id) | from data | Stays | Choice: every caller passes a fixed list of rows to show, a target or a grouping |
| `areas/staff/retail/branch-roles.tsx:40` | (no id) | 2 | Stays | constant list ROLES |
| `areas/staff/retail/buyer-pricing.tsx:53` | buyer-group-${row.id | from data | Convert (sales) |  |
| `areas/staff/retail/buyer-pricing.tsx:65` | buyer-list-${row.id | from data | Convert (sales) |  |
| `areas/staff/retail/catalogue-barcodes.tsx:144` | barcode-unit | from data | Convert (packs) |  |
| `areas/staff/retail/catalogue-lists.tsx:212` | (no id) | from data | Convert (packs) |  |
| `areas/staff/retail/catalogue-products.tsx:633` | items-active | 3 | Stays | hand-written options |
| `areas/staff/retail/customer-groups.tsx:53` | group-list-${group.id | from data | Convert (sales) |  |
| `areas/staff/retail/customer-groups.tsx:117` | new-group-list | from data | Convert (sales) |  |
| `areas/staff/retail/documents.tsx:50` | documents-type | 3 | Stays | constant list TYPES |
| `areas/staff/retail/expenses.tsx:143` | expense-category | from data | Converted by #1007 | now `ChoicePicker` (ADR-137) |
| `areas/staff/retail/expenses.tsx:161` | expense-item | from data | Converted by #1007 | now `ChoicePicker` (ADR-137) |
| `areas/staff/retail/goods-receive.tsx:61` | rc-unit-${index | from data | Convert (packs) |  |
| `areas/staff/retail/goods-received.tsx:65` | receipts-status | 3 | Stays | hand-written options |
| `areas/staff/retail/item-page.tsx:144` | item-shop | from data | Convert (branches) |  |
| `areas/staff/retail/landed-cost-new.tsx:65` | charge-kind-${index | 5 | Stays | constant list CHARGE_KINDS |
| `areas/staff/retail/landed-costs.tsx:67` | landed-status | 3 | Stays | hand-written options |
| `areas/staff/retail/new-item-packs.tsx:237` | ${id | from data | Convert (packs) |  |
| `areas/staff/retail/new-item-packs.tsx:331` | item-pack-holds-${row.key | from data | Convert (packs) |  |
| `areas/staff/retail/order.tsx:180` | fee-method | 3 | Stays | hand-written options |
| `areas/staff/retail/orders-report.tsx:50` | orders-group | 3 | Stays | hand-written options |
| `areas/staff/retail/orders.tsx:77` | paid-how-${order.id | 3 | Stays | hand-written options |
| `areas/staff/retail/orders.tsx:420` | orders-view | 9 | Stays | constant list VIEWS |
| `areas/staff/retail/orders.tsx:424` | orders-source | 6 | Stays | constant list SOURCES |
| `areas/staff/retail/package-ladder.tsx:247` | ${id | from data | Convert (packs) |  |
| `areas/staff/retail/party-picker.tsx:69` | (no id) | from data | Converted by #1030 | now `DataPicker` (ADR-138 amendment) |
| `areas/staff/retail/party-picker.tsx:91` | (no id) | from data | Converted by #1030 | now a `Segmented` (fixed, decision 2) |
| `areas/staff/retail/price-lists.tsx:112` | price-unit | from data | Convert (packs) |  |
| `areas/staff/retail/purchase-order-form.tsx:34` | unit-${index | from data | Convert (packs) |  |
| `areas/staff/retail/purchasing-ui.tsx:175` | (no id) | from data | Convert (branches) |  |
| `areas/staff/retail/quotations.tsx:48` | convert-method | 4 | Stays | constant list METHODS |
| `areas/staff/retail/quotations.tsx:284` | quotation-status | 4 | Stays | hand-written options |
| `areas/staff/retail/restock.tsx:505` | unit-${i | from data | Convert (packs) |  |
| `areas/staff/retail/restocks.tsx:167` | restocks-status | 3 | Stays | hand-written options |
| `areas/staff/retail/return-new.tsx:66` | unit-${id | 2 | Stays | hand-written options |
| `areas/staff/retail/return-new.tsx:75` | reason-${id | 7 | Stays | constant list REASONS |
| `areas/staff/retail/return-new.tsx:79` | disposition-${id | 3 | Stays | constant list (Object |
| `areas/staff/retail/return-new.tsx:87` | branch-${id | from data | Convert (branches) |  |
| `areas/staff/retail/return-new.tsx:139` | refund-choice | 4 | Stays | constant list (Object |
| `areas/staff/retail/return-new.tsx:149` | refund-branch | from data | Convert (branches) |  |
| `areas/staff/retail/return-new.tsx:158` | money-method | 3 | Stays | constant list MONEY_METHODS |
| `areas/staff/retail/returns.tsx:58` | returns-status | 3 | Stays | hand-written options |
| `areas/staff/retail/sale-actions.tsx:50` | ${id | 3 | Stays | constant list PAY_METHODS |
| `areas/staff/retail/sale.tsx:190` | unit-${i | from data | Convert (packs) |  |
| `areas/staff/retail/sale.tsx:808` | price-list | from data | Convert (sales) |  |
| `areas/staff/retail/sale.tsx:842` | offline-customer | from data | Convert (sales) |  |
| `areas/staff/retail/sale.tsx:868` | buyer | from data | Convert (sales) |  |
| `areas/staff/retail/sales.tsx:378` | credit-owing | 4 | Stays | constant list OWING |
| `areas/staff/retail/sales.tsx:516` | sales-method | 4 | Stays | constant list METHODS |
| `areas/staff/retail/sales.tsx:525` | sales-item | from data | Convert (sales) |  |
| `areas/staff/retail/savings.tsx:190` | savings-reason | 5 | Converted by #1007 | now `ChoicePicker` (ADR-137) |
| `areas/staff/retail/stock-correct.tsx:115` | correct-reason | 2 | Stays | constant list REASONS |
| `areas/staff/retail/stock-correct.tsx:173` | correct-category | from data | Convert (records) |  |
| `areas/staff/retail/supplier-credits.tsx:61` | credits-status | 3 | Stays | hand-written options |
| `areas/staff/retail/supplier-payment-new.tsx:70` | pay-method | 3 | Stays | constant list PAYMENT_METHODS |
| `areas/staff/retail/supplier-payments.tsx:64` | payments-status | 3 | Stays | hand-written options |
| `areas/staff/retail/transfer.tsx:164` | transfer-to | from data | Convert (branches) |  |
| `areas/staff/retail/unit-usual-pack.tsx:166` | (no id) | from data | Convert (packs) |  |
| `areas/staff/retail/usage-history.tsx:219` | usage-history-item | from data | Convert (sales) |  |
| `areas/staff/sms/opt-outs.tsx:116` | sms-oo-scope | 2 | Stays | hand-written options |
| `areas/staff/sms/opt-outs.tsx:166` | sms-oo-paste-scope | 2 | Stays | hand-written options |
| `areas/staff/sms/opt-outs.tsx:234` | sms-oo-kind | 3 | Stays | hand-written options |
| `areas/staff/sms/opt-outs.tsx:240` | sms-oo-filter-scope | 3 | Stays | hand-written options |
| `areas/staff/sms/settings.tsx:186` | sms-sender | from data | Converted |  |
| `areas/staff/two-step/page.tsx:163` | (no id) | from data | Stays | a fixed set of days to set up two-step sign in |
| `areas/staff/users/role-pick.tsx:41` | ${id | from data | Converted |  |
| `areas/staff/users/transfer-owner.tsx:62` | transfer-to | from data | Converted |  |
| `areas/style/route.tsx:167` | (no id) | 2 | Stays | hand-written options |

## Appendix B: the other controls that choose from a list

| File | Control | Data | Verdict |
|---|---|---|---|
| `retail/suppliers.tsx` | datalist of supplier types | types used before, a few | Convert (records) |
| `imports/run.tsx` | datalist of sheet layouts | layouts, a few to tens | Convert (records) |
| `retail/category-picker.tsx` | hand-built combobox, two of them (phone and laptop) | categories, tens to hundreds | Convert (records) |
| `lending/member-form.tsx` | `SelectField` Branch | branches the person may add members at | Convert (branches) |
| `lending/application-form.tsx` | `SelectField` Loan product | loan products | Convert (lending) |
| `lending/member-form.tsx` | `SelectField` Kind of ID, Gender, Marital status, Member status | 3 to 7, fixed | Stays |
| `lending/member-kin.tsx`, `collateral-form.tsx`, `collateral-page.tsx`, `application-form.tsx` | `SelectField` relationship, kind, owner, custody, event, purpose | fixed in code | Stays |
| `retail/analytics-ui.tsx` | `Choice`: rows to show, a target, a grouping | fixed | Stays |

# AGENTS.md

Read this file first. It is the onboarding brief for every developer and every coding
agent working in this repository.

## What this repository is

**BMS Platform** is a multi-tenant SaaS business management system for small and medium
enterprises in Uganda and East Africa. It is a **platform core plus vertical modules**
that a tenant switches on (ADR-001). The first vertical, being built now, is **lending**
(microfinance and money lending: members, loans, collateral, savings, investments,
collections). Retail is the second vertical and is being built now (ADR-020, story #50).

This repository holds the application code and, under `docs/`, the complete specification:
the System Design Document, the decision log (ADRs), the Structurizr architecture model,
the MVP scope and the pilot data dictionary. Documentation lives with the code; there is
no other documentation repository (ADR-005).

The first customer is referred to only as **the pilot tenant**: a licensed money lender
(Tier 4, Uganda) with loans, savings and investment products.

## Current state (read before writing code)

- The specification (`docs/`) is complete enough to build the lending MVP.
- **Stack (decided):** Java 25, Spring Boot 4.1, Spring Modulith 2.1, Flyway, PostgreSQL 16
  with forced row-level security, Maven (ADR-010); background jobs on PostgreSQL with
  db-scheduler, no Redis (ADR-008); React 18, TypeScript, Vite, vite-plugin-pwa, TanStack
  Router and Query (ADR-009); build once, `main` to staging, tag to production (ADR-006).
- **Built (the foundation):** tenant resolution from the host and the transaction hook that
  binds `app.tenant_id`; the `bms_owner` and `bms_app` roles; migration `V1` with the RLS,
  grant and append-only helpers and the foundation tables (chapter 6 section 6.9.1); the
  audit writer; the ledger's `post_entry` with its deferred balance trigger; the per-tenant
  job runner; locked-down actuator with `/healthz`, `/readyz`, `/version`; the development
  authentication stub; and **`lending.members` (create, list, get) as the reference vertical
  slice: copy its shape for every new module.** The PWA skeleton has the staff and member
  route split and a typed client generated from `docs/api/openapi.json`.
- **Built (increment 1, issue #7):** migration `V2` (role and permission catalogue seeded from
  chapter 8, credentials, recovery codes, invitations, sessions, role assignments, settings,
  subscriptions, approval requests, platform tables and functions); staff and platform sign-in
  with argon2id, TOTP, recovery codes and admin MFA reset, revocable sessions (ADR-014);
  invitations whose one-time link is shown to the inviting admin; per-permission branch scope
  (ADR-017); branches, settings, plan limits and the suspended tenant; the maker-checker
  mechanism with actions registered by their modules (ADR-015); the platform console API
  (ADR-016); audit search and CSV export; the notification port with a recording fake adapter;
  and the PWA's sign-in, MFA, invitation, branch switcher and approvals inbox. No production
  approval action is registered until increment 2.
- **Integrated, not yet on `main` (issue #71):** the loan pull requests #47 and #48 (appraisal,
  credit score, approval decision; migration `V9`) and, on top of them, the retail vertical
  (ADR-020): catalogue, stock, sales, purchasing, usage, valuation and daily profit (`V10` to
  `V12`), the oversell refusal and price floor (`V13`), the review fixes (`V14`), the
  `import-retail` command (`V20`, `docs/runbooks/import-retail.md`) and the phone-first retail
  screens on the real API (`docs/specs/retail-ui-notes.md`). Stock transfers between branches
  (issue #84, ADR-020 amendment) add `V22`. The database optimisation (issue #107, ADR-028) adds
  `V26` (indexes and a fillfactor only; `V24`, `V25` and `V27` stay unused, since a number below
  an applied one can never run). The retail catalogue management (issue #146) takes `V28`. Lending increment 5,
  disbursement and repayments (issue #108, ADR-026), takes `V29`, lending savings (issue #151,
  ADR-032) `V30`, the first-run preferences (issue #19, ADR-025) `V31`, and lending investments
  (issue #152, ADR-031) `V32`, and lending insights (issue #153, ADR-030) `V33`. Flyway runs with
  `outOfOrder` off, so a new migration takes a number above the highest one on any open branch
  (`V34` is the retail cash book, issue #147; `V35` is claimed by lending, issue #176; `V36` is claimed by lending payment methods, issue #160; `V37` is retail branch roles, issue #191; `V38` is the retail two-step transfer, issue #193; `V39` is units of measure, issue #194; `V40` is search, issue #241; `V41` is price lists, issue #195; `V42` is the loan reopen pledge guard, issue #176; `V43` is payment methods, issue #160; `V44` is customer accounts, issue #196; `V45` is returns, issue #201; `V46` is optional documents, issue #197; `V47` is optional purchasing, issue #198; `V48` is landed cost and supplier credit notes, issue #199; `V49` is report runs, issue #214; `V50` is the SMS channel core, issue #212; `V51` is the `core.ai` call log, issue #220; `V52` is the tenant SMS settings, issue #218; `V53` is the member event SMS cancel, issue #221; `V54` is the payment gateway core, issue #213; `V55` is the stored daily AI brief and the advisor permissions, issue #226; `V56` is the lenders' own payment accounts and `V57` their permission, issue #233; `V58` is the step-up failure counter; `V59` is the loan repayment by gateway and the unallocated receipts, issue #216; `V60` is the savings deposit by gateway, issue #219; `V62` is the staff forgot-password migration, issue #320; `V65` is the store branch flag, issue #366; `V67` is the two-step default, issue #348; `V69` is the items with sizes and colours, issue #384, the next number after `V68` (the push subscriptions); `V70` is customer orders with delivery, issue #385; `V71` is the item photos, issue #384 slice 2; `V72` is find your sign-in page, issue #383; `V73` is the retail Storekeeper and Purchasing roles, issue #399; `V74` is sellers who see only their own figures, issue #399 slice 2; `V75` is the operator screens, issue #407, directly after it; `V76` is the low-stock minimums and the daily notices, issue #412, directly after `V75`; `V77` is changing an order's items, issue #393, directly after `V76`; `V79` is the Owner of a business, issue #442, directly after `V78`; `V80` is in-app feedback, issue #447, directly after `V79`; `V81` is the lending arrears run and penalty charges, issue #264, then `V82` the penalty waivers, issue #265, `V83` the collection actions, issue #266, and `V84` the arrears notices' record, issue #227, in that merge order; then `V85` shop logos, issue #461, pull request #465, `V86` offline sales, pull request #463, and `V87` barcodes, pull request #470; then `V88` referrals, pull request #467, `V89` existing loans, pull request #475, and `V90` the self-serve plan, pull request #474 (issue #472, ADR-073), and `V91` Download my data as a workbook, pull request #478 (issue #334); `V80` to `V91` are all merged. `V92` is subscription billing automation, pull request #482 (issue #480, ADR-075), merged; `V93` is the shop's EAN-13 barcodes (#528, issue #524, ADR-070 decision 12), merged; `V94` is the average cost (#529, issue #523, ADR-079), merged; `V95` is the savings cap and the optional savings reason (issue #538, pull request #540, ADR-080), merged; `V96` is item codes made from the category (issue #493, ADR-081), the next number after `V95`, merged; `V97` is buying on credit and paying suppliers without the purchasing capability (issue #557, ADR-084), the next number after `V96`; `V98` is one staff phone per business (issues #323 and #324, ADR-085), the next number after `V97`, merged; `V99` stays unused, since it is the placeholder `placeholder-migration-guard` refuses; `V100` is the index for the shop Home takings, `(tenant_id, paid_on)` on `retail_sale_payments` (issue #488, ADR-076), directly after `V98`, merged; `V101` is the Controls page's two partial indexes on sale lines (issue #357, ADR-087), directly after `V100`, merged; `V102` is the billing contact, closing the business and its removal (issue #571, ADR-090), directly after `V101`, merged; `V103` is the kind of business (issue #424, ADR-092: the retail profile renamed without changing a switch, and `business_type` on the operator's overview), directly after `V102`, merged; `V104` is the entry warnings' three product indexes on sale, purchase and transfer lines (issue #353, ADR-093), directly after `V103`, merged; `V105` is the billing review follow-ups (issue #502, ADR-075): `platform_mark_subscription_overdue` refused under a tenant binding and for a business that asked to close, directly after `V104`; `V106` is the sign-in review follow-ups (issues #369 and #377, ADR-046): `platform_sessions.revoked_reason` gains `two_step_required`, so the refresh of an operator with no second factor ends the session instead of failing, directly after `V105`, merged; `V107` is the fee and interest waivers (issue #265, pull request #597, FR-ARR-04 second half: `lending_item_waivers` and the permission `lending.charges.waive_fee_interest`), directly after `V106`; How do I...? (issue #598) needs no migration; `V108` is Ask BMS (issue #20, ADR-096: the tables `help_ask_questions`, `help_ask_tickets`, `help_ask_spend` and `help_ask_answers`, and the functions `help_ask_platform_spend` and `help_erase_personal_data`), directly after `V107`; `V109` is the default units for retail businesses (issue #618, ADR-098), directly after `V108`; `V110` is selling packs with their own prices (issue #624, ADR-099: `purpose` and `sell_minor` on `retail_product_units`), directly after `V109`, merged (PR #627); `V111` is the usual pack size and purpose of a unit (issue #625, PR #628, ADR-100, Set up your shop: `pack_size`, `pack_of_unit_id` and `pack_purpose` on `retail_units`, the purpose taking the values of `retail_product_units.purpose`), directly after `V110`; `V112` is the setup helper's draft log (issue #626, ADR-102: `help_setup_drafts`), directly after `V111`; `V113` is the discarded stock count (issue #656: `discarded` in the status of `retail_stocktakes`, with `discarded_by` and `discarded_at`), directly after `V112`; `V114` is claimed by `import_runs` (issue #127); `V115` folds the branch role `store` into
`branches.sells_goods` (issue #371, ADR-104), after `V114`; `V116` is the transfer receipt checks (#239); `V117` is retail posting and reading cash and bank through the payment methods mapping (issue #236, ADR-105: `platform_set_tenant_modules` without the V43 remap check), directly after `V116`; `V118` is the pack ladder (#699, ADR-107), merged; `V119` is the short links (#708, pull request #713, ADR-108), merged; `V120` is one unit for many spellings and the display style of names (issue #698, ADR-109, a Java migration in `backend/src/main/java/db/migration`), after `V119`; `V121` is the standard units (issue #709, ADR-110, a Java migration), merged; `V122` is the onboarding applicant link kept after Activate (issue #746, pull request #747), directly after `V121`, merged; `V123` is the unallocated receipts queue and the governed reversal of gateway payments (issue #224, pull request #315), directly after `V122`, and `V124` the nightly payment reconciliation and statement upload (issue #224, pull request #318), directly after `V123`, both merged; `V125` is the retail AI brief (issue #422, pull request #735), directly after `V124`, merged; `V126` the AI assistant add-on (issue #423, pull request #743) and `V127` the import runs (issue #127, pull request #736), then `V128` the receipt links (issue #760, pull request #762), in that order after `V125`; `V129` is the quarantined upload of customer data onboarding (issue #128), directly after `V128`; `V130` is the SMS delivery reports (issue #215, pull request #806), directly after `V129`; `V131` is the owner's permission to date an entry earlier than today, `retail.entry.backdate` (issue #811, pull request #831, ADR-120), directly after `V130`; `V132` is where each sale and usage or damage entry is made and each shop's location (issue #826, pull request #834, ADR-122), directly after `V131`; `V133` is the undo of a usage or damage entry (issue #818, pull request #843, ADR-123), directly after `V132`; `V134` is a supplier's details (issue #820, pull request #848, ADR-125), directly after `V133`; `V135` is the staff email spaces (issue #823, pull request #855), directly after `V134`, merged; `V136` is the index that reads an Idempotency-Key across the people of a business, so a replay answers only the person who stored it (issue #852, pull request #853, ADR-026 decision 5), directly after `V135`; `V137` is the SMS delivery report follow-ups, the purge's answer and the counter's tenant guard (issue #808, pull request #861, ADR-036 decision 7), directly after `V136`; `V138` is the Resend bounce or complaint marked on its own outbox row, `notification_outbox_mark_undelivered` (issue #767, pull request #865, ADR-117 decision 8), directly after `V137`, and `V139` is the canonical templates and versioned mappings of customer data onboarding (issue #129, pull request #866, ADR-027 decision 3: `import_mappings`, append-only, and the mapping columns of `import_batches`), directly after `V138`, and `V140` is the validation engine of customer data onboarding (issue #130: `import_issues` and the validation columns of `import_rows`), directly after `V139`, and `V141` is the review queue of customer data onboarding (issue #131: `import_issue_resolutions`, append-only, and the review columns of `import_issues` and `import_rows`), directly after `V140`, and `V142` is the preview and dry run of customer data onboarding (issue #132: the stored dry run columns of `import_runs` and the report part of `import_batches`), directly after `V141`, and `V143` is the commit of customer data onboarding (issue #133: the `import_commit` approval and dump check columns of `import_runs`, `import_refs`, and the trigger that refuses a message, task or approval inside an import batch), directly after `V142`, and `V144` is the reconciliation and sign-off of customer data onboarding (issue #134: the permission `core.imports.sign_off`, `import_reconciliations` and `import_signoffs`, both append-only, and the trigger `import_signoff_rules`), directly after `V143`, and `V145` is `retail_import_refs` into `import_refs`, the expand step and its backfill (issue #135: `import_runs.origin`, `bms_backfill_retail_import_refs`, the index `import_refs_by_run`), directly after `V144`, and `V146` is the rehearsal of customer data onboarding on last night's backup (issue #138: `import_runs.fabricated` and `import_rehearsals`, append-only), directly after `V145`, and `V147` is the retention and purge of customer data onboarding (issue #139: `import_runs.purge_warned_at`, `import_deletion_certificates`, append-only, the definer function `import_purge_run` and the purge's narrow way past the guards of a committed batch, `bms_import_purging`), directly after `V146`, and `V148` is the metrics and the post-cutover defect log of customer data onboarding (issue #140: the step times on `import_batches` and `import_runs`, `import_defects` with its guard, `import_run_metrics` and the definer `platform_import_runs_report`), directly after `V147`, and `V149` is the permission
`core.imports.view_raw` of the import screens (issue #141), directly after `V148`, and `V150` is the purge's reach over every approval of a run (issue #887: `import_purge_run` replaced to cancel the run's pending approval requests and hash the decision note, execution error and, except for `import_commit`, payload of every approval request whose subject is the run, whatever its action type), directly after `V149`, and `V151` is the follow-ups of onboarding metrics (issue #894: the CHECK `import_defects_fix_ref_this_repo` pinning `fix_ref` links to this repository, and the partial indexes `import_rows_excluded` and `import_issue_resolutions_asked` for the platform report), directly after `V150`, and `V152` is loan renewal (issue #918, pull request #919, ADR-128: the `loan_renewal` permissions, the renewal settings of a product version, `renewal_no`, `restructured_on` and `restructure_kind` on `lending_loans`, and the `restructured` status of a schedule item), directly after `V151`, and `V153` is the statistics of the tables an import batch fills, refreshed inside the batch (issue #900, pull request #921: the definer function `bms_import_refresh_statistics`), directly after `V152`, and `V154` is the check and the dry run of customer data onboarding in the background (issue #922, pull request #923: the job columns of `import_runs` and the CHECK `import_runs_job_whole`), directly after `V153`, and `V155` is the sign-off of customer data onboarding in the background (issue #874, pull request #924: `sign_off` in the CHECK `import_runs_job_kind_check`), directly after `V154`, and `V156` is the operators told when a background import commit stops by itself (issue #896: `loop_token`, `loop_started_at`, `loop_stopped_at` and `loop_stopped_code` on `import_runs` with the CHECK `import_runs_loop_whole`, the invoker function `import_run_loop_stopped`, and `platform_import_runs_report` replaced to carry it), directly after `V155`, and `V157` is Edit a sale (issue #1010, ADR-044 decision 7: `replaces_sale_id` and `money_day` on `retail_sales` and the trigger that keeps them), directly after `V156`, and `V158` is the minimum profit by cost band (issue #1022, ADR-020 decision 5 as amended: `retail_profit_bands`, `retail_profit_band_settings` and the function `bms_retail_profit_floor`), directly after `V157`, and `V159` is no typed reasons by default (issue #1042, ADR-148: the explicit `require_change_reasons` false in `tenant_settings` for every retail business, not closed, that holds no value), directly after `V158`, and `V160` is an item added offline (issue #1055, ADR-151: the append-only `retail_new_item_refs`, the temporary id a phone gave a new item and the item it became), directly after `V159`; `V161` is a record added offline (issue #1055, ADR-153: the append-only `retail_new_record_refs`, the temporary id a phone gave a category, unit, party, supplier or customer and the record it became), directly after `V160`, and `V162` is an advance kept offline (issue #1055, ADR-154: the kind `advance` added to the CHECK of `retail_new_record_refs`, so a repayment kept on the phone names the advance it repays), directly after `V161`, and `V163` is named minimum profit band sets (issue #1064, ADR-020 decision 5 as amended again: `retail_profit_band_sets`, `retail_profit_band_set_categories`, `retail_profit_band_set_price_lists`, `band_set_id` on `retail_profit_bands`, the function `bms_retail_profit_band_set` and the three argument `bms_retail_profit_floor`), directly after `V162`; `V164` is the app's number on the count sheet (issue #1069, ADR-157: the permission `retail.stocktake.see_expected` for `tenant_admin`), directly after `V163`, and `V165` is a count waiting for the owner (issue #1069, ADR-158: the permission `retail.stocktake.count`, see_expected for `branch_manager` and `retail_supervisor`, `retail.stock.read` for `branch_manager`, the statuses `waiting` and `sent_back` with `sent_back_by`, `sent_back_at` and `sent_back_note`, `kept_app_number` on the lines, and the update guard widened), directly after `V164`, and `V166` is each savings record keeping the share and basis it was saved under (issue #1065, ADR-080 decision 7: the nullable `savings_rate_bp` and `savings_basis` on `retail_daily_savings`, NULL read as 5000 and after), directly after `V165`, and `V169` is an expense's Paid from (issue #1134, ADR-167: `paid_from` on `retail_expenses`, `cash` by default, `savings` or `bank`, with a CHECK), directly after `V168`, and `V170` is the evening close report (issue #1144, ADR-170: the `whatsapp` outbox channel, `notification_outbox_whatsapp_row`, `retail_evening_settings` and `retail_evening_reports`), directly after `V169`, and `V172` is the credit collector (issue #1151, ADR-179: `retail_reminder_consents`, `retail_credit_reminders` and `retail_credit_promises`), directly after `V171` (the reorder brain, #1150, merged), and `V173` is several photos per item and a photo per colour (issue #1196, ADR-184: `retail_item_photos`, each existing photo copied in as the first of its list), directly after `V172`, and `V175` is the weekly copy's email outcome with its error (issue #1226, ADR-187: the definer function `app_data_export_weekly_email_outcome`), directly after `V174` (#1211, merged), and `V177` is Ask BMS answering from the app map and the help gaps (issue #1242, ADR-189: `help_gaps`, the definer function `help_gaps_top`, and `app_map` in the question log's checks), directly after `V176` (the quotation line price reason, merged); `V177` and ADR-189 stay with #1251 (settled on its review), so the `wexp-data` branch's data export weekly costs migration and its ADRs, pushed with the same migration and ADR numbers, take the next free numbers after them; the merger renumbers at merge time if the order changes). `V183` is the low stock selling rule, Not selling lately and suggested minimums (issue #1289, ADR-203: `set_by_owner` on `retail_stock_minimums`, default false, backfilled true only where `updated_by` or an audit entry shows a person set it, and `retail_stock_quiet_hides`), directly after `V182` (other names, #1286, merged). A migration takes the highest number on main plus one at merge time; a number above one that is still unmerged is allowed only as one of the ordered claims listed here; a placeholder `V99__` is refused by `placeholder-migration-guard` and by the first job of `deploy.yml`. The retail analytics pass (issue #149) is reports only on existing data: no migration; its
  queries are in `scripts/db-bench/queries` (k01 to k15).
- **Built (trade 1 of 10, issue #191, ADR-033):** migration `V37` (`retail_branch_roles`, the permission
  `retail.branch_role.manage`, a backfill of role `both`); the tenant settings group `retail.capabilities`
  (eight flags, the `shop` or `trade` profile as a preset, all off by default, except `units`, which a new retail business starts with on since issue #630; the profile is the kind of business since issue #424, ADR-092) through a vertical-neutral
  core hook (`core.tenancy.ModuleSettingsGroup`, supplied by `retail.manifest`); `/me` now lists `modules`
  and `module_capabilities`; branch roles `store`, `shop`, `both` owned by `retail.stock` (`BranchRoles`,
  `RetailCapabilities`), enforced on sales only (422 `branch_role_forbids_sales`; restock and transfer are
  never role limited; a missing row and capability off both read as `both`); the sales screen follows the
  role and the menu follows the tenant's modules (issue #185). Since issue #371 (ADR-104, migration `V115`) the role `store`
  is the ADR-048 flag `sells_goods = false`: the role holds only `shop` or `both`, a Store reads as `store`,
  `BranchRoles.requireMaySell` and `branch_role_forbids_sales` are gone and every selling path answers
  `branch_does_not_sell` through `RetailBranchContext.requireSells`; `RetailStoreRoleFoldIT` proves the backfill. Deferred to the next slices: units, price
  lists, customer accounts, documents, purchasing, transfer receipt, returns, and an administrator screen
  for the flags and roles (the routes exist).
- **Built (trade 2 of 10, issue #192, ADR-033):** PWA only, no migration: the Retail settings screen (shop or trade
  profile, the eight feature switches, a review before saving, `If-Match` on the settings version), the branch roles
  screen, `SCREEN_CAPABILITY` so a screen of a capability is offered only while `/me` lists it, and a tour per
  capability that starts once when first enabled (branch roles built; the others arrive with their screens).
- **Built (trade 3 of 10, issue #193, ADR-033):** migration `V38` (the two-step transfer: it replaces the
  `retail_transfers` status check, entry-pair check, void-column checks and update guard, adds the receipt
  columns and `received_qty`, all expand only); with the `transfer_receipt` capability a transfer is
  dispatched (`in_transit`), then received (a shortage is stock shrinkage at the destination valued at the
  source cost) or cancelled; switching the capability off is refused while one is on its way; the reports
  `stock-by-location` (stores then shops, subtotals, stock in transit, combined total) and
  `transfers-in-flight` (built from the open dispatches, reconciled against retail transfer entries in
  account 1190 only, since lending shares it); the staff screens for stock by store and shop, the in-transit
  list and dispatch and receive (`docs/specs/retail-ui-notes.md`). One-step transfers are the default and
  unchanged. Deferred: the shortage in the daily profit report, and the rest of the ten slices.
- **Built (trade 4 of 10, issue #194, ADR-033):** migration `V39` (units of measure): `retail_product_units` (pack sizes of a
  product: a unit and its factor in base units), nullable unit columns on `retail_sale_lines` and `retail_purchase_lines`, the chart
  account 5120 `purchase_rounding`; routes `/retail/products/{id}/units`; `unit_id` on a sale line and a restock line, converted to base
  units exactly in `retail.sales` and `retail.purchasing` (`Quantities` holds the maths); stock, balances, reports and snapshots stay in base
  units; the CSV item import reads `pack unit` and `pack factor`; the sale and restock screens offer the item's packs and the item screen
  edits them while `module_capabilities` lists `units`. No permission added. The pack sizes capability is marked ready with its own tour
  (`capability-units`).
- **Built (trade 5 of 10, issue #195, ADR-033):** migration `V41` (price lists): `retail_price_lists`, `retail_price_list_items`
  (append-only apart from the one-time `valid_to`), `retail_customer_groups`, a group and a list on `retail_customers`, a list on
  `retail_sales`, and how the price was chosen on `retail_sale_lines`; permissions `retail.pricelist.manage` and
  `retail.pricelist.use` (administrators) and `retail.price.override` (every holder of `retail.sale.create`); routes
  `/retail/price-lists`, `/retail/customer-groups`, `/retail/prices/resolve` and `PUT /retail/customers/{id}/pricing`; the sale resolves each
  line on the server (`SalesPricing`: the sale's list, the customer's, the group's, then the quantity break, for a pack the piece's (ADR-246), then the retail price, strict
  lists refuse) and stores the resolved price, so a later list change never touches a sale; a typed price that differs is an override
  with a reason. The Price lists and Customer groups screens, the Credit buyers assignment and the sale screen's price notes show while
  `module_capabilities` lists `price_lists`, which is marked ready with its own tour (`capability-price-lists`).
- **Built (trade 6 of 10, issue #196, ADR-033):** migration `V44` (customer accounts): `credit_limit_minor` and `terms_days` on
  `retail_customers`, `retail_account_payments` (the receipt of a payment on account, reversed once, as a whole) and its append-only
  allocations to ordinary sale payments; permissions `retail.credit.manage` and `retail.credit.override` (administrators); routes
  `/retail/customers/{id}/account`, `/statement`, `/payments` and `/payments/{id}/reverse`, and `/retail/reports/customer-ageing`;
  a credit sale locks the buyer's row, refuses above the limit (or takes a reason from a holder of the override), needs a customer
  record, and takes its due date from the terms; the credit control report carries the limit; the cash book takes a payment on
  account in the receiving branch; the V14 guard of `retail_sales` lets `paid_minor` fall only inside the reversal of one named receipt and only by exactly what it allocated to the sale; a payment on account posts by system key (`cash_on_hand`, `mobile_money`, `bank`), like every retail posting, the till and the bank going to the accounts `cash` and `bank` are mapped to (ADR-105, #236). The Customer
  accounts page, the Customer ageing page, the account page (summary, take a payment, payments taken, statement), the Credit buyers and Credit control links
  and the sale screen's limit handling show while `module_capabilities` lists `customer_accounts`, which is marked ready with its own
  tour (`capability-customer-accounts`). The statement as a PDF is the documents slice.
- **Built (trade 7 of 10, issue #201, ADR-033):** migration `V45` (customer returns): `retail_sale_returns` (the numbered credit note, `CN` + branch code + six digits per tenant
  and branch) and `retail_sale_return_lines`, `retail_sale_settled_minor`, the chart account 4110 `sales_returns`, the permission `retail.sale.return` (administrators), and a new body
  for the `retail_sales` guard that also lets `paid_minor` fall inside the void of a named return (`bms.void_sale_return`, by exactly the credit it gave) without loosening the V44
  binding to a reversed receipt; routes `POST` and `GET /retail/sales/{id}/returns`, `GET /retail/returns`, `GET /retail/returns/{id}` and `POST /retail/returns/{id}/void`; a return
  of whole or partial lines in any unit (exact conversions), with a reason, restocked into a chosen branch or store or written off, credited at the price charged and costed at the
  sale line's snapshot, repaid in cash, mobile money or bank, or taken off a credit sale's balance (the rest in money); numbered, idempotent, audited, voidable by reversal, and above the
  tenant's `retail_sale_return` approval threshold a maker-checker action; the daily profit, the sales analysis, the margins, the dashboard, the evaluation, the cash book and the
  statement net it on the day of the return. The Customer returns page, the Take goods back form, the credit note view and the Return goods link on an open sale show while
  `module_capabilities` lists `returns`, which is marked ready with its own tour (`capability-returns`). The credit note PDF is the documents slice.
- **Built (trade 8 of 10, issue #197, ADR-033):** migration `V46` (optional documents): `retail_document_prefixes`, `retail_document_series`
  (a counter per tenant, type and branch, taken under a row lock in the transaction that writes the document, with a guard so it only
  rises by one), `retail_quotations` and its lines, `retail_documents` (append-only, with the JSON snapshot of everything the document shows),
  the four new kinds in the `documents.doc_type` check, and the permission `retail.document.issue` (administrators); routes
  `/retail/sales/{id}/documents`, `/retail/transfers/{id}/documents`, `/retail/documents`, `/retail/document-series`, `/retail/quotations`
  (create, cancel, convert to a sale and its invoice) and `/retail/customers/{id}/statement/pdf`; the invoice, delivery note, quotation and the
  customer statement as PDFs through the ADR-034 renderer (the first three stored once from the snapshot, numbered `INV-HQ-000001`, a failed render
  leaves a numbered document that renders on the next request, the statement never stored); documents are an after-step: a sale, a transfer and a
  restock never read or wait for one, and with the capability off no route, menu entry or response field exists. The Documents screen (with the
  Document numbers), the Quotations screen, the Make invoice and Make delivery note buttons on a sale and on a stock move, the statement PDF on the account page
  and the tour show while `module_capabilities` lists `documents`, which is marked ready with its own tour (`capability-documents`). A void document is served only as a version with a VOID banner. A credit note has one number, the return's (V45), and
  `POST /retail/returns/{id}/document` renders it as the credit note PDF under that number.
- **Built (trade 9 of 10, issue #198, ADR-033):** migration `V47` (optional purchasing): eleven tables (`retail_purchase_orders` and lines,
  `retail_goods_receipts` and lines, `retail_supplier_bills`, lines and entries, `retail_supplier_payments` and allocations,
  `retail_purchasing_settings`), the chart accounts 2110 `goods_received_not_invoiced` and 5130 `purchase_price_variance`, and the
  permissions `retail.payable.manage` and `retail.purchase.approve` (administrators); routes `/retail/purchase-orders`,
  `/retail/goods-receipts`, `/retail/supplier-bills`, `/retail/supplier-payments`, `/retail/suppliers/{id}/unbilled-receipts` and
  `.../open-items`, `/retail/reports/supplier-payables` and `/retail/purchasing/settings`. A purchase order is numbered per tenant and
  branch, a draft until it is sent (under a tenant threshold the send is a maker-checker action, `retail_purchase_order`); goods are
  received into a chosen branch or store, against an order (partial, over-receipt tolerance) or blind, through the restock's
  primitives, posting inventory against goods received not invoiced; a supplier invoice is matched by line to received lines (the
  share of the receipt cleared, the price variance posted, a reason above the tolerance, never more quantity than was received); a
  supplier payment is allocated to open invoices and credit restocks (cash is a cash-out of the till in the cash book) and reversed
  as a whole; the payables report ages what is owed on the business day. The plain restock and everything else are unchanged with the
  capability off. The Purchase orders, Goods received, Supplier invoices, Supplier payments and What you owe suppliers pages, and the purchasing tolerances on Retail settings, show while
  `module_capabilities` lists `purchasing`, which is marked ready with its own tour (`capability-purchasing`). Deferred: the supplier
  credit note and landed cost (issue #199), the purchase order PDF.
- **Built (trade 10 of 10, issue #199, ADR-033):** migration `V48` (landed cost and supplier credit notes): eight tables (`retail_landed_costs`,
  `_charges`, `_lines` and `_entries`; `retail_supplier_credits`, `_lines` and `_entries`; `retail_receipt_holds`), the stock movement kind
  `return_to_supplier` (the two movement checks replaced `NOT VALID`, behind a five second `lock_timeout`) and the setting
  `require_costing_before_sale`; no new permission (`retail.payable.manage`), no new chart account; routes `/retail/landed-costs` (create, preview,
  list, get, void), `/retail/supplier-credits` (create, list, get, void) and `/retail/goods-receipts/{id}/release-hold`. A landed cost spreads the
  charges of one payee over received lines by value, quantity, weight or typed amounts in exact integers (largest remainder, deterministic ties),
  posts the share for goods still on hand (first in, first out) to inventory and the share for goods already sold or moved to cost of goods sold,
  moves the product's cost only while the receipt is its latest cost event, and creates the payee's invoice as a supplier bill of kind
  `landed_cost`, paid and aged like any other. A supplier credit note is against a supplier invoice that stands: goods sent back (stock out,
  inventory and purchase price variance) or a price adjustment, never above what the invoice leaves to pay. Both are voidable with the guards of
  a bill. The Landed costs and Supplier credit notes pages, the hold on a receipt and the costing switch show while `module_capabilities` lists
  `purchasing`. Unapplied credits to spend later and a cash refund from a supplier are deferred.
- **Spec (units and packs, issue #512):** `docs/specs/units-packs-and-costing.md` sets the model for packs, buying and selling in packs, profit per piece, the glossary, item codes from the category and shop barcodes, with the owner's decisions (D14, D16, D22 to D26, D32) and the build order. Read it before changing units, packs, costing, item codes or barcodes.
- **Built (profit from the average buying price per piece, issue #523, owner decision D22, ADR-079):** migration `V94`
  (`retail_stock_balances.avg_cost_minor`, backfilled from each product's cost, a row inserted without one starting at the product's cost by trigger; `retail_cost_spreads`, the part of
  a landed cost or price credit line each branch's average took, so its void takes back the same parts). `StockLedger` keeps each branch's moving weighted
  average per base unit under the balance row's lock: a movement at another cost than the average re-averages it (restock, goods
  received, transfer in at the source's average, customer return, sale void, the void of a restock or receipt taking its units out
  at their own cost), a movement at the average leaves it (sale, usage, damage, count, correction, transfer out), the remainder posts
  per branch to purchase rounding (source `retail.average_cost`), a void that would leave a negative average is refused (422
  `average_cost_negative`); `StockLedger.averageCost` and `revalue` (landed cost and supplier price credits). Sale lines snapshot
  the branch average; every valuation reads it; `retail_products.cost_minor` is the last price paid, shown as Last paid. No route,
  permission or response field added. Tests: `RetailAverageCostIT`, `RetailLandedCostIT`, `QuantitiesAverageTest`, `MigrationOrderIT`, `RlsIsolationIT`.
- **Built (items are added inside a category and the item code is made from it, issue #493, owner decisions D14 and D16, ADR-081, FR-RET-70):**
  migration `V96` (the next number after `V95`, merged): `retail_categories.code_prefix` (2 to 4 capital letters, unique per business, suggested from the name by
  `bms_category_prefix_base` and `bms_suggest_category_prefix`, backfilled oldest first, filled by a trigger when an insert leaves it out) and
  `code_next`; `bms_next_item_code(category_id)` locks the category row and returns `PREFIX-0001`, the next number no item holds. `POST /retail/products`
  takes `code` as optional (blank means the category's next code; a typed code was kept until #562, which refuses it); `POST` and `PATCH /retail/categories`
  take `code_prefix` (409 `duplicate_category_prefix`); `GET /retail/categories/prefix-suggestion`; a category carries `code_prefix` and `next_code`; the
  CSV import fills blank codes (or a missing code column) from each row's category on apply. Existing items and codes are untouched; moving an item to
  another category (its own form, audited) keeps its code. Screens: Categories shows each code start and opens the category page
  (`/staff/retail/catalogue/categories/$categoryId`, tour `page-category`): its items, Add an item with the category fixed (no dropdown) and Change the
  code start; the field is Item code everywhere (D16); on the Items page the category comes first. No permission added. Tests: `RetailItemCodesIT`,
  `MigrationOrderIT`, `catalogue-category.dom.test.tsx`, `catalogue-names.dom.test.tsx`, `tours-retail-cash.test.tsx`.
- **Built (the app always makes a new item's code, issue #562, owner decision of 25 Oct 2026, ADR-081 as amended, FR-RET-70):** no
  migration. Every new item gets its category's next code from `bms_next_item_code`: the item form in a category, Add an item on
  Items, the new item on Buy stock and Count stock, and Add an item with sizes and colours (the base code is the category's next
  code, each size `BLB-0007-03M-BLUE`). The CSV import keeps a file's codes (blank ones made) unless Let the app make the
  codes is ticked (`make_codes=true`, owner decision D45, unticked by default), when every row's code is made. A typed code is refused with 400 `item_code_made_by_app` (field problem `not_allowed`): `code` on
  `POST /retail/products`, `base_code` on the family create and joins, a size line's `code`, and on `PATCH /retail/products/{id}` a
  `code` other than the item's own. Existing codes never change. Screens show the code as text ("Item code: BLB-0007, made by
  the app"; on edit "It never changes."), never an input; the new category form shows the code start the app makes and asks
  for none (it changes on the category's page). No permission added. Tests: `RetailItemCodesIT`, `RetailVariantsIT`,
  `VariantGridTest`, `catalogue-category.dom.test.tsx`, `new-item-here.dom.test.tsx`,
  `catalogue-variants.dom.test.tsx`, `catalogue-import.dom.test.tsx`, `design-guard.test.ts`.
- **Built (one category picker, issue #578, FR-UXN-10):** PWA only, no migration, no API change. `CategoryPicker`
  (`frontend/src/areas/staff/retail/category-picker.tsx`) replaces the category select of Add an item, the item form, Buy stock's
  and Count stock's new item, the sizes and colours forms and the Items and Stock filters: a full height Sheet on a phone and a
  `@radix-ui/react-popover` list on a wider screen, with a search over any part of the name, Add a new category for
  `retail.catalogue.manage` (name only; the code start is the app's, from `prefix-suggestion`), the new one chosen at once with a
  dark toast, and `No category called "X". Add it?`. Tests `category-picker.dom.test.tsx`; other tests choose a category
  with `chooseCategory` (`frontend/src/test-utils/category-picker.ts`).
- **Built (find items on a phone, issue #690, FR-UXN-13):** PWA only, no migration, no API change (Items now passes the
  existing `branch_id` of `GET /retail/products` for a reader of that branch's stock). Items and My stock put the search and a
  row of category chips first (`frontend/src/areas/staff/retail/phone-find.tsx`), sticky under the top bar on a phone; a chip
  sets the page's category filter and is remembered per page; My stock starts with Items and Categories; a phone item row
  opens the item; digits that are a known barcode find its item; a search nothing narrowed that finds nothing offers Add it,
  which opens Quick add with the name. Tests `phone-find-state.test.ts`, `phone-find.dom.test.tsx`,
  `layout/shop-lists.layout.test.ts` (since #1402).
- **Built (Refresh is a visible button in the top bar again, issue #631, FR-UXN-11):** PWA only, no migration, no API change.
  `RefreshButton` sits in `StaffBar` just before Search on every staff screen, named Refresh, its icon alone below 720px, and
  is gone from the person menu (`TopMenu`). Below 430px the bar's controls touch, each exactly 48px, so the branch name stays
  readable (`layout/header.layout.test.ts`). The three welcome tours gain a Refresh step on the `refresh` anchor. Tests
  `top-bar.dom.test.tsx`, `refresh-button.dom.test.tsx`, `model.test.ts`.
- **Built (a buying pack's size per delivery, issue #554, owner decision D23, ADR-082, FR-RET-72):** no migration. A restock line and a
  goods received line in a pack take `pack_size` (how many base units each pack held in this delivery, at least 1), kept in the line's existing
  `unit_factor`; stock, the cost per base unit and the branch's average (ADR-079) use it, and every later reading of the line (voids, supplier
  invoices, goods sent back) already converts with it. `use_from_now_on` also makes it the pack's usual size, audited, under the product row lock
  before any balance row, and needs `retail.catalogue.manage`. Goods received against an order line in a pack count packs whatever each held
  (`received_unit_qty` and `base_unit` on the order line). Selling and scanning keep the usual size. Screens: How many pieces in each carton? on Buy
  stock and Goods received, required, with Use 30 from now on. Tests: `RetailPackSizePerDeliveryIT`, `pack-size-per-delivery.dom.test.tsx`,
  `scan.dom.test.tsx`.
- **Built (selling packs with their own prices, issue #624, owner decision D23, ADR-099, FR-RET-78):** migration `V110` (directly after
  `V109`): `retail_product_units.purpose` (`buy`, `sell` or `both`, `both` for every existing pack) and `sell_minor` (the selling price of one
  pack, null for the piece price times the size; none on a pack only for buying). A walk-in sale, the Sell picker, a scanned pack barcode, a
  quotation, a customer order and `/retail/prices/resolve` take the pack's own price when no price list prices the line
  (`SalesService.walkInPrice`); price lists still win. The sale's below-cost check is unchanged (the line against its pieces times the
  branch's average, ADR-079); the pack responses add `suggested_sell_minor` and, for `retail.profit.read`, `below_cost` against the item's
  average. A pack only for buying is refused on a sale (`unknown_pack_unit`, a clash offline) and a pack only for selling on Buy stock, a
  purchase order and goods received. Setting a pack's price, or changing the size of a pack that has its own price or making it buy only,
  needs `retail.price.edit`; `V110` also adds the index `retail_stock_balances_product_held` for the item's average. Edit item shows the packs in one table (pack, size,
  selling price, the piece first) with Change opening a sheet (size, Used for, Selling price of one pack with the suggestion). Help: How do I
  sell in a box and in pieces at different prices?. Tests: `RetailSellingPacksIT`, `selling-packs.test.tsx`, `corpus.test.ts`.
- **Built (buy on credit, what I owe suppliers, pay a supplier, issue #557, owner decision D15, ADR-084, FR-RET-73):** migration `V97` (the next
  number after `V96`): the `retail_purchases.payment_method` check takes `mobile_money` (posted to the `mobile_money` account, never the till).
  No second payable system: the V47 supplier payments, open items and payables report are reused and no longer need the `purchasing`
  capability (`retail.payable.manage` still; purchase orders, goods received, invoices, landed costs, credit notes and the purchasing settings
  stay behind it). A payment takes `paid_on` (today when absent; never in the future, 422 `future_date`), posts and leaves the till on that
  day, and pays only what was owed on it (422 `after_payment_date`, `payment_exceeds_open`). `GET /retail/suppliers/{id}/statement` (opening,
  each credit restock, invoice, credit note, payment, void and reversal with the running balance, closing; scoped like the payables report).
  Screens: How is it paid? on Buy stock (a supplier on every purchase, asked last since issue #1045), What I owe suppliers under the Money tab (total, Pay and Statement per supplier),
  Date paid on Pay a supplier, the supplier statement (`/staff/retail/suppliers/$supplierId/statement`, shared as text; tour
  `page-supplier-statement`; the four payment and payables tours are version 2 for owners without the capability). Tests: `RetailBuyOnCreditIT`,
  `RetailTradePurchasingIT`, `buy-on-credit.dom.test.tsx`, `capabilities.test.tsx`, `tours-retail-purchasing.test.tsx`.
- **Built (go-live hardening: one staff phone per business, no recorded links in production, issues #323 and #324, ADR-085,
  FR-IAM-01):** migration `V98` (the next number after `V97`): the partial unique index `users_staff_phone` on `users (tenant_id,
  phone_e164)` for invited and active staff, so two invitations at once cannot make two staff users with one phone; the refusal
  (and the same race on `users_staff_email`) is 409 `duplicate_phone` or `duplicate_email`, as the application check answers.
  V98 first counts existing shared phones and, if any, stops with the business ids and the count (never the phone), changing
  nothing and never deleting a user; the manual fix is `docs/runbooks/staff-duplicate-phones.md`. `RecordingNotifier`, which
  keeps sent messages and their one-time links in memory, is now a bean of the dev and test profiles only; every other profile
  (`server` on staging and production) gets `LogOnlyNotifier`, which keeps nothing and logs only the template and the masked
  recipient. The sign-in flow is unchanged. Tests: `StaffPhoneUniqueIT`, `NotifierProfileIT`.
- **Self-onboarding, build step 1 (issue #89, ADR-024):** migration `V23` with
  `onboarding_applications` and `notification_outbox`, reached only through definer functions;
  the public sign-up and applicant page; the operator portal on the platform host (operator
  sign-in, applications queue, Activate through `TenantProvisioning`, messages not sent); the
  outbox sender job with SMTP and Telegram senders, off until their `BMS_SMTP_*`, `BMS_MAIL_FROM`
  and `BMS_TELEGRAM_*` variables are set.
- **Built (increment 5, issue #108, ADR-026):** migration `V29` (schedule items, loan transactions,
  repayment allocations); disbursement with the `loan_disbursement` approval action and fee
  handling; schedules from the disbursement date; repayments allocated by R-ALLOC with overpayment
  credit; payoff quote; reversal with re-allocation (`repayment_reversal`); automatic closure;
  write-off (`loan_write_off`) and recovery; every money event posting through `post_entry` with
  receipt and voucher numbers; the staff loan screens (`docs/specs/lending-ui-notes.md`); and the
  `seed-lending` command for a fabricated staging loan book (`docs/runbooks/seed-lending.md`).
  Deferred: waivers, collections and the reminder SMS (increment 6, pull requests #271, #272 and #290; the arrears job
  and penalties are #270, migration `V81`), import (7), reports and the
  receipt, voucher and statement PDFs (8 and a documents follow-up).
- **Built (Edit a sale, issue #1010, ADR-044 decision 7, FR-RET-04; the owner's ask of 4 Dec 2026):** migration `V157` (directly after `V156`):
  `retail_sales.replaces_sale_id` (composite foreign key, unique where set) and `money_day` (the day of the edit), kept as written by the trigger
  `retail_sales_edit_guard`. `POST /retail/sales/{sale_id}/edit` (`Idempotency-Key`; `retail.sale.void` and `retail.sale.create` at the branch, no permission
  added) voids the sale as the void does and records a corrected sale by `SalesService.record` in one transaction: it keeps the original's `sale_date`
  (so the sale reports and the profit of that day show the corrected price) and its stock movements, journal entries and cash book money are dated
  today, so a counted day is never rewritten (`JdbcCashSales` and the shop Home takings count a replacement on `money_day`; there is no separate
  corrections line, the money shows in today's takings and voids). The replacement keeps the original's seller (`created_by`) and, on a line the edit
  leaves alone, how it was priced (source, override reason, who changed it); the void names the editor. It needs no `retail.entry.backdate`. Refused as the void is
  (`sale_voided`, `sale_has_payments`, `sale_has_returns`, `sale_written_off`, `order_fee_paid`) and for a sale made from an order, an imported sale, a sale
  whose void asks for approval (ADR-091) and a credit sale's way of paying; `nothing_changed` too. Audit `retail.sale.edited`. The PWA: Edit this sale on an
  opened sale (`edit-sale.tsx`, `edit-sale-state.ts`), "Replaced by" and "Replaces" on the sale, the welcome tour's fix a sale step (version 32).
  Tests: `RetailSaleEditIT` (a banked day is not rewritten, no backdate permission needed, the seller kept, the price override kept, the credit limit,
  the imported and written-off refusals, the three constraints validated), `RetailSalesKeyPerPersonIT`, `IdempotencyCallersTest`, `edit-sale-state.test.ts`, `edit-sale.dom.test.tsx`, `layout/edit-sale.layout.test.ts`.
- **Built (minimum profit by cost band, issue #1022, ADR-020 decision 5 as amended; the pilot shop's owner's rule of 5 Dec 2026):** migration `V158`
  (directly after `V157`): `retail_profit_bands` (tenant scoped, forced RLS: from a cost per piece to the minimum profit per piece the business
  asks for) and `retail_profit_band_settings` (the version `If-Match` protects, created lazily on the first save); seeded for the pilot shop's tenant
  (by its slug) with the owner's bands, empty for every other tenant (today's rule, above cost). `bms_retail_profit_floor(cost_minor)`,
  a plain SQL function (never `SECURITY DEFINER`), is the one floor every caller reads: it answers null (no band for this cost: the caller keeps
  the old "strictly above cost" rule, at whatever level it compares) or the floor, cost plus the band's minimum profit (equal to it allowed,
  below refused). Replaces the simple "not above cost" test in `SalesService.priceLines` (Record sale and Edit this sale, which already shares
  that code) and in the price list `below_cost` flag (`PriceListRepository`); `retail.price.below_cost` (migration V13) is unchanged, still
  bypassing the floor after a clear confirm on the screen, never silently. A pack line is judged on its line total against the cost of its
  pieces plus the minimum profit per piece times the pieces, never the rounded price per base unit. New: `POST /retail/sales/price-floor-check`
  (`retail.sale.create` at the branch, rate limited), the live yes or no check the Sell screen and Edit this sale call debounced about 300ms
  while a price is typed, answering `{ok}` only, the same shape whatever permission the caller holds, never the cost; offline or unreachable,
  the screen says nothing, as an offline clash already behaves. `GET`/`PUT /retail/settings/profit-bands` (`retail.price.edit`, the permission
  of any other price change; `If-Match`; 422 `profit_bands_gap` or `profit_bands_overlap`; audited) is a new Retail settings block
  (`profit-bands.tsx`). The Sell screen shows the red field error under the Selling price box at once ("The selling price is too low. It must
  be above the buying price.", no cost shown); a seller without the permission cannot record it (the button explains "Fix the price on N
  lines" and scrolls to it); a holder of `retail.price.below_cost` sees the same message but confirms once more ("Sell below the buying price
  anyway"). The live check is per line, keyed on that line's own content, so editing one line on a multi-line sale re-asks only that line, never
  shows a stale answer once disabled (offline, say), and a holder of `retail.price.below_cost` is blocked the same as a failed line while the
  check is still settling, so they cannot tap Record sale or Save inside the debounce window and skip the confirm. `PricingLookup.profitFloorMinor`
  reads the function's result with `.optional().orElse(null)`, not `.single()`: the function legitimately answers null for every tenant but the
  seeded one, which `.single()` (Spring's `DataAccessUtils`) refuses, so every sale and the live check answered 500 until this was caught. The
  seed toggles `FORCE ROW LEVEL SECURITY` off and back on `retail_profit_bands` for the insert when the migrating role lacks `BYPASSRLS`, as V94,
  V103 and V109 already do; the literal tenant slug follows V75's own precedent, and an applied migration never changes, so `client-name-guard` skips
  both files (ADR-224); no new migration names a client. No permission added. Tests: `RetailProfitBandsIT` (every band edge, a
  pack line, an empty table, an overlapping or gapped table refused, the live check's shape the same for every permission, never a cost),
  `sale-price-floor.dom.test.tsx`, `profit-bands.dom.test.tsx`, the floor tests added to `edit-sale.dom.test.tsx`, `layout/price-floor.layout.test.ts`,
  `layout/edit-sale-floor.layout.test.ts`, `layout/profit-bands.layout.test.ts`.
- **Built (named minimum profit band sets, issue #1064, ADR-020 decision 5 as amended again, FR-RET-116; the pilot shop's owner's requests of 11
  and 12 Dec 2026):** migration `V163` (directly after `V162`, expand only): the rows of `retail_profit_bands` stay as the general
  bands (`band_set_id` null), and `retail_profit_band_sets` (Cables, Wholesale) sit beside them, attached to categories
  (`retail_profit_band_set_categories`) and price lists (`retail_profit_band_set_price_lists`), one set per category and per list.
  `bms_retail_profit_band_set(product, price_list)` resolves the price list's set (only for a line priced from that list; since #1787 a list without one is held to the cost), else the category's, else the general bands, and
  the three argument `bms_retail_profit_floor(cost, product, price_list)` is what every caller reads (the sale and the offline clash
  in `SalesService.priceLines`, the live check, `PriceListRepository` below_cost); the one argument form reads the general bands only.
  `GET`/`PUT /retail/settings/profit-bands` adds `sets` (absent on a PUT leaves them alone), same `If-Match` version and audit entry,
  `retail.price.edit`. The live check takes `price_list_id` and answers `{ok, rule, lowest_price_minor?}`, the figure only to a caller
  with `retail.profit.read`; a refused sale says "The selling price on line N is too low. The lowest price allowed is UGX X." to a
  cost reader and "...is below the minimum profit set by the owner." to anyone else, the old "above the product's cost" words only
  when no band applies. The PWA (`profit-bands.tsx`, `profit-bands-state.ts`, `price-floor-state.ts`): a derived "cost to" per band
  ("and above" on the last), set cards with category and price list pickers, rule aware words and confirm. Tests:
  `RetailProfitBandSetsIT`, `RetailProfitBandSetsMigrationIT`, `RetailProfitBandsIT`, `RlsIsolationIT` rows, `profit-bands.dom.test.tsx`,
  `profit-bands-state.test.ts`, `sale-price-floor.dom.test.tsx`, `edit-sale.dom.test.tsx`, `layout/profit-bands.layout.test.ts`.
  Follow-up (issue #1073): the live check also takes `customer_id` and `sale_date`, passes over a list the caller may not price
  from (no `retail.pricelist.use` and not the buyer's own or group's list, `SalesPricing.usable`), prices the list on the sale
  date (Edit this sale sends the sale's), and the Sell screen holds it while a re-price is in flight (`useFloorChecks(..., hold)`).
- **Built (a form saves over the record it opened on, issue #1436, ADR-221):** no migration. `useEditForm`
  (`frontend/src/app/ui/edit-form.tsx`) keeps the record as the form opened on it, sends only what was changed with that version, saves once
  more over the newest version when nothing the form shows has changed, and otherwise starts the form again with `ChangedMeanwhile`.
  Used by suppliers, customers and their prices, items, prices, items with sizes, a person's contact and roles, next of kin, savings
  products, a buyer's credit limit and terms, customer groups, names of categories, units and expense lists, approval rules, two-step
  sign-in, the business settings and the daily digest; `keepMine` for the long member and collateral forms, which merge instead of
  starting again. Where money or permission is decided (the loan application with `mergeApplication`; credit limit, approval rules and
  two-step sign-in with `useClash`, `app/ui/clash.tsx`) what was typed stays and the save waits until a value both changed is chosen.
  `already` takes an own save whose answer was lost as saved. `PUT /users/{user_id}/roles` needs `If-Match` and
  moves the person's version. **Every new edit form uses it**; `edit-form-guard.test.ts` fails one that does not. Tests:
  `edit-form.test.ts`, `retail/edit-forms.dom.test.tsx`, `users/edit-forms.dom.test.tsx`, `lending/edit-forms.dom.test.tsx`,
  `staff/edit-forms-settings.dom.test.tsx`, `TenantOwnerIT`.
- **Built (the app switches to a new version by itself when opened or come back to, issue #1519, ADR-088 decision 7):** PWA only.
  A version that arrives within 90 seconds of an opening or a return, with nothing touched, applies at once under one cover
  (`update-cover.ts`, `public/theme-init.js`); touched, it waits as #1031 says. What was typed on the page
  and not saved or left holds it, registered or not (`page-work.ts`), each piece of work for itself (#1651); the cover has a limit of 5 seconds (`COVER_MAX_MS`). A worker
  Chrome left waiting is asked again (`BMS_TAKE_OVER`), and `replacedByWorker` finds one nobody announced. Tests: `page-work.dom.test.tsx`, `auto-update.test.ts`,
  `auto-update.dom.test.tsx`, `update-cover.dom.test.ts`, `layout/switch-by-itself.sw.test.ts` (Chromium and WebKit, two builds, a rollback, 4G).
- **Built (Load the page again works offline, and a failed worker is no worker, issue #1433, ADR-088 decisions 5 and 6):** PWA only.
  Offline the button goes to the build saved whole on the phone when it is another than the page's (`otherBuildSaved`), else the
  notice says the phone is offline. A worker whose first install failed is registered again, once an hour at most, and the tab is told of new
  versions like a browser with none (`hasWorker`). Tests: `load-again-offline.dom.test.tsx`, `without-worker.dom.test.tsx`,
  `offline/offline-sw.test.ts` (the worker's own file: a release taken back reaches the phone).
- **Built (a browser with no service worker is told of a new version, issue #1425, ADR-088 decision 5, NFR-OFF-06):** PWA only,
  no migration, no API change. Chrome on an iPhone has no worker, so nothing ever told its open tab of a release.
  `frontend/src/app/without-worker.ts` has the updater's checks ask the web server for `/app-build.json` there; the same notice and
  safe moments follow. The server is asked again before the toast, and any touch, key or scroll since the safe moment calls the
  reload off. One automatic try for each build in a tab. In every browser the one-time link pages, the steps
  after the password and two-step set-up count as unsaved work, and a write sent outside `api` goes through `whileSending`. Tests: `without-worker.dom.test.tsx`,
  `layout/without-worker.sw.test.ts` (Chromium and WebKit, two builds).
- **Built (the app never restarts under a person's hands after a deploy, issue #1031, ADR-088 amended, FR-RET-103; the pilot shop's
  owner's report of 5 Dec 2026):** PWA only, no migration, no API change. `frontend/src/app/auto-update.tsx` no longer
  applies an update at a move between screens, nor from any other timer or unregistered event (a hung write's forced end, the
  one-reload-a-minute retry): once a new worker has taken over, a quiet persistent notice, "A new version is ready. It starts
  when you are not busy." (`docs/ui-rules.md` rule 32), stays up with an Update now button until the update applies at one of
  three safe moments, each gated by the existing unsaved-work and write-in-flight checks and by `isTyping()`, which reads a
  focused field's own content rather than merely whether it has the focus: the tab hidden or shown again (`visibilitychange`,
  either way), 3 minutes with no touch, key or scroll (`IDLE_MS`, reset by touch, key, scroll, pointer and mouse events on
  `document`), or the notice's own button, which says why it cannot go ahead yet instead of doing nothing. `startAutoUpdate`
  no longer subscribes to the router at all. The emergency reload of a screen file a deploy already replaced
  (`vite:preloadError` in `main.tsx`, and `RouteError` in `frontend/src/app/stale-app.tsx`, including its offline-then-online
  path) reloads by itself only when nothing on the screen is unsaved; with something unsaved both call the one shared
  `reportPreloadError`, which shows "This screen could not open." with its own button in the same notice as above (rule 32:
  built once, never a second one of a screen's own), still through the one-reload-a-minute claim, and the kept drafts
  (ADR-137) come back on it as before. The old build's own screen files staying servable after a deploy, the issue's other
  ask, was already built (ADR-078, issue #525); `deploy/tests/keep-assets-test.sh` is unchanged and still passes, and already
  runs in CI. The operations decision that merges now batch late at night outside shop hours is recorded in
  `docs/runbooks/deploy.md`. Six rounds of independent review found genuine code bugs, all fixed; a seventh and eighth
  round passed with none left; a ninth found a merge-introduced docs collision (a duplicate FR-RET-102 row and a
  dropped ADR-088 heading), now fixed, and a tenth passed with none left. Tests: `auto-update.test.ts`,
  `auto-update.dom.test.tsx`, `layout/app-update-notice.layout.test.ts`.
- **Built (fee and interest waivers, issue #265, the second half of FR-ARR-04; the owner's decision D50 of 26 Oct 2026, https://github.com/RincolTech-Solutions-ltd/bms-platform/issues/265#issuecomment-6410874637):** migration `V107` (directly after `V106`, #596; it adds the unique key `(tenant_id, loan_id, id)` on `lending_schedule_items` for the waiver's composite foreign key):
  `lending_item_waivers` (tenant-owned, forced RLS, append-only: one dated row per waiver of all or part of a schedule item's
  `fee` or `interest`, with the reason, the approval request, the maker and the checker as composite foreign keys) and the
  permission `lending.charges.waive_fee_interest` (the accountant and the tenant admin). `POST
  /lending/loans/{loan_id}/schedule/{item_no}/waive` `{component, amount_minor, reason}` (`lending.charges.waive_request`,
  `Idempotency-Key`; `ItemWaiverService`) is the existing `charge_waiver` approval: its checker also needs the accountant's
  permission (`WaiverAction.extraCheckerPermission`, so a branch manager is refused with 403 `permission_denied`), the
  threshold weighs everything waived on the loan (penalties, fees and interest) with the request, and a maker without the
  accountant's permission always waits (the rule is read once and passed to `Approvals.request(request, rule)`, ADR-091). A
  refusal on approval (the amount is no longer due) makes the request stale with its reason (ADR-091 decision 11). Principal
  is never waived (422 `principal_not_waivable`); a waiver is at most what is still due on its component (422
  `waiver_exceeds_due`, `nothing_to_waive`). The item's `fees_waived_minor` or `interest_waived_minor` carries it, nothing is
  posted (fees and interest are income only when paid), the statement and the receipts credit it on its date ("Fees
  waived", "Interest waived"), and a reversal's replay keeps it (`Servicing.Item.interestWaivers`, apart from the payoff
  rebate it recomputes; ADR-026 Watch for). The schedule rows carry `interest_outstanding_minor` and
  `fees_outstanding_minor`. Screen: Waive fee or interest on a schedule row of an active loan for whoever may ask
  (`waive-item.tsx`, `waive-state.ts`): fees or interest, the amount, why, then a review of the borrower, loan, item,
  amount, who asks and why before it is sent. Approvals names `charge_waiver` "Waive a penalty, fee or interest" and links
  the loan. Tests: `LoanServicingIT.frArr04_aFeeOrInterestWaiverIsMakerCheckerAndPostsNothing`,
  `frArr04_onlyTheAccountantsPermissionApprovesAFeeOrInterestWaiver`, `frArr04_theFeeAndInterestThresholdWeighsTheCumulativeTotal`,
  `frArr04_aWaiverNeverTakesPrincipalOrMoreThanIsDue`, `frArr04_aReversalKeepsTheFeeAndInterestWaivers`, `RlsIsolationIT`,
  `PermissionMatrixIT`, `waive-state.test.ts`, `waive-item.dom.test.tsx`.
- **First run and guided tours (issues #19 and #86, ADR-025):** accepting an invitation signs the
  user in; the PWA walks a new user through password, an optional second factor and recovery codes;
  role aware spotlight tours (`frontend/src/tour/`) start once and replay from Help, with per-user
  progress in `users.preferences` (`V31`). A new screen adds `data-tour` anchors and its steps. **Every staff route has a page tour, breadcrumbs and the cross links of issue #336** (a buyer name opens the buyer, an item its stock, a sale its documents and returns, a branch its stock, a total the rows behind it); a pull request that adds or renames a route changes `frontend/src/tour/` too (bump the version of a tour you change), or its body has a line `TOUR-EXEMPT: <reason>`, and `tour-guard` (`.github/scripts/tour_guard.py`, ADR-049) fails it otherwise.
- **Built (staff Users screen, issue #319):** PWA only, no migration, no API change: `/staff/users` (list with search, roles with branch,
  status invited, active or deactivated) and `/staff/users/new` (phone-first invite, role pick-list with plain descriptions, branch
  pick-list unless the role is the administrator). The one-time invitation link is shown once with Copy and Send on WhatsApp; resend,
  change roles and deactivate follow the existing `/users` routes. Visible to `core.users.read`, actions to `core.users.manage`; the
  `staffAdmin` tour flag is on (`docs/sdd/07-api-design.md` section 7.11.4, UI notes).
- **Built (forgot password, issue #320, FR-IAM-15, ADR-042):** migration `V62`: `user_password_resets` (RLS, the token as SHA-256 only, `self`, `admin` or `operator`, one hour, single use, a newer link revokes the older) and `password_reset` as a session revoke reason. `POST /auth/staff/password/forgot` always answers the same 202 after a 400 ms floor (20 an hour per address, 3 links an hour per account) and sends the link by email through the outbox (`identity.password_reset`); `POST /auth/staff/password/reset` sets the password under the invitation's rules, ends every session of the user, emails a notice, and signs in under the sign-in rules (a user with TOTP still needs the code; the reset does not clear the lock); `POST /users/{user_id}/reset-sign-in` (`core.users.manage`, a fresh authenticator code in the body, or the admin's own password when they have none enrolled) returns the link once to a tenant admin for an active user who is not a tenant admin and not themselves, and `POST /platform/tenants/{tenant_id}/users/{user_id}/reset-sign-in` does the same for a tenant admin, through the platform operator, with the operator's own fresh authenticator code (as the platform's `mfa/reset` now also needs); the tenant admin's route has the Users screen's Reset sign-in button (issue #339), the platform operator's route has the Business page's Make a reset link (issue #407); the user is emailed when a link is issued; no link by email for a user whose role or tenant actually requires a second factor not yet set up (two-step sign-in is optional; policy ticket #348). The sign-in page's Forgot password link, `/forgot-password` and `/reset-password`, and `resetUserSignIn(userId, credential: {totpCode?, password?})` in `frontend/src/api/sign-in-reset.ts`, which the Users screen's Reset sign-in button calls (issue #339: for an active person who is not an administrator and not oneself, with the code from the administrator's own authenticator app or their own password, the link shown once in the link box; `page-users` tour version 2).
- **Built (each shop can have its own logo, issue #461, FR-BR-09, ADR-068):** migration `V85` (`branches.logo_document_id`, a
  `core.tenant` document with the branch id; foreign key on tenant and document). `PUT` and `DELETE /api/v1/branches/{branch_id}/logo`
  (`core.branches.manage`, the rules and processing of the business logo through `BrandingService.LOGO`, audited
  `core.branch.logo_changed`) and the public `GET /api/v1/branches/{branch_id}/logo` (the headers of `/branding/logo`); `logo_url` on
  the branch and on each branch of `/me`. `Letterheads.forBranch` and `forBranchCode` put the shop's logo on that shop's retail
  documents and loan documents, else the business logo (also when the shop logo's file cannot be read). The Branches set-up has an
  upload and remove control per shop; the shop's logo shows beside the branch picker in the staff bar and on the sale screen header, and
  the shop in use is shown with its logo (else the business logo, else no image; an empty space of its size while it loads) beside its name at the top of the side menu and the
  phone drawer (`CurrentShop` in `frontend/src/areas/staff/branch-picker.tsx`). The app icon, the tab icon and the manifest keep the
  business logo (ADR-066). Tests: `BranchLogoIT`, `LoanServicingIT`, `RlsIsolationIT`, `frontend/src/areas/staff/branches/branches.dom.test.tsx`,
  `branch-picker.dom.test.tsx`, `side-menu-shop.dom.test.tsx`, `frontend/src/app/branding.test.ts`.
- **Built (the installed app uses the business's logo, issue #446, FR-TEN-08, ADR-066):** no migration, no permission. Public
  `GET /api/v1/branding/app/manifest.webmanifest` (the business of the host: `id` and `start_url` `/staff`, its display name, a 12
  character `short_name` cut by grapheme clusters at a word boundary when one is 6 or more in, its theme colour) and `GET /api/v1/branding/app/{icon}` (`icon-32.png` for the tab, `icon-192.png`, `icon-512.png`, the two maskable ones
  and the 180 px `apple-touch-icon.png`, drawn from the logo on the theme colour with Java2D in `core.tenancy` `AppIcons`, cached by logo,
  colour and size per business, rendered once under concurrent misses, a render failure logged once and served as the BMS icon); the BMS
  icons under `/icons/` where there is no logo or it cannot be drawn, and the BMS manifest on a host that is no business (the manifest
  and the six icon paths are the exact paths `TenantResolutionFilter` lets through without a tenant). `index.html` links both; vite-plugin-pwa runs with
  `manifest: false`; the shell sets `apple-mobile-web-app-title` to the same short name. An iPhone keeps the icon it took at Add to Home
  Screen. The BMS icon in every size is made from `frontend/scripts/app-icon/bms-icon.svg` by `node scripts/app-icons.mjs` (issue #1702): never edit
  `public/icon.svg` or `public/icons/` by hand, and raise `BMS_ICONS` in `AppManifestController` with a new drawing. Tests: `app-icons.test.ts`, `AppManifestIT`, `AppManifestShortNameTest`, `app-manifest.test.ts`, `branding.test.ts`, `app-title.dom.test.tsx`.
- **Built (referral links and commission tracking, issue #464, FR-REF-01 to FR-REF-08, ADR-069):** migration `V88` (directly after
  shop logos `V85`, offline sales `V86` and barcodes `V87`, all merged): `referral_codes` (a code per business from a trigger on `tenants`, backfilled; letters of
  the slug and two characters without 0, 1, I or O), `tenant_referrals` and `referral_commission_lines` (forced RLS on the
  **referrer**, SELECT only for `bms_app`, never deleted, a line paid once), the closed platform tables `referral_commission_rules`
  (append-only) and `referral_settings` (the default rule; `V88` seeds the product owner's default, 10% of each payment for the first 12 paid months, no cap, ADR-069 decision 14, only when none is set), two columns
  on `onboarding_applications`, the definer functions, and the permission `core.referrals.read` (tenant admin, so the Owner). New
  module `core.referrals` with the port `Referrals`. The sign-up takes `referral_code` (422 `referral_code_unknown`), Activate makes
  the referral; `POST /platform/tenants/{id}/payments` adds the commission line from the rule in force (a percent for the first N
  paid months with an optional cap, a fixed first payment amount, or a fixed amount per paid month for N months; the override of a
  referral, else the default) with a snapshot of the rule. Operator routes: `GET /platform/referrals` (filters referrer, status,
  commission due or paid), `/export` (CSV), `/{id}`, `PUT /platform/tenants/{id}/referrer` (422 `referral_self`), the default rule,
  a referral's rule, manual lines, reversals and paid marks, each with a reason and audited; the app never pays. Tenant route
  `GET /referrals`. The PWA: Referrals under Business set-up (`/staff/setup/referrals`: the link, Copy, Share on WhatsApp, the list
  with status and money; tour `page-referrals`), and Referred by on the sign-up, filled from `?ref=`. The operator portal has no
  referrals screen yet (the API is complete). After the review (ADR-069 decisions 9 to 13): the months used count the payments
  since the business's first referral, one at a time under the subscription lock, leaving out `currency_differs` and refunded ones
  (kept in the closed `referral_payment_outcomes`); a percent is rounded half up; a sign-up whose applicant is an Owner or administrator of the
  referrer drops the code quietly with the usual 202 (checked again at Activate, audited `platform.referral.refused_self`); a typed line needs an
  Idempotency-Key; the referrer and rule PUTs need the operator's `totp_code`; a reversed unpaid line is not paid (409
  `commission_line_reversed`); statuses `suspended` and `cancelled`; the
  referrer's status worked out at every read (`referrer_status`, `referrer_inactive` on every line) and a paid mark while it is
  suspended or cancelled is 409 `referrer_inactive` unless confirmed; a returning applicant's code
  goes on the open, still submitted application without a referrer. Tests: `ReferralsIT`, `ReferralServiceTest`,
  `RlsIsolationIT`, `MigrationOrderIT`, `PermissionMatrixIT`, `referrals.dom.test.tsx`, `referral-code.dom.test.tsx`.
- **Built (an unfinished new member or loan application is kept on the phone, issue #1013, ADR-137):** PWA only, no migration, no API change.
  `frontend/src/areas/staff/lending/kept-form.tsx` keeps the draft of the new member form and the new loan application form in
  `localStorage` per business address, person and form (`bms-kept-form:<host>|<user id>:<form>`), about half a second after the last key,
  when the page is hidden or closed and when the form closes; when the form opens again within 24 hours it offers it ("You have an unfinished
  new member from 14:32. Continue or start again?") in place of the form. Photos are not kept (the offer says so), nor is any password or
  code, nor the shared phone tick. The draft is removed on save, on Start again, on sign-out (`dropKeptFor` in `staff/route.tsx`) and after
  24 hours, and the open form registers unsaved work (`useUnsavedWork`), so the app's own update no longer reloads under it; it reuses the
  money forms' `DraftStore` and not the offline outbox. Tests: `kept-form.test.ts`, `kept-form.dom.test.tsx`, `application.dom.test.tsx`,
  `layout/kept-form-offer.layout.test.ts`.
- **Built (retail sales offline, issue #458, FR-RET-67, NFR-OFF-07, NFR-OFF-08, ADR-067):** migration `V86` (main has `V80` to `V84`
  merged; agreed order: `V85` shop logos #465, `V86` this, `V87` barcodes #470, `V88` referrals #467, `V89` existing loans
  #475, `V90` modules #474, `V91` the data download #478, payments #315 and #318 after `V91`): `client_sale_id` (unique per tenant),
  `occurred_at`, `recorded_offline` and `request_hash` on `retail_sales`, kept as written by a trigger; `retail_sale_clashes`;
  `retail_offline_failures`; `retail_offline_waiting` (sales other people left queued on a shared phone, in short);
  the permission `retail.offline.resolve` (administrators and the Supervisor). `POST /retail/sales` takes them optionally: a client sale id
  already recorded by the caller with the same request is answered as a replay after the key expired too (another request 422
  `client_sale_conflict`; the id of a discarded failure 422 `offline_sale_discarded`); the sale is dated the day it happened, five minutes
  of clock skew allowed; a sale recorded offline records short stock (the balance may go negative), an item or a pack switched off, a saved
  price that changed (kept as charged, an override naming the offline sale), a typed price the online rules would not take
  (`price_typed`), a price not above cost and a phone clock ahead or behind as clashes instead of refusing, and pushes
  `retail.sale_clash` to the branch's holders of `retail.offline.resolve`; never a credit sale. Routes `/retail/sale-clashes` (list,
  resolve with a note), `/retail/offline-failures` (report up to 64 KB, mine, list, retry, discard with an audited reason; never by
  the person who made the sale) and `/retail/offline-waiting` (a phone's summary, the managers' list). The PWA
  (`frontend/src/offline/`): the catalogue copy and the outbox per business host and person in IndexedDB, the sale screen offline with a
  provisional receipt, a sync engine (one at a time, oldest first, backoff, stops on an expired session, reports refusals), the dot
  with the count in the staff bar and its sheet, sign-out that asks while sales wait, and the app opened offline with the last profile.
  Lending is unchanged and never cached. Tests: `RetailOfflineSalesIT`, `PushPublishersIT`, `outbox.test.ts`, `sync-engine.test.ts`,
  `catalogue.test.ts`, `offline-sale.dom.test.tsx`, `sync-status.dom.test.tsx`. Notes: `docs/specs/retail-ui-notes.md` (Sell offline).
- **Built (reading offline, issue #763, NFR-OFF-09, ADR-116):** PWA only, no migration, no API change. `frontend/src/offline/read-cache.ts`
  keeps the last loaded answers of an allowlist of retail reads (Home and Retail summaries, sales of the last 30 days and older
  credit still owing, stock, customers who owe and their accounts, past usage, Download my data and non-lending report runs) in
  the `bms-offline` store (`kv`, `reads:<host>|<user id>`), capped at 2,000,000 JSON characters, restored into the query cache
  when the staff layout mounts, cleared by `forget()` at sign-out (with the kept reads in memory; `forgetReads` for a person
  who no longer sells). Only server answers fetched by that person are written (never `setQueryData`), and the copy carries
  `accessOf(me)`, so a copy made under other rights or branches is thrown away. React Query's online state follows the offline support's
  connectivity, so reads pause offline, and a read that failed for want of the network shows its figures again or waits;
  mutations run with `networkMode: 'always'` (`main.tsx`), so no change is ever held to be sent later (NFR-OFF-04).
  `OfflineBanner` is the one offline notice ("Figures are from today at 14:05"); Home's Shop card says Sell works offline. Tests:
  `read-cache.test.ts`, `offline-reading.dom.test.tsx`, `offline-context.dom.test.tsx`, `top-bar.dom.test.tsx`, `home-cards.dom.test.tsx`.
- **Built (My stock always opens offline, issue #1391, FR-RET-161, ADR-262):** PWA only, no migration, no API change. The All shops stock list with no
  filter (one shop's list for a person with one shop) is read in the background by `offline/stock-on-phone.ts` (`readInBackground`, same key and
  function as the page, about every half hour) and kept in its own record (`stock:<host>|<user id>`, at most `STOCK_MAX_BYTES`, 6,000,000 characters).
  Offline `answerFromWhole` fills every stock list from it by the rules in `offline/whole-stock.ts` (`madeFrom`, `withNewer`) and the keys in `offline/stock-lists.ts` (`stockAsk`), the
  only one of the two the start script may import; a new filter of the stock lists goes there too. Searched stock lists, and lists the whole one covers, are not kept. Words for what it does not hold:
  `areas/staff/retail/stock-offline.tsx`. Tests: `stock-always-offline.dom.test.tsx`, `stock-on-phone.test.ts`, `whole-stock.test.ts`.
- **Built (the item page, issue #813, FR-RET-85, ADR-121):** no migration, no permission. `GET /retail/stock/items/{product_id}`
  (the item and its stock in each open branch the caller may read, a closed one only while it holds the item, the average buying
  price per shop with `retail.profit.read`) and `GET /retail/stock/items/{product_id}/movements` (`branch_id`, `from`, `to`,
  `limit`, `cursor`; newest first), both `retail.stock.read` (`ItemPageService`, `ItemPageController`). The movements are the
  stock movements read (`StockRepository.movements` with `withBalance`): `balance_after` is a window sum per branch over the
  item's whole history, taken before the days and the cursor narrow the rows, so a page is one query; `profit_minor` on a sale
  (the line's total less its cost) only with `retail.profit.read`. A branch outside the caller's scope and another business's
  item are 404. Screen `/staff/retail/items/$productId` (`item-page.tsx`, tour `page-item`): each shop's stock, then every
  movement in plain words with In stock after, a shop choice and the days button, Show older movements; opened by Open the item
  (`ItemPageLink` in `ui.tsx`) on My stock, Items and a sale's lines; kept offline (`item-stock`, `item-movements` on the
  ADR-116 allowlist). Tests: `RetailItemPageIT`, `item-page.dom.test.tsx`, `layout/item-page.layout.test.ts`,
  `read-cache.test.ts`, `tours-retail-reports.test.tsx`.
- **Built (light and dark theme selector, issue #429):** PWA only, no migration, no API change, nothing stored on the server. A System, Light, Dark selector at the top right of the shell's header (every area), kept per device in `localStorage` (`bms.theme`), following the system setting by default, set before first paint by the blocking `frontend/public/theme-init.js` (the CSP is `script-src 'self'`), applied afterwards by `frontend/src/app/theme-mode.ts`; one `:root[data-theme='dark']` token set in `theme.css`, stylesheets draw with colour roles only (`design-guard.test.ts`), the tenant brand pair is untouched and its link and focus colours are derived again for dark, the `theme-color` meta follows the choice (the manifest stays light); the three welcome tours gain a "Light or dark" step (`admin-welcome` v16, `retail-sales` v9, `staff-welcome` v4). Token pairs in `docs/ui/design-system.md`; tests `theme-mode.dom.test.tsx`, `tokens.test.ts`.
- **Built (theme button and Appearance, issue #452):** PWA only, no migration, no API change. The header `<select>` of #429 becomes an icon button (sun, moon, or a phone for the device choice, `aria-label` "Theme: <choice>") opening an accessible three item menu (`ThemeMenu` in `frontend/src/app/shell.tsx`); the Notifications and app page gains an Appearance radio group on the same `useThemeChoice`. The label of `system` is "Same as my phone" everywhere; `theme-mode.ts` is unchanged. Tour `page-notifications` v3. Tests `theme-mode.dom.test.tsx`, `notifications.dom.test.tsx`, `shell.test.tsx`.
- **Built (busy buttons, issue #456):** PWA only, no API change. `BusyButton` (`frontend/src/app/ui/BusyButton.tsx`, `.busy-button` and `.busy-spinner` in `ui/buttons.css`) is the one button for every write (POST, PUT, PATCH, DELETE): while its request runs it keeps its label (no `isPending ?` label swap), shows a small spinner in its end padding without changing width, is `aria-busy` and `aria-disabled` (keeps focus, its press guard drops presses), says Working once through the `BusyAnnouncer` in the app shell (no live region per button; the opened phone menu drawer, being `aria-modal`, mounts a second one inside itself), sends once on a double click and drops an Enter re-submit; under reduced motion the spinner is a pulsing dot. Every write button in the staff, member, onboarding, sign-in and operator screens uses it. **Rule for a new screen:** a button that writes is a `BusyButton` with the mutation's `isPending` (or the screen's submitting state) as `busy`; read-only buttons stay plain; a mutation that needs no busy button of its own carries `// busy-exempt: <reason>` in the `//` comment lines directly above its `const ... = useMutation(` line (no reason, no exemption), and a plain button that only waits (Cancel) carries `/* busy-exempt: <reason> */` in its tag. `src/app/ui/busy-guard.test.ts` fails a mutation (`useMutation<T>(`, destructured, or from a local hook that returns one) that an onClick, onSubmit or component callback sends while its pending flag reaches no `busy={...}` in that file and neither that comment nor an `ALLOWED` entry with a reason exempts it, and a plain `<button>` disabled by a pending state without the tag comment; fixture tests prove the failures and the exemption. It is a text heuristic: it checks that the flag reaches some `busy=` in the same file, not which button. Docs: `docs/ui/design-system.md` (Busy button, rule 6). Tests: `BusyButton.dom.test.tsx`, `busy-guard.test.ts` and the busy cases in the screens' dom tests.
- **Built (every action answers back, issue #682):** PWA only, no API change. A press of any button, tile, link card or list row sinks to `--press-scale` and dims to `--press-opacity` by transform and opacity only, in `--motion-fast` (120ms) on `--ease-out`, and only dims under reduced motion; the button colour fades are gone, so the design guard's exception list loses them, and a new guard case fails an `:active` rule that sets anything else or a `--motion-fast` outside 100 to 160ms. Every staff write says when it worked in the one dark success toast: a mutation names its plain words in `meta: { success }` (a sentence, or a function of the result and the variables that returns null for a change waiting for approval), and the query client's mutation cache (`doneToasts()`) raises them in the app's one `DoneToast` (`areas/staff/retail/toast.tsx`, mounted in `main.tsx`), which stays up across a change of page and is drawn inside an open modal dialog; a write that can be taken back names its undo request in `meta.undo` and the toast carries Undo; a write by hand calls `sayDone(words)`. Success is never said twice: a screen that already says it (its own success toast, a success note, a success or receipt screen) keeps that and is exempt. **Rule for a new screen:** a staff mutation or write by hand (`setBusy(true)`) has `meta.success`, `sayDone`, its own `show(text, 'success')` on its success path, or `// toast-exempt: <reason>` directly above it; the success toast guard in `busy-guard.test.ts` fails it otherwise (a text heuristic over the options, the hook, each send to the end of its block, and the local functions and same-file callback props they call). Docs: `docs/ui-rules.md` rule 15, `docs/ui/design-system.md` (rule 6a, Motion). Tests: `toast.dom.test.tsx` (DoneToast), `busy-guard.test.ts`, `design-guard.test.ts`.
- **Built (phone faults of messages, titles, places and errors, issues #1783 and #1778):** PWA only, no API change. `useTypedBox` and `useLateWords`
  (`app/ui/late-words.ts`): what is wrong outside a `Field` waits only while the very box it is about is typed in; everything else, a scan too, is
  said at once, and `data-needed` leads the first press of Save to the wrong box. `usePartInPlace` and `useFromTheTop` (`app/ui/kept-place.ts`): a
  part that changes in the address stays in sight (Made so far on What my stock is worth and How my lending is doing), and what replaces a saved form
  is read from its top. `.toast` stays inside the screen; a `ListRow`'s amount goes under its words, its arrow stays at the right; `axisOf`
  (`insights/charts.tsx`) writes no two chart values in one place. Rules 10, 15, 58 and 67 of `docs/ui-rules.md`. Tests: `late-words.dom.test.tsx`,
  `late-words-forms.dom.test.tsx`, `scan.dom.test.tsx`, `kept-place.dom.test.tsx`, `chart-axis.test.ts`, `layout/phone-faults.layout.test.ts`,
  `layout/figure-rows.layout.test.ts`, `layout/loan-pages.layout.test.ts`.
- **Built (one shape for the lines of a record, and one switch, issue #1795):** PWA only, no API change. `LineTable` (`app/ui/LineTable.tsx`) draws the
  lines of a sale, a receipt, a purchase order, a delivery, a supplier's invoice, credit note, payment and landed costs: a table from 720px, on a
  phone the item and its total, then "2 x UGX 1,000". `ListRow`'s `figures` give each figure under an amount its own line (Made so far).
  `SettingRow type="switch"` is the one rounded switch, for a setting that counts at once; `unknown` draws none. `useSavePress` holds late words during
  a press anywhere on the page. Rules 10, 15, 53, 58, 64 and 67 of `docs/ui-rules.md`. Tests: `LineTable.dom.test.tsx`, `SettingRow.dom.test.tsx`,
  `phone-leftovers.dom.test.tsx`, `layout/phone-faults.layout.test.ts`.
- **Built (an order that waits for approval says so, issue #1811, FR-RET-157):** no migration, no permission. `Approvals.waiting` (the requests that
  wait now, by subject) and `Approvals.reader` (`can_decide` and `can_cancel` as the queue has them, and whether anybody may decide it) are for any module whose record should say that
  it waits; the purchase order answers `pending_approval_id`, `may_approve`, `may_withdraw` and `approver_available`, 409 `order_waits_for_approval` for a second send, and a
  change or a cancel ends the request (`Approvals.endAsChanged`, audited as whoever did it). The version an approval compares is read with the order
  locked, so a change being saved is never sent on the old approval. `/staff/approvals#approval-<id>` stands on that request, of any branch (`requestAnchor`, `retail/ui.tsx`).
  With very large text a `LineTable` keeps the price under its quantity. Tests: `RetailTradePurchasingIT`, `purchasing-pages.dom.test.tsx`,
  `approvals.dom.test.tsx`, `layout/phone-faults.layout.test.ts`.
- **Built (an approval is never carried out on something that changed at that moment, issue #1838, FR-APR-08, ADR-015 addendum):** no migration, no API
  change. `ApprovalAction.subjectVersion` reads the version under the row's lock, in the order `execute` takes its locks: a new action with a version does
  the same. Without a lock only where `execute` refuses every such change itself (return void, held payments, actions without a version). Tests: one race
  of two transactions per kind, `HeldLocks.answeredAfter`.
- **Built (slow movers on Stock health, issue #414, FR-RET-64):** reports only, no migration, no permission: `slow_movers` in
  `GET /retail/reports/stock-health` (items that sold in the branch in the last 90 days but would take more than the business's
  `slow_mover_months`, default 4, to sell at that pace, or sold under `slow_mover_min_sold`, default 0 meaning off; apart from dead
  stock; an item newer in the branch is paced over its own days, `days_counted`), with the last sold day, `months_of_stock`, the
  money tied up at cost only with `retail.profit.read` in the branch, the total only with it everywhere, and `better_at`: another
  active, goods-stocking branch in the caller's scope that sells it faster, with a whole quantity to move. No field name holds
  `sell`, `cost` or `price`, so the Storekeeper guard of `RetailRolesIT` holds. The two
  rules live in the `retail` settings group (`/retail/settings/capabilities`). The PWA: the Slow movers section, a Move link that
  opens Move stock filled in (`from`, `to`, `product`, `code`, `qty` in the address), the Slow movers card on Retail settings;
  tours `page-stock-health` v2 and `page-retail-settings` v4 (`docs/specs/retail-ui-notes.md`).
- **Built (what follows a waiting order, issue #1835, FR-RET-157):** no migration, no permission. `Approvals.refused` gives the last refusal of a record
  while its version is still the refused one (`refused` on the order); `Approvals.waitingSubjects` lets a list filter on it (`waits_for_approval`, in the filter
  and in Excel, never a stored status). `ApprovalAction.page` is where whoever asked reads why (`request_closed` on the order, else Approvals; `GET /approvals/closed` needs no permission), and
  `askAgainWhenChanged` is true only where a second request cannot do the same twice. `Approvals.endAsChanged` tells the approvers and
  whoever asked, once, never the person who did it (`PushNotice.AllBut`). `approver_available` counts a branch role only while its branch is active.
- **Built (share a sale's receipt from the seller's phone, issue #439, FR-RET-66, ADR-061):** no migration and no permission. Two read routes, `GET /retail/sales/{sale_id}/receipt/pdf` and its facts `GET /retail/sales/{sale_id}/receipt` (`retail.sale.read`; without `retail.sale.all_sellers` only the caller's own sales, even of a credit sale they may read; 422 `sale_voided`, `sale_written_off`, `sale_fully_returned`), render the invoice layout titled RECEIPT (RECEIPT AFTER RETURNS with the credit notes and the net) under the sale's number, signed by the seller, with the balance the sale carries, never stored, laid out in its own render place apart from documents and reports (`Documents.renderSharedPdf`), with the documents capability on or off (`DocumentsService.receiptPdf`). The card Send the receipt (`receipt-share.tsx`, `receipt-share-state.ts`) on the saved sale and the opened sale: Share receipt hands the PDF to the phone's share sheet (download where a browser cannot share files; a cancel shows nothing), Save PDF (issue #993) downloads the receipt PDF and says where it went, so the seller attaches it with the paperclip; Open WhatsApp chat opens wa.me with the receipt's facts and the number normalised by the rules of ADR-061 (an ambiguous number is refused), and an unticked Save this number for the buyer uses the existing customer edit. Nothing is sent from a server and nothing new is audited. Tests: `SaleReceiptPdfIT`, `receipt-share-state.test.ts`, `receipt-share.dom.test.tsx`. Notes: `docs/specs/retail-ui-notes.md` (Share the receipt).
- **Built (the Retail home range, issue #428, FR-RET-65, ADR-060):** reports only, no migration, no permission:
  `GET /retail/reports/dashboard` takes `period` (`today`, `7d`, `30d`, `ytd`, `1y`, `all`) or `period=custom` with `from` and
  `to` (at most 366 days) and then answers `range`: the figures, average sale and number of sales against the period before (as many
  days before; This year against the same days of last year; All, from the first sale in scope, against nothing), the chart in steps
  of a day, seven days or a month with the period before on the same step, the busiest day, the best shop, the best seller and, with
  `retail.profit.read` in every branch covered, the profit and the top salesperson; each shop carries its range sales. Built on the
  dashboard's own dated query and the sales analysis grouping (`SalesAnalysisRepository.one`), read once over the union of the last
  30 days and the range with its period before (`DashboardRange`); without a range the body is unchanged. The PWA: the range row
  (`range-ui.tsx`, data-tour `home-range`), the chart (inline SVG, a step read out on hover, tap or the arrow keys), the detail
  cards, the shops and the cash book cards of the range from the daily cash summary (up to 31 days, for a person who closes the
  till), the choice remembered per person on the device (`range-state.ts`), and the seller's Your sales card on the same range from
  the sales summary (by day, month or year). Tour `page-retail-home` v3. Tests: `RetailDashboardRangeIT`, `RetailSellerFiguresIT`,
  `RetailOwnerDecisionsIT`, `range-state.test.ts`, `own-sales.test.ts`, `home-range.dom.test.tsx`, `analytics.test.tsx`.
- **Built (find your sign-in page, issue #383, FR-IAM-17):** migration `V72` (`V68` is on main from #380; `V69` #388, `V70` #389 and `V71` #392 are claimed) adds the definer function `app_staff_sign_in_pages(email)` (the active tenants where the address is an active staff user: public slug and name only) and the index `users_staff_email_any_tenant` on `lower(email)` that serves it. `POST /api/v1/platform/find-sign-in` (public, platform host) always answers the same 202 after a 400 ms floor (10 an hour per client address; 3 emails an hour per mailbox, counted from the outbox) and emails the sign-in page of each matching business to that address only (`identity.find_sign_in`); every call is audited in `platform_audit_log` with the address masked, and a failure inside (database or outbox) is logged and audited and still answers the same 202. The platform home has the entry "Staff of a business? Find your sign-in page" (`/find-sign-in`, with its breadcrumbs and the public page tour `page-find-sign-in` in `frontend/src/tour/tours-public.ts`), and Operator sign-in a line that points staff there. Looking a business up by name is not offered: a name gives no address to send to without telling the asker which businesses exist.
- **Built (operator screens, issue #407, FR-TEN-10, FR-TEN-11, FR-SUB-01, FR-SUB-02, FR-SPM-01, ADR-056 amending ADR-024 decision 3):** migration `V75` (renamed at merge if `V73` and `V74` land after it): the price book by plan (`plans` gains `description` and `sort_order`; the append-only `plan_prices`: a monthly price in minor units, `annual_months` and the day it starts; nothing seeded, every plan and price typed by the operator), `subscription_payments` (tenant-owned, forced RLS, append-only; a payment received, entered by the operator and confirmed at once), the trial clock (a trigger on `auth_sessions` sets `subscriptions.trial_ends_on` once, one month from the first staff session, in the tenant's time zone, audited as `platform.tenant.trial_started`; existing trials backfilled) and the definer functions `platform_save_plan`, `platform_add_plan_price`, `platform_record_subscription_payment` (the period starts the day after what is covered, a free month or a late subscription becomes `active`, a suspended one stays read only), `platform_set_tenant_plan` (refused when the tenant would not fit), `platform_set_subscription_dates`, `platform_tenant_overview`, `platform_tenant_admins` and `platform_tenant_outbox`. Routes: `GET /platform/tenants` with `q`, `status` and `module` and the owner, last sign-in, dates and address on every tenant; `GET /platform/tenants/{id}/overview`; `PUT .../plan`, `PUT .../subscription-dates`, `POST .../payments` (`Idempotency-Key`); `GET`, `PUT /platform/plans/{code}` and `POST /platform/plans/{code}/prices` (`PriceBookController`); suspend, resume and the status move now take a reason, and every one of these changes nothing when repeated. `core.platform` now depends on `core.operations` (the idempotency protocol). The portal: Businesses (`/platform/businesses`: search, status and module filters, a card per business), the Business page (`/platform/businesses/$tenantId`: details and owner, subscription, modules, a payment, the plan, the dates, suspend and resume, the owner sign-in rescue through the existing reset routes, the emails sent and the operator history, every change confirmed in a plain-words sentence first) and Plans and prices (`/platform/plans`), each with a page tour (`frontend/src/tour/tours-operator.ts`, started only from the page's own button, nothing saved) and breadcrumbs. After the review of #413: a resume brings back the status from before the suspension (`subscriptions.suspended_from`); a payment before anyone signed in starts the free month at the payment and pays after it; a payment and a monthly price are capped at 50,000,000 minor units and an amount more than 25% from the plan's price needs `confirm_unusual_amount`; plan saves, prices, modules and the pilot mark also take a reason; `PUT .../pilot` marks a pilot (complimentary) business with no free month end (`subscriptions.is_pilot`, ADR-024 decision 6), and V75 marks the three businesses agreed as pilots by slug where they exist; dates set by hand are bounded and can be cleared; addresses in an outbox error are masked; commission lines are deferred (ADR-056 decision 8). Tests: `OperatorScreensIT`, `PlatformIT`, `RlsIsolationIT`, `MigrationOrderIT`, `operator-state.test.ts`, `operator.dom.test.tsx`, `tours-operator.test.tsx`. Not built: the tenant billing screen and its "I have paid", the reminders and the guarded scheduled transitions (ADR-024 decision 6), deal prices and agents.
- **Built (subscription billing automation, issue #480, FR-SUB-08 to FR-SUB-12, ADR-075):** migration `V92` (the next number after `V91`, merged): `platform_billing_settings` (one row: `grace_days`, 7 at first, and the operator's `how_to_pay`; `platform_set_billing_settings`), `subscription_reminders` and `subscription_receipts` (tenant-owned, forced RLS, append-only; receipt numbers `RT-<year>-<number>` from the sequence `subscription_receipt_numbers`, the payments recorded before `V92` numbered in the migration), `platform_mark_subscription_overdue` and the permission `core.billing.read` (administrators). The job `core.platform.subscription-billing` (every quarter hour, `bms.platform.billing-job-enabled`, off in `IntegrationTest`) moves a business in its free month or paid, not a pilot, to `past_due` at the first tick after its own midnight following its last day (audited `platform.tenant.subscription_overdue` with no operator), and sends the Owner the reminders 7 days before, the day before and on the day (the free month has its own three) from 08:00 there, once each, email and, only with `BMS_PLATFORM_BILLING_SMS_ENABLED`, SMS. **Nothing is suspended automatically:** `GET /platform/billing/due-for-suspension` lists the businesses past the grace period and the operator suspends by hand. `GET`, `PUT /platform/billing/settings`. Recording a payment numbers its receipt and emails it to the Owner as a PDF in the house letterhead (`templates/documents/subscription_receipt.html`; issuer details from `BMS_PLATFORM_BILLING_ISSUER_*`), attached through the port `EmailAttachments` of `core.notifications`, the same file as #478 adds. `GET /api/v1/billing`, `/billing/payments/{id}/receipt` and the banner `/billing/notice` (any staff); the screens Business set-up > Plan and billing (`/staff/setup/billing`, tour `page-billing`), the overdue banner in the staff shell, and the operator's Due for suspension (`/platform/billing`, tour `page-operator-billing`). `core.platform` now depends on `core.notifications`, `core.documents` and `core.jobs`. With #474 (self-serve plan, merged first, ADR-073): a cancelled business gets no reminder, and one whose Owner scheduled a cancellation (`subscription_scheduled_changes`, kind `cancel`, status `scheduled`) is skipped by the run (`platform_tenants_cancelling`), by `stillDue()` and by `platform_mark_subscription_overdue` under its row lock: no reminder and never `past_due`; an undone cancellation counts for nothing (done, ADR-075 decision 8). Runbook: `docs/runbooks/subscription-billing.md`. Tests: `BillingAutomationIT`, `RlsIsolationIT`, `EmailLayoutTest`, `billing-state.test.ts`, `tours.test.tsx`, `tours-operator.test.tsx`.
- **Built (sign-in review follow-ups, issues #369 and #377, from the reviews of #360 and #361, ADR-042, ADR-046):** migration `V106` (directly after `V105`): `platform_sessions.revoked_reason` accepts `two_step_required`, the reason `AuthFlow.refresh` already wrote when an operator with no second factor refreshed (it failed the check, a 500). The settings' locked recheck (422 `proof_required`) is tested and documented, and the two-step screen then shows the proof field and reads the settings again; the warning email is proven to roll back with the settings write; a grace after people were required at once and widening the roles with a later date need the proof (tested); the two-step screen's day start matches `atStartOfDay` on a day whose midnight is skipped. The Users screen's Reset sign-in: a second action in flight is refused in words and the other actions are disabled while the link is made; `totp_required` or `password_required` reads `/me` again; the code field keeps digits only (a pasted `123 456`); the 404 says the person may be outside the administrator's branches; the form warns that an open link box closes; `PasswordResetIT` proves a reset sent with an `Idempotency-Key` stores no row. No change to who can sign in, to password or code rules, or to session lifetimes. Tests: `TwoStepPolicyIT.anOperatorWithNoSecondFactorHasTheSessionEndedOnRefresh`, `aGraceAfterAtOnceIsPuttingTheDateBack`, `wideningWithALaterDateNeedsTheProof`, `SettingsTwoStepRecheckIT`, `PasswordResetIT.anAdminResetShowsTheLinkOnceAndItWorksOnce`, `users.dom.test.tsx`, `two-step.dom.test.tsx`, `state.test.ts` (two-step), `sign-in-reset.test.ts`.
- **Built (billing review follow-ups, issue #502, from the review of #482, ADR-075):** migration `V105` (directly after `V104`): `platform_mark_subscription_overdue` refuses a caller bound to a business (`app.tenant_id` set, 42501), as `platform_tenants_cancelling` does, so only the unbound platform job passes its `p_today` (the job's day is the application's `BusinessClock`, not the database's), and refuses a business that asked to close (ADR-090). The Owner's cancel (V90) already takes the subscription's row lock (`app_lock_subscription`) before its insert, so a cancel committing at the 00:10 tick is never made `past_due`: confirmed by a test, no change. `BillingService.dueForSuspension()` leaves out the businesses in `platform_tenants_cancelling()` (the Owner's cancellation, ADR-073, and a business that asked to close, ADR-090), as the runbook says. One price date for the reminders, the Owner's page and the list (`BillingService.priceDate`, ADR-075 decision 5): the later of today and the day after the last day paid for, the first day the next payment would cover; no price changes. ADR-075 decision 6 and the runbook say that `RT-<year>` receipt numbers never reset: the digits run on across years. Tests: `BillingAutomationIT.frSub09_onlyThePlatformJobMakesABusinessOverdue`, `frSub09_aCancelCommittingAtTheTickIsNeverMadeOverdue`, `frSub10_aCancellingOrClosingBusinessIsNeverListed`, `frSub12_theRemindersAndThePagePriceTheSameDay`.
- **Built (the rest of the Owner's powers, issue #571, the rest of #325, FR-SUB-13, FR-TEN-09, FR-IAM-18, ADR-090):** migration `V102` (directly after `V101`, merged): `billing_contacts` (the Owner names who gets the reminders and receipts; `PUT`, `DELETE /api/v1/billing/contact`, Owner only, audited `core.billing.contact_changed`; never a sign-in contact; `BillingService.recipient()` reads it before the Owner) and `tenant_closures` (the Owner's request to close the business, `GET`, `POST /api/v1/closure` with the owner step-up and `POST /api/v1/closure/cancel`, Owner only). While a request is open the resolver answers `closing` and every write is 423 `business_closing` except sign-in, the exports, any file's signed address and the cancel; billing leaves the business out (`platform_tenants_cancelling`); `GET /plan/status` gains `closing_remove_after`. The request queues the full Download my data workbook for the Owner through the new public port `DataExports` of `core.reporting` (`core.platform` now depends on `core.reporting`) and emails the Owner (`platform.closure_requested`, `platform.closure_cancelled`) and every operator. The operator lists the requests (`GET /platform/closures`) and removes one after its cooling-off (`bms.platform.closure-cooling-off-days`, 30) with their own code and a reason (`POST /platform/closures/{id}/remove`, 422 `cooling_off`, 409 `closure_not_open`): in one transaction the core's eraser (`app_erase_core_personal_data`) and every kernel `PersonalDataEraser` bean (`DocumentErasure` in `core.documents`, deleting every stored file after the commit; `LendingErasure` in `lending.members` and `RetailErasure` in `retail.sales`, through `lending_erase_personal_data` and `retail_erase_personal_data`) delete or anonymise the personal data, money records stay anonymised and read only until `keep_until` (`BMS_CLOSED_RETENTION_YEARS`, 5 by default, after the end of the business's financial year, the Owner's setting `financial_year_end_month` else June, in which it closed, that is the request; owner decision D46; the buyer's TIN kept in a document's snapshot), when the daily job `core.platform.closed-retention` deletes every remaining row but the tenant, users and closure rows (`platform_purge_closed_tenant`; off in `IntegrationTest`, which calls `ClosureService.purgeDue`), and the tenant becomes `closed` (a new `tenants.status`). The removal begins only outside a business's transaction with the operator authenticated in the database (`platform_begin_tenant_removal`: a live platform session and a code used in the last two minutes), the core's eraser also clears every note, memo and reason column and strips the personal keys of the audit and platform logs, and a closing business is left out of `app_list_active_tenants`, `app_list_active_tenants_with_module` and `app_tenant_is_active` (no jobs, no SMS or push). Every BEFORE UPDATE or DELETE row trigger function of a business's table lets a change through only inside a removal or a purge (`bms_erasing`): **a migration that replaces one of them must keep `bms_erasing(to_jsonb(OLD))`**, and a new tenant table with personal data needs its module's eraser (`BusinessClosureIT.frTen09_theRemovalLeavesNoPersonalDataInAnyTable` scans every tenant table). `GET /platform/tenants/without-owner` lists the businesses with no Owner and their active administrators for Set as the owner (the existing `make-owner`). Screens: Plan and billing gains Who gets the bills (tour `page-billing` v2), Business set-up gains Close the business (`/staff/setup/close`, what closing means, a review step, the Owner's proof, then Cancel the closing; tour `page-close`), every member of staff sees the closing notice, and the operator portal gains Businesses closing (`/platform/closures`, tour `page-operator-closures`) and Businesses with no owner (`/platform/no-owner`, tour `page-operator-no-owner`). Runbook: `docs/runbooks/closing-a-business.md` (removal, the deletion of the kept records after `keep_until`, setting an Owner). Tests: `BusinessClosureIT`, `OwnerlessBusinessesIT`, `BillingAutomationIT.frSub13_*`, `RlsIsolationIT` (factory rows for the two tables; `seedOneRowInEveryTable` and `tenantOwnedTables` are now public), `close.dom.test.tsx`, `contact.dom.test.tsx`, `closures.dom.test.tsx`, `plan.dom.test.tsx`, `tours.test.tsx`, `tours-operator.test.tsx`.
- **Built (the shop's own barcodes are EAN-13, issue #524, owner decision D25, ADR-070 decision 12, FR-RET-68):** migration `V93` (the next number after `V92`; it replaces the V87 check so a made code may be `code128` or an `ean13` starting with 2; no new sequence key). `POST /retail/products/barcodes/generate` now makes `210`, nine digits from `tenant_sequences` key `retail_barcode` and the GS1 check digit (`Barcodes.generated`), locks every item before the sequence, and skips a number another code holds; an item with an `IN` code made before keeps it, and it still scans and prints as Code 128. The label sheet draws an EAN-13 to the GS1 layout with its digits (`ean13Modules` in `barcode-state.ts`, `BarcodeSvg` in `catalogue-barcodes.tsx`). Tests: `BarcodesTest`, `RetailBarcodesIT`, `barcode-state.test.ts`, `scan.dom.test.tsx`.
- **Built (a recent day for an expense and for savings, typed pickers, issue #1007, ADR-137, FR-RET-86):** no migration. Anyone who records an expense or savings may date it to today or any of the last 7 days with no reason (`CashbookSupport.recentEntryDate`); refused with nothing written: older than 7 days 403 `date_not_today`, before the first live day 422 `before_first_live_day`, a banked day 422 `day_closed`; the owner keeps ADR-120. The screen shows the 48px date, "Entry for 3 Dec 2026 (yesterday)", the day's suggestion and totals, and "Cash summary for 3 Dec 2026" (`/staff/retail/cash-summary?day=`). The category, item and savings reason are `ChoicePicker` (the one `ItemCombobox`, typed first letters). The savings suggestion rule is unchanged. Tests: `RetailEntryDatesIT`, `RetailSalesStaffSavingsIT`, `entry-date.dom.test.tsx`, `ChoicePicker.dom.test.tsx`, layout `expense-item` and `savings-date`.
- **Today once, after the locks (issue #1637, ADR-120 decision 8):** a purchase, banking, withdrawal, savings or expense save, its void and its edit take every lock first, then `BusinessClock.read` once, and pass that reading on; never call `today()` or `now()` again in one, nor read before a lock. A save with no date locks every day it may get (`CashbookSupport.possibleDays`), days before the savings or bank lock. Proved by `RetailMidnightInTheMiddleIT`.
- **Built (an expense or savings kept offline keeps the day its maker chose, issue #1041, ADR-137 decision 8, FR-RET-108, for the pilot shop):** no migration, no permission, no new endpoint (the `RetailOfflineEntry` description changed). `CashbookSupport.recentEntryDate` with an `offline` block and a `business_date` before the day made (`chosenBefore`) judges that day by the recent day rules counted back from the day made, and `SavingsService` dates savings so too (not by the phone, not by the form's ADR-130 mark); a later or absent date is the phone's day as before. Expenses and Savings show the Date box offline, `offlineBody` keeps `business_date` and `date_reason` for those two kinds only, the kept words name the day ("..., for 30 Nov 2026"), and a refusal shows on the entry with Fix on that day (`classify` says a detail equal to its field's words once). Tests: `RetailOfflineEntriesClockIT`, `RetailSalesStaffSavingsIT`, `offline-forms.dom.test.tsx`, `entries.test.ts`, `outbox.test.ts`.
- **Built (savings capped at profit less expenses, the savings reason optional, issue #538, ADR-080, FR-RET-18, FR-RET-19):** migration `V95` (claimed after `V94`; it replaces `retail_daily_savings_check1` with `retail_daily_savings_overwrite_reason_chk`, a not-blank check on a reason that is present; no other screen's reason changes). `GET /retail/savings/suggestion` adds `day_expenses_minor*`, `available_minor*` and `existing_amount_minor*`; the savings create and the expense create and void share a per-branch, per-day advisory lock, and a later expense leaves the savings and the screen says "Saved UGX X; profit less expenses is now UGX Y"; the suggestion is the rate times the available amount; `POST /retail/savings` refuses an amount above it with 422 `savings_above_available`; `overwrite_reason` is optional. The Savings screen shows profit, expenses and available, says the cap under the amount on blur, offers "Add a reason (optional)" as a pick list, and after a save shows the toast with the amount and the day, the saved state and the record at once. Tests: `RetailCashbookSavingsIT`, `RetailCashbookGuardsIT`, `savings.test.tsx`, `savings.dom.test.tsx`.
- **Built (the Owner sets the savings rate and basis, issue #1065, ADR-080 decision 7, FR-RET-18):** migration `V166` (each savings record keeps the share and basis it was saved under; a saved day is explained and capped with them). `PATCH /settings`
  takes `savings_rate_bp` (0 to 10000 in steps of 10) and `savings_basis` (`after`, the default, or `before`), Owner only (403
  `owner_only`), under If-Match, audited by `core.settings.updated` with the flags `savings_rate_changed` and
  `savings_basis_changed` only (never the values; the audit log is read without `retail.profit.read`); stored as
  `retail.cashbook.savings_rate_bp` and `retail.cashbook.savings_basis`; `GET /settings` (and every answer of these routes)
  returns both only to a holder of `retail.profit.read`, absent otherwise. `SavingsService` works the available amount, the suggestion and the
  cap on the profit alone with `before`, on profit less expenses with `after`; the suggestion carries `savings_basis*` (profit read
  only, as `savings_rate_bp*`). Screens: the Savings card on Retail settings (`savings-settings.tsx`) and the line under Suggested
  savings naming the share and basis; the card reads and saves through `retail.savingsSettings` and
  `retail.changeSavingsSettings`, which the retail mock keeps and feeds to its cash book. Tests: `RetailCashbookSavingsIT`,
  `SavingsSuggestionTest`, `savings-settings.dom.test.tsx` (the mock owner's 30% before expenses), `savings-explain.dom.test.tsx`.
- **Built (two-step sign-in policy, issue #348, FR-IAM-06, FR-IAM-16, ADR-046):** migration `V67` clears `roles.mfa_required` for `tenant_admin` (an idempotent
  `UPDATE`; no table), so two-step sign-in is **optional by default on every database**, tenant administrators included, and the staging hand edit becomes
  redundant. A tenant administrator (`core.settings.manage`, no new permission) can require it for everyone (`require_mfa_all_staff`) or for chosen staff roles
  (`require_mfa_roles`) through `PATCH /settings`, with a grace period (`mfa_grace_days`, 0 to 90): turning it on, widening it, or sending a grace period sets
  `mfa_enforce_from` to the start of the day after now plus the days in the business's own time zone (one deadline for the whole policy; it moves only when a grace period is sent, never by narrowing), audited with before and after; turning it off, narrowing it or putting a date back needs the proof of the admin reset of a sign-in and emails the administrators; after the deadline a session with no factor is not renewed (the refresh answers `sign_in_required`, no MFA token). `Accounts.mfaRequired`
  keeps meaning "must have a factor to sign in now" (a flagged role, or a covered user once the deadline has passed), so sign-in, the first run, the sign-in
  after a reset and the refusal of a mailbox reset for a required user with no factor (ADR-042) are unchanged; during the grace period a covered user signs
  in and `GET /me` carries `mfa_due_by` and `two_step_policy` (`off`, `roles`, `everyone`). The PWA: Business set-up > Two-step sign-in
  (`/staff/setup/two-step`: three choices, the grace period, a plain-words review before saving), a reminder with the date for a covered person and a
  dismissible recommendation for administrators while it is off (`frontend/src/areas/staff/two-step/`), and `/staff/two-step` to turn on your own from inside the
  app. The welcome tour is version 14 with a Two-step sign-in step and the page tour is `page-two-step`. The admin reset of a sign-in keeps its step-up (the
  authenticator code, else the admin's own password).
- **Built (lending staff screens 1 and 2, issue #280):** PWA only, no migration: Members (list with live search, add, change, the member's page with the check of the details, next of kin, ID photos, relationships, loans) and the collateral register (register, change, valuations, custody changes, photos, the release request), phone-first, with a tour each (`docs/specs/lending-ui-notes.md`, section "Members and collateral").
- **Built (lending staff screens 3 and 4, issue #280; tenant currency, issue #289):** no migration. The loan application (`/staff/lending/applications/new`, `?memberId=` from the member's page; a draft changes at `/staff/lending/loans/$loanId/edit`): member, product with its limits, amount, term, purpose, date, guarantors found by searching and the member's held, valued items pledged, saved in steps with If-Match and then sent for appraisal; appraisal (`/loans/$loanId/appraise`: income, other payments, visit notes) and the decision (`/loans/$loanId/decide`: approve at or below the request, or decline with a reason; Approve is off for whoever sent or appraised it, FR-APR-03). The loan page shows an application's status, facts, guarantors, collateral, latest appraisal (score, band, warnings, other loans) and provisional schedule, with the next step in the sticky bar, and Send back and Cancel. Steps follow `permission_scopes` in the loan's branch (`lending/permissions.ts`, `applicationSteps`). `GET /me` carries `tenant_currency`, and the member, collateral and valuation forms type money in it (or the record's own currency) instead of UGX; the member page, the collateral register and item page and the approvals row show a record without a currency in it too. The approvals inbox row of a `collateral_release` also names the member, who collects the item and the note, read by the row from `GET /approvals/{approval_id}` and the member (`getApproval` in `src/api/client.ts`; no API change; tests `approvals.dom.test.tsx`, `collateral.dom.test.tsx`). Client `src/api/loan-applications.ts`; tours `page-application-new`, `page-application-edit`, `page-loan-appraise`, `page-loan-decide`, `page-loans` v2, `page-loan` v2 (`src/tour/tours-applications.ts`); tests `application.dom.test.tsx`, `application-state.test.ts`, `tours-applications.test.tsx`, `TwoStepPolicyIT#meNamesTheBusinessCurrency` (`docs/specs/lending-ui-notes.md`, section "Loan applications").
- **Built (increment 9, savings, issue #151, ADR-032):** migration `V30` (savings products,
  accounts, transactions, end-of-day balances, interest postings; the outbox accepts `sms`);
  products with interest rules, minimum and opening balances, withdrawal fee and limits, dormancy;
  any number of accounts per member; deposits; withdrawals with the `savings_withdrawal` checker
  above the threshold (a closure is the same action); reversals through `savings_reversal`; freeze,
  dormancy and reactivation; the nightly end of day (`lending.savings-end-of-day`: end-of-day
  balances, interest per product period rounded once, dormancy); statements and the two savings
  reports; receipt SMS queued in the outbox (not sent until an SMS sender exists, pending ADR-013);
  `SavingsMetrics` for the insights page; the staff savings screens; savings in the fabricated seed.
  Deferred: member self-service (increment 11), USSD and online payments (phase 2), transfers
  between accounts and from loan credit (FR-REP-04a), savings-secured loans (open question 2).
- **Built (increment 10, issue #152, ADR-031):** migration `V32` (investment products, investments,
  schedule items, investment transactions; two checker permissions; account 4060 investment
  penalty income); fixed-term and recurring (auto-renewing) products with flat or monthly
  compounding returns and payout at maturity, monthly or quarterly; funding with the
  `investment_funding` approval action above the threshold; the accrual and payout schedule written
  at funding (R-INV-1 to R-INV-5); the nightly `lending.investment-returns` job that accrues each
  period on its end date, makes payout periods due, matures, rolls over and records reminders,
  idempotently; return and maturity payouts; rollover; early withdrawal with a penalty
  (`investment_early_withdrawal`, R-INV-6); reversals (`investment_reversal`); certificate,
  statement and the maturity ladder with the investment metrics (`InvestmentMetrics`); the staff
  screens (`docs/specs/lending-ui-notes.md`); and fabricated investments with twelve months of
  history in `seed-lending`. Deferred: member self-service and portal applications (increment 11),
  online payments (chapter 12), USSD and SMS reminders (pending ADR-013), crediting returns to
  a savings account (a follow-up on the savings module), the certificate PDF (documents follow-up).
- **In review (issue #153, ADR-030):** `lending.insights`, the staff Insights page
  (`/staff/insights`): morning brief, portfolio with PAR and ageing, revenue from posted
  journal lines, member activity, drill-down tables with CSV export, 60-second polling; migration
  `V33` (permissions, `lending_loan_daily_snapshots` written nightly until increment 6 owns it, the
  digest settings, indexes); the owner's daily digest through the outbox; `seed-lending
  --insights-demo [--scale N]` for a fabricated year. Metrics dictionary:
  `docs/specs/lending-insights-metrics.md`.
- **Built (extras slice D1, issue #214, ADR-038):** migration `V49` (`report_runs` and three read-only definer functions for the
  runner); `core.reporting`: queued report runs with the job `core.reporting.report-runner` (every 15 seconds, one run per
  tenant, `BMS_REPORTS_MAX_CONCURRENT_RUNS` across the platform), one read-only `REPEATABLE READ` snapshot transaction per run
  into a disk spool that commits before the JSON or CSV file is rendered and stored as a core document of type `report`, a
  10 minute timeout, row and size caps, cancel, the nightly `report-expiry` that deletes files after 30 days (download then 410
  `report_expired`), the catalogue `GET /reports`, `POST` and `GET /report-runs`, `POST /report-runs/{id}/cancel`, the audit
  (`core.reports.run`, never a row), and a minimal Reports screen; off until the tenant setting `reports_enabled` is on. The
  first report, `lending.par`, reads the figures through the new public port `InsightsFigures` of `lending.insights`. No
  permission is added. Deferred: the other six reports and the pack, the full report centre (slices D3 to D5, issues #222,
  #225, #229).
- **Built (extras slice D2, issue #217, ADR-038):** no migration and no permission. The report PDF (the shared `report` template of
  `core.documents` under the tenant letterhead: parameters box, repeated heading, tinted rows, total row, page x of y, landscape above
  seven columns, rows cut at `BMS_REPORTS_PDF_ROW_CAP` with a pointer to the Excel file) and the Excel workbook (a minimal streaming
  writer in `core.reporting`: numeric cells, real dates, a sheet per table and a Parameters sheet, text that begins like a formula
  as a string cell with the quote prefix) join JSON and CSV, rendered from the same spool; `lending.par` and the new
  `lending.portfolio_outstanding` (active loans, distinct borrowers, principal and interest outstanding, arrears, average principal;
  by branch, product or officer) are offered in all four formats, from `InsightsFigures.par` and `.portfolio`, with tests that every group
  equals the insights endpoints for the same filter and caller. `ReportMemoryIT` runs both reports as PDF and Excel on the 224 MB
  heap. The Reports screen offers the PDF first. Visual check: `make document-samples` and `docs/ui/report-samples/`.
- **Built (extras slice D5, issue #229, ADR-038 amendment):** no migration and no permission. The monthly pack `lending.monthly_pack`
  (format `pack`): the eight lending reports for one month, every one prepared with its own rules (names, phones and owner details
  per branch, an officer's own loans) and queried in one snapshot, rendered as one merged PDF (cover with the parameters, contents with
  the page each report starts on, a sign off block; each report's footer says which part it is) and one workbook (Parameters, then
  every report's sheets numbered by part); both files are documents of the run (`files` on the run), expire together and are
  rechecked at download against every part. The requester needs every report's permission; a push and an email say the pack is
  ready. `core.reporting` gains the public `ReportPack`; `core.documents` gains `pdfPages` and `mergePdfs`. The Reports screen is the
  report centre: the pack first, the reports in groups, the runs with a filter, each file's download and Run again.
  `LendingPackIT` proves the figures agree across the reports and with the insights page.
- **Built (extras slice D4, issue #225, ADR-038 amendment):** no migration and no permission. `lending.collateral_register` (flag counts,
  then every item with its valuation, custody, linked loans and flags: release overdue, imported and not verified, no valuation; cut at
  the PDF row cap with the pointer to the workbook) and `lending.regulatory_summary` (cover note "Data summary. Not a filed return.";
  borrowers by gender, the book by product with rates and by purpose, PAR 30 and 90 from `InsightsFigures.par`, disbursed, written off,
  savings, investments, branches, staff), in all four formats, through the new public port `RegisterFigures` of `lending.insights`;
  `LendingRegistersReportsIT` proves the flags, the row cap and that PAR equals `lending.par` and the insights page.
- **Built (extras slice D3, issue #222, ADR-038 amendment):** no migration and no permission. `lending.expected_vs_collected` (expected,
  collected on due, rate and the printed collections equation), `lending.arrears_list` (late loans by bucket with the last payment,
  follow up and open promise; name and phone as the collection lists decide, frozen with the run), `lending.disbursements` (each loan,
  upfront fees, average and median) and `lending.officer_performance`, in all four formats, through `InsightsFigures.collections`,
  `.disbursements`, `.arrears` and `.officers` over `FlowFigures` (grouped twins of the insights queries); `LendingCollectionsReportsIT`
  proves the hand-computed figures, the equation, the officer scope and that every total equals the insights page.
- **Built (Download my data, issue #334 step 1, ADR-074, FR-RPT-09 to FR-RPT-11):** migration `V91` (`data_export_settings`,
  `data_export_weekly`, the permission `core.data_export.run` for `tenant_admin`, and `app_data_export_weekly_tenants`; the runner's definer functions stay as V90
  left them, so a business the operator suspended gets no run). The report `core.data_export` (`ReportDefinition.everyBusiness`: offered whatever `reports_enabled` says) writes
  the Branches sheet and each vertical's `DataExportSection` (`RetailDataExport`, `LendingDataExport`), a sheet per table split by
  year past `bms.data-export.split-rows`, through the existing streaming writer (not POI SXSSF, ADR-038 decision 6). Routes
  `/api/v1/data-export` (card, `/runs`, `/settings`); a business ended by its Owner's cancellation (ADR-073) may still ask and fetch the file, one the operator suspended may not. The job
  `core.reporting.data-export-weekly` queues the Owner's copy once a week, without the personal-data columns (they are only in
  the copy downloaded after sign-in), and emails it through the outbox (attached up to
  `bms.data-export.attach-max-bytes`, else a link) via the `EmailAttachments` port of `core.notifications`; a failed week keeps
  the outbox's own code, an address the `EmailRefusals` port refuses ends the week at once, and the card shows `last_weekly`
  (ADR-187, migration `V175`). The forensic audit fixes (issue #1246, ADR-191, migration `V178`, FR-RPT-14 and FR-RPT-15):
  who did each row from the import record when not a user, voids on every sheet, no made-up midnight, the Staff sheet in the
  core, the Stock movements, Own use and damaged, Transfers, Returns, supplier, Stocktakes and Price lists sheets, and cost and
  profit only for `retail.profit.read` in every branch (`DataExportSheets` `costs`) and in the weekly copy only when the Owner
  ticks `weekly_costs`; `DataExportAuditIT` reconciles them. Readable and pivot-ready (issue #1247, ADR-192, FR-RPT-16 and
  FR-RPT-17, no migration): one sheet per table (`split-rows` 1,000,000, so the row cap rules), Year and Month after the date,
  Restocks a row per branch (a column per shop since ADR-202), the Cash book In or out with a running balance, plain words, the `TIME` column kind, a filter on
  every workbook table (`XlsxWriter`), `ReportOutput.compactTable` (empty columns left out where a section opts in with
  `DataExportSection.dropEmptyColumns`) and the Read me sheet (`DataExportSection.readMe`). Shops as
  columns and a period (issue #1272, ADR-202, FR-RPT-18 and FR-RPT-19, no migration): `ShopBlocks` lays a figure out per shop
  with a Total, `RetailShopSheets` writes Overview and Shops at a glance through `DataExportSection.writeSummary` from the
  reports' own queries and the port `retail.reports.CashOnHand` (the cash book implements it); `DataExportPeriod` is the run's
  `period` param (`this_month` by default, weekly the month to date, closing all time) and `DataExportSheets` drops the dated
  rows outside it, while a list whose date is not its period uses `register`; the integration tests
  switch it off (`bms.data-export.weekly-enabled=false`) and call `DataExportWeekly.tick`. The card is in Business set-up.
- **Built (client extras C1, issue #220, ADR-037):** migration `V51` (`ai_calls`, `ai_platform_usage`); `core.ai`, the
  language model gateway: nothing is sent unless `BMS_AI_PROVIDER=openai_compatible` with a base URL, key and model, the tenant
  has switched the assistant on (settings group `ai`, with the acknowledgement) and is named in `BMS_AI_ENABLED_TENANTS`; per
  call, daily tenant and platform token and cost caps are checked before any network call, an input screen refuses personal-data shapes, and a failed call keeps its reservation; no route, no permission, no screen
  (those are C2 to C5). Runbook: `docs/runbooks/ai-assistant.md`.
- **Built (the AI request follows the endpoint, failing calls are announced, a rejected brief is made again, issue #1363,
  ADR-209):** migration `V191` (UPDATE on the content columns of `lending_ai_briefs`, `retail_ai_briefs` and
  `lending_watch_notes`, held by a trigger to rows whose reason is `bad_request` or `auth_error`); it sits above `V190` (#1359).
  No route, permission or screen change. A base URL on Anthropic's host gets no `temperature` and only a strict `json_schema`;
  every other provider's body is unchanged and pinned by a test. **A new caller of `AiGateway` passes the schema of its answer**
  (`LlmClient.Request`, checked by `AnswerSchemas` in a test). `BMS_AI_THINKING_TOKENS` is added to each call's limit;
  `cut_short` is a failure; `Reason.rejected()` calls hold nothing and settle nothing; `AiFailureAlert` tells the operators.
- **Built (client extras C2, issue #223, ADR-037):** no migration, no route, no permission, no screen, no model call. The
  (removed again by ADR-215, #1377) public port `PortfolioFacts` of `lending.insights` (with `FactDisplay`): about forty figures of the metrics dictionary with
  display forms, polarity and week-on-week and month-on-month changes, under the caller's scope (the same rules as the insights
  endpoints) or a stored `PortfolioScope`, plus the largest branches and products from `InsightsFigures.par`; any figure over
  one to four loans or members it is computed over, and every figure that would give it back by subtraction (nested windows,
  the PAR levels, group remainders), replaced by `fewer than 5`; no officer dimension and no name; a scope read after midnight
  reads the snapshot of its day. The new module `lending.advisor`: the alias mapper (`Branch 1`, `Product A`), the prompt
  builder, and the **structured output path**: the model writes no text, it returns JSON of findings (up to three fact keys, a
  topic, an action code from the reviewed catalogue `advisor/catalogue.json`, a priority) and a watch list; `StructuredValidator`
  refuses any extra field or any string that is not an enum value or a key of a fact in the prompt (hidden, out of scope or of
  the wrong topic), and our code renders every sentence from the catalogue and the facts, with a deterministic `Fallback` when
  the answer is refused; the offline evaluation harness `AdvisorEvaluation` with its golden set. Also fixes the members
  endpoint answering 500 for a range with no decisions. Spec `docs/specs/client-extras.md` section 5.13; runbook section 9 of
  `docs/runbooks/ai-assistant.md`.
- **Built (client extras C3, issue #226, ADR-037; the brief itself replaced by ADR-215, #1377: no job, no stored row, no model):** migration `V55` (`lending_ai_briefs`, the permissions `lending.advisor.use` and `lending.advisor.configure`); in `lending.advisor` the job `lending.advisor-daily-brief` (every 15 minutes from 06:00 Kampala time; the business date is read once per run from the time it was due, so a job queued before midnight uses its own date; one brief per tenant and date, idempotent), the structured-answer path end to end (gateway, `StructuredValidator`, render from the catalogue, never store the model's text; a refused answer stores the facts-only brief with reason `validation` and still counts in the caps), the stored all-branches brief returned only to users whose branch scope covers every branch and who hold `lending.insights.all_officers` (others get the automatic summary for their scope, reason `scope`), `GET /lending/advisor/brief` (204 and no figure reads while the assistant is off, its switch or the platform list; 200 with the automatic summary on every failure path otherwise), `GET` and `PUT /lending/advisor/settings`, the Insights card (advisory label, as-of time, fact chips) and the screen `/staff/assistant` with its tour. While off no facts are read, no call is made and no card is drawn; a refusal that paid for nothing is not stored. Spec `docs/specs/client-extras.md` section 5.14; ADR-037 amendment of 2026-10-18; runbook section 10 of `docs/runbooks/ai-assistant.md`. Not built: the question box (#230), the call list.
- **Built (client extras A7, issue #233, ADR-035 amendment of 2026-10-18):** migrations `V56` (`payment_gateway_accounts`, definer functions, a CHECK in both directions between the platform scope and a platform purpose) and `V57` (the permission `core.payment_account.manage`, the tenant admin's alone, and the validation of that CHECK). Money owed to a tenant lands only in that tenant's own Pesapal merchant account: the tenant administrator opens Receive payments (`/staff/payments`), enters the consumer key and secret (sealed with the application data key through `core.identity.DataKeys`, write-only, never returned, logged or audited), and Test connection gets a token and registers the account's notification address (only the digest of its path token is stored). Saving and removing ask for a current TOTP code (`core.identity.AdminSecurity`), the other administrators are emailed, the platform's key and a key another tenant uses are refused (blind index). Routes `GET`, `PUT`, `DELETE /api/v1/payments/merchant-account`, `POST .../test`, and `GET /api/v1/platform/tenants/{id}/payment-account` (status only) with the operator's audited `POST .../release`. The poller skips, never closes, an intent whose account has no readable credentials; the data key rotation job also re-seals TOTP seeds (`core.identity.SealedSecrets`). The gateway port names an `Account` (a tenant's carries its tenant, the platform's none); a tenant gets no fallback to the platform account, in code and by test. The environment variables `BMS_PESAPAL_CONSUMER_KEY`, `_CONSUMER_SECRET`, `_IPN_ID`, `_IPN_TOKEN` and `_TENANT_ID` are gone; `BMS_DATA_KEY_PREVIOUS` carries retired data keys during a rotation (job `core.payments.reseal-accounts`). Runbook: `docs/runbooks/connect-lender-pesapal-account.md`. KTA's legal confirmation is still to be asked before the first live repayment.
- **Built (AI assistant: one true notice, everyday words, branches in answers, issue #1364, ADR-210):** no migration or
  permission; the two acknowledgement schemas gain `short_text` (always shown; `text` is the full list under a disclosure). `core.ai.AiNotice` is the one notice of what the assistant sends, built from the modules the business uses
  (`assistant-3-lending`, `-shop`, `-both`), replacing `advisor-1` and `retail-advisor-1`; its text is pinned by digest in
  `AiNoticeTest`, so a new use of the assistant, or a new field in a prompt, changes the text and raises `EDITION`. A business that
  accepted an earlier version keeps the assistant, sees a line on Home (`assistant/notice.tsx`) and accepts the new text on
  `/staff/assistant` (`AiSettings.acceptNotice`). `FigureQuestionsService.EVERYDAY_WORDS` widens the words a question may hold,
  never with a given name, and no phone or ID number leaves however it is split or spelled; a refusal says why; lending answers name the branches they cover. Insights tabs no longer shrink.
- **Built (stored nights follow the dates of what is recorded, issue #1443, ADR-223):** migration `V196`. Triggers on
  `lending_loan_transactions`, `lending_item_waivers` and `lending_loans` leave a row in `lending_snapshot_marks`; the job
  `lending.insights-rewrite` (`SnapshotRewriter`) works those nights of `lending_loan_daily_snapshots` out again. What a loan owed on a
  past day has one statement, `Positions.standing`: never write a second one, and run it only through `readOnce` (no nested loops, #1664; a plan for each run, #1684). A new table that moves what a loan owes needs its
  trigger. `BMS_LENDING_SNAPSHOTS_REWRITE_ALL` rewrites every stored night once.
- **Built (Ask your business, the backend, issue #1393, ADR-220):** migration `V195` (`ai_questions`, the assistant's own daily
  allowance: counts and closed words, never text). `POST /lending/advisor/ask` answers a question in the owner's own words as
  server-sent events. A model (`core.ai` `AssistantModel`, Anthropic's Messages API with 18 read-only lookups) picks lookups and then
  lines; **our code writes every sentence** (`AskLookups` over the new ports `LoanRecords`, `LendingPerformance.months` and
  `LoanWatchFindings`), names go out as codes (`AskQuestion`, `AskCodes`) and come back on the screen (`AskShown`), follow-ups live 30
  minutes in memory (`AskConversations`). A new sentence needs a reader in `AskLookupsTest`, which works it out again from raw
  instalments and payments and fails on a shape it does not know; a short form says what it leans on (`AskFound.Line.after`). Each
  lookup starts from its `AskFound.Cover`: what this person may not see, and days before BMS held the whole book, are said in the
  sentence. `AskRealQuestionsTest` asks the 89 questions of `OwnerQuestions` of a real model, by hand, never in CI; `AskReplayTest`
  plays the model's choices again from `ask/owner-answers.json`. A business may use it once `BMS_ASK_TENANTS` names it and
  its own administrator has accepted the notice that tells of it (`AiNotice.tellsOfAsking`, edition 3, issue #1465). A phone,
  ID or account number in a typed question is found by `kernel` `TypedNumbers`, for this and for Ask BMS on figures. The
  screen is `areas/staff/insights/ask-business.tsx`: one line at the top of Home, a box on Insights, and in Help in place of the
  question box of ADR-176, which a lender keeps while Ask your business is not offered to them. A line that speaks of a loan or a
  screen is itself the link. It follows the branch on the screen (`branch_id`, `AskLookups.chosen`) and says what the answers cover;
  the figure over an answer and the two questions under it are our code's (`AskFound.Line.figure`, `AskNext`); answers live in the
  query client's memory, of one person and one day, never on the phone. `onPersonLeft` (`auth/session.ts`) empties that memory, every screen's, when
  a session ends or another person signs in. `api/ask-business.ts` reads the events and ends every broken or silent connection in one
  plain sentence.
- **Built (the lending morning brief is three plain things to do, issue #1377, ADR-215):** migration `V194` (deletes the ended job's
  row), no permission or notice change; `GET /lending/advisor/brief` has a new body. `lending.advisor.internal.MorningBrief` ranks and
  writes at most three points (what is happening, why today, one thing to do, the screen) over the new port
  `lending.insights.MorningFigures`, live and in the caller's Insights scope; no AI, no job, nothing stored. First on Home and on
  Insights (`areas/staff/insights/morning-brief.tsx`). Gone: `PortfolioFacts`, the aliases, the catalogue, the validators,
  `AdvisorEvaluation`. **A new sentence goes with its truth in `MorningBriefTest`**, a new sample in `MorningSamples`, which
  `MorningBriefIT` builds through the real services. **A note about loan officers leaves out `StaffDirectory.platformStaff()`**, staff
  whose email is a platform operator's. The shop's brief is #1386.
- **Built (our code writes every sentence, the assistant only chooses, issue #1375, ADR-212):** migration `V193` (deletes the ended
  weekly note job's row), no permission or notice change; route `GET /retail/leakage/write-up` removed. Lending's Explain this: `lending.advisor.internal.ExplainMenu` offers points
  that are true of the period, with proved reasons and fixed next steps, and the model answers with their codes. The weekly note,
  Where money is leaking and the profit's Explain this ask no AI. **Never show a sentence a model wrote about a business's figures;
  never check free text with word lists.** A new phrasing goes with its shape in `ExplainMenuTest`, which reads every sentence back
  against 20,000 made-up periods. A new finding kind needs a `nextStep`.
- **Built (refused AI answers: the causes, the rule on record, one more try, issue #1371, ADR-211):** migration `V192`
  (`ai_calls.refused_by`; `edition` on `lending_ai_briefs`, `retail_ai_briefs` and `lending_watch_notes`; both guard functions
  replaced). No route, permission or notice change. **A use of `AiGateway` with a check of its own asks through
  `CheckedCall.ask`**, whose check returns the rule that refused, a closed word and never text; the second try, the row, the log and
  the operators' `ai.refused_alert` come with it. **Raise `EDITION` in the store when a brief's or note's prompt, schema or check
  is mended**: today's brief and this week's note, if refused before, are then made again once. Each fact in a brief's prompt names
  the topics that may cite it. Measure such a change with the `*RealAnswersTest` beside the writer (runbook section 6).
- **Built (real SMS from staging for named businesses only, issue #1359, ADR-208):** migration `V190` (`sms_channel_state.scope`,
  `sms_channel_mode_started`, `sms_named_live_since`); no permission or screen change. `BMS_SMS_MODE=named` (staging only) with
  `BMS_SMS_LIVE_TENANTS` (full ids): the chosen provider's live host is accepted in this mode alone. The provider is reached only
  through `SmsProviderRef.forTenant(id)`, which gives an unlisted business the sink; never hold an `SmsProvider` anywhere else.
  `BMS_SMS_NAMED_AUDIENCE` (`allowlist` or `customers`) has no default and must fit `BMS_SMS_ALLOWLIST`, so a lost line stops the
  start and never texts customers. Any change of what the mode covers drops the queued rows, and the database is
  asked before each real message. The demo or an unknown business on the list keeps SMS off for everyone and alerts the operator; a rehearsal or test
  business cannot be recognised. Screens and API show each business its own mode (`SmsSettings.modeFor`).
- **Built (EgoSMS as a second SMS provider, issue #1357, ADR-207):** migration `V189` (`sms_deliveries.provider` accepts
  `egosms`); no permission, screen or OpenAPI change. `EgoSmsProvider` beside `AfricasTalkingSmsProvider`, both over the shared
  `SmsHttp` (time cap, the split between certainly not sent and maybe sent); `BMS_SMS_PROVIDER=egosms` with
  `BMS_SMS_EGOSMS_BASE_URL`, `_USERNAME` and `_API_KEY`, which may be set beside the other provider's, so a switch is one
  variable and a restart; the staging guard holds the EgoSMS URL to its sandbox host too. A `Failed` answer is always a
  retried clean failure with a code of ours (`provider_refused` for words we do not know), never the provider's text. Delivery
  reports at `/api/v1/channels/sms/egosms/delivery-reports/{token}`: the path picks the adapter and the row's provider.
- **Client extras (issue #210; slices D1, D2, B1, B3, B4, C1, C2 and C3 are built):** `docs/specs/client-extras.md` specifies mobile money through Pesapal
  (ADR-035), SMS through Africa's Talking on the outbox (ADR-036), the advisory AI brief (ADR-037) and the formal
  reports pack as PDF and Excel (ADR-038), with a note on credit bureaus. The build slices are issues
  #211 to #233 in the order of the spec's section 10.
- **Built (extras slice B1, issue #212, ADR-036):** the SMS channel core in `core.notifications`: tenant,
  category and subject on the outbox row; the claim that takes transactional rows first and rotates across tenants;
  `OutboxChannel.send` returning sent, deferred, unknown or refused; the `SmsProvider` port with the Africa's Talking
  adapter, a non-sending sink (the only provider outside production), an allow-list provider and a recording fake;
  `BMS_SMS_MODE` off, sink, allowlist, live with a startup guard that refuses any non-sandbox URL or account outside
  production in every mode; the `sms_deliveries` delivery and cost log, `sms_opt_outs`, the sending window, the platform
  ceiling and the operator-only per tenant switch and cap (`PUT /platform/tenants/{tenant_id}/sms`); strict phone
  forms for SMS; savings receipts through the channel without the balance unless `sms_include_balance`; migration
  `V50`; runbooks `docs/runbooks/sms-setup.md` and `sms-incident.md`. Delivery reports are #215.
- **Built (extras slice B3, issue #218, ADR-036 second amendment):** the tenant SMS settings, migration `V52`: the settings
  group `sms` (`GET` and `PUT /settings/sms`, `If-Match`): the tenant's own switch with its cost acknowledgement (SMS needs both
  this and the operator's; no row is queued or sent while either is off, and switching on drops the backlog), the sender id
  chosen only from the operator's per tenant allow-list (`platform_sms_sender_ids`, routes under
  `/platform/tenants/{tenant_id}/sms/sender-ids`), the window (Africa/Kampala, 60 minutes at least, inside 06:00 to 21:00),
  daily and monthly caps that can be lowered under the operator's and never raised (0 means stop), and the balance switch (the
  old flat `sms_*` keys left `PATCH /settings`); the opt-out list (`/sms/opt-outs`: member rows from the member's page and
  number rows, masked, a pasted list checked first; lifting or narrowing one is the tenant administrator's, with a reason in the
  audit row); the tenant's own wording per event in a placeholder language with no
  expressions (`/notification-templates`, previews with segments and a cost estimate from the tenant's own history) and a test
  message that reaches only the sink or the allow-list and obeys the same switches, opt-outs and caps (`/sms/test-message`); the staff screens under `/staff/sms` and the
  member page's text-message choice; no new permission.
- **Built (extras slice B4, issue #221, ADR-036 third amendment):** migration `V53` (`notification_outbox.leased_until` set by the claim,
  `notification_outbox_cancel_unclaimed`, `lending_investments.notify_member`, and the operator's failed list hides what a
  reversal cancelled); no permission, route or screen. The member events of FR-NTF-02 on the outbox:
  `loan.disbursed` (the amount paid out after deducted fees), `loan.repayment_received` (amount, date, receipt number; the balance only
  when the tenant's `include_balance` is on), `loan.closed`, the two savings receipts (now through the same port), `investment.funded`,
  `investment.maturing` (a reminder, held for the tenant's window) and `investment.paid_out` (a return, the maturity payout or an early
  withdrawal). Modules queue them through the public port `core.notifications.SmsEvents` (`queueWhenActive`): the whole preparation, lookups
  included, runs in a savepoint (nothing that goes wrong reaches the money; a rollback sends nothing), the number is read without
  guessing, the key is `sms:<template>:<tenant>:<transaction>:<member>` (one row per event and member, ever). Only a staff event messages a
  member: not the seed or import ports (the seed's nightly replay passes `runDaily(date, false)`), not a request with `notify_member:
  false` (accepted only from a holder of `core.settings.manage`, else 403; audited; loan disbursement and repayment, savings deposit, withdrawal and closure, investment funding, payouts, early withdrawal), not an
  event dated more than `BMS_SMS_EVENT_MAX_AGE_DAYS` (3) days ago. A reversal queues nothing and withdraws the reversed transaction's
  unclaimed message. Each event has its own placeholder whitelist for the tenant's wording (`/notification-templates` lists eight
  events). The channel cleans every value (a line feed becomes a space, invisible and direction-changing characters go) whichever
  wording is used.
- **Built (extras slice A2, issue #213, ADR-035 second amendment):** migration `V54` (`payment_intents`, `payment_callbacks`, two platform tables for unknown notifications and counters, definer functions); `core.payments`: the gateway port, the Pesapal adapter (token cache following `expiryDate`, the http 200 with body status 500 envelope, whole shillings enforced, RegisterIPN spacing), a fake, intents (30 minute offer, 48 hour polling, one locked creator), the public notification endpoints that never trust their request and always re-query the status, the poller job `core.payments.poll` (`bms.payments.poller-enabled`, off in `IntegrationTest`, issue #487), the purpose handler registry (no real purpose until #216 and #219), audit of every transition, and the settings group `payments` (`GET` and `PUT /payments/settings`, `GET /payments/intents/{id}`, `POST /payments/intents`, `.../cancel`) off by default and bound to `BMS_PESAPAL_TENANT_ID`; outside production only the sandbox base URL starts. No permission added. Runbook: `docs/runbooks/payments.md`.
- **Built (retail sales grouping, issue #328):** no migration. `GET /retail/sales/summary?group_by=year|month|day` with the sales
  list's filters and branch scope: one grouped query per level over `retail_sales` (completed sales only in the figures, voided
  ones counted apart, per payment method counts and amounts, `profit_minor` only with `retail.profit.read` in every branch the
  figures cover), bounded to 20 years, 12 months or 31 days with `has_more` and `next_to`; the list and the summary share
  `SalesRepository.appendFilters`. All sales and Credit sales are collapsible year, month and day groups with a summary on every
  header, a day's sales loaded only when it opens (issue #341 replaced the fixed levels with a chain and nothing open to start with; `sales-grouped-state.ts`,
  `docs/specs/retail-ui-notes.md`), with the Help tours `page-sales` and `page-credit-sales`.
- **Built (retail grouping chain, issue #341):** no migration. `GET /retail/sales/summary` takes `group_by` as an ordered list from
  branch, year, month, seller, day, category and item (a single value still works) and `level` for the level answered; the parent
  selection travels as filters (`branch_id`, `from`/`to`, `seller_id`, `category_id`, `item_id`), one grouped query per level, bounded per
  level (20 years, 12 months, 31 days, 100 shops, 50 of the others) with `has_more` and `next_to` or `next_offset`; a category or an item is summed
  over the sale lines, `profit_minor` only with `retail.profit.read` in every branch covered, voided sales counted apart; the sales list also
  takes `seller_id` and `category_id`. All sales and Credit sales have a Group by control (move, remove, add, kept per user and list in
  localStorage, keyed by the user id) and open from the shop down to the items with a summary on every line and a breadcrumb (`sales-chain.tsx`,
  `sales-chain-state.ts`, `sales-group-by.tsx`, `docs/specs/retail-ui-notes.md`); the salesperson level (and `seller_id`) needs `retail.profit.read`
  in every branch the figures cover (403 otherwise, left out of `available_levels` and of the PWA's Group by; the sales list's `seller_id`
  has the same rule, and `created_by`/`voided_by` on its rows are null for a caller without profit read, unless it is their own id); a group that opens onto groups also offers
  "Show the sales"; the tours `retail-sales` (version 5), `admin-welcome`
  (version 7), `page-sales` and `page-credit-sales` (version 2) have a Group by step.
- **Built (imported sellers and the margin of All sales, issue #1252, ADR-190, FR-RET-132):** no migration, no route or field.
  Every report that groups or labels sales by seller takes the seller from `retail.stock.ImportedSellers` (`join`, `key`, `name`
  for a grouped query, `matches` for the `seller_id` filter): the user, else for an imported sale its
  `retail_import_refs.source_user` under the key `md5('import-seller:' || name)::uuid`, else `created_by`, read Unknown. Used by
  `SalesSummaryRepository` (the salesperson level), `SalesRepository.appendFilters` (`seller_id` of the list, the summary and its
  Paid by payments) and `SalesAnalysisRepository` (By seller, the dashboard's top salesperson, the AI brief's own seller, the
  evening report's sellers; `NET_LINES` carries `origin_id` so a return belongs to its sale's seller). No user is made for an old
  seller. The data export's Sold by (#1246) can move onto the same fragment. In the Profit view of All sales each row says its
  margin ("28% of sales", a hyphen with no sales), a neutral labelled meter, "best margin" and "lowest" tags and a Sort (profit
  or margin, address parameter `sort`) at every level, the periods and Paid by keeping their own order under profit; one helper, `sales-margin-state.ts`, works the margin out from the row's
  `total_minor` and `profit_minor`. Tests: `RetailImportedSellersIT`, `sales-margin-state.test.ts`, `sales-margin.dom.test.tsx`;
  help article `read-all-sales`. Follow-ups: the index on `retail_import_refs` by sale (#1262) and carrying `source_user` into
  `import_refs` before the old table goes (#1263).
- **Built (retail sale actions, issues #326, #327 and #330, frontend only):** no migration, permission or route. An opened sale and the Credit sales and All sales lists take **Record payment** and **Mark as fully paid** on a live credit sale that still owes (`POST /retail/sales/{id}/payments` with an `Idempotency-Key` kept by `usePersistedDraft`; amount defaults to the balance, cash, mobile money or bank, a date from the sale to today; shown to a holder of `retail.sale.create` at the sale's branch; an imported sale shows a note instead, which only the screen enforces for now; the payments route does not check `historical`), and an opened completed sale takes **Void this sale** (`POST /retail/sales/{id}/void`, a reason of five characters, a plain warning that stock goes back and reports drop it; shown to a holder of `retail.sale.void` at the branch; the sale then reads Voided with its reason). The forms are in `sale-actions.tsx` and their rules in `sale-actions-state.ts`; the home cards, stock list and stock value say Price and Cost, cost first. Notes: `docs/specs/retail-ui-notes.md` (Sale actions).
- **Built (credit sale recognition, issue #340, ADR-043):** slice 1, no migration. The tenant setting `credit_sale_recognition` in the group `retail.capabilities` (`on_sale`, the default and today's behaviour, or `on_payment`, the owner's rule), changed with `PUT /retail/settings/capabilities` and shown in Retail settings in plain words. The switch is one way and counts from the next business day (`credit_recognition_effective_from`, one stored date): it can be cancelled until that day, then the route refuses to switch it off (422 `credit_rule_cannot_be_switched_off`) and the operator reverts it by SQL (runbook); a credit sale is counted the way the rule stands on the later of its date and the day it was entered, a payment counts on the day it was entered and at the branch that took it (a return credited to the balance is spread over the branches that took the money), and a payment on a sale counted when the buyer pays is dated today (`counted_when_paid` on the sale). Under `on_payment` a credit sale is Sold and On credit, and counts as Received and as profit only as the buyer pays, a part payment giving part of the profit by the sale's margin (`ProfitFigures`, `CreditRecognition`): the daily profit report, the home cards and the cash book's daily savings (half of the received profit per shop per day) read the same figures; stock and the ledger are unchanged; imported credit sales stay outside the rule. `/retail/sales/summary` is not changed here (issue #341). Slice 2 adds the write-off of a buyer who never pays: migration `V64` (it sets `lock_timeout` to five seconds), `retail_sale_writeoffs`, the chart account 5140 `bad_debt_loss`, `POST /retail/sales/{id}/write-off` (its own permission `retail.credit.write_off`, administrators only; the maker-checker action `retail_sale_write_off` above the tenant's threshold), the sale's `write_off`, the loss in the daily profit report on its date, and a Write off form on the opened sale. An invoice issued after a write-off says what was paid and what was written off, never "Paid in full" (issue #354, no migration; `RetailDocumentsIT`, `retail-documents-mock.test.ts`).
- **Built (cash change on the sale form, issue #346):** PWA only, no migration, no API change, no permission. For a cash sale the form shows Amount received (whole shillings, numeric keyboard, quick buttons 1,000 to 50,000 and Exact) and Change to give in large figures; an amount below the total is refused in plain words (no part payment on a cash sale), mobile money, bank and credit hide it, and the change is display only: the sale is recorded at its total, the daily cash summary counts that total, nothing is sent or saved in the draft, and the receipt shows Received and Change given. New files `sale-change-state.ts` and `sale-change.tsx`, so a barcode scanner (#345) can edit `sale.tsx` freely; the tours `retail-sales` (version 6) and `admin-welcome` (version 9) have a Cash and change step (`docs/specs/retail-ui-notes.md`, `docs/sdd/07-api-design.md` section 7.11.20).
- **Built (close a branch, mark a branch as not stocking, issue #329, ADR-041):** migration `V61` (the first free number after `V60`): `branches.stocks_goods`, `closed_at`, `closed_reason`. Closing is the existing status `inactive` with a way back: `POST /branches/{id}/close` (`If-Match`, body `{reason?}`; refused with `branch_close_needs_reason`, in plain words with the stock value, while the branch holds stock or has a transfer on the road, until a reason is sent; nothing is posted or moved) and `POST /branches/{id}/reopen` replace `deactivate`; both are audited and need `core.branches.manage` (no permission added). The retail module supplies the check through the core port `BranchClosingCheck`. A closed branch leaves `/me`, the pickers, the forms and the default `GET /retail/stock/all-branches` (`include_closed=true` and `closed_branches` bring it back with a Closed flag; the stock-by-location report keeps it, flagged). A branch with `stocks_goods` false is refused for sales, restocks, purchase orders, goods receipts, transfers into it and their receipt, stock-takes (made and committed) and the restock side of a return with 422 `branch_not_stocking` (`RetailBranchContext`, which reads the branch row `FOR SHARE` in write transactions so it serialises with a close or a flag change); goods can still leave it (transfer source, usage and damage) and voids stay allowed; marking it needs empty shelves, no transfer on the road and no open stock-take (`branch_still_has_stock`); the importer refuses a balance row for it. The Branches screen (`/staff/setup/branches`, linked from Business set-up) lists, closes, reopens and switches stocking; the sale, restock, move-stock, stock-take and usage screens skip a branch that keeps no goods; the welcome tour is version 8 with a Branches step and the page tour is `page-branches`. Notes: `docs/specs/retail-ui-notes.md` (Branches).
- **Built (a store holds stock and does not sell, issue #366, ADR-048):** migration `V65`: `branches.sells_goods boolean NOT NULL DEFAULT true` and the check `branches_store_stocks` (a store must keep goods). A branch with `sells_goods` false is a Store: it takes restocks, goods receipts, transfers in and out, stock-takes, usage and damage like any stocking branch, and refuses a sale, a quotation, a price resolution, a payment on a credit sale, a payment on account, a refund paid out of its till and the cash book savings, bankings, withdrawals and advance repayments (expenses stay allowed) with 422 `branch_does_not_sell`; a refund for a sale made at a store is paid from the one shop the caller may sell at, else 422 `refund_branch_required` (`RetailBranchContext.requireSells`, read `FOR SHARE` like `requireStocks`). `PATCH /branches/{id}` takes `sells_goods` (also on create): marking is refused with `branch_has_open_credit_sales` while a credit sale made there still owes (core port `BranchSellingCheck`, implemented by `BranchTillCheck` in retail sales) and with `store_must_stock` when the branch would keep no goods. `/me` reports `sells_goods` per branch; the sale form, the till, the refund branch and the default branch skip a Store while the restock, goods receipt, transfer and stock-take forms include it; the Branches screen has Mark as a store (does not sell) and Sells again; the page tour `page-branches` is version 2 with a Store step. Imported credit sales never block marking. Tests: `StoreBranchIT`, `StoreBranchTillIT`. ADR-048 (Proposed). Notes: `docs/specs/retail-ui-notes.md` (Stores).
- **Built (add a branch from the app, issue #581, ADR-089):** no migration. `POST /branches` takes `stocks_goods` beside `sells_goods` (both false is 422 `store_must_stock`) and, with no `code`, makes one from the name (letters and digits in capitals, at most six, then 2, 3 and on when taken; a per-business advisory lock on add and reopen serialises the plan-limit count, so adds at the same moment never pass `max_branches` and two of one name get two codes; `ON CONFLICT` answers only a typed code that is taken, 409 `duplicate_branch_code`). The Branches screen has Add a branch for `core.branches.manage`: Name (its hint shows the code the app makes; no code is typed, the rule of #562), What is it? (Shop, Store, Head office that keeps no goods, a segmented control) and Where is it?; a full plan is said in plain words with a link to Plan and billing; a dark toast names what was added and `/me` and the branch lists are read again. Tests: `AddBranchIT` (each kind and its sale rule from creation, the made code, the plan limit, the permission, a store becoming a shop and back), `branches.dom.test.tsx`. Notes: `docs/specs/retail-ui-notes.md` (Add a branch).
- **Built (entry mistakes corrected inside the app, issues #351 and #352, ADR-044):** migration `V63` (the first free number after `V62`): `bms_name_key`, the
  generated `retail_products.name_key` and `duplicate_reason`, `retail_purchase_voids` and `retail_stock_corrections`; no new permission. A product name is kept once per
  unit (a key that folds case, accents, spaces and punctuation): create and edit refuse a repeat with 422 `duplicate_product_name` naming the existing item, an
  administrator (`core.settings.manage`) may add it anyway with a reason kept on the product (in one tap while the business asks for no reasons, #1865), `GET /retail/products/similar` gives the close names the form warns
  about, the CSV import skips a repeated name and the pilot importer reports an anomaly. `POST /retail/purchases/{id}/void` reverses a restock's movements and entries
  in one transaction, gives its prices back while it is still the latest price event, is refused in plain words when its stock moved, it is imported or a supplier
  payment stands against it, and leaves the restock in place, shown as voided (cash returns to the cash book on the day of the void; a voided credit restock is not
  owed). `POST /retail/stock/corrections` (`retail.stocktake.commit` at the branch) posts one `adjustment` of source `retail.stock_correction` with the old and new
  quantity, who, when and why, which the shrinkage, usage and profit reports never count; its 409 `stock_moved` carries `current_qty`, which the form shows at once and keeps when the list is read again (issue #370). The Past restocks screen (Correct this restock, Void and enter it again,
  the unit hint), Correct on a stock row (quantity, category, history) and the Items form's duplicate handling are in the PWA (`docs/specs/retail-ui-notes.md`).
  Deferred: merging two products already created by mistake, a maker-checker threshold for the void and the correction, a dedicated ledger account for corrections.
- **Built (entry warnings and name hints, issue #353, ADR-093, FR-RET-74, FR-RET-75):** rule based only, no AI call (the owner parked AI).
  Migration `V104` (indexes only: `(tenant_id, product_id, created_at DESC, id DESC)` on sale, purchase and transfer lines); no
  permission added. `GET /retail/products/{id}/entry-norms` (`retail.stock.read`): over the item's newest 20 purchases, sales and moves
  (voided ones left out) the median quantity in base units and the usual unit (more than half of the lines), each from 3 lines; the last
  price per piece only for someone who sees prices (ADR-055); the thresholds (10, 2, 3). `POST /retail/entry-warnings/confirmations`
  (`retail.stock.read`, 204) writes the audit row `retail.entry_warning.confirmed`. `GET /retail/products/name-hints`
  (`retail.catalogue.manage`): Did you mean (case, accents, spaces ignored; then a few letters apart) and the category of the items sharing
  the most words. Screens: Buy stock, Sell, Move stock and Count stock read each item's norms once and, on Save, show one plain warning
  next to the field (unit, quantity ten times or a tenth, a count against the records, a typed price twice or half the last) with Confirm
  (checks the screen as it is now, then saves its current values; recorded once the save succeeds) and Change (keeps the form); never disabled, never refused; Add an item and the new item on Buy stock and Count
  stock show Did you mean and Choose the category, tapped only (`entry-checks-state.ts`, `entry-checks.tsx`, `name-hints.tsx`). The
  below cost refusal, the #352 name rules, pack sizes per delivery, the category picker and item codes are unchanged. Tests:
  `EntryChecksIT`, `entry-checks-state.test.ts`, `entry-warnings.dom.test.tsx`, `name-hints.dom.test.tsx`. Notes:
  `docs/specs/retail-ui-notes.md` (Entry warnings and name hints).
- **Built (stock and restocks grouped by a chain, issue #350):** no migration, no permission. `GET /retail/purchases/summary` takes `group_by` as an ordered list from branch, year, month, supplier, day, category and item (`level`, and the parent selection as `branch_id`, `from`/`to`, `supplier_id`, `category_id`, `item_id`), one grouped query per level over the restocks' purchase movements, bounded (20 years, 12 months, 31 days, 100 shops, 50 of the others) with `has_more`, `next_to` or `next_offset`; a voided restock is counted apart, `total_minor` (what was bought at cost) only with `retail.profit.read` in every branch covered, the branch scope as the restocks list; the nil UUID is the key of "No supplier". `GET /retail/stock/summary` takes `branch` and `category` levels with the stock list's filters and answers items, negatives, value at price and, with the cost permission, at cost. `GET /retail/purchases` also takes `branch_id`, `category_id` and `product_id`. The Stock page and Past restocks stay flat until the person chooses Grouped, then offer the Group by control (`list-chain.tsx`, `list-chain-state.ts`, `stock-grouped.tsx`, `restocks-grouped.tsx`) with the screens' own rows under the last level, so Correct on a stock row and Correct this restock work inside the groups; the tours `page-stock` (version 3) and `page-restocks` (version 2) have a Grouped step (`docs/specs/retail-ui-notes.md`, `docs/sdd/07-api-design.md`, FR-RET-49).
- **Built (Controls page, issue #358, part of #357, ADR-047):** migration `V66`: the permission `retail.controls.read` (tenant administrator by default, branch scoped); no index (V34 serves the voids). `GET /retail/controls/summary`, `/groups`, `/records` and `/patterns` in `retail.reports`, read only, no new table: cards for chosen days (sales cancelled, cancelled within N minutes, goods taken back, prices changed, discounts, and sales below cost only for a caller with `retail.profit.read` in every branch covered) each with the trend against the previous period, the share of sales and a rate per 100 sales (sales with the event over sales entered, in the same units); the same by a chain of shop, person (whose sale it was, named, deactivated shown), day, reason and approver (who cancelled it), by name and never ranked, opening onto the individual records and the sale; and repeat patterns (the seller's rate more than 2 times the shop's own, from 3 cases over 10 sales, never the approver). The Controls page (`/staff/retail/controls`, `controls.tsx`, `controls-state.ts`) reuses the Group by control and the breadcrumb of the sales lists (now generic), exports the visible group as CSV, and has the welcome tour step (`admin-welcome` version 10) and the page tour `page-controls`. Restocks cancelled and quantities corrected (#356) have counts and values and no rate; credit write-offs (#349) get their card when that table is on `main`. Notes: `docs/specs/retail-ui-notes.md` (Controls).
- **Built (customer orders with delivery, issue #385, FR-RET-53 to FR-RET-57, ADR-052):** migration `V70` (renamed at merge in merge order): `retail_customer_orders`, `retail_customer_order_lines` and `retail_customer_order_events` (the history, append-only like the lines), `retail_stock_balances.reserved_qty`, the chart account 4120 `delivery_income` and the permission `retail.order.manage` (administrators and every role holding `retail.sale.create`). Routes `/retail/orders` (take, list by step, due day, source and search), `/board`, `/customer-lookup?phone=` (the whole number with its country code finds the earlier orders and the credit buyers, a `07...` or bare nine-digit number read as `+256`, so a `+254` number never finds a `+256` one with the same nine digits, issue #441), `/{id}` (with its history), `PATCH /{id}` (name, phone, place, day, fee and notes under `If-Match`), `/{id}/pack`, `/send` (who takes it), `/deliver` (**M**, also `retail.sale.create` at the shop) and `/cancel` (with a reason), and `/reports/delivery-fees` (by day, source or rider) and `/reports/cancellations`. An order records its source (WhatsApp, Instagram, Facebook, phone call, walk-in, other), is priced by `SalesService.priceLines`, and keeps its items aside through `StockLedger.reserve` under the balance row lock, so two orders for the last unit are serialised and the till cannot sell a unit kept for an order (`insufficient_stock`, every guarded movement). Delivery releases the stock and makes the sale through `SalesService.record` in the same transaction (paid in full, part now with the rest on credit through `recordPayment`, or on credit with the fee paid now, or for a credit buyer on the list with the fee on the account), and posts the fee on its own to `delivery_income`; a cash fee counts in the cash book's takings on the day it is paid, and among the voids on the day its sale is voided. An unpaid fee on the account (shown apart on the account page, paid on its order, written off with its sale) is owed wherever a buyer's debt is read (the buyer list, the balance, the statement, credit control, the customer ageing, the credit counted when paid, the Store check). A price changed when the order was taken stays one override on the sale line (`price_overridden_by`, the person who took the order); any other agreed price that today's list prices otherwise is `order_agreed`, which the Controls page does not count. Since issue #1660 (amendment 5) such a changed price keeps the resolved price, the list and the break of the order line, never those of the delivery day (`SalesService.Agreement.ofOrder`). Delivery takes the sale's trusted path (no price override, price floor or inactive item check again; the credit limit counts what goes on credit); a credit buyer's fee may go on the account (`fee_on_account`, paid later through `/{id}/fee-payment`); voiding the sale reverses the fee; a branch with open orders is not closed or made a Store (`branch_has_open_orders`); the Stock list and the item search show free and kept stock. No capability, no maker-checker. The Orders page (`/staff/retail/orders`: the board, New order with the phone first, the list and the step buttons), one order (`/staff/retail/orders/$orderId`: its history, the details that may change, the sale it became) and Delivery fees and cancellations (`/staff/retail/orders-report`), with the page tours `page-orders`, `page-order` and `page-orders-report`, the retail menu shortcut Orders right after Sale and the tile on the retail home. Tests: `RetailCustomerOrdersIT`, `RlsIsolationIT`. Notes: `docs/specs/retail-ui-notes.md` (Orders).
- **Built (change an order's items without cancelling it, issue #393, ADR-052 amendment 1):** migration `V77` (after `V76` of PR #415, issue #412, which merges first): `retail_customer_orders.items_revision` and `retail_customer_order_lines.revision` (the lines stay append-only; the current lines are those of the order's revision), the guard trigger taught the change, the history step `items_changed`. `POST /retail/orders/{id}/items` (**M**, `If-Match` and `Idempotency-Key`, `retail.order.manage` at the order's shop) takes the whole new set of lines of an order that is ordered or packed (out for delivery, delivered or cancelled: 409 `order_step_not_allowed`) and, in one transaction under the order row lock and then the balance row locks, gives back what removed or smaller lines kept and keeps the new or larger ones through `StockLedger.rehold` (netted per item, in lock order; 422 `insufficient_stock` when not enough is free). A line left as it was (same item, unit and quantity; matched by `line_no`, 0 for a new line, since #1657) keeps the price agreed through an `Agreement` entry to `SalesService.priceLines`, as on delivery; any other line, one whose quantity changed included, is priced as on taking an order (price breaks found again, an override with `retail.price.override` and a reason credited to the caller). A packed order goes back to ordered. The order keeps its number; the history says what changed, who and when. The order page has Change the items (the New order item picker and line cards) and the tour `page-order` a step for it (version 2). Tests: `RetailOrderItemChangesIT`, `order-items.dom.test.tsx`, `orders-state.test.ts`.
- **Built (installable app and Web Push, ADR-050):** migration `V68`: `push_subscriptions`
  (one row per user per device, RLS; the endpoint is unique in the tenant so a shared device moves to the next person) and the outbox channel CHECK
  widened to `push`. The PWA manifest is `BMS`, id and start page `/staff`, standalone, PNG icons 192 and 512 and maskable (`frontend/public/icons/`);
  `frontend/src/install/` captures `beforeinstallprompt` and offers the install after sign-in, on the sign-in, invitation, forgot and reset password
  pages (iPhone: the Safari steps, each with a small drawing beside its words since issue #448), waved away for 30 days per device; signed-in staff on a phone or tablet get one full page instead, once a day as Home opens and never over work (`InstallPage.tsx`, `asking.ts`, `browser.ts`, issue #1520, FR-NTF-26); the page `/staff/notifications` (Notifications and app) has the permanent install
  control, the switch Notifications on this device (permission asked only on the tap) and the person's devices, with a page tour and a step in the
  welcome tours. `public/push-sw.js` (loaded into the generated worker) shows the notification and opens the route on a tap. Backend, in
  `core.notifications`: VAPID keys from `BMS_PUSH_VAPID_PUBLIC_KEY`, `BMS_PUSH_VAPID_PRIVATE_KEY`, `BMS_PUSH_SUBJECT` (off when unset; ephemeral in dev and
  tests), RFC 8291 encryption and RFC 8292 signing on the JDK alone (`WebPushCrypto`), a `PushSender` port (real and a recording fake), an allow-list of
  push service hosts, routes `GET /notifications/push/config`, `GET` and `POST /notifications/push/subscriptions`, `POST .../unsubscribe`, `DELETE
  .../{device_id}`, the `push` outbox channel with its own 10 second sender and the outbox's retry and expiry, and the kernel event `PushNotice` that
  modules publish: a sale voided and a debt written off alone (retail sales), an approval limit raised or two-step sign-in no longer required for all
  (tenancy settings), stock dispatched to your branch (retail stock) and an approval waiting for you (approvals). Runbook `docs/runbooks/push-notifications.md`.
- **Built (everyday push notices, turn-on card and low-stock minimums, issue #412, ADR-057):** migration `V76` (directly after `V75`, the operator screens of #413, on main): `retail_stock_minimums` (an item's level for every branch, branch null, and a branch's own level, which wins; `UNIQUE NULLS NOT DISTINCT`) and `retail_notice_runs` (one row per tenant, kind and day once a daily notice was prepared; append-only). `frontend/src/push/TurnOnCard.tsx` and `turn-on.ts`: the card "Get told when something needs you?" in the staff area, the first time the installed app is opened or right after the install is accepted (`install.ts` `accepted`), only while the push state is `off`; Turn on is the tap (`push.enable()`, the switch's own path, asks for permission before awaiting anything, and says that it failed only after the server's list was read, issue #1779; off and Remove on this device go through `disable()` and `remove()` of `push.ts`, never the bare route, and hold at the next open by the note `bms.push.off`, issue #1782; **whatever ends every session of a person calls `Accounts.endEverywhere`**, which also stops their devices, and `push_device_endings`, migration `V206`, keeps those off until `subscribe` is `tapped`, issue #1792, ADR-050 decision 12c, `PushLostPhoneIT`); Not now asks again after 3 days, at most 3 times; on or blocked ends it (`localStorage` `bms.push.ask`). The Notifications and app page is unchanged. New audiences on the kernel `PushNotice`: `BranchStaff` (roles given for that branch itself, not the administrators' branchless roles) and `AnyOf`. New notices: `retail.order_new` (an order with a source other than walk-in, to the shop's `retail.order.manage` staff, not the taker), `retail.order_out_for_delivery` and `retail.order_delivered` (to the taker, unless they did it), `retail.low_stock` (after stock leaves a branch, inside a savepoint, by `LowStockRule` in `retail.stock`: below the level that applies or under 14 days of cover at the 30-day pace, whichever first, with words naming the rule; to that branch's `retail.stock.read` holders and the administrators, once per item, branch and day), `retail.credit_due` (administrators) and `retail.credit_due_branch` (holders of `retail.sale.all_sellers` at that branch, the Supervisor of #404) each morning from 08:00, and `retail.daily_summary` (administrators, counts of sales per shop, never an amount) at the business's time; the job `retail.daily-notices` (a cron on every quarter hour, nothing without push keys) prepares each daily notice once (`retail_notice_runs`); the summary time is a quarter hour up to 23:30, a summary missed while the server was down goes the next morning as `retail.daily_summary_late`, the credit notice only between 08:00 and 12:00, the pace read from completed sales as Stock health reads it, an empty shelf worded "out of stock". The tenant settings group `notifications` (five switches, all on, and `daily_summary_time`, 20:00), `GET` and `PUT /settings/notifications`, applied by `core.notifications` per template (`NotificationSwitches`; the public port `PushPreferences`); the screen Business set-up > Notifications for the business (`/staff/setup/notifications`, page tour `page-business-notifications`). Routes `GET` and `PUT /retail/products/{product_id}/stock-minimum` (`retail.stock.read`; `retail.catalogue.manage`) and `PUT .../branches/{branch_id}` (`retail.catalogue.manage` or `retail.stocktake.commit` at that branch); "Warn me when stock is below" on the item's page and on each Stock health reorder row; the reorder list uses the same rule (`min_qty`, `low_by`, `low_words`). `retail.stock` now depends on `core.notifications`, `retail.sales` on `core.jobs`. `OpenApiSnapshotIT` also writes the generated contract to `target/failsafe-reports/openapi.generated.json`, so a machine without Docker can take it from a CI run's reports. Tests: `PushEverydayNoticesIT`, `RetailStockMinimumsIT`, `RlsIsolationIT`, `turn-on-card.dom.test.tsx`.
- **Built (items with sizes and colours, issue #384, FR-RET-51, FR-RET-52, ADR-051):** migration `V69`: `retail_product_families` (the item: name, base code, category, unit; forced RLS) and four nullable columns on `retail_products` (`family_id`, `variant_size`, `variant_colour`, `variant_sort`) with an all-or-none check and a partial unique index of one variant per size and colour in an item. **A variant is a product**, so every sale, restock, transfer, stock-take, usage, return, price list, pack size and report path is per variant unchanged; every existing product keeps the four columns null and is its own single default variant (nothing copied, nothing reads differently, `MigrationOrderIT` proves it on data at V67). Routes `POST /retail/product-families` (every combination of the sizes and colours chosen once, codes `BASE-SIZE-COLOUR`, the item's prices unless a variant names its own), `GET` and `PATCH /retail/product-families/{id}` (the item's stock summed per branch over the caller's branches; a rename rewrites every variant's description, a new category moves every variant), `POST /retail/product-families/{id}/variants` (more sizes, a combination it has skipped) and `POST /retail/products/{id}/family` (an item without variants given sizes keeps its id, code, prices, stock, history and on-sale state as one of them), `POST /retail/product-families/join` and `/{id}/join` (items kept apart, one per size, become the sizes of one item, keeping ids, stock and history); an item's name is kept once per unit against items with and without sizes (ADR-044 one level up, `duplicate_reason` on the item); a product response carries `variant` only for a variant, and its name, category and unit follow its item (422 `variant_name_follows_item`, `variant_follows_item`). The sales and restock summaries group an `item` as all its variants and split it by a `variant` level offered only to a tenant with an item with sizes; an item's id as `product_id` or `item_id` finds every variant's lines. No permission added. Tests: `RetailVariantsIT`, `VariantGridTest`, `RlsIsolationIT`, `MigrationOrderIT`. Item photos are the second slice of the issue.
- **Built (item photos, issue #384 slice 2, FR-RET-58, ADR-053):** migration `V71`: nullable `photo_document_id` on `retail_products` and `retail_product_families` (composite foreign keys to `documents`). A photo is a `core.documents` upload of subject type `retail.item_photo` through `prepareImage` (PNG, JPEG or WebP by content, never SVG, 5 MB, re-encoded, 1200 px), in the private bucket under the tenant's prefix; `retail.catalogue` now depends on `core.documents`. Routes `POST` and `DELETE /retail/products/{id}/photo` and `/retail/product-families/{id}/photo` (`retail.catalogue.manage`), and `GET /retail/photos/{photo_id}` (`retail.stock.read`) through the new `Documents.readImage`, from the same origin because the content security policy allows no image host, private and cached a day, not audited per read. A product's `photo_id` is its own photo and `item_photo_id` its item's; a 240 px small copy (`retail.item_photo_small`) is stored at upload and served with `?size=small`; `readImage` holds no connection while it fetches. The PWA shows it in the item list, the item's page and every item picker (sale, restock, stock), with Add a photo on an item's edit form and page (`item-photo.tsx`); `page-sizes` tour version 2. Tests: `RetailItemPhotosIT`, `item-photo.test.ts`.
- **Built (item photos like a marketplace listing, issue #1196 slice 1, FR-RET-129, ADR-184):** migration `V173`:
  `retail_item_photos`, the ordered photos of a product or of an item with sizes and colours (exactly one), forced RLS, one row per
  document, a family's photo optionally of one of its colours. The first is the main photo and stays in `photo_document_id` of V71,
  kept in step by `PhotoListService` in the same transaction under the item's row lock, so `photo_id`, `item_photo_id`, the lists,
  pickers and the offline copy read as before; V173 copied each existing photo in as the first of its list. Routes `GET` and `POST
  /retail/products/{id}/photos` and `/retail/product-families/{id}/photos` (`colour` on a family), `DELETE .../photos/{photo_id}`,
  `PUT .../photos/order` and `.../photos/main`; at most 8 (409 `photo_limit_reached`), the #384 checks and limits, 422
  `unknown_colour` and `photo_order_mismatch`; every query also names the bound tenant. The old single photo routes now replace or
  take off the main photo of the list. A size's `item_photo_id` is its colour's first photo, else the item's main photo, in
  every product read; a colour renamed on its last size takes its photos (`PhotoListRepository.followColour`); the rows cascade
  with their item, the documents stay. PWA:
  `item-gallery.tsx` (the photo list with Make main, Earlier, Later and Take off, a group per colour, `ItemPhotoHero` whose colour
  chips switch the photo, and `PhotoViewer`, full screen with swipe, arrows, pinch or double tap zoom, one tap Close, Back closes it),
  `photo-shrink.ts` (1600 px JPEG on the phone before sending), `sale-pictures.tsx` (Sell's Search or Pictures, `pick` in the address
  and kept per phone; 24 cards at a time, each small photo loaded once in view; an item with sizes and colours asks both as chips with
  the colour's photo); `page-sizes` tour version 5. No permission added. Tests: `RetailItemPhotoListIT`, `RlsIsolationIT`,
  `item-gallery.dom.test.tsx`, `sale-pictures.dom.test.tsx`. Next slice: #1199 (the WhatsApp share and receipts).
- **Built (retail roles slice 1, issue #399, FR-RET-59 to FR-RET-61, ADR-055):** migration `V73` (renamed to the next free number at merge if another lands first): the roles `retail_storekeeper` (Storekeeper: `retail.stock.read`, `retail.stock.transfer`, `retail.stocktake.commit`, `retail.usage.report`; sends, receives, counts and reports usage at its own branches, never sells, sets or sees prices, handles money or sees cost; no `sell_minor` in any response and no price history for it, the owner's decision of 21 October 2026) and `retail_purchasing` (Purchasing: `retail.stock.read`, `retail.purchase.create`, given on top of another role to chosen people; by default only administrators restock; without `retail.profit.read` a buyer reads only the restocks, orders and receipts they recorded; a new selling price on a restock or a goods receipt also needs `retail.price.edit`, since it applies in every shop), the value of the stock at the selling price left out without `retail.profit.read` like the cost (valuation, stock summary, stock health), and the check `user_role_assignments_admin_every_branch` (an administrator always covers every branch; V73 widens any limited administrator row first). Staff per shop or store is the existing branch scope (one assignment per branch, ADR-017), no new table and no new permission; no check reads a role name, so a role added to an administrator never narrows them. The Users screen asks where a person works with a tick box per shop and store (or every one; taking off the last leaves nothing chosen, which is not saved) and offers Purchasing as a tick box on the invitation; the `page-users` tour has the step. Tests: `RetailRolesIT` (a signed-in user of each role against the retail routes, allowed, 403 or outside the branch; an administrator with no branch assignment sees every branch, report, Controls, profit and cost, also when given a storekeeper role at one store), `PermissionMatrixIT` (two new columns), `MigrationOrderIT`. Slice 2 (sellers see only their own figures) is the next pull request.
- **Built (retail roles slice 2, issue #399, FR-RET-62, ADR-055):** migration `V74` (renamed to the next free number at merge if needed): the permission `retail.sale.all_sellers` (administrators). Without it in every branch the figures cover, the sales list and its grouped summary are the caller's own sales (filtered on `created_by` in the query; another `seller_id` and the salesperson level are 403), one sale and its payments are 404 when someone else made them, and the owner dashboard, the sales analysis and both order reports (delivery fees, cancellations) are 403; the debts still owed (`owing`, `overdue`, a credit sale that still owes) are listed and open whoever made the sale, so the till can take a buyer's payment, while the grouped summary stays the caller's own; imported history (`created_by` is the import actor) is the owner's only. The Retail home shows a seller "Your sales" (today and 7 days, `own-sales.tsx`) instead of the dashboard; the Sales analysis and the orders report tiles are the owner's; the home page tour is version 2 with the step. The cash book summary, credit control, customer ageing and the order list are unchanged and named in ADR-055 for the owner to decide. Tests: `RetailSellerFiguresIT`, `RetailSalesGroupingChainIT`, the report ITs given the permission. Since the owner's decisions of 21 October 2026, also in `V74`: the cash book left the Sales role for the role `retail_till` ("Can close the till and do the banking", permission `retail.till.close`, given per person, administrators everywhere; the daily cash summary, expected banking, savings suggestion and recording savings or banking need it), a buyer's account stays open to sellers without naming the colleague who made a sale or took a payment, an order shows its values to every seller but links a sale only for its seller, and the Supervisor role (`retail_supervisor`) sees every seller's sales, totals, dashboard and analysis at its branches with no cost; the Users screen and the invitation have a "Who can do what" card built from the role words (tours `page-users` v4, `page-invite-user` v3). Tests also `RetailOwnerDecisionsIT`.
- **Built (launch hardening B, issue #425, ADR-058):** host side only, no migration and no application change. `deploy/monitor.sh`
  (`bms-monitor.timer`, every five minutes) posts to the Telegram operator chat through the existing `BMS_TELEGRAM_*` values when the site
  or a tenant sign-in page is down, a db-scheduler task failed, is stuck or overdue, disk passes 70 percent, a certificate expires within
  14 days, a backup failed or is older than 26 hours (on the host and in R2), or the restore drill failed, is older than 9 days or ran over
  the 2 hour RTO; once on start, every six hours while it lasts, once on recovery, and it pings an external heartbeat. The external uptime
  monitor is a design for Hillary to set up. `restore-drill.sh` now runs on `bms-restore-drill.timer`, times itself and records its result
  on the host, in a history file and in R2; `backup.sh` records a failed run and hands retention to the bucket with
  `BACKUP_RETENTION_ON_HOST=false` once the R2 lock and lifecycle rules are on (provider steps left for Hillary). Tests:
  `bash deploy/tests/monitor-test.sh` (CI, with shellcheck). Runbooks `docs/runbooks/monitoring-and-alerts.md`,
  `restore-from-backup.md` sections 5 to 7, `security-incident.md` and `support-and-on-call.md` (owner placeholders to fill).
- **Built (one saved Maven repository, issue #1499, ADR-226):** CI only. Backend shard 1 saves `~/.m2/repository` in the GitHub Actions
  cache as `maven-<kind of runner>-<hash of backend/pom.xml>`, on a GitHub-hosted runner only; the four shards and the api image build
  (`deploy.yml`, build context `m2`, this exact `pom.xml` only) start from it. `cache-mode: read` stops a workflow from saving caches.
  `backend/.mvn/maven.config` makes Maven try a refused download (429, 503) 6 times. A build step that shard 1 does not run is not in
  the copy. Runbook `docs/runbooks/deploy.md`, "Maven Central refuses a download".
- **Built (the frontend check in parts, issue #1678, ADR-248):** CI only. `frontend-unit`, `frontend-layout` and `frontend-app` in `ci.yml`,
  two halves each; the job `frontend` keeps the required name and only collects. A new test file is picked up by its name:
  `*.test.ts(x)` in `src/`, `*.layout.test.ts`, `*.webkit.layout.test.ts` or `*.sw.test.ts` in `layout/`; `.github/scripts/test_ci_parts.py`
  refuses any other place, a new job of `ci.yml` that no collecting job needs, and a frontend command that differs from its own list, so
  change both. `check-help-precache.mjs` needs `npm run help:videos:fetch` before the build. Runbook `docs/runbooks/deploy.md`, "The Frontend check is red or slow".
- **Built (the staging Pi restarts itself, issue #1483, ADR-225):** host side only, staging only. `deploy/pi-watchdog/`:
  `pi-net-watchdog.sh` (a service on the Pi) restarts the host after 5 minutes without a 200 from the public `/version` page, not in
  the first 10 minutes of uptime, not before an hour of uptime after its own restart (for the whole boot, by a mark with the boot id; every boot when
  the mark cannot be written), and waits up to 15 minutes for `state/deploy.lock`; `pi-online-alert.py` (a timer on another server) sends the owner a WhatsApp message after 10 minutes offline
  and when it is back, its recipient and bridge read from `/etc/pi-online-alert.env`, never from git; it saves a try before it sends, and waits 5 minutes to 6 hours after a
  failed one. Installed by hand, not part of a
  release. Tests: `deploy/tests/pi-net-watchdog-test.sh`, `pi-online-alert-test.py` (CI). Runbook `docs/runbooks/staging-pi-watchdog.md`.
- **Built (backups to a public key, issue #46 item 3, owner decision D121, ADR-129):** host side and the operator's Mac only, no
  migration and no application change. `backup.sh` pipes `pg_dump` into `age` to `BACKUP_AGE_RECIPIENT` and fails before it dumps,
  uploading nothing, when the recipient is missing or malformed or `age` is not installed; it never reads `BACKUP_ENCRYPTION_KEY`.
  `restore-drill.sh` with no argument tells the newest backup's format from its header: an age file gets a backup check (fresh,
  well formed to one X25519 recipient, sane size; `state/last_backup_check`, `drill/last_backup_check.txt` with the recipient's
  fingerprint), an old openssl file the full drill, unchanged; `--rehearse-import` refuses an age backup (exit 3).
  `deploy/restore-drill-offline.sh` is the monthly full drill on the Mac with the Keychain key, recorded locally and in
  `drill/last_offline_drill.txt`; `monitor.sh` alerts when no full restore succeeded in 35 days or the last offline drill failed.
  Tests: `deploy/tests/backup-test.sh`, `offline-drill-test.sh`, `restore-drill-test.sh`, `rehearse-import-test.sh` and
  `monitor-test.sh` (CI). Key ceremony, restore steps and rollout: `restore-from-backup.md` section 8 (by hand, by the operator).
- **Built (launch hardening A, issue #426, ADR-059, revised after the review of #433):** migration `V78` (V77 is #421's):
  `sign_in_address_failures`, the five-failure count and lock of every sign-in address that matches no account, keyed by
  its SHA-256, so it locks exactly as an account across restarts (`SignInAddressFailures`, nightly purge
  `core.identity.sign-in-failure-purge`). `core.identity`: `AuthThrottle` (was `ResetThrottle`) counts only FAILED
  requests per client IP on every public staff and operator sign-in, two-step, invitation and setup route
  (`BMS_AUTH_SIGN_IN_FAILURES_PER_IP`, 300 in 10 minutes; carrier NAT), keeps the reset buckets (20 an hour per IP, 10 an
  hour per address, 30 link uses in 10 minutes) and the second factor per account (30 in 15 minutes), never evicts a
  bucket that remembers anything, and sends Retry-After with every 429; there is no in-memory per-address sign-in
  budget. A completed reset, `POST /users/{user_id}/unlock` (tenant admin) and
  `POST /platform/tenants/{tenant_id}/users/{user_id}/unlock` (operator, with a reason) lift a lock, audited
  `core.auth.unlocked`; nothing unlocks an operator. `Passwords` runs at most `BMS_AUTH_ARGON2_MAX_CONCURRENT` (4)
  argon2id hashes, answers 503 `sign_in_busy` with Retry-After 2 to 5 seconds after two seconds, and refuses to hash
  inside a transaction: sign-in, the step-up password, invitation acceptance, the reset and the operator's first password
  read, hash with no connection held, then write. `core.notifications`: with `BMS_ENVIRONMENT=production` (read as SMS
  and Pesapal read it; `deploy/compose.yml` defaults it to production) the API refuses to start without SMTP.
  `kernel.LogRedaction` redacts secrets (keys inside longer names too, whole quoted values), Basic and Bearer
  credentials, emails, NINs in any case, Uganda numbers (`%2B`, spaced landlines) but not labelled amounts, times or
  ids, and name keys including `name=`, in linear time; PostgreSQL logs tersely; both compose files cap container logs.
  Tests: `AuthThrottleTest`, `PasswordsBoundTest`, `SignInLimitsIT`, `PasswordResetIT`, `SmtpProductionGuardTest`,
  `LogRedactionTest`, `ApiExceptionRetryAfterTest`.
- **Built (the Owner of a business, issue #442, FR-IAM-18, ADR-062):** migration `V79`: `users.is_owner` (one per business, the
  partial unique index `users_one_owner`; the check `users_owner_is_staff`; the triggers `users_owner_is_admin` and
  `user_role_assignments_owner_keeps_admin`), backfilled to the active administrator with the activated sign-up application's email,
  else the earliest active administrator (a business with none is left without an Owner, a WARNING in the migration log), and the
  operator reads `platform_tenant_overview` and `platform_tenant_admins` now naming the Owner. Not a role: the Owner holds exactly
  the tenant admin's permissions, so the matrix and every permission check are unchanged; `core.identity.internal.Owners` adds the
  rules. Only the Owner invites or promotes an administrator and changes, deactivates, resets the second factor of or re-invites
  another administrator (403 `owner_only`); nobody inside the business does any of it to the Owner (403 `owner_protected`), and the
  Owner cannot drop their own administrator role (422 `owner_must_transfer_first`). `POST /users/{user_id}/transfer-ownership`
  (the Owner's code, else password, an optional reason; refused for 24 hours after the Owner's email, phone, password or two-step sign-in changed,
  `users.contact_changed_at`, `users.second_factor_changed_at`) and `POST /platform/tenants/{tenant_id}/users/{user_id}/make-owner` (the operator's code and a
  reason) hand ownership to an active administrator only, audited on both sides for the operator; the Owner's own email or phone
  change needs the same step-up and tells the old address (`identity.contact_changed`); `POST
  /platform/tenants/{tenant_id}/users/{user_id}/invitation` (code and reason) sends a new link to an invited Owner who never joined.
  One advisory lock per business (exclusive to make or move the Owner, shared for every owner rule) serialises them. The first administrator of a new
  business is its Owner from creation; a business with no Owner keeps the rules of before. `User.is_owner`, `Me.is_owner`,
  `TenantAdmin.is_owner`. The PWA: the Owner badge, the owner-only actions hidden, Transfer ownership (`transfer-owner.tsx`), the
  two-step prompt for the Owner, the Owner line in "Who can do what", `page-users` tour v5; on the Business page the badge and Make
  the owner (`page-operator-business` v2). The OpenAPI snapshot is regenerated outside this Mac. Tests: `TenantOwnerIT`,
  `MigrationOrderIT`, `state.test.ts`, `users.dom.test.tsx`.
- **Built (owners change their own plan, issue #472, FR-SUB-03 to FR-SUB-07, ADR-073):** migration `V90` (claimed in the agreed merge order; `V80` to `V87`
  are merged, `V88` and `V89` merge before it): `subscription_module_requests` and `subscription_scheduled_changes` (forced RLS), `subscriptions.ended_on`,
  `platform_end_subscription`, the operator's definer reads and the job's list, and `app_resolve_tenant_status` answering `ended`.
  `/plan` on the business's host: the Plan and modules card (`core.settings.manage`), and, for the Owner only (ADR-062), asking for a
  module (switched on at once when the plan includes it, otherwise the operator decides), stopping one and cancelling (owner step-up;
  the day after the last day paid for, or at once when nothing is paid ahead; at least one module kept) and undoing before the day;
  `/plan/status` for every member of staff. The operator's `/platform/module-requests` (approve with a reason and the operator's code,
  optionally moving the plan; decline with a reason the Owner sees) and `/platform/scheduled-changes`. The job
  `core.platform.plan-scheduled-changes` (every quarter hour, `bms.platform.plan-changes-job-enabled`, off in `IntegrationTest`)
  applies what is due once per business. After a cancellation's end date writes answer 423 `subscription_ended`; reads, sign-in and
  the exports still work; nothing is deleted. Business set-up has the Plan and modules card with plain-words confirms, and the staff
  area the end-date banner and the read-only notice. Tests: `SelfServePlanIT`, `RlsIsolationIT`, `EmailLayoutTest`.
- **Built (a fuller shop Home, issue #485, FR-UXN-06, ADR-076):** no migration, no permission. `GET /retail/reports/home`
  (`retail.sale.read`, optional `branch_id`) answers every shop figure on Home in one read: today's sales, the takings split by cash,
  mobile money and any other way that took money, credit owed (total, customers, oldest due date), the top five items today and this
  week, a line per shop over two or more, the low stock count and the open orders; the money parts need `retail.sale.all_sellers`
  over the branches covered and are left out otherwise. Built from the dashboard, credit control and sales analysis queries
  (`HomeService`). The Shop card and the cards Takings today, Customers who owe (Credit owed until issue #1876), Top items and Each shop today (`home-cards.tsx`), each
  linking to its full page; tour `page-staff-home` v2. Tests: `RetailHomeSummaryIT`, `home-cards.dom.test.tsx`. Notes:
  `docs/specs/retail-ui-notes.md` (Shop Home summary cards).
- **Built (send feedback from inside the app, issue #447, FR-FBK-01 to FR-FBK-05, ADR-065):** migration `V80` (directly after `V79`):
  `feedback_items` (forced RLS, `SELECT` and `INSERT` only for the
  application role) and the definer functions `platform_feedback_list`, `platform_feedback_tenant`, `platform_feedback_set_status` and
  `platform_feedback_set_linked_issue`,
  each refusing a tenant-bound transaction. The new module `core.feedback`: `POST /feedback` (multipart: kind idea, problem or question,
  a message of up to 2000 characters, the page path, an optional PNG or JPEG screenshot of up to 2 MB stored as a core document of
  subject type `core.feedback`; the user agent from the request and the version and git SHA from the server's own build), `GET /feedback`
  (the caller's own, with status and reply) and `GET /feedback/{id}/screenshot`, all `@AuthenticatedEndpoint(kind = "staff")`, no
  permission added; ten an hour per person (429 `feedback_rate_limited`, counted in the database under an advisory lock); each item
  queues the `feedback.new` email to every active platform operator (the `platform_users` addresses, as the onboarding alert) in a
  savepoint, so email never blocks a send. The operator routes are in `core.platform` through the public port `FeedbackInbox`:
  `GET /platform/feedback` (newest first, `status` and `since` filters, with the linked issue), `PUT /platform/feedback/{id}/status`
  (forward only, new, seen, done, with a reply the sender sees, audited `platform.feedback.status_changed`; a reply alone keeps the
  status date), `PUT /platform/feedback/{id}/linked-issue` (the issue opened for the item, set or cleared, audited
  `platform.feedback.issue_linked`) and `GET /platform/feedback/{id}/screenshot` (the business bound
  through `TenantContext.callAs`). The PWA: the Feedback tab of the staff menu and Send feedback on the Help sheet (there is no phone
  More menu; Help is how a phone reaches it), `/staff/feedback` (the form and What you sent), the operator's Feedback tab
  (`/platform/feedback`), the tours `page-feedback` and `page-operator-feedback`, and a Feedback step in `admin-welcome` v18,
  `retail-sales` v12 and `staff-welcome` v6. Tests: `FeedbackIT`, `RlsIsolationIT`, `ModularityTest`, `feedback-state.test.ts`,
  `feedback.dom.test.tsx`, `tours-operator.test.tsx`.
- **Built (approval rules, issue #343, ADR-091, FR-APR-09):** no migration, no permission: two keys of the tenant settings row
  (`approval_switches` and the existing `approval_thresholds_minor`). `GET` and `PUT /settings/approvals` list every registered
  `ApprovalAction` of a module the business uses (returns and purchase orders while their capability is on; a return's void follows
  returns) with its switch and amount; saving needs `core.settings.manage` and the administrator's own code or password
  (`PolicyChangeGuard.requireProof`), is audited as `core.settings.approval_rules_changed`, refuses switching a lending action off
  (422 `approval_always_on`) and pushes `core.approval_policy_weakened` to the other administrators when a rule is loosened.
  `PATCH /settings` needs the same proof to change an amount. `ApprovalAction` gains `switchable`, `onByDefault`, `listed`,
  `offered` and `label`; `Approvals.rule` is the one reading of a rule; the retail modules pass the rule they read to `Approvals.request(request, rule)`
  so it is read once (`RetailApprovalRaceIT`, every retail kind), a caller that read none has a switched-off action run at once
  (a write-off still flagged and told), every caller answers by `executed()` (`ApprovalOutcomeGuardTest`), and a `PATCH /settings`
  amount that loosens a rule, 0 switching one off included, is told (`ApprovalAmountsChanged`, `PushPublishersIT`).
  Defaults keep what every business had: lending always asks, returns and purchase orders ask while their amount is above 0,
  write-offs ask by ADR-043's rule. Three new retail actions, off by default, with an administrator as checker: `retail_sale_void`
  (`POST /retail/sales/{id}/void`), `retail_stock_correction` (`POST /retail/stock/corrections`, valued at the branch's average) and
  `retail_expense` (`POST /retail/expenses`), each answering 202 `ApprovalWaiting` while it waits and running in the maker's name
  on approval. A price below cost is not an approval. Screens: Business set-up, Approval rules (`/staff/setup/approvals`, tour
  `page-approval-rules`), "Sent for approval" on the void, the correction and the expense, the action in words on Approvals, and
  the returns Hint on Retail settings links to the returns row (#575). Tests: `ApprovalRulesIT`, `RetailApprovalRulesIT`,
  `ApprovalsIT`, `RetailReturnsIT`, `RetailSaleWriteOffIT`, `RetailTradePurchasingIT`, `approval-rules.dom.test.tsx`,
  `expenses-waiting.dom.test.tsx`, `change-item.dom.test.tsx`, `sale-actions.dom.test.tsx`, `return-new.dom.test.tsx`.
- **Built (the kind of business, issue #424, ADR-092, FR-RET-33):** migration `V103`, no new permission. The Retail settings
  profile becomes "What kind of business is this?": `shops` (Shops only, the default), `stores_and_shops`, `wholesale` and
  `wholesale_and_shops`, each a preset of the six switches it governs (`BusinessTypes` in `retail.manifest`: packs, price lists,
  customer accounts, documents, purchasing, the two-step move; branch roles and returns are left as they are); the page says that
  each branch is set as a store or a shop under Branches. `V103` renames stored profiles without changing a switch, judged from
  the switches (`wholesale_and_shops` with a wholesale tool on; else `trade` to `stores_and_shops`, and `shop` to
  `stores_and_shops` with the two-step move on, else `shops`) and adds `profile_groups` to `platform_tenant_overview`, read through
  the module's group as `business_type`, shown on the operator's list and Business page. The grouped menu gains a Wholesale group between
  Money and Lending while a wholesale tool is on (read from the switches, never the kind), the Retail page lists those tiles under
  a Wholesale heading, `page-retail-settings` v5, and the new `capability-wholesale` tour. Plans, pricing, brochure prices,
  Pesapal and choosing the kind at sign-up are not touched. Screenshots `docs/ui/business-type-424/`. Tests
  `RetailBusinessTypeIT`, `RetailCapabilityGroupTest`, `RetailBranchRolesIT`, `RetailTwoStepTransfersIT`, `capabilities.test.tsx`,
  `side-menu.dom.test.tsx`, `operator.dom.test.tsx`, `tours.test.tsx`.
- **Built (one grouped menu, issue #564, ADR-086, FR-UXN-04):** PWA only, no migration, no API change. `staffMenu` in
  `frontend/src/areas/staff/menu.tsx` builds the groups (Home, Today, Stock, Money, Lending, Business) with the permission checks,
  `useMenuCounts` reads the open orders and "N low" from Home's summary, and `SideNav` and `SideMenu` (`components/side-menu.tsx`)
  draw them with `MenuShop` (`branch-picker.tsx`) at the top and `StaffMenuFoot` (`route.tsx`) at the foot: a fixed 264px sidebar
  from 720px, the drawer from the menu button at the top left of the top bar on a phone. The retail shortcuts, their cap of five,
  `RetailMenuGroup`, the folding sidebar and the foldable Shop and Lending sections are gone; `staffAreas` is the flat list the More
  page, the feature search and the tabs read. Tours `admin-welcome` v27, `retail-sales` v23, `staff-welcome` v13,
  `page-staff-home` v4. Picture `docs/ui/grouped-menu-564/menu.html`, screenshots in `docs/ui/grouped-menu-564/`. Tests:
  `side-menu.dom.test.tsx`, `side-menu-shop.dom.test.tsx`, `menu-icons.test.tsx`, `retail/permissions.test.ts`.
- **Built (Money shortcuts, issue #1276, ADR-200, FR-UXN-18):** PWA only, no migration, no API change, no permission. The Money
  page (`MoneyPage` in `areas/staff/tab-pages.tsx`) opens with Bank cash, Save, Expense and Advance as `Tile`s, from
  `moneyShortcuts` in `areas/staff/tabs.tsx`, each shown by its entry page's `canUse` (`recordBanking`, `recordSavings`,
  `recordExpense`, `recordAdvance`) and opening that page; tour `page-money` v4 (step `shortcuts`). Tests: `tabs.dom.test.tsx`.
- **Built (one main button at the bottom, issue #1506, part of #1501, ADR-229, FR-UXN-32, ui-rules rule 6):** PWA only, no migration, no
  API change, no permission. `ActionBar` (`app/ui/ActionBar.tsx`, `.action-bar` in `kit.css`) is held to the bottom of the screen at every
  width while it is the page's only one; `ActionWords` puts the amount on the button (`buttonAmount` in `areas/staff/retail/ui.tsx`).
  `AddButton`, `AddLink` and `AddHere` (`retail/screen-link.tsx`) and `SaveBar` (`lending/form-fields.tsx`) draw it. Existing loans keeps
  Record beside its answer. Tests: `sale-bar.dom.test.tsx`, `layout/amounts-whole.layout.test.ts`, `layout/buttons.layout.test.ts`.
- **Built (one page frame on laptop and phone, issue #1505, part of #1501, ADR-227, FR-UXN-31, ui-rules rule 67):** PWA only, no
  migration, no API change, no permission added. `app/ui/PageFrame.tsx` (`PageTitle`, `PageFrame`, `PageColumns`) with
  `app/ui/page-frame.css` draws the title and sets the width of every signed in page; `Gate` and the lending gates use it. A laptop has one
  shop picker (`MenuShop`) and one help button (`HelpButton` in `areas/staff/help/how-do-i.tsx`, a sheet with every way to help), and the
  breadcrumbs in the bar. `areas/staff/page-home.ts` says which row and tab a page lights. Tests: `page-frame-guard.test.ts`,
  `shop-here-layout.dom.test.tsx`, `page-home.test.ts`.
- **Built (Orders and the wholesale lists on the phone header, issue #1402, ADR-216, FR-UXN-19):** PWA only, no migration, no API
  change, no permission. Orders, Supplier payments, Documents, Quotations, Purchase orders, Goods received and Supplier invoices are in
  `LIST_SCREENS` and draw `RecordHeader`, `RecordLines` and `ListFoot` (`retail/phone-list.tsx`) below 720px; `chipsFor` makes their
  chips and `keepWithin` keeps the last answer across a filter but never across shops. `DocumentCard` and `QuotationCard` take `bare`
  for the kit's Sheet. Tests: `trade-lists-phone.dom.test.tsx`, `layout/shop-lists.layout.test.ts`.
- **Built (Items and Customers who owe on the phone header, issue #1402, ADR-216, FR-UXN-19):** PWA only, no migration, no API
  change, no permission. Both are in `LIST_SCREENS`; `ListBack` draws the arrow on every such list that is
  no tab of the session (`staffTabs`). `ItemLines` and
  `ItemHeadings` (`retail/phone-find.tsx`) draw an item with the columns of `retail/item-lines.tsx`; `BuyersPage` draws `ListRow`s that
  open `PersonRow` (`bare`) in the kit's Sheet. The main button of Items opens Quick add (`AddButton`), whose page leads to
  Add an item on a phone; `AddHere` (`screen-link.tsx`) is that button for a form on the page itself, and
  `retail/phone-list.tsx` holds what these lists share. `ListHeader` leaves the chips row out when there is nothing to filter.
  Tests: `shop-lists-phone.dom.test.tsx`, `layout/shop-lists.layout.test.ts`.
- **Built (Change an item in one sheet, issue #1472, FR-RET-46, ADR-044 as amended):** PWA only, no migration, no API change, no
  permission. `ChangeItem` (`retail/change-item.tsx`) is the button and its sheet on My stock, the item's page and Items; it takes the place of
  `stock-correct.tsx`. It saves with `retail.correctStock`, `saveOver` with `retail.updateProduct`, and `saveOver` with `priceOver`
  (`catalogue-products.tsx`, shared with the price form and its offline entry), one after another, the later over the version the earlier left.
  The item's page has the one-row bar, follows the shop chosen at the top, and is no longer in `ALL_SHOPS_PAGES`. Quantities with a unit go
  through `qtyWords`. Tests: `change-item.dom.test.tsx`, `item-page.dom.test.tsx`, `layout/item-page.layout.test.ts`. Since #1865 the last price
  paid is a field too (`retail.price.edit` with `retail.profit.read`), sent with the selling price in one `POST .../prices`; it moves no average
  (`RetailAverageCostIT`).
- **Built (a way to the minimum profit, issue #1865, FR-RET-100):** PWA only. The part of Retail settings is a section with an address,
  `/staff/retail/settings#minimum-profit` (`MINIMUM_PROFIT`, `maySetMinimumProfit` in `retail/permissions.ts`): an entry of the app's search
  ("minimum price", "minimum profit", "lowest price") and a link on Prices and stock. Tests: `feature-search-state.test.ts`, `prices-and-stock.dom.test.tsx`.
- **Built (My stock by category in one line, issue #1444, FR-UXN-19):** PWA only, no migration, no API change, no permission. On a
  phone `GroupedStock` draws `WorthLines` (`retail/stock-worth.tsx`) and gives the amounts' widths to `WorthHeadings` in `ListHeader`;
  `PickMenu` (`app/ui/PickMenu.tsx`) is the one-tap menu, `GroupPick` (`retail/group-pick.tsx`) the same for `ListGroupBy` and the
  sales `GroupBy`, with the full grouping behind More choices. `filtersOf` names every filter an export carries in its sheet. `ExportButton` stands in the bar's `BarToolsSlot` (`app/ui/bar-tools.tsx`) where there is one; `ExportPlaces` names
  its shops. Tests: `stock-phone.dom.test.tsx`, `group-pick.test.ts`, `layout/stock-grouped.layout.test.ts`.
- **Built (the phone header of My stock, issue #1395, ADR-216, FR-UXN-19):** PWA only, no migration, no API change, no
  permission. On a phone `StaffBar` has one row on the screens of `LIST_SCREENS` (`areas/staff/page-menu.tsx`, My stock alone so
  far): the menu, the shop picker, the account; `PageTop` then draws no breadcrumb, help or shop label, and `PageMenu` puts
  Refresh, Find a screen, the help and the waiting sales first in the account menu. `ListHeader` (`app/ui/ListHeader.tsx`,
  `list-header-state.ts`, `list-header.css`) holds the search with `ListFilter` in it, `ListChips` and the column headings; it
  slides by `transform` under `data-list-header` on the root. `StockLines` in `retail/stock.tsx` draws one shop's and every
  shop's stock with the lines of Prices and stock (`retail/item-lines.tsx`); `StockTable` and `AllBranchesTable` are the laptop's.
  Tests: `stock-phone.dom.test.tsx`, `list-bar.dom.test.tsx`, `list-header-state.test.ts`, `layout/stock-list.layout.test.ts` and
  its WebKit twin.
- **Built (Stock grouped says what it cost and what it sells for, issue #1397, FR-RET-143):** no route, permission or migration;
  `GET /retail/stock/summary` counts only balances above zero, as Business evaluation (ADR-197), and gains `no_buying_price_count` and
  `no_selling_price_count` in a group, `total` and `inactive_items` on the first page, and `closed_branches`. `retail/stock-grouped.tsx` draws its own rows through `TreeKind.draw` (`list-chain.tsx`; the other lists
  keep theirs) in the lines of Prices and stock (`.ps-*`, `.sw-*`): the sticky heading names the shops covered, then You paid and
  You can sell it for (`WORDS.youPaid`, `WORDS.youCanSellItFor`; the glossary guard retires "stock at cost" and "stock at price").
  `STOCK_ORDER` is category, then shop. The heading sticks at `--under-the-bars` (`retail/under-the-bars.ts`), the one place to change
  when the bars above it move. Tests: `list-grouped.dom.test.tsx`, `stock-grouped.layout.test.ts`,
  `RetailGroupedStockPurchasesIT`.
- **Built (Prices and stock, issue #1384, FR-RET-142):** no new route, permission or migration;
  `GET /retail/stock/all-branches` gains `reserved_qty` in each shop's balance (`StockRepository.kept`), so what is free is said
  for every shop as on My stock (`keptWords`). The app map gains `needs_any` (ADR-189 as amended).
  `/staff/retail/prices-and-stock` (`retail/prices-and-stock.tsx`): a line per item with the quantity, the buying price (the
  average `cost_minor` of the stock list, a column only when the server sent it) and the selling price, under one search box. It
  reads `retail.listStock` and `listStockAllBranches` under My stock's own keys, so both share one answer and one offline copy;
  a search shows the phone's own matches (`filterItems`) until the server's answer, and offline those alone. The headings of a
  phone's figures sit in the sticky `FindBar` (`.ps-*` in `retail.css`). Screen `pricesAndStock`: `retail.stock.read` and any
  permission that shows selling prices (`RetailCatalogue.maySeePrices`). First link on Stock on a laptop, a menu row, search words, tour
  `page-prices-and-stock`, article `see-prices-and-stock`. Tests: `prices-and-stock.dom.test.tsx`,
  `prices-and-stock.layout.test.ts`, `RetailRolesIT`.

- **Built (low stock counts only items that are selling, issue #1289, ADR-203, FR-RET-139 to FR-RET-141):** migration `V183`
  (`retail_stock_minimums.set_by_owner`, `retail_stock_quiet_hides`). `LowStockRule.atBranchSql` and `overBranchesSql` take a
  `since` parameter (null for the rule off) and add `sellingSql` to low: a completed sale line of the item at that branch on or
  after the window's first day (`RetailCapabilities.lowStockSellingSince`, from `low_stock_selling_days`, 30 by default). Every
  caller binds it: `StockRepository` (both lists), `StockSummaryRepository`, `DashboardRepository.counts` (Home, the badge, the
  daily brief) and `positions` (the shop lines). New `SellingStockService` and `SellingStockController`: `GET
  /retail/stock/not-selling` (`hidden=true` for the hidden ones), `POST .../not-selling/hide` and `.../unhide`, `GET /retail/stock/minimum-suggestions`, `POST .../accept`; the item's
  level route now writes `set_by_owner` true. PWA: My stock's Show gains Not selling (`NotSellingList` in
  `areas/staff/retail/not-selling.tsx`, Hide, Show hidden with Unhide, and Retire only for an item quiet at every shop the person sees), Low stock shows `SuggestedMinimums` under the list (Accept all, Accept,
  Edit), Retail settings gains "Only if it sold in the last (days)"; client `api/selling-stock.ts`; help article
  `why-only-some-items-are-low`. ITs that pin the level rule alone call `RetailTestSupport.sellingRuleOff`. Tests:
  `RetailLowStockSellingIT`, `SuggestedMinimumTest`, `RetailCapabilityGroupTest`, `not-selling.dom.test.tsx`,
  `low-stock-level.dom.test.tsx`, `screens.test.tsx`.
- **Built (How do I...?, issue #598, owner decision D51, ADR-095, FR-HLP-01 to FR-HLP-05):** PWA only, no migration, no API
  change, no permission, no AI call. The help corpus is `frontend/src/help/articles/*.md` (20 articles from the questions pilots
  asked, by job: Sell, Buy stock, Move stock, Count stock, Items and categories, Branches and stores, Users and invitations,
  Money, Loans), bundled through the `bms-help-corpus` Vite plugin as `virtual:help-corpus` with its content-hash `REVISION`
  (`frontend/src/help/corpus.ts`: parsing, `articlesFor` by the tour step rules, `searchArticles`, `articleForScreen`). Each step
  has a 412x900 WebP in `frontend/public/help/` with its caption drawn on it, taken with fabricated data by
  `frontend/scripts/help-screenshots.mjs` (`docs/ui/how-do-i-598/README.md`) and precached by the service worker. Screens: How
  do I...? on the Help sheet, `/staff/help` (search, the jobs) and `/staff/help/$articleId`, tours `page-help` and
  `page-help-article`, a How do I? link beside the breadcrumbs of a screen an article names (`HowDoILink`), and Not answered?
  Ask us opening Feedback as a question with the search typed (`/staff/feedback?ask=`). The Help and feedback step of
  `admin-welcome` v28, `retail-sales` v24 and `staff-welcome` v14 names it. A new or changed screen whose task an article
  explains updates the article and its pictures. Tests: `corpus.test.ts`, `help.dom.test.tsx`, `tours.test.tsx`.
- **Built (Ask BMS, issue #20, owner decision D52, ADR-096, FR-HLP-06 to FR-HLP-10):** migration `V108` (`help_ask_questions`,
  the question log, a hash and never the text; `help_ask_tickets`, the per-person hourly limit and the business's daily cap,
  taken under the business's advisory lock before the work; `help_ask_spend`, every provider call reserved before it and
  settled after; `help_ask_answers`, the answer cache; all forced RLS; `help_ask_platform_spend`, the DeepSeek monthly sum), the module `core.help` and `GET` and `POST /help/ask` (authenticated
  staff, no permission added). The server reads the very articles of `frontend/src/help/articles` (a Maven resource; the API
  image gets the folder as the `help` build context) with the app's revision; PostgreSQL full-text search picks up to three the
  asker's permissions, modules and locale allow, and says "a job for another role" when the best match is one they may not
  read; the question is scrubbed of phones, IDs, emails, long figures and names first; a small model phrases the answer at
  temperature 0 as JSON citing one of the articles it was given, tried Gemini, then Groq, then DeepSeek (paid, last resort,
  monthly cap, skipped until both its prices are set) through `core.ai.LlmClientFactory` (the gateway's adapter). Claude is
  never used: three provider names only, one host each in a constant allow-list (`AskProviders.ALLOWED`), and startup refused
  for anything naming Anthropic or Claude (`NeverClaudeTest`, which also scans what Ask BMS reaches and holds `core.help` to the neutral port of `core.ai`). Removing a closed business deletes its cached answers and tickets (`HelpErasure`). The cache
  key is the prompt version, the provider chain, the corpus revision, the permission matrix version, the locale, the roles, the
  permission set, the modules and the normalised question; only a confident model answer is kept. Off unless the business's id
  is in `BMS_HELP_ASK_TENANTS` (demo businesses first); keys are environment values only (`docs/runbooks/ask-bms.md`); with no
  key, all failing or the daily cap (`BMS_HELP_ASK_DAILY_QUESTIONS`) the matching articles are shown. Screen: the Ask BMS box on
  How do I...? (`areas/staff/help/ask.tsx`), the answer with its article linked, Not answered? Ask us carrying the question.
  Deferred: thumbs up and down, the "show me" tour launch. Tests: `AskBmsIT`, `NeverClaudeTest`, `QuestionScrubberTest`,
  `HelpArticlesTest`, `RlsIsolationIT`, `ask.dom.test.tsx`, `corpus.test.ts`.
- The isolation, boundary, ledger, API, actuator, route permission and contract tests run in
  `mvn verify`; CI runs them on every pull request. Staging runs on a shared ARM64 host behind a
  Cloudflare Tunnel and pulls every green build of `main` from a `staging` pointer tag; hosts are
  `{slug}-bms-staging.rincoltech.com` and `bms-staging.rincoltech.com` (ADR-018). The production
  VM is not provisioned yet; its deploy job skips with a notice until it is
  (`docs/runbooks/provision-host.md`).
- **Built (new retail shops start with default units, issue #618, ADR-098, FR-RET-01):** migration `V109` (directly after `V108`): every
  retail business, not closed, with no unit at all gets Piece, Pair, Set, Box, Pack, Kg, Litre and Metre; a business with any unit is
  left alone. From now on a business gets the same units when retail is switched on, at creation or later (the operator, the Owner's
  request, the scheduled change), in the switching transaction: the new registry `core.tenancy.ModuleSetUp`, called by `core.platform`
  for each module just switched on, bound to the tenant (the operator's module switch now runs under `TenantContext.callAs`), and
  `DefaultUnits` in `retail.catalogue` through the existing unit insert, skipping a name the business has in any case, each unit audited
  `retail.unit.created` by the system. No API, permission or screen change (the inline Add a new unit is #616). Tests:
  `RetailDefaultUnitsIT`, `MigrationOrderIT.defaultUnitsMigrationFillsOnlyRetailBusinessesWithNoUnit`.
- **Built (Quick add, issue #632, ADR-101, FR-RET-79):** no migration. `POST /api/v1/retail/quick-add` (`retail.stock`, permission
  `retail.catalogue.manage`, `Idempotency-Key`) makes the item through `RetailCatalogue.createItem` (the catalogue's own create; General and
  Piece made when left out and missing) and, with `qty`, adds exactly that quantity at the branch as one `opening` movement of source
  `retail.quick_add` posted to inventory against opening balance equity (`retail.stocktake.commit` there, checked first), all in one
  transaction; with `product_id` only the quantity is added. The Quick add screen (`/staff/retail/quick-add`): the Stock menu
  row and More, the first-run card's first action, the catalogue home, the Items page and Sell's not-found line; Add another and Sell it
  (`/staff/retail/sale?item=`). Help: How do I add an item quickly?. Tests: `RetailQuickAddIT`, `quick-add.dom.test.tsx`.
- **Built (Add many items on Import items, issue #870, ADR-101 amendment of 6 Nov 2026, FR-RET-93):** no migration, no new route.
  `POST /api/v1/retail/products/import` (#146) takes `branch_id`, the columns `qty` and `stock_only`, and `offline`; each `qty` is
  opening stock through the port `retail.catalogue.ImportedStock`, which `retail.stock` supplies (`ImportedStockAdapter`, Quick
  add's own opening stock); an apply with stock runs once per `Idempotency-Key` (`retail.catalogue` now depends on
  `core.operations`); the import needs `retail.catalogue.manage` only, a sale price below cost is a warning, and
  `kernel.CsvTable.amountMinor` refuses a comma used as a decimal point. The screen: Import items opens on the rows
  (`add-many.tsx`, pure part `add-many-state.ts`: rows, Paste a list, row checks, Save the list = check then one apply), the file
  and the setup helper under From a file; outbox entry kind `items`; linked from Items, Quick add and the first-run card; tour
  `page-import` version 5. Tests: `RetailImportWithStockIT`, `RetailProductImportIT`, `add-many-state.test.ts`,
  `add-many.dom.test.tsx`, `layout/add-many.layout.test.ts`.
- **Built (add it in place, issue #688, owner decision D75, FR-UXN-12, ADR-101 amendment of 29 Oct 2026):** PWA only, no
  migration, no API change. `PickerWithAdd` and `useAddInPlace` (`frontend/src/app/ui/PickerWithAdd.tsx`): a record picker ends
  its list with "+ Add a <thing>" for whoever holds the full add screen's permission, which opens the kit's Sheet over the form
  with only that record's fields; saved, the record is chosen and the form is as it was, cancelled, nothing is lost. The
  category picker's add row (now at the foot of its list), Counted in (`UnitPicker`), Buy stock's Supplier (no more typed new
  supplier), the purchasing `SupplierField`, `CustomerPicker` (Sell's price customer, orders, quotations) and the pack form's
  unit use it; `AddByName` draws no heading without a `title`. `design-guard.test.ts` fails a hand-built select of records
  unless `ADD_IN_PLACE_EXEMPT` names it with a reason (branches, a line's pack, the expense category, the credit buyer). Quick add's Category is needed and right under the Name ("Choose a group", Add refuses with "Choose a
  group." and focuses it, "+ Add a group"), starts with the group this person last chose at that shop (`readLastGroup`,
  `bms.quickAddGroup.*`, written once an item is added), and is never left out, so nothing goes under General unasked; tour `page-quick-add` version 2. Rule 26
  of `docs/ui-rules.md`; notes in `docs/specs/retail-ui-notes.md` (Add it in place). Tests: `quick-add.dom.test.tsx`,
  `category-picker.dom.test.tsx`, `unit-picker.dom.test.tsx`, `buy-on-credit.dom.test.tsx`, `supplier-field.dom.test.tsx`,
  `customer-picker.dom.test.tsx`, `order-quotation-customer.dom.test.tsx`, `usual-pack.dom.test.tsx`, `design-guard.test.ts`.
  Comes in cartons of (D76, packs on): the size gives the new item its own carton pack through `addPack` (the Carton unit made
  in place when missing), How many takes full cartons and loose pieces sent as pieces, the line says "3 cartons and 5 pieces",
  and a box, carton, dozen or pack is never the item's own unit; `layout/quick-add.layout.test.ts` checks it at 412 and
  1280px. Issue #695 later moves the field onto the package rows of #692.
- **Built (Set up your shop, issue #625, ADR-100, FR-RET-01, units spec section 9 step 5):** migration `V111` (directly after
  `V110`, #624, PR #627): `retail_units` gains `pack_size`, `pack_of_unit_id` and `pack_purpose`, the usual size of a
  unit that is a pack in a smaller unit and what it is for (`buy`, `sell` or `both`, the values and Used for words of a pack's
  `purpose` on an item, #624), all three or none, never a price; the units routes take and return it as
  `usual_pack`. The screen `/staff/retail/catalogue/set-up` (screen `shopSetup`, the permissions of Categories and Units), offered
  from the first-run card (#615) and the Catalogue home, asks "What kind of shop is it?" from eight bundled starting sets
  (`shop-starters.ts`), lists their categories, units and packs ticked, and adds what stays ticked through the existing create
  routes (`shop-setup-state.ts`); a name the shop has is skipped, a unit with no usual size gets one, and a second run adds
  nothing. The pack form of an item fills in the unit's usual size and its Used for (`purposeForUnit`), while a pack added through the API with no `purpose` is for `both`, as #627 set (issue #637): one pack idea, one `Purpose` type and one `PURPOSES` list (`catalogue-packs.tsx`). Help articles `set-up-your-shop` and `add-a-unit` (How do I add a unit?, which a tester asked for), page tour `page-shop-setup`.
  Tests: `RetailCatalogueManagementIT.aUnitKeepsItsUsualPackSizeAndUse`, `MigrationOrderIT`, `shop-setup-state.test.ts`,
  `shop-setup.dom.test.tsx`, the help corpus test.
- **Built (packs follow-ups of the #628 review, issue #637, ADR-100 note):** no migration. A pack added through the API with no
  `purpose` is for `both` again, as #627 set; the pack form sends the unit's usual Used for itself, and the CSV import makes its packs
  through the same `CatalogueService.createPack` (same checks, same audit). `PATCH /retail/units/{id}` takes `clear_usual_pack`, and the Units page has **Usual pack** on a unit's row: a sheet
  (`unit-usual-pack.tsx`) to change what it holds, the number and Used for, or Remove usual pack; items keep their packs. A usual
  pack was one level only (422 `unit_is_a_pack`, `unit_counted_by_pack`), until ADR-107 (#699) let it count another pack and refuse only a loop (`would_loop`).
  Set up your shop reads the units back after a `duplicate_unit`, so a unit another phone added meanwhile is not called missing,
  and leaves out a pack of a unit that is a pack itself. `PURPOSES` is the one list of purpose values, labels and words
  (`asPurpose`). Help `add-a-unit` step 6. Tests: `RetailSellingPacksIT.aPackAddedWithNoPurposeIsForBothWhateverItsUnitsUsualPurpose`,
  `RetailSellingPacksIT.theImportAddsAPackByTheSameRulesAsAddingOne`,
  `RetailCatalogueManagementIT.aUsualPackIsChangedOrClearedAndIsOneLevelOnly`, `usual-pack.dom.test.tsx`,
  `shop-setup-state.test.ts`, the help corpus test.
- **Built (clear for shop owners, issue #680):** PWA only, no migration; the data export's `cost_price` column is headed Buying
  price. Buying price and selling price everywhere a shopkeeper reads them (Average buying price, Selling price, at buying price,
  at selling price; profit reports keep Cost of goods sold), with "average cost", "cost price" and "unit cost" retired in the
  glossary guard and a design-guard test that fails a bare Price or Cost column on a retail screen; tours `page-retail-home` v5,
  `page-restock` v7 (issue #1045, the supplier step last), `page-valuation` v3. `ShopHere` names the shop once, above the content of every staff page (drawn by the staff layout in
  `areas/staff/route.tsx`), one tap switching it; every change of branch shows the info toast "You are now in <shop>." (`useBranchSwitch`).
  My stock on a phone is a card per item. A negative quantity's line total now rounds away from zero (`lineTotalMinor`). Ask BMS
  (`AskService`, prompt `ask-v2`) is told to say buying price and selling price, and an answer with a retired price word is a bad
  answer; the Sell line's price field is Selling price, and the sale lines export sheet's price column too. Tests:
  `shop-here.dom.test.tsx`, `stock-cards.dom.test.tsx`, `layout/my-stock.layout.test.ts`, `design-guard.test.ts`,
  `glossary.test.ts`, `maths.test.ts`, `DataExportIT`.
- **Built (every shop's stock on My stock, issue #807, ADR-119, FR-RET-84):** no migration and no permission. Each row of
  `GET /retail/stock` carries `shops` (`{branch_id, name, qty, negative, here}` per active shop that keeps goods, the listed one
  first), from one read of the stock balances per page, for everyone who may read stock at the listed shop; absent while the
  retail setting `other_shops_stock` (on by default, Retail settings, "Show other shops' stock to everyone") is off or
  fewer than two shops would be listed (`/me` then lists `own_shop_stock_only`, #1540). My stock lists the shops on each card and in the In stock cell, "In stock here" first; the Switch to
  button of #728 is gone. Tests: `RetailAllShopsStockIT`, `RetailAllShopsStockReadsIT`, `all-shops-stock.dom.test.tsx`, `where-is-my-stock.dom.test.tsx`,
  `layout/my-stock.layout.test.ts`.
- **Built (where each sale and usage entry is made, issue #826, ADR-122, FR-RET-87):** migration `V132`
  (`retail_entry_locations`, `retail_shop_locations`) and the permission `retail.entry_location.read` (the administrator's).
  `POST /retail/sales` (online and from the outbox) and `POST /retail/usage` take an optional `location` (422 out of range,
  never refused without it, left out of every key and fingerprint) recorded through the `retail.stock` port `EntryLocations`.
  `GET /retail/entry-locations` gives the owner the distance from the shop in words, never the coordinates; the shop's own
  location is set in Business set-up ("Shop locations", `core.settings.manage`, `GET`, `PUT` and `DELETE
  /retail/shop-locations`). The Sell and Usage and damage forms ask once (`entry-location.tsx`, `useWhereNow`, answer kept
  on the phone); the sale shows "Where" and Past usage and damage each entry's distance to the owner only. No coordinate is
  logged or audited; removal of a closed business deletes them (`EntryLocationErasure`). Staff note: help article
  `where-a-sale-is-made`. Tests: `RetailEntryLocationIT`, `EntryDistanceTest`, `entry-location.dom.test.tsx`,
  `layout/entry-location.layout.test.ts`.
- **Built (undo a wrong usage or damage entry, issue #818, ADR-123, FR-RET-88):** migration `V133` (`retail_usage_undos`,
  append-only, one row per entry at most); no new permission. `POST /retail/usage/{report_id}/undo` (`retail.sale.void` at the
  entry's branch, as a sale void; `UsageUndoService`) takes a required reason, puts every movement back with a `return` of
  source type `retail.usage_undo` at the same unit cost and reverses the shrinkage entry, both on the day of the undo; 409
  `usage_undone` the second time, 422 `usage_imported` for imported history, audit `retail.usage.undone`. Movements carry
  `undone`; Past usage and damage shows Undone in words with an icon and an Undo this entry button with a reason
  (`usage-undo.tsx`), and its grouped totals, the daily profit's usage and the stock health's usage leave undone entries
  out; Controls gains `usage_undos`; Undo this entry shows once per entry, the form names the entry's lines from the
  movement's `entry_lines` and the toast the answer's `items_back`, both counted on the server, never from the list. Tests:
  `RetailUsageUndoIT` (also two undos at once and another business's entry), `usage-undo.dom.test.tsx`,
  `controls-state.test.ts`, `layout/usage-undo.layout.test.ts`.
- **Built (damage and use as a share of stock, issue #822, ADR-127, FR-RET-92):** no migration and no permission.
  `GET /retail/reports/stock-health/damage-share` (`retail.profit.read`; `StockHealthService.damageShare`,
  `StockHealthRepository.flow`) gives per shop and item the damaged and used quantities of the period (this month by default),
  each as a whole percent of the stock that passed through: the stock at the start of the first day plus what came in
  (deliveries, stock moved in, a starting stock first set, never a voided or reversing movement), undone entries left out, no
  share on a zero base, the highest first, with a shop total. Only the shops where the caller holds the permission; any other
  branch or another business's is 404 `unknown_branch`. Stock health shows it in the Damage and use section
  (`damage-share.tsx`) with its own period picker on This month and the base in one line, only to a profit reader; the read is
  kept offline (`damage-share`); tour `page-stock-health` v4. Tests: `RetailDamageShareIT`, `damage-share.dom.test.tsx`,
  `layout/damage-share.layout.test.ts`. Issue #854: a void dated after the period leaves it as it was (`r.business_date <=
  :to`, ADR-127 Consequences); the section shows only where the person holds `retail.profit.read` at the shop chosen (any
  shop when all are chosen), so a manager of one shop looking at another sees no section; quantities are grouped in thousands.
- **Built (a receipt photo on a sale, a delivery, an expense and a usage entry, issue #819, ADR-124, FR-RET-89):** no
  migration and no permission. The catalogue's public port `ReceiptPhotos` (`ReceiptPhotoService`) stores the photo through the
  item photo's checks and limits as an `upload` document whose subject is the record (`retail.sale_receipt_photo`,
  `retail.delivery_receipt_photo`, `retail.usage_receipt_photo`, and the existing `retail.expense_receipt`); each module adds
  and serves its record's photo (`POST`/`GET .../receipt-photo` on sales, purchases, usage and expenses, and
  `POST /retail/expenses/receipt-photos` for the expense form's `receipt_document_id`) and registers a `ReceiptPhotos.Rule`, the
  record's own read check, which the catalogue makes the subject type's `DocumentAccess`. `retail.cashbook` now depends on
  `retail.catalogue`. Sales, restocks and usage movements answer `has_receipt_photo`, and an expense answers the photo as its
  `receipt_document_id`, asked of core.documents through `Documents.newestOf` (no retail module reads `documents` for it).
  A voided or undone record takes no photo (409 `record_voided`); a sale's comes from its seller or whoever may cancel sales
  there; an expense's photo belongs to one expense and its sender (409 `receipt_taken`). A photo no expense names within 24
  hours loses its file to the nightly `core.documents.unclaimed-sweep` (`UnclaimedSweep`, the claim hooks of
  `DocumentAccess`). The four forms have Add receipt photo (`receipt-photo.tsx`), sent after the save is said, bounded to 30
  seconds and never offline, and cleared by every save; the sale page, Past purchases, the expense rows and Past usage and
  damage show it small, opening full size, or offer to add one. Tests: `RetailReceiptPhotosIT`, `UnclaimedSweepIT`,
  `receipt-photo.dom.test.tsx`, `layout/receipt-photo.layout.test.ts`.
- **Built (a supplier's details and deliveries, issue #820, ADR-125, FR-RET-90):** migration `V134` (eight nullable columns
  on `retail_suppliers`: `email`, `address`, `country`, `website`, `payment_terms`, `bank_account`, `supplier_type`, `notes`,
  and the index `retail_purchases_supplier`); no new permission. A supplier carries `details` and `last_delivery_on` (the
  newest restock not voided, in the scope of the restock list, never typed); `created_at` is the date added. `GET
  /retail/suppliers` takes `q` (name, type or phone through `kernel.Search`), and `GET /retail/suppliers/{supplier_id}`,
  `/deliveries` (restocks newest day first, keyset paged, no amount, 404 for another business) and `/types` are new
  (`SuppliersService`, `SuppliersRepository`). The bank account number is in a response only for `retail.catalogue.manage`,
  who alone may save one; the audit names the changed details, never their values; `SupplierDetailsErasure` clears them when
  a closed business is removed. The Suppliers screen (`suppliers.tsx`) is searchable, its form takes every detail with the
  types used before as suggestions, and each supplier has a page (`/staff/retail/catalogue/suppliers/$supplierId`) with
  Call, Text, WhatsApp, Email and Website and its deliveries, each opening the purchase on its own page
  (`/staff/retail/restocks/$purchaseId`); tours `page-suppliers` v3, `page-supplier` v1, `page-purchase` v1. Tests:
  `RetailSupplierDetailsIT`, `MigrationOrderIT`, `suppliers.dom.test.tsx`, `layout/suppliers.layout.test.ts`.
- **Built (what a delivery should sell for, issue #821, ADR-126, FR-RET-91):** no migration and no permission. Every restock
  response carries `sell_worth_minor` (each line's base quantity times the line's own selling price, else the item's current
  one) and `expected_profit_minor` (that less `total_minor`) only for a caller with `retail.profit.read` at every branch they
  see it stock (`PurchasingService.shown`, after the idempotency store so a replay never leaks them). Buy stock draws Total
  cost, Should sell for and Expected profit (or loss) in the total's box, live (`restockWorth`, `DeliveryWorth`), and each
  Past purchases row the three the server sent; anyone else sees Total cost as before. Past purchases is a kept read
  (ADR-116). Tests: `RetailDeliveryWorthIT`, `delivery-worth.dom.test.tsx`, `layout/delivery-worth.layout.test.ts`.
- **Built (stock now and after on Buy stock, issue #967, FR-RET-94, AppSheet parity for the pilot shop):** no migration and no permission.
  `GET /retail/products/{product_id}` also carries `stock_by_branch` (`{branch_id, qty}` for each branch the caller may read
  whose balance is not zero). Buy stock reads it per line (`useQueries` on its own key `['retail', 'product-stock', id]`,
  never the `['retail', 'product', id]` entry other screens keep, a minute fresh) and says under each branch quantity In stock
  now and after this (`branchStockAfter`: the after counts every line of the item on the form, and on the edit of a posted
  delivery takes off what it put in, `deliveredInto`), only where the person holds `retail.stock.read`; a branch the answer
  leaves out holds none, as the server lists every readable branch whose balance is not zero; a profit reader at every branch on the form also sees the Amount for it (`branchAmount`), and the total's box
  gives the expected profit on cost (`profitPercent`, `DeliveryWorth percent`). Each branch quantity is the kit's `Stepper`.
  Tests: `RetailProductInactiveIT`, `delivery-worth.dom.test.tsx`, `layout/delivery-worth.layout.test.ts`.
- **Built (sales reports as in AppSheet, issue #975, FR-RET-96, for the pilot shop):** no migration and no permission. All sales and Sales
  analysis, with All branches at the top, show a shop list (`ShopRail` in `shop-rail.tsx`): All and every shop the person reads with
  its total, a tap narrowing the report to that shop; and, for a profit reader, a Cash or Profit switch (`ReportViewSwitch`) that
  makes the shop totals, the group figures of All sales (`profitView` in `sales-chain.tsx`) and the Profit and Margin columns of
  Sales analysis lead with the profit. All sales reads the shop level of `GET /retail/sales/summary` (`useShopFigures`); Sales
  analysis its `by_branch`, which now lists every shop that sold, not cut by `top` (`EVERY_SHOP`). A row of 48px chips on a phone,
  a left rail from 1024px. Tests: `RetailSalesAnalysisIT`, `shop-rail.dom.test.tsx`, `layout/shop-rail.layout.test.ts`.
- **Built (Group by amount on All sales, issue #983, FR-RET-97, for the pilot shop):** frontend only, no migration, no permission, no API
  change. A Group by amount checkbox on All sales groups the sales under an opened group by their `total_minor` (cash view) or their
  `profit_minor` (profit view, #975), each distinct value a header with count and total, smallest first, no profit figure last
  (`AmountGroups` and `amountGroups` in `sales-amount-groups.tsx`, used by `DaySales` in `sales.tsx`). Past 12 values every group
  starts closed. Tests: `sales-amount-groups.test.ts`, `sales-amount-groups.dom.test.tsx`, `layout/sales-amounts.layout.test.ts`.
- **Built (Past usage and damage, issue #145, AppSheet "Damaged or used stock not sold"):** no migration and no permission.
  `GET /retail/stock/movements` takes a repeatable `kind` filter (422 for an unknown or blank kind) and each row carries the
  item's `code`, `description` and `unit`, and for a profit reader `line_cost_minor`, the value the screen shows as is. The page `/staff/retail/usage-history` (`usage-history.tsx`, `retail.stock.read`), linked
  from Usage and damage, lists used and damaged stock newest first by date range, the Branch box and item, with the reason, and
  the value at buying price only with `retail.profit.read`; tour `page-usage-history` v1, `page-usage` v3. The parity table
  (`docs/specs/retail-ui-parity.md`) is refreshed. Each line is dated on the business clock, the day the server's from and to
  filter by; an empty list offers Record usage or damage (or Show the last year without the usage permission). The known kinds
  are `JdbcStockLedger.KINDS`, pinned to the table's check by `RetailPaymentsAndUsageIT`. Tests: `RetailPaymentsAndUsageIT`,
  `usage-history.dom.test.tsx`, `tours-retail-reports.test.tsx`, `layout/usage-history.layout.test.ts`.
- **Built (totals in the record lists, issue #816, as the owner's old app did):** no migration and no permission. The cash book
  record lists (expenses, banking, savings, withdrawals, advances; `RecordsByShop` in `cash-ui.tsx`) are drawn in the group tree
  of the sales, stock and restocks lists (`ListChain`), with a total at every level: shop, year and month, and for expenses the
  category and the day. Those lists are not paged, so `TreeKind.local` sums the groups from the rows already held
  (`cashGroups` in `cash-state.ts`) instead of a request; the newest records open on arrival, voided ones are counted apart,
  and a row without an amount leaves its group without a total. Past usage and damage gains Flat list or Grouped (shop, month,
  category, item) from the new `GET /retail/usage/summary` (`retail.stock.read`, `UsageSummaryService`), which sums the same
  movements the paged list shows; `cost_minor` only with `retail.profit.read` in every branch covered, counts and the
  quantity at item level for everyone. Tests: `RetailUsageSummaryIT`, `cash-totals.dom.test.tsx`, `usage-grouped.dom.test.tsx`,
  `layout/cash-totals.layout.test.ts`, `layout/usage-history.layout.test.ts`.
- **Built (a request that hangs times out and the app opens on the saved data, issue #1032, ADR-146, FR-RET-104, for the pilot shop):**
  PWA only, no migration, no permission, no API change. The typed API client (`frontend/src/api/client.ts`) gives every request
  a deadline (`REQUEST_DEADLINE_MS` 6 s for a read, `WRITE_DEADLINE_MS` 30 s for a write, both in `offline/connectivity.ts`): past
  it the request is abandoned, never aborted, and reads exactly as a dropped connection (`markDropped`), so the offline paths of
  ADR-067 and ADR-116 already written take over. `refreshSession()` (`auth/session.ts`) races the same 6 second deadline against
  its own shared, never-aborted request, so a late rotation can still store its token and a second caller shares the one
  rotation; a start-up on a connection that never answers (`navigator.onLine` true, nothing comes back, as the pilot shop's owner's
  Chrome tab showed) still falls back to the saved profile and the offline banner within seconds instead of an endless Loading.
  `usePatientLabel` in `areas/staff/route.tsx` turns the loading screen's own label patient 8 seconds after the app was opened, or later after
  6 seconds of silence (no read sent and no headers received, `onLineMoved`), at most 8 seconds behind the loader (#1587) ("No internet.
  Opening what is saved on this phone."), covering the whole gate (the session restore, `useActiveBranch`'s stock read and
  `useMainEntry`'s own routing alike); past it `usePatientFallbackProfile` and `storedOrDefaultBranch` (`branch-picker.tsx`) go
  on with the saved profile and the stored branch rather than only relabel the loader, for the case a refresh that itself
  succeeded still leaves a later read hanging. Two deadline misses in a row through the API client say offline the same way the
  health ping's own two misses already do (ADR-067 decision 4), each channel keeping its own count rather than sharing one
  (a slow write never counts); one answer from our own server (it carries `Bms-Build`) on either channel says online again
  at once, and offline support starting only once a profile is known believes a request that already missed its deadline at once instead of asking its own ping to say so again from zero (ADR-146 decision
  5). `usePatientFallbackProfile` only ever offers a profile this device saved that matches whoever holds the live token now
  (or none at all), checked fresh on every render rather than only once some effect next happens to catch up, since a late,
  abandoned rotation can land under a different person's cookie at any time; and never while an offline sign-out is still
  ending its session (`logoutPending`), so a phone used by one person never shows another's data under a live token for
  someone else; `useSessionRestore`'s own `offlineMe` carries the same inline guard. `refreshSession(startup)`: only a
  start-up or a reconnect restoring the session itself (`useSessionRestore`, the back-online handler, `landing.tsx`,
  `platform/route.tsx`) passes `true`; a mid-session 401 retry (`client.ts`, `lending-forms.ts`, `feedback.ts`,
  `sync-engine.ts`) gets no deadline and waits for the rotation itself, so a slow rotation on a weak link is never read
  as a refused session (the outbox stopping to ask for a sign-in). A read that fetches a file (`FILE_READ`) keeps the
  30 second deadline and never counts toward the banner. Tests: `connectivity.test.ts`, `deadline.test.ts`, `session.test.ts`, `route.dom.test.tsx` (also mounts the literal
  `StaffLayout` through the real router with `opening` stuck on a main-address open), `layout/offline-start.layout.test.ts`
  (real browser, the app's own route tree, so the real `StaffLayout`, Sell and All sales screens): after one online visit,
  offline and a black hole both reach Sell within 10 seconds, and All sales with its kept figures within 3 seconds of opening it,
  the black hole also showing the offline banner inside the same budget, and record a cash sale into the outbox (brief item 3); a refresh that answers while
  the rest hangs opens through the 8 second backstop; a black hole with nothing saved reaches sign-in within 10 seconds.
- **Built (every amount box groups as it is typed, issue #1021, ADR-141):** PWA only, no migration, no API change.
  `MoneyAmountInput` (`app/ui/MoneyInput.tsx`) is the bare grouped amount input behind `MoneyInput` (#520): it groups the
  digits live (3 -> 30 -> 300 -> 3,000 -> 30,000), keeps the cursor after the same digit once the separators move
  (`nextCaret`), takes a paste, a drop or any other multi-character insert of "30000", "30,000" or "UGX 30,000" alike
  (`moneyDigits`; a Gboard clipboard chip or voice input commits as a plain multi-character `insertText`, not
  `insertFromPaste`, and is let through the same way, review round 5), and hands back the same plain digit string a
  screen already stored; `MoneyInput` is unchanged for a field with its own label and UGX badge. A single typed "."
  does nothing, the same as a typed letter, and every digit typed after it is swallowed too, cents dropped rather than
  silently run into the whole number, filtered on the element's own native `beforeinput`, added by hand rather than
  through React's `onBeforeInput`: an Android soft keyboard (Gboard and others) reports every keydown as
  `key: "Unidentified"`, so a keydown-based filter never sees it, while the native `beforeinput` still carries the real
  character. A composing keyboard can still send a non-cancelable `beforeinput`, so a "." can land despite the
  listener; the block re-arms from the committed value itself, never from a paste or bulk insert normalised the same
  way (review round 4, finding M1), and clears on blur, a pointerdown or an arrow-key, Home, End, Page or select-all
  keydown, so stepping away or moving the caret by hand mid-attempt never leaves a keystroke swallowed with nothing on
  screen to explain why (review rounds 3 and 4). The Sell screen's selling price, Edit this sale's price, the Sell
  form's cash received (`sale-change.tsx`, converted: it reuses the shared `grouped()`/`nextCaret()` for a valid whole
  number and `groupDigitRuns()`/`nextCaretKept()` for an invalid entry (its sign, point and letter kept exactly where
  they were, review verdict on head 793a6e2 must-fix 1), not the full component, since `readReceived` in
  `sale-change-state.ts` must still see a typed "-", "." or letter whole to give its own plain-words error, which the
  component's own keystroke rejection would make unreachable) and every other UGX
  amount box in retail (Buy stock and restock, Add many, quick add, expenses, savings, banking, credit limits and
  payments on account, price lists, landed costs, supplier bills, credit notes and payments, orders, withdrawals) now
  use it. The owner's scope decision on #1021 (5 Dec 2026) moves every currency-variable amount (a lending,
  setup-helper or business amount in a tenant's, loan's or business's own currency, and the platform's own add-on and
  plan prices, each of which may take cents the shared input does not yet group; two of these, the add-on and a plan's
  monthly price, were wrongly converted in an earlier round of this pull request and are reverted, review round 6
  finding 1) to #1029, which adds a `currency` prop built on
  `EXPONENTS` and converts them, emptying the allowlist of them; none of them may use the UGX-only input meanwhile. A
  stock count's pack and carton boxes, its own loose-pieces box, and the plain stock count box in scan and the
  stock-take (`ui.tsx`'s `PacksAndPiecesFields`, and `stocktake.tsx`) now group an integer count of 1,000 or more
  too, through the shared `CountInput` (`groupedCount()`/`countChangeHandler()`), shown exactly as typed from the
  moment a decimal point appears (a part pack keeps its own digits, review verdict on head 793a6e2 must-fix 2, head
  fadcf20 must-fix 2 for the pack and carton boxes); a single typed "," is read as a "." on `CountInput`'s own
  native `beforeinput`, never ambiguous with one of our own grouping separators the way an after-the-fact check of
  the stored text still was (review verdict on head defec3d, must-fix 1). None of these boxes is a raw `<input>`
  any more, so none is named in `MONEY_INPUT_ALLOWLIST`: the two loose-pieces boxes (found through their own
  `aria-describedby`, naming "...-total") left the list the moment `CountInput` replaced their own raw `<input>`,
  the same way any other conversion lowers the pin. Each still-listed field is named with its reason in
  `design-guard.test.ts`'s `MONEY_INPUT_ALLOWLIST`, pinned at exactly 24 lines by the literal count in one test, not
  an editable constant a pull request could bump in the same diff as adding a line (review round 5, finding 5 / the
  owner's scope decision). The design-guard rule 33 (renumbered from 32 after merging main's own #1031, "An app-wide
  notice...", which took 32 first)
  (`docs/ui-rules.md`) fails a raw input, a label-less `Field`, or a `Field` whose `control` still draws a raw `<input>`
  of its own (review round 3, finding 7), over a money word, whatever its keypad or type (review round 2, finding 3: a
  numeric keypad was dropped as a gate), found either in the tag's own attributes or in a `<label htmlFor>` naming the
  same id (so an id that does not itself say money, such as `paid-${order.id}`, is still caught through its label), bar
  a type a money box never is (a date, a checkbox, a radio and the like) or a `maxLength` well past an amount's own
  digit cap together with a reason or note word (review round 5, finding 5: the length alone was a loophole), which
  excludes a date field whose id merely kept a money word from an old refactor, a checkbox whose handler passes an
  amount as a plain argument, and a free-text reason a price changed. A composed multi-character insert (an IME
  delivering "125." in one step) is never treated as a bulk insert the way a clipboard chip is (review round 6,
  finding 5), and a file named as moved to #1029 above may not draw `MoneyAmountInput` or `MoneyInput` at all, until
  #1029 gives it a currency (review round 6, should-fix 4). The display guard (issue point 3) also flags a bare
  `_minor` value's `.toLocaleString()` or a bare `String(...)` around it as a JSX text child, not only the plain
  identifier (review verdict on head 793a6e2, should-fix 4); it still cannot tell a real formatter from any other
  call, or a non-`_minor`-named bare display, from a false alarm, named in ADR-141 decision 6 rather than guessed at.
  Tests: `MoneyInput.dom.test.tsx` (a `beforeinput`-level
  `type` helper, including cases with no keydown at all for the Android path, a non-cancelable composition commit, a
  multi-character composition commit, a paste, a multi-character insert, a pointerdown, an arrow key, select-all,
  `groupDigitRuns`/`nextCaretKept` and `groupedCount`/`countChangeHandler`),
  `sale-bar.dom.test.tsx`, `edit-sale.dom.test.tsx`, `sale-change.dom.test.tsx`, `entry-warnings.dom.test.tsx`,
  `scan.dom.test.tsx`, `new-item-here.dom.test.tsx`, `stocktake.dom.test.tsx`, `design-guard.test.ts`. The owner rule
  is also carried in `docs/sdd/03-functional-requirements.md` (FR-UXN-15) and `docs/specs/retail-ui-notes.md`.
- **Built (a switched-off beneficiary typed again is offered back, issue #1039, ADR-147, FR-RET-105, for the pilot shop):** no
  migration, no new route or permission. `POST /retail/cash-parties` answers a name matching a switched-off party of the same
  kind (case blind, trimmed) with 409 `party_switched_off` (`existing_id`, `existing_name`, `may_switch_on`) instead of
  `duplicate_party`, which stays for an active match; with `switch_on: true` and `retail.expense.manage` (else 403) it switches
  that same row back on and answers 200, so old expenses keep their link. The party picker's add sheet offers "Switch on and
  choose" to whoever may, and tells anyone else to ask the owner. Tests: `RetailCashbookExpensesIT`,
  `party-picker.dom.test.tsx`.
- **Built (no typed reasons unless the Owner turns them on, issue #1042, ADR-148, FR-RET-106, for the pilot shop and every business):** The
  Owner-only setting `require_change_reasons` (default false for every business, the pilot shop being the baseline; migration `V159`
  writes the explicit false for every retail business that held no value; audited, on `/settings` and `/me`; Business
  set-up "Ask for a reason when something changes"). A test of a missing reason's refusal turns it on first
  (`RetailTestSupport.askForReasons`). Every retail reason check goes through the port `core.tenancy.ChangeReasons`
  (`keep`, `need`, the fixed reasons of `ChangeReasons.Fixed`): on, refused as before; off, a missing reason keeps a fixed one
  in the same column, so Controls groups it. A new reason on a retail route must use it, and a new reason box on a screen the
  shared `ReasonField` with `useChangeReasons()` (`frontend/src/areas/staff/retail/change-reasons.tsx`, ui-rules rule 35).
  Permissions, the minimum profit, the date rules, approvals and the offline discard are unchanged. Since #1865 a write-off keeps
  "Written off", and a second item with the same name is confirmed by the tap: the app sends `SAME_NAME` (`catalogue-names.tsx`), which the
  server takes as no reason while reasons are on. Tests: `RetailChangeReasonsIT`, `RetailSaleWriteOffIT`, `RetailProductNamesIT`, `change-reasons.dom.test.tsx`.
- **Built (Add an item right under the last line, issue #1048, ADR-149, FR-RET-109, for the pilot shop):** no migration, no endpoint,
  no permission. `AddItemBelow` and `openItemPicker` (`frontend/src/app/ui/ItemCombobox.tsx`) draw "Add an item" under the last
  line of every screen with an item search above its lines and open that screen's own picker (full screen on a phone, a card on
  a laptop); a pick adds the line, scrolls to it and focuses its quantity box. A new screen of this kind draws it too (ui-rules
  rule 36). Tests: `add-item-below.dom.test.tsx`, `layout/add-item-below.layout.test.ts`.
- **Built (an update reaches a phone in seconds, and one release gives one switch, issue #1541, ADR-150 decisions 10 to 13, ADR-088 decision 8):**
  no migration, no API change. The build writes the needed files also as about seven packs (`assets/offline-pack-<hash>.js`, JSON) and the worker's code with its
  build's list and checksums as `assets/offline-worker-<hash>.js`, the one script `sw.js` imports (`offlineFiles` in `frontend/vite.config.ts`).
  `public/offline-sw.js` copies, takes packs, then single files; an update cut short is kept; an earlier build comes back only when
  `/app-build.json` names it six times; only an install makes room on a full phone, and only after the workers in use said their build. `workerTookOver` says nothing for the page's own build. `keep-assets` keeps a pack one day. A new script the
  worker needs goes into `WORKER_SOURCES`, never into `importScripts`; `inlineWorkboxRuntime` stays on, or a lost file leaves an empty worker installed (#1687). Tests: `offline/offline-sw.test.ts`, `auto-update.dom.test.tsx`,
  `layout/switch-by-itself.sw.test.ts`, `scripts/check-help-precache.mjs`, `deploy/tests/keep-assets-test.sh`.
- **Built (the installed app opens with the data off, issue #1053, ADR-150, FR-RET-110, NFR-OFF-01, NFR-OFF-12, for the pilot shop):** PWA
  only, no migration, no endpoint, no permission. Every script, style, font and help picture of a build, its page too, is listed in
  `offline-files.json` (the `offlineFiles` plugin in `frontend/vite.config.ts`) and kept in the build's own cache `bms-assets-<build>` by
  `frontend/public/offline-sw.js`, which runs before workbox's own routes: an update saves them in its install and fails rather than take over half
  saved, a first install saves them in the background, any start online repairs a cleared cache; two builds kept. Workbox's `NavigationRoute` is off: `offline-sw.js` answers every page with the saved shell,
  else the network (6 s), else its own plain "No internet" page naming what IndexedDB holds, so a page never throws. More's You
  card says "Ready for offline: yes, saved today at 14:05." or no (`frontend/src/offline/ready.tsx`, ui-rules rule 37); installed,
  the app asks for persistent storage. The boot always ends: every route's `import()` goes through `screenFile` (15 s, then
  "No internet, and this screen is not saved on this phone yet."), the main address no longer waits on a paused read,
  `/app-config.json` has a 4 s deadline and a kept copy, and the updater and the stale-screen reload never reload while
  `appKnownOffline()` (the offline banner's state) says offline. Tests: `layout/offline-cold-start.sw.test.ts` (real Chromium, the production build, the
  real worker, the network really off; run after `npm run build` and `BMS_BUILD_SALT=next npx vite build --outDir dist-next` with `npx vitest run --config layout/sw.vitest.config.ts`),
  `ready.test.ts`, `scripts/check-help-precache.mjs`.
- **Built (an item added offline, sold and bought offline, issue #1055 first slice, ADR-151, FR-RET-111, NFR-OFF-13, for
  the pilot shop):** migration `V160` (`retail_new_item_refs`), no new endpoint or permission. Not in the list? Add it here on Sell and
  Buy stock (`keepsOffline` of `NewItemHere`) keeps a new item in the outbox as an entry of kind `item` for
  `POST /retail/products` with a temporary id (`client_ref`), shows it at once in every list the phone searches
  (`useCatalogue`, `withNewItems`) and puts it on the line; the server makes it once under `client_ref` and resolves it in
  `POST /retail/sales` and `POST /retail/purchases` (`RetailCatalogue.resolveNewItems`), refusing one that names an
  unknown id, online or offline (422 `new_item_not_recorded`). The outbox sends what uses a new item after it (`waitsOn`, `sendable`), never lets
  it hold up the rest, says which item it waits for, and fixes a refused item in place under the same id (`amendNewItem`).
  Quick add, Items and Count stock say before anything is typed that they need the internet. A later kind made offline
  (categories, parties) must be resolved by every route that names it. Tests: `RetailOfflineNewItemsIT`,
  `offline/new-items.test.ts`, `offline/offline-new-item.dom.test.tsx`, `layout/offline-new-item.layout.test.ts`.
- **Built (payments, a price change and advances kept offline, issue #1055 second slice, ADR-152, FR-RET-112, NFR-OFF-14,
  for the pilot shop):** no migration, no new endpoint or permission. The outbox carries six more kinds (`sale-payment`,
  `account-payment`, `payment-reversal`, `price`, `advance`, `repayment`, `offline/entries.ts`), each to its record's route
  under the form's key, an entry's own headers sent with it (`OutboxEntry.headers`, a price change's `If-Match`). The payment
  requests, `AdvanceRequest` and `RepaymentRequest` take the `offline` block outside what the key covers (`forKey`); a payment
  counts from the day it was taken (`OfflineEntry.madeOn`) and keeps a chosen `paid_on`, the "when the buyer pays" rule
  counting from it one day back at most without `retail.entry.backdate` (`OfflineEntry.countsFrom`); `POST /retail/products/{id}/prices`
  takes an optional Idempotency-Key (`CatalogueService.editPrices(key, ...)`), and a stale one offline reads in plain words
  (`STALE_PRICE_WORDS`). The read copy keeps accounts, advances and the Items list. Count stock says offline, before
  anything is counted, what is kept and what waits. Tests: `RetailOfflineEntriesTwoIT`, `offline/entries.test.ts`,
  `offline/offline-entries-two.dom.test.tsx`, `layout/offline-entries-two.layout.test.ts`.
- **Built (records added offline, Items and Quick add, issue #1055 last slice items 1 and 2, ADR-153, FR-RET-113,
  NFR-OFF-15, for the pilot shop):** migration `V161` (`retail_new_record_refs`), no new endpoint or permission. `POST /retail/categories`,
  `/units`, `/cash-parties`, `/suppliers` and `/customers` take `client_ref` through `NewRecordRefs` (`retail.catalogue`, lock,
  keep, resolve; 200 `Idempotent-Replayed` for the same ref, 422 `client_ref_taken`); products and Quick add resolve a temporary
  category and unit, expenses and advances a party, purchases a supplier and sales a customer, before the key. Quick add takes
  `client_ref` for its new item. The outbox carries `quick-add`, `category`, `unit`, `party`, `supplier` and `customer`
  (`RECORD_KINDS`, `OutboxEntry.newRecord`); `useRecordAdd` keeps an add of the shared sheet and `useKeptRecords` lists kept
  records in the pickers of the screens that resolve them (`keeps` on `CategoryPicker` and `UnitPicker`; Buy stock's supplier,
  Expenses' and Advances' party, Sell's offline buyer); Items and Quick add keep a new item offline, sizes, packages, a photo
  and paying from the till said to need the internet. A refused record is renamed in place (`NewRecordFix`). Tests:
  `RetailOfflineNewRecordsIT`, `offline/new-records.test.ts`, `offline/offline-new-records.dom.test.tsx`,
  `layout/offline-new-records.layout.test.ts`. Next in #1055: the stock count in the outbox, repaying an advance still on the
  phone, Move stock and usage of a new item (built, below).
- **Built (the whole count, new items moved and used, a kept advance repaid, and online only said first, issue #1055 final
  slice, ADR-154, FR-RET-114, NFR-OFF-16, for the pilot shop):** migration `V162` (the kind `advance` in `retail_new_record_refs`), no new
  endpoint or permission. `POST /retail/stocktakes` takes an optional Idempotency-Key, `commit`, `acknowledged` and `offline`
  (created and committed in one transaction, dated the day made, 409 `stock_changed_since_count` when someone else moved a
  counted item since the phone was last online or the counter's own later sale arrived first, `StockRepository.movedSince`); counts, `/transfers` and `/usage` resolve a temporary item id
  (`newItemRefs`); `POST /retail/advances` takes `client_ref` (`NewRecordRefs.Kind.ADVANCE`) and the repayment route resolves
  it. Quick add kept offline is audited `retail.entry.recorded_offline` (review of #1058). The outbox carries `stocktake`; `advance` is a record kind (`RENAMED_KINDS` keeps rename-in-place
  for the others) and `waitsOn` reads an entry's route too, and holds a later stock entry of a counted item behind a count still on the phone. Count stock reviews on the phone (`phoneReview`), keeps the count
  and takes Fix back (`COUNT_FIX_DRAFT`, `restoredDraft`); New item here keeps offline there; Move stock and usage pass
  `newItems`; Repay lists kept advances (`keptAdvancesOf`); `OnlineOnly` and `NeedsInternet` (`offline/keep-entry.tsx`) replace
  every online-only starting button offline and head the wholly online screens. Tests: `RetailOfflineCountsAndAdvancesIT`,
  `offline/counts-and-advances.test.ts`, `offline/offline-counts-and-advances.dom.test.tsx`,
  `layout/offline-counts.layout.test.ts`.
- **Built (the app's number on the count sheet, issue #1069, ADR-157, FR-RET-117, for the pilot shop):** migration `V164` (directly
  after `V163`): the permission `retail.stocktake.see_expected`, not money moving, granted to `tenant_admin`; route `GET
  /retail/stocktakes/expected` (`StockService.expected`, `StockRepository.expectedAt`), 403 without it and 404 outside the
  caller's branches. Count stock asks for it only for a holder at the branch (`holdsAt`, `SEE_EXPECTED`): each line says "In
  the app: N", a differing count says the difference (`appWords`) with Use my count (default) or Keep the app number (a
  `Segmented`; the line is left out of what is sent while that count stands, and leaves the page once the count is saved);
  the 0 button reads Finished (0) for everyone; page tour `page-stocktake` version 9 and the help article name both. The
  choice is kept on the screen only, not with the counts kept on the phone. Tests: `RetailStocktakeExpectedIT`,
  `MigrationOrderIT`, `PermissionMatrixIT` (the matrix row), `stocktake.dom.test.tsx`, `corpus.test.ts`.
- **Built (a count waits for the owner, issue #1069 owner requirements, ADR-158, FR-RET-118, for the pilot shop):** migration `V165`
  (directly after `V164`). `POST /retail/stocktakes` needs `retail.stocktake.count` (owner, storekeeper, branch manager,
  supervisor, Sales); without `retail.stocktake.commit` at the branch the count is saved `waiting` and stock does not change
  (`StockService.record`). Approve is the existing commit with `keep_app_number` (`StockService.commit`, `kept_app_number` on
  the line); `POST /retail/stocktakes/{id}/send-back` (`sendBack`, `sent_back`, final); `GET /retail/stocktakes/waiting` (the
  owner's list) and `GET /retail/stocktakes/mine` (the counter's). Commit stays with the owner and the storekeeper, so a
  manager or a supervisor never approves. Count stock: `WaitingCounts` and `WaitingReview` (Use the count or Keep the app
  number per line, Approve, Send back with a note) and `OwnCounts` in `stocktake-waiting.tsx`; Send to the owner replaces
  Review the count for a counter without commit; page tour `page-stocktake` version 11. Review of #1071: `StockService.visible`
  leaves out `expected_qty` and the differences unless the caller holds see_expected or commit at the branch (`mayKnowExpected`),
  and offline such a counter skips the phone's review; the commit refuses a line another count saved after this one was recorded
  (`StockRepository.countedAgainSince`, 409 `stock_moved_since_count` with `product_ids`), and the owner's screen keeps those
  lines at the app's number; the owner's list covers every branch with `branch_name`, on My stock too; the count's action is the
  sticky `ActionBar`. Tests: `RetailStocktakeWaitingIT`, `RetailStocktakeExpectedIT`, `MigrationOrderIT`, `PermissionMatrixIT`,
  `stocktake-waiting.dom.test.tsx`, `offline-counts-and-advances.dom.test.tsx`.
- **Built (full item names in every item search, issue #1068, ADR-156, FR-UXN-16, for the pilot shop):** PWA only, no migration, no API
  change. Every `ItemCombobox` row shows the item name and code whole, wrapped (`.cb-text` breaks a long word; `.ip-box .pr-name`
  lost its ellipsis), and grows to fit, at least `ROW_PX` (56px) with no fixed height (`.ip-local .cb-option`). The phone's windowed
  list measures each drawn row with a ResizeObserver (heights kept by the item's key, an unmeasured row counts as `ROW_PX`) and
  lays the window and its spacers out from the running totals (`rowAt`). Rule 44 of `docs/ui-rules.md`. Pictures:
  `docs/ui/full-item-names/` (`frontend/scripts/full-item-names-screenshots.mjs`). Tests: `design-guard.test.ts` (issue #1068
  block), `item-names-whole.dom.test.tsx`, `layout/item-list.layout.test.ts`.
  Follow-up (issue #1072): the list keeps the row at the top of the view when rows above it are measured (its own put back,
  `overflow-anchor: none`, since iOS Safari has no scroll anchoring), scrolls an arrow key highlight whose row grew past the bottom
  back into view, and drops the measured heights when the row width changes; the guard also covers `.cb-meta`, `.ip-box ... strong`,
  `display: -webkit-box` and `block-size`, and passes `pre-wrap`; `layout/item-screen.html?picker=offline` lays out the offline
  sale's `.cb-text strong` rows (Count stock's shape). #1087 review: `layout/item-scroll-checks.ts` climbs back up through rows
  not yet measured and holds the top row within 1px, in Chromium (`item-list.layout.test.ts`) and WebKit
  (`item-scroll.webkit.layout.test.ts`, in CI's WebKit step), and in 180px steps read three frames on, which found the spacers
  lagging a frame under reduced motion's 1ms transition, so `.ip-local .cb-list` takes no transition.
  Issue #1166: that check asserts directly that the spacers take no transition. After each step it waits up to 2s for the top
  row to read the same on three frames running, then holds it within 1px. That wait showed a real 3px jump in WebKit: a row
  drawn in the view was left to the observer's late report and, once scrolled above the top row, put back as if it had just
  grown, so every new row is now read in the commit that draws it and the put back moves the top row back to where it was drawn
  (ADR-156, follow-up for #1166). Three frames on, the row must have moved less than a row (put
  back before paint); a smaller early jump counts as a late step, and more than 2 late steps of 12 fail. The climb runs once
  and prints its worst wait. Issue #1236 (slice 2 of #1166): the remaining WebKit jump (5px to 48px) was a real bug: the mouse the opener's click left over
  the list got WebKit's hover after a scroll, which highlighted the row under it, and the highlight effect then scrolled that
  half-hidden top row into full view by its counted offset, between the scroll and the put back. Only an arrow key highlight now
  moves the whole list (`keyed`), and only a pointer that really moved highlights a row (a mousemove at the same place, as
  WebKit sends when rows move under a still pointer, is ignored); `checkHoverHolds` (after an ArrowDown) and
  `checkKeysAndTypingMove` run in Chromium and WebKit. The period picker's Cash summary flake was a real bug: Custom tapped before the days loaded, the
  drill-down's arrival levels pushed over the sheet's step and shut it; `useDrillOpen` now waits while an overlay's step is
  current (`overlayOpen` in back.tsx, ADR-159). The slowed offline copy mount is timed on 3 pages: median under 1000ms, worst under 2500ms. Typing clears the arrow key flag; the live floor check answers an
  unknown `customer_id` 422 `unknown_customer` as resolve does. Issue #1091: a touch fling in Chromium with touch emulation
  (`item-list.layout.test.ts`, real touch events through CDP) climbs through rows not yet measured with no step back, no blank
  space and no stop after the finger lifts; it found the row divider's border making the first drawn row 1px shorter, so the
  windowed list draws the divider as an inset shadow; a row as tall as ROW_PX is kept as ROW_PX and not read again.
- **Built (back goes back one step at a time, issue #1075, ADR-159, FR-UXN-17, for the pilot shop):** PWA only, no migration, no API
  change, staff screens only. `BackArrow` (`frontend/src/app/back.tsx`) at the top left of the staff bar, before the menu
  button, on every screen but the person's layout's Home, 48px, "Back" for a screen reader; `stepBack` goes to the previous
  step of the session (`__TSR_index` above 0), else one drill-down level up in place, else the breadcrumb parent
  (`useParentCrumb`). Drill-down levels are the `drill` search parameter (`useDrillOpen` in `drill-ui.tsx` replaces
  `useDrillHistory`; `[]` is the top; `useMissingChoice` cuts a key the level lacks); tabs, view filters and records opened
  in place are their own parameters (`useAddressText`, `useAddressValue`, `useAddressRecord`, `useAddressJson`), and
  `useAddress().go` keeps them on a write to the same screen. Every overlay takes a history step with its depth
  (`useBackCloses`, `pushOverlayStep`) and closes first. Rule 45 of `docs/ui-rules.md`. Pictures: `docs/ui/back-arrow-1075/`.
  Tests: `src/app/back.dom.test.tsx`, `sales-chain.dom.test.tsx`, `cash-totals.dom.test.tsx`, `list-grouped.dom.test.tsx`,
  `side-menu.dom.test.tsx`.
- **Built (prices and packs, issue #1080, ADR-160, FR-RET-33, FR-RET-35, FR-RET-45, for the pilot shop):** PWA only, no migration, no
  API change. The menu's Prices and packs group (Price lists, Cartons and boxes, each with a muted line, `MenuLink.hint`,
  read as the link's description) before Wholesale; the same on More and on the Retail page (`PRICES_AND_PACKS` in
  `retail/permissions.ts`). Cartons and boxes opens Items with `packs=yes` and the line "Tap an item to add its carton or
  box." The item page adds a pack only with the ladder's Add a bigger package (`AddBigger` in `package-ladder.tsx`: It
  holds, Used for, the selling price); the Add a pack form of `PackEditor` is gone. Buy stock's unit hint shows only when the
  item has no active pack of the chosen unit (`chosenUnitHint`); past purchases have no unit hint. Pictures: `docs/ui/prices-and-packs-1080/`. Tests:
  `side-menu.dom.test.tsx`, `home.dom.test.tsx`, `record-links.dom.test.tsx`, `package-ladder.dom.test.tsx`,
  `usual-pack.dom.test.tsx`, `units-ui.test.tsx`, `restocks.dom.test.tsx`. Follow-ups (issue #1083): feature search keeps
  Cartons and boxes beside Items (`featureKey`, the path with its search) and the full Price lists line; the packs line reads
  "Pieces, kg or metres in each pack" (shortened in issue #1085); Enter is stopped only in a pack field, not on its buttons; another unit puts It
  holds back to the biggest package and a filled in usual size follows It holds; the cartons tour (still version 3, so it is not shown again) says Cartons and
  boxes. Tests: `feature-search-state.test.ts` and the ones above.
- **Built (version, build number and copyright, issue #1097, ADR-161, FR-TEN-13):** `frontend/src/app/about.tsx` makes
  "Version 0.1.0 (build N)" from `package.json` and `VITE_BMS_BUILD_NUMBER` (the Deploy workflow's `github.run_number`, passed as
  the web image's `BUILD_NUMBER` build argument), "(dev build)" without it; `AboutApp` is the last thing on More, Business set-up
  and Retail settings, with the sha tag under the line; `VersionNote` sits under the sign-in form; the shell's `Footer` adds the
  copyright line with the year at run time. `sendFeedback` sends `client_version`, `client_build_number` and `client_sha`; the
  server keeps each in its own shape as one line in `feedback_items.client_build` (migration `V167`, `platform_feedback_list`
  made again with the column) and the operator's Feedback list shows it as App. Rule 46 of `docs/ui-rules.md`. Pictures:
  `docs/ui/about-1097/`. Tests: `src/app/about.dom.test.tsx`, `tabs.dom.test.tsx`, `setup.dom.test.tsx`,
  `savings-settings.dom.test.tsx`, `sign-in.dom.test.tsx`, `platform/feedback.dom.test.tsx`, `layout/about-app.layout.test.ts`,
  `FeedbackClientBuildTest`, `FeedbackIT`.
- **Built (help videos, first batch, issue #1098, ADR-162, FR-HLP-16 to FR-HLP-19; issue stays open for the other scenarios):**
  PWA and tooling only, no migration, no API change. `frontend/src/help/videos/`: the recorder `record.mjs` (Piper voice,
  Playwright video at 412x860, 0.5 s crossfades, captions band and WebVTT, MP4 H.264 High yuv420p AAC under 8 MB, poster),
  the driver `driver.mjs` (tap circle with ripple, smooth scroll, human typing) and three scripts: record a sale, buy stock,
  sell packs at their own price; output in `frontend/public/help-videos/` and `manifest.json`. The fabricated Demo Shop seed of
  the retail mock (`retail-mock-demo-shop.ts`, `VITE_RETAIL_MOCK_SEED=demo-shop`). `HelpVideo` (`areas/staff/help/video.tsx`)
  at the top of an article: poster, inline, no autoplay, no preload, captions track, transcript. `make help-videos`,
  `npm run help:videos`, the Help videos workflow (by hand or on a script change, artifact `help-videos`), Caddy serves
  `/help-videos/*` without the fallback. Tests: `video.dom.test.tsx`, `videos.test.ts`, `check-help-precache.mjs`. Runbook
  `docs/runbooks/help-videos.md`.
- **Built (help videos, second batch and video files out of git, issues #1098 and #1105, ADR-162 decision 9):** six more scripts
  (sell or buy in cartons, add an item, count stock, move stock store to shop, close the day, invite someone; sell on credit,
  price lists and expenses have no article yet, so no video). The MP4, poster and captions files are no longer in git
  (`frontend/public/help-videos/` is ignored): they are assets `<article>-<version>.<kind>` of the rolling `help-videos` release,
  added by `npm run help:videos:publish` (`make help-videos-publish`, or the Help videos workflow run by hand with publish) and
  fetched and checked by SHA-256 by `npm run help:videos:fetch` (`frontend/scripts/help-videos.mjs`), which the web image's
  Dockerfile and CI's unit test parts run; `manifest.json` names each file's SHA-256. A video script may answer the core API with
  its own fabricated `routes` (invite someone). The weekly Help videos run is on a GitHub-hosted runner. Offline, the video block
  shows the internet line and the transcript.
- **Built (help videos house style, issue #1192, ADR-183):** `record.mjs` records with the DevTools screencast at device scale 2
  (824 x 1800) and Kokoro (`tts.py`), `driver.mjs` draws the caption bar, finger, rings and spotlight in the page (`tap`, `type`,
  `choose`, `show`); the nine scripts are in steps with captions; new scripts `add-an-item-quickly` and `getting-your-shop-ready`
  on the `new-shop` seed, and `name-your-shop` (article `name-your-shop.md`) on the `unnamed-shop` seed, against #1191's step. The seed's screen names are plain (Mango Tree Shop, Main Shop, Back
  Store). The videos are re-recorded and published after review (`NOT_YET_RECORDED` in `videos.test.ts` lists the new ones).
- **Built (walkthrough suite slice 1, issues #1197 and #1198, ADR-185, FR-HLP-20 and FR-HLP-21):** `docs/ui/walkthrough-map.md`
  lists every job (retail, wholesale and trade, lending, everyone) with its role, priority, article, video and seed. Every video
  script is an end-to-end test: `walkthrough.mjs` (`npm run walkthrough`, `make walkthrough`, `--staging`) with the driver's test
  modes, `d.see`, `d.unique` and `d.photo`; `record.mjs` exports `openContext` and `startApp`; workflow `walkthrough-e2e.yml`
  (mock on pull requests, staging nightly, one `e2e` issue). The `clothes-shop` seed (`retail-mock-clothes-shop.ts`: baby
  clothes, clothes, school uniforms and bedding, five items in sizes and colours through `families`, photos drawn in code by
  `pictures.mjs`) and five scripts and articles for its daily jobs: `add-an-item-with-sizes` (with Choose a photo; staging
  `retaildemo`), `sell-a-size-and-colour`, `buy-stock-in-sizes`, `sizes-running-out` and `count-stock-by-size`, recorded locally
  and not yet published (`NOT_YET_RECORDED`). `record-a-sale` runs nightly on `demoshop`; the other scripts name why not yet
  (`stagingSkip`).
- **Built (walkthrough suite slice 2, wholesale and trade, issues #1197 and #1213, ADR-185, FR-HLP-22):** the `wholesaler` seed
  (`retail-mock-wholesaler.ts`: Riverside Wholesale Traders, drinks, food and soap in cartons and pieces, Retail and Wholesale
  price lists, customer groups, credit customers with limits, terms and aged credit sales, suppliers and a forwarder, orders sent,
  received and billed), its trade part made through the mock API at start (`createSeededMockRetail`, which `lazyMock` uses), and
  thirteen scripts and articles: `sell-at-a-price-list`, `sell-on-account`, `take-a-payment-on-account`, `see-who-owes-by-age`
  (its ageing answered by `routes`, `trade.mjs`), `make-a-quotation`, `make-a-purchase-order`, `receive-goods-against-an-order`,
  `record-a-supplier-invoice`, `add-a-price-list`, `put-customers-in-a-group`, `open-a-customer-account`, `add-a-landed-cost`,
  `record-a-supplier-credit`. Shared helpers in `frontend/src/help/videos/trade.mjs` (`menu` opens a screen from the Retail tab,
  `pick`, `dateIn`, `TRADEDEMO_SKIP`). Recorded locally, not yet published (`NOT_YET_RECORDED`); staging skipped until
  `tradedemo` holds the seed and `WALKTHROUGH_TRADEDEMO_LOGIN`/`_PASSWORD` are added. The mock now prices a pack line and a
  quotation from the price list, judges the credit limit on the resolved total, names a pack's price list unit, and sends
  `base_unit` on order lines, as the server does. The driver now clears a ring left by `show` before it points elsewhere, and
  after each tap ripple changes a 2 px corner dot twice so the screencast sends a frame without the ripple (it could stay frozen).
  The other ten wholesale jobs are #1214.
- **Built (walkthrough suite slice 3, lending, issue #1197, ADR-185, FR-HLP-27):** the `lending-group` seed is now a whole loan
  book: `frontend/src/help/videos/lending-book.mjs` (Hillside Savings Group, branches Hillside and Lakeside, twelve made-up members,
  the Business, Boda boda and School fees products, eleven loans from a draft to written off with flat-rate schedules, allocations
  and transactions, dates counted from today so the arrears read the same every day) and its in-memory lending server
  (`lendingServer`, installed by `lendingRoutes(context, { setup })` in `lending.mjs`): one browser route answers `/lending`,
  `/payments`, `/documents` and `/approvals`, a fresh book per script, balances, arrears and days past due worked out from the
  schedule, repayments allocated penalties, fees, interest then principal. Each area adds its answers and seed in its own file:
  `lending-members.mjs` (members, next of kin, documents, KYC, text messages, collateral register), `lending-applications.mjs`
  (create, change, guarantors, pledges, submit, appraise, decide, disburse), `lending-servicing.mjs` (repay, collect by mobile
  money or card, reverse, payoff, renew, waive, write off, held renewal fees), `lending-savings.mjs`, `lending-investments.mjs`.
  The owner (`lendingGroupMe`) holds every lending permission. 34 lending scripts and articles (the walkthrough map's Lending
  table), Loans to watch and How my lending is doing among them; `openFromMore`, `loanRow` and `balance` in `lending.mjs`.
  Not yet recorded until CI records and publishes them (`NOT_YET_RECORDED`); staging skipped (`LENDINGDEMO_SKIP`) until
  `lendingdemo` holds the seed and `WALKTHROUGH_LENDINGDEMO_LOGIN`/`_PASSWORD` are added. The Help videos record job allows
  180 minutes. The four lending jobs left are #1293.
- **Built (the demo business for prospects, issue #1106, ADR-163, FR-DEMO-01 to FR-DEMO-06, migration `V168`):**
  `tenants.is_demo` (set only by `deploy/sql/create-demo-tenant.sql` as `bms_owner`), the role `demo_shop` (column DS of the
  chapter 8 matrix; never listed by `GET /roles`, refused to people), `app_demo_reset_wipe()` (refuses any business not flagged)
  and `bms_erasing` extended for it. Module `retail.demo`: the `reset-demo --tenant <slug>` command writes the help videos' Demo
  Shop as a retail export dated from today and loads it through the new public port `RetailExports` of `retail.imports`, then
  the cartons, a price list, the store's role and the shared login (`core.identity.DemoLogins`; password from
  `BMS_DEMO_LOGIN_PASSWORD`, `core.tenancy.DemoLogin`). `DemoGuard` (core.identity) answers 403 `demo_restricted` for staff,
  settings, plan, billing, closing, password, two-step, sign out everywhere, uploads and feedback on the demo business, decided on
  the matched handler; the shared login never locks; `JdbcOutbox` and the trigger `demo_outbox_quiet` queue nothing
  for it; the reset keeps the AI ledgers and the login's `users` row, deletes the business's files (`core.documents.DemoFiles`)
  and holds an advisory lock; `monitor.sh` alerts on a failed reset; Ask BMS has `BMS_HELP_ASK_DEMO_DAILY_QUESTIONS` (20). `GET /branding` carries `demo_business` and `demo` (the login);
  the PWA shows the quiet `DemoBanner` and the sign-in page's `DemoSignInHint`. Host: `bms-demo-reset.timer` at 02:00
  Africa/Kampala runs `deploy/demo-reset.sh` (issue #1124: the image refs from the running containers, the slug from
  `BMS_DEMO_TENANT_SLUG`, `demoshop` by default; tests `deploy/tests/demo-reset-test.sh`). Tests: `DemoTenantIT`, `DemoShopTest`, `DemoResetCommandTest`, `AskDemoCapTest`, `PermissionMatrixIT`,
  `demo-banner.dom.test.tsx`. Runbook `docs/runbooks/demo-tenant.md`.
- **Built (an expense says where its money came from, issue #1134, ADR-167, FR-RET-24 as amended, migration `V169`):**
  `paid_from` on `retail_expenses` (`cash` by default, `savings`, `bank`); `POST /retail/expenses` and `/replace` take
  `paid_from` (left out of the key's hash when not sent, so a phone's request from before keeps its key) and every expense
  answers it. The entry credits `cash_on_hand`, `savings_reserve` or `bank` (`CashPostings.PaidFrom`); a void reverses the
  entry, so it puts the money back. Savings needs `retail.profit.read` at the shop and the bank `retail.withdrawal.record`
  (403 `paid_from_not_allowed`, judged when asked, not again on approval); either is refused above its ledger balance on the
  expense's day or today (422 `savings_too_small`, `bank_too_small`, under an advisory lock per source). The drawer cash book
  (`CashFigures`, the first live day) counts only cash expenses and their voids; profit, the savings cap and the expenses
  report count every expense. An edit keeps the source when none is sent; a savings void, a banking void or a void of a repayment by bank that would newly take the
  reserve or the bank below zero on any day from the reversal's date to today is refused (422 `savings_spent`, `bank_spent`, under the same locks; a balance already
  below zero never blocks it); follow-ups #1137 and #1138. `GET /reports/cash/savings` adds `spending`, `spent_minor` and `balance_minor` for the shops
  where the caller reads profit; the data export names "Expense from savings" or "Expense from bank". PWA: "Paid from: Shop
  cash / Shop savings / Bank" on the expense form (only the sources the person may use; shop cash only offline), "from
  savings" or "from bank" on the list and the saved panel, and "Spent from savings" with "Savings now" under the savings
  records. Tests: `RetailExpensePaidFromIT`, `CashPostingsTest`, `OfflineAdvanceKeyShapeTest`, `expense-paid-from.test.tsx`.
- **Built (a report page is only a report, issue #1142, ADR-169, FR-RET-31 as amended):** PWA only, no migration, no API
  change. Expenses, the Expenses report, Savings, Banking, the Banking report, Cash withdrawals and Advances show only the
  period, Group by (Show on Advances) and the drill-down; each form is on its own page (`/staff/retail/expenses/new`,
  `savings/new`, `banking/new`, `withdrawals/new`, `advances/new`, `advances/repay`; screens `recordExpense`, `recordSavings`,
  `recordBanking`, `recordWithdrawal`, `recordAdvance`, `repayAdvance` with their list's or old tab's permissions) behind the
  main button (`AddButton`, ADR-229); Edit on an expense opens `expenses/new?edit=&branch=&day=`. Done is the main button of the
  done and Saved on this phone screens; Fix of an entry kept before the move goes to the form's page (`fixTarget`). Group by on the cash
  book lists (`RecordsByShop` reads the chain back; expenses `EXPENSE_ORDER` shop, year, month, category, day and
  `EXPENSE_LEVELS` with the item). Tests: `money-group-by.dom.test.tsx`, `edit-expense.dom.test.tsx`, `design-guard.test.ts`,
  `money-pages.dom.test.tsx`, `offline/fix-moved-forms.dom.test.tsx`, `layout/money-pages.layout.test.ts`. Rule 49 of `docs/ui-rules.md`.
- **Built (prices to check after a cost goes up, issue #1145, ADR-171, FR-RET-122):** no migration, no new permission.
  `GET /retail/prices/to-check` (`retail.price.edit` and `retail.profit.read`, ADR-171 decision 3; optional `delivery_id`, a
  purchase or goods receipt) and the public port `retail.catalogue.PricesToCheck` (`list()`, `raisedBy(deliveryId)`,
  `PriceCheckService`, read only) list the active items with a selling price whose own selling price is below the floor of the
  higher of the last price paid and the highest average cost of a branch holding them (`bms_retail_profit_floor` with no price
  list, else the cost plus one), each with `reason` (`below_cost` or `below_minimum_profit`), the cost, the lowest price,
  `version` and `suggested_sell_minor`: the margin from before the rise that made the price too low (the latest cost rise before
  which the price still cleared its floor, with no change of the selling price after it), never below the floor, rounded up to the ending the
  business's own prices use (the largest of 10,000 to 5 that 80% of its prices of that order of magnitude are a multiple of, no
  bigger than the price's magnitude, at least 50 for UGX), never above `MAX_AMOUNT_MINOR`. With `delivery_id`, only the items
  that delivery made too low (its history row put up the last price paid from a cost the selling price then still cleared; an
  item already too low, one bought at no higher cost, one repriced or made too low again by a later delivery since, and any item
  of a voided delivery are left out). The port answers nothing when no tenant is bound.
  Price list prices and a pack's own price are not checked yet (the page says so). PWA: Buy stock's done screen and the goods
  received page show one tinted note with the count and Check prices (`PricesToCheckNote deliveryId`) to a holder of both
  permissions; Prices to check (`/staff/retail/prices-to-check`, `delivery` keeps it to that delivery; no menu row and no Retail
  tile; reached from the note, the link row at the foot of Margins and a feature search action; tour `page-prices-to-check`) is the list alone, ticked, with the new price, then the pack line
  and the link row "Show every item to check", and one Update N prices, each through `POST /retail/products/{id}/prices` under
  the item's version with the reason "Cost went up" and its own Idempotency-Key; a 409 is named as changed meanwhile and listed
  again, any other refusal is shown in the server's words. The evening report (#1144) adds `retail.catalogue` to
  `retail.reports`'s allowed dependencies to read the port. Tests: `RetailPricesToCheckIT`, `PriceCheckServiceTest`,
  `prices-to-check.dom.test.tsx`, `permissions.test.ts`, `layout/prices-to-check.layout.test.ts`, `tours-retail-reports.test.tsx`.
- **Built (the evening close report on the owner's WhatsApp, issue #1144, ADR-170, ADR-173, FR-RET-121, migration `V170`):**
  module `retail.evening`. Every evening at the owner's time (12:00 to 23:45, 21:30 by default) one phone picture (Java2D, 1080
  px wide, at most 1600 px tall, Open Sans, deterministic) and a PDF (that picture, then every shop in detail) go to up to three
  WhatsApp numbers. Page one: sales as the one large figure, the change against the day before and last week in words, profit,
  up to three "What to look at" lines, a line per shop, the first run-outs and debtors, the rest named as in the PDF. The
  figures come from the screens' queries through `retail.reports.EveningFigures`; the cash book's through `ShopDayCash`,
  declared in reports and implemented in `retail.cashbook` (`EveningCash`), so ADR-022 decision 1 holds. The What to look at lines
  are off by default and written by our code (`EveningLines`, ADR-213, issue #1378); no AI is asked. A new line goes with its shape
  in `EveningLinesTest`. Off until the operator lists
  the business in `BMS_EVENING_REPORT_TENANTS` (every route but the settings 403 `evening_report_not_open`; /me lists the retail
  capability `evening_report` only then, which shows the tile, tour and help); the owner (`core.settings.manage` and profit read
  over every shop) sets it on Retail settings (`GET`/`PUT /retail/evening-report/settings`, If-Match, audited without the
  numbers; a changed list of numbers needs the two-step step-up and emails every administrator). `EveningJobs` (every 5
  minutes) makes the day and draws both files outside any transaction, stores them in
  `retail_evening_reports`, then queues one `whatsapp` outbox row per number (key with a hash of the number), late with a note
  when the application was down, missed days audited; at most two renders at once. Our business line's sender polls the hidden
  relay `/api/v1/channels/whatsapp` with `BMS_WHATSAPP_RELAY_TOKEN` and downloads the stored files (runbook
  `docs/runbooks/evening-report.md`, with resend, rebuild and test send). PWA: the Evening report page
  (`/staff/retail/evening-report`, under Money, a report only: day, live figures, an "As sent at" switch for the copy sent,
  Share picture, Save PDF), the card on Retail settings, the page tour `page-evening-report`. Tests: `EveningReportIT`,
  `EveningLinesTest`, `EveningPictureTest`, `EveningTextTest`, `evening-report.dom.test.tsx`, `evening-state.test.ts`,
  `permissions.test.ts`, `corpus.test.ts`. Sample: `docs/ui/evening-report/sample.png`.
- **Built (mobile money matching, first slice, issue #1147, ADR-175, FR-RET-124, FR-SAV-08):** no migration, no new permission, nothing
  stored. `kernel.MobileMoneyStatement` reads a pasted MTN MoMo or Airtel Money CSV export or SMS lines by fixed rules (lines not read
  are listed with why, never guessed) and `kernel.MobileMoneyMatch` pairs each payment by the exact amount and day, ranked by the
  sender's number, name and time: matched, `wrong_method` (a cash record of it whose number agrees too or whose time is within 15
  minutes, never the amount and day alone and never a shared word of the name alone) or unmatched, and mobile money records left are not on the statement. SMS messages pasted
  one a line stay apart even above a blank line, a money-out word wins over "received" but only in the transaction phrase (the
  first sentence with an amount; the reason the sender typed and later sentences are left out, "has sent you" is money in), the
  transaction id comes only from the network's own field (`Financial Transaction Id:`, `Transaction Id:`, `TID:`), never from
  typed text, and a CSV id only from the network's id column (never a reference or external id column), the time honours AM
  and PM, two payments in one message (two money-in sentences with different amounts, senders or times) are `unreadable`, a
  CSV row whose status column is blank or holds no completed word (or a failed, pending, reversed or "not" word, which wins)
  or a failed or reversed SMS is `not_completed`, "credited with" reads as received and may stand beside "received" in one
  notice, a full stop after a currency word ("Shs. 5,000", also in the typed reason, so "Reason: Shs. 2,000" is `unreadable`) or a title ("from Mr. TEST BUYER") never ends a sentence, a message over 2,000 characters is `unreadable` before any pattern runs and every pattern scans in linear time
  (no paste can hold a request), the network comes from the network's own words, a provider column or the CSV header (never the reason or
  the sender's name), a CSV row or an SMS without an id is de-duplicated by amount, time and sender, while a line with a date
  only and no id is never dropped (one like a line above is kept with `possible_duplicate`), a blank credit cell beside a
  debit amount is `not_money_in`, a description or narration the payer can fill never decides a row's direction (with no
  type or debit column, a money-out word there makes the row `unreadable`), a CSV amount may carry USHS, and a CSV line is the physical line; the service keeps only
  mobile money records and cash sales (`MomoMatchServiceTest`) and the matcher indexes records by amount; only cash sales and mobile money payments are
  read, never a cash payment on a credit sale or on account; a credit payment is its own record with `sale_id` and needs no void filter (append-only, and a paid credit
  sale cannot be voided); an edited sale is read on the sale date it keeps, so a re-check after Edit this sale shows it
  matched. `POST /retail/momo-match` (cash book read and the till; sales, credit payments, payments on account through
  `CashSales.receivedBetween`) and `POST /lending/momo-match` (insights; repayments and deposits by read scope, a day either side).
  Screen: Check mobile money (`/staff/retail/cash-summary/momo`, tour `page-momo-match`), a cash sale shown as "Maybe saved as cash"
  with what agreed and one tap to the sale for Edit this sale (a till without the sale history is told to ask the owner). Deferred: PDF upload, the grounded AI fallback, a stored match feeding the cash book's Why? and the evening report, float
  moves (#987), banking (bank deposits and sweeps to the bank), split payments (one payment for two records shows
  unmatched), the lending screen. Tests: `MobileMoneyStatementTest`, `MobileMoneyMatchTest`, `RetailMomoMatchIT`,
  `LendingMomoMatchIT`, `momo-match.dom.test.tsx`, `permissions.test.ts`.
- **Built (why the cash looks wrong, issue #1146, ADR-172, FR-RET-123):** no migration, no new permission. `CashGapRules`
  (pure: the signals and the causes with their words), `CashGapService` (implements the port `retail.reports.CashGapCauses`;
  reads 31 days of positions, cash expenses, cash restocks through `CashPurchases.cashRestocks`, the day's cash and mobile money
  sales through `CashSales.cashAndMobileSales`, and records entered after their day). No AI is asked (ADR-214, issue #1380), and a
  cause's words must be true on any day the page can open, not only today. `GET /retail/reports/cash/why` (cash book read plus the till; profit or empty lists; 422 for a
  future day) and `checks` on
  `GET /retail/reports/cash/daily`, both from one `CashGapRules.Book` read per branch. PWA: the
  one small Why? (`WhyLink`) on the Cash summary day card and the banking done screen, and the page
  `/staff/retail/cash-summary/why` (screen `cashWhy`: cash book, till and profit read; tour `page-cash-why`). Tests: `RetailCashGapIT`, `CashGapRulesTest`,
  `cash-why.dom.test.tsx`, `cash-state.test.ts`, `layout/cash-why.layout.test.ts`. Rule 51 of
  `docs/ui-rules.md`.
- **Built (questions about your own figures, issue #1148 merged with #230, ADR-176, FR-AIA-11):** no migration, no new
  permission. `core.help.FigureQuestions` (public port, `FigureQuestionsService`): the AI assistant's gate (ADR-037), place
  names turned into codes (`S1`, `B1`; a word in one place's name only also stands for it, so "Talvina's shop" is
  answered; a month or short month (Jan, Mar, Dec, Sept), weekday or "will" held by a place name is not a report word), every other word held to a fixed list of report words or nothing is sent
  (`not_sent`), the asker's Ask BMS hourly ticket, one JSON call per provider through the Ask BMS chain (never Claude, spend
  reserved, each call also charged to the assistant's caps by `AiGateway.charge`/`settle` in `ai_calls`, reached from `core.help`
  only through the neutral port `LlmClient.Caps` (`core.ai.internal.AiCaps`), purpose
  `figure_question`; the tool list is the fixed, cacheable system message) and the choice checked inside the provider loop, so
  an unusable answer tries the next provider. Amounts use `kernel.Money.display` (the currency's exponent; a currency the currencies table lacks
  throws); percentages keep their sign; periods use the tenant's time zone. The box shows for sales plus profit readers or lending assistant users. The model only picks; the
  vertical runs the report query for the
  asker and writes the sentence and link: `POST /retail/reports/ask` (`AskShopService`: sales, profit, expenses, best shop,
  stock value, who owes, from the dashboard, the cash book (one `ShopDayCash.expenses` query per shop for the
  period, with the expenses report's currency) and credit control, each amount labelled with its report's own currency;
  never cached) and `POST /lending/advisor/questions`
  (`AskPortfolioService`: outstanding, arrears, collected, disbursed, from `InsightsFigures`); `GET /help/ask/figures` says
  whether to show the box. PWA: "Ask about your figures" on How do I...? (`help/ask-figures.tsx`). Not built: asking on
  WhatsApp, a reply to the evening report (no inbound relay; pending ADR-178; the next slice of #1148). Tests:
  `FigureQuestionsServiceTest`, `FigureNotesServiceTest`, `AiGatewayIT`, `AskShopServiceTest`, `AskPortfolioServiceTest`,
  `MoneyDisplayTest`, `AskFiguresIT` (both routes over HTTP: permission, a second business, `not_sent`, one answer with a
  stub provider charged in `ai_calls`), `ask-figures.dom.test.tsx`.
- **Built (the credit collector, first slice, issue #1151, ADR-179, FR-RET-126, migration `V172`):** no new permission. In
  `retail.sales`: `CollectorRules` (pure: who first, the amount owed times the days since the oldest unpaid credit sale; a yes
  holds for the number whose digits hash the same; at most one reminder in three days, 08:00 to 20:00 business time; a
  promise kept once the payments recorded after it and dated from its `made_on` to its day, on the credit sales owed
  when it was made (`owed_sale_ids`) or their Edit a sale replacements, reach it, else
  waiting, due today or broken; the reminder's words from the books, ending with how to stop), `CollectorRepository` (every statement also filters on the bound
  tenant), `CollectorService`, `CollectorController` and `CollectorErasure` (deletes the yes rows with the business). Routes
  under `/retail/credit-collector`, all `retail.credit.manage`: the list, `/{id}/draft` (409 `reminder_blocked` with `reason`),
  `PUT /{id}/consent`, `POST /{id}/reminders` (under a per-buyer lock), `POST /{id}/promises` and
  `POST /{id}/promises/{promise_id}/cancel`. Tables `retail_reminder_consents` (a hash of the number only),
  `retail_credit_reminders` (append-only, no text, no number) and `retail_credit_promises` (one open per buyer; closed once,
  never deleted). The platform sends nothing to the buyer: the page records the reminder, then, only on the server's yes,
  opens the owner's own WhatsApp (`wa.me/...?text=`) or texts (`sms:...?body=`) with the owner's words and the fixed stop
  line, which the owner cannot edit or remove. PWA: Collect credit
  (`/staff/retail/credit-collector`, screen `creditCollector`, no menu row; the link row at the foot of Credit control and a
  feature search action; tour `page-credit-collector`). Not built (issue #1183): the evening report's promise lines, the
  reminder on the promise day, a Luganda reminder, the lending side. Tests: `RetailCreditCollectorIT`, `CollectorRulesTest`,
  `RlsIsolationIT`, `credit-collector.test.ts`, `credit-collector.dom.test.tsx`, `tours-retail-reports.test.tsx`.
- **Built (few days are the days themselves, issue #1837, ADR-168 as amended, FR-RET-99):** frontend only. With at most 31 days chosen a list
  by levels draws the day where the year stood, no year and no month; one day chosen has no step for it; longer days keep the levels.
  `retail/few-days.ts` holds the rule (`spanOf`, `levelsFor`, `fitPath`, which reads a place written for other days); `ListChain` and
  `SalesChain` apply it, so a page passes its whole order and its days. `drill-path.ts` holds the pure path rules of `drill-ui.tsx`.
  Tests: `few-days.test.ts`, `few-days.dom.test.tsx`.
- **Built (the Cash summary drills like the other reports, issue #1164, ADR-168 as amended, FR-RET-27, FR-RET-31):** no migration, no
  permission. `GET /retail/reports/cash/daily` adds `banking_flag` per day (the banking report's `CashFlag` with the tenant
  tolerance, profit readers only) and `banking_difference_minor` beside it (the banking report's own difference, so the page never
  works the amount out). A level row also shows the ledger's other changes (`other_movements_minor`, when not zero), and the
  closing everywhere, the day's card included, is `closing_minor` plus `other_movements_minor` (`dayClosing`), the books' cash,
  so opening + in - out + other changes = closing; days and imported days are both counted as business days. PWA: `/staff/retail/cash-summary` is the period picker over the shared drill-down (`ListChain`
  with local groups, `?drill=`, Back one level), shop, year, month, day, then the day's card with every line (no Show every line;
  `DayCard` takes `children` for what a day offers next); the shop level is left out with one shop chosen or one shop in the
  period; it opens on the newest month's days, as Expenses does, the first crumb All as on every list (#1162). Each row: cash in, cash out and expected under the name, the closing cash (on each
  shop's last day, added across shops) at the right, or the expected when the closing is not sent; a day says its shortfall or
  surplus in words (`cashPeriodTotals`, `dayInOut`, `dayFlagWords` in `cash-state.ts`). Totals are summed in the browser from the
  one request's day rows, so no summary endpoint. Tour `page-cash-summary` v4 (the #1146 Why? kept), help article and video script updated; the video taps down to the day's card. Tests:
  `RetailCashbookBankingIT`, `cash-summary.test.tsx`, `cash-summary-drill.dom.test.tsx`, `layout/cash-summary.layout.test.ts`.
  Rule 42 of `docs/ui-rules.md` names the exception.
- **Built (Export what is on screen, slice 1 of issue #1243, ADR-196, FR-RPT):** no migration, no new permission.
  `core.reporting` gains the public `ScreenExport` (a `ReportDefinition` of `xlsx` and `pdf`, not in the catalogue, no
  reports switch), `ScreenExports` (common parameters, shop and period words, the safe file name) and `ShopColumns` (a column
  per shop, Total last); routes `POST /api/v1/exports` and `GET /api/v1/exports/{run_id}` (`ExportController`,
  `ExportService`, which wakes the runner after commit); `DocumentAccess.downloadName` names the signed download; the push
  notice `core.export_ready` past 20 seconds or 5,000 rows. Exports: `retail.export.sales` (`retail.sales`),
  `retail.export.cash_summary` and `retail.export.expenses` (`retail.cashbook`; `CashReportsService.dailyOf` reads no
  principal), `retail.export.stock` (`retail.stock`); the three modules now depend on `core.reporting`. PWA: `ExportButton`
  (`frontend/src/app/ui/ExportButton.tsx`), fed the drill-down's level and selection by `ListChain` and `SalesChain`
  (`exporting`), on All sales, the Cash summary, Expenses, the Expenses report and grouped My stock. Not built (slice 2): the
  other reports and lists, the lending registers, the evening WhatsApp report's signed link and its "excel"/"pdf" reply.
  Tests: `ScreenExportsTest`, `ShopColumnsTest`, `ExportsIT`, `export-button.dom.test.tsx`.
- **Built (For staff, issue #1881, ADR-196 addendum For staff, FR-RPT-25):** no migration, no new permission, one new read route
  `GET /exports/{run_id}/file` (a ready export from the app's own address, `Documents.serveReportFile`). `for_staff` on `retail.export.sales` and `retail.export.restocks` (`ScreenExports.forStaff`, `reportWords`; `ReportDefinition.title(params)`
  names the run) freezes no profit and writes a file without buying price, cost, supplier, amount paid or profit: the sales file opens on
  items by shop, the purchases file is `StaffPurchases` (selling prices and changes from `retail_price_history`,
  `PurchasingRepository.sellAround`); `purchase_id` is one purchase. PWA: the For staff switch of `ExportButton` (`staff`) on All sales and
  Past purchases, and Send to staff on an opened purchase and on the page after Buy stock is saved (`send-to-staff.tsx`). Tests: `ScreenExportsForStaffIT`, `for-staff.dom.test.tsx`.
- **Built (Export, slice 2 of issue #1243, ADR-196 addendum, FR-RPT-20, FR-RPT-21):** no migration, no new permission, no
  new module dependency. Exports `retail.export.banking`, `.savings`, `.withdrawals`, `.advances` (`retail.cashbook`, the shared
  abstract `CashRecordsExport`), `retail.export.profit`, `.sales_analysis`, `.margins`, `.item_by_shop`, `.credit_control`
  (`retail.reports`; `ReportShops` freezes the shops and checks them at download, `SalesTables` writes the ranked tables and
  their shops-as-columns copy). Principal-free service methods for the job: `ProfitDrillService.drillOf`,
  `ItemByShopService.reportOf`, `CreditService.reportOf`. PWA: `cashExport` in `cash-ui.tsx` (Banking, Savings, Withdrawals,
  Advances), `ExportButton` on the profit drill, Sales analysis, Margins, Item by shop and Credit control; a ready notice opens
  only the button of its own export key. Help article `export-a-report`. Not built (slice 3): stock health, daily profit,
  credit sales, purchases and goods received, the lending reports, the main lists, the repayments list and the evening
  WhatsApp report's link. Tests: `ScreenExportsSlice2IT`, `export-button.dom.test.tsx`, `cash-totals.dom.test.tsx`.
- **Built (Export, slice 3e-4 of issue #1243, issue #1331 under #1317, ADR-205, FR-RPT-24):** migration V185, no new
  permission. The owner replies "excel" or "pdf" to the evening WhatsApp message and gets that day's file. Relay route
  `POST /api/v1/channels/whatsapp/replies` (`WhatsAppRelayController`, same `X-Relay-Token`, 404 otherwise) answers
  `{"reply": <line or null>}`; `WhatsAppRelay.reply` normalises the sender (`2567...@s.whatsapp.net`, `@lid` refused), limits
  10 messages a number in 10 minutes and 300 a minute in all, and asks the public port `core.notifications.WhatsAppReplies`;
  `/pending` first calls `deliverReady`. `retail.evening` implements it in `EveningReplies`: the definer function
  `retail_evening_reply_days(phone, since)` matches a number on an enabled, operator-opened business's list with an evening
  message queued in the last 36 hours; `EveningReportExport.forReply` prepares the copy sent without a principal (scope
  `asked_by: whatsapp_reply`); the public port `core.reporting.ScreenExportJobs` (`ScreenExportJobsService`: `queue` through
  `RunService.insert` without a request, `state`, `file`) queues it for the Owner; `retail_evening_replies` keeps the run by
  a 16 hex hash of the number; when ready, one `whatsapp` row (template `retail.evening_reply`, attachment kinds
  `retail_evening_reply_xlsx` and `_pdf` in `EveningFiles`) goes to the number found again on the list. Audit
  `retail.evening_report.reply_asked`, `.reply_queued`, `.reply_not_sent`. Only excel, xlsx, xls or pdf are
  answered, checked before any lookup; anything else gets null (review of #1332). A failed, slow (30 minutes) or too large
  file (`ScreenExportJobs.fits`) gets one line. HMAC for number hashes is #1333. Carry-overs of #1330: a prices-without-buying-price
  test for Items, the masking tests read the stored run, the audit rows and the Parameters sheet, a savings phone search
  without member access, one-shop totals by status for Savings and Investments, and a comment on why
  `SavingsAccountsExport` is not `SavingsExport`. The box's sender must forward replies (runbook `evening-report.md`
  section 3). Tests: `EveningReplyIT`, `ScreenExportsSlice3e3IT`, `RlsIsolationIT`.
- **Built (Export, slice 3e-3 of issue #1243, issue #1317, ADR-196 addendum slice 3e-3, FR-RPT-20, FR-RPT-21):** no
  migration, no new permission, no new route. Exports `retail.export.items` (`retail.catalogue`, `ItemsExport`,
  `retail.stock.read`; selling price only with `RetailCatalogue.maySeePrices`, buying price only with profit read, both
  frozen and re-checked at download), `lending.export.savings` (`lending.savings`, `SavingsAccountsExport`; the retail cash book already has a `SavingsExport` bean) and
  `lending.export.investments` (`lending.investments`, `InvestmentsExport`), shaped as the Loans register's Export (frozen
  shops and member branches, a column per shop by status). `retail.catalogue`, `lending.savings` and `lending.investments`
  now depend on `core.reporting`. Carry-overs of #1328: the Customers export refuses at download a file with terms once
  customer accounts are off; Customer ageing's 422 is tested; Supplier invoices' total row carries what is still owed; the
  payables lists use one shop check for rows, total and shop columns; How my lending is doing names the one open shop's card
  and keeps a closed shop's column whenever its days hold anything. PWA: Export on Items, Savings and Investments. Not
  built (#1317): the evening message reply. Tests: `ScreenExportsSlice3e3IT`, `ScreenExportsSlice3e2IT`,
  `ScreenExportsSlice3eIT`, `PerformanceExportTest`, `lists-export.dom.test.tsx`, `lending-lists-export.dom.test.tsx`.
- **Built (Export, slice 3e-2 of issue #1243, issue #1317, ADR-196 addendum slice 3e-2, FR-RPT-20, FR-RPT-21):** no
  migration, no new permission, no new route. Exports `retail.export.supplier_bills` and `retail.export.supplier_payments`
  (`retail.purchasing`, `SupplierBillsExport`, `SupplierPaymentsExport` on the shared `PayableListExport`, under
  `retail.payable.manage`, no own-records rule; invoices need purchasing at the request and at download),
  `retail.export.suppliers` (`SuppliersExport`, `retail.purchase.create`; the bank account only with
  `retail.catalogue.manage`, frozen as `with_bank` and re-checked at download) and `retail.export.customers`
  (`retail.sales`, `CustomersExport`, `retail.sale.read`; credit limit and terms only while customer accounts are on).
  `PurchaseExports.freeze` gains a permission overload without the own-records rule, and `covers`. Carry-overs of #1326:
  Customer ageing's search runs once at the request, is frozen and kept masked; How my lending is doing writes the one shop's
  name rather than "All shops together" and leaves out a closed shop with no income. PWA: Export on Supplier invoices,
  Supplier payments, Suppliers and Customers who owe (`PeopleList` takes an `exportKey`). Not built (#1317): items, savings
  accounts, investments, the evening message reply. Tests: `ScreenExportsSlice3e2IT`, `ScreenExportsSlice3eIT`,
  `ScreenExportsSlice3IT`, `lists-export.dom.test.tsx`.
- **Built (Export, slice 3e-1 of issue #1243, issue #1317, ADR-196 addendum slice 3e-1, FR-RPT-20, FR-RPT-21):** no
  migration, no new permission, no new route. Exports `lending.export.performance` (`lending.insights`, `PerformanceExport`:
  the loan book, the level and days on screen, the statement; principal-free `PerformanceService.cardsOf`, `periodsOf`,
  `statementOf`) and `retail.export.repayments` (`retail.cashbook`, `RepaymentsExport`, a `CashRecordsExport`). Carry-overs of
  #1323: lending search limits read `bms.exports.search-matches`; `Masking.search` keeps at most the last four of a word with
  a digit and stars short ones whole; Goods received and Purchase orders re-check the purchasing capability at download.
  `ScreenExportsItSupport` now extends `LendingBookSupport`. PWA: Export on How my lending is doing and on Advances' Repaid
  list. Not built (#1317): the main lists, the evening message reply. Tests: `ScreenExportsSlice3eIT`,
  `ScreenExportsSlice3gIT`, `KernelTest`, `performance.dom.test.tsx`.
- **Built (Export, slice 3g of issue #1243, issue #1321, ADR-196 addendum slice 3g, FR-RPT-20, FR-RPT-21):** no migration,
  no new permission, no new route. Exports `retail.export.restocks`, `retail.export.goods_received` and
  `retail.export.purchase_orders` (`retail.purchasing`, `RestocksExport`, `GoodsReceivedExport`, `PurchaseOrdersExport`,
  shared helpers in `PurchaseExports`; `retail.purchase.create`): the days, status, shop and search on screen, voided and
  cancelled records listed and left out of the totals, a column per shop; without profit read a person's own records only
  (frozen `own_records`, refused at download to a non-profit reader). Searches frozen at the request and kept masked; the
  limit is the setting `bms.exports.search-matches` (default 20,000), also read by All sales and Credit sales.
  `PurchasingRepository.supplierNames`. PWA: Export on Restocks, Goods received and Purchase orders. Not built (slice 3e,
  #1317): lending performance and repayments, advances' repayments, the main lists. Tests: `ScreenExportsSlice3gIT`,
  `ScreenExportsSlice3fIT`, `ScreenExportsSlice3cIT`, `purchasing-export.dom.test.tsx`.
- **Built (Export, slice 3f of issue #1243, issue #1319, ADR-196 addendum slice 3f, FR-RPT-20, FR-RPT-21):** no migration,
  no new permission, no new route. Export `retail.export.credit_sales` (`retail.sales`, `CreditSalesExport` extends
  `SalesExport`): credit only, the Show filter (`owing`), the due date; debts still owing are every seller's to collect.
  All sales and Credit sales run a buyer search once at the request, freeze the sales found (`matches`, at most 20,000,
  else 422 `search_too_wide`) and keep only `Masking.search` of the text; `SalesRepository.appendFilters` and
  `SalesSummaryRepository.Spec` take the frozen sale ids. Review carry-overs of #1320: Stock value freezes cost only for the
  shops the file covers, the stocked lists' value blank on overflow, `ShopColumns.writeWithoutTotalRow` for the damage file.
  PWA: Export on Credit sales (the chain and the flat Still owing / Overdue list). Not built (slices 3e, #1317, and 3g,
  #1321): purchases, goods received and purchase orders, lending performance and repayments, advances' repayments, the main
  lists. Tests: `ScreenExportsSlice3fIT`, `ScreenExportsSlice3cIT`, `ScreenExportsSlice3dIT`, `ShopColumnsTest`,
  `SalesAnalysisExportValueTest`, `sales-wiring.dom.test.tsx`.
- **Built (Export, slice 3d of issue #1243, issue #1316, ADR-196 addendum slice 3d, FR-RPT-20, FR-RPT-21):** no migration,
  no new permission, no new route. Export `retail.export.damage_share` (`retail.reports`, Stock health's damage and use
  section, profit read); the sales analysis's file adds slow movers (`slow_days`) and items not sold for a caller with stock
  read, and Margins' file adds the price changes in the period. Principal-free body: `StockHealthService.damageShareOf` with
  `damageWindow` and `requireDamageShops`. Review carry-overs of #1318: Stock value freezes the cost-visible shops from every
  shop with profit read (`cost_all` / `cost_in`), Not selling lately has its shops in the reuse key, `ShopColumns` refuses a
  lead with no text column. Test helpers moved to `ScreenExportsItSupport`. Not built (slices 3e, #1317, and 3f, #1319):
  credit sales, purchases and goods received, lending performance and repayments, advances' repayments, the main lists.
  Tests: `ScreenExportsSlice3dIT`, `ScreenExportsSlice3cIT`, `ShopColumnsTest`, `damage-share.dom.test.tsx`.
- **Built (Export, slice 3c of issue #1243, issue #1311, ADR-196 addendum slice 3c, FR-RPT-20, FR-RPT-21):** no migration,
  no new permission, no new route. Exports `retail.export.daily_profit` and `retail.export.valuation` (`retail.reports`),
  `retail.export.not_selling` (`retail.stock`). Principal-free bodies for the job: `ReportsService.dailyProfitOf`,
  `ReportsService.valuationOf` (its `ValuationSight`), `SellingStockService.quietOf`. `ShopColumns` writes Total in the
  first text lead column, so a day can lead as a real date. PWA: `ExportButton` on Daily profit, Stock value and the Not
  selling list. Not built (slices 3d, #1316, and 3e, #1317): credit sales, purchases and goods received, damage share,
  slow movers and price-change impact, lending performance and repayments, advances' repayments, the main lists. Tests:
  `ScreenExportsSlice3cIT`, `not-selling.dom.test.tsx`.
- **Built (Export, slice 3b of issue #1243, issue #1307, ADR-204, FR-RPT-22, FR-RPT-23):** migration V184
  (`retail_evening_links`), no new permission. The evening WhatsApp caption ends with
  `<tenant origin>/staff/retail/evening-report#link=<token>` (`EveningLinks`: 32 random bytes, only the SHA-256 kept, seven
  days, `bms.retail.evening-report.link-days`); `POST /retail/evening-report/link {token}` answers the day only to profit read over every
  shop (404 `evening_link_unknown`, 410 `evening_link_expired`, audited). The PWA keeps the token for the tab
  (`auth/evening-link.ts`, session storage), strips it from the address, and the end of a sign-in opens the Evening report.
  Export `retail.export.evening_report` (`EveningReportExport`; `date`, `figures` now or as_sent): the day with each shop as
  a column and the report's own total last, then its lists; `retail.evening` now depends on `core.reporting`. Not built
  (slice 3c, issue #1311): the remaining reports and main lists. Tests: `EveningReportIT`, `EveningReportExportIT`,
  `EveningTextTest`, `evening-link.test.ts`.
- **Built (Export, slice 3a of issue #1243, ADR-196 addendum slice 3a, FR-RPT-20, FR-RPT-21):** no migration, no new
  permission. Exports `retail.export.stock_health` and `retail.export.customer_ageing` (`retail.reports`),
  `retail.export.supplier_payables` (`retail.purchasing`), `lending.export.loans` (`lending.loans`) and
  `lending.export.members` (`lending.members`); `retail.purchasing`, `lending.loans` and `lending.members` now depend on
  `core.reporting`. Principal-free bodies for the job: `StockHealthService.reportOf` (its `Sight`),
  `CreditService.customerAgeingOf`, `PayablesService.reportOf`; the registers page through `LoanRepository.page` and
  `MemberRepository.page` with the frozen branches. PWA: `ExportButton` on Stock health, Customer ageing, What I owe
  suppliers, Loans and Members. Not built (slice 3b, issue #1307): daily profit, credit sales, purchases and goods received,
  the lending performance and repayments lists, the other main lists, Stock health's damage share, and the evening WhatsApp
  report's signed link. A search on Loans or Members is run at the request and its ids frozen; the text is stored masked
  (`Masking.search`). Lists cut at `bms.exports.list-rows` say so in the file and total every row (credit control too);
  the registers read `bms.exports.register-page` rows a page. Tests: `ScreenExportsSlice3IT`, `KernelTest`,
  `application.dom.test.tsx`.
- **Built (the public page that explains the app, issue #1107, ADR-164, FR-TEN-14):** PWA only, no migration, no API change.
  `/about` (`frontend/src/areas/public/about-the-app.tsx`), public, the owner's D5 words word for word, linked from sign-in as
  "What is this app?"; the root layout gives it the Rincol Tech brand without reading the host's branding, so it makes no API
  data call (the tab icon and manifest stay the host's public `/api/v1/branding/app/*` files).
  See it working reuses `HelpVideo` for record a sale, buy stock and sell packs at their own price. Talk to us on WhatsApp opens
  `https://wa.me/256775102684`. Try it yourself (the demo shop of #1106) shows only when the web container's `BMS_DEMO_SHOP_URL`,
  served in `/app-config.json`, is an https URL: staging sets `https://demoshop-bms-staging.rincoltech.com/sign-in`, production
  leaves it empty (`docs/runbooks/public-page.md`). Title is the approved heading, description the lead line; `noindex` on every
  host (#1645). Rule 48 of `docs/ui-rules.md`. Pictures: `docs/ui/public-page-1107/`. Tests: `about-the-app.dom.test.tsx`.
- **Built (simplicity sweep slice 1, a new shop's first day, issue #1153, ADR-180):** PWA only, no migration, no API change. While a
  shop has no item, Retail, Home and Sell show one card, Add your first item (Quick add, else Items, else the import) with Add many at
  once as a plain row; with items and no completed sale, Retail and Home show Record your first sale (`useFirstStep` in
  `retail/first-items.tsx`, one catalogue page and one sales page, `bms.firstSale.<user id>` kept once a sale is seen). While that
  step is open the shell neither opens the Business set-up checklist from the main address nor starts a tour by itself
  (`TourProvider` `hold`); Retail leaves out the figures until the first item; Quick add's first item makes Sell it the primary
  next step (`NextSteps` `first`), and while the shop has no item How is it paid? starts on Stock I had before using the app (narrows
  ADR-174 decision 5 for the empty shop only). The invitation's second step is Your password is set with Go to my shop as the one primary and
  Turn on two-step sign-in plain; no install card while the password is chosen, and the install card's button is plain. Sign-in's
  heading is Sign in. Tour copy no longer says contact us or who to call. Tests: `first-day.dom.test.tsx`, `tour/hold.dom.test.tsx`,
  `layout-shell.dom.test.tsx`, `first-items.dom.test.tsx`, `first-run.test.tsx`.
- **Built (simplicity sweep slice 2, first item without a category detour and Sell without the location box, issue #1153,
  ADR-181, FR-RET-127):** PWA only, no migration, no API change. Quick add's Category is optional and starts on the last
  category chosen here, else the shop's own General, else General as the empty choice (no `category_id` sent, so the server
  makes General as it has since #632); needed only while the owner has switched General off (`GENERAL_OFF`). The sale form
  has nothing above the item search: the one-time location question of ADR-122 is `LocationAskAfterSale`, a small line under
  a saved sale (and a sale kept on the phone) below New sale; Usage and damage keeps `LocationAsk`. Tests:
  `quick-add.dom.test.tsx`, `sale-location-ask.dom.test.tsx`, `entry-location.dom.test.tsx`.
- **Built (simplicity sweep slice 3, a new business names its shop first, issue #1153, #1190, ADR-182, FR-RET-128):** PWA
  only, no migration, no API change. While a retail business has no item and its only branch is the head office still called Head
  Office, and only in a retail business (retail on, lending off: `retailBusiness`), the staff shell (`route.tsx`) draws Name
  your shop (`NameYourShop`, `retail/name-your-shop.tsx`) in place of Home and every `/staff/retail` page, deep links included
  (`shopGuarded`); someone without `core.branches.manage` sees only "Ask the owner to set up the shop first."; Money, Insights,
  Help, More and Settings stay open (`useFirstStep` steps `shop` and `shop-ask`). Every Save first takes an open branch with
  the row's name as made (`branches.list`), and the guard stays up until the first shop is the branch in use (offline: Saved.
  Your shop opens when you are back online.). One
  shop box started on the business name, Where is it? (optional), Add another shop, one primary. Names checked in the app only
  (`retail/shop-names.ts`: placeholders such as Shop 1, Main, HQ, Head Office; under three letters; the same name twice). With room:
  each shop `POST /branches` as a Shop, then Head Office `PATCH` `stocks_goods` false when nothing is held there. On
  `plan_limit_reached` the head office is renamed into the first shop (`branches.update`), still stocking and selling, and the
  form says the plan has one shop. The first shop becomes the branch in use and the page asked for opens. Tests:
  `name-your-shop.dom.test.tsx`, `name-your-shop-guard.dom.test.tsx`, `shop-names.test.ts`, `ShopFirstRenameIT`.
- **Built (Business evaluation summary first, issue #1248 slice 1, #1254, ADR-198, FR-RET-131):** no migration, no permission.
  `GET /retail/reports/business-evaluation` takes `detail` (default true; false leaves `categories` out and reads one item a
  category) and returns `today` on each branch and the total. The page (`retail/evaluation.tsx`) opens with one card per shop and
  one together (All shops together, or Your shop / Your shops together for a person whose `retail.profit.read` scope does not
  cover every branch, whatever `all_branches` says; one card for a one-shop business), each with Made so
  far (period profit, today, a day over 30 days) over If you sell today's stock (at cost, at price, expected profit and % over
  cost); an owner always reads every shop whatever the header branch. By category and item lists each shop closed (`cat-head`),
  read when opened, each category opened on its own. The Retail page's Reports starts with What my stock is worth
  (`STOCK_WORTH`); help article and walkthrough script `how-much-is-my-stock-worth` (not recorded yet); `leakage-card.tsx` is the
  slot #1152 fills. Tour `page-evaluation` version 2. Tests: `evaluation.dom.test.tsx`, `home.dom.test.tsx`,
  `RetailEvaluationIT`. Slice 2 (#1255) adds the profit drill.
- **Built (Business evaluation profit drill, issue #1248 slice 2, #1255, ADR-194, FR-RET-133):** no migration, no permission.
  `GET /retail/reports/business-evaluation/profit` (`ProfitDrillController`, `ProfitDrillService`, `ProfitDrillRepository`,
  `retail.profit.read` in its branches) groups by `year`, `month`, ISO `week` or `day` on the business's own dates, with no day
  limit (no `from` is every year): sales and cost of goods from `SalesAnalysisRepository.NET_LINES` (the cards' rows, a credit sale
  on its sale day), own use and damage from `retail_usage_reports` (undone left out), bad debts from `retail_sale_writeoffs`
  (`unpaid_minor - fee_minor`), expenses from `retail_expenses` (voided left out); net is gross less the three; the statement adds
  the five largest expense categories and `still_owed_minor` (the range's credit sales not paid, never taken off). Every statement
  names the bound tenant as well as RLS. The page draws it under the cards and the leakage slot (`retail/profit-drill.tsx`): the
  drill pattern (`useDrillOpen`, `DrillTrail`, `?drill=`), Home's `RangeChart` with `bars` (tap or Enter opens a period; best and
  worst in words), Gross | Net (`?profit=`, Net first), the statement with a HelpTip per line (`help-tips.ts`) and What these mean
  closed; each card's See it by year, month and day sets `?shop=`. Help article and walkthrough script
  `see-my-profit-by-year-month-and-day` (not recorded yet). Tour `page-evaluation` version 3. Tests: `RetailProfitDrillIT`,
  `profit-drill.dom.test.tsx`, `evaluation.dom.test.tsx`.
- **Built (Where money is leaking and Explain this, issue #1152, ADR-195, FR-RET-136, FR-RET-137, FR-AIA-14):** no migration,
  no permission added. The module `retail.leakage`: `LeakageRepository` (one read-only aggregate per check, the last 28 days
  against the 56 before, imported history left out), `LeakageRules` (pure; the thresholds and the sentences, facts only),
  `LeakageService` (the top three each with a next step; no AI since ADR-212), `LeakageWeekly` (job `retail.leakage-weekly`,
  Sunday 18:00: a count-only notice to the Owner, the top three as WhatsApp text to the evening report's numbers with no
  person named) and `ProfitExplainer` (Explain this: at most five fixed sentences of a period against the one before, no AI since
  ADR-212). Routes `GET /retail/leakage` and `/explain-profit`, both `retail.profit.read` (chapter 7 section 7.11.21c). PWA: `leakage-card.tsx` (the card on Business
  evaluation, the slot #1259 left) and `explain-profit.tsx` (Explain this under the period's figures, nothing asked until tapped); the page tour
  `page-evaluation` version 4; help article `frontend/src/help/articles/where-money-is-leaking.md` (text first). Tests: `LeakageIT`, `LeakageRulesTest`,
  `ProfitExplainerTest`, `leakage-card.dom.test.tsx`, `explain-profit.dom.test.tsx`, `leakage-links.test.ts` (every link the server sends is a registered route).
- **Fixed (cash banked short, and Explain this after returns, issue #1382):** a banking's `expected_minor` is a snapshot of the whole day,
  so **never add it up over bankings**, and never infer a shortage from expected and banked: `cash_not_banked` repeats the ledger's cash on
  hand (`ShopDayCash.notBanked`, the closing cash of the Cash summary) and names nobody. A finding names a person only for what the record says they did (`voided_by`, the
  return's `created_by`, who changed the price; the table in ADR-195). A sentence about a period's sales or profit reads `NetSales`.
- **Built (Loans to watch, issue #1154, ADR-193, FR-INS-10, FR-INS-11):** migration `V180` (`lending_watch_notes`), the module
  `lending.watch` and `GET /api/v1/lending/watch` behind `lending.reports.portfolio`. Deterministic checks over the loan book,
  each against the business's own record (`WatchQueries`): borrowers starting to slip (first miss after a clean record, paying
  later each time, ending in 30 days with half or more owed), missed-payment trends by product, branch and month given out,
  officer facts over four weeks (collected against due, fallen behind, write-offs, reschedules, early defaults; facts, never
  blame), cash receipts reversed or back dated by the person who recorded them, and risky patterns (rescheduled twice or more,
  several active loans, above the product's limit, no guarantor where asked); ranked by money at risk, one finding per loan or
  member, ten returned. The first three carry a next step. The weekly AI note ended with ADR-212;
  `lending_watch_notes` stays and is not read or written. The card `lending/loan-watch-card.tsx` is on Home until the lending performance page holds it. Not built: collections
  against banking (#1264), the note on WhatsApp (#1265). Help: `what-is-loans-to-watch.md`. Tests: `LoanWatchIT`,
  `WatchChecksTest`, `loan-watch-card.dom.test.tsx`.

- **Built (How my lending is doing, issue #1256, slice #1257, ADR-199, FR-INS-12 to FR-INS-15, FR-AIA-13):** no migration,
  no new permission. `lending.insights` adds `PerformanceQueries`, `PerformanceService` and `PerformanceController`
  (`GET /api/v1/lending/performance/cards`, `/periods?grain=year|month|week|day`, `/statement`, `lending.reports.portfolio`,
  narrowed to its branches) and the public port `LendingPerformance`; `lending.advisor` adds `ExplainLendingService` and
  `POST /api/v1/lending/performance/explain` (`AiGateway`, purpose `lending_explain`, 60 calls a day, figures only, officers as
  letters, every number of an answer checked against the facts, else the template; answers kept in memory per business and
  facts). Income is cash collected: repayment allocations by the repayment's value date plus upfront fees; net takes off
  write-offs and the expense accounts not posted by retail. The PWA's `/staff/lending/performance`
  (`lending/performance.tsx`, `performance-state.ts`, `explain-lending.tsx`, `api/lending-performance.ts`): cards per branch
  and together (Your branch for a person of some branches), the drill of `drill-ui.tsx` with the insights `ColumnChart`
  (now with `onPick` and bars below zero), Gross | Net, the statement with HelpTips and What these mean, Explain this; a link
  on Home's Lending card and a tile on Reports; tour `page-lending-performance`; article and walkthrough script
  `see-how-my-lending-is-doing` on the new made-up `lending-group` seed (`help/videos/lending.mjs`, `lendingGroupMe` in the
  retail mock). Tests: `LendingPerformanceIT`, `ExplainLendingServiceTest`, `performance.dom.test.tsx`,
  `tours-lending-more.test.tsx`, `help-tips-guard.dom.test.tsx`.

## Reading order

1. This file, then `PROCESS.md`.
2. `docs/specs/lending-mvp-scope.md`: what is built first, in what order, and the open
   questions for the pilot tenant.
3. `docs/sdd/01-introduction.md`, `02-system-context.md`, `05-architecture.md`.
4. ADR-001 to ADR-004 in `docs/adr/`: the four decisions everything else rests on.
5. For the item you are building: its requirements in `docs/sdd/03-functional-requirements.md`,
   its tables in `06-database-design.md`, its endpoints in `07-api-design.md`, its
   permissions in `08-security-design.md`, its tests in `15-test-strategy.md`.

## Folder structure

```
bms-platform/
├── AGENTS.md            this file
├── CLAUDE.md            Claude Code specific notes (points here)
├── PROCESS.md           work item hierarchy, branches, pull requests, releases
├── README.md            what it is, quickstart, doc map
├── Makefile             dev, seed, test, lint, fmt, migrate, build, openapi
├── docker-compose.yml   local stack: PostgreSQL, migrate, API, web, proxy
├── .env.example         every environment variable, placeholders only
├── backend/             Spring Boot API, modules by package (ADR-010), Flyway migrations
├── frontend/            the React PWA: staff area, member area, platform console (ADR-009)
├── deploy/              host-side files: compose.yml, deploy.sh, backup.sh, restore-drill.sh, monitor.sh, systemd units, Caddy, SQL (SDD ch. 9);
│                        restore-drill-offline.sh runs on the operator's Mac only, never on a host (ADR-129)
├── scripts/db-bench/    throwaway PostgreSQL benchmark at 25 times the data (ADR-028); never production
├── fixtures/            fabricated test data only (pilot register sample)
├── docs/
│   ├── workspace.dsl    Structurizr C4 model; wires in sdd/ and adr/ as one site
│   ├── sdd/             System Design Document, chapters 01 to 15
│   ├── adr/             Architecture Decision Records
│   ├── specs/           MVP scope, pilot data dictionary
│   ├── api/             OpenAPI snapshot (generated) and contract drafts
│   ├── runbooks/        deploy, rollback, restore, monitoring, incidents, support, onboarding a tenant
│   ├── diagrams/        non-C4 diagram sources
│   └── meetings/        technical meeting notes
├── .github/             CI workflows and guard scripts
└── .claude/             Claude Code settings and hooks
```

## Module map and where each spec lives

Logical modules (ADR-002). Each is a package under `com.rincoltech.bms` declared with
`@ApplicationModule` in its `package-info.java`, whose `allowedDependencies` are checked by
`ModularityTest` (chapter 5 sections 5.4.2 and 5.4.6). A module's public API is its base
package; `internal` is closed. Tables of a vertical are prefixed with its key (`lending_...`).

| Module | Owns | Requirements (ch. 3) | Tables (ch. 6) | Endpoints (ch. 7) |
|---|---|---|---|---|
| `core.kernel` | Money, rates, clock, tenant context, principal and route declarations, errors | 3.4 R-ROUND | none | none |
| `core.tenancy` | Tenants, plans, subscriptions, modules, settings, branches | TEN, BR | 6.4, 6.5 | 7.11.3, 7.11.4 |
| `core.identity` | Users, credentials, sessions, roles, permissions, own tour progress | IAM | 6.4, 6.5 | 7.11.2, 7.11.4 |
| `core.audit` | Audit log | AUD | 6.5 `audit_log` | 7.11.4 |
| `core.approvals` | Maker-checker | APR | 6.5 `approval_requests` | 7.11.5 |
| `core.platform` | Platform console: tenant creation, modules, subscriptions; the price book, payments entered by the operator and the Business page overview (ADR-056, issue #407); the Owner's own plan, the module requests, the scheduled changes and their job (ADR-073, issue #472, migration `V90`); subscription reminders, overdue with grace, the list for suspension, receipts and the Owner's Plan and billing page (ADR-075, issue #480, migration `V92`); the Owner's billing contact, the request to close the business, its removal through every module's `PersonalDataEraser` and the list of businesses with no Owner (ADR-090, issue #571, migration `V102`) | TEN, SUB, SPM | 6.4, 6.5 | 7.11.3, 7.11.27 |
| `core.feedback` (ADR-065, issue #447, migration `V80`) | In-app feedback: the staff send with an optional screenshot, the sender's own list, the hourly limit, the operator email through the outbox, and the public port `FeedbackInbox` the platform console serves the operator's list and status change through | FBK | 6.5 `feedback_items` | 7.11.25, 7.11.3 |
| `core.ledger` | Chart of accounts, periods, journals, reconciliation | GL | 6.6 | 7.11.6 |
| `core.notifications` | Templates, outbox, SMS and email adapters: the platform outbox with SMTP and Telegram senders (ADR-024) and the SMS channel (ADR-036, issue #212): provider port, Africa's Talking and EgoSMS adapters (ADR-207), sink, delivery and cost log, opt-out, window, caps, startup guard; the tenant's SMS settings group, sender id allow-list, opt-out list, wording and test message (issue #218); the member events port `SmsEvents` that loans, savings and investments queue through (issue #221); Web Push (ADR-050): the `push` channel, the caller's own devices (`push_subscriptions`), VAPID keys and the handler of the kernel event `PushNotice` | NTF | 6.4 `notification_outbox`, SMS tables, 6.5 | 7.11.3, 7.11.7 |
| `core.onboarding` | Public sign-up, applications, Verify, Needs info, Reject, Activate (ADR-024) | ONB | 6.4 `onboarding_applications` | 7.11.3 |
| `core.documents` | PDFs, uploads, object storage, signed URLs, the daily sweep of orphaned uploads (issue #39) | DOC | 6.5 `documents` | 7.11.7 |
| `core.reporting` | Report catalogue and runs: the queue, the runner job, one snapshot transaction per run into a spool, JSON, CSV, PDF and Excel files, cancel and the 30 day expiry (ADR-038, issues #214 and #217); verticals register their reports; Download my data and its weekly email (ADR-074, issue #334), its one-button flow, ready push and reuse of an up-to-date file (ADR-188, issue #1241) | RPT; chapter 14 | 6.5 `report_runs` | 7.11.8 |
| `core.imports` | Customer data onboarding (ADR-027): runs, guards and the resumable commit (#127, `V127`); the quarantined upload (#128, `V129`); the canonical template contract `ImportTemplate`, which a vertical registers as a bean and the core reads through the `ImportTemplates` registry with one JSON Schema per template version, and a business's append-only mapping versions `ImportMappings` with the validator (#129, `V139`, fixtures in `fixtures/imports/`); the validation (#130, `V140`) and the review queue (#131, `V141`); the preview `ImportPreview` with the templates' `ImportForecast`, and the dry run, the commit rolled back in one outer transaction, with the report `CommitReport` stored on the run (#132, `V142`); the commit (#133, `V143`): the `import_commit` approval through `core.approvals`, the verified dump, the batches in dependency order with a 10 minute statement timeout, `import_refs` by `ImportRefs.sourceRef` with `CHANGED_SINCE_IMPORT`, opening journals through `core.ledger`, the templates' policy decisions (`ImportTemplate.Policy`) and no side effects from a batch; the reconciliation and the customer's sign-off (#134, `V144`): `ImportReconciliation`, made by the commit as it finishes from the staged rows and the books (the ledger's port, the templates' `ImportBooks`), stored append-only and signed by the tenant admin with `core.imports.sign_off`; the metrics of a run from its stored data, the hypercare defect log and the platform report by slug (`ImportMetrics`, #140, `V148`); depends on `core.approvals`, `core.ledger` and `core.tenancy` | IMP; chapter 13 | 13.4, 6.5 Import tables | 7.11.9 |
| `core.payments` (ADR-035, issue #213, migration `V54`) | The `PaymentGateway` port, the Pesapal v3 adapter and an in-process fake, payment intents with a database-guarded state machine, the public notification endpoints (hints only), the status checker and poller, the `PurposeHandler` registry, each lender's own merchant account (issue #233, migration `V56`, `docs/runbooks/connect-lender-pesapal-account.md`) and the tenant switch; off unless configured (`docs/runbooks/payments.md`) | PAY; chapter 12 | 6.5 | 7.11.10 |
| `core.ai` (ADR-037, issue #220, migration `V51`) | The `LlmClient` port and one OpenAI-compatible adapter, the `AiGateway` every caller uses (tenant switch, platform allow-list, daily token and cost caps checked before any network call, an optional daily limit of calls of one purpose counted with the reservation (issue #1207), circuit breaker, 30 second budget), the `ai_calls` log of counts and a request hash and never text, the settings group `ai` through `AiSettings`, a recording stub refused outside dev and test, and `LlmClientFactory`, the same adapter for a caller with its own providers (Ask BMS, ADR-096); for Ask your business the port `AssistantModel` over the native Messages API and `AssistantQuestions` with its own allowance in `ai_questions` (`V195`, ADR-220); off by default (`docs/runbooks/ai-assistant.md`); depends on no vertical | FR-AIA | 6.13 `ai_calls` | none |
| `core.help` (ADR-096, issue #20, migration `V108`) | Ask BMS: the help articles read from the app's files with its revision, the question scrub, full-text retrieval filtered to the asker, the provider chain Gemini, Groq, DeepSeek (never Claude) through `core.ai.LlmClientFactory`, the answer cache, the daily question cap and the spend log; off unless `BMS_HELP_ASK_TENANTS` names the business (`docs/runbooks/ask-bms.md`); the ports `FigureNotes` (ADR-170) and `FigureQuestions` (questions about the business's own figures, the model picking one report query of a vertical's fixed list, behind the AI assistant's gate, ADR-176); answers from the app map (`AppMap`, `AppMapFallback`: `frontend/src/words/app-map.json` from feature search, the screens the asker may open, one line through Ask BMS's chain held to the assistant's caps by `core.ai.LlmClient.Caps`, purpose `help_fallback`) when no article answers, the help gaps (`help_gaps`, migration `V177`) and their public port `HelpGaps` for the operator's weekly list (ADR-189, issue #1242) | HLP | 6.5 `help_ask_questions`, `help_ask_tickets`, `help_ask_spend`, `help_ask_answers`, `help_gaps` | 7.11.28 |
| `core.jobs` | db-scheduler tasks, per-tenant job runner (ADR-008) | 5.4.4 | `scheduled_tasks` | none |
| `core.agency` (ADR-260, issue #1878, migration `V210`) | Agent banking and mobile money counted every morning and evening: the lines (banks or networks), one day per branch, append-only counts with revisions, money put in or taken out, short or over, the month's history; in the core so lending only, retail only and both use it; never posts to the ledger | AGB | 6.5 `agency_*` | 7.11.29 |
| `core.operations` | `/version`, readiness, database role guard, the `Idempotency-Key` protocol | NFR-SEC-03 | none | 7.8, 7.11.1 |
| `lending.manifest` | The vertical's registration with the core | 5.4.3 | none | none |
| `lending` members | Members, KYC, next of kin, relationships | MEM | 6.7 | 7.11.11 |
| `lending` products | Loan products and versions | PRD | 6.7 | 7.11.12 |
| `lending` loans | Origination, schedules, disbursement, repayments, arrears, closure | ORG, DIS, REP, ARR, LCL; 3.4 | 6.7 | 7.11.13 |
| `lending` collateral | Collateral register | COL | 6.7 | 7.11.14 |
| `lending.seed` | The `seed-lending` command: fabricated loan book, savings and investments for one empty staging tenant (ADR-026, ADR-031, ADR-032) | none | none (writes 6.7 tables) | none (a command, `docs/runbooks/seed-lending.md`) |
| `lending.savings` | Savings products, accounts, movements, end of day and interest, statements, savings reports (ADR-032) | SAV | 6.7 | 7.11.15 |
| `lending.investments` | Investment products, investments, returns job, maturity, rollover, early withdrawal, maturity ladder (ADR-031) | INV; 3.25.1 R-INV | 6.7 | 7.11.16 |
| `lending.insights` | The insights read model, snapshots, daily digest, panel registry (ADR-030); the public ports `InsightsFigures` (ADR-038), `MorningFigures` (ADR-215), `LoanRecords` (ADR-220) and `LendingPerformance` with How my lending is doing, `/lending/performance` (ADR-199) | INS | 6.7 | 7.11.22 |
| `lending.advisor` (ADR-037, ADR-215, ADR-220) | Ask your business (`Ask*`), the morning brief ranked and written by our code over `MorningFigures`, Explain this (the model chooses codes, ADR-212), the question box (ADR-176), the assistant's settings | FR-AIA | 6.13 `lending_ai_briefs` (not used since ADR-215) | 7.11.24 |
| `lending.watch` (ADR-193, issue #1154, migration `V180`) | Loans to watch: the deterministic checks over the loan book against the business's own record, ranked by money at risk, the first three with a next step, the route behind `lending.reports.portfolio` (the weekly AI note ended with ADR-212); reads the loan tables with SQL, read only, as `lending.insights` does | INS-10, INS-11 | 6.13 `lending_watch_notes` | 7.11.22a |
| `lending.reports` (ADR-038; `lending.par` built in #214, `lending.portfolio_outstanding` in #217) | The definitions of the seven formal reports and the monthly pack, built on the insights figures through the public `InsightsFigures` port | RPT; chapter 14 section 14.10 | 6.5 `report_runs` | 7.11.8 |
| `lending` collections | Due lists, arrears, actions | CLN | 6.7 | 7.11.17 |
| Member area | Member self-service | MSS; chapter 11 | none | 7.11.18 |
| `retail.manifest` | The retail vertical's registration with the core (ADR-020) | 3.28 | 6.11.1 chart | none |
| `retail.catalogue` | Categories, units, products, append-only price history, items with sizes and colours (ADR-051); consistent names (ADR-186, issue #1207, migration `V174`): the free naming checks `NamingRules` (the PWA's `naming-rules.ts` the same, one fixture), the AI assistant's suggestions through `core.ai.AiGateway` only where they cannot decide (purpose `naming`, answers kept in `retail_naming_answers`), and the owner's Tidy my names (`/retail/naming`) | RET-01, RET-02, RET-51, RET-130; AIA-12 | 6.11 | 7.11.20 |
| `retail.stock` | Stock movements and balances, stock-takes, usage and damage, transfers between branches (one step, or dispatch then receive or cancel), branch roles, the stock-by-location and transfers-in-flight reports, reconciliation; retail posting helpers | RET-03, RET-07, RET-08, RET-11, RET-16 | 6.11 | 7.11.20 |
| `retail.sales` | Sales with snapshots, voids, credit buyers, payments, customer accounts, customer returns and credit notes | RET-04, RET-05, RET-11 | 6.11 | 7.11.20 |
| `retail.purchasing` | Suppliers, restocks that set prices atomically (paid in cash, mobile money, bank or on credit), supplier payments, the payables report and the supplier statement (ADR-084); with the `purchasing` capability purchase orders, goods received, supplier invoices with the three-way match, landed cost allocation and supplier credit notes (ADR-033) | RET-06, RET-11, RET-39 | 6.11 | 7.11.20 |
| `retail.reports` | Valuation, revaluation difference, daily profit; the analytics reports of issue #149 (sales analysis, margins, stock health, credit control, business evaluation, owner dashboard), read only; the Controls page (issue #358, ADR-047) behind `retail.controls.read` | RET-09, RET-10 | 6.11.3 | 7.11.20 |
| `retail.cashbook` (ADR-022, issue #147, migration `V34`) | Daily savings, cash banked, withdrawals, expenses, advances to owner or company, cash reports | FR-RET-17 to FR-RET-32 | 6.11.5 | 7.11.21 |
| `retail.evening` (ADR-170, issue #1144, migration `V170`) | The evening close report on the owner's WhatsApp: the day of every shop, the phone picture and its PDF, the What to look at lines our code writes, the owner's settings, the daily job queueing `whatsapp` outbox rows; the WhatsApp relay itself is in `core.notifications` | FR-RET-121 | 6.11.3h | 7.11.21a |
| `retail.leakage` (ADR-195, issue #1152, no migration) | Where money is leaking: fixed rules over the shop's own records ranked by money, the top three with a next step, the Sunday note to the Owner; Explain this, a period's profit against the period before; no AI (ADR-212); read only, `retail.profit.read` | FR-RET-136, FR-RET-137, FR-AIA-14 | none (reads 6.11) | 7.11.21c |
| `retail.imports` | The canonical template `retail_v1` (#135: the export's fields, the retail codes, the receivable decision, forecast, books) whose loader is the code of the `import-retail` command: pilot history, legacy balances, opening journals through the framework; the command is its wrapper, a `core.imports` run of origin `import_retail`; `import_refs`, with `retail_import_refs` still written until the contract step (V145) | RET-12; chapter 13 sections 13.13 and 13.14.1 | 6.11.4 | none (a command, `docs/runbooks/import-retail.md`; the template through the import routes) |
| `retail.demo` | The `reset-demo` command of the demo business (issue #1106, ADR-163): the guarded wipe, the help videos' Demo Shop as a fabricated export through `retail.imports.RetailExports`, the cartons, price list and the shared demo login; refused in production and for any business not flagged `is_demo` | FR-DEMO | none (writes 6.11 tables through the import) | none (a command, `docs/runbooks/demo-tenant.md`) |

## How to run it

Tools: JDK 25 (Temurin), Maven 3.9.5 or later (`backend/.mvn/maven.config` sets retries older ones ignore), Node 20.19 or later, Docker (the backend integration
tests start PostgreSQL 16 through Testcontainers).

| Command | Does |
|---|---|
| `make dev` | Builds and starts PostgreSQL, the one-shot migrate, the API, the web app and a local proxy, then seeds the fabricated `demo` tenant. PWA on http://localhost:8000, API on http://localhost:8080 |
| `make seed` | Creates the `demo` tenant (idempotent), as `docs/runbooks/onboard-tenant.md` does on a server |
| `make test` | `mvn verify` (unit, architecture, formatting, integration on real PostgreSQL) and the frontend tests |
| `make lint`, `make fmt` | Java formatting check or fix; TypeScript check |
| `make openapi` | Regenerate `docs/api/openapi.json` and the frontend's typed client after a contract change |
| `make migrate`, `make psql`, `make down`, `make clean` | Local database chores |

Locally the API runs the `dev` profile. `make seed` prints a one-time link for the fabricated
demo tenant's admin (open it, set a password, sign in at `/sign-in`; turning on two-step sign-in is optional, ADR-046) and a setup
token for a fabricated platform operator. For curl, send `X-Tenant: demo` (or use
http://demo.localhost:8000) and either a bearer token or the development principal headers of
chapter 7 section 7.4.3, for example:

```bash
curl -s localhost:8080/api/v1/lending/members -H 'X-Tenant: demo' \
  -H 'X-Dev-User-Id: 00000000-0000-4000-8000-00000000d001' \
  -H 'X-Dev-Permissions: lending.members.read' -H 'X-Dev-Branch-Ids: *'
```

For the Vite dev server, `cd frontend && npm install && npm run dev` with `VITE_DEV_TENANT=demo`
in `frontend/.env.local`. The PWA signs in for real; the other `VITE_DEV_*` values in
`.env.example` are no longer read.

In a Claude cloud session, `.claude/hooks/cloud-setup.sh` installs JDK 25 (Ubuntu
`openjdk-25-jdk-headless`) and starts Docker at session start (the sandbox ships Java 21).
If `java -version` still shows 21, run `bash .claude/hooks/cloud-setup.sh` and
`export JAVA_HOME=$(find /usr/lib/jvm -maxdepth 1 -name 'java-25-openjdk-*' | head -1)` then
`export PATH=$JAVA_HOME/bin:$PATH` (two statements: in one `export`, `$JAVA_HOME` is
expanded before it is set). Shell state does not persist between tool calls, so set both
in the same command as the build.
See `docs/runbooks/cloud-agent-sessions.md`.

## Standing rules (hard)

These are not style preferences. A pull request that breaks one is not merged.

1. **Tenant isolation.** Every tenant-owned table has `tenant_id`, forced row-level
   security with the standard policy (`bms_apply_tenant_rls` in its migration), and composite
   foreign keys on `(tenant_id, x_id)`. Every transaction binds `app.tenant_id` with
   `set_config(..., true)`, and only the transaction manager does it. The tenant comes only
   from the resolved request (or `TenantJobs` for a job): no service takes a tenant id as a
   parameter, and inserts take `tenant_id` from `current_setting('app.tenant_id')`. Every
   query runs inside `@Transactional`. The application never connects as the table owner
   (ADR-003, chapter 6 section 6.3).
2. **Money is integers.** Amounts are integer minor units in `_minor` columns with a
   `currency`; rates are basis points in `_bp` columns. No floats for money anywhere
   (ADR-004).
3. **Every financial event posts a balanced journal** through the ledger's single posting
   operation, in the same transaction as the event. Journals are never updated or
   deleted; corrections are reversals (ADR-004, chapter 6 section 6.6.3).
4. **Maker-checker** for the actions in chapter 8 section 8.4. The checker is never the
   maker; the database enforces it.
5. **Idempotency keys** on every money-moving endpoint (chapter 7 section 7.8).
6. **Module boundaries** (ADR-002): core never depends on a vertical; modules use each
   other only through public interfaces; no cycles. The boundary test enforces it.
7. **One clock.** No module reads the system clock directly; use the kernel clock so tests
   can fix the business date. Every frontend unit and layout test runs on 16 December 2026, noon in Kampala
   (`frontend/src/test-utils/fixed-day.ts`, issue #1832); one about another day names it (`docs/sdd/15-test-strategy.md`).
8. **Every route declares a permission** from the chapter 8 matrix, or is explicitly
   public.
9. **No personal data in logs.** NIN, phone numbers, tokens, passwords, PINs and member
   request bodies never appear in logs. On staging and production `kernel.LogRedaction` also masks what it
   recognises (ADR-059), but it is a safety net: names in free text have no pattern, so never log them.
10. **Fabricated data only** in fixtures, tests, seeds, staging and examples.
11. **Import never guesses silently** and never drops a row (chapter 13 section 13.2).

## Content boundary: this repository is technical only

No client names, no names of the pilot tenant's staff or borrowers, no phone numbers, ID
numbers, addresses or emails of real people, no logos, no interest rates or fees actually
charged, no budgets, book sizes or any money figure from a real client, no contracts or
commercial terms. The only real people named in this repository are the team below.

Say "the pilot shop", "the pilot lender" or "the owner" instead. `client-name-guard` (ADR-224) fails a pull request that names a
client; it gives the file and the line, never the name. Its list is the Actions secret `CLIENT_NAME_PATTERNS`: never write a
client's name in the repository to test or extend it, and never in a branch name, a commit message, an issue or a pull request.

Fixtures and examples use invented values: names like `Test Borrower 01`, phones in the
`+2567000000NN` range, NINs like `CMTEST0000001A`, round amounts. Do not commit real data
and delete it later: a commit is permanent.

## House style

- **No em dashes or en dashes anywhere** (code, comments, docs, commit messages). Use
  commas, colons, full stops or plain hyphens. `dash-guard` fails the pull request.
- **One picker for data lists (issue #1008, ADR-138).** A drop-down that chooses from data (items, categories,
  suppliers, customers, branches, units, products, people) is the shared `ItemCombobox`
  (`frontend/src/app/ui/ItemCombobox.tsx`), and a form field that holds a value is `DataPicker`
  (`frontend/src/app/ui/DataPicker.tsx`): every entry A to Z on open, typing filters, full screen on a phone.
  Do not add a `<select>` over a run-time list, a `<datalist>`, a `SelectField` or `Choice` over a run-time list
  or a hand-built combobox; `design-guard.test.ts` (rule 27) fails the pull request. A short list the code fixes
  (Cash, Mobile money, Credit, a status, a month) stays a segmented control or a plain select. The screens that
  still have one are in `PICKER_ALLOWLIST` with their area (`docs/specs/picker-audit.md`); a pull request that
  converts one removes its line (a second offender of a kind in a file is `... #2`, by position, so delete the highest number) and lowers `PICKER_ALLOWLIST_CEILING` (exact, not a maximum), and the test fails if a listed offender is
  gone and its line is still there.
- **A date in a form is `DateField` (issue #1507, rule 22).** One row, "Date" and "Today", on every width; `Field day` and `TextField type="day"`
  with a form's errors. Never `type="date"` on a screen: `design-guard.test.ts` has no exception.
- **Never autofocus a native date input (issue #1249, `docs/ui-rules.md` rule 22).** iOS opens its own calendar over the
  screen the moment a date input takes focus, hiding the labels, so the person cannot tell From from To. No `autoFocus`
  on `DateField` or `DateRangeFields`, and no code `.focus()` into one; `Sheet` skips a date input when it picks its first
  focus. The days sheet (`frontend/src/app/ui/DaysSheet.tsx`, opened by More choices of the days button (`PeriodButton`, ADR-230) and by
  Choose days on the shop Home) opens on its quick choices (Today, Yesterday, Last 7 days, This month, Last month, This
  year), shows From and To in words under their labels (`DateField` `face`), and says From after To under From on leave
  or on Show these days. `design-guard.test.ts` fails the pull request.
- ADR format: `# ADR-NNN: Title`, then `## Status`, `## Context`, `## Decision`,
  `## Consequences` with the bolded groups **Better:**, **Worse:**, **Watch for:**.
- An unwritten ADR may be cited only as "pending ADR-NNN". `adr-citation-guard` fails the
  pull request otherwise.
- Never rewrite a merged ADR. Supersede it with a new one and record the supersession in
  both Status sections.
- Requirement IDs (`FR-...`, `NFR-...`) are cited in test names and pull request
  descriptions.

## How to pick up work

1. Take an issue from the board (Epic, Feature, Story, Task hierarchy in `PROCESS.md`).
   Pull requests close a Task or Chore, never a Story or above.
2. Move it to In Progress and put your estimate on it (leaf items only).
3. Branch from `main`: `<type>/<slug>-issue-<n>`, for example
   `feat/loan-schedule-flat-issue-42`.
4. Build it to the chapter 3 acceptance criteria, with the tests chapter 15 asks for.
5. Update the docs the change touches in the same branch.
6. Open a pull request with `Closes #<n>`, the FR IDs, and the definition of done ticked.
7. After merge, `main` deploys to staging automatically; production is a version tag
   (`PROCESS.md` section 7).

## Definition of done (Task level)

- Acceptance criteria of the cited FR and NFR IDs are met and proven by tests.
- CI is green: lint, types, unit, integration against real PostgreSQL, isolation,
  boundary, golden tests, frontend build, documentation guards.
- **Docs updated in the same pull request**: the SDD chapter, the data model, the endpoint
  catalogue, the permission matrix, the Structurizr model and an ADR where the change is a
  decision. No change is too small for this rule.
- Migrations are expand and contract (chapter 6 section 6.9).
- No dashes, no real data, no secrets.
- Reviewed and approved by someone other than the author.

- **Built (a lender's tabs, and lists that start with live loans, issue #1404, ADR-219, FR-UXN-22; the lending performance page's
  jump and chart colours, issue #1418):** no migration, no new permission; additive API. `GET /lending/loans` takes `order=collect`
  (keyset over `LoanRepository.CollectPlace`; `totals` on the first page, with their `covers` and `as_of`) and `late`; `GET /lending/loans/positions` says what
  members owe; the loans Export takes `show`. `areas/staff/lender.ts` is the one list of a lender's tabs (`tabs.tsx`, the tours);
  `lending/lender-list.tsx` draws Loans, Members, Savings, Investments and Collateral over `ListHeader` (ADR-216). Tests:
  `LoanApplicationIT`, `ScreenExportsSlice3IT`, `lender-lists.dom.test.tsx`, `tabs.dom.test.tsx`,
  `layout/lender-lists.layout.test.ts`.

- **Built (the loan and member pages under the one-row bar, one main action, issue #1432, ADR-216 and ADR-218 amendments, FR-UXN-20):**
  no migration, no new permission. `RECORD_SCREENS` in `areas/staff/page-menu.tsx`; `LoanActions` in `lending/loan.tsx` (More is a
  `Sheet`, phone only); `GET /lending/loans?member_id=` answers `covers`, which `AlreadyOwes` prints. Tests: `list-bar.dom.test.tsx`,
  `renew.dom.test.tsx`, `application.dom.test.tsx`, `layout/loan-pages.layout.test.ts`, `LoanApplicationIT`.

- **Built (loan pages headed by the borrower, tables that fit a phone, a call button on late loans, issue #1405, ADR-218,
  FR-UXN-20):** no migration, no new permission; additive API. `member_name` on `GET /lending/loans/{loan_id}`; the `arrears`
  drill-down answers a `phone` column (kind `phone`) only with `lending.members.contact` in the loan's branch, never in the CSV
  (`InsightsTables.withPhones`, called by the screen's read alone). `lending/loan-top.tsx` holds the shared top of the loan pages
  (`AskedFor`, `AlreadyOwes`, `AppraisalInShort`, `StillOwed`, `CallButton`); `app/ui/PhoneRows.tsx` is what a wide table becomes
  under 720px on a screen (`.has-phone-rows`), never on paper; `insights/late-loans.tsx` the late loans on a phone. The base seed
  now stores the appraisal of every application it makes appraised. Tests: `application.dom.test.tsx`, `loan-top.dom.test.tsx`,
  `layout/loan-pages.layout.test.ts`, `InsightsGoldenIT`, `LoanDecisionIT`, `LendingSeedIT`.

- **Built (agent banking and mobile money counted morning and evening, issue #1878, ADR-260, FR-AGB-01 to FR-AGB-08):** migration `V210`
  (five `agency_*` tables, permissions `core.agency.count` and `core.agency.read_all`), module `core.agency`, routes `/agency/*`. Every route asks
  `core.agency.count`; `read_all` widens it and sets up the lines. The day row is locked for every write; counts are append only. **Nothing here
  posts to the ledger or the cash book.** Online only, `Idempotency.once`. Frontend: `areas/staff/agency/` (Today, lines, days), `api/agency.ts`
  (typed by hand until the next `make openapi`), the Money row through `agencyLink` and `useAgencyOn`. A count is put right by its maker on the
  day the count was made, later by `read_all`; Today and the Day page offer it only when `may_correct_*` says so. Page tours in
  `tour/tours-agency.ts`. Tests: `AgencyIT`, `DaySumsTest`, `state.test.ts`, `today.dom.test.tsx`, `tours-agency.test.tsx`,
  `layout/agency.layout.test.ts`. First use (the review on a phone): the answer is a `KeyFigure` with a sign (`.agency-answer*` in
  `daily.css`); the first page stays until Start counting (`settingUp` in `AgencyToday`, never stored); the Days month is a `PickMenu`;
  quiet corrections are `btn btn-ghost` (`btn-link` has no style in the app).

- **Built (what is new, issue #1623, ADR-244, FR-UXN-43):** PWA only, no API, no migration. A pull request with something a person can newly see
  or do adds one file to `frontend/src/whats-new/entries/` (`entries.test.ts` says what is wrong with it). `entries.ts` (the list, `forPerson`,
  `newsFor`), `seen.ts` (ids by person in `bms.whatsNew.<user>`; `noteFirstVisit` in the staff shell), `WhatsNewLine.tsx` (Home, fetched beside it by `load.ts`),
  `areas/staff/whats-new.tsx` (the page), tour `page-whats-new`, help article `what-is-new`. A layout page or test that draws Home calls
  `noteFirstVisit({ ...me, tours: {} })`, or the news of the day is on it.

- **Built (wholesale prices where stock comes in, Wholesale there by default, issue #1613, ADR-243, FR-RET-150):** migration `V199` (a price may be
  closed the day before it began, a last day may be brought forward, `decided_at`, the kind `price_list` in `retail_new_record_refs`); no new
  permission; one new route, `PUT /retail/price-lists/wholesale`. `WholesalePrices` (retail.catalogue) is called by Quick add and Buy stock in their
  own transaction: `open` before the item locks, `save` after the cost. Frontend: `wholesale-state.ts` (pure: which list, what is sent, what holds Save),
  `wholesale-fields.tsx`, and `offline/price-lists.ts`, the lists on the phone. A read of `retail_price_list_items` by range adds
  `valid_to >= valid_from`. Tests: `RetailWholesaleWithStockIT`, `wholesale-prices.dom.test.tsx`, `offline-wholesale.dom.test.tsx`.
- **Built (wholesale prices on the item's own page, and a price too low said while typed, issues #1628 and #1625, ADR-243 decisions 10 to 12):** migration
  `V200` (`bms_retail_profit_floor_in(cost, category, list)`; the form that takes an item asks it); routes `PUT /retail/products/{id}/wholesale-prices` and
  `POST /retail/wholesale-prices/check`, both `retail.pricelist.manage`. A typed price is judged by the SQL of the saved mark (`PriceListRepository`), never on the
  phone. `ChangeItem` sends the row as a fourth part. Tests: `RetailWholesaleWithStockIT`, `RetailProfitBandSetsIT`, `wholesale-item-page.dom.test.tsx`.
- **Built (a price stopped before it starts gives the earlier one its open end back, issue #1624, ADR-243 decision 13):** migration `V201`
  (`ended_by_item_id` on `retail_price_list_items`: the later price that set the last day, null when a person chose it). A new path that ends a price because of
  another names that one in `closeItem`. `offline/price-lists.ts` follows the same rule from the same cases, `fixtures/retail/price-list-stops-1624.json`; `afterEnding`
  says before End what the item sells at. Tests: `RetailStoppedPriceIT`, `stopped-price.test.ts`, `end-price.dom.test.tsx`.
- **Built (a price in a price list is held to the buying price, and staff may not sell below it, issue #1787, ADR-020 decision 5 as amended, ADR-243 decision
  14, FR-RET-153):** migration `V205` (`bms_retail_profit_band_set_in` and `bms_retail_profit_floor_in` replaced: a list with no band set of its own answers the
  cost, never the category's set or the general bands). `SalesPricing.hold` is the one rule of the sale, the live check, an offline sale, a quotation and an
  order; `mayGoBelowListPrice` (`retail.price.edit`) is the one place that says who may go below the list. Off the list a price staff type is held to the lowest one the lists have (`ownersLowest`, rule `owner_price`; of the lists that price the item the first step counts: never
  given or Wholesale, given before and nobody's now, of a group, of a customer; `LimitingPrice.whose`, `given_at` of migration `V207`, #1789; a set of 0 on a list is no set). An edit judges only lines that changed (`Agreement.qtyChanged`, `stoodThen`), a kept price by the buying price saved on the line or today's, whichever allows it (`SalesPricing.holdKept`, #1790, #1804). A new caller asks `hold`, not the floor alone.
  Tests: `RetailListPriceFloorIT`, `RetailProfitBandSetsIT`, `sale-price-floor.dom.test.tsx`, `wholesale-item-page.dom.test.tsx`, `profit-bands.dom.test.tsx`.
- **Built (a price list opened to everyone who sells, issue #1808, ADR-254, FR-RET-155):** migration `V208` (`retail_price_lists.staff_may_use`, off for every list of
  before, on for a new one named Wholesale). `RetailPricing.PriceListRef.openTo` is the one rule for a seller who reads a list or sells from it, and `listsFor` and `takesAnyList` in
  `offline/price-lists.ts` on the phone. **Never grant the sales role `retail.pricelist.*`**: `role_permissions` is for every business. A new reader of list prices asks `openTo`; a list that is not open is left out
  or 404. `staff-prices.tsx` draws them on My stock and Prices and stock. Tests: `RetailListsForSellersIT`, `staff-lists.dom.test.tsx`, `staff-prices.dom.test.tsx`.
- **Built (loan requests from a public link, issue #1823, ADR-256, FR-ORG-10 to FR-ORG-13):** migration V209, no permission. `lending.requests`: `/ask-for-a-loan` on the business's
  own address (off until `core.settings.manage` switches it on under Loan requests), `POST /lending/public/loan-requests` answers the same for every number, a request is no
  member and no loan; staff (`lending.loans.create`) start the usual application with it (`loan_request_id`), or refuse and block, and see what a changed one said before; refuse whatever PostgreSQL would refuse before the number is looked at; 90 days' retention; `docs/specs/loan-request-link.md`.
- **Built (retail and wholesale apart in the sales reports, issue #1817, ADR-255, FR-RET-156):** no migration, no permission, no setting. `retail_sale_lines.price_list_id` decides, line by
  line; no list is Retail. `sold_as` on `GET /retail/reports/sales-analysis` (net of returns, with the items) and as a level and a filter of `GET /retail/sales/summary` (as its total
  counts). **Never split by the sale's own list**: an item the list has no price for is Retail.
  **A sale from a customer order names the list its price was agreed at, or none** (`SalesService.Agreement.ordered`, issue #1820), never the delivery day's. Nothing is sent or drawn when nothing was sold at a list. Tests: `RetailSoldAsIT`,
  `ScreenExportsSoldAsIT`, `sales-items.dom.test.tsx`.
- **Built (a package with no price of its own in a list follows the single unit, issue #1621, ADR-246):** no migration. `SalesPricing.decide` takes what a line is
  sold in (`Sold`) and is the one place on the server that prices it; `resolvedHere` in `offline/price-lists.ts` does the same on the phone, both by the cases of
  `fixtures/retail/package-follows-piece-1621.json`. A new reader of list prices asks one of the two, never the rows alone. Tests: `RetailPackageFollowsPieceIT`,
  `package-follows-piece.test.ts`.

- **Built (an entry of the phone is recorded once however late it is sent again, issue #1740, ADR-249):** migration `V203` (`recorded_entries`: what a
  key became, for good; append only). **A new route whose entries the phone keeps calls `Idempotency.onceForGood`, not `once`, and has a row in
  the table of ADR-249 (`entries.test.ts` fails without one)**, with how its record is
  read again, and is added to `RetailEntrySentAgainLateIT`. On the phone `sinceRecorded` in `outbox.ts` reads what became of the entry since.
  `SentFacts` tells another entry under the same key from the same one by the fields that were sent. **Never fill in or rename a field of such a
  request before `onceForGood`**: an entry still on a phone would be refused.

- **Built (buying prices without profit, issue #1652, ADR-247, FR-RET-151):** migration `V202` (permission `retail.cost.read`, role `retail_costs`, a tick on
  top of Sales person or Supervisor). `RetailCatalogue.maySeeCost` is the one question for a place that shows a buying price and no profit; the
  places are the table in the ADR. **A new cost field asks `retail.profit.read`** unless it is added to that table: a cost beside a sale,
  a margin or a value at the selling price gives the profit away. Frontend: `useCostAccess` and `canSeeCost` show a buying price.
  **`cost_minor` in an answer never means the reader may see profit**: a check or hint that compares a price with cost asks `canSeeProfit`
  (`lineHint` and `draftProblem` take it as an argument), and a form that would fill in the last price paid reads the item through
  `forForm(item, me)`. The offline copy loses its costs when the right is gone (`withoutHiddenCosts`). In words and comments, "may see buying prices" is only
  for the places of that table; everywhere else say "may see profit" (issue #1666). Tests: `RetailBuyingPricesIT`,
  `buying-prices.dom.test.tsx`, `offline-sale.dom.test.tsx`, `offline-context.dom.test.tsx`.

- **Built (a refresh whose reply was lost no longer signs the person out, issue #1489, ADR-014 amendment):** migration `V198`
  (`first_used_at`, `replaced_by`, `lost_replies` and the reason `reply_lost` on `auth_sessions` and `platform_sessions`), no API change. `AuthFlow.refresh`
  accepts the direct predecessor for three days (an operator: five minutes; one hour for staff until #1633), three times at most, while its successor was never used, and replaces the successor; anything else stays a
  reuse. `AuthenticationFilter` records the first request of each session. Tests: `LostRefreshReplyIT`, `AuthConcurrencyIT`.

- **Built (back to the screen after a sign-in, the typed supplier name kept, one refresh at a time across tabs, issue
  #1348, ADR-014 amendment):** PWA only, no migration, no API change. A session that ends mid-work keeps the screen for the
  same person in this tab (`auth/return-to.ts`, `sentToSignIn`), and the sign-in opens it again; `AddByName` keeps its typed
  name under a per-person key and its sheet opens again; `refreshSession` rotates under `navigator.locks`; the resend after a
  refresh goes through the deploy-gap rules; one copy per request; two unreadable tokens never the
  same person.

- **Built (an expired access token is refreshed and the request sent once more, writes included, issue #1347, ADR-014
  amendment):** PWA only, no migration, no permission, no API change. The auth middleware of `frontend/src/api/client.ts`
  takes a copy of every write before it is sent and remembers the token it went out with; on a 401 outside the sign-in
  paths it refreshes once (`refreshSession`, single flight; no second rotation when another request already rotated) and
  sends the copy again with the same body and Idempotency-Key, once, through the client's own fetch. A refused refresh
  hands the 401 back ("Your session has ended"); a refreshed token for another person, or a write sent with no token, is
  not sent again (issue #852). Sell keeps a sale on the phone while its refresh is still running or got no real
  answer, and says to sign in only when our server refused it (issue #1456, ADR-222). `subjectOf(token)` in `auth/session.ts`. Tests:
  `api/refresh-retry.test.ts`, `areas/staff/retail/supplier-expired-token.dom.test.tsx`, `offline/offline-sale.dom.test.tsx`.

- **Built (every total says which shops and days it covers, issue #1401, ADR-215 amendment, FR-UXN-21, ui-rules rule 54):** no migration, no
  permission. **The server says it, the screen prints it:** an answer with a total carries `covers` (`core.tenancy.FiguresCover`, from
  `Branches.cover(filter)` with the filter the figures were read with, `.people(...)` when they are only the caller's own), and `Covers`
  (`frontend/src/areas/staff/covers.tsx`) draws it with the answer's own day (`asOf`). Never work a scope out from `/me`, and never write a
  fixed "today". **A page that sends no branch goes in `ALL_SHOPS_PAGES`** (`page-scope.ts`) and calls `useSaysCovers`, so the picker
  says the same; a new `KeyFigure` must pass `covers`; `covers-guard.test.ts` holds the rest. `GET /lending/advisor/brief` takes `branch_id`;
  credit control and the credit collector name closed shops still owed money (`closed_shops`) and give one sum.

- **Built (an amount never breaks over two lines and stands beside its label, issue #1409, FR-UXN-23, ui-rules rule 58):** PWA only.
  Draw an amount with `Money` or `<Amounts>{...}</Amounts>` (`frontend/src/components/Amounts.tsx`), a whole sentence included; keep
  `money()` for text that leaves the screen. Figures under a row are `Figures` pairs (`app/ui/Figures.tsx`). `amounts-guard.test.ts` fails
  on an amount drawn bare. In a test, `says(...)`
  and `renderToString` of `components/amounts-test-kit.ts` read a sentence whose amounts are drawn in pieces.

- **Built (a report on a phone opens on its figures, issue #1410, ADR-216 amendment, FR-UXN-24, ui-rules rule 59):** PWA only. A report
  page is in `REPORT_SCREENS` (`page-menu.tsx`) and gives `Gate` a `head`: `PeriodButton` and `ListFilter` (`app/ui/ReportHead.tsx`). Its
  days and choices come from `useReportDays` and `useRemembered` (`retail/remembered.ts`), kept per person. Name empty parts with `NothingIn`, and add the page to `layout/report-pages.tsx`. Laptop layouts are unchanged.

## Architecture decision records

Accepted (this list is the ADR index):

- ADR-001 Platform core plus vertical modules; lending is the first vertical
- ADR-002 Modular monolith with enforced module boundaries
- ADR-003 Tenant isolation: shared schema plus PostgreSQL row-level security
- ADR-004 Money and accounting: integer minor units and a double-entry general ledger
- ADR-005 Documentation lives with the code
- ADR-006 Delivery pipeline: build once, main to staging, tag to production, migrations
  before swap
- ADR-007 bms-platform and ERP_BMS are separate products
- ADR-008 Background jobs and scheduling on PostgreSQL with db-scheduler; no Redis
- ADR-009 Frontend: one React PWA with staff and member areas
- ADR-010 Backend language and framework: Java 25, Spring Boot 4.1, Spring Modulith 2.1, Flyway
- ADR-014 Staff authentication: argon2id, TOTP with recovery codes, signed access tokens and
  server-side sessions (amended by #1347: an expired access token is refreshed and the request sent once more, writes
  included; by #1348: back to the screen after a sign-in, one refresh at a time across tabs; by #1489: a refresh whose reply was lost can
  be sent again until the session it gave out is used, within three days since #1633)
- ADR-015 Maker-checker actions are registered by the modules that own them
- ADR-016 Platform operations run through SECURITY DEFINER functions until the platform role exists
- ADR-017 The principal types live in the shared kernel
- ADR-018 Staging on a shared ARM64 host behind a Cloudflare Tunnel, pull-based deploy, hyphenated
  hosts under the Rincol zone
- ADR-019 Collateral release as an approval action, and the interim duplicate pledge rule (proposed, #24)
- ADR-020 Retail vertical brought forward; stock as append-only movements; retail events post to the
  ledger (proposed, #50)
- ADR-022 Retail cash book: savings reserve, banking, expenses, withdrawals and owner advances
  (proposed, issue #147, design only; spec `docs/specs/retail-cash-book.md`)
- ADR-137 Expenses and savings may be dated to any of the last 7 days by anyone who records them, never a banked day or a day
  before the first live day (proposed, issue #1007); the category, item and savings reason are typed pickers (`ChoicePicker`); decision 8:
  an earlier day chosen on an expense or savings kept offline travels with it and is judged when sent (issue #1041)
- ADR-024 Self-onboarding with operator verification, per-module subscriptions and manual payments
  (spec `docs/specs/self-onboarding-and-subscriptions.md`; build step 1 is #89)
- ADR-025 First run signs the invitee in; guided tours are data with per-user progress on the server
  (proposed, #19 and #86)
- ADR-026 Loan servicing: allocation rows by repayment, replay on reversal, default payment method
  accounts and a servicing port for commands (proposed, #108)
- ADR-027 One onboarding pipeline for customer data: quarantined staging, canonical templates with
  versioned mappings, resumable maker-checker commit (proposed, #125)
- ADR-028 Database performance: measured on 25 times the data, covering indexes, the plain tenant
  policy kept, connection timeouts (proposed, #107)
- ADR-029 One fixed low stock threshold for retail, a per-tenant settings group later (#145; amended by ADR-165, #1125: the
  business sets the level)
- ADR-030 Lending insights: a read model over the loan tables and the ledger, live today and
  snapshots for history, polling, and a plain-text digest through the outbox (proposed, #153)
- ADR-031 Investments: month-based returns accrued monthly, recurring as auto-renewal, early
  withdrawal settled in one entry (proposed, #152)
- ADR-032 Savings: end-of-day balances with interest rounded once per posting, movements only after
  the closed day, withdrawals checked again at execution, receipts queued as SMS that expire unsent
  (proposed, #151)
- ADR-033 Wholesale support as optional per-tenant capabilities of the retail module: branch roles,
  units, price lists, customer accounts, documents, purchasing; no second vertical (accepted, #190;
  amended by #193 for the two-step transfer, by #198 for optional purchasing and by #199 for landed cost and supplier credit notes; spec `docs/specs/trade-capabilities.md`)
- ADR-034 Generated PDF documents: XHTML templates rendered with OpenHTMLtoPDF, on demand, stored once
  per version (accepted, #204)
- ADR-035 Mobile money and card collections through Pesapal v3: hosted orders, the notification as a
  hint, the status query as the truth, idempotent booking through purpose handlers (proposed, #210;
  settles the question that was pending ADR-011; amended by #211, #213 and #233: a tenant's money lands only in its own merchant account)
- ADR-036 SMS as a channel of the notification outbox: Africa's Talking first, tenant link and delivery
  log, modes with a sink outside production, windows and opt-out (accepted; channel core built in #212;
  settles the SMS half of pending ADR-013)
- ADR-037 AI portfolio monitoring: advisory, aggregates and aliases only, numbers validated in code,
  off by default (proposed, #210; amended by #220, #223 and #226)
- ADR-038 The reports pack: asynchronous runs over one snapshot, PDF through the shared templates,
  streamed Excel (proposed, #210; run framework built and amended by #214, PDF and Excel renderers by #217)
- ADR-039 One search convention: a shared kernel matcher (folded text, AND of terms, phone digits, ranked, rank in the
  cursor), `bms_fold` and `bms_digits` in V40 and no search index (none is usable under row-level security), one
  live search hook in the PWA (proposed, #241; spec `docs/specs/search.md`)
- ADR-040 Build on a dedicated runner on the staging host, sign on the maintainer's Mac: the deploy jobs run on
  `bms-deploy-laptop` (Jerome's laptop) in an org runner group that admits only `deploy.yml` on main (own user, wall, caps, wiped state,
  no secret), the cosign key lives only in the Keychain and a launchd signer (cosign v2.4.1) signs the digests a
  main run logged; the staging pointer waits for the signatures (hosted minutes are not used and the budget is
  not raised; proposed, #296; `deploy/runner/`, `deploy/signer/`)
- ADR-044 Entry mistakes are corrected inside the app: one product name per unit, a restock voided by reversal and entered
  again, a quantity corrected as an adjustment that no report counts as shrinkage (proposed, #351 and #352)
- ADR-050 BMS installs as an app and tells a signed-in person on their own devices when something needs them, by Web Push (VAPID keys from the
  environment, a subscription per user per device, a `push` outbox channel, notices published by modules; proposed)
- ADR-045 A discontinued product is marked inactive, never deleted: refused on sales, restocks and transfers with 422
  `product_inactive`, left out of the default stock lists (`include_inactive`), its stock shown as a warning (proposed, #342)

- ADR-043 Credit sales count when the buyer pays (a per-tenant setting, `on_sale` by default), and a write-off for buyers who
  never pay (proposed, #340; amends ADR-022 decision 11 for a tenant that chooses `on_payment`)
- ADR-042 A staff user who forgot the password gets back in with a one-time link, by email or from a tenant admin; the reset
  never touches the second factor or the lock, and the form tells nobody whether an account exists (proposed, #320; FR-IAM-15)
- ADR-047 The Controls page: read-only counts of voids, returns, changed prices, restocks cancelled and quantities corrected by
  shop, person (whose sale it was), day, reason and approver; rates over sales, no league tables (proposed, #357 group 1, #358)
- ADR-051 An item with sizes and colours is a group of products: each variant a product with its own code, prices and stock, the item a
  new table, existing items their own single variant, reports rolled up to the item (proposed, #384; FR-RET-51, FR-RET-52)
- ADR-052 Customer orders keep stock aside on the balance row and become an ordinary sale on delivery through the sale path; the delivery
  fee is income of its own, paid at the door or, for a credit buyer, on the account (proposed, #385; FR-RET-53 to FR-RET-57; renumbered at merge if needed; amendment 1, #393: the items of an ordered or packed order change in place; amendment 4, #1656 and #1657: an agreed line needs no price in a strict list, and lines are matched by `line_no`; amendment 5, #1660: a changed price is measured from the price it was changed from, and a 0 set by a list or a person is an agreed price)
- ADR-053 Item photos are stored through core.documents and served from the same origin (proposed, #384; FR-RET-58)
- ADR-056 Operator screens: the price book by plan with prices from a date (amends ADR-024 decision 3), payments entered by the operator and
  confirmed at once behind an Idempotency-Key, the free month from the first staff sign-in, a reason on every operator change (proposed, #407)
- ADR-055 Retail roles: staff per shop or store through the existing branch scope, a Storekeeper role, Purchasing as a role the owner gives, an
  administrator never limited by branch (a database check), sellers who see only their own figures (proposed, #399; FR-RET-59 to FR-RET-61; renumbered at merge if needed)
- ADR-057 Everyday push notices (new orders, delivery, low stock, credit due, the daily summary) with per-business switches, a one-tap
  turn-on card, and a low-stock minimum per item and branch beside the pace rule, whichever trips first (proposed, #412; renumbered at merge if needed)
- ADR-058 Host checks post to the Telegram operator chat on a systemd timer, an external uptime monitor and heartbeat watch the host, the
  restore drill is timed and scheduled, and R2 lock and lifecycle rules make backups undeletable from the host (proposed, #425; renumbered at merge if needed)
- ADR-059 Sign-in locks in the database for every address (an unknown one locked like an account), failures-only limits per
  client IP, audited unlock, at most four password hashes at once and never inside a transaction, SMTP required in production, server logs redacted and container logs capped
  (proposed, #426; launch readiness M8 to M10; renumbered at merge if needed)
- ADR-060 The Retail home follows one chosen range against the period before (as many days before, This year against last
  year, All against nothing), from the dashboard's own dated queries; the choice kept per person per device (proposed, #428;
  FR-RET-65; renumbered at merge if needed)
- ADR-061 Receipts are shared from the seller's own phone (the share sheet and wa.me), never sent from a server; the receipt PDF is
  rendered now under `retail.sale.read`, own sales only for a seller, never stored (proposed, #439; FR-RET-66; renumbered at merge if needed)
- ADR-062 The Owner of a business: one administrator per business, a flag and not a role, who alone adds, removes or changes
  administrators and whom nobody inside the business removes; handed on by a transfer with a step-up, or by the operator with a reason
  (proposed, #442; FR-IAM-18; migration `V79`; renumbered at merge if needed)
- ADR-064 Collection lists: a loan officer sees their own portfolio (`lending.collections.all_officers` for the rest),
  only the people who call borrowers see phone numbers (`lending.members.contact`), and a reassignment needs a reason
  (#272, migration `V83`).
- ADR-065 Feedback from inside the app: any member of staff sends an idea, a problem or a question with an optional screenshot, sees
  only their own; the operator reads every business's through definer functions, moves it forward (new, seen, done) with a reply,
  and is emailed through the outbox, never in the way of the send; ten an hour per person (accepted, #447; FR-FBK-01 to FR-FBK-05;
  migration `V80`)
- ADR-068 Each shop can have its own logo: optional, the rules of the business logo, set by the owner and the administrators
  (`core.branches.manage`), served publicly like the business logo; it heads that shop's receipts and documents and its screens,
  and the app icon, tab and manifest stay the business's (accepted, #461; FR-BR-09; migration `V85`; renumbered at merge if needed)
- ADR-066 The installed app uses the business's own logo and name as its icon: a per-host manifest and icons drawn from the logo by the
  API under `/api/v1/branding/app/`, the BMS icons as the fallback; an iPhone takes the icon only when the app is added again (proposed,
  #446; FR-TEN-08; amends ADR-050 decision 1; renumbered at merge if needed)
- ADR-073 Owners change their own plan: a module asked for is switched on at once when the plan includes it, otherwise the operator
  decides; stopping a module and cancelling take effect the day after the last day paid for (at once when nothing is paid ahead), applied
  by a quarter-hour job once; the business read only with `subscription_ended` after a cancellation's end date, data kept (proposed,
  #472; FR-SUB-03 to FR-SUB-07; migration `V90`; renumbered at merge if needed)
- ADR-076 The shop Home reads one summary built from the existing report queries: today's sales, takings by cash, mobile money and
  any other way, credit owed with the oldest due date, the top five items today and this week, a line per shop over two or more, the
  low stock count and the open orders, the money parts left out without `retail.sale.all_sellers` (proposed, #485; FR-UXN-06;
  supersedes ADR-072 decision 2; no migration; renumbered at merge if needed)
- ADR-077 Low and out of stock count only items a branch has held (a balance row or a movement there), low at or below the
  branch's minimum, else the item's, else the fixed 5; over several branches low at any of them, out on the summed balance; one
  SQL rule in `LowStockRule` for Home, the dashboard and the Stock tabs (proposed, #490; amends ADR-029; no migration; renumbered
  at merge if needed)
- ADR-067 Retail sales work offline: the sale catalogue and an outbox per business and person on the device, synced one at a
  time oldest first, sent once by the Idempotency-Key and a client sale id stored on the sale; dated when they happened; stock,
  price and item clashes recorded and flagged, other refusals kept on the device for a manager to resend or discard; a dot in
  the staff bar with the count waiting; offline sales follow the online price rules (accepted, #458; FR-RET-67, NFR-OFF-07, NFR-OFF-08; amends ADR-009 and NFR-OFF-04;
  migration `V86`)
- ADR-075 Subscription reminders to the Owner, overdue the day after with a grace period the operator sets, a list for suspension and
  never an automatic suspension, a numbered receipt emailed as a PDF, and the Owner's Plan and billing page (proposed, #480;
  FR-SUB-08 to FR-SUB-12; migration `V92`; renumbered at merge if needed)
- ADR-078 Deploys keep the previous builds' hashed web files: before each switch, rollbacks included, `deploy.sh` runs the outgoing
  web image once (local image ID, `--pull never`, 60 seconds at most) as `keep-assets` to copy its `/assets` and workbox runtime into the `web_assets` volume, which `web` serves read-only
  from `/srv/previous` after `/srv`; files pruned 14 days after they leave the live build; `index.html` and `sw.js` stay `no-cache`
  (proposed, #525; no migration; renumbered at merge if needed)
- ADR-079 Profit from the moving weighted average buying price per smallest unit, kept per branch on the stock balance row: a
  delivery, goods received, a transfer in (at the source's average) and a customer return re-average it, sales, usage, counts,
  corrections and transfers out take it, voids re-average or are refused (`average_cost_negative`), the rounding remainder goes to
  purchase rounding, sale lines keep it and profit reads those snapshots; `cost_minor` is the last price paid (proposed, #523, owner
  decision D22; FR-RET-69; takes the place of the never written pending ADR-021; supersedes ADR-020 decision 6; migration `V94`; merged)
- ADR-080 Savings are capped at the day's profit less its expenses (not voided), never below 0, on the server (422
  `savings_above_available` in plain words) and under the field; the suggestion is the rate times that amount; the overwrite reason
  is an optional pick list; every other screen's typed reason stays required until decided one by one (proposed, #538; amends
  ADR-022 decision 11; migration `V95`; renumbered at merge if needed; amended by issue #1065: the rate and whether it is taken
  before or after the day's expenses are the Owner's settings, decision 7, migration `V166`)
- ADR-081 Item codes are made from the category: a category has a code start of 2 to 4 letters, unique per business, suggested
  from its name (Bulbs BLB, TVs TV, Phone accessories PHA) and editable; an item added without a typed code gets `PREFIX-0001`, the
  next number no item holds, under the category row's lock; typed codes are kept, existing codes never change, a moved item keeps its
  code, the import fills blank codes; items are added inside a category, whose form has no category dropdown; the field is Item code
  (proposed, #493, owner decisions D14 and D16; FR-RET-70; migration `V96`, the next number after `V95`). Amended 25 Oct 2026
  (#562): the app always makes a new item's code, everywhere; a typed code is refused with 400 `item_code_made_by_app` (the import
  keeps a file's codes unless Let the app make the codes is ticked, D45), existing codes never change, and the new category form shows the code start without asking
- ADR-082 A buying pack's size is kept per delivery: a restock or goods received line in a pack says how many pieces each pack held,
  kept in its `unit_factor` and used for stock and the average; "use from now on" (with `retail.catalogue.manage`) changes the usual size;
  selling packs keep their size; an order counts packs whatever each held (proposed, #554, owner decision D23; FR-RET-72; no migration)
- ADR-083 Deploys switch api and web without a gap: a new container starts beside the old one (`--scale 2 --no-recreate`) and the
  old one stops only once the new one is healthy, else the new one is removed; Caddy finds both through `dynamic a` upstreams with a
  30 second retry of refused connections and no keep-alive; the proxy keeps its image unless its binary, Caddyfiles or settings
  changed; a second API JVM only while its own memory limit plus 64 MB is free below `MemoryHigh` (on the Pi, whose slice is
  1500/1600 MB since D37, staging overlaps on every deploy; with less free it restarts in place and says so); the incoming web
  build's hashed files go into `web_assets` before the web overlap; tested under Compose 2.26.1; Caddy marks only a failed dial
  with `Bms-Not-Delivered`, the only case the PWA calls "Nothing was saved yet", any other proxy error or dropped write reads as
  maybe saved, and a keyed request is retried once (proposed, #496, owner decision D36; no migration)
- ADR-084 Buy stock on credit and pay suppliers without the purchasing capability: the V47 supplier payments, open items and payables report
  are reused, no second payable system; Buy stock is paid in cash, mobile money, bank or on credit; a payment has a date, never in the future,
  and pays only what was owed that day; a supplier statement with a running balance, shared as text (proposed, #557, owner decision D15;
  FR-RET-73; amends ADR-033 as amended by #198; migration `V97`)
- ADR-085 One staff phone per business in the database: a partial unique index on invited and active staff phones refuses
  the second of two invitations at once with 409 `duplicate_phone`; the migration stops, changing nothing, on existing
  duplicates (manual fix in a runbook, never a deleted user); the recording notifier is dev and test only and every other
  profile keeps no message or link (proposed, #323 and #324; amends ADR-014; migration `V98`)
- ADR-086 One grouped staff menu, the same on a phone and a laptop: Home, Today, Stock, Money, Lending (when on, after Money) and
  Business, every page the session may open by the same permission rules and no cap; the shop logo or initials, business, role
  and branch picker at the top; Notifications, Help and feedback, the person and Sign out at the foot; a fixed 264px sidebar from
  720px that no longer folds and a drawer from the top left on a phone, the bottom tabs unchanged (proposed, #564, owner decisions
  D38 and D44; amends the menu decisions of #455 and #471, FR-UXN-04; no migration)
- ADR-087 The Controls page counts credit write-offs (`credit_writeoffs` from `V64`: the unpaid amount at sale prices, never the
  loss; the person whose sale it was, the approver who wrote it off; a rate per 100 sales; not in the patterns) and states its
  query plans for a large tenant, with JIT off for its statements and two partial indexes on sale lines; Controls in the Business group of the grouped menu, ADR-086 (proposed, #357; amends ADR-047; migration `V101`)
- ADR-089 Add a branch from the app as a shop, a store or a head office: `POST /branches` takes `stocks_goods`, the code is
  made from the name when none is typed, the plan limit is said in plain words with a link to Plan and billing, and the shop
  and store rules apply from creation (proposed, #581; amends ADR-041 and ADR-048; no migration)
- ADR-090 The Owner's billing contact gets the reminders and receipts and is never a sign-in contact; the Owner asks to close the
  business with the step-up, it is read only at once with a full data export, cancellable until the operator removes it after 30
  days with their own code: personal data deleted or anonymised in every module through a kernel `PersonalDataEraser`, money
  records kept anonymised and read only for `BMS_CLOSED_RETENTION_YEARS` (5) after the end of the financial year, then deleted by a
  daily job (owner decision D46); the operator lists businesses with no Owner (proposed,
  #571; FR-SUB-13, FR-TEN-09, FR-IAM-18; migration `V102`; renumbered at merge if needed)
- ADR-092 The kind of business names the retail preset by what the owner has: one setting, the `retail.capabilities` profile, as
  Shops only, Stores and shops, Wholesale or Wholesale and shops, each a preset of six switches and never a mode; existing
  profiles renamed without changing a switch; a Wholesale group in the grouped menu while a wholesale tool is on; the operator
  sees the kind (proposed, #424; amends ADR-033 decision 2 and ADR-086; migration `V103`)
- ADR-093 Entry warnings are rule based, read from the item's own history, and never block: medians and the usual unit over the
  newest 20 purchases, sales and moves (from 3 lines), ten times or a tenth for quantities, twice or half the last price for a typed
  selling price, a count against the records; Confirm records an audit row and saves, Change keeps the form; Did you mean and the
  category of similar items while a new item is named; Confirm re-checks the screen and is recorded after the save; no AI
  (proposed, #353; migration `V104`, indexes only; amended by ADR-241)
- ADR-094 A purchase order is sent only while every item on it is active: `POST /retail/purchase-orders/{id}/send` refuses a
  draft holding an inactive item with 422 `product_inactive`, checked before a checker is asked and again when the approval
  sends it (the request then ends stale, ADR-091); goods against an order already sent are still received (proposed, #376; amends ADR-045; no migration)
- ADR-095 The help corpus is Markdown in the app: one short article per task with a captioned 412x900 phone picture for each
  step, tagged with the permissions it applies to (the tour step rules), searched on the phone, precached for offline use; its
  revision is the first 16 hex digits of the SHA-256 of the article files in name order, which #20 keys its answers on
  (proposed, #598, owner decision D51; no migration, no endpoint)
- ADR-096 Ask BMS answers from the help corpus only: PostgreSQL full-text search over the articles the asker may read, the
  question scrubbed of business data, a small model at temperature 0 citing one article, providers Gemini then Groq then
  DeepSeek through the gateway's adapter and never Claude (three names, a constant allow-list of one host each, startup refused), a cache
  keyed on everything that produced the answer, off unless `BMS_HELP_ASK_TENANTS` names the business, a daily question cap and
  a spend log (proposed, #20, owner decision D52; migration `V108`)
- ADR-099 A selling pack has its own price and each pack says what it is for (buying, selling or both): walk-in sales, scans,
  quotations and orders take the pack's own price, else the piece price times the size; price lists still win; below cost per
  pack against the average cost per piece times the size; a pack price, and a new size or buy only on a pack that has one (on Edit
  item, or Use 30 from now on, which is then left out with `size_kept`), needs `retail.price.edit` (proposed, #624, owner decision
  D23; amends the ADR-033 amendments for units and price lists; migration `V110`)
- ADR-046 Two-step sign-in is optional by default (migration `V67`) and a tenant policy can require it for everyone or for chosen roles after a grace
  period; one deadline, enforced-now versus due-by, the forgotten-password rules unchanged (proposed, #348; FR-IAM-06, FR-IAM-16)
- ADR-063 Production is created by Terraform on production day (`infra/production/`, a Hetzner root and an AWS root over shared
  cloud-init and Cloudflare modules, nothing applied before): the VM, its firewall, DNS, the R2 buckets with the ADR-058 lock and
  lifecycle rules and host tokens (the backup one cannot delete a locked backup; the DNS-01 one reaches the whole zone, an accepted risk); later updated by a signed pointer the owner moves with
  a local promote command, no deploy SSH key and no hosted job (proposed, #300, #301; provider, region and the promote command pending)
- ADR-101 Quick add makes the item and its starting stock in one request: `POST /retail/quick-add` in `retail.stock`, the catalogue's
  own create then the quantity added as opening stock against opening balance equity, never set and never a count, General and Piece
  made when missing, the stock gated by `retail.stocktake.commit`
  (#632, owner decision D67; no migration)
- ADR-105 Retail posts and reads cash and bank through the payment methods mapping: a retail leg on `cash_on_hand` or `bank`
  goes to the account `cash` or `bank` is mapped to at the entry's branch, the seeded account while unmapped or switched
  off, and the cash book reads the same account; the ADR-026 refusals of a cash or bank remap with retail on are gone
  (proposed, #236; supersedes that part of ADR-026; migration `V117`)
- ADR-106 A new item is added in its smallest unit, with its packages in one save: a package word (box, carton, dozen, set
  of N and the rest of `RetailCatalogue.PACKAGE_WORDS`) is refused as a new item's unit with 422 `unit_is_package`, every
  unit carries `is_package`, and `POST /retail/products` takes `packs`, made in the item's transaction (#689; no migration)
- ADR-107 Packages inside packages, any depth: a pack may hold the item's unit or another of its packs (`holds_unit_id`,
  `holds_qty`), the factor stays on every row and `PackLadder` works every level above a change out again, refusing a size
  that is not a whole number of the level below (`not_whole`), a loop and a held level switched off; stock rows carry every
  level, the usual buying level (`usual_buy`) is what Buy stock opens on, and a unit's usual pack may count another pack
  (#699, D88; migration `V118`)
- ADR-109 One unit, many spellings, and one display style for names: `frontend/src/words/unit-words.json` is the one list of
  unit words, read by the PWA and by the server (`CatalogueNames`); a unit whose key matches another is refused with 409
  `unit_exists` naming it and the screens choose it; item and category names are stored in Title Case keeping codes as typed
  (D86 = A); `V120` restyles stored names by case only, moving their version, all audited; duplicate units already
  stored are left for the owner to join (#698)
- ADR-111 Sizes, colours and types in Add an item, picked from ready lists shipped with the app: the same one form asks
  about sizes, `POST /retail/product-families` takes `packs` made on every size in its transaction, and `GET
  /retail/product-families/options` offers the sizes and colours a shop used before (#697, D81, D98; no migration)
- ADR-115 Salespeople may see and change the savings amount when the owner allows it (Accepted, #768, D124): the setting
  `salespeople_see_savings_amount` in the settings document, off by default, set by the Owner only (403 `owner_only`); when
  on, a caller without `retail.profit.read` sees the suggestion and may change it before the day is saved, and sees the amount
  of records made while it is on if they hold `retail.savings.record` (every month's since #827); the cap, the profit and the expenses stay hidden, and
  the profit can still be worked out from the suggestion; replacing a saved amount needs `retail.savings.overwrite` for
  everyone; the audit flags `salespeople_setting` (no migration). Amended by #799: while it is on, a seller
  (`retail.sale.create` at the branch) without the till records the branch's savings through
  `/retail/savings/sales-staff` (403 while off), and every month's records (#827; this month's before it) show their amounts
  to whoever may record savings or sell at the branch, whenever they were made, with `/retail/savings/sales-staff/groups` by
  shop, year, month and person with totals for the Savings screen; sellers open and save days of this month only; `/me` carries the switch so the
  Savings screen shows for sellers only then; once a day is saved its suggestion is sent to no one, the Owner included
- ADR-116 The figures last loaded are kept on the phone for reading offline: an allowlist of retail reads (Home and Retail
  summaries, sales of the last 30 days, stock, customers and what they owe, past usage, the reports already made) in the
  `bms-offline` store per business and person, never lending or sign-in, capped, cleared at sign-out; one offline banner
  with the time of the figures, and a Home line that Sell works offline (#763, NFR-OFF-09; amends ADR-009 for retail reads;
  no migration)
- ADR-117 Email through the Resend HTTP API: `BMS_MAIL_PROVIDER` chooses `smtp` (default) or `resend`
  (`ResendEmailChannel`, `BMS_RESEND_API_KEY` on the host only, Resend's idempotency key
  `bms:<environment>:<outbox row id>:<row key>`); a business's email carries its name as the from-name from
  `no-reply@rincoltech.com`; on staging, or wherever `BMS_MAIL_ALLOWLIST` is set, only the list gets mail; bounces and
  complaints come in on the Svix-signed `POST /api/v1/platform/webhooks/resend` (`BMS_RESEND_WEBHOOK_SECRET`) and are
  recorded in the platform audit log with the outbox row id and the recipient's domain only, listed on the operator's
  "Messages not sent" page; a hard bounce, a complaint or `email.suppressed` stores a keyed hash of the address
  (`EmailSuppressions`, never the address), both senders then refuse it with `recipient_suppressed`, and
  `POST /api/v1/platform/outbox/unsuppress` clears it (#333; no migration, no new column); a bounce or complaint also
  marks its own outbox row `failed` with `last_error` `bounced` or `complained`, found by the `outbox_id` and
  `tenant_id` tags together, and the route answers 503 with one warning while the secret is unset (#767, `V138`)
- ADR-119 My stock shows every shop's quantity to everyone who may see stock (#807, asked for by the owner): each row of
  `GET /retail/stock` carries `shops`, the quantity in every active shop that keeps goods, the listed shop always first and
  marked `here`, the balances read for the page in one query; quantities only, whatever the caller's scope at the other shops; the owner's switch `other_shops_stock`
  in the retail settings group, on unless switched off; the Switch to button of #728 is gone (no migration)
- ADR-122 Where each sale and usage entry is made (#826, asked for by the owner, as the old app did): an optional phone
  location and accuracy on every sale (online and offline) and usage or damage entry, never refused without one; an optional
  location per shop set by the owner; the owner and administrators (`retail.entry_location.read`) read the distance from the shop in
  words, never the coordinates; the phone asks once; never logged, audited or hashed; migration `V132`
- ADR-124 A receipt photo on a sale, a delivery, an expense and a usage entry (#819, asked for by the owner, as the old app
  did): one optional photo per entry through the item photo's checks and storage, a document whose subject is the entry, seen
  by whoever sees the entry; saved after the entry, never queued offline (no migration)
- ADR-123 A wrong usage or damage entry is undone like a voided sale (#818, asked for by the owner): a required reason, the
  stock back at the same unit cost and the shrinkage reversed on the day of the undo, the entry kept and marked undone once
  (`retail_usage_undos`, migration `V133`), the permission of a sale void, audited and on Controls
- ADR-125 A supplier keeps its useful details and shows its deliveries (#820, asked for by the owner, as the old app did):
  eight optional text details, the date added and a last delivery date derived from the restocks not voided in the reader's
  scope, never typed; the deliveries are its restocks, newest first, paged; search by name, type or phone; who may read and
  edit is unchanged, the bank account number is shown to and saved by those who may edit suppliers only; migration `V134`
- ADR-121 One page per item with each shop's stock and every movement of it (Proposed, #813): the movements are the ledger
  read with a running balance per shop from a window sum, one query per page; quantities to every stock reader, buying
  figures and profit only with `retail.profit.read`; a branch outside the scope is 404; kept offline (no migration)
- ADR-129 Backups are encrypted to an age public key whose private key stays offline (proposed, #46 item 3, owner decision
  D121): `backup.sh` encrypts to `BACKUP_AGE_RECIPIENT` and fails with nothing uploaded when it is missing, never falling back;
  the private key lives in the operator's Mac Keychain and a sealed printed copy; old symmetric backups are told by their
  header and stay readable until they age out; the host's weekly drill becomes a backup check, the full restore a monthly
  drill on the Mac (`restore-drill-offline.sh`); the import rehearsal refuses an age backup until the owner decides (no migration)
- ADR-131 Activate sets up the business's address on Cloudflare with a narrow token (Accepted, #963 from #155, owner decision
  D278, hardened by #965): only with `BMS_CLOUDFLARE_API_TOKEN`, `_ZONE_ID`, `_ACCOUNT_ID` and `_TUNNEL_ID` all set (staging), after the
  activation commits, the proxied CNAME of the tenant host and its tunnel route before the catch-all, each read first and
  made only when missing; the token (Zone DNS Edit, Account Cloudflare Tunnel Edit) goes only to `api.cloudflare.com` and is
  never logged; a Cloudflare failure never undoes the activation, the screen says so and offers Set up the address again,
  then the hostname check; each attempt audited (no migration)
- ADR-132 One address per shop, the main address opens the layout that fits the screen and the job (proposed, #969, Dev
  Lead decision of 27 Nov 2026): the landing page of a signed-in device, the end of a sign-in and the installed app's start
  (`start_url` `/staff?start=main`, `id` still `/staff`) open the phone layout (`/staff/retail`) below 720px or for shop staff
  (only `retail_sales`, `retail_storekeeper`, `retail_purchasing`, with `retail_till`) and the office layout (`/staff`)
  from 720px; a `/staff/...` link opens the page it names; Switch to office view or phone view in the menu's foot keeps the
  choice on the device per person (`bms.layout.<user id>`), which wins; an app installed earlier starting at bare `/staff`
  standalone is the main address too (frontend `areas/staff/layout-choice.ts`, no migration). ADR-236 amends it: Home opens for everyone
- ADR-133 The reports open offline from the copy saved on the phone (Accepted, #976, amends ADR-116): All sales, Sales
  analysis, Daily profit and Cash summary are kept in the ADR-116 read cache per business and person, each for its period and
  shop (a chosen period of sales starting more than 30 days ago is not kept at all), shown offline under "Saved at <date and
  time>, you are offline", never as live (online, until the server answers), read only (no payment, delete, write off,
  return or document on any sale), with a plain line when nothing is saved that never promises a copy that will not be kept;
  a person who only reads reports gets no copy yet (frontend `offline/saved-report.tsx`, no migration)
- ADR-148 The Owner chooses whether a change needs a typed reason (Accepted, #1042, pilot shop owner): `require_change_reasons`,
  off by default for every business (the pilot shop is the baseline), Owner only; off, a reason that is only a reason is optional
  and the server keeps a fixed one (`core.tenancy.ChangeReasons`) so the audit, Controls and exports still group the
  change; rules (permissions, minimum profit, date rules, approvals) never change with it (migration `V159`)
- ADR-149 Add an item right under the last line opens the same item picker (Accepted, #1048, pilot shop owner)
- ADR-150 The installed app opens offline from a small shell that never throws (Accepted, #1053, pilot shop owner): the worker
  saves each build in a cache of its own at run time (two builds, capped), an update from a few packs (#1541),
  answers every page itself (shell, network, else its own plain page naming what is saved), and More says Ready for offline
  yes or no with the time; completes ADR-146's scope note (frontend `public/offline-sw.js`, `offline/ready.tsx`, no migration)
- ADR-151 An item added offline has a temporary id the server resolves (Accepted, #1055, pilot shop owner): the phone keeps a new
  item in the outbox with a temporary id and shows it at once; the server makes it once under that id and resolves it in the
  sales and deliveries sent after it; what uses a new item waits for it, never holds up the rest, and a refused one is fixed
  on the phone under the same id (migration `V160`)
- ADR-152 Payments, price changes and advances are kept on the phone offline (Accepted, #1055, pilot shop owner): a payment on a
  credit sale or an account, its reversal, a price change, an advance and its repayment go in the same outbox under the form's
  key; an entry of a day keeps the day it was made, a price change and a reversal go as sent online, the price with its
  If-Match and an optional key; a stale price is refused plainly with Fix (no migration)
- ADR-153 Records added offline, and Quick add, have temporary ids the server resolves (Accepted, #1055, pilot shop owner): a
  category, unit, beneficiary or party, supplier or customer added in the shared add sheet, an item added on Items and Quick add
  are kept in the same outbox under a temporary id; one table `retail_new_record_refs` (`V161`) makes each once and every route
  that names it resolves it before anything else; sizes, packages and paying from the till stay online, said before
- ADR-154 The whole stock count, and a repayment of a kept advance, are kept offline; what stays online says so first (Accepted,
  #1055 final slice, pilot shop owner): the count is one outbox entry created and committed once (`commit`, an optional key), dated
  the day it was made and refused with `stock_changed_since_count` when someone else moved a counted item since; counts, moves
  and usage resolve a temporary item id; an advance has a temporary id its repayment names (`V162`); every online-only button
  is replaced offline by a line saying it needs the internet
- ADR-157 The owner sees the app's number while counting and answers each difference on its line (Accepted, #1069, pilot shop
  owner): `retail.stocktake.see_expected` (`V164`, tenant admin by default, scoped by branch) and `GET
  /retail/stocktakes/expected`, refused to everyone else so a staff count stays blind until the review; a holder's line says
  "In the app: N", a differing count "2 fewer than the app" with Use my count (default) or Keep the app number (the line is
  left out); the 0 button reads Finished (0) for everyone; the commit keeps the existing trail
- ADR-158 A count by someone who may not commit waits for the owner (Accepted, #1069 owner requirements, pilot shop owner):
  `retail.stocktake.count` (`V165`) saves a count, held by the owner, storekeeper, branch manager, supervisor and Sales;
  without `retail.stocktake.commit` it is `waiting` and stock does not change; approve is the commit with `keep_app_number`,
  send back ends it with a note; commit stays with the owner and the storekeeper; see_expected also for managers and
  supervisors; blind covers every count route; a difference is applied once; managers read stock and sellers keep My stock
- ADR-159 Back goes back one step at a time, and every view a person can go back to is in the address (Accepted, #1075, pilot shop
  owner): a back arrow before the menu on every staff screen but the person's Home; the previous step of the session, else up
  one drill-down level, else the breadcrumb parent; drill-down levels, tabs, view filters and records opened in place in the
  address, each a history step; every overlay closes first on Back; amends ADR-140 and ADR-155
- ADR-160 Prices and packs is its own menu group, and a pack is added in one place (Accepted, #1080, pilot shop owner): Price lists
  and Cartons and boxes under Prices and packs, each with one line, in the menu, on More and on the Retail page; Cartons and
  boxes opens Items with a line that says a pack is added inside its item; the ladder's Add a bigger package is the item
  page's one add, with It holds, Used for and the price; Buy stock's unit hint only without such a pack; amends ADR-092
- ADR-161 The app shows its version and build number, and the footer a copyright line (Accepted, #1097, owner ask):
  "Version 0.1.0 (build N)", semver from `frontend/package.json` and N the Deploy workflow's run number passed to the web image
  as `VITE_BMS_BUILD_NUMBER`, "(dev build)" without it, never the Maven SNAPSHOT; an About row at the bottom of More and the
  settings pages with the sha tag under it, the line under the sign-in form, and the three in every feedback item
  (`feedback_items.client_build`, `V167`); the footer adds "© <year> Rincol Tech Solutions Ltd. All rights reserved." with the
  year at run time, the copyright sign only, where the footer already shows and on sign-in, never on working screens
- ADR-162 Help videos are recorded from the app as code, and served outside the offline precache (Accepted, #1098, owner ask):
  Playwright scripts next to the help articles drive the app at 412x860 on a fabricated Demo Shop, Piper voice, burned-in and
  WebVTT captions, MP4 H.264 High yuv420p with AAC under 8 MB, shown at the top of the article with no autoplay and no preload;
  amends ADR-095; runbook `docs/runbooks/help-videos.md`
- ADR-163 A demo business for prospects, restricted, quiet and reset every night (Accepted, #1106, owner ask): a separate
  business flagged `tenants.is_demo`, the help videos' Demo Shop loaded through the retail import, one shared login with the role
  `demo_shop` and the demo guard (no staff, settings, password, two-step or messages), a guarded nightly wipe and reseed at 02:00
  Africa/Kampala, a quiet banner and the login on its sign-in page, its own Ask BMS cap; runbook `docs/runbooks/demo-tenant.md`
- ADR-164 A public page explains the app, and its demo link is a runtime setting (Accepted, #1107, owner D4 and D5): `/about`
  with no sign-in and no API data call, linked from sign-in as "What is this app?", the owner's words only, the help videos through
  `HelpVideo` (amends ADR-162's one screen), Talk to us on WhatsApp, the demo shop link only when `BMS_DEMO_SHOP_URL` is an https
  URL (staging only), `noindex` on every host (amended by #1645: the public website is a site of its own)
- ADR-165 The business sets its own low stock level (Accepted, #1125, owner ask): `low_stock_level` in the retail settings group,
  0 to 100,000, default 10; at 0 an item with no level of its own is low only when out; read once through `RetailCatalogue` by the stock lists, Home, the
  dashboard and the sale screen's level; amends ADR-029 and ADR-077; no migration
- ADR-166 A cash book void corrects the record's own day (Accepted, part of #1132): a void of a savings, banking, withdrawal,
  expense, advance or repayment record of an earlier day reverses on the record's own date when its till is not closed, it is
  within 7 days or the caller may back-date, and its month is open (else today, savepoint on a closing race); the voids lines
  are read on the reversal's date; records carry `void_lands_on`, audit rows `reversed_on`; sales voids keep the void date;
  amends ADR-022 decisions 8 to 10; no migration
- ADR-169 A report page is only a report; the owner groups the money lists (Accepted, #1142, owner ask): every list or report
  page is the period, Group by and the drill-down only, its entry form on its own page (`/staff/retail/{expenses,savings,banking,withdrawals,advances}/new`, `advances/repay`)
  behind one shared button (`AddButton`; the round + until ADR-229); Group by on Expense records, the Expenses report, Savings, Banking and Withdrawals,
  read back per person and list; expenses usual order shop, year, month, category, day, the item on offer; amends ADR-168
  decisions 1 and 6, ADR-022 and ADR-167 (screens only); no migration, no API change
- ADR-171 Prices to check after a cost goes up (Accepted, #1145, owner ask of 16 Dec 2026; decisions 3 and 6 settled at the
  review of #1156): the items with a selling price whose own price is below the higher of the last price paid and the highest
  branch average, or under the minimum profit floor a walk-in sale reads; a delivery's note counts only what that delivery made
  dearer; the margin kept is from the rise that made the price too low, never below the floor, rounded up to the ending the
  business's prices use (at least 50 for UGX); the route and page need `retail.profit.read` as well as `retail.price.edit`;
  `GET /retail/prices/to-check` and the port `PricesToCheck` (the evening report, #1144), read only; Update prices is the existing
  audited price change, one per item with its own key; no menu row; no migration
- ADR-214 The cash book's "why" page asks no AI, and its causes are told of their day (Accepted, #1380; amends ADR-172)
- ADR-172 The cash book says why a day looks wrong (Accepted, #1146): three server signals (opening below zero, banked differs,
  unbanked growing) as `checks` on the daily cash report; `GET /retail/reports/cash/why` lists at most five likely causes from
  fixed rules over the records (cash expense or restock on a slow day, cash sale like a mobile money sale, banking not recorded,
  entered more than a day late, cash out only), each linked to its record; a catch-up banking is not a surplus; port
  `retail.reports.CashGapCauses` for the evening report; its optional AI sentence ended with ADR-214; one small Why? on the day card and
  the banking done screen; no migration, no new permission

- ADR-170 The evening close report goes to the owner's WhatsApp through an outbox relay (Accepted, #1144): module
  `retail.evening`; figures through the `EveningFigures` and `ShopDayCash` ports (ADR-022 decision 1 kept); a deterministic
  Java2D picture at most 1600 px tall and a multi-page PDF, drawn once and stored; at most three What to look at lines (ADR-213); a
  `whatsapp` outbox channel delivered by our sender polling `/api/v1/channels/whatsapp`; off until
  `BMS_EVENING_REPORT_TENANTS`, then the owner's choice, numbers behind a step-up; migration V170
- ADR-213 The evening report's "What to look at" is written by our code, and no AI is asked (Accepted, #1378; supersedes ADR-173): each
  line true of the figures it names, a fixed order, the owner's switch kept, lines an AI wrote not shown any more
- ADR-173 The evening report's AI lines send coded figures only, behind the AI assistant's settings (superseded by ADR-213; #1144): amends
  ADR-096 decision 3 for this caller; off by default; only while the ADR-037 assistant is on, acknowledged and under its caps;
  shops, items and buyers as codes, no name, phone, date or typed text; a line passes only with amounts and percentages sent and
  no other name, blame or advice

- ADR-174 Every item comes in bought (Accepted, #1161, pilot owner): only someone who may see profit adds items (403
  `add_item_needs_buying_prices` on every path that makes one), a buying price on every add (422 `cost_required` on Quick add, Add
  many, Add an item and sizes; only a Quick add or a list a phone kept with an older build, whose `offline` block has no `"rules": 2`, is taken without one), Quick add in the owner's order with one box per shop (`shops`, one request, one key, each shop checked, a bought split
  is one purchase paid from each shop's own till), How is it paid? (Cash, Mobile money, On credit with `supplier_id`, Stock I had before
  using the app) on Quick add and Add many (`paid_from` on the import), Category wording, and `sold_without_cost` on the daily
  profit; amends ADR-101; no migration
- ADR-175 A mobile money statement is matched by fixed rules and never stored (Accepted, #1147): the pure
  `kernel.MobileMoneyStatement` reads a pasted MTN MoMo or Airtel Money CSV or SMS lines (lines not read are listed with why,
  never guessed, no AI) and `kernel.MobileMoneyMatch` pairs each payment by the exact amount and the day, the sender's number,
  name and time ranking the pairs: matched to mobile money, `wrong_method` against cash only when the number agrees or the time is
  within 15 minutes (a shared name alone never), else unmatched;
  `POST /retail/momo-match` (the cash book and the till; sales, credit payments, payments on account) and
  `POST /lending/momo-match` (insights; repayments and deposits by read scope); nothing stored, the number masked; no migration

- ADR-176 Questions about your own figures: the model picks a report, the application writes the answer (Accepted, #1148,
  #230): a fixed tool list per vertical, place codes and server-side periods; the query runs for the asker and our code writes
  the sentence and the report link; no figure or name is sent, only codes and report words (any other word and nothing is
  sent, keeping FR-AIA-07); behind the ADR-037 assistant's gate and charged to its caps in `ai_calls`; WhatsApp asking left to
  pending ADR-178
- ADR-177 The reorder brain reads the evening report's pace (Accepted, #1150): `retail.reports.SalesPace` is the one run-out
  query; recent 4 weeks count twice over 8; `retail_suppliers.lead_days` (V171, default 7) set on its own Delivery days page,
  read from the supplier itself, only a change sent, never making an order, and listed for every supplier in use on Delivery
  days of your suppliers (reached from the top of Running out); an item goes under the supplier that shop last bought it
  from, else the business's last; an inactive supplier's items stay under it marked not in use with no suggestion or cost,
  and a build naming it is 422 `supplier_inactive`; listed when left and on order last fewer than lead plus 7 days, and an
  item out the whole window stays listed as out now; suggestion covers lead plus 14 days in whole buying packs; Running out
  is a report: Make all draft orders only when the list fits one request (20 orders, 4,000 lines) and Make this order on
  each supplier's card (one draft per supplier and shop, split past 200 lines, numbers changed on the draft; every Make
  action waits while a press is in flight); Share on WhatsApp and the order PDF only for a sent order (409
  `order_not_shareable`); every query also filters on the bound tenant
- ADR-182 A new business names its shop first (Accepted, #1153, #1190): while a retail business (no lending) has no item and only
  its head office still called Head Office, a required Name your shop step stands in place of Home and every retail page (sellers
  see a line asking the owner; Money, Insights, Help and Settings stay open); real names only (no placeholders, three letters at least, no repeats; checked in the
  app); with room each shop is a Shop and Head Office keeps no goods, on `plan_limit_reached` the head office is renamed into the
  first shop; the first shop is the branch in use; no change to activation, the API or the database
- ADR-180 A new shop's first day: one next step, and nothing optional before the first sale (Accepted, #1153): Add your first item
  while the shop has none, then Record your first sale, each the one primary on Retail and Home; the set-up checklist (amends
  ADR-132 decision 7) and every self-starting tour (amends ADR-025) wait until the first sale; Sell it leads after the first item;
  the invitation's second step goes to the shop with two-step sign-in a plain choice (ADR-046 policy unchanged); an empty shop's
  Quick add starts How is it paid? on Stock I had before using the app (narrows ADR-174 decision 5 for that case only); no migration
- ADR-181 A new shop's first item and first sale without a detour (Accepted, #1153 slice 2): Quick add's Category optional and
  General by default, as Square, Zoho Inventory and Loyverse let an item go without a category, the server making General
  (#632) so reports, drill-downs and item codes keep a real category; needed only when General is switched off (amends ADR-174
  decision 3); Sell asks the location question once under a saved sale, never above the search, ADR-122's privacy rules
  unchanged (amends ADR-122 decision 7 for Sell); no migration

- ADR-179 The credit collector: reminders written by our code, sent from the owner's phone, only with the buyer's yes (Accepted,
  #1151): who first is the amount owed times the days owing; a template from the books, never a model; a yes for the number on
  record (kept as a hash), a stop kept; at most one reminder in three days, 08:00 to 20:00; the platform sends nothing; promises
  to pay kept or broken from the payments, never stored; every route `retail.credit.manage`; migration V172
- ADR-183 How-to videos are screen-recorded walkthroughs in one house style, made only by the recorder (Accepted, #1098, slice
  #1192, owner approval of 17 Dec 2026): Kokoro voice af_heart at 0.95 (tts.py), real typing at about 110 ms a key and real taps,
  a finger with a ripple, a pulsing red ring (#e0201b) and spotlight cleared after each tap, a dark caption bar (#111827) with a
  red step badge over the app's top bar, inline styles and the Web Animations API only, DevTools screencast at device scale 2;
  steps with `caption` and `say`; seeds `demo-shop` and `new-shop` with plain shop names; amends ADR-162 decisions 3, 4 and 6,
  and decision 2 in part (screen names)
- ADR-184 An item has several photos, a photo per colour, and Sell by picture (Accepted, #1196 slice 1; FR-RET-129, migration
  V173): `retail_item_photos`, up to 8 per item in order, the first the main photo kept in `photo_document_id`; a family's photo
  may name a colour, which that colour's sizes show; the full-screen viewer; Sell's Search or Pictures; the WhatsApp share and
  receipts are #1199
- ADR-185 Walkthrough scripts are the end-to-end suite: mock per pull request, staging nightly, one e2e issue (Accepted, #1197,
  slice #1198): each video script is also a test (`walkthrough.mjs`, driver modes `mock` and `staging`, checks with `d.see`,
  names marked by the run with `d.unique`); mock run on every pull request that touches `frontend/src`; nightly at 00:30 UTC
  against the staging demos only (demoshop, retaildemo, tradedemo, lendingdemo) with `WALKTHROUGH_<TENANT>_LOGIN` and
  `_PASSWORD` secrets; one open `e2e` issue, closed by a passing night; the job map `docs/ui/walkthrough-map.md`; the
  `clothes-shop` seed
- ADR-186 Consistent names: free checks first, the cheapest AI only where they cannot decide, and Tidy my names (Accepted,
  #1207 slice 1; FR-RET-130, FR-AIA-12, migration V174): the same rules on the phone and the server (one thing twice by case,
  plural, punctuation and a few letters, never when numbers differ; a kind of an existing name; shouting capitals with codes
  kept; units in short form), offered under the name field for a tap, never blocking; the model only when they found nothing,
  800 ms after the typing stops, through the ADR-037 gate and caps (purpose `naming`), fixed instructions first and names last,
  names and the kind of business only; JSON checked by our code (numbers kept, the business's own units and categories), else
  dropped silently (`refused` for an input the screen refused, skipped); answers kept per business by hash for 30 days, a
  nightly purge after; Tidy my names is the owner's (`core.settings.manage`), nothing ticked at first, Tick all renames never
  ticks a merge, one answered AI batch per tap and 20 batch calls a day (purpose `naming_tidy`, counted by `AiGateway.complete` with the reservation), each ticked row on its own; a merge moves the items, switches the
  category off with `merged_into_id` (cleared when switched on), keeps codes and history, is refused across different minimum
  profit sets and is audited; the number before it is held by the walkthrough suite (#1204)
- ADR-196 Export what is on screen as Excel or PDF through the report runs (Accepted, #1243, no migration): a `ScreenExport`
  bean per screen, `POST /exports` and `GET /exports/{id}`, no reports switch, not in the report centre; one icon button
  with Excel and PDF; `<Business> <Report> <Shop or All shops> <Period> (exported <d Mon yyyy>)` file names through
  `DocumentAccess.downloadName`; shops as columns (`ShopColumns`); a push notice past 20 seconds or 5,000 rows
- ADR-187 The weekly copy says why it was not sent, fails at once when it cannot be, and the Owner sees the last result
  (Accepted, #1226, a #334 follow-up; amends ADR-074; migration V175): a failed week keeps the outbox row's own code (via
  `app_data_export_weekly_email_outcome`), `email_failed` only when there is none; the SMTP sender stores short codes
  (`smtp_timeout`, `smtp_connect_failed`, `smtp_tls_failed`, `smtp_auth_failed`, `smtp_rejected_<code>`, `smtp_failed`), each
  wait bounded by `BMS_SMTP_TIMEOUT` (PT20S); an address off the staging allow-list is checked first through the
  `EmailRefusals` port and ends the week in the same tick; one WARN line per failed week without the address;
  `GET /api/v1/data-export` returns `last_weekly` and the card says "Last weekly copy: sent 14 Dec" or "not sent ...: <words>";
  the size limit and the link to Business set-up are unchanged (ADR-074 decision 9). Cause found on staging: no
  `BMS_MAIL_ALLOWLIST`, so every email there was refused from 3 Nov 2026
- ADR-195 Where money is leaking: fixed rules first, plain words second, and Explain this for a period's profit (Accepted,
  #1152; the AI half ended by ADR-212; FR-RET-136, FR-RET-137, FR-AIA-14; no migration, no permission): `retail.leakage` runs one read-only aggregate per check, the last 4 weeks against the 8 before, over expenses,
  sellers (facts only, against the other sellers of the shop), stock, credit and prices, at least UGX 20,000 each, at most 20,
  largest money first, each a sentence of figures and the screen behind it, for `retail.profit.read` in its own shops; the
  top three in the AI assistant's words through the ADR-037 gate (purpose `leakage`, 12 a day), fixed instructions first and
  codes (`Shop 1`, `Seller A`) last, a line shown only with its own finding's numbers, codes and directions (a loss, up, down) and no minus sign, dash or word of
  blame, the coded lines kept by hash and mapped back to the caller's own names on every request; a Sunday 18:00 notice to the Owner with the count only, and the top three as WhatsApp text to the evening report's
  numbers with no person named; Explain this sets a period against the one before in at most five fixed sentences (profit,
  sales and margin, expenses and what is left, cash against profit because of credit, the category that moved most), the
  assistant's checked words with purpose `profit_explain` (20 a day), asked only on a tap
- ADR-191 The data export says who did it, marks voids, explains stock, and carries cost only for those who may see it
  (Accepted, #1246, slice 1 of #1245, a #334 follow-up; amends ADR-074 decisions 3 and 6; migration V178): Sold by and Recorded
  by fall back to `retail_import_refs.source_user`; Restocks gain Status, Voided on and Void reason; an imported midnight is a
  blank time; Stock movements (they add up to each balance), Own use and damaged, Transfers, Returns, supplier bills, payments
  and credits, Stocktakes, Price lists and Staff (no contacts) are exported; cost and profit columns only for a requester with
  `retail.profit.read` in every branch (`DataExportSection.costPermission`, the run's scope `costs`, `stillAllowed`), and in
  the weekly copy only when the Owner ticks `data_export_settings.weekly_costs` (off by default; decided and reversible)
- ADR-188 Download all my data is one button, says when it is ready, and reuses an up-to-date file (Accepted, #1241, slice A
  of #1240; amends ADR-074; FR-RPT-12, FR-RPT-13, FR-HLP-23; migration V181): the section Your data of Business set-up
  (`#your-data`), in the menu and on More for holders of `core.data_export.run`, linked from Reports, found by search; one
  primary action at a time (Get my data in Excel, "Preparing your Excel file, about N seconds" from the last build, Save to my
  phone, saved by itself while the page that asked is open); the push `core.data_export_ready` to the requester only and the
  layout's `ExportReadyNotice`, both "Your Excel file is ready. Tap to save."; a file is reused (200, no job) while it is dated today and the
  business has no more audit rows than its own snapshot counted (`report_runs.snapshot_audit_rows`, so writes in savepoints
  count and another business's open transaction does not), apart from sign-ins, report runs, files, devices, feedback, AI,
  help and the weekly switch, `?fresh=true` always builds; a second request joins the caller's build (per person: a file is its requester's alone)
- ADR-193 Loans to watch: deterministic checks against the business's own record, ranked by money at risk, and a weekly note
  in plain words through the AI gate (Accepted, #1154; the note ended by ADR-212; FR-INS-10, FR-INS-11, migration V180): module `lending.watch`,
  `GET /lending/watch` behind `lending.reports.portfolio`; slipping borrowers, vintages by product, branch and month, officer
  facts, cash receipts reversed or back dated, risky patterns; one finding per loan or member, ranked by money at risk; the top
  three written weekly by the model (purpose `loan_watch`, codes only, every number and code checked, two calls a day), stored
  with codes and shown with names only to a caller over every branch; banking checks wait for #1264, WhatsApp for #1265; the
  numbers 191 and 192 are left to #1152 and the lending performance page
- ADR-189 Ask BMS answers from the app map when no article does, keeps the gaps, and every screen has a ? (Accepted, #1242,
  slice B of #1240, extends #1205; amends ADR-096 and FR-HLP-12; FR-HLP-24 to FR-HLP-26; migration V177): the app map
  `frontend/src/words/app-map.json` made from feature search and the help tips by `app-map.test.ts` (`npm run help:app-map`),
  each screen with the permissions, modules and capabilities of a smallest session that lists it (stricter than the app,
  never looser); an article first, then the screens the asker may open (when none matched, the model found none, or none could
  be asked and the best is weak), phrased in one line by Ask BMS's own chain held to the AI assistant's caps (ADR-176's
  `LlmClient.Caps`, purpose `help_fallback`, never Claude) with the instructions and the whole map as the cacheable system
  message and only the app's own words of the question sent, the line kept only when it names its screen and no screen not
  offered, else links; Ask us only when nothing fits; each miss a `help_gaps` row with only the app's own words (`_` for any
  other), the UTC day, no hash and no person; the operator's Questions with no answer (`/platform/help-gaps`, `help_gaps_top`,
  refused while a business is bound, no business named); a ? after How do I? on each screen opens Ask about that screen
- ADR-190 Imported sellers show their source name in every report; margin shown with every profit (Accepted, #1252, owner ask;
  FR-RET-132; no migration): every report that groups or labels sales by seller reads `retail.stock.ImportedSellers` (the user,
  else the import record's `source_user` under a key made from the name, else Unknown), tenant bound, no user made for an old
  seller; the `seller_id` filter follows the same rule, so a drill-down finds exactly that name's sales; in the Profit view of
  All sales every row at every level says its margin as a whole percent of its sales with a neutral labelled meter, the best and
  lowest tagged in words, a Sort by profit or margin, and a hyphen where it has no sales
- ADR-192 The data export is one table per sheet, in plain words, ready for pivots (Accepted, #1247, slice 2 of #1245;
  amends ADR-074 decision 4; no migration): one sheet per table cut by year only past the row cap, Year and Month after the
  date, Restocks a row per branch with shares that add up to the line, the Cash book In or out with a signed amount and a
  running balance per branch, codes in plain words, a real `TIME` cell kind, a filter on every workbook table, columns empty
  for the business left out (`ReportOutput.compactTable`, opted in per section), a Read me sheet first and Sale lines with
  time, branch, payment, seller and category
- ADR-198 Business evaluation opens with a one-screen summary per shop and together, the detail closed below (Accepted, #1248
  slice #1254, FR-RET-131): a card per shop and one together, Made so far (period, today, a day over 30 days) before If you sell
  today's stock (at cost, at price, expected profit and % over cost); every shop for someone whose `retail.profit.read` covers every
  branch, whatever the header shows, Your shop or Your shops together for a person whose profit read is kept to some; `detail=false` for the cards and `today` on each
  branch and the total; categories and items closed below, each shop read when opened; What my stock is worth on the Retail
  page's Reports
- ADR-194 Business evaluation's profit drill by year, month, week and day, gross and net, with a plain statement (Accepted,
  #1248 slice #1255, FR-RET-133): one grouped read with no day limit over the rows the cards and the other reports use, net as
  gross less own use and damage, bad debts and expenses, a credit sale counted when sold and what customers still owe said apart;
  the drill pattern of ADR-159 with Home's chart as bars, Gross | Net, a HelpTip on each statement line and What these mean
- ADR-199 How my lending is doing: portfolio cards, an income drill on cash collected, a net statement and a checked explainer
  (Accepted, #1256, slice #1257; Explain this amended by ADR-212; FR-INS-12 to FR-INS-15, FR-AIA-13; no migration): `/lending/performance` under
  `lending.reports.portfolio`; cards from the live positions, All branches together or Your branch; income is the repayment
  allocations by value date plus upfront fees, net less write-offs and the expense accounts not posted by retail; the drill
  of ADR-159 by year, month, week and day with a bar chart; Explain this through the ADR-037 gate (purpose `lending_explain`),
  figures only, every number checked, the template otherwise, kept in memory per facts
- ADR-197 Item by shop: every shop a column, the Total last, and profit after damage per item (Accepted, #1275; no
  migration): `GET /retail/reports/item-by-shop` (`by_product_branch`), sold, sales, bought in, used or spoilt, gross profit and
  profit after damage per item and shop, and the net profit of ADR-194 on each shop's total and the grand total (bad debts and
  expenses belong to a shop, not an item), today's stock per item and shop; scoped and refused as the sales analysis (ADR-055),
  money other than sales and the quantities bought in and used or spoilt only for `retail.profit.read`; totals over every item
  carry money only; Shops as columns on Sales analysis, Each item in each shop on Business evaluation, Less damage and use on
  Margins, Show value on My stock, All branches for a person who may see buying prices; numbered 197 since 196 may go to #1243
- ADR-200 The Money tab opens with four shortcut buttons (Accepted, #1276, parity gap 2; builds on ADR-086 and ADR-169): Bank
  cash, Save, Expense and Advance as big tiles at the top of `/staff/money`, each opening its entry page and shown only to who
  may record it (the entry page's own `canUse`); PWA only; the Owner choosing the phone tabs is left for later
- ADR-202 The data export shows shops as columns, opens with two summary sheets and has a period (Accepted, #1272; amends
  ADR-192 decision 3, ADR-074 and ADR-188)
- ADR-203 Low stock counts only items that are selling, with a Not selling lately list and suggested minimums (Accepted, #1289;
  amends ADR-077 and ADR-165): low needs a completed sale at that branch within `low_stock_selling_days` (0 to 365, default 30,
  0 off) in `LowStockRule.sellingSql`; out is unchanged; Not selling lately with Hide (until it sells again) and Retire; suggested
  minimums of about a week of sales net of returns, at least 1, never over a level the owner typed (`set_by_owner`, V183,
  backfilled from `updated_by` and the audit log so imported levels get suggestions)
- ADR-207 EgoSMS is a second SMS provider, chosen by configuration (Accepted, #1357; extends ADR-036): `BMS_SMS_PROVIDER`
  switches between two sets of credentials; a refusal is a clean failure with our own code; a report address per provider
- ADR-208 Staging sends real SMS for named businesses only (Accepted, #1359; amends ADR-036 and ADR-207): `BMS_SMS_MODE=named` with
  business ids; every other business stays in the sink; the audience (own numbers or customers) is a variable without a default
- ADR-209 The AI request follows the endpoint, failures are announced, and a rejected summary is made again (Accepted, #1363;
  amends ADR-037 and ADR-193): the base URL's host picks the request shape, a schema per kind of answer, room to think,
  `cut_short`, one operator notice a day per reason; a native Messages adapter is the larger option noted there
- ADR-210 One notice of what the AI assistant sends (Accepted, #1364; amends ADR-037 and ADR-176): one text per set of modules,
  a new edition accepted while the assistant stays on, everyday words in questions, answers that name their branches
- ADR-211 An answer our check refuses names its rule, is asked for once more, and is measured on real answers (Accepted, #1371;
  amends ADR-037, ADR-193, ADR-195 and ADR-209): the causes found on real answers, `refused_by`, one second try inside the caps,
  editions so a refused summary is made again once after a fix, and the tokens each use costs
- ADR-212 Our code writes every sentence, and the assistant only chooses among true ones (Accepted, #1375; amends ADR-193, ADR-195,
  ADR-199 and ADR-211): `ExplainMenu` for lending's Explain this, no AI for the weekly note, leakage and the profit's Explain
  this, refusals counted by request, a remake a cap refuses is left for two hours
- ADR-215 The lending morning brief is at most three things to do today, ranked and written by our code (Accepted, #1377; amends
  ADR-037, ADR-193, ADR-199, ADR-209 and ADR-211): `MorningBrief` over `MorningFigures`, live, no AI after two trials of twenty
  made-up businesses, on Home and Insights; the platform's own staff left out of notes about loan officers
- ADR-216 A phone's list has one row on top, filters in a sheet, and a header that slides away (Accepted, #1395; amends ADR-159
  for these lists): `ListHeader`, My stock first, the other lists one by one
- ADR-218 Loan pages are headed by the borrower, and a late loan can be called (Accepted, #1405; amends ADR-030, extends
  ADR-064): `member_name` on the loan, what the borrower owes before a decision, `phone` on the arrears table only with
  `lending.members.contact`, `PhoneRows` for wide tables on a phone
- ADR-219 A lender has tabs of its own, and its loans open on the ones to collect (Accepted, #1404; amends ADR-159): Home, Loans,
  Members, Savings and More; `order=collect` with its own cursor; totals and members' positions under `lending.loans.read`
- ADR-220 Ask your business: a model looks up the records and chooses sentences our code wrote (Accepted, #1393; amends ADR-037 and
  ADR-209, replaces ADR-176 for lending on the screen): 18 read-only lookups as the signed-in person, no word of the model shown
  (free wording was measured and let false sentences through), codes for every name, an allowance of its own in `ai_questions`, one
  named business, marked as made up, until the product owner approves the notice
- ADR-221 A form saves over the record it opened on; a person's roles need the version they were read with
- ADR-224 No file names a client, and CI checks it from a list kept outside git (Accepted, #1479): `client-name-guard`, the secret
  `CLIENT_NAME_PATTERNS`, a log with file and line only, four applied migrations as the only exceptions
- ADR-225 The staging Pi restarts itself when its site does not answer, and another server tells the owner (Accepted, #1483; builds on
  ADR-018 and ADR-058): `deploy/pi-watchdog/`, installed by hand, the recipient in a settings file on that server
- ADR-226 One saved Maven repository for the tests and the image build, and longer retries (Accepted, #1499; amends ADR-040 for the
  api build's Maven files): saved by shard 1 only, read by all shards and `deploy.yml`, never required
- ADR-227 Every signed in page stands in one frame (Accepted, #1505; amends ADR-086 and ADR-216): one title, one left edge, one shop
  picker, one help button on a laptop, one lit row of the menu
- ADR-229 One main button, always at the bottom of the screen (Accepted, #1506; amends ADR-169 decision 3): one blue button in
  `ActionBar` on a phone and a laptop, the amount on it when it records money, no round +
- ADR-230 The days of a page are one button beside its title (Accepted, #1507; amends ADR-134, 168, 169 and 198): `PeriodButton` in the
  page's head, or `PageDays` in a list further down; the bar of Today, Week, Month and Custom is gone and the design guard refuses it.
- ADR-231 How money is paid is asked in one way (Accepted, #1507): `HowPaid`, "How is it paid?" and the ways in one row, as Sell has it,
  wherever money comes in or goes out; never a select or a list of radios of ways to pay (the design guard refuses it).
- ADR-241 Only a unit that is really rare for an item is asked about (Accepted, #1610; amends ADR-093): from 10 lines, with at most 1 in the
  unit entered; on Buy stock and Sell a quantity is compared with the lines in its own unit (`units` of the entry norms)
- ADR-232 A payment is taken where the customer is (Accepted, #1510; amends ADR-033 and ADR-228): Record payment on Customers who owe,
  Collect credit, the customer in Credit sales and the account opens one page, `/staff/retail/credit-sales/pay/$customerId`; the server's own
  rule says which sales it pays, and without customer accounts the person taps the sale.
- ADR-228 amendment (2026-12-27, #1614): a person who saved their own order of levels opens All sales, the cash lists, the Expenses
  report and Past purchases on those levels, on every day, never on the day view; Day by day chosen is kept (`opensOnLevels`,
  `opensWide` in `remembered.ts`, `hasOwnChain`, `hasOwnOrder`).
- ADR-262 One whole stock list on the phone answers every stock list offline (Accepted, #1391; amends ADR-116 and 261): read by the app itself, in a
  record of its own, put right by every newer stock answer; what it does not hold is said in one line.
- ADR-259 The business chooses how its dated reports open (Accepted, #1861; amends ADR-228 and 236; amended by #1873): no setting any
  more; one button with words in the same place on every dated report, By shop (By year with one shop) on the days and By day on the
  steps, never both at once, one tap each way, its accessible name starting with its words, the last tap kept per report on the phone
  (`useOpensOnSteps`, `keepSteps` in `reports-open.ts`, `DaysOrSteps` in `shop-rail.tsx`; Credit sales keeps Show); its words name the
  step the tap really opens on, never an order a phone saved; on the steps All sales, Credit sales, Past
  purchases, Past usage and the Cash book stand at their first level over every day; the seven cash lists too (#1868),
  their steps added up by `GET /retail/reports/cash/steps` and their records read only at the last step (`cash-steps.tsx`).
- ADR-236 The app opens on today, and one page closes the day (Accepted, #1511; amends ADR-132, 076 and 168): Home first for everyone,
  with what was sold today, four quick buttons and what needs somebody; the Cash book opens on today; Close the day
  (`/staff/retail/close-day`, `closeSteps`) says what is left to do and saves nothing itself.
- ADR-253 A waiting entry can be put right or discarded until its first try (Accepted, #1741 and #1803; amends ADR-067 decision 13 (e)): `neverSent` in
  `frontend/src/offline/outbox.ts` decides, whatever is not certain counts as sent; the engine's `claim` and the store's `settle` are one step each, so an entry
  is sent or taken off, never both; one being changed (`fixing`) stays, unsent,
  until `addItem` puts the changed one in its place with the first one's time (`changedEntry`); `addItem` also refuses what names a discarded record; a sale and what others use stay; two copies of one sale at the same moment are both answered with it.
- ADR-254 The owner opens a price list to everyone who sells (Accepted, #1808; amends ADR-033 and ADR-243): a switch on the list, not a permission; off for
  every list of before, on for a new Wholesale; a list that is not open is in no answer to a seller; a sale made offline before it was closed is recorded and marked.
- ADR-256 A customer's loan request is not an application (Accepted, #1823): its own table and module, one open request per number, no look at the
  members on the public route, the same answer for every number, and staff turn it into a normal application or refuse it.
- ADR-258 A count is saved once, and leaves the sheet whoever is looking (Accepted, #1828; builds on ADR-154 and ADR-158): the device notes which numbers each
  save took (`count-saves.ts`); a save without an answer is discarded on the server, or judged by `since`, before its numbers go again.
- ADR-255 Retail and wholesale are counted by line, by the price list that gave the price (Accepted, #1817; builds on ADR-033 and ADR-243): a price changed by hand
  stays with its list, an item with no price in the list is Retail; the rows add up to the total of the page they are on.
- ADR-252 A help video never covers the app it shows, and the recorder refuses one that is not right (Accepted, #1773; amends ADR-183
  decisions 4, 5 and 7): the app in a phone on #05090c, the caption in a band above it, one calm blue ring (#00aeef) exact on its control,
  no red, no dimming; opening (the article's title) and closing (`outcome`); no silence over 3 s; a ring off its control, an error not
  `meant` or a page loading over 1.5 s makes no video; the server's reports answered by `practice.mjs`.
- ADR-251 A form and a save without an answer outlive the closed tab (Accepted, #1734; amends ADR-067 and ADR-088): each tab writes what its money
  forms hold to `localStorage` for that person and shop (`frontend/src/app/tab-work.ts`), one browser lock for each tab that lives, the next start takes over;
  a save without an answer goes again within 6 days by the server's clock only; sign-out clears drafts and asks about such a save in its one dialog.
- ADR-250 An import rehearsal counts file cache as free and leaves room for the live stack (Accepted, #1600; amends ADR-129 decision 5):
  `rh_require_room` in `deploy/restore-drill.sh` asks its need and 128 MB more (`RH_LIVE_MB`); all its containers are the kernel's first choice.
- ADR-249 An entry of the phone is recorded once, however late it is sent again (Accepted, #1740; amends ADR-067): its key and the record it
  became are kept for good; after 7 days the record answers as it is now, by the key, the person, the
  route and what was sent; another entry under the same key is refused.
- ADR-248 The frontend check runs its parts side by side (Accepted, #1678; as ADR-006 amended does for the backend): six parts by Vitest's
  `--shard`, the required check only collects; `test_ci_parts.py` fails on a part nobody waits for, a changed frontend command or a test file in no suite.
- ADR-247 A person can see buying prices without profit (Accepted, #1652; amends ADR-055 and ADR-020 decision 10): `retail.cost.read`, the
  role `retail_costs` per shop, read only; the places that show a cost to it are listed, everything else keeps `retail.profit.read`.
- ADR-246 A package with no price of its own in a price list follows the price of the single unit (Accepted, #1621; amends ADR-033 and 243): that
  price times its size, half up, never above the package's own retail price; a price typed for the package wins; a strict list sells it; a package
  counts as the units it holds for a price from a quantity.
- ADR-245 A weekly check says when a frontend package has a high notice (Accepted, #1629): `package-notices.yml`, `npm audit` on the lock
  file every Monday, one issue labelled `security-notice`; the update is made by a person (`PROCESS.md` section 7.1).
- ADR-244 What is new is one small file per change, shipped with the app (Accepted, #1623): `frontend/src/whats-new/entries/*.json`, written in
  the pull request that makes the change; one line on Home, last of all notices, gone once opened or closed; the page What is new in More; who
  sees it as for a tour step and a menu row; 60 days.
- ADR-243 Wholesale prices are set where stock comes in, and the list Wholesale is there by default (Accepted, #1613; amends ADR-033, 067
  and 153): one save for the item, its stock and its prices; the list is made on first use and never beside another; typed prices keep their
  list or hold Save; a wrong price is put right the same day; an old offline entry never puts a price back; the phone keeps the lists.
  Amended by #1628 and #1625: the item's own page sets them too, and a price too low is said while it is typed, by the server's rule. By
  #1624: a price stopped before it starts gives the earlier one its open end back. By #1787: a price in a list is held to the cost, and staff may not sell below it.
- ADR-242 All sales lists every item once for the days chosen (Accepted, #1616): All items, the second choice of Group by, one row
  per item from `group_by=item` with the quantity, amount and profit; the big amount is the Paid by total of the day view; in the address
  only (`by=items`), never kept, so the opening view of ADR-228 as amended stands; no item filter there; a Salesperson filter for the
  whole page, ignored by whoever may not use it; the item level's export has the quantity and counts each sale once in its Total.
- ADR-178 Replies on WhatsApp: an inbound relay route and finding the business from the sender's number (#1148; the
  numbers 175 and 177 went to #1147 and #1150, 179 to #1151)

- ADR-012 Credit scoring model beyond the rules-based default
- ADR-013 USSD aggregator (the SMS half is settled by ADR-036)
- ADR-022 The cash book: expenses, banking and advances, likely partly core (ADR-020)
- ADR-113 Shop words (written as Proposed, plan only, #683; not settled until the owner accepts it): one list of keys, one
  label function, a `tenant_words` table of the changes only and a Words page; plan in `docs/specs/shop-words-plan.md`
- ADR-114 Custom Home cards (written as Proposed, plan only, #684; not settled until the owner accepts it): stable card keys,
  a `home_layouts` table per person with one business default, and Arrange home with buttons; plan in
  `docs/specs/home-cards-plan.md`

## Team

| Name | GitHub | Role |
|---|---|---|
| Hillary Arinda | @arindahills | Dev lead; required reviewer for production releases |
| Dennis Kaweesi | @Lovepankie | Developer |
| Solomon Ariho | @arihosolomon | Developer |

# ADR-163: A demo business for prospects, restricted, quiet and reset every night

## Status

Accepted (issue #1106, owner ask of 14 Dec 2026; the issue's Decisions section is the owner's and is not re-decided here). Builds
on ADR-003 (tenant isolation), ADR-090 (the removal and purge of a closed business, whose guard bypass this reuses), ADR-096 (Ask
BMS), ADR-162 (the help videos' fabricated Demo Shop) and ADR-020 decision 9 (the retail import). Migration `V168`; requirements
FR-DEMO-01 to FR-DEMO-06 (SDD chapter 3 section 3.38); runbook `docs/runbooks/demo-tenant.md`.

## Context

A client who markets the app wanted to "send someone to see the app" and shared their own shop's sign-in link, which shows only a
login and would expose their real data if it did more. The owner asked for a demo business that any client can share: a made-up
shop a visitor signs in to at once, can use freely, and that goes back to the same state every night. It must never reach a
client's data, never message a real person, and never let one visitor lock the others out.

## Decision

1. **A separate demo business, flagged in the database.** `tenants.is_demo` (V168) marks the one fabricated business. Only
   `bms_owner` sets it, from `deploy/sql/create-demo-tenant.sql` on the host; the application role holds only `SELECT` on
   `tenants`, so no request can make a business a demo. The script creates it through `platform_create_tenant`, as the platform
   API does, and refuses a slug that belongs to any business not already flagged. On staging it is `demo`, at
   `demo-bms-staging.rincoltech.com`, a host like every other tenant's (the ops session makes the DNS record and the route).
2. **The help videos' Demo Shop, loaded through the retail import.** The `reset-demo` command (module `retail.demo`) writes the
   facts of `frontend/src/api/retail-mock-demo-shop.ts` (Demo Shop and Demo Store, twelve made-up items, two suppliers, three
   customers with `+2567000000NN` phones) as a normalised retail export dated back from today: everything bought 30 days ago, two
   weeks of sales up to yesterday with two on credit, one damaged item, a few expenses. It loads it through `RetailExports`, the
   code path of `import-retail`, so history, stock, the opening journals and the balances checksum are the tested ones of a real
   shop. Then it adds three cartons with their own prices, a wholesale price list, the store's role (holds stock, does not sell)
   and every retail tool. `DemoShopTest` fails when the Java facts and the video seed disagree.
3. **One shared login with the role `demo_shop`.** The demo login (`demo@example.com` unless `BMS_DEMO_LOGIN_EMAIL` says
   otherwise, a reserved example domain) is made by every reset with the password of `BMS_DEMO_LOGIN_PASSWORD`, read from the
   host environment and never from the repository, at least 12 characters, checked and hashed outside any transaction (ADR-059).
   Its role holds the tenant administrator's retail permissions less `retail.branch_role.manage` and `retail.advisor.configure`,
   and the core permissions that only read: no staff, settings, branches, payment set-up, wording, imports, data export or
   billing. It is not the Owner. The role is never listed by `GET /roles` and is refused to anyone who tries to give it
   (`unknown_role`); only the seed gives it. On top of the role, `DemoGuard` (core.identity) refuses on the demo business, with
   403 `demo_restricted`, every route of those permissions and every write under the users, settings, plan, billing, closure and
   payment set-up routes, the password forgot and reset, two-step enrolment and recovery codes (one visitor turning two-step on
   would lock every other out) and sign out everywhere (it would sign every other visitor out). Reads stay open.
4. **Reset every night, guarded twice.** The host's timer `bms-demo-reset.timer` runs `reset-demo --tenant demo` at 02:00
   Africa/Kampala, after the 01:15 backup. The command refuses production, an unset password, and any business whose profile is
   not `is_demo`. In the database, `app_demo_reset_wipe()` (SECURITY DEFINER, bound to the business by the transaction, never by
   an argument) raises for any business not flagged, deletes every row of the demo business except its tenants row and the
   platform's own records (modules, subscription and billing, referrals, the platform audit), in passes read from the catalogue
   as V102's purge does, then puts back a new retail business's settings row, head office and chart. The append-only and
   history guards let the wipe through by V102's `bms_erasing`, which V168 extends with one more case: a transaction marked
   `bms.demo_resetting` for a business flagged `is_demo`. The same day always gives the same shop: a reset twice in a row leaves
   the same rows in every table, the same stock and the same journals (`DemoTenantIT`).
5. **Quiet: nothing is sent.** `JdbcOutbox` queues no row for the demo business (email, SMS, push and Telegram alike), so no
   number or address a visitor types is ever written to. The SMS test message needs settings, which the demo refuses.
6. **Clearly a demo.** `GET /branding` carries `demo_business` and, on the demo business only and once the host has set the
   password, `demo` with the shared email and password. The staff bar shows one neutral line, "Demo shop. Anything you do is
   cleared every night.", with the info icon and the offline banner's tint, never red and never a stripe (ui-rules 1). The sign-in
   page shows the demo login with Use the demo login, which fills both fields.
7. **Safety.** Rate limits stay as for every business. Ask BMS stays off unless `BMS_HELP_ASK_TENANTS` names the demo business,
   and when on it has its own daily cap, `BMS_HELP_ASK_DEMO_DAILY_QUESTIONS`, 20 by default and never above the business cap.
   A demo session's token is refused on any other business's host (401), as every session is.

## Consequences

**Better:**

- A client can share one link that shows the real app on made-up data, and the help videos and the demo show the same shop.
- The reset reuses two tested paths, V102's purge and the retail import, rather than a second way to write a shop.
- Two independent guards (the command's profile check and the database function) keep the wipe to the demo business.

**Worse:**

- The demo login's password is public by design: anyone can read it on the sign-in page. It protects nothing but the demo.
- The reset runs in three steps (wipe, import by file, finish); a failure part way leaves the demo half seeded until the next
  reset, which starts again from the wipe.
- Imported sales are history with no journal, as in a real import, so credit sold in the demo's past shows no receivable in the
  books; what a visitor sells today posts as normal.

**Watch for:**

- A visitor's wrong passwords count toward the shared login's lockout like any account's; if visitors lock it often, the
  operator runs `reset-demo` by hand (the reset makes the login again) or a later issue relaxes the lockout for the demo.
- Files a visitor uploads (receipt photos, a logo is refused) lose their rows at the reset but stay in object storage under the
  demo business's prefix. The orphan sweep fails closed and skips a business whose objects are mostly unreferenced, so it may
  not take them; if they grow, a later issue clears that prefix at the reset.
- A new route that changes settings or staff outside the listed paths needs its permission in `DemoGuard.DENIED_PERMISSIONS`
  or its path in `DENIED_WRITES`; the demo role's permissions already keep it out while the role lacks the permission.
- A new tenant table needs nothing: the wipe reads the catalogue. A new platform table with `tenant_id` that the demo must keep
  is added to the wipe's keep list in a later migration.

# 4. Non-Functional Requirements

**Status:** Draft · **Owner:** Hillary

## 4.1 How to read this chapter

Each requirement has an ID `NFR-<AREA>-NN`, a measurable target and how it is verified.
Areas: SEC security, ISO tenant isolation, PERF performance, CAP capacity, AVL
availability, BAK backup and recovery, OFF offline tolerance, DP data protection, OBS
observability, MNT maintainability, ACC accessibility and localisation.

Sizing assumption for targets: one production virtual machine of the class described in
chapter 9 (2 to 4 vCPU, 4 to 8 GB RAM), 1 to 20 tenants, the largest with up to 20
branches, 100 staff users, 50,000 members and 100,000 loans over its lifetime, and up to
50 concurrent staff users across all tenants.

## 4.2 Security (SEC)

| ID | Requirement | Verification |
|---|---|---|
| NFR-SEC-01 | All traffic is TLS 1.2 or later; HTTP redirects to HTTPS; HSTS one year. | Configuration test against staging on each deploy. |
| NFR-SEC-02 | Passwords and PINs are hashed with argon2id; one-time codes and refresh tokens are stored hashed only. | Unit test inspects stored values. |
| NFR-SEC-03 | The API and worker refuse to start if their database role owns application tables, is a superuser or has `BYPASSRLS`. | Startup test with a misconfigured role. |
| NFR-SEC-04 | Every route declares a permission or is explicitly public. | Route enumeration test (FR-IAM-03). |
| NFR-SEC-05 | No secret is committed to the repository. | Secret scanning in CI; `.env.example` holds placeholders only. |
| NFR-SEC-06 | Dependencies are scanned for known vulnerabilities on every pull request and weekly; a critical finding fails the build. | CI job. |
| NFR-SEC-07 | Money-moving endpoints require an idempotency key and are maker-checker where chapter 8 section 8.4 says so. | Endpoint tests. |
| NFR-SEC-08 | Application logs contain no NIN, phone number, password, PIN, token or member request body. | Redaction filter unit test (`LogRedactionTest`, through the ECS encoder of the `server` profile; built in issue #426, ADR-059); log sample review before each production release. |

## 4.3 Tenant isolation (ISO)

| ID | Requirement | Verification |
|---|---|---|
| NFR-ISO-01 | Every tenant-owned table has RLS enabled and forced with the standard policy. | Catalogue test: every table with a `tenant_id` column has both flags and the policy (chapter 15). |
| NFR-ISO-02 | For every tenant-owned table, a session bound to tenant A can neither read, insert, update nor delete tenant B's rows. | Generated isolation test per table against real PostgreSQL 16 in CI. |
| NFR-ISO-03 | A session with no tenant bound gets an error on any tenant-owned table. | Isolation test. |
| NFR-ISO-04 | Every list endpoint on a branch-owned resource returns no row outside the principal's branch scope. | Per-endpoint test with two branches. |
| NFR-ISO-05 | Object storage access for one tenant's documents is only possible through a signed URL issued after a permission check. | Test: a guessed key without a signature is refused by the bucket. |
| NFR-ISO-06 | Cache and rate-limit keys for tenant-scoped data include the tenant id (in process; there is no Redis, ADR-008). | Unit test on the key builder. |

## 4.4 Performance (PERF)

Measured at the API, on staging sized like production, with the capacity dataset in
NFR-CAP-01 loaded, at 50 concurrent users.

| ID | Requirement | Verification |
|---|---|---|
| NFR-PERF-01 | Read endpoints (detail, list page of 50): p95 under 300 ms, p99 under 800 ms. | Load test before each production release that touches queries. |
| NFR-PERF-02 | Money-moving endpoints (repayment, deposit, disbursement execution): p95 under 800 ms. | Load test. |
| NFR-PERF-03 | Member search (FR-MEM-11) over 50,000 members: p95 under 1 second. | Load test. |
| NFR-PERF-04 | Synchronous reports return in under 5 seconds or are run in the worker (FR-RPT-04). Portfolio and PAR reports over 100,000 loans complete in the worker in under 60 seconds. | Report timing test on the capacity dataset. |
| NFR-PERF-05 | The nightly job (FR-ARR-01) for 100,000 active loans across all tenants completes in under 30 minutes. | Timed run on staging. |
| NFR-PERF-06 | The member area's initial JavaScript is under 250 KB compressed; first contentful paint under 3 seconds on a simulated slow 3G connection with a mid-range Android device profile. | CI bundle size check; Lighthouse run on staging. |
| NFR-PERF-07 | The pilot spreadsheet import of 5,000 rows parses and classifies in under 60 seconds. | Import timing test on a generated fixture. |

## 4.5 Capacity (CAP)

| ID | Requirement | Verification |
|---|---|---|
| NFR-CAP-01 | A generated capacity dataset (fabricated) exists: 3 tenants, 20 branches, 50,000 members, 100,000 loans with schedules and repayments, 30,000 savings accounts. | Generator script output checked into CI artifacts, never into the repository. |
| NFR-CAP-02 | Database size growth is monitored; the host alerts at 70 percent disk use. | Monitoring rule (chapter 9). |

## 4.6 Availability (AVL)

| ID | Requirement | Verification |
|---|---|---|
| NFR-AVL-01 | Production availability of at least 99.5 percent per calendar month, excluding announced maintenance. | Uptime monitor on `/healthz` and a tenant sign-in page every minute. |
| NFR-AVL-02 | Planned maintenance is announced to tenant admins 48 hours ahead and scheduled outside 07:00 to 21:00 East Africa Time. | Runbook. |
| NFR-AVL-03 | A deploy causes at most 30 seconds of unavailability, and a failed health check rolls back automatically to the previous version (ADR-006; chapter 10). | Deploy log review. |
| NFR-AVL-04 | Loss of the SMS aggregator or payment gateway degrades only the dependent feature: messages queue and retry, payment intents fail cleanly, everything else works. | Fault injection test with the provider adapter returning errors. |

## 4.7 Backup and recovery (BAK)

| ID | Requirement | Verification |
|---|---|---|
| NFR-BAK-01 | **RPO 24 hours**: a full logical backup (`pg_dump`, custom format) of the production database runs nightly. | Backup job log; alert if no successful backup in 26 hours. |
| NFR-BAK-02 | Backups are encrypted before leaving the host and stored in object storage (Cloudflare R2), separate from the production host. | Restore drill decrypts from R2. |
| NFR-BAK-03 | Backups are retained 30 days; the first backup of each month is retained 12 months. | Bucket lifecycle rule. |
| NFR-BAK-04 | **RTO 2 hours**: production can be restored onto a fresh host from the latest backup, and be serving, within 2 hours of the decision to restore. | Restore drill on a fresh VM at least quarterly, timed, recorded in `docs/meetings/<date>/` (`docs/runbooks/restore-from-backup.md` section 6); the weekly drill records its own time (ADR-058). |
| NFR-BAK-05 | Generated documents in object storage are not re-creatable in general and are covered by the bucket's own durability; the database holds each document's checksum for integrity checks. | Monthly sample check of checksums. |
| NFR-BAK-06 | Point-in-time recovery (continuous WAL archiving) is `Later`, triggered by a tenant whose licence or contract requires an RPO under 24 hours. | Recorded here as a known limit. |

## 4.8 Offline tolerance of the PWA (OFF)

Connectivity in the field is intermittent. The rule is: **reads degrade gracefully,
drafts survive, money never moves offline.** The one exception is a retail cash, mobile money or bank sale, whose
money the shop has already taken: it is queued on the device and sent once when back online (ADR-067).

| ID | Requirement | Verification |
|---|---|---|
| NFR-OFF-01 | The app shell (HTML, JavaScript, CSS, icons, fonts) is cached by the service worker, so the app opens with no network. Since issue #1053 (ADR-150) the worker's install precaches only the small shell (index.html, the entry scripts with what they import at once and their CSS, the icons, the worker's own scripts and `offline-files.json`); every other script and style of the staff screens, the fonts and the help pictures are listed in `offline-files.json` and kept in a cache of the build's own: an update saves them during its install and never takes over while one it needs is missing (the build already there keeps serving), a first install saves them in the background, and every start with the network fills what is missing, the cleared shell included; the current and the previous build are kept. Every page navigation is answered by the worker and never throws: the precached shell, else the network (6 seconds), else the worker's own plain "No internet" page, which reads the profile, the catalogue time and the sales waiting from IndexedDB and says what is saved on the phone. A reload, the manifest's `start_url` (`/staff?start=main`) and any deep route open the app on the saved profile (ADR-146) with the offline banner, never the browser's own offline page. Once installed, the app asks for persistent storage (`navigator.storage.persist`). | `layout/offline-cold-start.sw.test.ts` (real Chromium, the production build served as `frontend/Caddyfile` serves it, the real generated service worker; then the server stopped and the context offline): after one online visit and More saying ready, a reload, `/staff?start=main`, `/staff/retail/sales` and `/staff/retail/sale` each open the app within 15 seconds; a help picture dropped during the install still installs the shell and opens the app offline; the cache storage cleared with the worker still registered shows the worker's own page naming the saved profile, and one start with the network saves the app again so More says yes and Sell opens offline; a deploy to a second build cut off mid-install leaves the build already saved in charge and Sell opens offline, while a deploy with the network on saves the new build before it takes over; a page discarded in the background and reopened offline at `/staff?start=main`, `/staff` and `/` opens the app; a new version held through hidden and shown with a link that never answers never reloads; an update cut off by the data going off still leaves the app opening; with no service worker and a link that never answers, a reload, the main address and a screen never opened each end within 30 seconds on the app or the plain line, never Loading. `scripts/check-help-precache.mjs` after every build, `stale-app.test.ts`, `connectivity.test.ts`. |
| NFR-OFF-02 | Member area: the last successfully fetched loans, schedules, savings and investment views are cached in IndexedDB and shown offline with a visible "last updated" time and an offline banner. | Test with network disabled after one sync (FR-MSS-06). |
| NFR-OFF-03 | Staff area: member registration and loan application forms autosave drafts locally every few seconds; a draft survives closing the app and is submitted when the user presses submit while online. Each draft carries a client-generated idempotency key so a retried submission cannot create duplicates. | Test: fill form, go offline, reload, go online, submit twice, one record. |
| NFR-OFF-04 | Repayments, disbursements, deposits, withdrawals, approvals and any other money-moving or approving action are refused offline, with a clear message. They are never queued for later sending. The exceptions are a retail cash, mobile money or bank sale (ADR-067, NFR-OFF-07) and the retail daily entries of NFR-OFF-10 (an expense, savings, banking, a withdrawal into the till, a delivery, a stock move, usage or damage) and a new item added on Sell or Buy stock (NFR-OFF-13, ADR-151); a credit sale, an edit of a saved entry, an approval and every lending action stay refused. | Test with the network disabled. |
| NFR-OFF-05 | Cached member data is cleared on sign-out and when the session's refresh token expires. Staff data other than own drafts is not cached for offline use, apart from the retail sale catalogue and the outbox of ADR-067 (sales and the daily forms of its decision 13) and the retail figures kept for reading of ADR-116 (NFR-OFF-09), which are kept per business and per person: the catalogue and the kept figures are cleared on sign-out, and sign-out with sales waiting asks first and keeps them for the same person on that device. | Test inspects IndexedDB after sign-out; `sync-status.dom.test.tsx` (the sign-out warning and the store after it). |
| NFR-OFF-06 | A new frontend version activates on the next navigation after download, and never while a form has unsaved input. A running app learns of a new build from the API's `Bms-Build` and checks for it when shown again, back online and every 15 minutes; with no unsaved work it activates at once, and an app older than `BMS_MIN_CLIENT_BUILD` is made to update (ADR-088). | `auto-update.test.ts`, `auto-update.dom.test.tsx`, `ClientBuildFilterTest`, `OperationsIT`; manual test script per release. |
| NFR-OFF-07 | Retail sales offline (ADR-067): with no network, Record a sale searches the items cached for the person's selling branches (with a "prices as of" time), saves a cash, mobile money or bank sale to an outbox on the device with a `client_sale_id`, an `Idempotency-Key` and the time it happened, and shows a provisional receipt. When online the outbox sends one sale at a time, oldest first, with backoff, stops and asks to sign in when the session has expired, and never records a sale twice: the server answers a second send with the same client sale id as a replay, after the key has expired too. A sale the server refuses stays on the device with the reason until a manager has it sent again or discards it (audited). On a weak connection (issue #769) a cash, mobile money or bank sale sent online that gets no answer within 8 seconds, or is lost on the network, goes to the outbox at once under the same `Idempotency-Key`, recorded offline with the time it was taken, and shows the provisional receipt; the late answer and the outbox's send are the same sale (the server looks for the client sale id before the key, and the key's hash leaves the delivery fields out). With no items of the branch on the phone, Sell offline says so plainly. Since issue #844 (ADR-067 decision 14) the sale sent online is written to the outbox at save, before its request goes, marked in flight from the form: the outbox never sends it and does not count it as waiting while the form waits; a 2xx or a refusal takes it off the phone, and an app killed during the wait leaves it on the phone, counted as waiting at once on the next start and sent once. | `RetailOfflineSalesIT`; `outbox.test.ts`, `sync-engine.test.ts`, `catalogue.test.ts`, `offline-sale.dom.test.tsx`. |
| NFR-OFF-08 | Every staff screen of a person who may sell, or who records a daily entry of NFR-OFF-10, shows whether the app is online (a green dot), offline (grey) or sending (amber), with the number of sales and entries waiting to sync; tapping it opens a sheet of the queued and failed sales and entries with Sync now, and the entries sent in the last day. Online is the browser's online state confirmed by a health ping; two pings in a row with no answer within 3 seconds count as offline (issue #769). Since issue #1032 (ADR-146) a plain read through the API client counts beside the ping, kept as its own count: two reads in a row that get no answer, past their own deadline (NFR-OFF-11) or rejected at once, also say offline (a slow write or a file read never counts), the ping keeping its own "two in a row" within one check rather than sharing that count; an answer from our own server (it carries `Bms-Build`) on either channel says online again at once and clears both counts, while a captive portal's page or a gateway error does not. Offline support starting only once a profile is known believes a request that already missed its deadline at once, rather than asking its own ping to say so again from zero (ADR-146 decision 5). | `sync-status.dom.test.tsx`, `connectivity.test.ts`. |
| NFR-OFF-09 | Retail reading offline (ADR-116): for a person who may sell or record one of the daily forms kept on the phone (ADR-067 decision 13), the last loaded figures of the Home and Retail summaries, the sales of the last 30 days (older credit sales still owing too, apart from a chosen period that starts more than 30 days ago, which is not kept at all, ADR-133), stock, the customers and what they owe, past usage and damage, the open orders count and the reports already made are kept in IndexedDB per business and per person, only as the server answered them, never lending or anything of sign-in, under a size cap, thrown away when the person's rights or branches change, and cleared on sign-out (also for a person who no longer sells). Offline those screens show them read only, and one banner under the bar says "You are offline. You can still sell; your sales will send when you are back online. Figures are from today at 14:05." (the time of the figures on screen) with no second offline notice on the page. Home says that Sell works offline. Since issue #976 (ADR-133) Daily profit, Sales analysis and Cash summary are kept too, each for the period and shop it was loaded with, and these three and All sales carry their own line at the top, "Saved at 28 Nov 2026 14:05, you are offline. You can read this but not change anything.", never show a saved copy as live (online, "Getting the latest figures." until the server answers), offer no change under it or on a sale opened from it (which carries the same line), and say plainly when nothing is saved for that period and shop, promising a copy only where one will be kept (a person whose phone keeps one, a period inside the 30 days, a sale recent or still owing); online, a sale still showing its saved copy offers no change until the server answers. | `offline-reading.dom.test.tsx` (each screen opened offline from the kept copy), `offline-reports.dom.test.tsx` and `saved-report.test.ts` (the four reports, issue #976), `layout/saved-report.layout.test.ts` (the line at 360, 390 and 412px), `read-cache.test.ts` (another business on the same phone, the cap, the 30 days, sign-out), `offline-context.dom.test.tsx`, `top-bar.dom.test.tsx`, `home-cards.dom.test.tsx`. |
| NFR-OFF-10 | Retail daily entries offline (issue #812, ADR-067 decisions 12 and 13): with no network, or when the network drops with no answer, an expense, savings (the till's and the sales staff routes), banking, a withdrawal, a delivery (Buy stock), a stock move and usage or damage are kept on the phone in the same outbox as the sales, with their form's `Idempotency-Key` and the time they were made, and the form shows Saved on this phone with the entry's state in plain words (waiting, sending, sent, sent and waiting for an administrator, or not recorded with the server's reason). Once online they are sent one at a time in the order everything was made, each recorded once; the server dates one made offline the day it was made, judged as an offline sale is, and the person never chooses that day, except on an expense or savings, whose earlier day chosen in the form travels with it and is judged when it is sent (issue #1041, FR-RET-108, ADR-137 decision 8). A refused entry does not hold up the rest; its maker fixes it in its form, sends it again or discards it. Editing a saved entry and approving stay online only, and say so. A toast says when an entry is kept and when it is sent. An entry waits for its answer as long as a sale does (8 seconds), then is kept on the phone under the same key; the time to save is measured on a phone with the CPU four times slower: about 1 second on DevTools 3G and about 2.5 seconds on Slow 3G. A queued entry says when the phone was last online (`online_as_of`); one made more than 2 minutes before that is refused (`offline_clock_behind`), and one made more than 7 days before it reaches the server (the offline sale's limit) is kept on its own day only for the owner, who holds the backdate permission, and refused for anyone else (`offline_entry_too_old`), to be fixed on the phone as an entry of today; so is a cash book entry that lands on a day whose till was closed, its cash banked (`offline_day_closed`: "That day's till is closed. Ask the owner to enter it."). Every entry kept offline is audited as dated by the phone (`retail.entry.recorded_offline`), and an online save whose answer was lost goes again under its key with when it was made (the key covers the request without its offline block). Since issue #844 (ADR-067 decision 14) an entry saved online is on the phone from the moment of save, as a sale is (NFR-OFF-07): nothing waits after a normal online save, nothing stays after a refusal, and an app killed during the wait sends it once on the next start. | `RetailOfflineEntriesIT`, `RetailOfflineEntriesClockIT`; `entries.test.ts`, `offline-forms.dom.test.tsx`, `layout/offline-forms.layout.test.ts` (412px, 48px targets, the time to save on 3G). |
| NFR-OFF-11 | A request that hangs is treated the same as one that fails at once (issue #1032, ADR-146): every request the app makes through the typed API client carries a deadline, 6 seconds for a read and for the session refresh at start-up, 30 seconds for a file read and for a sale or any other write being sent (a file upload keeps its own 120 second timeout); the real request is abandoned, never aborted, so a late answer can still be the one that counts (ADR-067 decision 14), and past its deadline the request reads exactly as a dropped connection, so NFR-OFF-07 and NFR-OFF-09 already take over. Start-up never waits more than 6 seconds on the network: with no saved session and nothing saved it shows the sign-in page; with a saved session it opens the saved profile and the offline banner; the Loading screen itself turns patient but finite past 8 seconds, saying "No internet. Opening what is saved on this phone." while it finishes. Since issue #1053 (ADR-150 decision 7) every lazily loaded screen file has its own 15 second deadline, after which the screen says "No internet, and this screen is not saved on this phone yet. It opens when the internet is back.", the main address no longer waits on a read React Query paused offline, and `/app-config.json` has a 4 second deadline with a copy kept on the device, so the start ends with or without a service worker. | `layout/offline-start.layout.test.ts` (real browser, the app's own route tree: the real `StaffLayout`, Sell and All sales screens): after one online visit, every request rejecting at once and, separately, every request left unanswered with `navigator.onLine` true both reach Sell and All sales with its kept figures within 10 seconds, the second with the offline banner inside the same budget, and record a cash sale into the outbox (FR-RET-104); a refresh that answers while the rest hangs opens through the 8 second backstop within 10 seconds; a black hole with nothing saved reaches sign-in within 10 seconds. `connectivity.test.ts`, `deadline.test.ts`, `session.test.ts`, `route.dom.test.tsx`. |
| NFR-OFF-12 | Whether the app itself is ready to open with no network is shown in plain words (issue #1053, ADR-150): More, in the You card, says "Ready for offline: yes, saved today at 14:05." once the precached shell and every script and style its build lists are on the phone and the worker has marked that build saved, and "Ready for offline: no." with what to do otherwise (online: the app is saving itself now; offline: open it once with the internet on). It reads the same caches a cold start would, so it says no after a deploy until the new build is saved, and after the phone cleared the caches. | `ready.test.ts`; `layout/offline-cold-start.sw.test.ts` waits for the yes on More before turning the network off and reads it again offline. |
| NFR-OFF-13 | A record made on the phone with no network that later entries name (issue #1055, ADR-151; first a new item, FR-RET-111) has a temporary id made by the phone. It is kept in the same outbox and shown at once in the phone's lists and pickers; the entries that use it carry the temporary id, unchanged on the phone, and are sent after it in the order everything was made. The server makes the record once under its temporary id (the same id sent again answers the record already made) and resolves the temporary id in every route that names it before anything else, keys and fingerprints included, so each entry is recorded once under its own Idempotency-Key; an entry naming an id the server does not know, online or offline, is refused (`new_item_not_recorded`) and nothing is kept under its key. An entry waiting for such a record says which one, and never holds up an entry that does not use it; a refused record is fixed on the phone under the same temporary id, and its entries then go after it. Anything that cannot be done safely offline says so on the screen before the person starts, never after typing. | `RetailOfflineNewItemsIT`; `offline/new-items.test.ts` (the order, the waiting, a refused item, the fix, a lost answer), `offline/offline-new-item.dom.test.tsx`, `layout/offline-new-item.layout.test.ts` (real browser: add, sell and buy offline, reconnect, everything once, the item first). |

## 4.9 Data protection (DP)

The platform processes personal data on behalf of each tenant. Under the Uganda Data
Protection and Privacy Act, 2019 and the Data Protection and Privacy Regulations, 2021,
the tenant is the data controller for its members' data and the platform operator is a
data processor. These requirements are the technical side of that relationship; the
contractual side (a processing agreement per tenant) is commercial and lives outside this
repository.

| ID | Requirement | Verification |
|---|---|---|
| NFR-DP-01 | Purpose limitation and minimisation: only the fields in chapter 6 are collected; no field for special personal data (health, religion, political opinion) exists. | Schema review at each migration touching member tables. |
| NFR-DP-02 | Access control and least privilege per chapter 8; NIN and phone masked in lists, logs and audit. | Chapter 8 tests. |
| NFR-DP-03 | A tenant admin can produce, for one member, a complete export of the member's personal data held by the tenant (subject access request) within the statutory response period. | Member data export function tested (P2). |
| NFR-DP-04 | Correction: staff can correct a member's personal data; every correction is audited with before and after values. | FR-AUD-01 test. |
| NFR-DP-05 | Security breach handling: the platform operator can identify affected tenants and members from audit and access logs, and notify the tenant without undue delay so the tenant can notify the Personal Data Protection Office and affected members. | Incident runbook `docs/runbooks/security-incident.md` (ADR-058). |
| NFR-DP-06 | Retention: personal and financial records are retained for the period required by law and the tenant's licence conditions, then deleted or anonymised on the tenant's instruction. The exact periods are an open question (`docs/specs/lending-mvp-scope.md`); until settled, nothing is deleted automatically. | Recorded open item. |
| NFR-DP-07 | Cross-border processing: the production host and backups may be located outside Uganda. Before the pilot tenant goes live, the dev lead confirms that the hosting location meets the Act's conditions for processing or storing personal data outside Uganda, and records the outcome in an ADR. | Go-live checklist item. |
| NFR-DP-08 | The platform operator is registered with the Personal Data Protection Office as required, and each tenant is reminded of its own registration duty during onboarding. | Onboarding runbook item. |

## 4.10 Observability (OBS)

| ID | Requirement | Verification |
|---|---|---|
| NFR-OBS-01 | Structured JSON logs with `request_id`, `tenant_id`, `user_id` (never PII), route, status and duration for every request. | Log format test. |
| NFR-OBS-02 | The `request_id` is returned in a response header and in every error body, and is stored on audit rows. | Test. |
| NFR-OBS-03 | Unhandled errors are reported to an error tracker with PII scrubbed. | Staging smoke test. |
| NFR-OBS-04 | Alerts: health check failing 3 minutes, backup missing 26 hours, disk over 70 percent, worker queue older than 15 minutes, subledger reconciliation difference (FR-GL-10), nightly job failure. | Alert rules in chapter 9. |

## 4.11 Maintainability (MNT)

| ID | Requirement | Verification |
|---|---|---|
| NFR-MNT-01 | Module boundaries hold (ADR-002). | Module boundary test in CI. |
| NFR-MNT-02 | Line coverage of the lending calculation code (schedules, allocation, DPD, penalties, payoff, interest) is at least 95 percent; overall backend at least 80 percent. | CI coverage gate. |
| NFR-MNT-03 | Every behaviour change updates the relevant chapter in the same pull request (ADR-005). | Pull request template check and review. |
| NFR-MNT-04 | Migrations are expand and contract (chapter 6 section 6.9). | Review; the previous release's test suite runs against the new schema in CI. |

## 4.12 Accessibility and localisation (ACC)

| ID | Requirement | Verification |
|---|---|---|
| NFR-ACC-01 | Staff and member areas meet WCAG 2.1 AA for contrast, keyboard use and labels. | Automated accessibility checks in CI; manual review per release. |
| NFR-ACC-02 | English is the interface language in the MVP; all strings go through a translation layer so Luganda and Swahili can be added. SMS templates are per locale. | Lint rule forbids literal user-facing strings outside the translation files. |
| NFR-ACC-03 | Amounts are shown with the currency's exponent and thousands separators (for example `UGX 1,200,000`); dates as `16 Apr 2026` in the UI and ISO in exports. Since issue #1021 (FR-UXN-15), an amount a person types groups the same way as it is typed, not only once displayed back. | Formatting unit tests; FR-UXN-15's own tests for the typed side. |
| NFR-ACC-04 | The member area works on screens 360 px wide and up. | Playwright viewport test. |

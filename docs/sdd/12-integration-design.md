# 12. Integration Design

**Status:** Draft · **Owner:** Hillary

## 12.1 Principles

- **Adapters behind interfaces.** Each external service sits behind one interface in the
  core (`notifications`, `payments`, `documents`). Business code never calls a provider
  directly. Swapping a provider is a new adapter plus configuration.
- **Undecided providers stay undecided in code.** Where the provider is pending an ADR,
  the MVP ships the interface, a fake adapter for development and tests, and the first
  real adapter once the ADR is accepted.
- **Nothing external inside the money transaction.** Calls to providers happen in the
  worker or before the transaction starts, never while a database transaction holds row
  locks. Outcomes come back as new transactions.
- **Every inbound call is authenticated and idempotent.** Callbacks are verified, then
  confirmed by querying the provider, then booked once.
- **Timeouts everywhere.** Connect timeout 5 seconds, read timeout 15 seconds, then retry
  with backoff in the worker. A circuit breaker opens after 5 consecutive failures for 60
  seconds, so a provider outage does not pile up workers.

## 12.2 Integration summary

| Integration | Direction | Decision | Adapter interface |
|---|---|---|---|
| SMS | Outbound (built, #212), plus delivery report callbacks (built, #215) | ADR-036: Africa's Talking first, as a channel of the notification outbox; ADR-207: EgoSMS as a second provider, chosen by `BMS_SMS_PROVIDER` | `SmsProvider` |
| USSD | Inbound session callbacks | Pending ADR-013, later phase | `UssdProvider` |
| Payment gateway (mobile money, cards) | Outbound collection requests, inbound callbacks, status queries, settlement reports | ADR-035 (proposed): Pesapal v3 | `PaymentGateway` |
| Object storage | Outbound | Cloudflare R2 over the S3 API (product plan) | `ObjectStorage` |
| Transactional email | Outbound | Resend: its SMTP relay (`smtp.resend.com`, implicit TLS on 465) by default, or its HTTP API (ADR-117). Required in production: the API refuses to start there without a sender (ADR-059). Failures are short codes on the outbox row (ADR-187); on staging only `BMS_MAIL_ALLOWLIST` gets mail | `OutboxChannel` (`SmtpEmailChannel`, `ResendEmailChannel`), `EmailRefusals` |
| WhatsApp (the evening close report) | Outbound, through our business line's own sender polling the relay | ADR-170: a `whatsapp` outbox channel with no platform sender; the relay hands rows out and records results (section 12.6a) | `/api/v1/channels/whatsapp` (relay token) |
| Cloudflare API (a business's DNS record and tunnel route) | Outbound, after Activate | ADR-131: staging only, off without the four settings (section 12.8) | `CloudflareAddress` (onboarding, internal) |

## 12.3 SMS aggregator

### 12.3.1 Interface

```
SmsProvider
  send(to_e164, body, sender_id?, client_ref) -> {provider, status, message_id?, segments?, cost_raw?, failure_reason?}
        status: ACCEPTED | SUNK | REJECTED; throws Transient (certainly not sent) or Ambiguous (may have been sent)
  parse_delivery_report(http_request) -> [{provider_message_id, status, error_code?}]      (#215)
  verify_delivery_report(http_request) -> bool                                             (#215)
```

Built in issue #212: `send` only. Adapters are `AfricasTalkingSmsProvider` (a form POST with the key in the `apiKey` header, the
JSON answer read per recipient, a 15 second total time per message, a clean failure for a connection that could not be made
or a 401, 403, 429 or 503 answer, or no balance, and an ambiguous one for anything after the request was written: a timeout,
a broken connection, an SSL error while reading, an HTTP 500, 502 or 504 or an internal or gateway error code in the answer;
a 409 Do Not Disturb is a final rejection), `SinkSmsProvider` (no client, no URL, no
credential; the only provider allowed outside production), `AllowlistSmsProvider` (the real provider for listed numbers, the
sink for the rest) and `RecordingSmsProvider` (the fake). The configuration picks the provider from `BMS_SMS_MODE`
(`SmsConfiguration`) and the startup guard (`SmsSettings.resolve`) refuses every combination that could text a real phone from
outside production. The one exception is the mode `named` on staging (issue #1359, ADR-208): `SmsProviderRef.forTenant` is the only way
to the provider, and it gives the real one (behind the allow-list unless `BMS_SMS_NAMED_AUDIENCE` is `customers`) for the businesses in `BMS_SMS_LIVE_TENANTS`
and the sink for every other one, on every path; before each real message the database confirms that this configuration is the
one recorded and that the row was queued after it began.

`EgoSmsProvider` (issue #1357, ADR-207) is the second provider: one JSON POST with the account, the key and the message in the
body, the number without its plus. It shares the time cap and the clean or ambiguous split with the first through `SmsHttp`. The
answer is HTTP 200 for a refusal too: `Status` `OK` is accepted (the cost stored as `UGX <amount>`, no segments); `Failed` is
always a clean failure, with `provider_auth_failed`, `provider_insufficient_balance` or `provider_refused` in place of the
provider's free text; a 3xx or 4xx is a clean failure too (`provider_endpoint_error`), except a 408; anything else is
ambiguous. `BMS_SMS_PROVIDER` chooses between the two, and both sets of credentials may
be present.

`client_ref` is the `notifications.id`, so a retried send that the provider already
accepted can be recognised.

### 12.3.2 Flow

1. A business transaction writes a `notifications` row (`queued`) and an outbox row.
2. The worker renders nothing new (the body was rendered at queue time), checks the
   sending window, calls `send`, stores `provider_message_id` and `segments`, sets
   `sent`.
3. Failure: retry at 1, 5 and 30 minutes, then `failed` (FR-NTF-05).
4. Delivery report callback on `<callback host>/api/v1/channels/sms/{provider}/delivery-reports/{token}`:
   verify, look up by `provider_message_id`, update status to `delivered` or
   `undelivered`. Unknown ids are counted and ignored. Built in #215 for Africa's Talking
   (`SmsDeliveryReportController`, `AfricasTalkingSmsProvider.readDeliveryReport`, migration `V130`): the path token
   `BMS_SMS_CALLBACK_TOKEN` in constant time, a rate limit (past it only the first throttled requests of a minute are
   counted, issue #808), a body of unknown length refused with 411 before it is read (#808), only the id, status and failure reason read (never the
   number); `Success` is delivered, `Failed` and `Rejected` undelivered, `Sent`, `Submitted` and `Buffered` interim (no
   move). The platform-only definer function `sms_delivery_report_apply` moves a `sent` row once and never back, and every
   outcome is counted per Kampala day in `sms_report_counters`. A report that arrives before the sender has recorded the
   message id finds no row and is counted `unknown_id`; the row stays `sent` (accepted: nothing money-related reads it).
   EgoSMS reports (#1357, ADR-207) are JSON at the same address with `egosms` as the provider, read by
   `EgoSmsProvider.readDeliveryReport`: only `Success` is known (`delivered`), any other word is counted `unknown_status_egosms`.
   The address picks the reader and the row's provider, so reports still land after a switch.

### 12.3.3 What ADR-036 settles and what stays pending ADR-013

ADR-036 settles the SMS half: the provider (Africa's Talking first), the tenant link on the outbox row, the
delivery log, modes that make a real send on staging impossible, sending windows, opt-out, the delivery report
endpoint with a path token, and cost recording (spec `docs/specs/client-extras.md` section 4). Still pending ADR-013:
the USSD code model (per tenant or shared) and USSD sessions. Commercial questions (whether SMS cost is passed on)
stay outside this repository. The flow of section 12.3.2 changes in one way: the body is rendered at send time inside
a short tenant transaction, because tenant template overrides and the opt-out need the tenant. The channel returns `Sent`,
`Deferred(until)` or `Unknown` (a read timeout after the request was written) instead of only throwing; retries follow the outbox
(attempts at once, after 1 and after 5 minutes) and the 30 minute step of FR-NTF-05 is dropped for SMS. As built (issue #212) the
channel also answers `Refused(reason)` for a message it will never send (see the amendment in ADR-036), writes the delivery log
row `queued` before the network call so a crash is never resent, and has its own sender job. As built (issue #218) the
same transaction also reads the tenant's own settings (its switch, sender id, window, caps and balance switch), the tenant's
wording for the event, and the opt-out rows of the member and of the number, and passes the sender id to
`SmsProvider.send` only while the operator still approves it for the tenant; the test message of the wording screen is a
separate path that can reach only the sink or the allow-list (ADR-036 second amendment).

## 12.4 Payment gateway and mobile money

### 12.4.1 Interface (amended by ADR-035)

Pesapal v3 collections are hosted orders, so `initiate_collection` becomes `create_order` and returns a redirect URL;
`verify_callback` and `parse_callback` become `read_notification`, which extracts identifiers only, because the
notification carries no signature. The listing below is the original shape; `docs/specs/client-extras.md` section 3.3 is
the current one.

```
PaymentGateway
  initiate_collection(intent_id, amount_minor, currency, payer_phone_e164, description)
      -> {provider_reference, status: pending | failed, failure_reason?}
  query_status(provider_reference) -> {status: pending | succeeded | failed, amount_minor, currency, paid_at?, fee_minor?}
  verify_callback(http_request) -> bool
  parse_callback(http_request) -> {provider_reference, reported_status, raw}
  fetch_settlement(date) -> [{provider_reference, amount_minor, fee_minor, settled_at}]
```

### 12.4.2 Collection flow

```
member/staff -> API: POST /payments/intents (Idempotency-Key)
API: create intent (created) -> commit
worker: initiate_collection -> intent pending (provider_reference stored)
payer approves on phone
gateway -> <callback host>/api/v1/payments/callbacks/{provider}
API (no tenant yet): verify_callback -> parse -> app_resolve_payment_intent(provider, ref)
    unknown ref -> unmatched_gateway_callbacks (platform queue), 200 OK
    known ref   -> bind tenant -> store payment_callbacks row
                -> query_status(ref)  (never trust the callback body alone)
                -> succeeded and amounts match -> book via the purpose's handler
                   (repayment, deposit, investment funding) in one transaction,
                   idempotent on (provider, provider_reference)
                -> mismatch -> outcome status_mismatch, alert, no booking
worker: every 2 minutes, query_status for intents pending over 2 minutes; expire after 30
```

Booking a gateway receipt posts to the account the payment method `gateway` is mapped to
(normally `gateway_clearing`). For a loan repayment (slice #216) that is `LoanServicing.recordRepayment`
with method `gateway`, the same code as a cashier's repayment; for a savings deposit (slice #219) it is
`SavingsServicing.deposit` with method `gateway`, the same code as a cashier's deposit. A completed payment the
handler refuses (a closed loan, a frozen or closed savings account, an unmapped method) is posted debit the account
`gateway` is mapped to at the branch (`gateway_clearing` by its system key only when the method is unmapped) credit
`unallocated_receipts` in the same transaction, the intent ends `booked_unallocated`, and the amount
waits in `unallocated_receipts` for a cashier (FR-PAY-04); the money is never left unbooked. The daily settlement job (FR-PAY-05) matches settled amounts and fees: fees
post as gateway charges (FR-PAY-06), and the net settlement moves from
`gateway_clearing` to `bank` when the tenant records the bank credit.

Money that arrives without a usable intent (for example a member paying the tenant's
merchant number directly, reported in the settlement file) becomes an unallocated
receipt (FR-PAY-04).

As built in slice #224. A cashier puts a receipt on a loan or a savings account, or records that it went back,
through a maker-checker request (`unallocated_allocation`, `unallocated_refund`); on approval the allocation books
through the same purpose handler as a payment that booked at once (so the repayment or deposit has the
allocation, receipt number, journal and text of a cashier's, and is idempotent on the order tracking id) and the
receipt's own entry is reversed to clear the liability, once. A payment the provider later reports reversed
raises one `gateway_payment_reversal` request per order, made by the tenant's system user (or by the person who asked again after a hand-over, who then cannot decide it); approving it reverses
the repayment or deposit through the same code as a staff reversal (which still refuses a gateway transaction by
hand), or clears the receipt if the money is still in the queue, and ends the order `reversed`. Nothing in the
ledger moves until a person decides. Each night (03:10 Kampala) and on request a reconciliation lists, per business and without changing anything, what differs between this system, the
provider's statement the operator uploaded as CSV, and the receipts people keyed by hand (FR-PAY-18); the upload posts the provider's fee of each cleanly matched line
once to the gateway charges account (FR-PAY-06, FR-PAY-19). Statement lines that match no order are reported, not booked: the lender's own merchant account can
receive money for things that never went through this system. A booked payment is kept under review for 7 days when the provider names a
mobile money wallet, and for 120 days (daily for 14 days, then weekly) otherwise.

### 12.4.3 Direct mobile money without a gateway

Cash-desk receipts by mobile money (a member sends money to the tenant's own wallet and
the cashier records it) need no integration: the cashier records a repayment with
payment method `mtn_momo` or `airtel_money` and the wallet's transaction reference. This
is the MVP path and works before any gateway is chosen.

### 12.4.4 What ADR-035 settles

The gateway is Pesapal v3. The merchant relationship is the lender's own account: each tenant enters and tests its own Pesapal credentials (stored sealed with the application data key, each
account with its own IPN id and path token, slice #233), money owed to a tenant is collected only into that tenant's account and never into the platform's (a licensing
rule, ADR-035 amendment of 2026-10-18; KTA's confirmation is pending before the first live repayment); the platform's own merchant account is used only for
subscription payments. Notifications are untrusted hints, confirmed by an authenticated status query. The public
reference documents no signature, no settlement report endpoint and no payout endpoint, so reconciliation re-queries
intents and uses an uploaded merchant statement for fees, and payouts are out of scope. The fee model stays a
commercial decision outside this repository; refunds are a manual back-office step for now. Detail: spec
`docs/specs/client-extras.md` section 3. The sandbox spike (issue #211, 2026-10-13) added to the adapter's contract: business errors
arrive as http 200 with a body status of 500; an unpaid order reads status code 0 with `payment_details_not_found` (pending, not failed);
a repeated merchant reference returns the original order; there is no lookup by merchant reference; RegisterIPN is throttled to about
one call in five seconds; the token lives 3600 seconds in the sandbox. Observed and documented facts are separated in spec section 3.12.

### 12.4.5 Language model provider (ADR-037)

```
LlmClient
  complete(request{model, messages, max_tokens, response_format}) -> {text, input_tokens, output_tokens, finish_reason}
```

One OpenAI-compatible chat adapter reads `BMS_AI_BASE_URL`, `BMS_AI_MODEL` and `BMS_AI_API_KEY`, so another compatible
provider is configuration (the first is DeepSeek, `https://api.deepseek.com`, its cheapest chat model). Built in #220 as
`core.ai`: the adapter posts `<base>/chat/completions` with a bearer key, `temperature` 0, a `max_tokens` on every request and
`response_format` `json_object` on request. With a base URL on Anthropic's host (`api.anthropic.com`) it sends no `temperature`
and only a strict `json_schema`, which each caller's request carries, and 2,000 output tokens are added to each limit for the
model's thinking (`BMS_AI_THINKING_TOKENS`; the host decides, never the model name; ADR-209). An answer that stopped at the token
limit is a failure, `cut_short`; `bad_request` and `auth_error` hold nothing against the caps, and three of these in a row
for one purpose queue one Telegram notice a day to the operators (`ai.provider_alert`). Three requests in a row of one purpose that our own check refuses, second try included, queue one too, a day and purpose
(`ai.refused_alert`, ADR-211). The total budget is 30 seconds at most, a 429 or a 5xx is retried up to three
attempts (pauses 0.5 s and 1 s, or a `Retry-After` of up to 10 s), a read timeout, another 4xx and a redirect are not;
five failures in a row open the process-wide breaker for 60 seconds and one probe closes it; a provider error body is
never read into an exception, a log line or the call log. Callers use `AiGateway`, never the port: it checks the tenant
switch, the platform allow-list, an input screen (six or more digits, an email address, a phone number in any spacing, a
national ID shape: refused with no call) and the daily token and cost caps of the tenant and of the platform before any
network call, and answers with the text or a fallback and a closed reason; it refuses to run inside a transaction. A call that
fails after its request was sent keeps its reservation against the day, and the breaker settles every call with a permit of
its generation, so a late result cannot close it or free the probe slot. `BMS_AI_PROVIDER` is `off` by default; a provider with a
missing URL, key or model, a key with whitespace, or a non-https URL is off with a warning; the recording stub is refused
outside the dev and test profiles. Only the advisor module calls it, and only with the typed fact list and aliases (spec
section 5.4). Built in #223 (the call itself arrives with #226): the advisor builds the request from `PortfolioFacts`
through an alias-only structure (grouped figures, so no run of six digits reaches the input screen). The model writes no
text (spec 5.13, ADR-037 as amended): it returns a JSON object that chooses facts by key, a topic, an action code from the
reviewed catalogue (`advisor/catalogue.json`) and a priority, and nothing else. `StructuredValidator` refuses the whole answer
for an extra field, a string that is not exactly an enum value or a given fact key, a hidden or out-of-scope key, a key of the
wrong topic, an action of another topic or malformed JSON, and the person then sees the deterministic facts-only brief. Every
sentence that is shown is rendered by our code from reviewed templates, the facts (figure, name, movement from the sign, period,
better or worse from the polarity) and the catalogue's action text, and the older `NumericValidator` re-derives every number of
the rendering as a second line. The daily brief (#226) and the questions (#230) use this same path. An offline evaluation harness
runs a golden set of recorded answers, with every attack of four review rounds as a fixture, through the same chain.

Consistent names (issue #1207 slice 1, ADR-186, FR-AIA-12) is a second caller of `AiGateway.complete`, purpose `naming`, from
`retail.catalogue`. It asks only when the free checks (`NamingRules`, the same rules as the PWA's) found nothing: for a new
category or item 800 ms after the typing stops (an item from its second word), and in Tidy my names on the owner's tap, one
batch of 25 names a call, one answered batch a tap and at most 20 batch calls a day for a business (purpose `naming_tidy`;
`AiGateway.complete` with a daily limit counts the purpose's reserved calls of the last 24 hours under the reservation's
advisory lock, in the reservation's transaction, and refuses over it with `purpose_daily_limit`). The
request is two messages: a fixed system message per kind (a new category, a new item, a batch of categories, a batch of items),
first and never changed per call so a provider's prompt cache serves it, then the names last (the kind of business, the
business's category and unit names, up to 30 item names, the typed name); never a price, a quantity or a person. The model
answers one JSON object; `NamingService` keeps only safe names of at most 60 characters that keep the typed name's numbers,
units and categories the business has, and merges into its own categories, and drops anything else silently (the screen keeps
the free checks). A checked answer is kept per business by the SHA-256 of what was sent in `retail_naming_answers` for 30 days
and checked again when read, so the same question costs one call. Staging runs Claude Haiku through the OpenAI-compatible
endpoint; the adapter sends no explicit cache breakpoint, so caching is the provider's own prefix cache (ADR-186 decision 5).

Loans to watch (issue #1154, ADR-193, FR-INS-11) is a third caller of `AiGateway.complete`, purpose `loan_watch`, from
`lending.watch`: once a week per business with the assistant on (the job `lending.loan-watch-weekly-note`), at most two calls a
day counted with the reservation. The request is the fixed system message first, then the week's top three findings as numbered
sentences our code wrote, with officers, loans, members, products and branches as codes (Officer A, Loan L1, Member M1, Product A,
Branch 1) and amounts in their grouped form, so no name, phone, ID or loan number and no run of six digits is sent. The model
writes the text, one line per finding; `WatchWriter` keeps the answer only when every line names a finding it was given, once,
holds only that finding's numbers and codes and none of the blaming words, and drops the whole answer otherwise. A refusal that
sent nothing stores nothing; a paid failure, a cap or a refused answer stores the week with no lines.

Where money is leaking and Explain this (issue #1152, ADR-195, FR-AIA-14) are the next two callers of `AiGateway.complete`, from
`retail.leakage`: purpose `leakage` (the top three findings, at most 12 calls a business a day) and purpose `profit_explain` (a
period's profit sentences, at most 20), each counted with its reservation. Both send the same two messages: a fixed system
message, first and never changed per call, so the provider's prefix cache serves it, then the numbered sentences our code wrote
(shops and sellers as codes such as `Shop 1` and `Seller A`, totals, dates, item and category names as the business typed them; never the name
of a person we hold, a seller or a customer, or a phone; a name typed into an item or category name is sent as typed). The model answers `{"lines": [{"finding" or "fact": n, "text": ""}]}`; a line is shown only when every
number in it is in its own sentence (a code's digits do not count), every shop or seller code in it is exactly a code of its own
sentence (a swapped code, or a near code such as `seller a` or `Shop1`, fails; the word "sellers" is not a code), its numbers
keep their sentence's order, it carries the same directions as its sentence in the same order (a loss, up, down) with no
`not`, `no` or `never` before one, and it holds no minus sign on a figure, no dash and
no word of blame,
else the fixed sentence shows. The codes are mapped back to the real names in one pass, so a real name is never read again. A
checked answer is kept in the instance's memory per business by the SHA-256 of what was sent (at most 500; for the leakage
lines, the coded lines only, mapped back on every request), so the same figures cost one call, and a request that misses while
the same hash is being asked waits for that call; nothing is stored in the database.

## 12.5 Object storage (Cloudflare R2)

```
ObjectStorage
  put(key, bytes, content_type) -> {etag}
  signed_get_url(key, ttl_seconds=300, download_filename?) -> url
  delete(key)
  list(prefix) -> stream of {key, last_modified}   (read page by page; the orphan sweeps only)
  open(key) -> stream                               (read as consumed; the quarantined import files)
```

- Buckets: one for documents, one for backups, per environment (names in chapter 9).
  Both private; no public access.
- Keys: `tenants/<tenant_id>/<doc_type>/<yyyy>/<mm>/<document_id>.<ext>` for documents;
  backups under `backups/<environment>/<yyyy>/<mm>/<dd>/`.
- Quarantine (issue #128, ADR-027 decision 2): the files of customer data onboarding are stored
  under `tenants/<tenant_id>/quarantine/imports/<run_id>/<batch_id>.bin`, already encrypted by
  `core.imports` with the run's data key, through `QuarantineStorage`, which refuses any key
  outside the bound business's prefix. No `documents` row names them, no signed URL serves them,
  and the orphan sweep below never lists them: `core.imports` deletes them itself and sweeps the
  ones no batch names (chapter 9 section 9.9). The purge of a removed business deletes its
  quarantine prefix with its documents.
- Access: scoped API token per bucket and environment. The API issues signed URLs only
  after a permission check (FR-DOC-03).
- Upload of user files goes through the API (size and type checks, chapter 8 section
  8.8), not direct browser to bucket, in the MVP.
- Orphan sweep (issue #39). An upload stores its object before its row commits, so a process
  that dies in between, or a failed delete after a rollback, leaves an object with no
  `documents` row. The db-scheduler task `core.documents.orphan-sweep` runs daily at 04:10
  Kampala time: for each active business it lists `tenants/<tenant_id>/upload/` and removes
  each object that storage wrote more than 24 hours ago and that no `documents.object_key`
  names, checked in a short transaction per batch of 500 keys, and again just before each
  delete batch. Only `DocumentService.store` writes under `upload/`, with its row in the same
  transaction (`UploadKeysTest`), so `documents.object_key` is the only reference.
  - **Fails closed.** Before anything of a business is deleted, the check proves it reads that
    business's rows: its transaction is bound to that business (`app.tenant_id`), a business
    with old objects shows at least one upload row, and its orphans are not more than
    `BMS_DOCUMENTS_ORPHAN_SWEEP_MAX_SHARE` (0.5) of its objects (from 20 objects up). Otherwise
    the business is skipped, counted (`bms.documents.orphans.skipped`) and logged; nothing is
    deleted. After a check, raise the share for one run if the orphans are real.
  - **Bounded.** At most 1000 objects of one business and 10000 in all per run; the rest wait
    for the next night. Deletes go as `DeleteObjects` requests of 500 keys with a 1 second
    pause between them.
  - **Counts, not names.** Logs carry per business listed, old, orphans, removed and failed,
    never a key. Each removal writes an audit row `core.document.orphan_removed` (actor
    `system`, with the key) and a count on `bms.documents.orphans.removed`; refused deletes
    count on `bms.documents.orphans.failed` and fail the run, so the scheduler records it; a
    failed audit write is counted and the sweep goes on.
  - No transaction is open while storage is listed or an object deleted. The run is leased by
    db-scheduler (a picked row with a heartbeat; a dead execution is run again by another
    instance) and every step repeats safely. Generated objects (receipts, reports) are out of
    its scope, and so are suspended and closed businesses (only active ones are listed).
  - The age compares the object store's last-modified time with the application clock; skew
    between the two is small against 24 hours.
  - `BMS_DOCUMENTS_ORPHAN_SWEEP_DRY_RUN` is `true` by default: the sweep logs the counts it
    would remove until the operator has read a summary and sets it `false`, and sets it `true`
    again after a database restore (`docs/runbooks/restore-from-backup.md` section 4), since a
    restore to an earlier point would make later uploads look like orphans.
    `BMS_DOCUMENTS_ORPHAN_SWEEP_ENABLED=false` removes the task.

## 12.6 Transactional email

```
EmailProvider
  send(to, subject, text_body, html_body?, client_ref) -> {provider_message_id}
```

Used for staff invitations, password resets and report-ready notices. SPF, DKIM and
DMARC for the sending domain are set up with the mail provider (chapter 9).

As built (ADR-024, ADR-054): the outbox's SMTP sender sends every email as `multipart/alternative`,
the template's plain text first and an HTML part built from the same template and values
(`EmailLayout`): table-based and inline-styled, at most 600 px wide, no external stylesheet, script
or font, images by absolute URL with alt text, width and height (the Rincol Tech logo from the
platform host, or a business's logo from its public logo route on its own staff emails), one button
for the main link with the raw link below it, and a footer with the sender line, the reason the
reader got the email and the optional `BMS_SUPPORT_CONTACT`. Every value is HTML-escaped and only
the link parameters become anchors.

## 12.6a WhatsApp relay (ADR-170, issue #1144)

The platform holds no WhatsApp Business API account (receipts open WhatsApp on the seller's own phone, ADR-061). The evening
close report is queued as `whatsapp` outbox rows, which no platform channel sends, so they wait as pending. Our business line's
sender, a small service we run outside the platform, delivers them:

```
every minute:
  GET  /api/v1/channels/whatsapp/pending?max=10      X-Relay-Token: <BMS_WHATSAPP_RELAY_TOKEN>
       -> [{id, to, text, files: [{name, content_type, path}], attempt}]   (each row held 10 minutes)
  for each row: GET <host><path> for each file (signed, valid a day), send text + picture (+ PDF) to `to`
  POST /api/v1/channels/whatsapp/{id}/result          {"outcome": "sent"} | {"outcome": "failed", "error": "not_on_whatsapp"}
```

The claim and the result use the outbox's own functions, so leases, the attempt limit, the 36 hour expiry and the operator's
failure list behave as for SMS and email. A row not reported within its lease is handed out again; the sender must therefore
treat a row id it has already sent as sent. The steps for operators are in `docs/runbooks/evening-report.md`.

## 12.7 Configuration

Each adapter reads its settings from environment variables documented in `.env.example`
(chapter 9 owns the file). Naming pattern: `SMS_PROVIDER`, `SMS_*`; `PAYMENT_GATEWAY`,
`PAYMENT_*`; `R2_*`; `EMAIL_PROVIDER`, `EMAIL_*`. Setting a provider key to `fake` selects
the recording fake adapter, which is the default in local and test environments and is
refused in production. The staff `Notifier` port has no provider key yet: its recording adapter is a bean of the dev and test
profiles only, and every other profile gets `LogOnlyNotifier`, which keeps no message, so no one-time link is held in server
memory (issue #324, ADR-085). The SMS adapter adds `BMS_SMS_MODE` (`off`, `sink`, `allowlist`, `named`, `live`; section 4.4 of the
client extras spec) and the AI adapter `BMS_AI_*`; the complete list is in chapter 9 section 9.8.

Object storage (#12): `OBJECT_STORAGE` is `r2` (default) or `fake`, and `fake` refuses to start
outside the dev and test profiles. `r2` needs `R2_ENDPOINT`, `R2_DOCUMENTS_ACCESS_KEY_ID`,
`R2_DOCUMENTS_SECRET_ACCESS_KEY` and `R2_DOCUMENTS_BUCKET`, a token scoped to the documents bucket
only (never the backup token), and startup fails if any is empty. The fake keeps objects in
memory and serves its own signed URLs at `/api/v1/storage/fake` (HMAC over key and expiry), so
expiry and tampering behave as with R2 without a local bucket. Given `bms.storage.fake-dir`, it keeps each object's bytes
in a file there instead: the big file test of customer data onboarding sets it, so the heap it judges holds no quarantined
file, as R2 holds none in the API's (issue #900, chapter 15 section 15.7).

## 12.8 Cloudflare: the business's address at Activate

Built in issue #963 (from #155, owner decision D278, ADR-131). When `BMS_CLOUDFLARE_API_TOKEN`, `BMS_CLOUDFLARE_ZONE_ID`,
`BMS_CLOUDFLARE_ACCOUNT_ID` and `BMS_CLOUDFLARE_TUNNEL_ID` are all set, the onboarding module makes the business's host (the
slug under `BMS_TENANT_HOST_PATTERN`) reachable once Activate has committed, and again when the operator presses "Set up the
address again":

1. `GET zones/{zone}/dns_records?name.exact=<host>` (the exact match pinned, issue #965); a proxied CNAME to `<tunnel id>.cfargotunnel.com` is already there, any other
   record of the name is reported and left alone, and none is created with `POST zones/{zone}/dns_records`
   (`proxied: true`, comment `BMS tenant <slug>, set up at Activate`). A create refused because the record appeared in the
   meantime is read again.
2. `GET accounts/{account}/cfd_tunnel/{tunnel}/configurations`; the host's rule pointing at `BMS_CLOUDFLARE_TUNNEL_SERVICE`
   is already there, a rule of the host pointing elsewhere is reported and left alone, a configuration whose last rule is
   not a catch-all is not written, and otherwise `{hostname, service, originRequest: {}}` goes directly before the catch-all
   and the whole configuration, every other rule as read, is written back with `PUT`. One writer at a time in the process;
   an attempt waits at most 3 seconds for it, then stops with `tunnel_busy`.

The base address `https://api.cloudflare.com/client/v4/` is a constant, so the token never goes anywhere else; redirects are
not followed; each call has an 8 second deadline for the connection and the whole answer, body included (a server that sends
headers and stalls is a timeout); one attempt stops after 20 seconds in all (`too_long`), so Activate answers well inside the
proxy's timeout and the one-time invitation URL is never lost (issue #965); a host that cannot be made from the slug is the
failure `bad_host` with nothing sent; no retry loop, no circuit breaker: the operator's button is the retry. Every outcome, a Cloudflare error or a timeout included, becomes plain words for the operator and one
`platform.tenant.address_setup` audit row; the activation is never undone. Neither the token nor Cloudflare's error text is
logged or audited, and the actuator never serves the settings (only health and info are exposed,
`CloudflareTokenNotServedTest` and `OperationsIT`). Tests: `CloudflareAddressTest` (a fake Cloudflare HTTP server on the
loopback) and `ActivationAddressIT`.

## 12.9 Testing integrations

- Fakes implement each interface and record calls; unit and API tests use them.
- Contract tests per real adapter run against the provider's sandbox in a separate,
  manually triggered CI job (never on every pull request, never against production).
- Callback handling is tested with recorded, fabricated callback bodies, including bad
  signatures, replays, unknown references and amount mismatches (FR-PAY-02, FR-PAY-03).

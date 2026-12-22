# ADR-170: The evening close report goes to the owner's WhatsApp through an outbox relay

## Status

Accepted (issue #1144). Builds on ADR-022 decision 1 (only the importer depends on the cash book), ADR-054 (outbox templates),
ADR-061 (receipts are shared from the seller's own phone: the platform has no WhatsApp sender of its own), ADR-096 (the Ask BMS
provider chain, free tier first, never Claude) and ADR-117 (email attachments named by kind and id). Amends none of them;
ADR-173 amends ADR-096 decision 3 for the AI lines. Migration V170. Expand only.

## Context

An owner who still prefers his old AppSheet app gets, every evening, a long message that his staff type by hand. He wants the
same close in one look on his phone: every shop's sales, how they were paid, profit, expenses, savings, cash expected and
banked, what sold most, what is about to run out, who owes most, who recorded what, and anything cancelled. He reads WhatsApp,
not email. The figures have to be the app's own, the same as the screens show, and whatever the AI adds must not invent a number.

The platform holds no WhatsApp Business API account: receipts open WhatsApp on the seller's own phone (ADR-061). Our business
line already sends messages through a sender we run outside the platform. The cash book is the retail module only the importer
may depend on (ADR-022 decision 1), yet the report needs its savings, cash expected and banked figures.

## Decision

1. **One new module, `retail.evening`.** It builds the report, draws the picture, keeps the owner's settings, queues the
   messages and serves the in-app Evening report page. It depends on `retail.reports`, never on `retail.cashbook`.
2. **The figures come from the screens' own queries, through two ports in `retail.reports`.** `EveningFigures` reads the day
   with the dashboard's sales-by-method, the daily profit, sales analysis by item and by seller, stock health's run-out pace,
   credit control's buyers and the Controls page's cancellations and returns. `ShopDayCash` is declared in `retail.reports` and
   implemented in `retail.cashbook` (`EveningCash`) from the cash book's own day figures (expenses by category, savings net of
   voids, cash expected, expected to bank, banked). The dependency points from the cash book to reports, as it already did, so
   ADR-022 decision 1 holds. When no implementation is present the cash lines are zero.
3. **The picture is drawn on the server with Java2D, not HTML to PDF, and page one fits a phone.** Measured then painted in the
   embedded Open Sans, so the same report always gives the same bytes. Page one, the picture sent to WhatsApp, is 1080 px wide
   and never taller than 1600 px (WhatsApp shrinks a taller picture until it cannot be read): the sales of every shop as the
   one large number, both comparisons, the profit, the AI lines, one line per shop, and the first items about to run out and
   buyers who owe, each list cut to what fits and the rest named as being in the PDF. The PDF is page one and then every
   shop in detail on as many pages of at most 1600 px as it takes. Money is written `UGX 125,000` with tabular figures; a
   change is said in words with an arrow ("6% more than Monday"), never by colour alone; there are no coloured stripes. A
   word wider than a line is broken, never drawn past its card. At most two renders run at once.
4. **"What to look at": at most three AI lines, only behind the AI assistant's settings, from coded figures, each checked.**
   (Ended by ADR-213, issue #1378: our code writes the lines and no AI is asked.)
   ADR-173 decides it: off by default; sent only while the ADR-037 AI assistant is on, acknowledged and under its caps;
   shops, items and buyers are codes; a line passes only with amounts and percentages that were sent and no other name,
   blame or advice. `core.help.FigureNotes` walks the Ask BMS chain (Gemini, then Groq, then DeepSeek; spend reserved in
   `help_ask_spend` before each call), the fixed instructions first and unchanged on every call. When the assistant is off,
   no provider is configured, every provider fails, or every line is dropped, the report goes without the section.
5. **A new outbox channel, `whatsapp`, delivered by a relay that our sender polls.** The report queues one outbox row per number
   (template `retail.evening_report`, text plus two attachment references `retail_evening_png:<date>` and
   `retail_evening_pdf:<date>`, expiry 36 hours, idempotency key naming the business, the day and the number's key, so no
   key carries a number: the first 16 hex digits of HMAC-SHA-256 under `BMS_NUMBER_KEY_SECRET` since issue #1333 (the
   unkeyed SHA-256 before). The keys of rows queued before the change are left: those rows hold the number itself, are
   never queued again for the same day (the day is marked sent) and go with the nightly 30-day purge). No platform
   channel sends `whatsapp`, so the rows wait. Our sender polls `GET /api/v1/channels/whatsapp/pending` with
   `X-Relay-Token`, which claims the rows with the existing `notification_outbox_claim` (leases, attempts and the failure list
   come for free), fetches each file from a signed link valid for a day, sends, and reports `POST /{id}/result`, recorded with
   `notification_outbox_record_result`. The routes sit under `/api/v1/channels/` so no business is resolved from the host;
   they are hidden from OpenAPI; a missing or wrong token is a 404; an error code the relay sends is stored only if it is a
   short lower-case code. The relay reads a row through one new definer function that returns only a pending WhatsApp row.
6. **Off until the operator opens it, then the owner's choice.** `BMS_EVENING_REPORT_TENANTS` names the businesses the report
   is open to. For every other business the page, the picture and the PDF are refused (403 `evening_report_not_open`), /me
   does not list the retail capability `evening_report`, so the app shows no tile, tour or help article, and the settings can
   be read but not switched on. The owner (`core.settings.manage` and `retail.profit.read` over every shop, 403
   `evening_report_owner_only` otherwise) chooses on or off, the time (12:00 to 23:45, default 21:30), up to three WhatsApp
   numbers, which shops, and whether to add the AI lines (off by default). Switching on needs a number (422
   `evening_report_needs_number`). The numbers receive every shop's day, so a changed list needs the step-up of the two-step
   rule (ADR-046: the person's authenticator code, else their password; 422 `password_required` or `totp_required`), checked
   before the transaction and again on the locked row (422 `proof_required`), and every administrator is emailed who changed
   them and when, never the numbers. The change is audited with counts, never the numbers.
7. **A day is made once, stored, then queued.** A job every five minutes goes over the open businesses. When the time has come
   and today is not yet sent, it builds the report, asks for the lines and draws the picture and the PDF, all outside any
   transaction; stores the day with both files in `retail_evening_reports` in one transaction; then, in a second, queues the
   rows, sets `queued_at` and marks the day sent. A failed queue is retried from the stored day, so the provider is never asked
   twice and nothing is drawn twice; the relay's downloads read the stored files, only the one asked for. A send more than
   30 minutes after the owner's time (the application was not running) says so on the caption's first line; days on which
   nothing was sent at all are audited as `retail.evening_report.missed`. Every read and write of the two tables also filters
   on the bound tenant, a second guard behind row level security.
8. **The page is a report only, and live.** Evening report (`/staff/retail/evening-report`, under Money): a day picker, the
   figures read live as every other screen reads them, and the picture and the PDF to share. When a copy was sent, a small
   switch "As sent at 21:30" shows that copy instead, with its AI lines. It needs `retail.profit.read` over every shop, since
   it shows the profit, savings and staff of every shop; the tile is hidden from anyone else. The settings live in Retail
   settings.

## Consequences

Better:

- The owner gets every shop in one picture he can forward, with figures that match the app.
- WhatsApp delivery reuses the outbox's retries, expiry and failure list; adding a real WhatsApp API later is a new
  `OutboxChannel`, not a new queue.
- The AI cannot put a number in front of the owner that the app did not give it.

Worse:

- Delivery depends on our sender running and polling; while it is down the rows wait, and expire after 36 hours.
- The relay token is one shared secret for every business; it must be long and rotated like any other.
- The picture's layout is code, not a template: a new section is a code change.

Watch for:

- A business with many shops sees "And 7 more shops in the PDF" on page one: the PDF is the full report.
- The check proves a number came from the amounts sent, not that the sentence is true; the lines stay marked as written by
  AI.
- The stored files make each day's row a few hundred kilobytes to a few megabytes; they go with the business's erasure.

## Addendum: replies come back through the relay (issue #1331, 2026-12-21)

The relay also takes the messages sent to our business line (`POST /api/v1/channels/whatsapp/replies`), so the owner can
reply "excel" or "pdf" to the evening message and get the day's file: see ADR-205.

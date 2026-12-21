# ADR-204: The evening message links to the day in the app, for the owner only, and the day can be exported

## Status

Accepted (2026-12-20, issue #1307, slice 3b of issue #1243, FR-RPT-22 and FR-RPT-23). Builds on ADR-170 (the evening close
report on the owner's WhatsApp) and ADR-196 (Export on every screen). Migration V184, no new permission.

## Context

The evening WhatsApp message carries a picture and a PDF of the day. An owner who wants the figures in Excel, or wants to look
again later, had to open BMS, find Evening report and pick the day. Issue #1243 asks for "a short signed link in the evening
message that opens the same report in the app, where Export works", with three conditions: the link expires, it is for the
owner only, and it carries no figures in the address. The Evening report page had no Export.

A WhatsApp message is easily forwarded, and its text sits on the phone and, for 30 days after it is sent, in our
notification outbox. So the link
must be worth nothing to someone who is not the owner, and the address must say nothing about the business's day.

## Decision

1. **A random token, after a `#`.** The message ends with `https://<shop>/staff/retail/evening-report#link=<token>`. The
   token is 32 random bytes (43 characters, base64url). It is after the `#`, so the browser never sends it to a server in
   a request line: it is in no access log and no proxy log. The address holds no figure, no date and no business data.
2. **Kept by its hash.** `retail_evening_links` (V184) keeps the SHA-256 of the token, the business day it opens, when it
   expires and when it was last opened; never the token. One link is made each time the day is queued.
3. **For the owner only.** The token alone opens nothing. The page sends it to `POST /api/v1/retail/evening-report/link`,
   which answers only someone with `retail.profit.read` over every shop, for a business the operator has opened the
   evening report for: exactly who may open the report page (ADR-170). A token another business made is unknown here (row
   level security). The answer is the day; the page then shows that day as sent. Opening is audited
   (`retail.evening_report.link_opened`).
4. **It expires.** `bms.retail.evening-report.link-days`, seven by default: after that the answer is 410 `evening_link_expired` and the
   page says to pick the day instead. Links a month past their end are deleted by the next evening send, and every link with
   the business (EveningErasure).
5. **Through a sign-in.** Someone not signed in is sent to sign-in, which drops the address. So the app keeps the token for
   that browser tab only (session storage, never local storage), takes it out of the address at once, and the end of the
   sign-in opens the Evening report instead of the main address.
6. **The day can be exported.** The Evening report page has the shared Export button (Excel and PDF, ADR-196), export
   `retail.export.evening_report` with the day and "now" or "as sent". The day's figures have each shop in its own column
   and the report's own all-shops figure last, never a sum made by the export; then the top items, what is running out, who
   owes most, who sold and what was cancelled. Asking and downloading both need profit access in every shop and the report
   open for the business. The module `retail.evening` now depends on `core.reporting`.

## Consequences

Better: the evening message leads straight to the day in the app, where the owner can export it, and a forwarded message
opens nothing for anyone else. Worse: one more table and one more route; the token stays in the outbox row's text until the
outbox's nightly purge removes sent rows, 30 days after sending (the token alone opens nothing, and the link itself expires
after seven). Watch for: an owner who opens the link on a phone where they are signed
out must sign in in that same browser tab. Not built here (issue #1311, slice 3c): the remaining reports and main lists of
issue #1243, and the "reply excel or pdf" follow-up.

## Addendum: follow-ups from the review (issue #1313, 2026-12-20)

1. **The report never waits on its link.** The link is made in its own transaction before the messages are queued. If it
   cannot be made, the evening report goes without the link line, the error is logged ("evening report link failed"),
   audited as `retail.evening_report.link_failed`, and the operator's monitor (`deploy/monitor.sh`, check `evening_link`)
   alerts on any day queued in the last 26 hours with no link row.
2. **A network blip keeps the link.** The page forgets a waiting token only on a definite answer: the day (200), unknown
   (404), expired (410) or not the owner's (403). Any other failure keeps it for the next try in that tab.
3. In the Export, a day before or last week with no figures is an empty cell, not 0.

## Addendum: the reply is built (issue #1331, 2026-12-21)

The "reply excel or pdf" follow-up named under Consequences is built in ADR-205: the reply queues this Export of the copy
sent for the Owner and sends the file back on WhatsApp.

## Addendum: follow-ups, part 2 (issue #1314, 22 Dec 2026)

**Status:** Accepted. **Context:** four items left from #1313 and the review of #1315: failed opens were neither audited nor
limited; the copy as sent took its file's shop name from today's shop list; a seller who signed in with a waiting link
landed on the owner-only page; one link was shared by every number and a send tried again made another. **Decision:**

1. **One link per number and day.** Each number on the owner's list gets its own link, kept with the number's key
   (`number_key`, V188), so the audit of an opening (`link_opened`) says whose message it was, never the number. The token
   is HMAC-SHA-256 of the business, the day and the number under a key derived from the data key
   (`DataKeys.blindIndex`, purpose `retail.evening-link.v1`): a send made again for the same day (a retry after a failure)
   gives the same token and keeps the same row, so no second live token exists. A partial unique index enforces one row per
   number and day; if the data key was rotated in between, the new token replaces the old one.
2. **A refused open is audited and limited.** An unknown or expired token is audited as
   `retail.evening_report.link_refused` with the reason (and the day of an expired link), never the token, in a transaction
   of its own so the refusal is kept although the request fails. After 10 refusals of one person in 15 minutes, counted from
   those audit rows, the answer is 429 `evening_link_too_many` without a look at the token.
3. **The copy as sent keeps its shop names.** The file of the copy sent (the button's as sent, and the reply of ADR-205)
   names its shop as the stored report does, so a shop renamed since does not rename an old report's file. The figures now
   use today's names. A stored report with no day before or week before to compare shows an empty cell, never a 0.
4. **Not the owner, own layout.** Someone who is not the owner (no profit access in every shop) and opens the link, signed
   in before or after, lands on their own layout (`LAYOUT_HOME`), and the link is forgotten. The server is not asked when the
   app already knows the screen is not theirs; a 403 from it does the same.
5. **The send stays out of a transaction.** `sendIfDue` refuses to run inside one, and the links and their failure's audit
   run in a transaction of their own (`REQUIRES_NEW`). A failure still costs only the links (issue #1313).
6. **The monitor counts only reports queued after V184 was installed,** so its first run after that deploy does not alarm.

**Consequences.** Better: the audit tells which number opened a link, a retry makes no new token, and a guessing session
is cut off and visible. Worse: the token now depends on the data key and is the same for a retried send, by design. A
rotated data key replaces a day's token, so a message sent before the rotation stops opening on a retry the same day. An
expand-only migration. **Verified:** `EveningReportIT` (a token per number, a send made again keeps the links and the rows,
refusals audited without the token, 429 after ten, the opening audited with the number's key), `EveningReportExportIT` (the
stored shop name, the empty comparison cells), `evening-report.dom.test.tsx` (a seller and a one-shop manager go to their
own layout), `deploy/tests/monitor-test.sh`.


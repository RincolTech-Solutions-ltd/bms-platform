# ADR-205: The owner replies excel or pdf to the evening message and gets the day's file

## Status

Accepted (2026-12-21, issue #1331, slice 3e-4 of issue #1317 and of issue #1243, FR-RPT-24). Builds on ADR-170 (the evening
close report on the owner's WhatsApp, and its relay), ADR-196 (Export on every screen) and ADR-204 (the evening link and the
Evening report's Export). Migration V185, no new permission.

## Context

Issue #1243 asks that the owner can reply "excel" or "pdf" to the evening WhatsApp message and get that day's file. The
evening message goes out through our business line's sender, which polls the relay (ADR-170); nothing came back the other
way. A reply carries only the number it came from and its text: no business, no day, no sign-in. A WhatsApp number is easy
to type and its messages are easy to forge in a test tool, so the platform must treat the number as the only fact it has,
answer strangers with nothing, and keep numbers out of everything it stores.

## Decision

1. **The relay takes replies.** `POST /api/v1/channels/whatsapp/replies` with `{"from", "text"}`, the relay token as on
   every relay route (a wrong one is 404). The answer is `{"reply": "<one short line>"}` for the sender to send back, or
   `{"reply": null}` to send nothing. The sender is normalised as a number typed into the evening settings is (ADR-036);
   a WhatsApp internal id (`@lid`) is not a number and is ignored. The relay names no vertical: it asks the beans of the new
   public port `core.notifications.WhatsAppReplies`, and the first that knows the number answers.
2. **Only a number on a list, about a recent message.** The definer function `retail_evening_reply_days(phone, since)`
   answers the businesses whose evening report is on with the number on its list, each with the day of its last evening
   message queued since `since` (36 hours ago, the message's own life). The operator's list (`BMS_EVENING_REPORT_TENANTS`)
   is checked too. A number that matches nothing is unknown and gets nothing. A number on the lists of two businesses gets
   the file of the business whose message went out last.
3. **The same Export, queued for the Owner.** The file is the Evening report's own Export (`retail.export.evening_report`,
   ADR-204) of the copy sent, as Excel or PDF. No one is signed in, so `EveningReportExport.forReply` prepares it without a
   principal: the access frozen is the Owner's, which the evening message itself carries, and the scope says
   `asked_by: whatsapp_reply`. The new public port `core.reporting.ScreenExportJobs` queues it through the report engine's
   own insert (`RunService.insert` without a request, as the weekly data export of ADR-074): the same dedupe, the run
   audited for the Owner by the system, the button's parameters with no number among them. The list may hold a manager's
   number as well as the Owner's; the file is still made with the Owner's access, which is safe because it is the copy
   sent (`figures=as_sent`), read from the stored day: it holds nothing beyond what that number already got in the
   message.
4. **Kept by a hash of the number.** `retail_evening_replies` (V185) keeps one row per file asked for: the day, the format,
   the run and the number's key, so the number is not written. Built with the first 16 hex digits of the unkeyed SHA-256,
   which anyone holding the table could reverse by trying the about 10^8 Uganda mobile numbers in minutes; since issue
   #1333 the key is the first 16 hex digits of HMAC-SHA-256 under `BMS_NUMBER_KEY_SECRET`
   (`core.notifications.NumberKeys`), which the API needs to start outside dev and test, so a copy of the table without
   the secret names no number. The secret is not in the database, so V186 cannot re-key old rows: it marks them
   (`keyed` false) and the application re-keys a business's unkeyed rows before it reads them, and every business on the
   evening job's 5-minute pass. A row whose number is still listed gets that number's new key, any other one the key of a
   value no number has (it matched nothing already). The relay's per-number count, held in memory, uses the same keyed
   hash. The SMS recipient hash (ADR-036) was already keyed and is unchanged. Its own audit rows (`retail.evening_report.reply_asked`, `.reply_queued`, `.reply_not_sent`) name the day, the
   format and the run.
5. **Back on the next poll.** Before each `/pending` the relay asks the port to deliver what is ready. A ready run becomes
   one WhatsApp row to the number, found again on the list by its hash (a number taken off the list meanwhile gets nothing,
   and the row is `dropped`), with the file as its one attachment (`retail_evening_reply_xlsx:<id>` or `_pdf`), read from
   the run only while that row is pending and the number still listed. A run that fails, takes more than 30 minutes, or
   makes a file over the size limit (`bms.retail.evening-report.reply-max-bytes`, 16 MiB) gets one short line instead,
   never a caption with no file: "The Excel file of your evening report for 8 Oct 2026 could not be made. Reply excel to
   try again.", or, for a file too big, "The Excel file of your evening report for 8 Oct 2026 is too big for WhatsApp.
   Open Evening report in BMS to export it." ("PDF" and "pdf" for a PDF; the wording approved by the owner of the
   product, D14).
6. **Only four words, and limits.** "excel", "xlsx", "xls" and "pdf", in any case and trimmed, get a line saying the
   file is being made, again while it is. Anything else gets nothing, not even a hint: owners also talk to us on this
   line, and an automatic answer under our name to a real message reads as being ignored. The word is checked before any
   lookup, so chat costs no query and tells a caller nothing about whether a number is listed. A number gets 10 messages
   answered in 10 minutes and the line 300 a minute in all; beyond either the relay answers nothing and looks nothing up.
   These counts are kept in memory by each running instance, so with several instances the limits multiply. At most 10
   files a number a day.
7. **A forged number is harmless.** The file only ever goes to the number on the business's own list, never to whoever
   sent the reply, so someone who forges a listed number can only make the real owner receive their own file.

## Consequences

Better: the owner gets the day in Excel or PDF from the chat itself, with the same figures, file name and access rules as
the Export button, and nothing new writes a number (only its keyed hash, issue #1333). Worse: one more table, two definer functions, a public port in each of
`core.notifications` and `core.reporting`, and the reply depends on the sender forwarding messages and polling often (the
change on our box is described in the pull request and the runbook, section 3). Watch for: owners whose WhatsApp shows them
by an internal id rather than a number; the sender must resolve it, or the reply is ignored. The reply lines are plain
English; a business that wants them in another language is a later decision.

## Amendment: review follow-ups (issue #1344)

- **Deploy overlap.** For the few seconds when the old and the new API both run during a deploy, the old one still has
  the unkeyed hash. A number whose waiting reply was just re-keyed by the new one is not found by the old one, which closes
  that reply as "number not listed" and sends nothing. The owner only has to reply again. This is accepted as rare and is
  recorded in the header of `V187__import_purge_hmac.sql`, since V186 is applied and its text cannot change.
- **One reply of a number at a time.** `ask()` takes a transaction lock on the business and the number's key before it
  counts today's files or looks for a waiting one, so replies that arrive together cannot pass the daily limit or queue
  the same file twice. The re-key waits for rows another request holds instead of skipping them (in id order, so two
  re-keys cannot deadlock).
- **The re-key pass ends.** The evening job's 5-minute pass stops re-keying once a pass finds nothing left to re-key and
  has no failure, and at least 15 minutes have gone by since the API started (so it outlives the deploy overlap). A
  business's own reads still re-key before they look.
- **A longer secret.** `BMS_NUMBER_KEY_SECRET` must be at least 32 characters (`openssl rand -hex 32` gives 64).
- **The import purge hash** (V150) was already salted with a random key made per purge and kept nowhere. V187 makes it
  the standard HMAC-SHA-256 under that key (`bms_hmac_sha256`), with the stored form unchanged.

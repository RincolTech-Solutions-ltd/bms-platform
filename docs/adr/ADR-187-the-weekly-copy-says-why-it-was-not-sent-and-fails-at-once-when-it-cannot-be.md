# ADR-187: The weekly copy says why it was not sent, fails at once when it cannot be, and the Owner sees the last result

## Status

Accepted (17 Dec 2026; issue #1226, a follow-up of issue #334). Amends ADR-074 (the weekly copy of "Download my data") and builds on
ADR-117 (the staging allow-list, `not_on_staging_allowlist`) and ADR-036 decision 6 (a sender's result codes). Migration
`V175`, directly after `V174` (#1211, merged); renumbered at merge time if the order changes. Expand only: one new
definer function, no table or row changes.

## Context

On staging every weekly copy from the week of 9 November 2026 ended as `failed` with the reason `email_failed`, for every
business, large or small (the pilot shop 2.5 MB, the lending demo 9 KB), about 30 minutes after the week was queued. The outbox rows
of those weeks were all `failed` after one attempt with `not_on_staging_allowlist`, and so was every other email on staging in
the same period (password resets, verification, trial reminders): no email of any kind left staging. The cause was
configuration, not the weekly copy: since the allow-list arrived (#333, merged 3 November) staging sends only to
`BMS_MAIL_ALLOWLIST`, and the staging host has no such line, so the list is empty and every recipient is refused; the API
says so at every start (`BMS_MAIL_ALLOWLIST is empty on staging`). The weeks emailed before 9 November were sent before the
list existed. The 30 minutes were two ticks of the 15-minute job (one to write the email, one to read the outcome), not a
timeout or retries.

The defect in the code was that this took a reading of the outbox table to find. The week kept only `email_failed`, the job
logged nothing, the Owner's card said "Last weekly email: never", and an SMTP failure would have been just as opaque: the
SMTP sender's exceptions were reduced to a class name (`MessagingException`), so a timeout, a refused sign-in, a TLS fault or
an unverified from-domain all looked the same.

## Decision

1. **The real reason is kept.** A week whose email the outbox gave up takes the outbox row's own code as its `reason`:
   a refusal code as it stands (`not_on_staging_allowlist`, `recipient_suppressed`, `resend_too_large`, `expired`), a
   sender's failure without its `SendFailure: ` prefix (`smtp_timeout`, `resend_timeout`). Anything that is not a code (an
   exception's class name) is kept as `email_failed`, so the column still only ever holds a code. The week reads the row
   through a new definer function, `app_data_export_weekly_email_outcome(week_id)`, which returns its status and error for
   the bound tenant (the outbox is reached only through functions); V91's status function stays for the previous build.
2. **The SMTP sender names its failure.** Every SMTP failure becomes a short code the outbox stores and shows on "Messages not
   sent": `smtp_timeout` (looked for first along the cause chain, so a TLS handshake that never got an answer is a timeout),
   `smtp_auth_failed`, `smtp_rejected_<reply code>` (for example `smtp_rejected_550`, which is what an unverified from-domain
   gets), `smtp_rejected`, `smtp_tls_failed`, `smtp_connect_failed`, else `smtp_failed`. No provider text is kept: it can
   quote the address or the domain.
3. **A failure is fast.** An Owner's address the configuration already refuses (off the allow-list) is checked before the
   email is written, through a new port of `core.notifications`, `EmailRefusals.configuredRefusal(address)`: the week ends in
   the same tick its workbook is ready, as `failed` with that code, and nothing goes to the outbox. Suppressed addresses and
   the provider's answers are still learnt from the send. Each SMTP wait (each answer and each write) is bounded by the new
   setting `bms.notifications.smtp-timeout` (`BMS_SMTP_TIMEOUT`, default 20 seconds, connecting at most 10), and a timed-out
   send is retried at the outbox's backoff (1 and 5 minutes) like any clean failure.
4. **Each failure is logged** at WARN with the business, the week and the code, never the address:
   `weekly data export email not sent: tenant=... week=... reason=...`.
5. **The Owner sees the last result.** `GET /api/v1/data-export` gains `last_weekly` (`week_of`, `status`, `reason`,
   `attached`, `finished_at`) for the newest week that ended, and the card in Business set-up shows "Last weekly copy: sent
   14 Dec" (with "as a link" when the workbook was over the attachment limit), "not sent 14 Dec: the email server did not
   answer in time", or "never", in plain words, never the code, followed by where to get a copy.
6. **The size limit is unchanged.** A workbook over `bms.data-export.attach-max-bytes` (`BMS_DATA_EXPORT_ATTACH_MAX_BYTES`,
   5 MiB) is already sent as the link to the signed-in Business set-up, where the Owner downloads the full copy kept 30
   days (ADR-074 decision 9); that link needs no signing secret in the email and stays the "secure download link". Resend's
   own limit is about 40 MB once encoded (`resend_too_large`). No business on staging is near either: the pilot shop, the largest, is
   2.5 MB.

## Consequences

Better: a failed week says why on the card, in the log and in the table, without reading the outbox; a configuration refusal
costs no outbox row and no wait; SMTP faults can be told apart, including an unverified from-domain (`smtp_rejected_550`).

Worse: one more definer function and one more public port in `core.notifications`. The week's reason now has more values;
the card maps the known ones to words and falls back to "the email could not be sent".

Watch: staging still sends nothing until `BMS_MAIL_ALLOWLIST` lists the testers and the business Owners who should get mail
(runbook: onboard-tenant, "Staging allow-list"); the weeks that failed before this change keep `email_failed`. When a new
failure code appears in the outbox, add its words to the card (`WEEKLY_REASONS` in `data-export.tsx`).

**Tests:** `SmtpFailureIT` (fake SMTP servers on this machine: a server that never answers fails as `smtp_timeout` within the
setting, one that answers in plain text where TLS is expected as `smtp_tls_failed`, a closed port as `smtp_connect_failed`, a
refused sign-in and a 550 keep only their codes, and the dispatcher records `SendFailure: smtp_timeout` on the row and keeps
it for a retry); `DataExportAllowlistIT` (an Owner off the allow-list ends the week in the same tick with
`not_on_staging_allowlist`, nothing in the outbox, a log line without the address, and the card shows it); `DataExportIT`
(a week whose email timed out keeps `smtp_timeout` and the card shows it; what is not a code is kept as `email_failed`);
`DataExportLinkIT` (over the size limit the email is the sign-in link, and once sent the card says it went as a link);
`data-export.dom.test.tsx` (the last-result line: sent, not sent with the reason in words, never, and the fallback).

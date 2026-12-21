# Runbook: the evening report on WhatsApp

Issue #1144, ADR-170, ADR-173, FR-RET-121. Every evening at the owner's time, one phone picture of all the shops' day (at most
1600 px tall) and a PDF with every shop in detail go to up to three WhatsApp numbers the owner chose. The platform queues the messages; our business line's WhatsApp sender
delivers them by polling the relay. This runbook is for operators.

## 1. What has to be in place

| Piece | Where | Notes |
|---|---|---|
| `BMS_EVENING_REPORT_TENANTS` | the API's environment | Tenant ids (UUIDs, never slugs), comma separated. Empty: off for every business. Only a business listed here can be switched on. |
| `BMS_WHATSAPP_RELAY_TOKEN` | the API's environment, and the sender's | At least 32 characters (for example `openssl rand -hex 32`). Empty or shorter: the relay answers 404 to everything and the rows wait. Never in a log, a chat or the repository. |
| Ask BMS keys (`BMS_HELP_ASK_GEMINI_API_KEY`, then Groq, then DeepSeek) | the API's environment | Optional. Without any key the report goes without the "What to look at" lines. Claude is never used. |
| The AI assistant (ADR-037) | `BMS_AI_ENABLED_TENANTS`, and the business's own Business set-up | Only for the "What to look at" lines (ADR-173): they are asked for only while the assistant is on for the business, an administrator has accepted what it sends, and today's caps are not used up. Shops, items and buyers go as codes; no name, number or typed text leaves. |
| The owner's settings | the app, Retail settings, "Evening report on WhatsApp" | On, the time (12:00 to 23:45), up to three numbers, the shops, the AI lines (off by default). Needs `core.settings.manage` and profit read over every shop. Changing the numbers asks for the person's password or authenticator code and emails every administrator. |
| Our sender | our own host, outside the platform | Polls the relay every minute (section 3). |

Restart the API after changing either environment value.

Both values reach the API through `deploy/compose.yml` and `deploy/compose.pi-staging.yml` (issue #1169); set them in the host's
`.env` next to the compose file.

## 2. Open it for a business

1. Find the tenant id in the operator portal (Businesses, the business, Details).
2. Add it to `BMS_EVENING_REPORT_TENANTS` on the host and restart the API.
3. Tell the owner to open **Retail settings**, **Evening report on WhatsApp**, choose **On**, the time and their number, type
   their password, and save. Until step 2 the card says "This is not open for your business yet" and cannot be switched on,
   and the Evening report page, its tour and its help article are hidden.
4. The owner can check the figures any time on **Evening report** (under Money); they are live, and a day that was sent has
   an **As sent** switch for the copy that went.

To close it again, remove the id and restart. Rows already queued still go; no new ones are made.

## 3. The sender's protocol

Base URL: the platform host, for example `https://rincoltech.com`. Every call but the file download carries
`X-Relay-Token: <BMS_WHATSAPP_RELAY_TOKEN>`.

1. **Claim.** `GET /api/v1/channels/whatsapp/pending?max=10` (at most 20). Answer: a list of rows, each held for this sender for 10
   minutes:

   ```json
   [{"id": "<row id>", "to": "+2567000000NN", "text": "<the caption>",
     "files": [{"name": "report.png", "content_type": "image/png", "path": "/api/v1/channels/whatsapp/files/<id>/1?expires=...&sig=..."},
               {"name": "report.pdf", "content_type": "application/pdf", "path": "/api/v1/channels/whatsapp/files/<id>/2?expires=...&sig=..."}],
     "attempt": 1}]
   ```

2. **Fetch the files.** `GET <base URL><path>` for each file. No token is needed: the link carries its own signature, valid a
   day and only while the row is pending, so it can also be handed to a WhatsApp API that fetches media by URL.
3. **Send** the picture to `to` with `text` as its caption; send the PDF after it if the line allows documents. The caption
   ends with a link to the day in the app (`.../staff/retail/evening-report#link=<token>`, ADR-204): send it as it is. It
   opens only for the owner and expires after `BMS_EVENING_LINK_DAYS` (`bms.retail.evening-report.link-days`, 7).
4. **Report.** `POST /api/v1/channels/whatsapp/<id>/result` with `{"outcome": "sent"}`, or
   `{"outcome": "failed", "error": "not_on_whatsapp"}`. The error is a short lower-case code (`[a-z0-9_]`, up to 40 characters);
   anything else is stored as `relay_failed`. A second report of the same row is a 404, which the sender treats as done.

5. **Replies (issue #1331, ADR-205).** Forward every message someone sends to the business line:
   `POST /api/v1/channels/whatsapp/replies` with `{"from": "2567000000NN@s.whatsapp.net", "text": "excel"}`. `from` is the
   sender's WhatsApp address or plain number; a WhatsApp internal id (`...@lid`) is not a number, so resolve it to the phone
   number first or the reply is ignored. The answer is `{"reply": "<one short line>"}`: send that line back to `from` as it
   is. When `reply` is null or missing, send nothing: every message that is not exactly "excel", "xlsx", "xls" or "pdf"
   (any case, trimmed) gets null, so chat with us is never answered automatically. A reply of one of those words from a
   number on an opened business's list, within 36 hours of its evening message, is answered with a line saying the file
   is being made; the file itself
   comes on a later `/pending` as a row with one file (`report.xlsx` or `report.pdf`) and its caption. Send it as a document.
   Poll `/pending` at least every minute so the file follows within a few minutes.

A row not reported within its 10 minutes is handed out again, so the sender must remember the ids it has sent and report them
again rather than send twice. A failed row is retried by the outbox up to its attempt limit and expires 36 hours after it was
queued; both then show in the operator portal's failed messages.

## 4. Checks

- **The message has no link.** Making the link failed, so the report went without it (issue #1313). Look for `evening report link failed` in the API log and the audit action `retail.evening_report.link_failed`; the monitor check `evening_link` alerts on it. The next report makes a new link.
- **A link does not open (refused).** Each refused open is audited as `retail.evening_report.link_refused` with its reason
  (`unknown` or `expired`, never the token), and one person refused 10 times in 15 minutes gets 429 `evening_link_too_many`
  for a while (issue #1314). Each number has its own link per day (the audit of an opening names the number's key). **After
  a data key rotation every link already sent stops opening**, because links are derived from the data key: refusals with
  reason `unknown` in the days after a rotation are those old links, not an attack. The owner picks the day on the page;
  the next message has a working link. Outside a rotation, many `unknown` refusals from one person are worth a look in the
  audit log (actor, time, address).
- **A reply got no file.** Each file asked for is a row of `retail_evening_replies` (kept by a hash of the number, never the
  number): `waiting` while the Export is made, `queued` once its WhatsApp row is written, `failed` (reason `timed_out` after
  30 minutes, `run_failed`, or `too_large` over `bms.retail.evening-report.reply-max-bytes`, 16 MiB; the owner gets one line saying so: "could not be made. Reply excel to try again", or for `too_large` "is too
  big for WhatsApp. Open Evening report in BMS to export it") or `dropped` (`number_not_listed`: the number left the
  list or the report was switched off). The audit actions are `retail.evening_report.reply_asked`,
  `retail.evening_report.reply_queued` and `retail.evening_report.reply_not_sent`. A number gets at most 10 messages
  answered in 10 minutes and 10 files a day; beyond that the relay answers nothing.
- **Nothing arrives.** In the operator portal, look for `whatsapp` rows in the failed messages. Rows still pending that never leave
  mean the sender is not polling, or its token differs from the API's (it gets 404). Check the sender's log first.
- **The owner switched on but nothing was queued.** The time must have passed in the business's time zone, the business must be
  in `BMS_EVENING_REPORT_TENANTS`, and at least one number must be saved. The API logs `evening report queued date=... messages=N`.
- **No "What to look at" section.** The owner left it off (the default); the AI assistant is off, not accepted or over its cap
  (`without lines reason=ai_off`, `not_acknowledged`, `daily_cap`; the settings card says which); no provider key; every
  provider failed; or every line was dropped by the check (ADR-173). The API logs `evening report lines provider=... kept=N` or
  `without lines reason=...`.
- **"Sent late" on the caption.** The API was not running at the owner's time and sent when it came back. Days with nothing
  sent at all are in the audit log as `retail.evening_report.missed`.
- **A day was wrong.** The copy sent is kept as it was sent (`retail_evening_reports`); the page shows the live figures by
  default. Fix the records, then resend the day (section 6) if the owner wants the corrected picture.

## 6. Resend, rebuild or test a day

All three run as the database owner on the API host, for one business (`<tenant>` is its id) and one day (`<day>`,
`YYYY-MM-DD` in the business's time zone). Write what you did and why in the operations log.

- **Resend the same copy** (a number did not get it): set the outbox rows of that day back to pending, so the sender picks them
  up again. Nothing is drawn or asked again.

  ```sql
  UPDATE notification_outbox SET status = 'pending', attempts = 0, next_attempt_at = now(), last_error = NULL,
         expires_at = now() + interval '36 hours'
   WHERE tenant_id = '<tenant>' AND channel = 'whatsapp' AND template_key = 'retail.evening_report'
     AND idempotency_key LIKE 'retail.evening:<tenant>:<day>:%';
  ```

- **Rebuild today** (the records were fixed after the send): delete the stored day and clear the day sent, then wait for the
  next five minute run. It makes the day again from the live figures (and asks for the AI lines again, if they are on) and
  queues it under the same keys, so a number that already has a row for the day gets nothing new: delete that day's
  `whatsapp` rows first if they should go again.

  ```sql
  BEGIN;
  DELETE FROM notification_outbox WHERE tenant_id = '<tenant>' AND channel = 'whatsapp'
     AND idempotency_key LIKE 'retail.evening:<tenant>:<day>:%';
  DELETE FROM retail_evening_reports WHERE tenant_id = '<tenant>' AND business_date = '<day>';
  UPDATE retail_evening_settings SET last_sent_on = NULL WHERE tenant_id = '<tenant>' AND last_sent_on = '<day>';
  COMMIT;
  ```

  Only today can be rebuilt this way: the job sends today only. For an earlier day, the owner downloads the live picture or PDF
  from the Evening report page and shares it.

- **Test send** (a new sender, a new number): on a demo business that is in `BMS_EVENING_REPORT_TENANTS`, save the test number
  in its settings, set the time a few minutes ahead, and watch the sender's log for the claim, the two file downloads and the
  `sent` report. Then switch the demo business off again. Never test on a customer's business or with a customer's number.

## 5. Rotating the token

Generate a new token, set it on the sender and on the API, restart the API. Rows stay pending during the change; links already
handed out stop working once the API restarts with the new token, and the next claim hands out fresh ones.

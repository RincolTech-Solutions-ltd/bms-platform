# Runbook: an SMS incident (ADR-036, ADR-207, ADR-208)

Who: the platform operator on call. Use this when messages are not arriving, an operator alert says a cap is
reached, the outbox lists `unknown_outcome` rows, or sending must be stopped. Setup is in
`docs/runbooks/sms-setup.md`.

## Stop all sending now

### First, switch off each business

It works at once and needs no host, restart or lock. With `BMS_SMS_MODE=named` on staging (ADR-208) do it for each business in
`BMS_SMS_LIVE_TENANTS`; every other one is in the sink anyway. Elsewhere, as `bms_owner`,
`SELECT tenant_id, daily_cap FROM platform_sms_controls WHERE enabled;` lists them with their caps; if they are many, close the mode (below) first.

There is no screen for it. The access token is the part after `Bearer ` in the `Authorization` header of any `/api/v1/platform/` request of the
operator portal (the browser's developer tools, Network), valid for 15 minutes: after a 401, take a new one. In `bash` on your own machine:

```bash
read -rs TOKEN
```

Paste the token and press Enter; nothing is shown. Then, for each business (both fields are required; keep the cap it has):

```bash
printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" | curl --config - -sS -X PUT \
  "https://<BMS_PLATFORM_HOST>/api/v1/platform/tenants/<tenant_id>/sms" \
  -H 'Content-Type: application/json' -d '{"enabled": false, "daily_cap": <n>}'
```

The answer must say `"enabled":false`. Rows already queued for the business are then refused (`tenant_sms_off`) when they come up.

### Then close the mode

Set `BMS_SMS_MODE=off` in a copy of `/opt/bms/.env` and apply it, in `bash` as the user that owns `/opt/bms` (on staging
`sudo -u bms bash`). Rows stay `pending` (nothing is lost; they expire after an hour for receipts). Do **not** use `sink` on
production (the application refuses to start).

```bash
cd /opt/bms
cp -p .env .env.new
nano .env.new
```

From the mode `named`, in the same edit empty `BMS_SMS_EGOSMS_BASE_URL` if it holds the live host, and `BMS_SMS_AT_USERNAME` with Africa's Talking:
outside that mode the API does not start with them. `grep '^BMS_SMS_MODE=' .env.new` must print one line, `BMS_SMS_MODE=off`. Then:

```bash
cd /opt/bms
(
  flock -w 60 9 || { echo "NOT APPLIED, .env is unchanged: a deploy, demo reset, rehearsal or drill holds state/deploy.lock"; exit 1; }
  for s in api web proxy; do
    export "${s^^}_IMAGE=$(docker inspect --format '{{.Config.Image}}' \
      "$(docker ps -aq --filter label=com.docker.compose.project=bms --filter label=com.docker.compose.service=$s | head -n 1)")"
  done
  docker compose --project-name bms --file compose.yml --env-file .env.new config --quiet > /dev/null 2>&1 \
    || { echo "NOT APPLIED, .env is unchanged: Compose cannot use .env.new (missing, a broken line or a lost value)"; exit 1; }
  mv .env.new .env || exit 1
  docker compose --project-name bms --file compose.yml --env-file .env up --detach --no-deps --wait --wait-timeout 360 api
  docker logs "$(docker ps -aq --filter label=com.docker.compose.project=bms --filter label=com.docker.compose.service=api | head -n 1)" 2>&1 \
    | grep -E 'SMS (channel|mode|configuration)'
) 9> state/deploy.lock
```

**If it has not returned after two minutes, do not wait for it.** Read the log in a second shell (again `sudo -u bms bash` on staging):

```bash
docker logs "$(docker ps -aq --filter label=com.docker.compose.project=bms --filter label=com.docker.compose.service=api | head -n 1)" 2>&1 \
  | grep -E 'SMS (channel|mode|configuration)' | tail -n 5
```

If it says `SMS configuration refused`, the API is down for every business: press Ctrl-C in the first shell and start again at the copy.
If it shows no refusal, let the block go on.

The log must show the new mode. `docker compose restart` and `docker restart` keep the old `.env`, so they stop nothing
("Apply a change of `.env`" in `docs/runbooks/sms-setup.md`, which also says what to do when the API refuses the file).

**If it says `NOT APPLIED`, texts are still going out.** After one minute it gives up on the lock; an import rehearsal can hold it for up to
six hours. Do not wait for it: switch off each business as above, and run the block again once the lock is free. (If an earlier run already got past the
`mv`, there is no copy any more: start again at `cp`.)

When you turn sending back on from `off`, every SMS row queued in between is dropped (`backlog_dropped`) and
not sent, so nobody gets an hour-old receipt as a surprise. Tell the tenant.

## A real SMS went out for a business that is not named (staging)

It should not be possible. Stop everything first (above), then look, as `bms_owner`:
`SELECT d.created_at, t.slug, d.provider, d.status, d.template_key FROM sms_deliveries d JOIN tenants t ON t.id = d.tenant_id
WHERE d.provider <> 'sink' ORDER BY d.created_at DESC LIMIT 50;` Compare the businesses with `BMS_SMS_LIVE_TENANTS`. If one on the list
should not be there (a rehearsal, a test business: the application cannot tell those), take it off before switching on again. If
one is **not** on the list, leave SMS off, keep the API log and tell the developers.

## See what is happening

Operator portal, outbox status (`GET /api/v1/platform/outbox`): counts per status, `enabled_channels` (is `sms`
listed?), and the failed rows with tenant, category, masked recipient and `last_error`.

| `last_error` | Meaning | What to do |
|---|---|---|
| `unknown_outcome` | The request reached the provider and no usable answer came back (a timeout, a broken connection, an SSL error while reading, an HTTP 500, 502 or 504). The message may or may not have been sent. Never retried by the machine, because a retry could text twice | Look at the provider's dashboard for the number and the time. If it was not sent, a staff member may resend by hand (the operator "send again" is a deliberate duplicate risk, and only works while the row has not expired). The delivery log row says `unknown` |
| `provider_auth_failed` | The key was refused (the operator also gets one Telegram alert a day) | Check the key of the provider in use (`BMS_SMS_AT_API_KEY`, or `BMS_SMS_EGOSMS_API_KEY` and `BMS_SMS_EGOSMS_USERNAME`) and the account; rotate if needed. Rows are retried, then fail |
| `provider_insufficient_balance` | The provider account has no credit (one Telegram alert a day) | Top up; rows are retried, then fail. Receipts expire after an hour, so some are lost |
| `provider_refused` | EgoSMS said `Failed` with words we do not recognise (a Telegram alert at most once an hour). Nothing was sent. We do not keep its words | Look at the message in the EgoSMS dashboard: credit, account, sender id or number. One alert is often one bad number; alerts hour after hour, or many rows at once, are more likely the credit or the account. Rows are retried after 1 and 5 minutes, then fail; once the cause is fixed, "send again" works until the message expires. If the words mean no credit, tell the developers |
| `provider_endpoint_error` | EgoSMS's address answered with a redirect or an error page (a 3xx or 4xx) instead of its own answer (one Telegram alert a day). Nothing was sent | Check that `BMS_SMS_EGOSMS_BASE_URL` is empty in production or the exact host, and whether the provider moved its address. Fix it and restart; rows are retried after 1 and 5 minutes, then fail, and "send again" works until the message expires |
| `provider_403`, `provider_406`, `provider_dnd` and similar (`provider_<code>`; `provider_dnd` is Do Not Disturb) | The provider refused this message for good (invalid or blocked number, unsupported number type, unregistered sender) | Not retried. Fix the number or the sender; the delivery row is `rejected` |
| `invalid_phone` | The number is not one we read without guessing | Fix the member's number |
| `tenant_inactive` | The tenant was suspended or closed after the row was queued | Nothing; resume the tenant if it was a mistake |
| `blocked_optout` | The member opted out | Nothing; it is logged on purpose |
| `tenant_sms_off` | The operator, or the tenant's own administrator, switched the tenant off after the row was queued | Nothing, or switch it on (a tenant's own switch is in its SMS settings; switching on drops the queued rows) |
| `backlog_dropped` | Sending was switched on and this row was older than that moment. In the mode `named` also after any change of the list, the audience, the allow-list or the provider, for every business, and for "send again" on such a row | Nothing |
| `expired` | A receipt older than an hour, a reminder past its window day, or a loan reminder or arrears notice past its own day (one held back by the daily cap is not sent the next day: "due today" would be wrong) | Nothing; stale messages are not sent |
| `cancelled_reversed` | The entry the text was about was reversed before it went | Nothing; a correction is the cashier's word |
| `cancelled_settled` | A loan reminder or arrears notice withdrawn before it went because the member paid the instalment up, or the loan was closed or written off | Nothing; the member no longer needs it |

## "SMS stopped for a tenant" checklist

A tenant says its members get no text. Read `GET /api/v1/platform/tenants/{tenant_id}/sms` and then, in the order they bite:

0. **On staging, `mode`** in that answer: `sink` means the business is not on `BMS_SMS_LIVE_TENANTS` and its messages are recorded
   `sunk`; `allowlist` means only the listed numbers get them. If it says `live` or `allowlist` and rows stay `pending`: look for
   `SMS mode named refused` in the API log, or the Telegram alert "BMS SMS is off for every business" (an unknown or the demo business on the list keeps SMS off for everyone; it is sent
   when the API starts, at most once a day, and not repeated while the API runs, so look back to the last start), or a deploy
   that failed after a change of the SMS variables left an older instance holding its rows. Correct the list and recreate the API; if the list was right and `.env` is
   unchanged, a plain `up` recreates nothing: add `--force-recreate` ("Apply a change of `.env`" in `docs/runbooks/sms-setup.md`).
1. **The operator's switch** (`enabled`) is off: nothing is queued at all. Switch it on.
2. **The tenant's own switch** is off (its administrator sees "Off" in the SMS settings, and the tenant was probably switched on
   by you before the tenant switch existed): no row is queued and a queued row is refused (`tenant_sms_off`). Ask the administrator
   to switch SMS on after reading the notice.
3. **A cap of 0**, theirs or yours, stops everything including receipts; a lowered cap reached holds reminders until tomorrow
   and receipts at twice the cap. The tenant's settings page shows both caps and the use today and this month.
4. **The window** holds reminders and arrears notices outside it; receipts are not held by it. Reminders and arrears notices
   are queued by the nightly arrears job (`lending.loan-arrears`, shortly after the tenant's midnight, #227), so they appear in the outbox
   after midnight and wait for the window; the job's audit row (`lending.arrears.run`) counts `reminders_queued`.
   A repayment withdraws the unsent reminders of the instalments it paid; closing or writing off a loan withdraws all.

### Rolling the reminders out (#290)

The first night after deploy, or after a business switches SMS on, sends only what is due that night: due reminders for
instalments due within three days and arrears notices for loans that reached DPD 1, 7 or 30 that night or the night before.
A loan already further in arrears gets nothing, so there is no backlog and no surprise cost. Before switching a business
on: check its SMS window and daily cap, look at the next morning's outbox for that tenant (pending rows with category
`reminder` or `arrears`) before 08:00, and if anything looks wrong turn the tenant's SMS switch off; pending rows are not
sent while it is off and expire at the end of their day.
5. **The sender id was withdrawn**: messages still go, from the shared sender.
6. **The member or the number is on the opt-out list** (`blocked_optout`): the business administrator lifts it from the member's page or the opt-out list, giving a reason; do it only when the person asked.

## A provider outage

Symptoms: many `provider_unreachable`, `provider_http_503` or `provider_timeout`. Clean failures
(`provider_unreachable`, 5xx answers) are retried at once, after 1 and after 5 minutes, then marked `failed`.
Timeouts are `unknown` and are not retried. Each message is cut off after 15 seconds, and one run of the SMS
sender stops after 4 minutes, so an outage cannot hold the sender for long. If the outage is long, set
`BMS_SMS_MODE=off` (above); receipts queued meanwhile will have expired, which is intended.

If the other provider's account is ready, moving to it is one variable and a restart, and keeps the queued rows: follow
"Switch the provider" in `docs/runbooks/sms-setup.md`, and the same steps back when the outage is over.

## A cap alert

A Telegram alert names the scope (`platform` or `tenant <id>`), the day and the cap. At 80 percent: look at the
use (`GET .../sms` shows `used_today`) and decide whether the cap should rise (`PUT`, platform operator only).
At the cap: reminders wait for tomorrow's window; receipts continue to twice a tenant's cap, then are held an
hour at a time until they expire; over the platform ceiling everything is held. Nothing is dropped early and
nothing over a cap is sent. Raising `BMS_SMS_PLATFORM_DAILY_CAP` needs a restart.

## Delivery reports look wrong (issue #215)

Messages stay `sent` and never become `delivered`, or a counter jumps. As `bms_owner`:
`SELECT day, outcome, hits FROM sms_report_counters WHERE day >= current_date - 7 ORDER BY day, outcome;`

| `outcome` | Meaning | What to do |
|---|---|---|
| `moved` | A report moved a row to `delivered` or `undelivered` | Nothing: this is the normal count |
| `repeated`, `interim` | The provider sent a report again, or an interim one (`Sent`, `Buffered`) | Nothing |
| `not_forward` | A report that would move a row back or sideways, or a report for a row that was never `sent` | Nothing; a few are normal. Many may mean forged reports with known ids: rotate the token |
| `unknown_id` | No row has that id: another environment's message, a report that beat the sender's own write, or a forged id | A few are normal. Many with no `moved`: check the callback URL in the provider's dashboard is this environment's |
| `bad_token` | A request with the wrong token (404) | A burst: someone is guessing, or the dashboard has an old token after a rotation. Check the dashboard; if it is right, add the edge rate limit and the source allow-list (chapter 9) |
| `throttled` | Over the application's limit per address or overall (429). Since issue #808 only the first throttled requests of each minute are counted (a tenth of the limit per address), so the figure is a floor, not the number refused | The provider retries. If real reports are being throttled, raise `bms.sms.callback-ip-per-minute` and `bms.sms.callback-global-per-minute` |
| `no_length` | An Africa's Talking form sent without a length (chunked), refused with 411 before it is read (issue #808) | If real reports land here, the provider changed how it sends: tell the developers |
| `malformed`, `unknown_status` (Africa's Talking), `unknown_status_egosms`, `oversized` | A body that is not a report, a status word this build does not know, a body over 16 KB | An unknown status after a provider change: tell the developers, the reader maps each word on purpose. With EgoSMS expect it: only `Success` is documented, and a failed delivery is counted here until its word is mapped |
| `store_failed` | The database could not record it (500); the provider retries | Check the API log for the error class and the database health |

No counter at all: `BMS_SMS_CALLBACK_TOKEN` is unset (the address answers 404 and counts nothing) or the callback host
does not forward `/api/v1/channels/*`. Setup is "Delivery reports" in `docs/runbooks/sms-setup.md`. A report never touches
money: a wrong status is a log error, not a financial one.

## Suspected leak of the key

If the delivery report token leaked, rotate it as "Delivery reports" in `docs/runbooks/sms-setup.md` says.

Revoke the key at the provider first, then follow "Key rotation" in `docs/runbooks/sms-setup.md`. The key is
never in the repository, a log line or an error message; the application only ever prints whether it is set.

## Never do this

- Never point staging at the live provider to "test quickly": the application refuses to start, and the guard
  is there because an allow-list on the live URL is still a real send. The one way is `BMS_SMS_MODE=named`, for a business that
  is meant to text its customers from staging (`docs/runbooks/sms-setup.md`), never for a demo, a rehearsal or a test business.
- Never put a real member's number in a test, a fixture or a ticket. Use the fabricated range `+2567000000NN`.

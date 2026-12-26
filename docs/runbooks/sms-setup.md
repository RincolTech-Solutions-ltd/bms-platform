# Runbook: set up SMS (ADR-036, ADR-207, ADR-208)

Who: the platform operator, with access to the host's `/opt/bms/.env`. When: before the first tenant
gets receipts by SMS, when a provider account or key changes, and when a tenant is switched on.
Spec: `docs/specs/client-extras.md` section 4; decisions: ADR-036. Related: `docs/runbooks/sms-incident.md`.

SMS is a channel of the notification outbox. Nothing is sent unless **three** things are all true: the
environment's mode sends, the provider is configured, and the tenant has been switched on by the
operator. Every one defaults to off.

There are two providers, Africa's Talking (`africastalking`) and EgoSMS (`egosms`). `BMS_SMS_PROVIDER` chooses the one that
sends; the values of both may stay in `.env`. The steps below name Africa's Talking first and EgoSMS where it differs;
moving between them is "Switch the provider".

## What each environment may do

| `BMS_ENVIRONMENT` | `BMS_SMS_MODE` unset means | Allowed modes | Provider URL and account |
|---|---|---|---|
| `staging` (and anything that is not `production`, including unset) | `sink` | `off`, `sink`, `allowlist` | Only the Africa's Talking **sandbox**: `https://api.sandbox.africastalking.com` and the account `sandbox`, and only the EgoSMS **sandbox** `https://comms-test.pahappa.net`, whichever is chosen. Anything else stops the application from starting, in every mode, even `off`. The one exception is the mode `named`, on `staging` exactly: there the chosen provider must be the live one ("Real SMS from staging for named businesses" below) |
| `production` | `off` | `off`, `allowlist` (a pilot check), `live` | The live host; the sandbox host or account is refused when the mode can send. `sink` and the fake provider are refused |

The modes: `off` leaves every row `pending`; `sink` writes the delivery row as `sunk` and sends nothing
(the only way staging runs the channel); `allowlist` sends only to the numbers in `BMS_SMS_ALLOWLIST`
and sinks the rest; `named` (staging only) sends for the businesses in `BMS_SMS_LIVE_TENANTS` and sinks every other
business's; `live` sends to everyone (production only). The startup guard is in
`SmsSettings.resolve` and has a test for each refusal (`SmsSettingsTest`). It cannot tell an EgoSMS sandbox account from a live
one, only the host, so put the live EgoSMS key on staging only for the mode `named`, and take it out with the mode.

## Apply a change of `.env`

"Restart the API" in this runbook always means the three steps here, and "set in `.env`" always means in the copy of step 1. Run them in
`bash` as the user that owns `/opt/bms`; on staging that is `bms`, which has no login shell: `sudo -u bms bash`.
**Never edit `/opt/bms/.env` itself**: on staging the next automatic deploy reads whatever is saved there, and a half-finished edit can take the API down for every business ("When the API refuses the new `.env`" below).

1. Edit a copy, which keeps the owner and the mode of the file:

   ```bash
   cd /opt/bms
   cp -p .env .env.new
   nano .env.new
   ```

   No spaces in a list (`id1,id2`) and a phone number as `+2567XXXXXXXX`: a space splits the number and the API refuses it, and `backup.sh` and
   `monitor.sh` read this file as shell. Put a key that has anything but letters and digits in single quotes (`NAME='...'`): without them
   Compose cuts it at a `$`, and can print the piece after it. A key with a single quote in it does not work here: ask for another.
2. Check the copy. None of this prints a key:

   ```bash
   ls -l .env .env.new
   grep -E '^BMS_SMS_(PROVIDER|MODE|LIVE_TENANTS|NAMED_AUDIENCE|ALLOWLIST|EGOSMS_BASE_URL|AT_BASE_URL|AT_USERNAME)=' .env.new
   grep -cE '^BMS_SMS_EGOSMS_(USERNAME|API_KEY)=.' .env.new
   ```

   Both files must show the same owner and mode `-rw-------`. Each variable must be there once, with the value you mean. The last line
   counts the EgoSMS values that are set: 2 when EgoSMS is to send. To give up, `rm .env.new`: nothing has changed.
3. Put it in place and apply it at once:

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

   **If it has not returned after two minutes, do not wait for it.** Read the log in a second shell (again `sudo -u bms bash`):

   ```bash
   docker logs "$(docker ps -aq --filter label=com.docker.compose.project=bms --filter label=com.docker.compose.service=api | head -n 1)" 2>&1 \
     | grep -E 'SMS (channel|mode|configuration)' | tail -n 5
   ```

   If it says `SMS configuration refused`, press Ctrl-C in the first shell, which also frees the lock, and start again at step 1 at once: the API is
   down for every business. The refused container keeps restarting, so the block would show this only after the full 360 seconds.
   If the log shows no refusal, let the block go on.

- The `mv` replaces the file in one step, under the lock that `deploy.sh` holds for its whole run, so no deploy ever reads half an edit or
  sees the file change under it. The `up` is what `deploy.sh` runs when the image did not change. The image names come from the containers,
  because only `deploy.sh` sets them, so no older image comes back.
- `NOT APPLIED` means that this run changed nothing; correct `.env.new` if Compose cannot use it. The `mv` uses the copy up, so after a run
  that got past it (a timeout, a Ctrl-C, a lost connection) the new `.env` is already in place, and step 3 alone says `NOT APPLIED` for want of
  a copy: start again at step 1. The lock is waited for one minute. A
  deploy holds it for minutes, an import rehearsal for up to six hours. Run step 3 again later; if sending has to stop now, use the `PUT` per
  business ("Stop all sending now" in `docs/runbooks/sms-incident.md`).
- The API is away for the time of a start, about a minute on the staging host. The wait ends after 360 seconds, what a
  staging deploy allows too.
- The last command must show the values you just set. If it shows the old ones, the container was not recreated.
- With an unchanged `.env` the `up` recreates nothing. To recreate the API all the same, do the three steps with an unedited copy and add
  `--force-recreate` after `--no-deps`.
- **`docker compose restart` and `docker restart` keep the old values**, so a switch-off done with them keeps texting.

### When the API refuses the new `.env`

If a variable is refused, the API does not come up, **for every business on the host**, until it is corrected: nobody is texted, and nobody can
work. The log shows `SMS configuration refused` with the variable's name, never its value (the command is under step 3).
Correct it with the three steps above at once.

The same happens without you when a bad `.env` is saved and a new release arrives. `deploy.sh` removes the refused new container and rolls back,
but the rollback reads the same `.env`: it recreates the old container with it, and that one is refused too. `state/history.log` then says
`rollback-unhealthy`, although the Telegram alert says that staging "stays on" the old release. Correct `.env` with the three steps, which
brings the old release back. The new one is marked failed and is not retried: `rm /opt/bms/state/last_failed_tag` lets the next run
(within two minutes) deploy it.

## Staging

1. In `/opt/bms/.env` on the staging host leave `BMS_SMS_MODE` empty (it is the sink). `compose.pi-staging.yml`
   fixes `BMS_ENVIRONMENT` to `staging`, so a wrong value in `.env` cannot lift the guard.
2. Switch SMS on for the staging demo tenant (step "Switch a tenant on" below). A savings deposit now writes a
   `sms_deliveries` row with status `sunk` and sends nothing; check it:
   `SELECT status, provider, segments FROM sms_deliveries ORDER BY created_at DESC LIMIT 5;` as `bms_owner`.
3. To exercise the real provider code against the sandbox, set `BMS_SMS_PROVIDER=africastalking`,
   `BMS_SMS_AT_BASE_URL=https://api.sandbox.africastalking.com`, `BMS_SMS_AT_USERNAME=sandbox`,
   `BMS_SMS_AT_API_KEY=<the sandbox key>`, `BMS_SMS_MODE=allowlist` and `BMS_SMS_ALLOWLIST=<your test numbers>`.
   The sandbox does not deliver to real phones. Restart the API; the log line `SMS channel: environment=staging mode=allowlist ...`
   confirms what was read (it never prints the key).
4. For EgoSMS, with an account made on its sandbox: `BMS_SMS_PROVIDER=egosms`,
   `BMS_SMS_EGOSMS_BASE_URL=https://comms-test.pahappa.net` (the host only, without `/api/v1/json/`),
   `BMS_SMS_EGOSMS_USERNAME=<the API username>`, `BMS_SMS_EGOSMS_API_KEY=<the API key>`, `BMS_SMS_MODE=allowlist` and
   `BMS_SMS_ALLOWLIST=<your own test numbers>`. The provider does not say whether its sandbox reaches real phones, so list only
   phones of people who expect it. Restart the API.

## Real SMS from staging for named businesses (ADR-208)

For a paying business that runs on the staging host. Every business that is not named stays in the sink, on every path. EgoSMS
is shown; the differences for Africa's Talking are at the end. Run the SQL as `bms_owner`.

### Before

1. **The release.** This needs a release with migration `V190`, live and healthy. Never set the mode in the same step as deploying
   it: an older release does not start with it, and an automatic rollback uses the same `.env`.
2. **The ids.** `SELECT id, slug, name, status, is_demo FROM tenants WHERE slug IN ('<slug>');` Read the name. The application
   refuses the demo business and an id it does not know, but **nothing marks a rehearsal or a test business: only you can tell**.
3. **The cap.** `PUT /api/v1/platform/tenants/{tenant_id}/sms` with `{"enabled": false, "daily_cap": <n>}`: a cap for this
   business that you would pay for on a bad day (receipts may go to twice it). Leave `BMS_SMS_PLATFORM_DAILY_CAP` at a number you would
   pay for too: it counts the sunk messages of the other businesses as well.
4. **The other businesses keep their sink**, and nothing needs to change for them. All SMS rows queued at the switch, of every
   business, are dropped (`backlog_dropped`).

### Switch on, for our own number only

1. Make the copy (step 1 of "Apply a change of `.env`") and set in it, leaving every other line as it is:

   ```
   BMS_SMS_PROVIDER=egosms
   BMS_SMS_MODE=named
   BMS_SMS_LIVE_TENANTS=<the business's id, a full UUID; several with commas>
   BMS_SMS_NAMED_AUDIENCE=allowlist
   BMS_SMS_ALLOWLIST=<our own number>
   BMS_SMS_EGOSMS_USERNAME=<the live API username>
   BMS_SMS_EGOSMS_API_KEY=<the live API key>
   BMS_SMS_EGOSMS_BASE_URL=
   BMS_SMS_AT_BASE_URL=
   BMS_SMS_AT_USERNAME=
   ```

   The empty EgoSMS address means its live host in this mode; `https://comms.egosms.co` is the only other value it takes.
   `BMS_SMS_NAMED_AUDIENCE` has no default: without it, or with `allowlist` and no number, the API does not start.
2. Check the copy and apply it (steps 2 and 3 of "Apply a change of `.env`"). The check must show the eight lines as above and the count 2.
   After the apply the log lines come last.

   They must say both:
   - `SMS channel: environment=staging mode=named provider=egosms credentials=set`
   - `SMS mode named: real messages for 1 named business(es), to 1 allow-listed number(s) only; ...`

   If it says `to their customers`, the audience is `customers`: switch off (below) before anything else. If the API does not
   start, the log says which variable was refused, never its value.

   **Read the log again about a minute later**, with the second command of step 3. The list is checked when the SMS sender first runs, after
   the block has ended; until then a test message answers `channel_off`. `SMS mode named refused` means
   an id on the list is unknown or the demo business: nothing is sent for anyone until the list is corrected and the API recreated. The
   operator chat gets a Telegram alert for it, written when an API starts and at most once a day; it is not a daily reminder.
3. `GET /api/v1/platform/tenants/{tenant_id}/sms` shows `"mode": "allowlist"` for the business. Any other business shows `sink`.
4. Switch the business on: the same `PUT` ("Switch a tenant on" below has the command) with `"enabled": true` and the cap,
   and its administrator switches SMS on in the SMS settings.

### Test with our own number

1. As the business's administrator, Staff, SMS, Wording: send a test message to our own number. The answer is "Sent to ..."
   and the phone gets `TEST: ...`. The same to any other number is "Recorded by the test sink".
2. `SELECT created_at, tenant_id, provider, status, failure_reason, cost_raw FROM sms_deliveries ORDER BY created_at DESC LIMIT 10;`
   shows `egosms`, `sent` and a cost. Compare the cost with the provider's dashboard, and set the delivery report address
   ("Delivery reports" below) if you want `delivered`.
3. While the audience is `allowlist`, the business's customers get nothing: their messages are recorded `sunk`.

### Open it to the business's customers

1. In the sending window, not at night: the nightly reminders wait in the queue until the window opens, and this drops them.
2. With the three steps of "Apply a change of `.env`", change **both** lines in the copy: `BMS_SMS_NAMED_AUDIENCE=customers` and
   `BMS_SMS_ALLOWLIST=` (empty). With only one of them changed the API does not start, for anyone, so check both before step 3. The log
   now says `to their customers`, and the `GET` shows `"mode": "live"`.
3. Messages queued before that are dropped (`backlog_dropped`), and "send again" does not bring them back. Tell the business
   that texts go from this moment.
4. Test messages are no longer sent for this business (`live_mode_preview_only`); put both lines back to test again.
5. Check that nobody else reached the provider; every row must be a business on the list:
   `SELECT tenant_id, provider, count(*) FROM sms_deliveries WHERE created_at > now() - interval '1 day' AND provider <> 'sink' GROUP BY 1, 2;`

Adding or removing a business, a change of the audience, the allow-list or the provider: the same three steps.
Each time every queued SMS row is dropped, also of the businesses already on the list, so do it in the sending window and at a quiet moment.
Test a new business with the audience `allowlist` first; it narrows **every** listed business meanwhile.

### Switch off

- **One business, at once and without touching the host**: the `PUT` with `{"enabled": false, "daily_cap": <n>}`
  (both fields are required; keep the cap it has). Its queued rows are refused. In a hurry
  do this first, for each business on the list.
- **Everything**: with the three steps of "Apply a change of `.env`". In the copy set `BMS_SMS_MODE=` (empty, the sink). If
  `BMS_SMS_EGOSMS_BASE_URL` holds the live host, empty it in the same edit: **with it set the API does not start in any other mode**. The
  list, the audience and the allow-list may stay. If step 3 says `NOT APPLIED`, sending goes on: use the `PUT` above.

  The log line must say `mode=sink`. The queued rows are recorded `sunk`; no phone gets them. If it stays off, take the live key
  out of `.env` too.

### Rolling back the release

A release from before `V190` does not start with `BMS_SMS_MODE=named`. Switch everything off as above, see `mode=sink`,
then roll back. An automatic rollback cannot do that for you: if one leaves the API down with `BMS_SMS_MODE is not one of`,
empty the mode with the three steps of "Apply a change of `.env`". To go forward again, start at "Switch on": the messages queued meanwhile are dropped.

### With Africa's Talking

`BMS_SMS_PROVIDER=africastalking`, `BMS_SMS_AT_USERNAME=<the live account>`, `BMS_SMS_AT_API_KEY=<its key>`, `BMS_SMS_AT_BASE_URL=`
(its live host in this mode) and `BMS_SMS_EGOSMS_BASE_URL=`. To switch off, empty `BMS_SMS_AT_USERNAME` together with the mode: in
every other mode the API refuses to start with an account other than `sandbox`.

## Production

1. Create the provider account and API key with Africa's Talking. Put `BMS_SMS_PROVIDER=africastalking`,
   `BMS_SMS_AT_USERNAME`, `BMS_SMS_AT_API_KEY` in `/opt/bms/.env` (mode 600). Leave `BMS_SMS_AT_BASE_URL` empty:
   production defaults to the live host. For EgoSMS: `BMS_SMS_PROVIDER=egosms`, `BMS_SMS_EGOSMS_USERNAME`,
   `BMS_SMS_EGOSMS_API_KEY` (its dashboard, Settings, API Settings), and `BMS_SMS_EGOSMS_BASE_URL` empty.
2. Pilot check first: `BMS_SMS_MODE=allowlist` with `BMS_SMS_ALLOWLIST=` the numbers of the people running the
   check. Switch one tenant on, make a deposit, confirm exactly those numbers receive it and the delivery row
   shows `sent` with a cost.
3. Go live: `BMS_SMS_MODE=live`, restart. **Moving from `off` or `sink` to a sending mode drops every SMS row
   still queued** (status `failed`, `backlog_dropped`), so switching on never releases old receipts. That is
   by design; tell the tenant.
4. Set `BMS_SMS_PLATFORM_DAILY_CAP` (default 2000 a business day, all tenants). Rows over it are held, not lost.
5. Sender name: an alphanumeric sender id needs registration with the provider and the networks and takes
   weeks; until then the provider's shared sender is used. Once registered, approve it for the tenant (next
   section, "Approve a sender id").

## Switch the provider

Both ways are the same: one variable and a restart. No code and no database step. Queued rows wait
through the restart; a message being sent at that moment is recorded `unknown` and never sent again by the machine.

From Africa's Talking to EgoSMS:

1. Check that `BMS_SMS_EGOSMS_USERNAME` and `BMS_SMS_EGOSMS_API_KEY` are in `/opt/bms/.env` and the account has credit.
2. Check the sender ids. A tenant's approved sender id is sent to whichever provider is in use, so it must be registered with
   EgoSMS too (3 to 11 letters and digits). If it is not, withdraw it first ("Approve a sender id"): messages then go from the
   provider's default sender.
3. Set the EgoSMS delivery report address in its dashboard ("Delivery reports" below).
4. Set `BMS_SMS_PROVIDER=egosms`. Leave `BMS_SMS_MODE` as it is: going through `off` or `sink` would drop the queued rows.
5. Restart the API. The log line reads `SMS channel: environment=production mode=live provider=egosms credentials=set`.
   `credentials=unset` means a value is missing: the channel is off and rows wait.
6. Check the next message: `SELECT created_at, provider, status, failure_reason, cost_raw FROM sms_deliveries ORDER BY
   created_at DESC LIMIT 5;` as `bms_owner` shows `egosms`, `sent` and a cost, and later `delivered`.

**Rolling back the release.** A release from before EgoSMS (before migration `V189`) refuses to start, in every mode, while
`BMS_SMS_PROVIDER=egosms` is set, and an automatic rollback uses the same `.env`. So:

- Set `egosms` only once a release that has it is live and healthy, never in the same step as deploying it.
- Before a manual rollback to an older release, first set `BMS_SMS_PROVIDER=africastalking`, or empty if that account is not
  ready (SMS is then off and rows wait), and leave `BMS_SMS_MODE` as it is. Then roll back.

Back to Africa's Talking: the same steps with `BMS_SMS_PROVIDER=africastalking`, its `BMS_SMS_AT_USERNAME` and
`BMS_SMS_AT_API_KEY`, and the sender ids registered there. The log line then reads `provider=africastalking`.

After a switch, rows that were waiting go through the new provider. Leave the old provider's delivery report address set for a
few days: reports for the messages it sent still arrive and are still read, whichever provider sends now. A row left `unknown` by
the old provider is looked up in the old provider's dashboard.

## Switch a tenant on, and set its cap (operator only)

SMS is off for a tenant until the operator turns it on; the tenant admin cannot, and cannot raise the cap
(no endpoint, no table grant, and the database function refuses a tenant transaction).

```
PUT /api/v1/platform/tenants/{tenant_id}/sms        (platform console, permission platform.tenants.manage)
{ "enabled": true, "daily_cap": 500 }
GET /api/v1/platform/tenants/{tenant_id}/sms        (platform.tenants.read)  -> enabled, daily_cap, used_today, platform_daily_cap, mode
```

There is no screen for it. The access token is the part after `Bearer ` in the `Authorization` header of any `/api/v1/platform/` request of
the operator portal (the browser's developer tools, Network), and it is valid for 15 minutes: after a 401, take a new one. In `bash` on your own machine, read it first, so that it is
neither shown nor in the shell history:

```bash
read -rs TOKEN
```

Paste the token and press Enter, then:

```bash
printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" | curl --config - -sS -X PUT \
  "https://<BMS_PLATFORM_HOST>/api/v1/platform/tenants/<tenant_id>/sms" \
  -H 'Content-Type: application/json' -d '{"enabled": true, "daily_cap": <n>}'
```

The answer shows `enabled` and `daily_cap` as they are now. `unset TOKEN` when you are done.

While a tenant is off, no SMS row is written for it at all. Every change is in the platform audit log
(`platform.sms.controls_changed`, with before and after).

How the cap behaves (a business day is Africa/Kampala): reminders and arrears notices over the cap wait for
the next day's window; receipts and payment links may go to twice the cap; beyond that, or over the platform
ceiling, a row is held and retried every hour until it expires (one hour for a receipt). Nothing over a cap
is sent. The operator gets a Telegram alert at 80 percent and when a cap is reached (once a day per scope).

## Approve a sender id (operator only)

A tenant administrator cannot type a sender name: it can only choose one you approved for that tenant, so register
the name with the provider and the networks first (3 to 11 ASCII letters and digits, at least one letter, no
spaces). An id belongs to one tenant at a time, compared without case; a second tenant asking for it gets
409 `sender_id_taken`.

```
PUT    /api/v1/platform/tenants/{tenant_id}/sms/sender-ids/{sender_id}   (platform.tenants.manage)  approve
DELETE /api/v1/platform/tenants/{tenant_id}/sms/sender-ids/{sender_id}   (platform.tenants.manage)  withdraw
GET    /api/v1/platform/tenants/{tenant_id}/sms/sender-ids               (platform.tenants.read)    list
```

Both changes are in the platform audit log (`platform.sms.sender_id_approved`, `platform.sms.sender_id_withdrawn`).
Withdrawing takes effect on the next message: it goes from the shared sender, the tenant's settings keep the name and
show it as withdrawn, and nothing needs editing. Nothing about the name reaches the provider except the `from` (EgoSMS: `senderid`) of the
message, and only while the id is approved.

## What a tenant admin can change

Staff area, SMS (`/staff/sms`; the tenant administrator, who holds `core.settings.manage`):

- **The tenant's own switch.** SMS needs this switch as well as yours, and it is off for every tenant. The
  administrator reads a notice (every message costs money, it goes only to a member's own phone, the platform caps the
  volume) and ticks that they accept it; the version of the notice, who and when are recorded. **A tenant you switched
  on before this release is off until its administrator does this once**, so tell them. Switching on drops that
  tenant's queued SMS rows (`backlog_dropped`).
- **Sender name**, from the approved list above, or the shared sender.
- **Sending window**, Africa/Kampala, at least 60 minutes inside 06:00 to 21:00 (default 08:00 to 20:00). It applies to
  reminders and arrears notices, never to receipts. The limits cannot be set aside.
- **Daily and monthly caps**, which they can lower under your cap (and 31 times it for a month), never raise. **0 stops
  every message**, receipts included; an empty box means no cap of their own. The lower of their cap and yours applies on
  every message.
- **Balance in savings receipts** (`include_balance`, default off): whether the default receipt carries the account
  balance. Off by default because on a phone a household shares, a balance tells everyone what a member holds. Wording a
  tenant writes itself never carries a balance.
- **Wording** (`/staff/sms/wording`): their own words per event from a fixed list of placeholders, previewed with sample
  data (encoding, segments, a cost estimate from their own last 30 days). A **test message** goes only to the sink or to
  a number on `BMS_SMS_ALLOWLIST`: in `live` mode none is sent (the preview is the test), in `off` none, in `sink` it is
  recorded, in `allowlist` only a listed number gets it (on staging in `named`: for a named business while the audience is `allowlist`), and only while SMS is on for the platform and the business, the number
  is not on the opt-out list and the caps are not reached; such a test is written to the delivery log and counts against the caps.
- **No texts to** (the opt-out list, `/staff/sms/opt-outs`, and on a member's own page): numbers shown masked, add one, paste up to 2000
  (checked first), lift one. Lifting is the business administrator's: it asks for a reason (3 to 200 characters, kept in the
  audit row) and a confirmation, and so does narrowing "every message" to "reminders" for a member or a number; other staff can only stop
  more. A member's opt-out follows the member to any number; a number added here blocks that number
  whoever the message is about.

The old flat settings `sms_sender_name`, `sms_window_start`, `sms_window_end` and `sms_include_balance` of
`PATCH /api/v1/settings` are gone (400); migration `V52` copied a tenant's window and balance values into the group once.

## Which events send a message (issue #221)

With both switches on a tenant's members get a text for: a loan disbursed, a repayment received (amount, date and
receipt number), a loan fully paid, a savings deposit and withdrawal, an investment funded, an investment about to mature
(a reminder, so held for the sending window) and a payout of an investment (a return, the maturity payout, an early
withdrawal). Rules to tell a tenant who asks:

- The message goes to the member's own primary phone only, never a next of kin or a guarantor, and only when that
  number is one we can read without guessing (see Numbers). A member without one simply gets no text; the money is
  recorded all the same.
- **A reversal sends no correction.** Telling a member about a correction is the cashier's word. But the reversal
  withdraws the message of the entry it reverses if that message is still waiting (it marks it failed
  `cancelled_reversed` and clears the amount and receipt number), so a receipt for an entry made on the wrong account
  does not reach the wrong person; a message the sender has already taken may be at the provider and cannot be recalled.
- Only what staff do sends a message. The fabricated seed and the data import commands never text a member.
- **Load a register (an import of old loans, repayments, deposits or investments) before switching SMS on.** If the
  data goes in through the staff screens or the API after SMS is on, each request must carry `notify_member: false`
  (the import scripts do). **Only a business administrator may send `notify_member: false`**: from anyone else the request
  is refused with 403 and nothing is recorded, so a cashier cannot take money out of an account and leave the member in the
  dark; run an import as an administrator. Without the flag every entry dated within `BMS_SMS_EVENT_MAX_AGE_DAYS` (default 3) days texts the
  member. An entry dated further back is never texted, whatever the request says. An investment recorded with the flag
  false is never reminded of its maturity either (it remembers the choice, and a rollover inherits it); one recorded with
  it true is reminded, even if its funding date is old, because the reminder is about a future date. When the release with
  this feature is deployed, every investment that already exists is marked not to be reminded unless staff funded it in the
  last 3 days, so switching SMS on afterwards reminds no investor of the register you loaded; to have one reminded, fund it
  through the staff screens (or ask for its flag to be set).
- The balance is in a loan receipt (and a savings receipt) only when the tenant switched `include_balance` on, and
  never in wording the tenant wrote itself.
- A message is written with the money, so a payment that is rolled back sends nothing and the same payment sent twice
  sends one message. If the provider is down, the payment is not affected: the message waits in the outbox, is retried
  after 1 and 5 minutes, and a receipt that is an hour old is dropped (`expired`) rather than sent late.
- Over a cap a receipt is held, not sent, and expires after the hour: a tenant that reaches its cap early in the day
  loses the receipts after twice the cap. Watch the 80 percent alert and raise the operator's cap before it bites.
- To find what happened to one payment: the outbox row key ends with the transaction id and the member id
  (`sms:<template>:<tenant>:<transaction>:<member>`, for savings receipts too), and `sms_deliveries` has the status, segments and
  cost of the row with the same outbox id. Numbers and texts are in neither.

## Numbers

A message goes only to a number we can read without guessing: `+256 7XX XXX XXX`, `2567XXXXXXXX` or
`07XXXXXXXX`. A bare 10 digit foreign number, a number of another country, anything with stray digits is
refused (`invalid_phone`) and never reaches the provider. Fix the member's number rather than the check.

## Reading the log

`sms_deliveries` holds one row per message: masked recipient, a keyed hash (for the opt-out), segments, the
provider's cost parsed to minor units with the raw string, status and reason. Statuses: `queued` (in flight),
`sent`, `delivered`, `undelivered` (set by the provider's delivery reports, below; a row stays `sent` until one
arrives), `failed` (a clean
failure, retried at once, after 1 and after 5 minutes), `rejected` (the provider or we said no for good),
`blocked_optout`, `sunk`, `unknown`. The log is kept 13 months. Numbers and message texts are not in it and not
in any log line.

## Delivery reports (issue #215)

The provider tells us whether each message reached the phone by posting a delivery report to the callback host. Until this
is set up every sent message stays `sent` in the log; nothing else depends on it.

1. Make a token: `openssl rand -hex 32` (64 characters; anything under 32 is treated as unset). Put it in `/opt/bms/.env` as
   `BMS_SMS_CALLBACK_TOKEN=<token>` (mode 600, never in git or a ticket) and restart the API. Unset, the address answers 404.
2. The address is `https://<BMS_CALLBACK_HOST>/api/v1/channels/sms/africastalking/delivery-reports/<token>`. The Caddyfile
   already forwards `/api/v1/channels/*` on the callback host; on staging the tunnel must expose the callback host.
   For EgoSMS it is `https://<BMS_CALLBACK_HOST>/api/v1/channels/sms/egosms/delivery-reports/<token>`, with the same token.
   Both addresses work at the same time, whichever provider sends.
3. In the Africa's Talking dashboard (sandbox account on staging, the live account in production), set the SMS delivery
   reports callback URL to that address and save (the menu's exact name is the provider's; confirm it on the sandbox first). For EgoSMS, set the webhook URL in its dashboard to the EgoSMS address.
4. Check: send one message (a test message on staging, or the pilot check in `allowlist` mode in production), wait a minute,
   then as `bms_owner`:
   `SELECT status, failure_reason, updated_at FROM sms_deliveries ORDER BY created_at DESC LIMIT 5;` shows `delivered` or
   `undelivered`, and `SELECT day, outcome, hits FROM sms_report_counters ORDER BY day DESC, outcome;` shows `moved`.
   The sandbox simulator may report only some statuses; `unknown_id` there means the report named a message this
   environment never sent. EgoSMS documents only the word `Success`: any other word is counted `unknown_status_egosms` and leaves the
   row `sent`; tell the developers, with the word from the provider's dashboard, so it can be mapped.
5. Edge rules (chapter 9 section 9.13): add the provider's published source addresses to the proxy allow-list for this
   path where it publishes them, and keep the path token out of the proxy access log.

Rotate the token yearly, on staff change and after any exposure: make a new one, update the dashboard of every provider that has
the address first, then `/opt/bms/.env`, then restart. Reports sent with the old token in between are refused (404, counted `bad_token`) and
leave those rows `sent`; that is harmless.

The month's use per business is the report **SMS use** (`core.sms_usage`) in the business's Reports, for anyone holding
`core.reports.financial`: messages, delivered, not delivered, segments and the recorded cost per month and event. It is
offered to a business with SMS on or with SMS history.

## Key rotation

Yearly, on staff change, and after any suspected exposure: create a new key with the provider, replace
`BMS_SMS_AT_API_KEY` (EgoSMS: `BMS_SMS_EGOSMS_API_KEY`) in `/opt/bms/.env`, restart the API (the adapter reads it at start), send one test message
in `allowlist` mode, then revoke the old key. A rotated-out key shows as `provider_auth_failed` in the outbox
(clean failures, retried, then `failed`).

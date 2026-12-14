# Runbook: demo tenant: create, reset, rotate login

**Requirements:** FR-DEMO-01 to FR-DEMO-06 (issue #1106) · **Decision:** ADR-163 · **Design:** SDD chapter 3 section 3.38,
chapter 6 (`tenants.is_demo`, `app_demo_reset_wipe`), chapter 7 section 7.11.4, chapter 8 sections 8.3 and 8.4

The demo business is a fabricated retail shop, **Demo Shop**, that clients share with the people they market the app to. A
visitor opens its address, sees the shared login on the sign-in page, signs in at once and can sell, buy stock and look at the
stock and money pages. It cannot manage staff, change settings, change the login's password or email, turn on two-step sign-in,
or send any message. Every night at 02:00 Africa/Kampala it goes back to the same Demo Shop.

On staging it is the business `demo` at `https://demo-bms-staging.rincoltech.com`. Never create it on production.

## What it uses

| Piece | Where |
|---|---|
| The flag that makes a business the demo one | `tenants.is_demo`, set only by `deploy/sql/create-demo-tenant.sql` as `bms_owner` |
| The reset | `java -jar bms-api.jar reset-demo --tenant demo` (the API image's command, run with `docker compose run`) |
| The nightly timer | `deploy/systemd/bms-demo-reset.service` and `bms-demo-reset.timer` (02:00 Africa/Kampala) |
| The demo login's email | `BMS_DEMO_LOGIN_EMAIL` in `/opt/bms/.env`; empty means `demo@example.com` |
| **The demo login's password** | **`BMS_DEMO_LOGIN_PASSWORD` in `/opt/bms/.env`** (mode 600), at least 12 characters, never in the repository |
| Ask BMS for the demo (optional) | the demo's tenant id in `BMS_HELP_ASK_TENANTS`; its own cap `BMS_HELP_ASK_DEMO_DAILY_QUESTIONS` (20 when empty) |
| The log of each reset | `/opt/bms/state/demo-reset.log` (its last 5000 lines are kept) |
| The result of the last reset | `/opt/bms/state/last_demo_reset_ok` or `last_demo_reset_error`, which `monitor.sh` alerts on (a failure at once, no good reset for 26 hours) |

The password is shown on the demo business's sign-in page by design: anyone may use it, and it opens only fabricated data. Do
not reuse it anywhere else. Every name, item, price and phone number in the demo is made up (the help videos' Demo Shop, ADR-162).

## 1. Create the demo business (once)

On the staging host, as the `bms` user, after a release that holds migration `V168` is deployed:

1. **Choose the password and put it in the environment.** Make a new random password of 16 characters or more, for example
   `openssl rand -base64 18`, and add to `/opt/bms/.env`:

   ```bash
   BMS_DEMO_LOGIN_PASSWORD=<the password you made>
   # optional; empty means demo@example.com
   BMS_DEMO_LOGIN_EMAIL=
   ```

   Then restart the API so it reads them (the sign-in hint needs them):

   ```bash
   cd /opt/bms
   docker compose --project-name bms -f compose.yml up -d api
   ```

2. **Create the business** (idempotent: a second run changes nothing; a slug taken by a business that is not the demo stops it
   and changes nothing):

   ```bash
   cd /opt/bms
   docker compose --project-name bms -f compose.yml exec -T postgres \
     psql -v ON_ERROR_STOP=1 -U bms_owner -d bms -v slug=demo -f - < sql/create-demo-tenant.sql
   ```

   It prints `created demo tenant demo tenant_id=<id>`. Keep the id for Ask BMS (section 5).

3. **Fill it** with the first reset:

   ```bash
   cd /opt/bms
   docker compose --project-name bms -f compose.yml run --rm --no-deps \
     -e JAVA_TOOL_OPTIONS='-XX:MaxRAMPercentage=50 -XX:+UseSerialGC -XX:TieredStopAtLevel=1' \
     api reset-demo --tenant demo
   ```

   It prints `reset-demo: tenant demo, <n> rows cleared, Demo Shop seeded, sign in as demo@example.com`, then the import report:
   `result: ok`, `anomalies (0)` and `balances checksum: ... match=yes`.

4. **Make the address reachable**: the DNS record and the tunnel route of `demo-bms-staging.rincoltech.com`, the same way as
   any tenant host (`docs/runbooks/onboard-tenant.md`, "Make the tenant host reachable", the manual steps). Then:

   ```bash
   curl -s https://demo-bms-staging.rincoltech.com/version
   curl -s https://demo-bms-staging.rincoltech.com/api/v1/branding
   ```

   The branding answer has `"demo_business":true` and `"demo":{"email":"demo@example.com","password":"..."}`.

5. **Install the nightly timer** (section 2).

6. **Check in a browser**: open the address on a phone. The sign-in page shows the demo login and **Use the demo login**; sign in;
   the line "Demo shop. Anything you do is cleared every night." shows under the bar; Sell, Buy stock, My stock and the money
   pages open; inviting someone on Users or saving a setting answers "The demo shop cannot do this."

## 2. Install the nightly reset (once)

The unit files arrive with each release in `/opt/bms/systemd/`. As root:

```bash
cd /opt/bms
install -m 644 systemd/bms-demo-reset.service systemd/bms-demo-reset.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now bms-demo-reset.timer
systemctl list-timers 'bms-demo-*'
```

The timer runs at 02:00 Africa/Kampala whatever the host's zone, after the 01:15 backup, and a reset missed while the host was off
runs at the next boot. The unit resets the business `demo` and loads no environment file of its own: compose reads
`/opt/bms/.env` for the password exactly as it does for the API, so the reset sets the password the sign-in page shows.

Run it once by hand to see it work: `sudo systemctl start bms-demo-reset.service`, then
`tail -n 30 /opt/bms/state/demo-reset.log`.

## 3. Reset by hand

Any time, for example after a visitor left the shop in a mess, or after a failed night:

```bash
sudo systemctl start bms-demo-reset.service && tail -n 30 /opt/bms/state/demo-reset.log
```

or the `docker compose ... run ... api reset-demo --tenant demo` command of section 1 step 3. Running it twice gives the same
shop. Everyone signed in is signed out (their sessions are cleared with the rest), and every file of the demo business is
deleted from object storage (the output says how many). Visitors cannot upload files or send feedback on the demo.

The reset holds one database connection for its whole run (the lock that keeps a second reset out) and uses others for its
work, so never run it with `BMS_DB_POOL_SIZE` below 3; the default of 10 is fine.

Exit status: 0 reset; 1 refused or failed (the reason is printed after `reset-demo refused:`); 2 a usage error.

| Refusal | Meaning and fix |
|---|---|
| `BMS_DEMO_LOGIN_PASSWORD is not set (12 characters or more)` | Set it in `/opt/bms/.env` (section 1 step 1) |
| `BMS_DEMO_LOGIN_PASSWORD is too weak: ...` | Make a longer, less common password |
| `tenant <slug> is not the demo business; reset refused` | The slug names a client's business. Nothing was touched. Check the slug |
| `Tenant <slug> does not have the retail module on.` or not found | Wrong slug, or the demo was never created (section 1) |
| `another reset-demo is running; try again when it ends` | The timer and a run by hand met: wait for the other to finish (`tail -f /opt/bms/state/demo-reset.log`) |
| `the demo reset is stuck on N table(s) still referenced` | A new table keeps a row the wipe cannot delete: open an issue; nothing was deleted |
| `the Demo Shop import failed; run reset-demo again` | The import report follows. The demo is half seeded until the next reset, which starts again from the wipe |
| `the demo business lives on staging only` | `BMS_ENVIRONMENT` is production. Never run it there |

## 4. Rotate the login's password

Do it when the password was shared somewhere it should not be, or on a schedule you choose:

1. Make a new password (section 1 step 1) and replace `BMS_DEMO_LOGIN_PASSWORD` in `/opt/bms/.env`.
2. Restart the API so the sign-in page shows the new one:
   `docker compose --project-name bms -f compose.yml up -d api`.
3. Reset by hand (section 3). The reset makes the login again with the new password and signs everyone out. Until it runs, the
   old password still signs in and the page already shows the new one, so do steps 2 and 3 together.
4. Check: `curl -s https://demo-bms-staging.rincoltech.com/api/v1/branding` shows the new password, and signing in with it works.

To change the email, set `BMS_DEMO_LOGIN_EMAIL` instead and do the same steps. A visitor cannot change either: the demo refuses
password resets, two-step sign-in and contact changes.

Wrong passwords never lock the demo login (anyone can read its password); the per-IP limit of failed sign-ins still applies.

## 5. Ask BMS on the demo (optional)

Ask BMS stays off for the demo until you turn it on (`docs/runbooks/ask-bms.md`): add the demo's tenant id (section 1 step 2, or
`SELECT id FROM tenants WHERE slug = 'demo'` as `bms_owner`) to `BMS_HELP_ASK_TENANTS`, and restart the API. The demo then has
its own daily cap of questions sent to the providers, `BMS_HELP_ASK_DEMO_DAILY_QUESTIONS` (20 when empty, never above
`BMS_HELP_ASK_DAILY_QUESTIONS`); past it the matching articles are shown. The per person hourly limit stays as for every business.

## 6. What the demo never does

- It sends nothing: no email, SMS, push or Telegram is queued for the demo business, whatever a visitor types.
- The reset touches only the business flagged `is_demo`: the command checks it, and the database function refuses any other
  business whatever calls it. A client's business is never wiped.
- A demo session is refused on every other business's address, as every session is.

## 7. Remove the demo

Stop the timer first: `sudo systemctl disable --now bms-demo-reset.timer`. Then suspend the business from the platform console (it
keeps its rows), remove its DNS record and tunnel route, and take `BMS_DEMO_LOGIN_PASSWORD` out of `/opt/bms/.env`.

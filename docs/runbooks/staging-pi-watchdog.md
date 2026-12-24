# Runbook: the staging Pi restarts itself, and the offline alert

**Applies to:** staging only · **Decision:** ADR-225 · **Design:** `docs/sdd/09-infrastructure-design.md` sections 9.11 and 9.13 ·
**Issue:** #1483

| Piece | Runs on | What it does |
|---|---|---|
| `pi-net-watchdog` (service) | The staging Pi | Opens the public `/version` page every 30 seconds. After 5 minutes without a 200 it restarts the Pi. Not in the first 10 minutes of uptime, not before an hour of uptime after its own restart, and it waits up to 15 minutes for a running release |
| `pi-online-alert` (service and timer) | Another server, away from the home site | Checks the same page each minute. Sends the owner one WhatsApp message after 10 minutes offline, and one when it is back |

The files are in `deploy/pi-watchdog/`. A release does not install or update them: do it by hand, from a checkout of `main`.

## 1. Install or update on the Pi

From the checkout:

```bash
scp deploy/pi-watchdog/pi-net-watchdog.sh deploy/pi-watchdog/pi-net-watchdog.service <user>@<staging-host>:/tmp/
```

On the Pi:

```bash
sudo install -m 755 /tmp/pi-net-watchdog.sh /usr/local/sbin/pi-net-watchdog
sudo install -m 644 /tmp/pi-net-watchdog.service /etc/systemd/system/pi-net-watchdog.service
sudo systemctl daemon-reload
sudo systemctl enable pi-net-watchdog
sudo systemctl restart pi-net-watchdog
```

Check that it works:

```bash
systemctl is-active pi-net-watchdog                  # active
journalctl -u pi-net-watchdog -n 5 --no-pager        # "watching https://... may restart after 300s without an answer ..."
```

To see the decision without a restart, run a second copy by hand with an address that never answers. `DRY_RUN=1` prints the line and
stops, and restarts nothing. Keep both `DRY_RUN=1` and the `STATE` folder of its own. The line comes after about 10 seconds if the Pi
has been up for more than 10 minutes:

```bash
sudo env DRY_RUN=1 STATE=/tmp/pi-net-watchdog-try URL=https://nothing.invalid/ FAIL_FOR=10 EVERY=5 /usr/local/sbin/pi-net-watchdog
```

## 2. Install or update the alert

From the checkout:

```bash
scp deploy/pi-watchdog/pi-online-alert.* <user>@<alert-server>:/tmp/
```

On the alert server, as root:

```bash
# First time only: the settings file. Never copy the example over a filled one.
[ -e /etc/pi-online-alert.env ] || install -m 600 /tmp/pi-online-alert.env.example /etc/pi-online-alert.env
```

Fill in `/etc/pi-online-alert.env`: `ALERT_TO` (who gets the message), `BRIDGE` (the send address of the WhatsApp bridge) and `TZ`
(the time zone of the clock in the message). Never commit the filled file, and never paste it in an issue or a pull request. Then:

```bash
install -d -m 755 /opt/scripts
install -m 755 /tmp/pi-online-alert.py /opt/scripts/pi-online-alert.py
install -m 644 /tmp/pi-online-alert.service /tmp/pi-online-alert.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now pi-online-alert.timer
```

**Fill in the settings file before the new script and service are in place.** Without it each run fails and no message can come.

Check that it works:

```bash
systemctl start pi-online-alert.service && journalctl -u pi-online-alert.service -n 5 --no-pager    # "online"
systemctl list-timers pi-online-alert.timer                                                          # next run within a minute
```

To test the message itself, run it once by hand with a wrong address, no waiting time and a state file of its own. This really sends
one "offline" message, so tell the owner first:

```bash
( set -a; . /etc/pi-online-alert.env
  URL=https://nothing.invalid/ AFTER=0 STATE=/tmp/pi-online-alert-try/state.json python3 /opt/scripts/pi-online-alert.py )
rm -r /tmp/pi-online-alert-try
```

## 3. Read the history

| Question | Where |
|---|---|
| When did the Pi restart itself, and did the router answer? | `cat /var/lib/pi-net-watchdog/history.log` on the Pi. One line for each restart of its own; the file is not there before the first one |
| What has the watchdog seen? | `journalctl -u pi-net-watchdog --no-pager` on the Pi: "no answer", "answers again after", "a release is running" |
| Is the Pi online now, seen from outside? | `cat /var/lib/pi-online-alert/state.json` on the alert server. `since` is there only while it is offline, `told` when the message went out |
| Did a message fail? | `journalctl -u pi-online-alert.service` on the alert server: "send failed" |

The time in `history.log` can be wrong when the Pi started without internet.

A line says "router does not answer": the Pi had lost the home network. "Router answers": the home internet, the tunnel, Cloudflare or
the API was the cause.

## 4. When the message comes

1. Wait for "back online" if the home internet is known to be down. The Pi restarts about once an hour until the site answers.
2. Check the power of the Pi and the home internet.
3. If the Pi can be reached and only the site is down, follow `monitoring-and-alerts.md` section 3, `site`. The message says
   "your Pi is offline" in that case too, because it only sees the public page.

CI jobs that ran on the Pi and died without a reason: look in `history.log` for a restart at that time, and run them again.

## 5. Pause for planned work

Before work that stops the site for 5 minutes or more:

```bash
sudo systemctl stop pi-net-watchdog            # on the Pi; it starts again at the next boot
sudo systemctl stop pi-online-alert.timer      # on the alert server, as well when the work takes 10 minutes or more
```

Start both again when done, with `start` in the place of `stop`.

## 6. Undo

```bash
sudo systemctl disable --now pi-net-watchdog           # on the Pi
sudo systemctl disable --now pi-online-alert.timer     # on the alert server
```

To remove them, also delete the unit files and the two programs, run `systemctl daemon-reload`, and delete
`/var/lib/pi-net-watchdog`, `/var/lib/pi-online-alert` and `/etc/pi-online-alert.env`.

## 7. Tests

`bash deploy/tests/pi-net-watchdog-test.sh` and `python3 deploy/tests/pi-online-alert-test.py`. They use stubs and a web server on the
same machine, so they never restart a machine and never message anyone. CI runs both on every pull request that changes code.

#!/usr/bin/env python3
"""Runs every minute on a server that is not the staging Pi. Tells the owner on WhatsApp when the staging site has not
answered for 10 minutes, and once more when it is back. The Pi restarts itself after 5 minutes (pi-net-watchdog), so a
message means the restart did not cure it.

The recipient and the bridge come from /etc/pi-online-alert.env (pi-online-alert.env.example), never from this file.
Runbook: docs/runbooks/staging-pi-watchdog.md. Off: systemctl disable --now pi-online-alert.timer"""
import json, os, sys, time, urllib.request

URL = os.environ.get("URL", "https://demo-bms-staging.rincoltech.com/version")
STATE = os.environ.get("STATE", "/var/lib/pi-online-alert/state.json")
BRIDGE = os.environ.get("BRIDGE", "")
TO = os.environ.get("ALERT_TO", "")
AFTER = int(os.environ.get("AFTER", "600"))


def answers():
    for _ in range(2):
        try:
            req = urllib.request.Request(URL, headers={"User-Agent": "uptime-check"})
            with urllib.request.urlopen(req, timeout=12) as r:
                if r.status == 200:
                    return True
        except Exception:
            pass
        time.sleep(3)
    return False


def send(text):
    body = json.dumps({"recipient": TO, "message": text}).encode()
    try:
        req = urllib.request.Request(BRIDGE, body, {"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=20) as r:
            return bool(json.load(r).get("success"))
    except Exception as e:
        print("send failed:", e)
        return False


def clock(t):
    return time.strftime("%-I:%M %p %Z", time.localtime(t))


def main():
    for name, value in (("ALERT_TO", TO), ("BRIDGE", BRIDGE)):
        if not value or "<" in value:
            sys.exit(name + " is not set: fill in /etc/pi-online-alert.env")
    try:
        with open(STATE) as f:
            s = json.load(f)
    except Exception:
        s = {}
    now, ok = time.time(), answers()
    if ok:
        # A message that could not be sent leaves the state as it is, so the next run tries again.
        if s.get("told") and not send(
            "Your Pi is back online. It was off for %d minutes." % round((now - s["since"]) / 60)
        ):
            return
        s = {}
    else:
        s.setdefault("since", now)
        if not s.get("told") and now - s["since"] >= AFTER:
            s["told"] = send(
                "Your Pi is offline since %s, so the BMS test site is not opening. It tries to restart itself. "
                "If this lasts, check its power and the home internet." % clock(s["since"])
            )
    s["checked"] = now
    s["online"] = ok
    os.makedirs(os.path.dirname(STATE), exist_ok=True)
    with open(STATE + ".new", "w") as f:
        json.dump(s, f)
    os.replace(STATE + ".new", STATE)
    print("online" if ok else "offline for %ds" % (now - s["since"]))


if __name__ == "__main__":
    main()

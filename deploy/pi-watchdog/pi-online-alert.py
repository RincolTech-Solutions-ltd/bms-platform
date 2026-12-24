#!/usr/bin/env python3
"""Runs every minute on a server that is not the staging Pi. Tells the owner on WhatsApp when the staging site has not
answered for 10 minutes, and once more when it is back. The Pi restarts itself after 5 minutes (pi-net-watchdog), so a
message means the restart did not cure it.

A try is written down before the message goes out, so a state that cannot be saved means no message, never one each minute.
After a try that failed, or whose outcome is not known (the bridge answered too late), the next waits 5 minutes, then 10, 20
and so on up to 6 hours: a message may come twice rather than not at all.

The recipient and the bridge come from /etc/pi-online-alert.env (pi-online-alert.env.example), never from this file.
Runbook: docs/runbooks/staging-pi-watchdog.md. Off: systemctl disable --now pi-online-alert.timer"""
import json, math, os, sys, time, urllib.request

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


def read_state(now):
    """The saved state, or an empty one when the file is missing, damaged or not of the shape this script writes."""
    try:
        with open(STATE) as f:
            s = json.load(f)
        times = [s[k] for k in ("since", "tried", "back", "back_tried") if k in s]
        counts = [s[k] for k in ("tries", "back_tries") if k in s]
        fine = (
            all(type(t) in (int, float) and math.isfinite(t) and 0 <= t <= now + 86400 for t in times)
            and all(type(c) is int and c >= 0 for c in counts)
            and ("since" in s or not (s.get("told") or times or counts))
        )
        return s if fine else {}
    except Exception:
        return {}


def save(s):
    try:
        os.makedirs(os.path.dirname(STATE), exist_ok=True)
        with open(STATE + ".new", "w") as f:
            json.dump(s, f)
        os.replace(STATE + ".new", STATE)
    except OSError as e:
        sys.exit("the state cannot be saved, so no message can go out: %s" % e)


def send_when_due(s, now, prefix, text):
    """Sends unless the last try is too recent. True when the bridge said it was sent."""
    tries, tried = s.get(prefix + "tries", 0), s.get(prefix + "tried", 0)
    if tries and 0 <= now - tried < min(300 * 2 ** min(tries - 1, 10), 21600):
        return False
    s[prefix + "tries"], s[prefix + "tried"] = tries + 1, now
    save(s)
    return send(text)


def main():
    for name, value in (("ALERT_TO", TO), ("BRIDGE", BRIDGE)):
        if not value or "<" in value:
            sys.exit(name + " is not set: fill in /etc/pi-online-alert.env")
    now = time.time()
    s, ok = read_state(now), answers()
    if ok and (s.get("told") or s.get("tries")):
        # A try whose outcome is not known may have arrived, so "back" follows any try.
        s.setdefault("back", now)
        if send_when_due(
            s, now, "back_",
            "Your Pi is back online. It was off for %d minutes." % round((s["back"] - s["since"]) / 60),
        ):
            s = {}
    elif ok:
        s = {}
    else:
        # The tries of "back online" stay, so a site that goes up and down does not start the wait again.
        s.pop("back", None)
        s.setdefault("since", now)
        if not s.get("told") and now - s["since"] >= AFTER:
            s["told"] = send_when_due(
                s, now, "",
                "Your Pi is offline since %s, so the BMS test site is not opening. It tries to restart itself. "
                "If this lasts, check its power and the home internet." % clock(s["since"]),
            )
    s["checked"] = now
    s["online"] = ok
    save(s)
    print("online" if ok else "offline for %ds" % (now - s["since"]))


if __name__ == "__main__":
    main()

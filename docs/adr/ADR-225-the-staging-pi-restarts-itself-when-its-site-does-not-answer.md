# ADR-225: The staging Pi restarts itself when its site does not answer, and another server tells the owner

## Status: Accepted

Issue #1483. Builds on ADR-018 (the staging host) and ADR-058 (monitoring and alerts). Staging only; production is not touched.

## Context

The staging host is a Raspberry Pi at a home site. It has been powered on and still off the internet, with the tunnel closed
and no way to reach it, so somebody at the site had to look. In December 2026 the tunnel dropped often, and a network cable is not an
option there. The site has no inbound port, so nothing outside can restart it. The host checks of
ADR-058 run on the Pi itself, so with no internet they cannot send their alert either.

## Decision

1. **The Pi restarts itself.** `pi-net-watchdog` runs on the host as root, outside Docker. Every 30 seconds it opens the public
   `/version` page of staging, with 10 seconds to answer. After 5 minutes without a 200 it restarts the host.
2. **It checks the public address, not the router.** That one check covers the home internet, the tunnel, the proxy and the API. The
   router is only asked so that the history can say whether it answered.
3. **It does not restart in a loop.** It never restarts the host in the first 10 minutes of uptime. After a restart of its own it
   waits until the host has been up for an hour. Both are measured by uptime, because the clock can be wrong until the internet is back.
   - It writes a mark on the disk before a restart, with the id of the boot. The boot that follows takes the mark as its own, so the
     hour counts for that whole boot, however often the service is stopped and started in it.
   - If the mark cannot be written, for example on a disk that went read-only, no boot restarts the host before an hour of uptime.
     One case is left: if the disk can be written again in the boot after such a restart, that boot has no mark and may restart after
     10 minutes. That is one early restart and not a loop, because it leaves a mark.
   - If the restart command fails, the service ends with an error, systemd starts it again and it tries again.
4. **A running release goes first.** While `state/deploy.lock` is held it waits, for 15 minutes at most.
5. **Another server tells the owner.** `pi-online-alert` runs each minute on a cloud server away from the home site. It sends one
   WhatsApp message after 10 minutes without an answer, and one when the site is back. The Pi restarts at 5 minutes, so a message
   normally means that the restart did not help.
   - A try is saved before the message goes out. If the state cannot be saved, no message goes out and the run fails: a message each
     minute is worse than none, and the Pi still restarts itself.
   - After a try that failed, the next one waits 5 minutes, then 10, 20 and so on, up to 6 hours. A try whose outcome is not known (the
     bridge answered too late) counts as failed, so a message may come twice, but it is not lost.
6. **Who gets the message stays out of git.** The recipient and the address of the WhatsApp bridge are in a settings file on that
   server. With no such file the run fails.
7. **Both are installed by hand** from `deploy/pi-watchdog/`, and a release does not carry them. One of them is for a different
   server, and a broken release must not be able to replace the program that rescues the host.

## Alternatives considered

- **Restart only the tunnel or the network.** Gentler, but it needs to know which part failed. A restart covers more cases.
- **The hardware watchdog of the Pi.** It sees a frozen kernel, not a lost connection.
- **The Telegram chat of ADR-058 for the message.** The owner asked for WhatsApp. The Telegram alerts stay as they are.
- **An outside uptime service only.** It can tell somebody, but it cannot restart the Pi.

## Consequences

- Better: a lost connection that a restart cures ends without anybody at the site, and the owner hears about the ones that remain.
- Worse: a restart stops everything on that shared host for a few minutes, the other workloads and any CI job on it included.
- Worse: any cause of no 200 counts. A Cloudflare fault, a home internet fault or an API that is down also restarts the Pi, which
  does not cure it, and the restart comes again about once an hour while it lasts. For the same reason "your Pi is offline" can
  mean that only the site is down.
- Watch for: planned work that stops the site for 5 minutes or more. Stop the watchdog first (runbook, section 5).
- Watch for: the nightly backup and the weekly drill do not hold `state/deploy.lock`, so a restart can cut them off. The host checks
  report a backup or a drill that is missing. An offline drill and an import rehearsal do hold the lock, and are cut off after the
  15 minutes.
- Accepted: both run as root, as they were first installed. The alert does not need it and could get a user of its own later.
- Worse: when the bridge is down for long, the message can come up to 6 hours after the bridge is back.
- Accepted: nothing watches the alert server for this. If it stops, no message comes; the Pi still restarts itself.

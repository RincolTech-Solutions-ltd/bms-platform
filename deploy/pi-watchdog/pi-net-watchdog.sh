#!/usr/bin/env bash
# Restarts this host when the staging site has not answered through the internet for 5 minutes.
# "Answered" means: the public address gives 200 within CHECK_TIMEOUT seconds, so a very slow
# connection counts as failed too. Runs as root from pi-net-watchdog.service, on the host itself.
#
# It never loops: after a restart of its own it leaves the host up for at least AFTER_OWN seconds
# before it may restart it again (a home internet outage is not cured by a restart), and it always
# waits GRACE seconds after any boot so the containers can start. Ages are measured by uptime, not
# the clock, because the clock can be wrong until the internet is back.
set -uo pipefail

URL="${URL:-https://demo-bms-staging.rincoltech.com/version}"
FAIL_FOR="${FAIL_FOR:-300}"
EVERY="${EVERY:-30}"
CHECK_TIMEOUT="${CHECK_TIMEOUT:-10}"
GRACE="${GRACE:-600}"
AFTER_OWN="${AFTER_OWN:-3600}"
LOCK_WAIT="${LOCK_WAIT:-900}"
DEPLOY_LOCK="${DEPLOY_LOCK:-/opt/bms/state/deploy.lock}"
STATE="${STATE:-/var/lib/pi-net-watchdog}"
UPTIME_FILE="${UPTIME_FILE:-/proc/uptime}"
REBOOT="${REBOOT:-systemctl reboot}"
DRY_RUN="${DRY_RUN:-0}"

up() { local s; read -r s _ < "$UPTIME_FILE"; echo "${s%%.*}"; }
answers() { [[ "$(curl -s -o /dev/null -m "$CHECK_TIMEOUT" -w '%{http_code}' "$URL")" == 200 ]]; }
router() {
    local gw; gw="$(ip route 2>/dev/null | awk '/^default/{print $3; exit}')"
    if [[ -n "$gw" ]] && ping -c 2 -W 3 -q "$gw" > /dev/null 2>&1; then echo "router answers"; else echo "router does not answer"; fi
}

mkdir -p "$STATE"
# The mark is written just before our own restart; reading it once moves it aside, so a later boot
# of any other kind (power cut, by hand) starts with the short wait again.
wait_up="$GRACE"
if [[ -e "$STATE/own-restart" ]]; then wait_up="$AFTER_OWN"; rm -f "$STATE/own-restart"; fi
echo "watching $URL; may restart after ${FAIL_FOR}s without an answer, not before ${wait_up}s of uptime"

failing_since=""
while true; do
    if answers; then
        [[ -n "$failing_since" ]] && echo "answers again after $(( $(up) - failing_since ))s"
        failing_since=""
    else
        now="$(up)"
        if [[ -z "$failing_since" ]]; then failing_since="$now"; echo "no answer, $(router)"; fi
        failed=$(( now - failing_since ))
        if (( failed >= FAIL_FOR && now >= wait_up )); then
            # A release or backup in progress finishes first, for LOCK_WAIT seconds at most.
            if [[ -e "$DEPLOY_LOCK" ]] && (( failed < FAIL_FOR + LOCK_WAIT )) && ! flock --nonblock "$DEPLOY_LOCK" true; then
                echo "a release is running, waiting for it"
            else
                line="$(date '+%F %T') restarting: no answer for ${failed}s, $(router)"
                echo "$line"
                if [[ "$DRY_RUN" == 1 ]]; then exit 0; fi
                echo "$line" >> "$STATE/history.log"
                : > "$STATE/own-restart"
                $REBOOT
                exit 0
            fi
        fi
    fi
    sleep "$EVERY"
done

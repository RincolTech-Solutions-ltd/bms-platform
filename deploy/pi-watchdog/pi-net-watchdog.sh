#!/usr/bin/env bash
# Restarts this host when the staging site has not answered through the internet for 5 minutes.
# "Answered" means: the public address gives 200 within CHECK_TIMEOUT seconds, so a very slow
# connection counts as failed too. Runs as root from pi-net-watchdog.service, on the host itself.
#
# It never loops: after a restart of its own it leaves the host up for at least AFTER_OWN seconds
# before it may restart it again (a home internet outage is not cured by a restart), however often
# this service starts in between, and it always waits GRACE seconds after any boot so the containers
# can start. If it cannot write down that a restart is its own (a disk that went read-only), it
# waits AFTER_OWN too. Ages are measured by uptime, not the clock, because the clock can be wrong
# until the internet is back. ADR-225, runbook docs/runbooks/staging-pi-watchdog.md.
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
BOOT_ID_FILE="${BOOT_ID_FILE:-/proc/sys/kernel/random/boot_id}"
REBOOT="${REBOOT:-systemctl reboot}"
DRY_RUN="${DRY_RUN:-0}"

up() { local s; read -r s _ < "$UPTIME_FILE"; echo "${s%%.*}"; }
answers() { [[ "$(curl -s -o /dev/null -m "$CHECK_TIMEOUT" -w '%{http_code}' "$URL")" == 200 ]]; }
router() {
    local gw; gw="$(ip route 2>/dev/null | awk '/^default/{print $3; exit}')"
    if [[ -n "$gw" ]] && ping -c 2 -W 3 -q "$gw" > /dev/null 2>&1; then echo "router answers"; else echo "router does not answer"; fi
}

# The mark is one line in $STATE/own-restart:
#   from <boot id>   written in that boot, just before our own restart of it
#   in <boot id>     that boot is the one our own restart led to
# write_mark succeeds only when the line is on the disk.
write_mark() {
    local new="$STATE/own-restart.new"
    { echo "$1" > "$new" && sync "$new" && mv -f "$new" "$STATE/own-restart" && sync "$STATE"; } 2> /dev/null \
        && [[ "$(cat "$STATE/own-restart" 2> /dev/null)" == "$1" ]]
}

mkdir -p "$STATE"
boot="$(cat "$BOOT_ID_FILE" 2> /dev/null)"
wait_up="$GRACE"
if [[ -e "$STATE/own-restart" ]]; then
    mark="$(cat "$STATE/own-restart" 2> /dev/null)"
    case "$mark" in
        "in $boot") wait_up="$AFTER_OWN" ;;
        # The restart command failed, so this is still the boot before it: it may try again.
        "from $boot") ;;
        # A later boot of any other kind (power cut, by hand) starts with the short wait again.
        "in "?*) if [[ -n "$boot" ]]; then rm -f "$STATE/own-restart"; else wait_up="$AFTER_OWN"; fi ;;
        # Our own restart led to this boot. An empty mark, as older versions left it, counts the same. If the line
        # cannot be changed it stays, and the next boot waits the hour as well.
        *) wait_up="$AFTER_OWN"; if [[ -n "$boot" ]]; then write_mark "in $boot"; fi ;;
    esac
fi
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
            # What holds the deploy lock (a release, an offline drill, an import rehearsal) finishes first, for LOCK_WAIT
            # seconds at most. The nightly backup and the weekly drill do not hold it.
            if [[ -e "$DEPLOY_LOCK" ]] && (( failed < FAIL_FOR + LOCK_WAIT )) && ! flock --nonblock "$DEPLOY_LOCK" true; then
                echo "a release is running, waiting for it"
            else
                line="$(date '+%F %T') restarting: no answer for ${failed}s, $(router)"
                if [[ "$DRY_RUN" == 1 ]]; then echo "$line"; exit 0; fi
                if ! write_mark "from ${boot:-unknown}" && (( now < AFTER_OWN )); then
                    wait_up="$AFTER_OWN"
                    echo "cannot write $STATE/own-restart, so no restart before ${AFTER_OWN}s of uptime"
                else
                    echo "$line"
                    echo "$line" >> "$STATE/history.log"
                    if $REBOOT; then exit 0; fi
                    # A failure for systemd, which starts this service again.
                    echo "the restart command failed"
                    exit 1
                fi
            fi
        fi
    fi
    sleep "$EVERY"
done

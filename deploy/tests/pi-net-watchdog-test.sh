#!/usr/bin/env bash
# Tests for deploy/pi-watchdog/pi-net-watchdog.sh (ADR-225). Nothing is restarted and no network is used: curl, ip, ping and
# sleep are stubs, the restart command is a stub that writes a line, systemctl and reboot are stubs too in case the script ever
# ignored REBOOT, and the uptime and the boot id are files. Each sleep moves that uptime on at once by the time asked for, and ends
# the script when the uptime reaches the limit of the case, so the cases do not depend on how fast the machine is.
# Run: bash deploy/tests/pi-net-watchdog-test.sh
# shellcheck disable=SC2016 # the stubs are written with their variables, which they read when they run
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/../pi-watchdog/pi-net-watchdog.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAILURES=0

mkdir -p "$WORK/bin"
cat > "$WORK/bin/curl" <<'STUB'
#!/usr/bin/env bash
# 200 while the site is up, or for one check at uptime BLIP_AT; 000 and a failure with no internet, as curl does; otherwise
# the 530 of a tunnel with nothing behind it. Without a time limit a hung connection would block the script, so that is a fault.
[[ " $* " == *" -m 10 "* ]] || echo "curl without its limit of 10 seconds: $*" >> "$CASE/wrong"
[[ "${!#}" == https://demo-bms-staging.rincoltech.com/version ]] || echo "curl opened ${!#}" >> "$CASE/wrong"
read -r up < "$CASE/uptime"
if [[ "$SITE" == no-internet ]]; then printf 000; exit 6; fi
if [[ "$SITE" == up || "$up" == "${BLIP_AT:-}" ]]; then printf 200; else printf 530; fi
STUB
cat > "$WORK/bin/sleep" <<'STUB'
#!/usr/bin/env bash
read -r up < "$CASE/uptime"
up=$(( up + $1 ))
echo "$up" > "$CASE/uptime"
if (( up >= LIMIT )); then kill "$PPID"; fi
STUB
cat > "$WORK/bin/ip" <<'STUB'
#!/usr/bin/env bash
echo "default via router.invalid dev eth0"
STUB
printf '#!/usr/bin/env bash\n[[ "${ROUTER:-up}" == up ]]\n' > "$WORK/bin/ping"
printf '#!/usr/bin/env bash\ncat "$CASE/uptime" >> "$CASE/restarts"\n' > "$WORK/bin/fake-restart"
printf '#!/usr/bin/env bash\ncat "$CASE/uptime" >> "$CASE/restarts"\nexit 1\n' > "$WORK/bin/failing-restart"
for real in systemctl reboot shutdown; do
    printf '#!/usr/bin/env bash\necho "called %s $*" >> "$CASE/wrong"\n' "$real" > "$WORK/bin/$real"
done
chmod +x "$WORK"/bin/*

# watch <name> <uptime at start> <uptime at which the case ends> [NAME=value ...]: one run of the script, in
# the folder of that name: a name used before starts the script again with what the last run left, in the same boot unless
# BOOT=<id> names another. "mark" and "locked" as arguments leave the empty mark an older version wrote, or hold the deploy lock as
# a running release does. STATUS is what the script ended with.
watch() {
    local name="$1" start="$2" limit="$3" locked=no env=()
    shift 3
    CASE="$WORK/$name"
    mkdir -p "$CASE/state"
    rm -f "$CASE/restarts"
    : > "$CASE/deploy.lock"
    echo "$start" > "$CASE/uptime"
    [[ -e "$CASE/boot" ]] || echo boot-1 > "$CASE/boot"
    while (( $# )); do
        case "$1" in
            mark) : > "$CASE/state/own-restart" ;;
            locked) locked=yes ;;
            BOOT=*) echo "${1#BOOT=}" > "$CASE/boot" ;;
            *) env+=("$1") ;;
        esac
        shift
    done
    if [[ "$locked" == yes ]]; then exec 8> "$CASE/deploy.lock"; flock --nonblock 8; fi
    # The braces keep bash's "Terminated" line about the ended script out of the output.
    { env PATH="$WORK/bin:$PATH" CASE="$CASE" LIMIT="$limit" SITE=down STATE="$CASE/state" UPTIME_FILE="$CASE/uptime" BOOT_ID_FILE="$CASE/boot" \
        REBOOT=fake-restart DEPLOY_LOCK="$CASE/deploy.lock" ${env[@]+"${env[@]}"} \
        timeout 60 bash "$SCRIPT" > "$CASE/out" 2>&1 8>&-; } 2> /dev/null
    STATUS=$?
    if [[ "$locked" == yes ]]; then exec 8>&-; fi
    if [[ -e "$CASE/wrong" ]]; then bad "$name: $(sort -u "$CASE/wrong")"; rm "$CASE/wrong"; fi
}

ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; sed 's/^/       /' "$CASE/out"; FAILURES=$(( FAILURES + 1 )); }
# restarted_at <what> <the uptimes of the restarts, one per line, empty for none>
restarted_at() {
    local got; got="$(cat "$CASE/restarts" 2>/dev/null)"
    if [[ "$got" == "$2" ]]; then ok "$1"; else bad "$1: restarts at [$got], expected [$2]"; fi
}
says() { if grep -qF -- "$2" "$CASE/$1"; then ok "$3"; else bad "$3: no '$2' in $1"; fi; }

watch up 5000 9000 SITE=up
restarted_at "the site answers: never restarts" ""

watch down 5000 9000
restarted_at "no answer: restarts once, after 5 minutes" 5300
says state/history.log "restarting: no answer for 300s, router answers" "the history has the restart and what the router did"
if [[ -e "$CASE/state/own-restart" ]]; then ok "its own restart leaves the mark"; else bad "its own restart left no mark"; fi
if (( STATUS == 0 )); then ok "after a restart it ends with 0"; else bad "after a restart it ended with $STATUS"; fi
watch down 30 700 BOOT=boot-2
restarted_at "the boot after its own restart: not at 10 minutes" ""
watch down 730 3600
restarted_at "started again in that boot: the hour still counts" ""
watch down 3000 9000
restarted_at "started again in that boot: restarts when the hour is over" 3600
watch down 30 3600 BOOT=boot-3
restarted_at "a second restart of its own has its hour too" ""
watch down 30 9000 BOOT=boot-4
restarted_at "a later boot of another kind has the short wait again" 600

watch no-internet 5000 9000 SITE=no-internet
restarted_at "no internet at all (curl says 000): restarts after 5 minutes" 5300

# A folder below a file can never be made or written, not even by root.
watch no-disk 30 9000 STATE="$WORK/no-disk/uptime/state"
restarted_at "the mark cannot be written: not before an hour of uptime" 3600
says out "cannot write" "the log says that the mark cannot be written"
watch no-disk 30 9000 STATE="$WORK/no-disk/uptime/state" BOOT=boot-2
restarted_at "the mark cannot be written: an hour in the next boot too" 3600

if (( EUID != 0 )); then
    mkdir -p "$WORK/read-only/state"
    echo "from boot-0" > "$WORK/read-only/state/own-restart"
    chmod 555 "$WORK/read-only/state"
    for boot in boot-1 boot-2 boot-3; do
        watch read-only 30 9000 BOOT="$boot"
        restarted_at "a disk that went read-only after a mark, $boot: an hour" 3600
    done
    chmod 755 "$WORK/read-only/state"
fi

watch no-boot-id 5000 9000 BOOT_ID_FILE=/nonexistent
watch no-boot-id 30 9000 BOOT_ID_FILE=/nonexistent
restarted_at "no boot id to read: an hour after its own restart" 3600

watch failing 30 9000 REBOOT=failing-restart
if (( STATUS != 0 )); then ok "a restart command that failed ends it with an error, so systemd starts it again"
else bad "a restart command that failed ended with 0"; fi
says out "the restart command failed" "the log says that the restart command failed"
watch failing 660 9000
restarted_at "started again after a failed restart command: tries again, with no hour to wait" 960

watch router-down 5000 9000 ROUTER=down
says state/history.log "router does not answer" "the history says when the router did not answer"

watch blip 5000 9000 BLIP_AT=5240
restarted_at "one good answer starts the 5 minutes again" 5570
says out "answers again after 240s" "the log says when it answers again"

watch boot 30 9000
restarted_at "just started: not before 10 minutes of uptime" 600

watch own-restart 30 3600 mark
restarted_at "after its own restart: not within the hour" ""
watch own-restart 700 3600
restarted_at "an older version's mark counts for the whole boot too" ""

watch own-restart-later 30 9000 mark
restarted_at "after its own restart: again after an hour, while there is still no answer" 3600

watch release 5000 9000 locked
restarted_at "a running release: waits for it, 15 minutes at most" 6200
says out "a release is running, waiting for it" "the log says it waits for the release"

watch dry-run 5000 9000 DRY_RUN=1
restarted_at "DRY_RUN=1: says it, restarts nothing" ""
says out "restarting: no answer for 300s" "DRY_RUN=1 prints the line"
if [[ -e "$CASE/state/history.log" ]]; then bad "DRY_RUN=1 wrote the history"; else ok "DRY_RUN=1 writes no history"; fi

# The defaults the service runs with, read from the script's own lines without starting it. The cases above set the paths and the
# restart command; the times and the address they use are these.
CASE="$WORK/defaults"
mkdir "$CASE"
grep -E '^[A-Z_]+="\$\{[A-Z_]+:-' "$SCRIPT" > "$CASE/lines"
env -i "$BASH" -c '. "$1"; for v in URL FAIL_FOR EVERY CHECK_TIMEOUT GRACE AFTER_OWN LOCK_WAIT DEPLOY_LOCK STATE UPTIME_FILE \
    BOOT_ID_FILE REBOOT DRY_RUN; do echo "$v=${!v}"; done' _ "$CASE/lines" > "$CASE/out"
if diff - "$CASE/out" <<'EXPECTED'
URL=https://demo-bms-staging.rincoltech.com/version
FAIL_FOR=300
EVERY=30
CHECK_TIMEOUT=10
GRACE=600
AFTER_OWN=3600
LOCK_WAIT=900
DEPLOY_LOCK=/opt/bms/state/deploy.lock
STATE=/var/lib/pi-net-watchdog
UPTIME_FILE=/proc/uptime
BOOT_ID_FILE=/proc/sys/kernel/random/boot_id
REBOOT=systemctl reboot
DRY_RUN=0
EXPECTED
then ok "the defaults are the ones of the service"; else bad "the defaults changed"; fi

if (( FAILURES )); then echo "$FAILURES failed"; exit 1; fi
echo "all passed"

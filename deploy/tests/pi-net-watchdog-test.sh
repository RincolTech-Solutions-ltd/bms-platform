#!/usr/bin/env bash
# Tests for deploy/pi-watchdog/pi-net-watchdog.sh (ADR-225). Nothing is restarted and no network is used: curl, ip, ping and
# sleep are stubs, the restart command is a stub that writes a line, systemctl and reboot are stubs too in case the script ever
# ignored REBOOT, and the uptime is a file. Each sleep moves that uptime on by 30 seconds at once, and ends the script when the
# uptime reaches the limit of the case, so the cases do not depend on how fast the machine is.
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
# 200 while the site is up, or for one check at uptime BLIP_AT; otherwise the 530 of a tunnel with nothing behind it.
read -r up < "$CASE/uptime"
if [[ "$SITE" == up || "$up" == "${BLIP_AT:-}" ]]; then printf 200; else printf 530; fi
STUB
cat > "$WORK/bin/sleep" <<'STUB'
#!/usr/bin/env bash
read -r up < "$CASE/uptime"
up=$(( up + 30 ))
echo "$up" > "$CASE/uptime"
if (( up >= LIMIT )); then kill "$PPID"; fi
STUB
cat > "$WORK/bin/ip" <<'STUB'
#!/usr/bin/env bash
echo "default via router.invalid dev eth0"
STUB
printf '#!/usr/bin/env bash\n[[ "${ROUTER:-up}" == up ]]\n' > "$WORK/bin/ping"
printf '#!/usr/bin/env bash\ncat "$CASE/uptime" >> "$CASE/restarts"\n' > "$WORK/bin/fake-restart"
for real in systemctl reboot shutdown; do
    printf '#!/usr/bin/env bash\necho "%s $*" >> "$CASE/real"\n' "$real" > "$WORK/bin/$real"
done
chmod +x "$WORK"/bin/*

# watch <name> <uptime at start> <uptime at which the case ends> [NAME=value ...]: one run of the script in a fresh folder.
# "mark" and "locked" as arguments leave the mark of an own restart, or hold the deploy lock as a running release does.
watch() {
    local name="$1" start="$2" limit="$3" locked=no env=()
    shift 3
    CASE="$WORK/$name"
    mkdir -p "$CASE/state"
    : > "$CASE/deploy.lock"
    echo "$start" > "$CASE/uptime"
    while (( $# )); do
        case "$1" in
            mark) : > "$CASE/state/own-restart" ;;
            locked) locked=yes ;;
            *) env+=("$1") ;;
        esac
        shift
    done
    if [[ "$locked" == yes ]]; then exec 8> "$CASE/deploy.lock"; flock --nonblock 8; fi
    # The braces keep bash's "Terminated" line about the ended script out of the output.
    { env PATH="$WORK/bin:$PATH" CASE="$CASE" LIMIT="$limit" SITE=down STATE="$CASE/state" UPTIME_FILE="$CASE/uptime" \
        REBOOT=fake-restart DEPLOY_LOCK="$CASE/deploy.lock" ${env[@]+"${env[@]}"} \
        timeout 60 bash "$SCRIPT" > "$CASE/out" 2>&1 8>&-; } 2> /dev/null
    if [[ "$locked" == yes ]]; then exec 8>&-; fi
    if [[ -e "$CASE/real" ]]; then bad "$name: called the real restart command: $(cat "$CASE/real")"; fi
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

watch router-down 5000 9000 ROUTER=down
says state/history.log "router does not answer" "the history says when the router did not answer"

watch blip 5000 9000 BLIP_AT=5240
restarted_at "one good answer starts the 5 minutes again" 5570
says out "answers again after 240s" "the log says when it answers again"

watch boot 30 9000
restarted_at "just started: not before 10 minutes of uptime" 600

watch own-restart 30 3600 mark
restarted_at "after its own restart: not within the hour" ""
if [[ -e "$CASE/state/own-restart" ]]; then bad "the mark was not cleared"; else ok "the mark counts for one start only"; fi

watch own-restart-later 30 9000 mark
restarted_at "after its own restart: again after an hour, while there is still no answer" 3600

watch release 5000 9000 locked
restarted_at "a running release: waits for it, 15 minutes at most" 6200
says out "a release is running, waiting for it" "the log says it waits for the release"

watch dry-run 5000 9000 DRY_RUN=1
restarted_at "DRY_RUN=1: says it, restarts nothing" ""
says out "restarting: no answer for 300s" "DRY_RUN=1 prints the line"
if [[ -e "$CASE/state/history.log" ]]; then bad "DRY_RUN=1 wrote the history"; else ok "DRY_RUN=1 writes no history"; fi

if (( FAILURES )); then echo "$FAILURES failed"; exit 1; fi
echo "all passed"

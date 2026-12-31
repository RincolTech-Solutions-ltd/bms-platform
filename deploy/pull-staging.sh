#!/usr/bin/env bash
# Pull-based deploy for the ARM64 staging host (ADR-018, docs/runbooks/deploy.md). GitHub cannot
# reach this host, so the host asks: bms-pull.timer runs this script every two minutes as the
# unprivileged bms user.
#
#   1. Pull ghcr.io/rincoltech-solutions-ltd/bms-platform-api:staging, the pointer tag CI moves after
#      every green build of main, and read two labels of its image: org.opencontainers.image.version
#      (the immutable sha-<short> tag) and org.opencontainers.image.revision (the full commit).
#      An unchanged pointer is a manifest check only; nothing is downloaded.
#   2. If that tag is already live (state/current_tag), stop. If it failed before
#      (state/last_failed_tag), stop too: a broken release is not retried every two minutes. While a remote
#      offline restore drill's database is on the host, stop and deploy on a later run (issue #951).
#   3. Resolve the api, web and proxy images to their digests and verify each one's cosign
#      signature against the keys provisioned once by hand (docs/runbooks/provision-host.md), never
#      taken from the release itself (ADR-018 finding H2): /opt/bms/cosign.pub (the Mac signer) and
#      every non-empty /opt/bms/cosign.d/*.pub (the backup signer, ADR-040 amendment 2026-12-26). A
#      digest passes when any one key verifies it; with no key at all, nothing is trusted.
#      Nothing from the release is extracted or run before every signature verifies.
#   4. Copy that release's host files out of its verified proxy image (/usr/share/bms-deploy, built
#      from the repository's deploy/ at the same commit) into releases/<tag>/, never touching the
#      live compose.yml, deploy.sh, backup.sh or pull-staging.sh yet (ADR-018 finding M3).
#   5. Run releases/<tag>/deploy.sh <sha-tag>: migrations before the swap, readiness gate, automatic
#      rollback, all against the shared state/ directory.
#   6. Only on success: point the `current` symlink at this release and refresh the live top-level
#      copies of compose.yml and the host scripts from it. A failed release
#      keeps the previous release live and this script un-replaced; releases/<tag>/ stays for
#      inspection.
#   7. On success, keep the images of this and the previous release, and every image a container
#      uses, and remove older ones (the SD card is small). Under ADR-083 the proxy keeps running an
#      older release's image while its binary and Caddyfiles are unchanged, so that image stays.
#
# Exit status: 0 nothing to do or deployed; non-zero a failed deploy (see state/history.log).
# To retry a failed tag: rm state/last_failed_tag, or run ./deploy.sh <tag> by hand.
#
# A stuck staging is loud (issue #1334: a migration out of order blocked every deploy for 2.5 days and nothing said so).
# Telegram messages go to the operator chat monitor.sh uses (BMS_TELEGRAM_BOT_TOKEN, BMS_TELEGRAM_OPERATOR_CHAT_ID in .env):
# PROBLEM when a release fails, STILL FAILING every BMS_DEPLOY_ALERT_REPEAT_HOURS (6) while the pointer still names it,
# RESOLVED when a release is live again (state/deploy_alert). The same for a run that stops before any release is tried
# (the pointer or the images cannot be pulled, unexpected pointer labels, no cosign.pub), once the same cause has lasted
# BMS_DEPLOY_BLOCK_GRACE_MINUTES (10) (state/block_alert); also a run that has held the deploy lock for
# BMS_DEPLOY_LOCK_ALERT_MINUTES (30), a hung deploy (issue #1336); it is a block like the others, so the message comes
# after that plus the block grace: 40 minutes with the defaults (issue #1344). A message Telegram did not take is tried on the next
# run; with no Telegram settings one log line per problem. The state files are written only when they change. The alerts
# never change what this script does. A release that never reaches this host, because the Deploy run stopped at its "Point staging"
# job, is announced the same way (state/run_alert, issue #1822): see release_stopped_check.
set -euo pipefail
exec < /dev/null

# The release images compose.yml runs; the pointer lives in the same repositories unless overridden.
RELEASE_PREFIX="ghcr.io/rincoltech-solutions-ltd/bms-platform"
POINTER_PREFIX="${BMS_POINTER_PREFIX:-$RELEASE_PREFIX}"
POINTER="${BMS_POINTER_TAG:-staging}"
COMPOSE_SOURCE="${BMS_COMPOSE_SOURCE:-compose.pi-staging.yml}"
COSIGN_IMAGE="${BMS_COSIGN_IMAGE:-ghcr.io/sigstore/cosign/cosign:v2.4.1}"

cd "$(dirname "$0")"
ROOT="$PWD"
mkdir -p state releases

log() { echo "[pull $(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }
now() { date -u +%s; }
iso() { date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ; }

# One value of the host's .env, without sourcing the whole file into this script; empty when it is not set.
env_value() {
    local line
    line="$(grep -E "^(export[[:space:]]+)?$1=" "${BMS_ENV_FILE:-$ROOT/.env}" 2> /dev/null | tail -n 1 || true)"
    line="${line#export }"
    line="${line#*=}"
    line="${line%\"}"; line="${line#\"}"; line="${line%\'}"; line="${line#\'}"
    printf '%s' "$line"
}

# As monitor.sh: the token goes to curl on stdin, never on its command line, where any user of the host could read it.
telegram_send() {
    local token chat
    token="$(env_value BMS_TELEGRAM_BOT_TOKEN)"
    chat="$(env_value BMS_TELEGRAM_OPERATOR_CHAT_ID)"
    if [[ -z "$token" || -z "$chat" ]]; then
        log "Telegram is not configured; not sent: $1"
        return 1
    fi
    printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$token" \
        | curl --silent --show-error --fail --max-time 20 --config - \
            --data-urlencode "chat_id=${chat}" \
            --data-urlencode "text=$1" > /dev/null
}

DEPLOY_ALERT_REPEAT_HOURS="${BMS_DEPLOY_ALERT_REPEAT_HOURS:-6}"
DEPLOY_BLOCK_GRACE_MINUTES="${BMS_DEPLOY_BLOCK_GRACE_MINUTES:-10}"
# The hung-lock alert reaches Telegram after this plus DEPLOY_BLOCK_GRACE_MINUTES: 30 + 10 = 40 minutes by default.
DEPLOY_LOCK_ALERT_MINUTES="${BMS_DEPLOY_LOCK_ALERT_MINUTES:-30}"
DEPLOY_ALERT_RECOVERY="Recovery: docs/runbooks/deploy.md, 'A release failed'."
deploy_alert_prefix() {
    local environment
    environment="$(env_value BMS_ENVIRONMENT)"
    printf '[BMS %s] ' "${environment:-staging}"
}
telegram_configured() {
    [[ -n "$(env_value BMS_TELEGRAM_BOT_TOKEN)" && -n "$(env_value BMS_TELEGRAM_OPERATOR_CHAT_ID)" ]]
}

# One problem kept in a state file as "<subject> <since> <sent> <logged>" (epoch seconds; sent 0 = not delivered yet).
# alert_problem <file> <subject> <grace seconds> <PROBLEM text> <STILL FAILING text, %SINCE% filled in>
#   * a new subject starts the clock; nothing is sent until it has lasted <grace> seconds (a one-off blip stays quiet);
#   * PROBLEM is sent once, and tried again on every run until Telegram takes it;
#   * STILL FAILING every DEPLOY_ALERT_REPEAT_HOURS after the last message;
#   * with no Telegram settings, one log line per subject, again only every DEPLOY_ALERT_REPEAT_HOURS.
alert_problem() {
    local file="$1" subject="$2" grace="$3" problem="$4" still="$5" t window known="" since="" sent="" logged=""
    t="$(now)"
    window=$(( DEPLOY_ALERT_REPEAT_HOURS * 3600 ))
    if [[ -f "$file" ]]; then read -r known since sent logged < "$file" || true; fi
    if [[ "$known" != "$subject" || ! "$since" =~ ^[0-9]+$ || ! "$sent" =~ ^[0-9]+$ || ! "$logged" =~ ^[0-9]+$ ]]; then
        since="$t" sent=0 logged=0
    fi
    if (( t - since >= grace )); then
        if (( sent == 0 )); then
            if ! telegram_configured; then
                if (( logged == 0 || t - logged >= window )); then
                    log "Telegram is not configured (BMS_TELEGRAM_BOT_TOKEN, BMS_TELEGRAM_OPERATOR_CHAT_ID in .env); not sent: ${problem}"
                    logged="$t"
                fi
            elif telegram_send "$(deploy_alert_prefix)${problem}"; then
                sent="$t"
            else
                log "the alert was not sent; trying again on the next run"
            fi
        elif (( t - sent >= window )); then
            if telegram_send "$(deploy_alert_prefix)${still//%SINCE%/$(iso "$since")}"; then
                sent="$t"
            fi
        fi
    fi
    write_state "$file" "$subject $since $sent $logged"
}

# alert_resolved <file> <RESOLVED text, %SUBJECT% and %SINCE% filled in> [subject ...]: the problem in <file> (only if it is
# one of the subjects, when any are named) is over. RESOLVED goes out if PROBLEM did; one Telegram did not take is tried
# again on the next run. A problem never announced is forgotten with a log line.
alert_resolved() {
    local file="$1" text="$2" known="" since="" sent="" subject match=""
    [[ -f "$file" ]] || return 0
    read -r known since sent _ < "$file" || true
    if (( $# > 2 )); then
        for subject in "${@:3}"; do
            if [[ "$known" == "$subject" ]]; then match=yes; fi
        done
        [[ -n "$match" ]] || return 0
    fi
    [[ "$since" =~ ^[0-9]+$ ]] || since=0
    text="${text//%SUBJECT%/$known}"
    text="${text//%SINCE%/$(iso "$since")}"
    if [[ ! "$sent" =~ ^[1-9][0-9]*$ ]] || ! telegram_configured; then
        log "resolved: ${text}"
        rm -f "$file"
    elif telegram_send "$(deploy_alert_prefix)RESOLVED deploy: ${text}"; then
        rm -f "$file"
    else
        log "the RESOLVED alert was not sent; trying again on the next run"
    fi
}

# A release failed (deploy.sh, or a signature), or the pointer still names one that did (issue #1334).
deploy_alert_failed() {
    local tag="$1" reason="$2" stays="staging stays on ${current:-the previous release}."
    alert_problem state/deploy_alert "$tag" 0 \
        "PROBLEM deploy: ${tag} did not deploy (${reason}); ${stays} ${DEPLOY_ALERT_RECOVERY}" \
        "STILL FAILING deploy: ${tag} has not deployed since %SINCE%; ${stays} ${DEPLOY_ALERT_RECOVERY}"
}

# A release deployed, or the pointer names the live one again: the failed release's alert is over.
deploy_alert_resolved() {
    alert_resolved state/deploy_alert "${1} is live (%SUBJECT% failed from %SINCE%)"
}

# A run stops before any release is tried (the pointer cannot be pulled or read, no signing key, the images cannot be
# pulled): staging is stuck just the same. Announced after DEPLOY_BLOCK_GRACE_MINUTES of the same cause.
deploy_blocked() {
    local subject="$1" reason="$2" stays="staging stays on ${current:-the release it has}."
    alert_problem state/block_alert "$subject" $(( DEPLOY_BLOCK_GRACE_MINUTES * 60 )) \
        "PROBLEM deploy: staging cannot deploy (${reason}); ${stays} ${DEPLOY_ALERT_RECOVERY}" \
        "STILL FAILING deploy: staging cannot deploy since %SINCE% (${reason}); ${stays} ${DEPLOY_ALERT_RECOVERY}"
}

# The run got past the named causes.
deploy_unblocked() {
    alert_resolved state/block_alert "staging can deploy again (%SUBJECT% since %SINCE%)" "$@"
}

# Issue #1822: a Deploy run that stops at its "Point staging" job (the registry was late, nobody signed) leaves the pointer
# where it was, so this host sees nothing new and nobody was told. The runner holds no Telegram secret and must not get one
# (ADR-040), so this host asks GitHub's public API, with no token, how the last 20 Deploy runs of main ended. Each run that
# ended since the last look is looked at once (state/run_checked: "<run id>.<attempt>" of those done):
#   * stopped at that job: PROBLEM once, STILL FAILING every six hours, as for a failed release (state/run_alert);
#   * its release is on staging, or a newer run got through: nothing to announce, and RESOLVED if it was announced;
#   * stopped at another job, or cancelled: not this problem;
#   * still running: looked at when it has ended.
# Called only when the pointer names nothing new, so it never delays a release; each question ends after 5 seconds, at most
# three a run. Asked in 3 minutes of every 10: at most about 36 an hour of the 60 GitHub allows an address without a token.
# An answer that cannot be read is one log line. The answer only ever decides whether a message is sent.
RUNS_API="https://api.github.com/repos/rincoltech-solutions-ltd/bms-platform/actions"
github_get() {
    curl --silent --show-error --fail --location --compressed --max-time 5 --header "Accept: application/vnd.github+json" "$1"
}
release_stopped_alert() {
    local tag="$1" id="$2" stays
    stays="staging stays on ${current:-the release it has}. Re-run the failed job: https://github.com/rincoltech-solutions-ltd/bms-platform/actions/runs/${id}. Recovery: docs/runbooks/deploy.md, 'The registry is late'."
    alert_problem state/run_alert "$tag" 0 \
        "PROBLEM deploy: ${tag} did not reach staging (its Deploy run stopped at 'Point staging'); ${stays}" \
        "STILL FAILING deploy: ${tag} has not reached staging since %SINCE% (its Deploy run stopped at 'Point staging'); ${stays}"
}
release_stopped_check() {
    local pointer_tag="$1" plan word id token tag known="" sent="" checked="first" stopped
    # A host that follows another tag (BMS_POINTER_TAG) has no Deploy run to ask about.
    [[ "$POINTER" == staging && "$POINTER_PREFIX" == "$RELEASE_PREFIX" ]] || return 0
    (( $(now) / 60 % 10 < 3 )) || return 0
    if [[ -f state/run_alert ]]; then read -r known _ < state/run_alert || true; fi
    if [[ -f state/run_checked ]]; then checked="$(cat state/run_checked)"; fi
    # Lines "<word> <run id> <id.attempt> <tag>", oldest run first. Only runs of main itself: a pull request from a branch
    # that is also called main has another event. On the very first look only the newest ended run counts, not the history.
    if ! plan="$(github_get "${RUNS_API}/workflows/deploy.yml/runs?branch=main&per_page=20" | python3 -c '
import json, re, sys
pointer, known, checked = sys.argv[1], sys.argv[2], sys.argv[3].split()
listed = json.load(sys.stdin)["workflow_runs"]
if not listed:
    raise ValueError("no runs")
ours = [r for r in listed if r["event"] in ("push", "workflow_dispatch")]
runs = sorted((r for r in ours if r["status"] == "completed"), key=lambda r: int(r["run_number"]))
through = max([int(r["run_number"]) for r in runs if r["conclusion"] == "success"], default=0)
of_known = [int(r["run_number"]) for r in ours if "sha-" + r["head_sha"][:7] == known]
if known and (known == pointer or through >= max(of_known, default=1)):
    print("resolved 0 0.0 " + known)
    known = ""
lines = []
for i, r in enumerate(runs):
    if not re.fullmatch("[0-9a-f]{40}", r["head_sha"]):
        raise ValueError("head_sha")
    run, tag = int(r["id"]), "sha-" + r["head_sha"][:7]
    token = "%d.%d" % (run, int(r["run_attempt"]))
    old = token in checked or (checked == ["first"] and i < len(runs) - 1)
    failed = r["conclusion"] in ("failure", "timed_out") and int(r["run_number"]) > through and tag != pointer
    if old and tag == known:
        # First, or a message about an older run would make the announced one look new again.
        lines.insert(0, ("repeat", run, token, tag))
    else:
        lines.append(("look" if failed and not old else "done", run, token, tag))
for line in lines:
    print(*line)
' "$pointer_tag" "$known" "$checked" 2> /dev/null)"; then
        log "cannot read the Deploy runs from GitHub; a release that stopped before the pointer moved is not announced"
        return 0
    fi
    [[ -n "$plan" ]] || return 0
    checked=""
    local looks=0 held=""
    while read -r word id token tag; do
        [[ "$word" =~ ^[a-z]+$ && "$id" =~ ^[0-9]+$ && "$token" =~ ^[0-9]+\.[0-9]+$ && "$tag" =~ ^sha-[0-9a-f]{7}$ ]] || continue
        case "$word" in
            resolved)
                alert_resolved state/run_alert "%SUBJECT% is on staging or a newer release is (it stopped at 'Point staging' from %SINCE%)"
                continue
                ;;
            repeat) release_stopped_alert "$tag" "$id" ;;
            look)
                # Two at most in one run of this script, and none after a message Telegram did not take: the next run goes on.
                if [[ -n "$held" ]] || (( looks >= 2 )); then continue; fi
                looks=$(( looks + 1 ))
                if ! stopped="$(github_get "${RUNS_API}/runs/${id}/jobs?per_page=100" \
                    | python3 -c 'import json, sys
jobs = json.load(sys.stdin)["jobs"]
print("yes" if any(j["name"].startswith("Point staging at ") and j["conclusion"] in ("failure", "timed_out") for j in jobs) else "no")' 2> /dev/null)"; then
                    log "cannot read the jobs of Deploy run ${id} from GitHub; trying again later"
                    continue
                fi
                if [[ "$stopped" == yes ]]; then
                    release_stopped_alert "$tag" "$id"
                    read -r _ _ sent _ < state/run_alert || true
                    if [[ "$sent" == 0 ]] && telegram_configured; then held=yes; continue; fi
                fi
                ;;
        esac
        checked+="${checked:+ }${token}"
    done <<< "$plan"
    write_state state/run_checked "$checked"
}

# Issue #1336: a run that hangs while it holds pull.lock (a deploy.sh stuck on a health check, a hung docker command) stops
# every later run, and each of them only logged "previous run still in progress". The run that takes the lock touches the
# file, so its age is how long that run has held it; a run that finds it held DEPLOY_LOCK_ALERT_MINUTES or more says so, as
# any other block (after DEPLOY_BLOCK_GRACE_MINUTES more). An offline drill holds the lock on purpose and is not announced.
lock_held() {
    local started
    started="$(stat -c %Y "$1" 2> /dev/null || echo "")"
    [[ "$started" =~ ^[0-9]+$ ]] || return 0
    if (( $(now) - started >= DEPLOY_LOCK_ALERT_MINUTES * 60 )); then
        deploy_blocked lock "a run has held the deploy lock since $(iso "$started") and not finished: a hung deploy? See state/history.log and the pull-staging.sh and deploy.sh processes"
    fi
}
# Writes only when the content changes (issue #1336): a problem that lasts is read every two minutes, and rewriting the same
# line each time wore the host's SD card for nothing.
write_state() {
    local file="$1" content="$2"
    if [[ -f "$file" && "$(cat "$file" 2> /dev/null)" == "$content" ]]; then
        return 0
    fi
    printf '%s\n' "$content" > "$file.tmp"
    sync "$file.tmp" 2>/dev/null || true
    mv -f "$file.tmp" "$file"
}

# The unit check of step 6 (issue #580): a unit that differs from the installed copy is named in the log. A timer job may
# run from this user's crontab instead (the restore drill, Sunday 03:30, as docs/runbooks/provision-host.md section 8.5
# allows), so a unit that is not installed at all, whose service's ExecStart script a crontab line runs, is the installed
# way and is not named. deploy/tests/cleanup-test.sh runs this function with a stub crontab.
# Copies a release's postgres/initdb into the host's fixed $ROOT/postgres/initdb, the folder compose mounts into
# postgres. It updates the folder in place (never removes and re-creates it) so the mount keeps pointing at it,
# drops files the release no longer has, and leaves everything readable by the postgres uid despite UMask=0077.
sync_initdb() {
    local from="$1/postgres/initdb" to="$ROOT/postgres/initdb" f
    mkdir -p "$to"
    for f in "$to"/* "$to"/.[!.]*; do
        [[ -e "$f" && ! -e "$from/$(basename "$f")" ]] && rm -rf "$f"
    done
    cp -R "$from/." "$to/"
    chmod -R a+rX "$ROOT/postgres"
}

unit_drift_notices() {
    local units="$1" installed="$2" jobs unit name script
    jobs="$(crontab -l 2>/dev/null | grep -v '^[[:space:]]*#' || true)"
    for unit in "$units"/*; do
        name="$(basename "$unit")"
        if cmp -s "$unit" "$installed/$name" 2>/dev/null; then
            continue
        fi
        if [[ ! -e "$installed/$name" ]]; then
            # The script is the first absolute path ending in .sh after the systemd prefixes (- @ + !), so
            # ExecStart=/bin/bash /opt/bms/x.sh names x.sh, not bash; a cron line must have it as one whole field.
            # No service, or no .sh in its ExecStart, leaves it empty: || true, since this script runs under set -e.
            script="$(sed -n 's/^ExecStart=[-@+!]*//p' "$units/${name%.*}.service" 2>/dev/null | head -n 1 \
                | grep -oE '(^|[[:space:]])/[^[:space:]]+\.sh([[:space:]]|$)' | head -n 1 | tr -d '[:space:]' || true)"
            if [[ -n "$script" ]] && awk -v s="$script" '{ for (i = 1; i <= NF; i++) if ($i == s) found = 1 } END { exit !found }' <<< "$jobs"; then
                continue
            fi
        fi
        log "notice: systemd/${name} differs from the installed unit; copy it by hand and run 'systemctl daemon-reload' (docs/runbooks/provision-host.md)"
    done
}

# Step 7 (issue #580): remove the release images other than the two kept tags. An image any container uses, running or
# stopped, is kept whatever its tag: under ADR-083 the proxy keeps an older release's image while what it runs is
# unchanged, and Docker refuses to remove an image a container uses. Compose runs images by digest, so the match is on
# the image ID, not the name. deploy/tests/cleanup-test.sh runs this function against a stub docker.
remove_old_images() {
    local keep_tag="$1" keep_previous="$2" in_use ref id
    # A container removed between ps and inspect only drops out of the list. If the list comes back empty, Docker's own
    # refusal to remove an image in use is the backstop, and the caller ignores this function's status.
    in_use="$(docker ps --all --quiet | xargs -r docker inspect --format '{{.Image}}' 2>/dev/null || true)"
    docker image ls --no-trunc --format '{{.Repository}}:{{.Tag}} {{.ID}}' \
        | grep -E "^${RELEASE_PREFIX//./\\.}-(api|web|proxy):sha-[0-9a-f]+ " \
        | while read -r ref id; do
            if [[ "${ref##*:}" == "$keep_tag" || "${ref##*:}" == "$keep_previous" ]]; then
                continue
            fi
            if grep -qxF -- "$id" <<< "$in_use"; then
                log "keeping ${ref}: a container uses it"
                continue
            fi
            docker image rm "$ref" > /dev/null || true
        done
}

# A remote offline restore drill (restore-drill-offline.sh --remote, issue #951) keeps its database's tmpfs in bms.slice
# for its whole run, and tmpfs pages cannot be reclaimed; a deploy beside it (a migrate and a second api) could take the
# slice past MemoryHigh and throttle the live stack. So a new release waits while a bms-offline-drill-* container is on
# the host, and a docker that cannot list its containers counts as one being there. The drill also holds this script's
# pull.lock and deploy.sh's deploy.lock for its whole run, so this is the second line, and the one that names the
# reason when the lock is taken. It logs once per drill, not on every run of the timer (state/offline_drill_wait keeps
# what it last logged). deploy/tests/cleanup-test.sh runs this function with a stub docker.
offline_drill_present() {
    local names seen
    # Keyed on the drill (its lock holder -lock comes first and goes last, its database between), so one drill is one
    # line whichever of its containers are there (review of 56851fc, must-fix 1).
    if names="$(docker ps --all --format '{{.Names}}' 2> /dev/null)"; then
        seen="$(grep '^bms-offline-drill-' <<< "$names" | sed 's/-lock$//' | sort -u | tr '\n' ' ' || true)"
    else
        seen="cannot list"
    fi
    if [[ -z "$seen" ]]; then
        rm -f state/offline_drill_wait
        return 1
    fi
    if [[ "$(cat state/offline_drill_wait 2> /dev/null || true)" != "$seen" ]]; then
        if [[ "$seen" == "cannot list" ]]; then
            log "cannot list the containers to look for an offline restore drill; deploying on a later run"
        else
            log "an offline restore drill (${seen% }) is on this host; deploying on a later run (logged once per drill)"
        fi
        printf '%s\n' "$seen" > state/offline_drill_wait
    fi
    return 0
}

# One run at a time; a run that finds the previous one still deploying just ends. An offline drill holds this lock for
# its whole run; then the reason is logged once, not "previous run" every two minutes.
# Opened without truncating it, so only the run that takes the lock changes its time (lock_held reads it).
exec 8>> state/pull.lock
if ! flock --nonblock 8; then
    if ! offline_drill_present; then
        log "previous run still in progress"
        lock_held state/pull.lock || true
    fi
    exit 0
fi
touch state/pull.lock
deploy_unblocked lock || true

current="$(cat state/current_tag 2>/dev/null || true)"
pointer_image="${POINTER_PREFIX}-api:${POINTER}"
if ! docker pull --quiet "$pointer_image" > /dev/null; then
    log "cannot pull ${pointer_image}"
    deploy_blocked pull "the ${POINTER} pointer cannot be pulled: is the read:packages login of bms still valid?" || true
    exit 1
fi
label() { docker image inspect --format "{{ index .Config.Labels \"$1\" }}" "$pointer_image"; }
tag="$(label org.opencontainers.image.version)"
revision="$(label org.opencontainers.image.revision)"

if [[ ! "$revision" =~ ^[0-9a-f]{40}$ || "$tag" != "sha-${revision:0:7}" ]]; then
    log "pointer ${pointer_image} has unexpected labels (version '${tag}', revision '${revision}')"
    deploy_blocked labels "the ${POINTER} pointer has unexpected labels (version '${tag}')" || true
    exit 1
fi
deploy_unblocked pull labels || true

if [[ "$tag" == "$current" ]]; then
    # A RESOLVED that Telegram did not take on the good run is tried again here.
    deploy_alert_resolved "$tag" || true
    release_stopped_check "$tag" || true
    exit 0
fi
if [[ "$tag" == "$(cat state/last_failed_tag 2>/dev/null || true)" ]]; then
    deploy_alert_failed "$tag" "it failed before and is not retried" || true
    release_stopped_check "$tag" || true
    exit 0
fi
if offline_drill_present; then
    exit 0
fi
log "pointer ${POINTER} is ${tag} (live: ${current:-none}); verifying ${revision}"

# ADR-018 finding H2: verify before trusting anything from this release. The key is this host's own
# fixed copy, never the release's; docker create/docker cp below never runs before every signature
# verifies.
resolve_digest() {
    local tag_ref="$1"
    docker pull --quiet "$tag_ref" > /dev/null || return 1
    docker image inspect --format '{{ index .RepoDigests 0 }}' "$tag_ref"
}
# The cosign image runs as uid 65532 and cannot read this user's private Docker login, so give it a
# readable copy of the registry credentials. It lives under $ROOT, which only this user can enter.
install -d -m 755 "$ROOT/dockercfg"
install -m 644 "${DOCKER_CONFIG:-$HOME/.docker}/config.json" "$ROOT/dockercfg/config.json"
# Every key this host trusts, one path a line: cosign.pub and each non-empty cosign.d/*.pub (ADR-040 amendment 2026-12-26).
# A key is revoked by deleting its file. deploy/tests/cosign-keys-test.sh runs this and verify_signature with a stub docker.
trusted_keys() {
    local key
    for key in "$ROOT/cosign.pub" "$ROOT"/cosign.d/*.pub; do
        # A name outside [A-Za-z0-9._-]+.pub (a ':' or ',' would break --volume, a newline the list) is never trusted.
        if [[ ! "${key##*/}" =~ ^[A-Za-z0-9._-]+\.pub$ ]]; then
            [[ -e "$key" ]] && echo "ignoring the key file ${key@Q}: its name is not [A-Za-z0-9._-]+.pub" >&2
            continue
        fi
        # A link is never followed: a key is a plain file put there by hand or by the ssh-deploy action (PR #1581 review).
        if [[ -f "$key" && -s "$key" && ! -L "$key" ]]; then printf '%s\n' "$key"; fi
    done
    return 0
}
verify_signature() {
    local digest_ref="$1" key keys
    mapfile -t keys < <(trusted_keys)
    for key in "${keys[@]}"; do
        if docker run --rm \
            --volume "$key:/cosign.pub:ro" \
            --volume "$ROOT/dockercfg:/home/nonroot/.docker:ro" \
            --env DOCKER_CONFIG=/home/nonroot/.docker \
            "$COSIGN_IMAGE" verify --key /cosign.pub --insecure-ignore-tlog=true "$digest_ref" \
            > /dev/null 2>&1; then
            return 0
        fi
    done
    return 1
}
if [[ -z "$(trusted_keys)" ]]; then
    log "no cosign.pub (or cosign.d/*.pub) provisioned on this host; refusing to trust any release (docs/runbooks/provision-host.md)"
    deploy_blocked cosign-key "no cosign.pub on the host, so no release is trusted" || true
    exit 1
fi
if ! api_digest="$(resolve_digest "${RELEASE_PREFIX}-api:${tag}")" \
    || ! web_digest="$(resolve_digest "${RELEASE_PREFIX}-web:${tag}")" \
    || ! proxy_digest="$(resolve_digest "${RELEASE_PREFIX}-proxy:${tag}")"; then
    log "cannot pull the images of ${tag}"
    deploy_blocked images "the images of ${tag} cannot be pulled" || true
    exit 1
fi
deploy_unblocked cosign-key images || true
for ref in "$api_digest" "$web_digest" "$proxy_digest"; do
    if ! verify_signature "$ref"; then
        log "cosign signature did not verify for ${ref} with any trusted key; refusing this release"
        write_state "state/last_failed_tag" "$tag"
        deploy_alert_failed "$tag" "a cosign signature did not verify" || true
        exit 1
    fi
done
log "signatures verified; installing host files of ${revision} into releases/${tag}"

release_dir="$ROOT/releases/$tag"
rm -rf "$release_dir"
mkdir -p "$release_dir"
work="$(mktemp -d)"
container="$(docker create "$proxy_digest")"
trap 'docker rm "$container" > /dev/null 2>&1 || true; rm -rf "$work"' EXIT
docker cp "$container:/usr/share/bms-deploy" "$work/deploy" > /dev/null
src="$work/deploy"

install -m 644 "$src/$COMPOSE_SOURCE" "$release_dir/compose.yml"
for script in deploy.sh backup.sh restore-drill.sh monitor.sh pull-staging.sh demo-reset.sh; do
    # demo-reset.sh arrived with issue #1124: a pointer moved back to an older release, which has none, still deploys.
    [[ -e "$src/$script" || "$script" != demo-reset.sh ]] || continue
    install -m 755 "$src/$script" "$release_dir/$script"
done
for dir in postgres sql systemd; do
    cp -R "$src/$dir" "$release_dir/$dir"
done
# The unit runs with UMask=0077, but the postgres container (another uid) must read initdb/ and sql/.
# Both hold no secrets, only scripts and SQL.
chmod -R a+rX "$release_dir/postgres" "$release_dir/sql"
# postgres mounts the host's fixed postgres/initdb (compose.pi-staging.yml), which is refreshed only after a deploy
# succeeds. On a new host it is missing, or empty when a compose command ran first (Docker creates a missing bind
# source as an empty folder), so seed it from this release before the first deploy. The seed comes from a release
# that has not deployed yet; if that deploy fails the seed stays until the next good deploy refreshes it.
if [[ -z "$(ls -A "$ROOT/postgres/initdb" 2> /dev/null)" ]]; then
    sync_initdb "$release_dir"
fi

status=0
BMS_HOST_ROOT="$ROOT" DOCKER_CONFIG="$ROOT/dockercfg" BMS_STATE_DIR="$ROOT/state" BMS_COSIGN_PUBKEY="$ROOT/cosign.pub" BMS_COSIGN_PUBKEY_DIR="$ROOT/cosign.d" BMS_ENV_FILE="$ROOT/.env" \
    BMS_EDGE_SERVICES="cloudflared" \
    "$release_dir/deploy.sh" "$tag" || status=$?
case "$status" in
    0)
        rm -f state/last_failed_tag
        # Only now does the host's live path start matching this release (ADR-018 finding M3):
        # systemd, cron and the runbooks all invoke the fixed top-level names, so a failed release
        # never displaces what is actually running or this script's own next run.
        ln -sfn "releases/$tag" current
        install -m 644 "$release_dir/compose.yml" compose.yml.new && mv -f compose.yml.new compose.yml
        for script in deploy.sh backup.sh restore-drill.sh monitor.sh pull-staging.sh demo-reset.sh; do
            [[ -e "$release_dir/$script" ]] || continue
            install -m 755 "$release_dir/$script" "$script.new" && mv -f "$script.new" "$script"
        done
        for dir in sql systemd; do
            rm -rf "$dir" && cp -R "$release_dir/$dir" "$dir"
        done
        # postgres/initdb is bind-mounted into the running postgres, so it is updated in place, never removed.
        rm -rf postgres/recommended && mkdir -p postgres && cp -R "$release_dir/postgres/recommended" postgres/recommended
        sync_initdb "$release_dir"
        # ADR-018 finding L2: this user has no privilege to install unit files itself, so at least
        # make drift visible in this job's own log instead of silent (docs/runbooks/provision-host.md
        # section 8.4 still requires a human to copy a changed unit and run daemon-reload).
        unit_drift_notices systemd /etc/systemd/system
        deploy_alert_resolved "$tag" || true
        ;;
    3)
        log "another deploy holds the lock; trying again on the next run"
        rm -rf "$release_dir"
        exit 0
        ;;
    *)
        write_state "state/last_failed_tag" "$tag"
        log "deploy of ${tag} failed (exit ${status}); releases/${tag} kept for inspection"
        deploy_alert_failed "$tag" "deploy.sh exit ${status}; see state/history.log" || true
        log "not retried until state/last_failed_tag is removed"
        exit "$status"
        ;;
esac

log "removing release images other than ${tag}, ${current:-none} and those a container uses"
remove_old_images "$tag" "$current" || true
docker image prune --force > /dev/null || true

log "removing releases/ directories other than ${tag} and ${current:-none}"
find releases -mindepth 1 -maxdepth 1 -type d | while read -r dir; do
    name="$(basename "$dir")"
    if [[ "$name" != "$tag" && "$name" != "$current" ]]; then
        rm -rf "$dir"
    fi
done || true

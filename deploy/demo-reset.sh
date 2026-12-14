#!/usr/bin/env bash
# The demo business's reset on the staging host (issue #1106, issue #1124, ADR-163, docs/runbooks/demo-tenant.md).
#
#   demo-reset.sh            reset the demo business
#   demo-reset.sh --slug     print the slug it would reset, and nothing else (the runbook's commands use it)
#
# Runs the API image's reset-demo command for the business named by BMS_DEMO_TENANT_SLUG (in /opt/bms/.env; demoshop when
# unset or empty), with docker compose run, exactly as the API runs. bms-demo-reset.service calls it each night, and an
# operator may run it by hand as the bms user from any directory.
#
# compose.yml needs API_IMAGE, WEB_IMAGE and PROXY_IMAGE, which only deploy.sh exports (issue #1124). This script takes each
# one from the running container of its service in the compose project bms (labels com.docker.compose.project and
# com.docker.compose.service; one-off containers such as a compose run are left out), so the reset runs the API release that
# is live, never a tag pulled again.
#
# No deploy runs during a reset: the script holds deploy.sh's state/deploy.lock for its whole run, waiting up to
# BMS_DEMO_LOCK_WAIT seconds (900) for a deploy that holds it to end. A deploy that starts meanwhile exits 3, which the
# staging puller retries on its next run. It still refuses when a service has no running container, or two on different
# images (a deploy by hand left that state): try again when it ends.
#
# A good run writes state/last_demo_reset_ok and a failed one state/last_demo_reset_error, which monitor.sh reports.
# Exit status: 0 reset; 1 refused or failed (reset-demo's own refusals included); 2 a bad setting or argument.
# Tests: deploy/tests/demo-reset-test.sh.
set -euo pipefail
exec < /dev/null

cd "$(dirname "$0")"
STATE_DIR="${BMS_STATE_DIR:-$PWD/state}"
ENV_FILE="${BMS_ENV_FILE:-$PWD/.env}"
LOCK_WAIT="${BMS_DEMO_LOCK_WAIT:-900}"
PROJECT=bms
JAVA_OPTS='-XX:MaxRAMPercentage=50 -XX:+UseSerialGC -XX:TieredStopAtLevel=1'

stamp() { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() { echo "[demo-reset $(stamp)] $*"; }

fail() {
    local status="$1" reason="$2"
    log "$reason" >&2
    mkdir -p "$STATE_DIR"
    printf '%s FAILED %s\n' "$(stamp)" "$reason" > "$STATE_DIR/last_demo_reset_error.tmp"
    mv -f "$STATE_DIR/last_demo_reset_error.tmp" "$STATE_DIR/last_demo_reset_error"
    exit "$status"
}

# BMS_DEMO_TENANT_SLUG as Compose reads the env file: the last assignment wins, an `export ` prefix is allowed, a value in
# single or double quotes is taken as quoted, and an unquoted value ends at a space before `#`. The environment wins over
# the file. Empty means demoshop.
setting_slug() {
    local line value=""
    if [[ -n "${BMS_DEMO_TENANT_SLUG:-}" ]]; then
        value="$BMS_DEMO_TENANT_SLUG"
    elif [[ -r "$ENV_FILE" ]]; then
        line="$(grep -E '^[[:space:]]*(export[[:space:]]+)?BMS_DEMO_TENANT_SLUG[[:space:]]*=' "$ENV_FILE" | tail -n 1 || true)"
        value="$(sed -E 's/^[[:space:]]*(export[[:space:]]+)?BMS_DEMO_TENANT_SLUG[[:space:]]*=[[:space:]]*//' <<< "$line")"
        if [[ "$value" =~ ^\"([^\"]*)\" || "$value" =~ ^\'([^\']*)\' ]]; then
            value="${BASH_REMATCH[1]}"
        else
            value="$(sed -E 's/[[:space:]]+#.*$//; s/[[:space:]]+$//' <<< "$value")"
        fi
    fi
    echo "${value:-demoshop}"
}

# The image reference the running containers of one compose service were created from; refuses none, or two different.
running_image() {
    local service="$1" ids id images=""
    if ! ids="$(docker ps --quiet --filter "label=com.docker.compose.project=$PROJECT" \
            --filter "label=com.docker.compose.service=$service" --filter "label=com.docker.compose.oneoff=False")"; then
        fail 1 "docker ps failed while looking for the running $service container; is Docker up and may this user use it?"
    fi
    for id in $ids; do
        images+="$(docker inspect --format '{{.Config.Image}}' "$id")"$'\n'
    done
    images="$(sort -u <<< "$images" | sed '/^$/d')"
    if [[ -z "$images" ]]; then
        fail 1 "no running $service container in compose project $PROJECT; is the release deployed?"
    fi
    if (( $(wc -l <<< "$images") > 1 )); then
        fail 1 "the running $service containers use different images (a deploy is switching them); try again when it ends"
    fi
    echo "$images"
}

SLUG="$(setting_slug)"
case "${1:-}" in
    "") ;;
    --slug) echo "$SLUG"; exit 0 ;;
    *) echo "usage: demo-reset.sh [--slug]" >&2; exit 2 ;;
esac
if [[ ! "$SLUG" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]]; then
    fail 2 "BMS_DEMO_TENANT_SLUG '$SLUG' is not a business slug (lower-case letters, digits and hyphens)"
fi

mkdir -p "$STATE_DIR"
exec 9> "$STATE_DIR/deploy.lock"
if ! flock --wait "$LOCK_WAIT" 9; then
    fail 1 "a deploy held state/deploy.lock for more than ${LOCK_WAIT}s; reset not started, try again when it ends"
fi

API_IMAGE="$(running_image api)"
WEB_IMAGE="$(running_image web)"
PROXY_IMAGE="$(running_image proxy)"
export API_IMAGE WEB_IMAGE PROXY_IMAGE

log "reset-demo --tenant ${SLUG} with ${API_IMAGE}"
status=0
# fd 9 (the lock) stays open in docker compose, which is fine: the lock is meant to last as long as the run.
docker compose --project-name "$PROJECT" --file compose.yml --env-file "$ENV_FILE" run --rm --no-deps -T \
    -e JAVA_TOOL_OPTIONS="$JAVA_OPTS" api reset-demo --tenant "$SLUG" || status=$?
if (( status != 0 )); then
    fail 1 "reset-demo exit ${status}"
fi
printf '%s\n' "$(stamp)" > "$STATE_DIR/last_demo_reset_ok.tmp"
mv -f "$STATE_DIR/last_demo_reset_ok.tmp" "$STATE_DIR/last_demo_reset_ok"
log "reset of ${SLUG} done"

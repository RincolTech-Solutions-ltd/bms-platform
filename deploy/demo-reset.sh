#!/usr/bin/env bash
# The demo business's reset on the staging host (issue #1106, issue #1124, ADR-163, docs/runbooks/demo-tenant.md).
#
#   demo-reset.sh
#
# Runs the API image's reset-demo command for the business named by BMS_DEMO_TENANT_SLUG (in /opt/bms/.env; demoshop when
# unset or empty), with docker compose run, exactly as the API runs. bms-demo-reset.service calls it each night, and an
# operator may run it by hand as the bms user from any directory.
#
# compose.yml needs API_IMAGE, WEB_IMAGE and PROXY_IMAGE, which only deploy.sh exports (issue #1124). This script takes each
# one from the running container of its service in the compose project bms (labels com.docker.compose.project and
# com.docker.compose.service), so the reset runs the API release that is live, never a tag pulled again. It refuses when a
# service has no running container, or two running different images (a deploy is switching it): try again when it ends.
#
# A good run writes state/last_demo_reset_ok and a failed one state/last_demo_reset_error, which monitor.sh reports.
# Exit status: 0 reset; 1 refused or failed (reset-demo's own refusals included); 2 a bad setting.
# Tests: deploy/tests/demo-reset-test.sh.
set -euo pipefail
exec < /dev/null

cd "$(dirname "$0")"
STATE_DIR="${BMS_STATE_DIR:-$PWD/state}"
ENV_FILE="${BMS_ENV_FILE:-$PWD/.env}"
PROJECT=bms
JAVA_OPTS='-XX:MaxRAMPercentage=50 -XX:+UseSerialGC -XX:TieredStopAtLevel=1'

stamp() { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() { echo "[demo-reset $(stamp)] $*"; }
mkdir -p "$STATE_DIR"

fail() {
    local status="$1" reason="$2"
    log "$reason" >&2
    printf '%s FAILED %s\n' "$(stamp)" "$reason" > "$STATE_DIR/last_demo_reset_error.tmp"
    mv -f "$STATE_DIR/last_demo_reset_error.tmp" "$STATE_DIR/last_demo_reset_error"
    exit "$status"
}

# The last BMS_DEMO_TENANT_SLUG= line of the env file, without surrounding quotes, as compose reads it. The environment wins.
setting_slug() {
    local value=""
    if [[ -n "${BMS_DEMO_TENANT_SLUG:-}" ]]; then
        value="$BMS_DEMO_TENANT_SLUG"
    elif [[ -r "$ENV_FILE" ]]; then
        value="$(sed -n 's/^[[:space:]]*BMS_DEMO_TENANT_SLUG[[:space:]]*=[[:space:]]*//p' "$ENV_FILE" | tail -n 1)"
        value="${value%"${value##*[![:space:]]}"}"
        value="${value#\"}" value="${value%\"}"
        value="${value#\'}" value="${value%\'}"
    fi
    echo "${value:-demoshop}"
}

# The image reference the running container of one compose service was created from.
running_image() {
    local service="$1" ids id images=""
    ids="$(docker ps --quiet --filter "label=com.docker.compose.project=$PROJECT" \
        --filter "label=com.docker.compose.service=$service")"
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
if [[ ! "$SLUG" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]]; then
    fail 2 "BMS_DEMO_TENANT_SLUG '$SLUG' is not a business slug (lower-case letters, digits and hyphens)"
fi

API_IMAGE="$(running_image api)"
WEB_IMAGE="$(running_image web)"
PROXY_IMAGE="$(running_image proxy)"
export API_IMAGE WEB_IMAGE PROXY_IMAGE

log "reset-demo --tenant ${SLUG} with ${API_IMAGE}"
status=0
docker compose --project-name "$PROJECT" --file compose.yml --env-file "$ENV_FILE" run --rm --no-deps -T \
    -e JAVA_TOOL_OPTIONS="$JAVA_OPTS" api reset-demo --tenant "$SLUG" || status=$?
if (( status != 0 )); then
    fail 1 "reset-demo exit ${status}"
fi
printf '%s\n' "$(stamp)" > "$STATE_DIR/last_demo_reset_ok.tmp"
mv -f "$STATE_DIR/last_demo_reset_ok.tmp" "$STATE_DIR/last_demo_reset_ok"
log "reset of ${SLUG} done"

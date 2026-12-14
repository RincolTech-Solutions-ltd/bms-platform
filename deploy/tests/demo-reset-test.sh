#!/usr/bin/env bash
# Tests for deploy/demo-reset.sh and its unit (issue #1124). No Docker: docker is a stub on PATH that lists the containers of
# $WORK/containers ("id service image" lines) and records each compose run. Run: bash deploy/tests/demo-reset-test.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAILURES=0

mkdir -p "$WORK/bin" "$WORK/host"
cat > "$WORK/bin/docker" <<'EOF'
#!/usr/bin/env bash
# The docker stub: ps and inspect read $STUB_DIR/containers; compose records its images and arguments.
case "$1" in
    ps)
        project="" service=""
        for arg in "$@"; do
            case "$arg" in
                label=com.docker.compose.project=*) project="${arg#*project=}" ;;
                label=com.docker.compose.service=*) service="${arg#*service=}" ;;
            esac
        done
        [[ "$project" == bms ]] || exit 0
        awk -v s="$service" '$2 == s { print $1 }' "$STUB_DIR/containers"
        ;;
    inspect)
        awk -v id="${!#}" '$1 == id { print $3 }' "$STUB_DIR/containers"
        ;;
    compose)
        printf '%s %s %s | %s\n' "${API_IMAGE:-}" "${WEB_IMAGE:-}" "${PROXY_IMAGE:-}" "$*" >> "$STUB_DIR/runs"
        exit "${STUB_RUN_STATUS:-0}"
        ;;
    *) exit 1 ;;
esac
EOF
chmod +x "$WORK/bin/docker"
cp "$REPO/deploy/demo-reset.sh" "$WORK/host/demo-reset.sh"
export PATH="$WORK/bin:$PATH" STUB_DIR="$WORK"

check() {
    local name="$1"
    shift
    if "$@"; then
        echo "ok   $name"
    else
        echo "FAIL $name"
        FAILURES=$((FAILURES + 1))
    fi
}

fresh() {
    rm -rf "$WORK/host/state" "$WORK/runs" "$WORK/host/.env"
    : > "$WORK/runs"
    printf '%s\n' "a1 api ghcr.io/x/bms-platform-api@sha256:aaa" "w1 web ghcr.io/x/bms-platform-web@sha256:bbb" \
        "p1 proxy ghcr.io/x/bms-platform-proxy@sha256:ccc" "z1 postgres postgres:17" > "$WORK/containers"
    printf 'BMS_DEMO_LOGIN_PASSWORD=made-up-demo-password\n' > "$WORK/host/.env"
    unset BMS_DEMO_TENANT_SLUG STUB_RUN_STATUS
}

run() { (cd / && "$WORK/host/demo-reset.sh") > "$WORK/out" 2>&1; echo $? > "$WORK/status"; }
status_is() { [[ "$(cat "$WORK/status")" == "$1" ]]; }
ran_with() { grep -qF -- "$1" "$WORK/runs"; }
never_ran() { [[ ! -s "$WORK/runs" ]]; }
ok_written() { [[ -s "$WORK/host/state/last_demo_reset_ok" && ! -e "$WORK/host/state/last_demo_reset_error" ]]; }
error_says() { grep -qF -- "$1" "$WORK/host/state/last_demo_reset_error" && [[ ! -e "$WORK/host/state/last_demo_reset_ok" ]]; }

# 1. Defaults: the slug demoshop, the running images, the env file and the compose file of the script's own directory.
fresh
run
check "default run exits 0" status_is 0
check "default slug is demoshop" ran_with "reset-demo --tenant demoshop"
check "images come from the running containers" \
    ran_with "ghcr.io/x/bms-platform-api@sha256:aaa ghcr.io/x/bms-platform-web@sha256:bbb ghcr.io/x/bms-platform-proxy@sha256:ccc |"
check "compose runs project bms with the host's env file" \
    ran_with "--project-name bms --file compose.yml --env-file $WORK/host/.env run --rm --no-deps -T"
check "a good run writes last_demo_reset_ok only" ok_written

# 2. The slug comes from BMS_DEMO_TENANT_SLUG in .env (the last line, quotes taken off); the environment wins over the file.
fresh
printf 'BMS_DEMO_TENANT_SLUG=old\nBMS_DEMO_TENANT_SLUG="demo-two"\n' >> "$WORK/host/.env"
run
check "slug read from .env" ran_with "reset-demo --tenant demo-two"
fresh
printf 'BMS_DEMO_TENANT_SLUG=from-file\n' >> "$WORK/host/.env"
BMS_DEMO_TENANT_SLUG=from-env run
check "environment slug wins" ran_with "reset-demo --tenant from-env"
fresh
printf 'BMS_DEMO_TENANT_SLUG=\n' >> "$WORK/host/.env"
run
check "an empty setting means demoshop" ran_with "reset-demo --tenant demoshop"

# 3. A slug that is not a slug is refused before anything runs.
fresh
printf "BMS_DEMO_TENANT_SLUG='x; rm'\n" >> "$WORK/host/.env"
run
check "bad slug exits 2" status_is 2
check "bad slug runs nothing" never_ran
check "bad slug is recorded" error_says "is not a business slug"

# 4. A service without a running container, or one mid-switch with two images, is refused.
fresh
sed -i '/ proxy /d' "$WORK/containers"
run
check "no proxy container exits 1" status_is 1
check "no proxy container runs nothing" never_ran
check "no proxy container is recorded" error_says "no running proxy container"
fresh
echo "a2 api ghcr.io/x/bms-platform-api@sha256:ddd" >> "$WORK/containers"
run
check "two api images exit 1" status_is 1
check "two api images run nothing" never_ran
check "two api images are recorded" error_says "a deploy is switching them"
fresh
echo "a2 api ghcr.io/x/bms-platform-api@sha256:aaa" >> "$WORK/containers"
run
check "two api containers of one image run" ran_with "reset-demo --tenant demoshop"

# 5. A failed reset-demo is recorded with its exit status, and a later good run is recorded after it.
fresh
STUB_RUN_STATUS=1 run
check "failed reset exits 1" status_is 1
check "failed reset is recorded" error_says "FAILED reset-demo exit 1"
check "the error file starts with its time, for monitor.sh" \
    grep -qE '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z FAILED' "$WORK/host/state/last_demo_reset_error"

# 6. The unit and the release carry the script: the unit calls it, makes the log the bms user's as root first, and names no slug.
UNIT="$REPO/deploy/systemd/bms-demo-reset.service"
check "the unit runs /opt/bms/demo-reset.sh" grep -qx 'ExecStart=/opt/bms/demo-reset.sh' "$UNIT"
first_pre() { grep -m 1 '^ExecStartPre=' "$UNIT"; }
check "the first ExecStartPre runs as root and chowns the log" \
    bash -c "$(declare -f first_pre); UNIT='$UNIT'; first_pre | grep -q '^ExecStartPre=+.*chown bms:bms .*/opt/bms/state/demo-reset.log'"
check "the unit names no slug" bash -c "! grep -q -- '--tenant' '$UNIT'"
check "the proxy image carries the script" grep -q '^COPY .* demo-reset.sh /usr/share/bms-deploy/' "$REPO/deploy/caddy/Dockerfile"
check "the puller installs the script twice (release and live)" \
    bash -c "[[ \$(grep -c 'for script in .* demo-reset.sh; do' '$REPO/deploy/pull-staging.sh') == 2 ]]"

if (( FAILURES > 0 )); then
    echo "$FAILURES check(s) failed"
    exit 1
fi
echo "all demo-reset checks passed"

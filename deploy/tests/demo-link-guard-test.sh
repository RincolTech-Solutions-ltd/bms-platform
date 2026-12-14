#!/usr/bin/env bash
# Test for issue #1107 (ADR-164): deploy.sh refuses a production .env that sets BMS_DEMO_SHOP_URL,
# and allows it on staging or when empty. Runs deploy.sh's own demo_link_allowed (copied out of the
# script). Needs bash only.
# Run: bash deploy/tests/demo-link-guard-test.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAILURES=0
ok() { echo "ok   $1"; }
fail() { echo "FAIL $1"; FAILURES=$(( FAILURES + 1 )); }

eval "$(sed -n '/^log() {/p; /^env_value() {/,/^}/p; /^demo_link_allowed() {/,/^}/p' "$REPO/deploy/deploy.sh")"

check() {
    local name="$1" want="$2" content="$3"
    printf '%s\n' "$content" > "$WORK/env"
    if demo_link_allowed "$WORK/env" > /dev/null; then got=allowed; else got=refused; fi
    if [[ "$got" == "$want" ]]; then ok "$name: $got"; else fail "$name: wanted $want, got $got"; fi
}

URL=https://demoshop-bms-staging.rincoltech.com/sign-in
check "production with a link" refused "BMS_ENVIRONMENT=production
BMS_DEMO_SHOP_URL=$URL"
check "no environment (compose default production) with a link" refused "BMS_DEMO_SHOP_URL=$URL"
check "quoted production with a quoted link" refused "BMS_ENVIRONMENT=\"production\"
BMS_DEMO_SHOP_URL=\"$URL\""
check "production with an empty link" allowed "BMS_ENVIRONMENT=production
BMS_DEMO_SHOP_URL="
check "production without the line" allowed "BMS_ENVIRONMENT=production"
check "staging with a link" allowed "BMS_ENVIRONMENT=staging
BMS_DEMO_SHOP_URL=$URL"
check "last line wins" allowed "BMS_ENVIRONMENT=production
BMS_DEMO_SHOP_URL=$URL
BMS_DEMO_SHOP_URL="

check "Production in capitals with a link" refused "BMS_ENVIRONMENT=Production
BMS_DEMO_SHOP_URL=$URL"
check "production with an inline comment" refused "BMS_ENVIRONMENT=production # prod
BMS_DEMO_SHOP_URL=$URL"
check "export prefix on the link" refused "BMS_ENVIRONMENT=production
export BMS_DEMO_SHOP_URL=$URL"
check "leading spaces and spaces around =" refused "BMS_ENVIRONMENT=production
   BMS_DEMO_SHOP_URL = $URL"
check "an unknown environment with a link" refused "BMS_ENVIRONMENT=dev
BMS_DEMO_SHOP_URL=$URL"
check "Staging in capitals with an inline comment" allowed "BMS_ENVIRONMENT=Staging # pi
BMS_DEMO_SHOP_URL=$URL"
check "CRLF staging" allowed "$(printf 'BMS_ENVIRONMENT=staging\r\nBMS_DEMO_SHOP_URL=%s\r' "$URL")"
check "a commented-out link" allowed "BMS_ENVIRONMENT=production
# BMS_DEMO_SHOP_URL=$URL"

if (( FAILURES > 0 )); then echo "$FAILURES failure(s)"; exit 1; fi
echo "all passed"

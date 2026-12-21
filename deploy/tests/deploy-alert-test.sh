#!/usr/bin/env bash
# Tests for the failed deploy alert of deploy/pull-staging.sh (issue #1334). No network, no Docker: the script's own alert
# functions are copied out and run against a scratch state directory, with Telegram replaced by a file and the clock by a
# variable. Run: bash deploy/tests/deploy-alert-test.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAILURES=0

ok() { echo "ok   $1"; }
fail() { echo "FAIL $1"; FAILURES=$(( FAILURES + 1 )); }

sed -n \
    -e '/^write_state() {/,/^}/p' \
    -e '/^iso() {/p' \
    -e '/^env_value() {/,/^}/p' \
    -e '/^DEPLOY_ALERT_REPEAT_HOURS=/p' \
    -e '/^deploy_alert_prefix() {/,/^}/p' \
    -e '/^deploy_alert_failed() {/,/^}/p' \
    -e '/^deploy_alert_still() {/,/^}/p' \
    -e '/^deploy_alert_resolved() {/,/^}/p' \
    "$HERE/../pull-staging.sh" > "$WORK/functions.sh"
# shellcheck source=/dev/null
. "$WORK/functions.sh"
for f in env_value deploy_alert_failed deploy_alert_still deploy_alert_resolved write_state; do
    declare -F "$f" > /dev/null || { echo "FAIL could not copy $f out of pull-staging.sh"; exit 1; }
done

ROOT="$WORK/host"
SENT="$WORK/sent"
NOW=1800000000
TELEGRAM_UP=yes
log() { :; }
now() { echo "$NOW"; }
# The stub keeps the real function's first check: no token or chat in .env, nothing is sent.
telegram_send() {
    [[ -n "$(env_value BMS_TELEGRAM_BOT_TOKEN)" && -n "$(env_value BMS_TELEGRAM_OPERATOR_CHAT_ID)" ]] || return 1
    [[ "$TELEGRAM_UP" == "yes" ]] || return 1
    printf '%s\n' "$1" >> "$SENT"
}

fresh() {
    rm -rf "$ROOT" "$SENT"
    mkdir -p "$ROOT/state"
    cd "$ROOT" || exit 1
    : > "$SENT"
    printf 'BMS_ENVIRONMENT=staging\nBMS_TELEGRAM_BOT_TOKEN="000:fabricated"\nBMS_TELEGRAM_OPERATOR_CHAT_ID=-100\n' > .env
    # shellcheck disable=SC2034 # read by the copied alert functions
    NOW=1800000000 TELEGRAM_UP=yes current="sha-1111111"
}
sent() { wc -l < "$SENT" | tr -d ' '; }

# 1. A failed release sends one PROBLEM, naming the tag and the release that stays live; failing again sends nothing more.
fresh
deploy_alert_failed sha-2222222 "deploy.sh exit 1"
deploy_alert_failed sha-2222222 "deploy.sh exit 1"
if [[ "$(sent)" == 1 ]] && grep -q '^\[BMS staging\] PROBLEM deploy: sha-2222222 did not deploy (deploy.sh exit 1); staging stays on sha-1111111' "$SENT"; then
    ok "a failed release sends one PROBLEM"
else
    fail "a failed release sends one PROBLEM: $(cat "$SENT")"
fi

# 2. Every two-minute run that finds the failed tag again stays quiet until six hours have passed, then says STILL FAILING once.
NOW=$(( 1800000000 + 5 * 3600 ))
deploy_alert_still sha-2222222
if [[ "$(sent)" == 1 ]]; then ok "quiet before six hours"; else fail "quiet before six hours: $(cat "$SENT")"; fi
NOW=$(( 1800000000 + 6 * 3600 ))
deploy_alert_still sha-2222222
deploy_alert_still sha-2222222
if [[ "$(sent)" == 2 ]] && tail -n 1 "$SENT" | grep -q '^\[BMS staging\] STILL FAILING deploy: sha-2222222 has not deployed since'; then
    ok "STILL FAILING once after six hours"
else
    fail "STILL FAILING once after six hours: $(cat "$SENT")"
fi
NOW=$(( 1800000000 + 12 * 3600 ))
deploy_alert_still sha-2222222
if [[ "$(sent)" == 3 ]]; then ok "and again six hours later"; else fail "and again six hours later: $(cat "$SENT")"; fi

# 3. A good release says RESOLVED once and forgets the failure.
deploy_alert_resolved sha-3333333
deploy_alert_resolved sha-3333333
if [[ "$(sent)" == 4 && ! -e state/deploy_alert ]] && tail -n 1 "$SENT" | grep -q 'RESOLVED deploy: sha-3333333 is live (sha-2222222 failed from'; then
    ok "RESOLVED once on the next good release"
else
    fail "RESOLVED once on the next good release: $(cat "$SENT")"
fi

# 4. A good release with no failure announced sends nothing.
fresh
deploy_alert_resolved sha-3333333
if [[ "$(sent)" == 0 ]]; then ok "no RESOLVED without a failure"; else fail "no RESOLVED without a failure"; fi

# 5. A tag that failed before this alert existed (state/last_failed_tag only) is announced on the next run.
fresh
deploy_alert_still sha-4444444
if [[ "$(sent)" == 1 ]] && grep -q 'PROBLEM deploy: sha-4444444' "$SENT"; then
    ok "an old failure with no alert is announced"
else
    fail "an old failure with no alert is announced: $(cat "$SENT")"
fi

# 6. Telegram down: nothing is recorded, so the next run tries again; never an error that stops the script.
fresh
TELEGRAM_UP=no
deploy_alert_failed sha-5555555 "deploy.sh exit 1" || fail "an unsent alert returned non-zero"
if [[ ! -e state/deploy_alert ]]; then ok "an unsent alert is not recorded"; else fail "an unsent alert is not recorded"; fi
TELEGRAM_UP=yes
deploy_alert_still sha-5555555
if [[ "$(sent)" == 1 ]]; then ok "and is sent on the next run"; else fail "and is sent on the next run"; fi

# 7. No Telegram settings in .env: nothing sent, nothing recorded, no error.
fresh
printf 'BMS_ENVIRONMENT=staging\n' > .env
deploy_alert_failed sha-6666666 "deploy.sh exit 1" || fail "no settings returned non-zero"
if [[ "$(sent)" == 0 && ! -e state/deploy_alert ]]; then ok "no settings, no message"; else fail "no settings, no message"; fi

# 8. A new failed tag after another failed one is a new PROBLEM.
fresh
deploy_alert_failed sha-7777777 "deploy.sh exit 1"
deploy_alert_failed sha-8888888 "a cosign signature did not verify"
if [[ "$(sent)" == 2 ]] && tail -n 1 "$SENT" | grep -q 'PROBLEM deploy: sha-8888888'; then
    ok "a second failed tag is a new PROBLEM"
else
    fail "a second failed tag is a new PROBLEM: $(cat "$SENT")"
fi

# 9. The script calls each alert where it should, and never lets one stop it.
script="$HERE/../pull-staging.sh"
# shellcheck disable=SC2016 # the calls are matched as written, not expanded
for call in 'deploy_alert_still "$tag" || true' 'deploy_alert_resolved "$tag" || true' \
    'deploy_alert_failed "$tag" "a cosign signature did not verify" || true' \
    'deploy_alert_failed "$tag" "deploy.sh exit ${status}; see state/history.log" || true'; do
    if grep -qF -- "$call" "$script"; then ok "pull-staging.sh runs: $call"; else fail "pull-staging.sh runs: $call"; fi
done

if (( FAILURES > 0 )); then
    echo "$FAILURES failure(s)"
    exit 1
fi
echo "all passed"

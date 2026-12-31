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
    -e '/^DEPLOY_BLOCK_GRACE_MINUTES=/p' \
    -e '/^DEPLOY_LOCK_ALERT_MINUTES=/p' \
    -e '/^lock_held() {/,/^}/p' \
    -e '/^DEPLOY_ALERT_RECOVERY=/p' \
    -e '/^deploy_alert_prefix() {/,/^}/p' \
    -e '/^telegram_configured() {/,/^}/p' \
    -e '/^alert_problem() {/,/^}/p' \
    -e '/^alert_resolved() {/,/^}/p' \
    -e '/^deploy_alert_failed() {/,/^}/p' \
    -e '/^deploy_alert_resolved() {/,/^}/p' \
    -e '/^deploy_blocked() {/,/^}/p' \
    -e '/^deploy_unblocked() {/,/^}/p' \
    -e '/^RUNS_API=/p' \
    -e '/^release_stopped_check() {/,/^}/p' \
    "$HERE/../pull-staging.sh" > "$WORK/functions.sh"
# shellcheck source=/dev/null
. "$WORK/functions.sh"
for f in env_value telegram_configured alert_problem alert_resolved deploy_alert_failed deploy_alert_resolved deploy_blocked \
    deploy_unblocked write_state lock_held release_stopped_check; do
    declare -F "$f" > /dev/null || { echo "FAIL could not copy $f out of pull-staging.sh"; exit 1; }
done

ROOT="$WORK/host"
SENT="$WORK/sent"
NOW=1800000000
TELEGRAM_UP=yes
LOG="$WORK/log"
log() { printf '%s\n' "$*" >> "$LOG"; }
now() { echo "$NOW"; }
# The stub keeps the real function's first check: no token or chat in .env, nothing is sent.
telegram_send() {
    telegram_configured || return 1
    [[ "$TELEGRAM_UP" == "yes" ]] || return 1
    printf '%s\n' "$1" >> "$SENT"
}

fresh() {
    rm -rf "$ROOT" "$SENT" "$LOG"
    mkdir -p "$ROOT/state"
    cd "$ROOT" || exit 1
    : > "$SENT"
    : > "$LOG"
    printf 'BMS_ENVIRONMENT=staging\nBMS_TELEGRAM_BOT_TOKEN="000:fabricated"\nBMS_TELEGRAM_OPERATOR_CHAT_ID=-100\n' > .env
    # shellcheck disable=SC2034 # read by the copied alert functions
    NOW=1800000000 TELEGRAM_UP=yes current="sha-1111111"
}
sent() { wc -l < "$SENT" | tr -d ' '; }
logged() { grep -c "$1" "$LOG" || true; }

# 1. A failed release sends one PROBLEM, naming the tag and the release that stays live; failing again sends nothing more.
fresh
deploy_alert_failed sha-2222222 "deploy.sh exit 1"
deploy_alert_failed sha-2222222 "it failed before and is not retried"
if [[ "$(sent)" == 1 ]] && grep -q '^\[BMS staging\] PROBLEM deploy: sha-2222222 did not deploy (deploy.sh exit 1); staging stays on sha-1111111' "$SENT"; then
    ok "a failed release sends one PROBLEM"
else
    fail "a failed release sends one PROBLEM: $(cat "$SENT")"
fi

# 2. Every two-minute run that finds the failed tag again stays quiet until six hours have passed, then says STILL FAILING once.
NOW=$(( 1800000000 + 5 * 3600 ))
deploy_alert_failed sha-2222222 "it failed before and is not retried"
if [[ "$(sent)" == 1 ]]; then ok "quiet before six hours"; else fail "quiet before six hours: $(cat "$SENT")"; fi
NOW=$(( 1800000000 + 6 * 3600 ))
deploy_alert_failed sha-2222222 "it failed before and is not retried"
deploy_alert_failed sha-2222222 "it failed before and is not retried"
if [[ "$(sent)" == 2 ]] && tail -n 1 "$SENT" | grep -q '^\[BMS staging\] STILL FAILING deploy: sha-2222222 has not deployed since 2027-01-15T08:00:00Z'; then
    ok "STILL FAILING once after six hours, with the time it first failed"
else
    fail "STILL FAILING once after six hours: $(cat "$SENT")"
fi
NOW=$(( 1800000000 + 12 * 3600 ))
deploy_alert_failed sha-2222222 "it failed before and is not retried"
if [[ "$(sent)" == 3 ]]; then ok "and again six hours later"; else fail "and again six hours later: $(cat "$SENT")"; fi

# 3. A good release says RESOLVED once and forgets the failure.
deploy_alert_resolved sha-3333333
deploy_alert_resolved sha-3333333
if [[ "$(sent)" == 4 && ! -e state/deploy_alert ]] && tail -n 1 "$SENT" | grep -q 'RESOLVED deploy: sha-3333333 is live (sha-2222222 failed from 2027-01-15T08:00:00Z)'; then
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
deploy_alert_failed sha-4444444 "it failed before and is not retried"
if [[ "$(sent)" == 1 ]] && grep -q 'PROBLEM deploy: sha-4444444 did not deploy (it failed before and is not retried)' "$SENT"; then
    ok "an old failure with no alert is announced"
else
    fail "an old failure with no alert is announced: $(cat "$SENT")"
fi

# 6. Telegram down: PROBLEM is tried again on the next run, never an error that stops the script.
fresh
TELEGRAM_UP=no
deploy_alert_failed sha-5555555 "deploy.sh exit 1" || fail "an unsent alert returned non-zero"
TELEGRAM_UP=yes
NOW=$(( NOW + 120 ))
deploy_alert_failed sha-5555555 "it failed before and is not retried"
if [[ "$(sent)" == 1 ]] && grep -q 'PROBLEM deploy: sha-5555555' "$SENT"; then
    ok "an unsent PROBLEM is sent on the next run"
else
    fail "an unsent PROBLEM is sent on the next run: $(cat "$SENT")"
fi

# 7. RESOLVED that Telegram did not take is kept and sent on the next run (the pointer then names the live release).
TELEGRAM_UP=no
deploy_alert_resolved sha-6666666 || fail "an unsent RESOLVED returned non-zero"
if [[ -e state/deploy_alert && "$(sent)" == 1 ]]; then ok "an unsent RESOLVED is kept"; else fail "an unsent RESOLVED is kept"; fi
TELEGRAM_UP=yes
deploy_alert_resolved sha-6666666
if [[ "$(sent)" == 2 && ! -e state/deploy_alert ]] && tail -n 1 "$SENT" | grep -q 'RESOLVED deploy: sha-6666666 is live'; then
    ok "and sent on the next run"
else
    fail "and sent on the next run: $(cat "$SENT")"
fi

# 8. No Telegram settings: nothing sent, no error, and one log line per failed release, not one every two minutes.
fresh
printf 'BMS_ENVIRONMENT=staging\n' > .env
deploy_alert_failed sha-7777777 "deploy.sh exit 1" || fail "no settings returned non-zero"
for run in 1 2 3 4 5; do
    NOW=$(( NOW + 120 * run ))
    deploy_alert_failed sha-7777777 "it failed before and is not retried"
done
if [[ "$(sent)" == 0 && "$(logged 'Telegram is not configured')" == 1 ]]; then
    ok "no settings: no message and one log line"
else
    fail "no settings: no message and one log line: $(cat "$LOG")"
fi
NOW=$(( 1800000000 + 6 * 3600 + 60 ))
deploy_alert_failed sha-7777777 "it failed before and is not retried"
if [[ "$(logged 'Telegram is not configured')" == 2 ]]; then ok "and again after six hours"; else fail "and again after six hours"; fi
deploy_alert_resolved sha-8888888
if [[ "$(sent)" == 0 && ! -e state/deploy_alert ]]; then ok "no settings: a good release forgets it"; else fail "no settings: a good release forgets it"; fi

# 9. A new failed tag after another failed one is a new PROBLEM.
fresh
deploy_alert_failed sha-7777777 "deploy.sh exit 1"
deploy_alert_failed sha-8888888 "a cosign signature did not verify"
if [[ "$(sent)" == 2 ]] && tail -n 1 "$SENT" | grep -q 'PROBLEM deploy: sha-8888888'; then
    ok "a second failed tag is a new PROBLEM"
else
    fail "a second failed tag is a new PROBLEM: $(cat "$SENT")"
fi

# 10. A run blocked before any release (pointer pull, labels, no cosign.pub, images) is quiet for ten minutes, then PROBLEM
#     once, STILL FAILING after six hours, and RESOLVED when the run gets past that cause.
fresh
deploy_blocked pull "the staging pointer cannot be pulled"
NOW=$(( 1800000000 + 8 * 60 ))
deploy_blocked pull "the staging pointer cannot be pulled"
if [[ "$(sent)" == 0 ]]; then ok "a blocked run is quiet for ten minutes"; else fail "a blocked run is quiet for ten minutes"; fi
NOW=$(( 1800000000 + 10 * 60 ))
deploy_blocked pull "the staging pointer cannot be pulled"
deploy_blocked pull "the staging pointer cannot be pulled"
if [[ "$(sent)" == 1 ]] && grep -q '^\[BMS staging\] PROBLEM deploy: staging cannot deploy (the staging pointer cannot be pulled); staging stays on sha-1111111' "$SENT"; then
    ok "then one PROBLEM"
else
    fail "then one PROBLEM: $(cat "$SENT")"
fi
NOW=$(( 1800000000 + 10 * 60 + 6 * 3600 ))
deploy_blocked pull "the staging pointer cannot be pulled"
if [[ "$(sent)" == 2 ]] && tail -n 1 "$SENT" | grep -q 'STILL FAILING deploy: staging cannot deploy since 2027-01-15T08:00:00Z'; then
    ok "STILL FAILING after six hours"
else
    fail "STILL FAILING after six hours: $(cat "$SENT")"
fi
deploy_unblocked cosign-key images
if [[ -e state/block_alert ]]; then ok "another cause does not resolve it"; else fail "another cause does not resolve it"; fi
deploy_unblocked pull labels
if [[ "$(sent)" == 3 && ! -e state/block_alert ]] && tail -n 1 "$SENT" | grep -q 'RESOLVED deploy: staging can deploy again (pull since'; then
    ok "RESOLVED when the pull works again"
else
    fail "RESOLVED when the pull works again: $(cat "$SENT")"
fi

# 11. A one-off blip shorter than ten minutes is forgotten without a message.
fresh
deploy_blocked pull "the staging pointer cannot be pulled"
NOW=$(( NOW + 120 ))
deploy_unblocked pull labels
if [[ "$(sent)" == 0 && ! -e state/block_alert ]]; then ok "a blip sends nothing"; else fail "a blip sends nothing"; fi

# 12. A failed release and a blocked run are kept apart.
fresh
deploy_alert_failed sha-9999999 "deploy.sh exit 1"
deploy_blocked cosign-key "no cosign.pub on the host"
if [[ -e state/deploy_alert && -e state/block_alert ]]; then ok "release and block alerts are separate"; else fail "release and block alerts are separate"; fi

# 14. Issue #1336: a problem that lasts does not rewrite its state file on every run, only when the line changes.
fresh
deploy_blocked pull "the staging pointer cannot be pulled"
touch -d '2000-01-01 00:00:00' state/block_alert
NOW=$(( NOW + 120 ))
deploy_blocked pull "the staging pointer cannot be pulled"
if [[ "$(stat -c %Y state/block_alert)" == "$(date -d '2000-01-01 00:00:00' +%s)" ]]; then
    ok "an unchanged problem leaves its state file alone"
else
    fail "an unchanged problem leaves its state file alone"
fi
NOW=$(( NOW + 600 ))
deploy_blocked pull "the staging pointer cannot be pulled"
if [[ "$(stat -c %Y state/block_alert)" != "$(date -d '2000-01-01 00:00:00' +%s)" && "$(sent)" == 1 ]]; then
    ok "a change (the PROBLEM sent) is written"
else
    fail "a change (the PROBLEM sent) is written: $(cat "$SENT")"
fi

# 15. Issue #1336: a run that finds the lock held 30 minutes says so after the grace; a shorter hold says nothing.
fresh
: > state/pull.lock
touch -d "@$(( NOW - 20 * 60 ))" state/pull.lock
lock_held state/pull.lock
if [[ ! -e state/block_alert ]]; then ok "a lock held 20 minutes is not a problem"; else fail "a lock held 20 minutes is not a problem"; fi
touch -d "@$(( NOW - 31 * 60 ))" state/pull.lock
lock_held state/pull.lock
NOW=$(( NOW + 10 * 60 ))
lock_held state/pull.lock
if [[ "$(sent)" == 1 ]] && grep -q 'PROBLEM deploy: staging cannot deploy (a run has held the deploy lock since' "$SENT"; then
    ok "a hung run holding the lock is announced"
else
    fail "a hung run holding the lock is announced: $(cat "$SENT")"
fi
deploy_unblocked lock
if [[ "$(sent)" == 2 && ! -e state/block_alert ]]; then ok "RESOLVED once the lock is taken again"; else fail "RESOLVED once the lock is taken again"; fi

# 16. Issue #1822: a Deploy run that stopped at "Point staging" is announced like a failed release. GitHub's answers are files.
SHA_A=2222222000000000000000000000000000000000
# shellcheck disable=SC2034 # read by the copied function
POINTER=staging
github_get() {
    printf '%s\n' "$1" >> "$ROOT/asked"
    case "$1" in
        */workflows/deploy.yml/runs\?branch=main\&per_page=1) cat "$ROOT/run.json" ;;
        */runs/77/jobs\?per_page=100) cat "$ROOT/jobs.json" ;;
        *) return 22 ;;
    esac
}
newest_run() { printf '{"total_count": 9, "workflow_runs": [{"id": 77, "status": "%s", "conclusion": %s, "head_sha": "%s"}]}' "$1" "$2" "${3:-$SHA_A}" > "$ROOT/run.json"; }
stopped_at() { printf '{"jobs": [{"name": "Resolve tags", "conclusion": "success"}, {"name": "%s", "conclusion": "failure"}]}' "$1" > "$ROOT/jobs.json"; }
asked() { wc -l 2> /dev/null < "$ROOT/asked" | tr -d ' '; }

fresh
newest_run completed '"failure"'; stopped_at "Point staging at sha-2222222"
release_stopped_check sha-1111111
NOW=$(( NOW + 600 ))
release_stopped_check sha-1111111
if [[ "$(sent)" == 1 && "$(asked)" == 3 ]] \
    && grep -q '^\[BMS staging\] PROBLEM deploy: sha-2222222 did not reach staging .*staging stays on sha-1111111\. .*actions/runs/77\..*The registry is late' "$SENT"; then
    ok "a run that stopped at Point staging sends one PROBLEM, and its jobs are read once"
else
    fail "a run that stopped at Point staging sends one PROBLEM: $(cat "$SENT") ($(asked) questions)"
fi
NOW=$(( NOW + 6 * 3600 ))
release_stopped_check sha-1111111
if [[ "$(sent)" == 2 ]] && tail -n 1 "$SENT" | grep -q 'STILL FAILING deploy: sha-2222222 has not reached staging since 2027-01-15T08:00:00Z'; then
    ok "and STILL FAILING after six hours"
else
    fail "and STILL FAILING after six hours: $(cat "$SENT")"
fi
newest_run in_progress null
release_stopped_check sha-1111111
if [[ "$(sent)" == 2 && -e state/run_alert ]]; then ok "a run in progress changes nothing"; else fail "a run in progress changes nothing"; fi
newest_run completed '"success"'
release_stopped_check sha-2222222
release_stopped_check sha-2222222
if [[ "$(sent)" == 3 && ! -e state/run_alert ]] && tail -n 1 "$SENT" | grep -q 'RESOLVED deploy: the staging pointer moves again (sha-2222222 stopped from 2027-01-15T08:00:00Z)'; then
    ok "RESOLVED once when a run gets through"
else
    fail "RESOLVED once when a run gets through: $(cat "$SENT")"
fi

fresh
newest_run completed '"failure"'; stopped_at "Build and push web"
release_stopped_check sha-1111111
newest_run completed '"cancelled"'; stopped_at "Point staging at sha-2222222"
release_stopped_check sha-1111111
if [[ "$(sent)" == 0 && ! -e state/run_alert ]]; then ok "a run that failed at another job, or was cancelled, is not this problem"; else fail "a run that failed at another job: $(cat "$SENT")"; fi
newest_run completed '"failure"'
release_stopped_check sha-2222222
if [[ "$(sent)" == 0 ]]; then ok "a release the pointer already names did reach staging"; else fail "a release the pointer already names: $(cat "$SENT")"; fi

# An answer that is no use: a log line, no message, no error that could stop a deploy.
fresh
# shellcheck disable=SC2016 # a made-up answer that must never be run
for answer in '' 'not json' '{"workflow_runs": []}' '{"message": "API rate limit exceeded"}' '{"workflow_runs": [{"id": 77, "status": "completed", "conclusion": "failure", "head_sha": "$(touch x)"}]}'; do
    printf '%s' "$answer" > "$ROOT/run.json"
    release_stopped_check sha-1111111 || fail "an unreadable answer returned non-zero"
done
newest_run completed '"failure"'; printf 'not json' > "$ROOT/jobs.json"
release_stopped_check sha-1111111 || fail "an unreadable list of jobs returned non-zero"
if [[ "$(sent)" == 0 && ! -e state/run_alert && "$(logged 'cannot read the newest Deploy run')" == 5 && "$(logged 'cannot read the jobs')" == 1 ]]; then
    ok "an answer that cannot be read is logged and never announced"
else
    fail "an answer that cannot be read: $(cat "$LOG" "$SENT")"
fi

# GitHub is asked in 3 minutes of every 10, so a run every two minutes stays far under 60 questions an hour.
fresh
newest_run completed '"success"'
for (( minute = 0; minute < 60; minute += 2 )); do
    release_stopped_check sha-2222222
    NOW=$(( NOW + 120 ))
done
if [[ "$(asked)" == 12 ]]; then ok "12 questions in an hour of two-minute runs"; else fail "questions in an hour: $(asked)"; fi

# 13. The script calls each alert where it should, and never lets one stop it.
script="$HERE/../pull-staging.sh"
# shellcheck disable=SC2016 # the calls are matched as written, not expanded
for call in 'deploy_alert_resolved "$tag" || true' \
    'deploy_alert_failed "$tag" "it failed before and is not retried" || true' \
    'deploy_alert_failed "$tag" "a cosign signature did not verify" || true' \
    'deploy_alert_failed "$tag" "deploy.sh exit ${status}; see state/history.log" || true' \
    'deploy_blocked pull ' 'deploy_blocked labels ' 'deploy_blocked cosign-key ' 'deploy_blocked images ' \
    'deploy_unblocked pull labels || true' 'deploy_unblocked cosign-key images || true' \
    'release_stopped_check "$tag" || true' \
    'lock_held state/pull.lock || true' 'deploy_unblocked lock || true' 'exec 8>> state/pull.lock'; do
    if grep -qF -- "$call" "$script"; then ok "pull-staging.sh runs: $call"; else fail "pull-staging.sh runs: $call"; fi
done
# shellcheck disable=SC2016 # matched as written
if [[ "$(grep -c 'deploy_alert_resolved "$tag" || true' "$script")" == 2 ]]; then
    ok "RESOLVED is tried on a good deploy and on every run that finds the live release"
else
    fail "RESOLVED is tried on a good deploy and on every run that finds the live release"
fi

if (( FAILURES > 0 )); then
    echo "$FAILURES failure(s)"
    exit 1
fi
echo "all passed"

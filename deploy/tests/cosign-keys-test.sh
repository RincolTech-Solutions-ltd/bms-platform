#!/usr/bin/env bash
# Tests for the trusted keys of deploy/pull-staging.sh and deploy/deploy.sh (ADR-040 amendment 2026-12-26, issue #1580): a
# digest passes when cosign.pub or any non-empty cosign.d/*.pub verifies it, fails when none does, and nothing is trusted
# with no key at all. Also: a bad key file name, a host that lacks a key main trusts, production deploy.sh with a
# backup-only signature, and the workflow's key set (review of PR #1581). No network, no cosign: the scripts' own functions are copied out and run with a stub docker that
# "verifies" when the mounted key is one of the keys that signed. Every key is made up.
# Run: bash deploy/tests/cosign-keys-test.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAILURES=0

ok() { echo "ok   $1"; }
fail() { echo "FAIL $1"; FAILURES=$(( FAILURES + 1 )); }

# The stub docker: SIGNED_BY lists the key texts that signed every digest; TRIED records each key it was given.
SIGNED_BY=""
docker() {
    local key="" arg
    for arg in "$@"; do
        case "$arg" in
            *:/cosign.pub:ro) key="${arg%%:/cosign.pub:ro}" ;;
        esac
    done
    printf '%s\n' "$(basename "$key")" >> "$WORK/tried"
    [[ -n "$key" && -n "$SIGNED_BY" ]] && grep -qxF -- "$(cat "$key")" <<< "$SIGNED_BY"
}

for script in pull-staging.sh deploy.sh; do
    sed -n -e '/^trusted_keys() {/,/^}/p' -e '/^verify_signature() {/,/^}/p' "$HERE/../$script" > "$WORK/functions.sh"
    unset -f trusted_keys verify_signature
    # shellcheck source=/dev/null
    . "$WORK/functions.sh"
    for f in trusted_keys verify_signature; do
        declare -F "$f" > /dev/null || { echo "FAIL could not copy $f out of $script"; exit 1; }
    done

    # pull-staging.sh reads $ROOT; deploy.sh reads $COSIGN_PUBKEY and $COSIGN_PUBKEY_DIR, which the puller sets to the same place.
    # shellcheck disable=SC2034 # all four are read by the copied functions
    {
        ROOT="$WORK/opt-bms"
        COSIGN_PUBKEY="$ROOT/cosign.pub"
        COSIGN_PUBKEY_DIR="$ROOT/cosign.d"
        STATE_DIR="$ROOT/state" COSIGN_IMAGE="cosign:stub"
    }
    fresh() {
        rm -rf "$ROOT" "$WORK/tried"
        mkdir -p "$ROOT/cosign.d"
        : > "$WORK/tried"
        printf 'MAC-KEY-fabricated\n' > "$ROOT/cosign.pub"
        printf 'BACKUP-KEY-fabricated\n' > "$ROOT/cosign.d/backup.pub"
    }
    ref="ghcr.io/example/bms-platform-api@sha256:$(printf '1%.0s' {1..64})"

    fresh
    SIGNED_BY="MAC-KEY-fabricated"
    if verify_signature "$ref"; then ok "$script: the Mac's signature passes"; else fail "$script: the Mac's signature passes"; fi

    fresh
    SIGNED_BY="BACKUP-KEY-fabricated"
    if verify_signature "$ref" && [[ "$(tr '\n' ' ' < "$WORK/tried")" == "cosign.pub backup.pub " ]]; then
        ok "$script: the backup's signature passes, after cosign.pub was tried first"
    else
        fail "$script: the backup's signature passes: tried $(cat "$WORK/tried")"
    fi

    fresh
    SIGNED_BY="$(printf 'MAC-KEY-fabricated\nBACKUP-KEY-fabricated')"
    if verify_signature "$ref" && [[ "$(wc -l < "$WORK/tried")" == 1 ]]; then
        ok "$script: signed by both passes on the first key"
    else
        fail "$script: signed by both passes on the first key"
    fi

    fresh
    SIGNED_BY="SOMEONE-ELSE-fabricated"
    if ! verify_signature "$ref" && [[ "$(wc -l < "$WORK/tried")" == 2 ]]; then
        ok "$script: a signature by neither key is refused after both were tried"
    else
        fail "$script: a signature by neither key is refused"
    fi

    fresh
    SIGNED_BY="BACKUP-KEY-fabricated"
    rm "$ROOT/cosign.d/backup.pub"
    if ! verify_signature "$ref"; then ok "$script: deleting backup.pub revokes the backup key"; else fail "$script: deleting backup.pub revokes the backup key"; fi

    fresh
    SIGNED_BY="MAC-KEY-fabricated"
    rm "$ROOT/cosign.pub"
    if ! verify_signature "$ref" && [[ "$(trusted_keys)" == "$ROOT/cosign.d/backup.pub" ]]; then
        ok "$script: deleting cosign.pub revokes the Mac key and keeps the backup"
    else
        fail "$script: deleting cosign.pub revokes the Mac key"
    fi

    fresh
    : > "$ROOT/cosign.d/empty.pub"
    printf 'not a key\n' > "$ROOT/cosign.d/notes.txt"
    if [[ "$(trusted_keys | tr '\n' ' ')" == "$ROOT/cosign.pub $ROOT/cosign.d/backup.pub " ]]; then
        ok "$script: an empty .pub and a file that is not .pub are skipped"
    else
        fail "$script: an empty .pub and a file that is not .pub are skipped: $(trusted_keys)"
    fi

    fresh
    for bad in 'odd:name.pub' 'odd,name.pub' 'odd name.pub' $'odd\nname.pub' '-.pub.txt'; do
        printf 'BAD-NAME-KEY-fabricated\n' > "$ROOT/cosign.d/$bad"
    done
    SIGNED_BY="BAD-NAME-KEY-fabricated"
    if [[ "$(trusted_keys 2> /dev/null | tr '\n' ' ')" == "$ROOT/cosign.pub $ROOT/cosign.d/backup.pub " ]] && ! verify_signature "$ref" 2> /dev/null; then
        ok "$script: a key file whose name is not [A-Za-z0-9._-]+.pub (':', ',', space, newline) is never trusted"
    else
        fail "$script: a key file with a bad name is never trusted: $(trusted_keys 2> /dev/null)"
    fi

    # Review finding 2: main trusts backup.pub but the staging host does not have it yet (or no longer). A backup-only
    # signature is refused there; once the Mac adds its own signature (it skips only on its own key), the digest passes.
    fresh
    rm "$ROOT/cosign.d/backup.pub"
    SIGNED_BY="BACKUP-KEY-fabricated"
    if ! verify_signature "$ref"; then
        ok "$script: a host that lacks backup.pub refuses a backup-only signature"
    else
        fail "$script: a host that lacks backup.pub refuses a backup-only signature"
    fi
    SIGNED_BY="$(printf 'BACKUP-KEY-fabricated\nMAC-KEY-fabricated')"
    if verify_signature "$ref"; then
        ok "$script: the same host passes once the Mac has added its own signature"
    else
        fail "$script: the same host passes once the Mac has added its own signature"
    fi

    fresh
    rm -rf "$ROOT/cosign.pub" "$ROOT/cosign.d"
    SIGNED_BY="MAC-KEY-fabricated"
    if [[ -z "$(trusted_keys)" ]] && ! verify_signature "$ref" && [[ ! -s "$WORK/tried" ]]; then
        ok "$script: with no key at all nothing is trusted and docker is not even asked"
    else
        fail "$script: with no key at all nothing is trusted"
    fi
done

# Review finding 1: production. The ssh-deploy action's own "Copy deployment files" step runs here, with ssh replaced by a
# local shell and /opt/bms by a scratch folder; then deploy.sh's own defaults (run from /opt/bms, no BMS_COSIGN_* set) and
# functions verify a backup-only signature. A key removed from git is gone from production after the next deploy.
REPO="$WORK/repo"
PROD="$WORK/prod"
mkdir -p "$REPO/deploy/postgres" "$REPO/deploy/sql" "$REPO/deploy/systemd" "$REPO/deploy/cosign.d" "$PROD/cosign.d"
for f in compose.yml deploy.sh backup.sh restore-drill.sh monitor.sh; do : > "$REPO/deploy/$f"; done
printf 'MAC-KEY-fabricated\n' > "$REPO/deploy/cosign.pub"
printf 'BACKUP-KEY-fabricated\n' > "$REPO/deploy/cosign.d/backup.pub"
printf 'REVOKED-KEY-fabricated\n' > "$PROD/cosign.d/revoked.pub"   # on main once, removed since
awk '/- name: Copy deployment files/ { found = 1 } found && /^ *run: \|/ { body = 1; next } body && /^    - name:/ { exit } body' \
    "$HERE/../../.github/actions/ssh-deploy/action.yml" | sed 's/^        //' > "$WORK/copy.sh"
grep -q 'cosign.pub cosign.d' "$WORK/copy.sh" || { echo "FAIL could not copy the Copy deployment files step out of ssh-deploy"; exit 1; }
ship() {
    (
        cd "$REPO" || exit 1
        # shellcheck disable=SC2034 # read by the copied step
        TARGET=deploy@prod
        # shellcheck disable=SC2317 # called by the copied step
        ssh() { local remote="${!#}"; bash -c "${remote//\/opt\/bms/$PROD}"; }
        # shellcheck source=/dev/null
        . "$WORK/copy.sh"
    )
}
sed -n -e '/^trusted_keys() {/,/^}/p' -e '/^verify_signature() {/,/^}/p' "$HERE/../deploy.sh" > "$WORK/functions.sh"
grep -E '^COSIGN_PUBKEY(_DIR)?=' "$HERE/../deploy.sh" > "$WORK/defaults.sh"
[[ "$(wc -l < "$WORK/defaults.sh")" == 2 ]] || fail "deploy.sh: could not find the COSIGN_PUBKEY defaults"
# prod_verify <key text that signed>: verify with deploy.sh's defaults and functions from /opt/bms; prints the trusted keys.
prod_verify() {
    (
        unset BMS_COSIGN_PUBKEY BMS_COSIGN_PUBKEY_DIR
        cd "$PROD" || exit 1
        # shellcheck source=/dev/null
        . "$WORK/defaults.sh"
        # shellcheck source=/dev/null
        . "$WORK/functions.sh"
        # shellcheck disable=SC2034 # read by the copied functions
        STATE_DIR="$PROD/state" COSIGN_IMAGE="cosign:stub" SIGNED_BY="$1"
        trusted_keys | tr '\n' ' '
        verify_signature "ghcr.io/example/bms-platform-api@sha256:$(printf '2%.0s' {1..64})"
    )
}
ship
if keys="$(prod_verify BACKUP-KEY-fabricated)" && [[ "$keys" == "$PROD/cosign.pub $PROD/cosign.d/backup.pub " ]] \
    && ! prod_verify REVOKED-KEY-fabricated > /dev/null; then
    ok "production: deploy.sh passes a backup-only signature, and a key that left git is no longer trusted"
else
    fail "production: deploy.sh with a backup-only signature (trusted: ${keys:-})"
fi
rm "$REPO/deploy/cosign.d/backup.pub"
ship
if ! prod_verify BACKUP-KEY-fabricated > /dev/null && prod_verify MAC-KEY-fabricated > /dev/null; then
    ok "production: removing deploy/cosign.d/backup.pub from main revokes it at the next deploy; the Mac key stays"
else
    fail "production: removing deploy/cosign.d/backup.pub from main revokes it at the next deploy"
fi
checkout="$WORK/checkout/deploy"
mkdir -p "$checkout/cosign.d"
printf 'MAC-KEY-fabricated\n' > "$checkout/cosign.pub"
printf 'BACKUP-KEY-fabricated\n' > "$checkout/cosign.d/backup.pub"

# The workflow's staging-pointer and promote jobs build the same key set: run their loop in the fake checkout.
WORKFLOW="$HERE/../../.github/workflows/deploy.yml"
loops="$(grep -c 'for pub in deploy/cosign.pub deploy/cosign.d/\*.pub; do' "$WORKFLOW")"
if [[ "$loops" == 2 ]]; then ok "deploy.yml: staging-pointer and promote both read deploy/cosign.pub and deploy/cosign.d/*.pub"; else fail "deploy.yml: key loops found: $loops"; fi
awk '/for pub in deploy\/cosign.pub deploy\/cosign.d\/\*.pub; do/{p=1} p{sub(/^ +/, ""); print} p&&/^ *done$/{exit}' "$WORKFLOW" > "$WORK/wf-keys.sh"
printf 'odd\n' > "$checkout/cosign.d/a:b.pub"
: > "$checkout/cosign.d/empty.pub"
# shellcheck source=/dev/null
wf_keys="$(cd "$WORK/checkout" && keys="" && . "$WORK/wf-keys.sh" && printf '%s' "$keys")"
if [[ "$wf_keys" == " deploy/cosign.pub deploy/cosign.d/backup.pub" ]]; then
    ok "deploy.yml: the workflow trusts the same keys as the hosts (bad names and empty files skipped)"
else
    fail "deploy.yml: the workflow key set is '$wf_keys'"
fi
# shellcheck disable=SC2016 # the pattern is the workflow's literal text
if grep -q 'Retag the images built from main' "$WORKFLOW" && awk '/^  promote:/{p=1} /^  deploy-production:/{p=0} p' "$WORKFLOW" | grep -q 'cosign verify --key "\$pub"'; then
    ok "deploy.yml: promote verifies a signature before it retags"
else
    fail "deploy.yml: promote verifies a signature before it retags"
fi

# Review finding 2: the backup signer is never started before its public key is on the staging host.
INSTALL="$HERE/../signer/install-linux.sh"
# shellcheck disable=SC2016 # the patterns are the script's literal text
if awk '/HOST_KEY_INSTALLED" \]; then/{seen=1} /systemctl enable bms-signer/{print seen+0; exit}' "$INSTALL" | grep -qx 1 \
    && grep -A2 'if \[ -z "\$HOST_KEY_INSTALLED" \]; then' "$INSTALL" | grep -q 'disable --now'; then
    ok "install-linux.sh starts the service only with --host-key-installed"
else
    fail "install-linux.sh starts the service only with --host-key-installed"
fi

# The puller's own refusal before any image is pulled when no key is provisioned (fail closed) is still there.
# shellcheck disable=SC2016 # the pattern is the script's literal text
if grep -q 'if \[\[ -z "$(trusted_keys)" \]\]; then' "$HERE/../pull-staging.sh" \
    && grep -A3 'if \[\[ -z "$(trusted_keys)" \]\]; then' "$HERE/../pull-staging.sh" | grep -q 'exit 1'; then
    ok "pull-staging.sh still refuses every release with no key provisioned"
else
    fail "pull-staging.sh still refuses every release with no key provisioned"
fi

if (( FAILURES > 0 )); then
    echo "${FAILURES} failure(s)"
    exit 1
fi
echo "all cosign key tests passed"

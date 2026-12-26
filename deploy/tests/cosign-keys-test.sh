#!/usr/bin/env bash
# Tests for the trusted keys of deploy/pull-staging.sh and deploy/deploy.sh (ADR-040 amendment 2026-12-26, issue #1580): a
# digest passes when cosign.pub or any non-empty cosign.d/*.pub verifies it, fails when none does, and nothing is trusted
# with no key at all. No network, no cosign: the scripts' own functions are copied out and run with a stub docker that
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
    rm -rf "$ROOT/cosign.pub" "$ROOT/cosign.d"
    SIGNED_BY="MAC-KEY-fabricated"
    if [[ -z "$(trusted_keys)" ]] && ! verify_signature "$ref" && [[ ! -s "$WORK/tried" ]]; then
        ok "$script: with no key at all nothing is trusted and docker is not even asked"
    else
        fail "$script: with no key at all nothing is trusted"
    fi
done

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

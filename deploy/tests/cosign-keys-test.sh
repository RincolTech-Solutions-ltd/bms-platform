#!/usr/bin/env bash
# Tests for the trusted keys of deploy/pull-staging.sh and deploy/deploy.sh (ADR-040 amendment 2026-12-26, issue #1580): a
# digest passes when cosign.pub or any non-empty cosign.d/*.pub verifies it, fails when none does, and nothing is trusted
# with no key at all. Also: a bad key file name, a host that lacks a key main trusts, production deploy.sh with a
# backup-only signature, the workflow's key set (review of PR #1581), and an older tag released after a key left main
# (re-review of PR #1581: the key set is main's, never the tag's). No network, no cosign: the scripts' own functions are copied out and run with a stub docker that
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

# Review finding 1: production. The ssh-deploy action's own "Copy deployment files" step runs here, in a shallow clone of a
# tag (as actions/checkout makes it) of a local "origin", with ssh replaced by a local shell and /opt/bms by a scratch
# folder; then deploy.sh's own defaults (run from /opt/bms, no BMS_COSIGN_* set) and functions verify. The key set comes
# from main's HEAD, never from the tag (re-review of PR #1581): an older tag cut after a key left main must not re-trust it.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
ORIGIN="$WORK/origin.git"
SRC="$WORK/src"
REPO="$WORK/repo"
PROD="$WORK/prod"
mkdir -p "$PROD/cosign.d"
git init -q --bare -b main "$ORIGIN"
git init -q -b main "$SRC"
mkdir -p "$SRC/deploy/postgres" "$SRC/deploy/sql" "$SRC/deploy/systemd" "$SRC/deploy/cosign.d"
for f in compose.yml deploy.sh backup.sh restore-drill.sh monitor.sh postgres/.keep sql/.keep systemd/.keep; do : > "$SRC/deploy/$f"; done
cp "$HERE/../main-keys.sh" "$SRC/deploy/main-keys.sh"
printf 'MAC-KEY-fabricated\n' > "$SRC/deploy/cosign.pub"
printf 'BACKUP-KEY-fabricated\n' > "$SRC/deploy/cosign.d/backup.pub"
commit() { git -C "$SRC" add -A && git -C "$SRC" -c user.name=test -c user.email=test@example.invalid commit -qm "$1" && git -C "$SRC" push -q origin main; }
git -C "$SRC" remote add origin "file://$ORIGIN"
commit "C1: both keys trusted"
git -C "$SRC" tag v0.0.1 && git -C "$SRC" push -q origin v0.0.1
printf 'REVOKED-KEY-fabricated\n' > "$PROD/cosign.d/revoked.pub"   # on main once, removed since
printf 'OLD-MAC-KEY-fabricated\n' > "$PROD/cosign.pub"

awk '/- name: Copy deployment files/ { found = 1 } found && /^ *run: \|/ { body = 1; next } body && /^    - name:/ { exit } body' \
    "$HERE/../../.github/actions/ssh-deploy/action.yml" | sed 's/^        //' > "$WORK/copy.sh"
grep -q 'deploy/main-keys.sh' "$WORK/copy.sh" || { echo "FAIL could not copy the Copy deployment files step out of ssh-deploy"; exit 1; }
# checkout <tag>: a fresh shallow clone of the tag, as actions/checkout does for a tag push.
checkout() { rm -r -f "$REPO"; git clone -q --depth=1 --branch "$1" "file://$ORIGIN" "$REPO" 2> /dev/null; }
ship() {
    # A child bash -e -o pipefail, as GitHub runs a composite step, so set -e holds even when ship is called in a condition.
    # shellcheck disable=SC2016 # expanded by the child
    (cd "$REPO" && TARGET=deploy@prod PROD="$PROD" bash -e -o pipefail -c '
        ssh() { local remote="${!#}"; bash -c "${remote//\/opt\/bms/$PROD}"; }
        . "$1"' ship "$WORK/copy.sh") > /dev/null 2> "$WORK/ship.err"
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

# The promote job's key block, run in the same checkout; prints the keys it would verify with, by their text.
WORKFLOW="$HERE/../../.github/workflows/deploy.yml"
awk '/^  promote:/{p=1} /^  deploy-production:/{p=0} p' "$WORKFLOW" \
    | awk '/main_keys="\$\(mktemp -d\)"/{b=1} b{sub(/^ +/, ""); print} b&&/echo "trusted keys \(main\)/{exit}' > "$WORK/promote-keys.sh"
grep -q 'deploy/main-keys.sh' "$WORK/promote-keys.sh" || { echo "FAIL could not copy the key block out of promote"; exit 1; }
promote_keys() {
    # shellcheck disable=SC2030,SC2031 # keys is local to the subshell on purpose
    # shellcheck source=/dev/null
    (cd "$REPO" && keys="" && set -e && . "$WORK/promote-keys.sh" > /dev/null 2>&1 && for k in $keys; do cat "$k"; done | tr '\n' ' ') 2> /dev/null
}

checkout v0.0.1
if ship && keys="$(prod_verify BACKUP-KEY-fabricated)" && [[ "$keys" == "$PROD/cosign.pub $PROD/cosign.d/backup.pub " ]] \
    && ! prod_verify REVOKED-KEY-fabricated > /dev/null && ! prod_verify OLD-MAC-KEY-fabricated > /dev/null; then
    ok "production: deploy.sh passes a backup-only signature, and keys that left main (cosign.d and cosign.pub) are no longer trusted"
else
    fail "production: deploy.sh with a backup-only signature (trusted: ${keys:-}; $(cat "$WORK/ship.err"))"
fi
if [[ "$(promote_keys)" == "MAC-KEY-fabricated BACKUP-KEY-fabricated " ]]; then
    ok "promote: verifies with main's cosign.pub and cosign.d/backup.pub"
else
    fail "promote: verifies with main's keys: '$(promote_keys)'"
fi

# The backup key is revoked on main (C2). Then an OLDER tag, v0.0.1 at C1 whose tree still holds backup.pub, is released.
git -C "$SRC" rm -q deploy/cosign.d/backup.pub
commit "C2: backup key revoked"
checkout v0.0.1
if [[ -s "$REPO/deploy/cosign.d/backup.pub" ]] && ship && ! prod_verify BACKUP-KEY-fabricated > /dev/null \
    && prod_verify MAC-KEY-fabricated > /dev/null && [[ ! -e "$PROD/cosign.d/backup.pub" ]]; then
    ok "production: releasing an older tag that still holds backup.pub does not re-trust it once main dropped it; the Mac key stays"
else
    fail "production: an older tag re-trusts a key removed from main ($(cat "$WORK/ship.err"))"
fi
if [[ "$(promote_keys)" == "MAC-KEY-fabricated " ]]; then
    ok "promote: an older tag that still holds backup.pub is verified with main's keys only (the revoked key is not trusted)"
else
    fail "promote: an older tag re-trusts a key removed from main: '$(promote_keys)'"
fi

# Main holds a link, an empty file, a bad name and a sub-folder in cosign.d, and no cosign.pub: only the good file is taken.
git -C "$SRC" rm -q deploy/cosign.pub
mkdir -p "$SRC/deploy/cosign.d"   # git rm removed the folder with its last file
printf 'BACKUP2-KEY-fabricated\n' > "$SRC/deploy/cosign.d/backup2.pub"
: > "$SRC/deploy/cosign.d/empty.pub"
printf 'BAD-NAME-KEY-fabricated\n' > "$SRC/deploy/cosign.d/a:b.pub"
mkdir -p "$SRC/deploy/cosign.d/sub.pub" && printf 'NESTED-KEY-fabricated\n' > "$SRC/deploy/cosign.d/sub.pub/x.pub"
ln -s /etc/hostname "$SRC/deploy/cosign.d/link.pub"
commit "C3: odd files"
checkout v0.0.1
if ship && keys="$(prod_verify BACKUP2-KEY-fabricated)" && [[ "$keys" == "$PROD/cosign.d/backup2.pub " ]] \
    && [[ "$(promote_keys)" == "BACKUP2-KEY-fabricated " ]]; then
    ok "main-keys.sh: a link, an empty file, a bad name and a sub-folder on main are skipped; with no cosign.pub on main the host has none"
else
    fail "main-keys.sh: odd files on main (trusted: ${keys:-}; $(cat "$WORK/ship.err"))"
fi

# No key on main at all: fail closed. Nothing is shipped (production keeps what it had) and promote retags nothing.
git -C "$SRC" rm -q -r deploy/cosign.d
commit "C4: no key"
checkout v0.0.1
before="$(prod_verify BACKUP2-KEY-fabricated)"
shipped=0
ship || shipped=$?
# shellcheck source=/dev/null
if (( shipped != 0 )) && [[ "$(prod_verify BACKUP2-KEY-fabricated)" == "$before" ]] && grep -q 'no public key' "$WORK/ship.err" \
    && ! (cd "$REPO" && keys="" && . "$WORK/promote-keys.sh" > /dev/null 2>&1); then
    ok "no key on main: ssh-deploy ships nothing and promote refuses (fail closed)"
else
    fail "no key on main: ssh-deploy or promote did not refuse"
fi

# A link in a host's cosign.d is never followed (review nice-to-have 6).
printf 'LINKED-KEY-fabricated\n' > "$WORK/elsewhere.pub"
ln -s "$WORK/elsewhere.pub" "$PROD/cosign.d/linked.pub"
if ! prod_verify LINKED-KEY-fabricated > /dev/null; then ok "deploy.sh: a link in cosign.d is never trusted"; else fail "deploy.sh: a link in cosign.d is trusted"; fi

# Every verifier in the workflow reads main's keys; none reads the checkout's deploy/cosign.pub or deploy/cosign.d/.
# shellcheck disable=SC2016 # the pattern is the workflow's literal text
readers="$(grep -c 'deploy/main-keys.sh "\$main_keys"' "$WORKFLOW")"
if [[ "$readers" == 2 ]] && ! grep -q 'for pub in deploy/cosign.pub' "$WORKFLOW"; then
    ok "deploy.yml: staging-pointer and promote both verify with main's keys (deploy/main-keys.sh), not the checkout's"
else
    fail "deploy.yml: main-keys.sh readers found: $readers"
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

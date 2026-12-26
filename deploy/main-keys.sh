#!/usr/bin/env bash
# Writes the trusted cosign public keys of main's HEAD into a folder: <dir>/cosign.pub (when main has deploy/cosign.pub)
# and <dir>/cosign.d/<name>.pub for each deploy/cosign.d/<name>.pub on main. The promote job verifies with this set and the
# ssh-deploy action installs it on production, so a key removed from main is never trusted again by production, even
# when an older tag (whose commit still holds the key) is released (ADR-040 amendment 2026-12-26, review of PR #1581).
# Never the checked-out commit's keys: a tag is a commit of the past.
# Only a regular file (git mode 100644 or 100755, never a link) with a non-empty body and a name of
# [A-Za-z0-9._-]+.pub is taken, as in trusted_keys of deploy.sh and pull-staging.sh. No key on main: exit 1 (fail closed).
# Run from the root of a clone whose remote "origin" is the repository; fetches main itself.
# Usage: deploy/main-keys.sh <empty or new folder>
# Test: deploy/tests/cosign-keys-test.sh.
set -euo pipefail

out="${1:?usage: main-keys.sh <folder>}"
ref="refs/remotes/origin/main"
# --depth=1 only in a clone that is already shallow (promote, production): it would make a full clone shallow, and the
# staging-pointer job needs its full history for merge-base.
depth=()
[[ "$(git rev-parse --is-shallow-repository)" == true ]] && depth=(--depth=1)
git fetch --quiet --no-tags "${depth[@]}" origin "+refs/heads/main:$ref"
mkdir -p "$out/cosign.d"
found=0
# ls-tree -z: "<mode> <type> <object>\t<path>\0". cosign.d is listed non-recursively, so a sub-folder is never read.
while IFS= read -r -d '' entry; do
    meta="${entry%%$'\t'*}"
    path="${entry#*$'\t'}"
    read -r mode type object <<< "$meta"
    name="${path##*/}"
    case "$path" in
        deploy/cosign.pub) target="$out/cosign.pub" ;;
        deploy/cosign.d/*) target="$out/cosign.d/$name" ;;
        *) continue ;;
    esac
    if [[ "$type" != blob || ( "$mode" != 100644 && "$mode" != 100755 ) ]] || [[ ! "$name" =~ ^[A-Za-z0-9._-]+\.pub$ ]]; then
        echo "main-keys: skipped $path (mode $mode, not a regular .pub file with a plain name)" >&2
        continue
    fi
    git cat-file blob "$object" > "$target"
    if [[ ! -s "$target" ]]; then
        rm -f "$target"
        echo "main-keys: skipped $path (empty)" >&2
        continue
    fi
    echo "$path"
    found=$(( found + 1 ))
done < <(git ls-tree -z "$ref" deploy/cosign.pub deploy/cosign.d/)

if (( found == 0 )); then
    echo "main-keys: no public key in deploy/cosign.pub or deploy/cosign.d/*.pub on main; nothing can be trusted" >&2
    exit 1
fi

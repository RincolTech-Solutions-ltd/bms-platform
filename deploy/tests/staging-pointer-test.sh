#!/usr/bin/env bash
# Tests for the step "Wait for the signatures" of the "Point staging" job in .github/workflows/deploy.yml (issue #1822, ADR-206
# decision 6): a registry that is late is asked again inside the step's 25 minutes, a signature is waited for as long, and only a
# refused sign-in, or an answer to the digest read that nobody foresaw, stops it at once. The step's own text is copied out of the workflow and run as GitHub runs it (bash -e) with a fake docker, cosign and
# main-keys.sh. `sleep` only moves the clock on, so 25 minutes pass in a moment. No network, no Docker, no real key.
# Run: bash deploy/tests/staging-pointer-test.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORKFLOW="$HERE/../../.github/workflows/deploy.yml"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAILURES=0
ok() { echo "ok   $1"; }
fail() { echo "FAIL $1"; sed 's/^/     /' "$WORK/out"; FAILURES=$(( FAILURES + 1 )); }

awk '/^      - name: Wait for the signatures$/ { step = 1; next }
     step && /^      - / { exit }
     step && run { sub(/^          /, ""); print }
     step && /^        run: \|$/ { run = 1 }' "$WORKFLOW" > "$WORK/step.sh"
if ! grep -q 'imagetools inspect' "$WORK/step.sh" || ! grep -q 'cosign verify' "$WORK/step.sh"; then
    echo "FAIL could not copy the step out of deploy.yml"
    exit 1
fi

RUN="$WORK/run"
mkdir -p "$WORK/bin"
# The digest of an image: 64 times one character, another for each image.
cat > "$WORK/bin/docker" <<'FAKE'
#!/usr/bin/env bash
# docker buildx imagetools inspect <ref> --format ...: the answer of $STATE/docker-<image>: "<bad answers> <message>".
ref="$4"; image="${ref%:*}"; image="${image##*-}"
n=$(( $(cat "$STATE/tries-$image" 2> /dev/null || echo 0) + 1 )); echo "$n" > "$STATE/tries-$image"
if [[ -f "$STATE/docker-$image" ]]; then
    read -r bad message < "$STATE/docker-$image"
    if (( n <= bad )); then
        [[ "$message" == HANG ]] && exit 124   # what `timeout` answers for a docker that hangs
        echo "ERROR: $message" >&2; exit 1
    fi
fi
case "$image" in api) c=a ;; web) c=b ;; proxy) c=c ;; esac
printf "sha256:$(printf "$c%.0s" {1..64})\n"
FAKE
cat > "$WORK/bin/cosign" <<'FAKE'
#!/usr/bin/env bash
# cosign verify --key <pub> ... <image@digest>: the answer of $STATE/cosign-<key name> ("<bad answers> <exit> <message>"), else signed.
key="$(basename "$3")"; ref="${*: -1}"
echo "$key $ref" >> "$STATE/verified"
n=$(( $(cat "$STATE/tries-$key" 2> /dev/null || echo 0) + 1 )); echo "$n" > "$STATE/tries-$key"
if [[ -f "$STATE/cosign-$key" ]]; then
    read -r bad code message < "$STATE/cosign-$key"
    if (( n <= bad )); then echo "Error: $message" >&2; echo "error during command execution: $message" >&2; exit "$code"; fi
fi
FAKE
chmod +x "$WORK/bin/docker" "$WORK/bin/cosign"

fresh() {
    rm -rf "$RUN"
    mkdir -p "$RUN/deploy" "$RUN/state"
    # shellcheck disable=SC2016 # the fake's own text
    printf '#!/usr/bin/env bash\nmkdir -p "$1/cosign.d"; echo made-up > "$1/cosign.pub"; echo made-up > "$1/cosign.d/backup.pub"\n' > "$RUN/deploy/main-keys.sh"
    chmod +x "$RUN/deploy/main-keys.sh"
}
# Runs the step; its exit code is in $code, its text in $WORK/out, the seconds it believes have passed in $waited.
step() {
    code=0
    (
        cd "$RUN" || exit 99
        # shellcheck disable=SC2317,SC2329 # called by the step, through the export
        sleep() { SECONDS=$(( SECONDS + $1 )); echo "$SECONDS" > "$STATE/waited"; }
        export -f sleep
        export STATE="$RUN/state" TMPDIR="$RUN" PATH="$WORK/bin:$PATH" IMAGE_PREFIX=ghcr.io/example/bms-platform SHA_TAG=sha-1234567
        bash -e "$WORK/step.sh"
    ) > "$WORK/out" 2>&1 || code=$?
    waited="$(cat "$RUN/state/waited" 2> /dev/null || echo 0)"
}
says() { grep -qE -- "$1" "$WORK/out"; }
tries() { cat "$RUN/state/tries-$1" 2> /dev/null || echo 0; }
digests() { cut -d' ' -f1 "$RUN/verified-digests.txt" 2> /dev/null | tr '\n' ' '; }
NOT_THERE="failed to copy: httpReadSeeker: failed open: content at https://ghcr.io/v2/example/bms-platform-web/manifests/sha256:403e not found: not found"
UNSIGNED="no signatures found"
WRONG="no matching signatures: invalid signature when validating ASN.1 encoded signature"

# 1. All there: no wait, the three exact digests are written for the next step, each verified by digest and never by tag.
fresh; step
if [[ "$code" == 0 && "$waited" == 0 && "$(digests)" == "api web proxy " ]] \
    && grep -qxE 'web sha256:b{64}' "$RUN/verified-digests.txt" && ! grep -vqE '@sha256:[abc]{64}$' "$RUN/state/verified"; then
    ok "three images there and signed: no wait, their exact digests go on"
else fail "three images there and signed (exit $code)"; fi

# 2. The case of issue #1822: the web image is found at the third try.
fresh; echo "2 $NOT_THERE" > "$RUN/state/docker-web"; step
if [[ "$code" == 0 && "$(tries web)" == 3 && "$(tries api)" == 1 && "$waited" -ge 40 && "$waited" -lt 60 && "$(digests)" == "api web proxy " ]]; then
    ok "found at the third try: the release goes on"
else fail "found at the third try (exit $code, $(tries web) tries, $waited s)"; fi

# 3. Never found: ends when the 25 minutes are over, with the registry's own words and where to read on.
fresh; echo "9999 $NOT_THERE" > "$RUN/state/docker-web"; step
if [[ "$code" == 1 && "$waited" -ge 1500 && "$waited" -lt 1530 && "$(digests)" == "api " ]] \
    && says '^::error::the registry did not give the digest of ghcr.io/example/bms-platform-web:sha-1234567 in time .*not found.*The registry is late'; then
    ok "never found: fails after 25 minutes and says why"
else fail "never found (exit $code, $waited s)"; fi

# 4. Network faults and a docker that hangs are tried again.
for message in "HANG" "dial tcp: lookup ghcr.io: no such host" "read tcp 10.0.0.1:1: connection reset by peer" \
    "unexpected status from GET request to https://ghcr.io/v2/: 503 Service Unavailable" "failed to authorize: net/http: TLS handshake timeout"; do
    fresh; echo "1 $message" > "$RUN/state/docker-proxy"; step
    if [[ "$code" == 0 && "$(tries proxy)" == 2 ]]; then ok "tried again: $message"; else fail "tried again: $message (exit $code)"; fi
done

# 5. A refused sign-in ends it at the first answer, and so does an answer nobody foresaw.
for message in "failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://ghcr.io/token: 401 Unauthorized" \
    "failed to authorize: failed to fetch oauth token: unexpected status: 403 Forbidden" "denied: denied"; do
    fresh; echo "9999 $message" > "$RUN/state/docker-api"; step
    if [[ "$code" == 1 && "$(tries api)" == 1 && "$waited" == 0 ]] && says '^::error::the registry refused the sign-in'; then
        ok "refused sign-in fails at once: ${message##*: }"
    else fail "refused sign-in fails at once: $message (exit $code, $(tries api) tries)"; fi
done
fresh; echo "9999 invalid reference format" > "$RUN/state/docker-api"; step
if [[ "$code" == 1 && "$(tries api)" == 1 ]] && says '^::error::could not read the digest of .*invalid reference format'; then
    ok "any other answer fails at once"
else fail "any other answer fails at once (exit $code)"; fi

# 6. Signatures by keys nobody trusts: waited on, since a trusted one may follow, then refused by name. Nothing is written for it.
fresh; for key in cosign.pub backup.pub; do echo "9999 12 $WRONG" > "$RUN/state/cosign-$key"; done; step
if [[ "$code" == 1 && "$waited" -ge 1500 && "$waited" -lt 1530 && -z "$(digests)" ]] && says '^::error::api@sha256:a+ is signed, but by no trusted key'; then
    ok "wrong signature: never accepted, and named after 25 minutes"
else fail "wrong signature (exit $code, $waited s)"; fi

# 7. Signed by the backup key only: the Mac's key says "no match", which is not a wrong signature.
fresh; echo "9999 12 $WRONG" > "$RUN/state/cosign-cosign.pub"; step
if [[ "$code" == 0 && "$waited" == 0 ]] && says 'verified with .*backup.pub'; then
    ok "one trusted key is enough"
else fail "one trusted key is enough (exit $code)"; fi

# 8. Not signed yet is waited for, as before; so is a signature the network kept back (cosign also exits 12 for it).
fresh; for key in cosign.pub backup.pub; do echo "2 10 $UNSIGNED" > "$RUN/state/cosign-$key"; done; step
if [[ "$code" == 0 && "$waited" -ge 40 ]]; then ok "not signed yet: waited for"; else fail "not signed yet: waited for (exit $code, $waited s)"; fi
fresh; for key in cosign.pub backup.pub; do echo "1 12 no matching signatures: Get https://ghcr.io/v2/: connection reset by peer" > "$RUN/state/cosign-$key"; done; step
if [[ "$code" == 0 && "$waited" -ge 20 ]]; then ok "a signature the network kept back: waited for"; else fail "a signature the network kept back (exit $code)"; fi
# The three cases of the review of PR #1831, in the words of cosign v2.4.1: it exits 12 for a signature it could not read too.
for message in "GET https://ghcr.io/v2/example/bms-platform-api/blobs/sha256:1: TOOMANYREQUESTS: retry-after: 1s, allowed: 1/second" \
    "GET https://ghcr.io/v2/example/bms-platform-api/blobs/sha256:1: BLOB_UNKNOWN: blob unknown to registry"; do
    fresh; for key in cosign.pub backup.pub; do echo "1 12 no matching signatures: $message" > "$RUN/state/cosign-$key"; done; step
    if [[ "$code" == 0 && "$waited" -ge 20 && "$waited" -lt 40 ]]; then ok "waited for: $message"; else fail "waited for: $message (exit $code, $waited s)"; fi
    fresh; for key in cosign.pub backup.pub; do echo "9999 12 no matching signatures: $message" > "$RUN/state/cosign-$key"; done; step
    if [[ "$code" == 1 && "$waited" -ge 1500 ]] && says '^::error::api@sha256:a+ has a signature that could not be read in time' && ! says 'no trusted key'; then
        ok "and not called a wrong key when it lasts"
    else fail "and not called a wrong key when it lasts (exit $code, $waited s)"; fi
done
fresh; echo "9999 12 $WRONG" > "$RUN/state/cosign-cosign.pub"; echo "6 12 $WRONG" > "$RUN/state/cosign-backup.pub"; step
if [[ "$code" == 0 && "$waited" -ge 120 && "$waited" -lt 140 ]] && says 'api signed: .*verified with .*backup.pub'; then
    ok "a first signature by a key no longer trusted, the trusted one two minutes later: the release goes on"
else fail "the trusted signature two minutes later (exit $code, $waited s)"; fi
fresh; for key in cosign.pub backup.pub; do echo "9999 10 $UNSIGNED" > "$RUN/state/cosign-$key"; done; step
if [[ "$code" == 1 && "$waited" -ge 1500 && "$waited" -lt 1530 ]] && says '^::error::api@sha256:a+ was not signed in time'; then
    ok "never signed: fails after 25 minutes"
else fail "never signed (exit $code, $waited s)"; fi

# 9. One budget: 15 minutes for the web image leave 10 for its signature, not another 25.
fresh; echo "45 $NOT_THERE" > "$RUN/state/docker-web"
cat > "$WORK/bin/cosign-late" <<'FAKE'
#!/usr/bin/env bash
case "${*: -1}" in *-web@*) echo "Error: no signatures found" >&2; exit 10 ;; esac
FAKE
chmod +x "$WORK/bin/cosign-late"; mv "$WORK/bin/cosign" "$WORK/bin/cosign-kept"; mv "$WORK/bin/cosign-late" "$WORK/bin/cosign"; step
mv "$WORK/bin/cosign-kept" "$WORK/bin/cosign"
if [[ "$code" == 1 && "$waited" -ge 1500 && "$waited" -lt 1530 ]] && says 'web@sha256:b+ was not signed in time'; then
    ok "the reads and the signatures share the 25 minutes"
else fail "the reads and the signatures share the 25 minutes (exit $code, $waited s)"; fi

# 11. A cosign that hangs until it is stopped: every question is held to 60 seconds and to what is left, so the step ends well inside
# its own limit of 27 minutes and the job's 30, and fails by itself.
fresh
cat > "$WORK/bin/timeout" <<'FAKE'
#!/usr/bin/env bash
# timeout -k 5 <seconds> <command> ...: cosign takes all of its time, the rest runs.
[[ "$1 $2" == "-k 5" ]] || { echo "no -k 5" >&2; exit 125; }
if [[ "$4" == cosign ]]; then echo "$3" >> "$STATE/limits"; exit 124; fi
shift 3; exec "$@"
FAKE
chmod +x "$WORK/bin/timeout"; step; rm "$WORK/bin/timeout"
if [[ "$code" == 1 && "$waited" -lt 1530 && "$(sort -n "$RUN/state/limits" | tail -n 1)" == 60 ]] \
    && says '^::error::api@sha256:a+ has a signature that could not be read in time'; then
    ok "a cosign that hangs is stopped after 60 seconds, and the step fails by itself"
else fail "a cosign that hangs (exit $code, $waited s)"; fi
if grep -A5 'name: Wait for the signatures' "$WORKFLOW" | grep -q 'timeout-minutes: 27' \
    && awk '/^  staging-pointer:/ { p = 1 } p && /^    timeout-minutes:/ { print $2; exit }' "$WORKFLOW" | grep -qx 30; then
    ok "the step's limit is under the job's, so a hang fails the job and does not cancel it"
else fail "the step's limit is under the job's"; fi

# 10. A refused sign-in while the signature is read.
fresh; echo "9999 1 GET https://ghcr.io/v2/x: UNAUTHORIZED: authentication required" > "$RUN/state/cosign-cosign.pub"; step
if [[ "$code" == 1 && "$waited" == 0 ]] && says '^::error::the registry refused the sign-in while reading the signature'; then
    ok "refused sign-in on the signature fails at once"
else fail "refused sign-in on the signature (exit $code, $waited s)"; fi

if (( FAILURES > 0 )); then echo "$FAILURES failed"; exit 1; fi
echo "all passed"

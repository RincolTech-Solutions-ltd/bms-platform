#!/usr/bin/env bash
# Test for issue #1620: a business's own address stays out of search results. Every answer of every host but the platform
# host carries X-Robots-Tag: noindex, nofollow (the sign-in page, the app shell on an unknown path, a receipt file, errors),
# the platform host's pages carry none (ADR-164), and /robots.txt is a real text file that forbids no path. The security
# headers stay. Needs Docker and nothing else: a small api stand-in, web from the real frontend/Caddyfile and robots.txt, and
# a proxy on each real Caddyfile (the production one without its DNS-01 TLS, whose module only the release image has).
# Run: bash deploy/tests/noindex-test.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
WORK="$(mktemp -d)"
ID="noindex$$"
FAILURES=0
CADDY=caddy:2.11-alpine
SHOP=shop-bms.example.test
PLATFORM=bms.example.test

ok() { echo "ok   $1"; }
fail() { echo "FAIL $1"; FAILURES=$(( FAILURES + 1 )); }
cleanup() {
    docker rm --force "$ID-api" "$ID-web" "$ID-tunnel" "$ID-edge" > /dev/null 2>&1 || true
    docker network rm "$ID" > /dev/null 2>&1 || true
    rm -rf "$WORK"
}
trap cleanup EXIT

# Both compose files must give the proxy the platform host, or that host would drop out of search too.
for file in compose.yml compose.pi-staging.yml; do
    # shellcheck disable=SC2016 # the compose file's own ${...}, not this shell's
    if sed -n '/^  proxy:/,/^  [a-z-]*:$/{/^  proxy:/p;/^    /p;}' "$REPO/deploy/$file" | grep -qF 'BMS_PLATFORM_HOST: ${BMS_PLATFORM_HOST:?}'; then
        ok "$file: the proxy knows the platform host"
    else
        fail "$file: the proxy is not given BMS_PLATFORM_HOST"
    fi
done

mkdir -p "$WORK/caddy" "$WORK/web/srv" "$WORK/api"
cp "$REPO/deploy/caddy/upstreams.caddy" "$REPO/deploy/caddy/Caddyfile.tunnel" "$WORK/caddy/"
# shellcheck disable=SC2016 # Caddy's own {$BMS_DNS_ZONE}
sed -e '/import wildcard_tls/d' -e 's#^\*\.{\$BMS_DNS_ZONE} {#http://*.{$BMS_DNS_ZONE}:8080 {#' "$REPO/deploy/caddy/Caddyfile" > "$WORK/caddy/Caddyfile"
grep -q '^http://\*' "$WORK/caddy/Caddyfile" || { echo "FAIL the site address of deploy/caddy/Caddyfile was not found"; exit 1; }
cp "$REPO/frontend/Caddyfile" "$WORK/web/Caddyfile"
cp "$REPO/frontend/public/robots.txt" "$WORK/web/srv/"
echo '<!doctype html><title>app shell</title>' > "$WORK/web/srv/index.html"
cat > "$WORK/api/Caddyfile" <<'EOF'
{
	admin off
	auto_https off
}
:8080 {
	handle /api/v1/retail/receipt-links/gone {
		header Content-Type text/html
		respond "<!doctype html><title>Receipt link expired</title>" 404
	}
	handle {
		header Content-Type application/pdf
		respond "%PDF" 200
	}
}
EOF
chmod -R a+rX "$WORK"

run() {
    local name="$1"
    shift
    docker run -d --name "$ID-$name" --network "$ID" "$@" > /dev/null || { echo "FAIL $name did not start"; exit 1; }
}
docker network create "$ID" > /dev/null || { echo "FAIL docker network"; exit 1; }
run api --network-alias api -v "$WORK/api:/etc/caddy:ro" "$CADDY"
run web --network-alias web -v "$WORK/web/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$WORK/web/srv:/srv:ro" "$CADDY"
for proxy in tunnel:Caddyfile.tunnel edge:Caddyfile; do
    run "${proxy%%:*}" -v "$WORK/caddy:/c:ro" -w /c -e BMS_PLATFORM_HOST="$PLATFORM" -e BMS_DNS_ZONE=example.test \
        -e BMS_CALLBACK_HOST=callbacks.example.test -e ACME_EMAIL=ops@example.test \
        "$CADDY" caddy run --config "${proxy#*:}" --adapter caddyfile
done

# get <proxy> <host> <path>: status line, headers and body as the visitor gets them.
get() {
    docker run --rm --network "$ID" curlimages/curl:8.10.1 -s -i --max-time 45 -H "Host: $2" "http://$ID-$1:8080$3" 2>&1 | tr -d '\r'
}
# expect <name> <answer> <status> <hidden|listed> [pattern that must be there...]
expect() {
    local name="$1" out="$2" status="$3" search="$4" pattern bad=""
    shift 4
    head -n 1 <<< "$out" | grep -q " $status" || bad="status is not $status"
    if [[ "$search" == hidden ]]; then
        [[ "$(grep -ciE '^x-robots-tag:' <<< "$out")" == 1 ]] && grep -qiE '^x-robots-tag: noindex, nofollow$' <<< "$out" \
            || bad="$bad; not exactly one X-Robots-Tag: noindex, nofollow"
    elif grep -qiE '^x-robots-tag:' <<< "$out"; then
        bad="$bad; carries X-Robots-Tag"
    fi
    for pattern in "$@"; do grep -qiE -- "$pattern" <<< "$out" || bad="$bad; no '$pattern'"; done
    if [[ -z "$bad" ]]; then ok "$name"; else fail "$name: ${bad#; }"; printf '%s\n' "$out" | sed 's/^/       /'; fi
}

SECURITY=('^strict-transport-security: max-age=31536000$' '^x-content-type-options: nosniff$' '^referrer-policy: same-origin$'
    '^permissions-policy: camera' "^content-security-policy: default-src 'self'")
for proxy in tunnel edge; do
    for _ in $(seq 1 30); do
        get "$proxy" "$SHOP" / | grep -q 'app shell' && break
        sleep 1
    done
    for path in / /sign-in /no/such/page; do
        expect "$proxy: a business's $path is kept out of search" "$(get "$proxy" "$SHOP" "$path")" 200 hidden \
            '^content-type: text/html' '^cache-control: no-cache$' 'app shell' "${SECURITY[@]}"
    done
    expect "$proxy: a receipt file is kept out of search" "$(get "$proxy" "$SHOP" /api/v1/retail/receipt-links/token)" 200 hidden \
        '^content-type: application/pdf' "${SECURITY[@]}"
    expect "$proxy: so is the page of an expired receipt link" "$(get "$proxy" "$SHOP" /api/v1/retail/receipt-links/gone)" 404 hidden \
        '^content-type: text/html'
    expect "$proxy: so is a missing file" "$(get "$proxy" "$SHOP" /assets/gone.js)" 404 hidden '^cache-control: no-store$'
    robots="$(get "$proxy" "$SHOP" /robots.txt)"
    expect "$proxy: /robots.txt is a text file, not the app" "$robots" 200 hidden '^content-type: text/plain' \
        '^cache-control: no-cache$' '^user-agent: \*$' '^allow: /$' '^# .*X-Robots-Tag'
    if grep -qiE '^disallow:|<!doctype' <<< "$robots"; then
        fail "$proxy: /robots.txt forbids a path, so a crawler would never see the noindex there"
    else
        ok "$proxy: /robots.txt forbids nothing"
    fi
    expect "$proxy: the platform host's page may be listed (ADR-164)" "$(get "$proxy" "$PLATFORM" /about)" 200 listed \
        'app shell' "${SECURITY[@]}"
    expect "$proxy: the platform host's API may not" "$(get "$proxy" "$PLATFORM" /api/v1/x)" 200 hidden
done

# The proxy's own error, while no web container answers (502 or 503, by how it is gone; the proxy tries for 30 seconds first).
docker rm --force "$ID-web" > /dev/null 2>&1
for proxy in tunnel edge; do
    expect "$proxy: the answer while the app is updating is kept out of search" "$(get "$proxy" "$SHOP" /)" "50[23]" hidden 'app_updating'
done

if (( FAILURES > 0 )); then
    echo "$FAILURES check(s) failed"
    exit 1
fi
echo "all checks passed"

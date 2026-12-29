#!/usr/bin/env bash
# Test for issues #1620, #1645 and #1665: every address of the app stays out of search results. Every answer of every host, the platform
# host too (ADR-164 as amended), carries X-Robots-Tag: noindex, nofollow exactly once (the sign-in page, the app shell on an unknown
# path, a receipt file that the api marked itself, errors), and /robots.txt is a real text file that forbids no path. The security
# headers are on every answer once, the proxy's own 413, 502 and 503 included. Needs Docker and nothing else: a small api
# stand-in, web from the real frontend/Caddyfile and robots.txt, and a proxy on each real Caddyfile (the production one without
# its DNS-01 TLS, whose module only the release image has).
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
	# Reads the whole body before it answers, as the api does with an upload.
	handle /api/v1/upload {
		respond "{http.request.body}" 200
	}
	# A container that took the request and then went away: the proxy's bare 502.
	handle /api/v1/reset {
		abort
	}
	handle {
		header Content-Type application/pdf
		# As DocumentsController does for a receipt file.
		header X-Robots-Tag noindex
		header Cache-Control "no-store, private"
		respond "%PDF" 200
	}
}
EOF
# Bodies just under and just over the 6 MB of both Caddyfiles.
head -c 5900000 /dev/zero > "$WORK/fits"
head -c 6100000 /dev/zero > "$WORK/too-big"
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
    run "${proxy%%:*}" -v "$WORK/caddy:/c:ro" -w /c -e BMS_DNS_ZONE=example.test \
        -e BMS_CALLBACK_HOST=callbacks.example.test -e ACME_EMAIL=ops@example.test \
        "$CADDY" caddy run --config "${proxy#*:}" --adapter caddyfile
done

# get <proxy> <host> <path> [method]: status line, headers and body as the visitor gets them.
get() {
    docker run --rm --network "$ID" curlimages/curl:8.10.1 -s -i --max-time 45 -X "${4:-GET}" -H "Host: $2" "http://$ID-$1:8080$3" 2>&1 | tr -d '\r'
}
# upload <proxy> <file>: the same for a POST of that file, without the body that comes back.
upload() {
    docker run --rm --network "$ID" -v "$WORK/$2:/body:ro" curlimages/curl:8.10.1 -s -S -D - -o /dev/null --max-time 45 -H "Host: $SHOP" \
        -H 'Expect:' -H 'Content-Type: application/octet-stream' --data-binary @/body "http://$ID-$1:8080/api/v1/upload" 2>&1 | tr -d '\r'
}
# expect <name> <answer> <status> [pattern that must be there...]: out of search and with the security headers, each once.
expect() {
    local name="$1" out="$2" status="$3" pattern header bad=""
    shift 3
    head -n 1 <<< "$out" | grep -q " $status" || bad="status is not $status"
    for header in x-robots-tag strict-transport-security x-content-type-options referrer-policy permissions-policy content-security-policy; do
        [[ "$(grep -ciE "^$header:" <<< "$out")" == 1 ]] || bad="$bad; not exactly one $header"
    done
    grep -qiE '^server:' <<< "$out" && bad="$bad; names the server"
    for pattern in '^x-robots-tag: noindex, nofollow$' "${SECURITY[@]}" "$@"; do grep -qiE -- "$pattern" <<< "$out" || bad="$bad; no '$pattern'"; done
    if [[ -z "$bad" ]]; then ok "$name"; else fail "$name: ${bad#; }"; printf '%s\n' "$out" | sed 's/^/       /'; fi
}

SECURITY=('^strict-transport-security: max-age=31536000$' '^x-content-type-options: nosniff$' '^referrer-policy: same-origin$'
    '^permissions-policy: camera' "^content-security-policy: default-src 'self'")
for proxy in tunnel edge; do
    for _ in $(seq 1 30); do
        get "$proxy" "$SHOP" / | grep -q 'app shell' && break
        sleep 1
    done
    for host in "$SHOP" "$PLATFORM"; do
        for path in / /sign-in /about /no/such/page; do
            expect "$proxy: $host$path is kept out of search" "$(get "$proxy" "$host" "$path")" 200 \
                '^content-type: text/html' '^cache-control: no-cache$' 'app shell'
        done
        expect "$proxy: so is an answer of the api on $host, with its own headers" "$(get "$proxy" "$host" /api/v1/retail/receipt-links/token)" 200 \
            '^content-type: application/pdf' '^cache-control: no-store, private$' '^%PDF'
        robots="$(get "$proxy" "$host" /robots.txt)"
        expect "$proxy: $host/robots.txt is a text file, not the app" "$robots" 200 '^content-type: text/plain' \
            '^cache-control: no-cache$' '^user-agent: \*$' '^allow: /$' '^# .*X-Robots-Tag'
        if grep -qiE '^disallow:|<!doctype' <<< "$robots"; then
            fail "$proxy: $host/robots.txt forbids a path, so a crawler would never see the noindex there"
        else
            ok "$proxy: $host/robots.txt forbids nothing"
        fi
    done
    expect "$proxy: the page of an expired receipt link is kept out of search" "$(get "$proxy" "$SHOP" /api/v1/retail/receipt-links/gone)" 404 \
        '^content-type: text/html'
    expect "$proxy: so is a missing file" "$(get "$proxy" "$SHOP" /assets/gone.js)" 404 '^cache-control: no-store$'
    # A POST, which Caddy never sends twice: the bare 502 comes at once and must not claim that nothing was delivered.
    reset="$(get "$proxy" "$SHOP" /api/v1/reset POST)"
    expect "$proxy: so is the bare 502 of a request that was cut off" "$reset" 502
    grep -qiE '^bms-not-delivered:|app_updating' <<< "$reset" && fail "$proxy: a request that was cut off says it was not delivered"
    # An upload over the limit: the proxy's own 413, which no container answered and nobody may read as an update on its way.
    expect "$proxy: an upload under the limit goes through" "$(upload "$proxy" fits)" 200
    large="$(upload "$proxy" too-big)"
    expect "$proxy: so is the 413 of an upload that is too large" "$large" 413
    grep -qiE '^bms-not-delivered:|^content-type: application/problem' <<< "$large" && fail "$proxy: an upload that is too large says the app is updating"
done

# The proxy's own error, while no web container answers (502 or 503, by how it is gone; the proxy tries for 30 seconds first).
docker rm --force "$ID-web" > /dev/null 2>&1
for proxy in tunnel edge; do
    expect "$proxy: the answer while the app is updating is kept out of search" "$(get "$proxy" "$SHOP" /)" "50[23]" \
        '^bms-not-delivered: 1$' '^content-type: application/problem' '^cache-control: no-store$' 'app_updating'
done

if (( FAILURES > 0 )); then
    echo "$FAILURES check(s) failed"
    exit 1
fi
echo "all checks passed"

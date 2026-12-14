# syntax=docker/dockerfile:1.7
# BMS Platform web image (ADR-009): the static PWA bundle served by Caddy on :8080. TLS, tenant
# host routing and the /api proxy are the edge proxy's job (deploy/caddy), not this container's.

#
# Multi-arch (ADR-018): npm and Vite run on the build machine's own platform ($BUILDPLATFORM), since
# the bundle is the same for every architecture. The runtime stage has no RUN step: ownership is
# set while copying, so nothing executes under emulation.

FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# The app knows its own build (#576, ADR-088): the sha tag the API reports on /version and in Bms-Build, and the commit time the
# API compares with BMS_MIN_CLIENT_BUILD. Empty in a local build, which turns both off.
# The build number the app shows as "Version 0.1.0 (build N)" (#1097, ADR-161): the run number of the Deploy workflow, which only
# goes up. Empty in a local build, which shows "(dev build)".
ARG GIT_SHA=
ARG GIT_TIME=
ARG BUILD_NUMBER=
# The help videos (issue #1105, ADR-162 decision 9) are not in git: their MP4, poster and captions files are assets of the
# help-videos release, fetched here into public/help-videos and checked against the SHA-256 the manifest names, so the build copies
# them into /srv/help-videos and Caddy serves them as before. A missing or changed file fails the build.
RUN node scripts/help-videos.mjs fetch
# "on" shows Try it yourself, the demo shop link, on the public page /about (issue #1107, ADR-164); off unless set.
ARG DEMO_LINK=
RUN VITE_BMS_BUILD="$GIT_SHA" VITE_BMS_BUILT="$GIT_TIME" VITE_BMS_BUILD_NUMBER="$BUILD_NUMBER" VITE_BMS_DEMO_LINK="$DEMO_LINK" npm run build && mkdir -p /empty

FROM caddy:2.11-alpine AS runtime
COPY --chmod=644 Caddyfile /etc/caddy/Caddyfile
# Caddy's official image runs as root by default; this one does not need to.
COPY --chown=10001:10001 --from=build /src/dist /srv
COPY --chown=10001:10001 --from=build /empty /config
COPY --chown=10001:10001 --from=build /empty /data
USER 10001:10001
EXPOSE 8080

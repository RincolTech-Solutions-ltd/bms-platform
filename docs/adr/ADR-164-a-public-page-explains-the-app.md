# ADR-164: A public page explains the app, and its demo link is a switch of the host

## Status

Accepted (issue #1107, owner decisions D4 and D5 of 14 Dec 2026; the D5 comment holds the final wording, and the comment of the
same day moves the demo link to the live demo shop's sign-in page). Builds on ADR-009 (one PWA, routes lazily loaded), ADR-018
(the hosts read at run time from `/app-config.json`), ADR-150 (the offline shell), ADR-161 (the footer with the copyright line) and
ADR-162 (the help videos and their one `HelpVideo` block, which until now played on a help article only). The demo business it
links to is issue #1106 (ADR-163), live on staging as the slug `demoshop` (#1124). No migration, no endpoint and no permission.

## Context

A business shared its sign-in address with people it was telling about the app, as if it were a website, and a visitor saw only a
login. The owner asked for one simple public page that says what the app does in plain words, shows the how-to videos, offers the
demo shop and says how to get your own business set up, with wording the owner approves before it is built.

The demo shop exists on staging only. Its public branding says `demo_business`, but reading that from another host would need the
API to answer cross-origin requests, which it does not do. The web image is built once and promoted to production unchanged
(ADR-006), so a switch baked into the build would carry the staging demo link to production unless someone remembered to rebuild.

## Decision

1. **One public route, `/about`.** It needs no sign-in, sits under the shared shell with its brand bar and footer (ADR-161), and is
   linked from the staff sign-in page with the plain link "What is this app?". Its words are the owner's D5 wording, word for word,
   in `frontend/src/areas/public/about-the-app.tsx`. Phone first: one column of plain cards, left aligned, no stripe.
2. **No business data.** The page makes no API data call: the root layout gives it the Rincol Tech brand without reading the host's
   branding, and the page reads only the static `/app-config.json`. Its words and links are the same on every host. The tab icon,
   the manifest and the home screen icon that `index.html` names stay the host's, as on every route: public branding assets, never
   private data.
3. **The demo link is a switch of the host, read at run time.** Try it yourself, with Open the demo shop to
   `https://demoshop-bms-staging.rincoltech.com/sign-in` (the sign-in page shows the demo login; the root does not), shows only
   where `/app-config.json` says `"demoLink":"on"`. The Caddyfile serves it from `BMS_DEMO_LINK` in the web container's environment,
   as it serves the hosts (ADR-018); `compose.pi-staging.yml` defaults it to `on` and production's `compose.yml` to `off`. So one
   image serves both, a promoted image shows no demo link on production, and turning it off on staging is a line in the host's
   `.env` and a redeploy of the live tag, not a rebuild. Until the configuration is read, and when it cannot be, the section is hidden. This is
   simpler and safer than a cross-origin read of the demo host's branding with a timeout: no CORS change to the API and no request
   to another host from every visitor's phone (`docs/runbooks/public-page.md`).
4. **Search engines.** The page's title is the approved heading, "Run your shop from your phone", and its description the approved
   lead line. It says `noindex` on every host but the platform host (`robotsFor`), so the same page is never listed once per
   business; on the platform host, staging's included, it may be indexed.
5. **Videos.** See it working shows the help videos of record a sale, buy stock and sell packs at their own price through the same
   `HelpVideo` block, under ADR-162's rules: poster, tap to play, `preload="none"` so only the poster loads before the tap, never in
   the offline precache, and offline the "needs the internet" line with the transcript. This amends ADR-162's "no other screen
   plays a video": the help article and this page do.
6. **Offline.** The page's words are in the app's own files, which the offline shell saves (ADR-150), so the text shows with no
   network once the app has been opened on that phone.
7. **Talk to us.** "Talk to us on WhatsApp" opens `https://wa.me/256775102684`, the owner's line, in a new tab.

## Consequences

**Better:** a business can share one address that explains the app, and a visitor who is sent the sign-in page is one tap from it.
The page cannot leak any business's data, since it reads none. The demo link follows the host it runs on, so production cannot
show the staging demo by accident.

**Worse:** the demo link's address is in the code, so moving the demo shop to another host is a code change. On a business's host
the tab icon is that business's while the page carries the Rincol Tech brand. The owner's WhatsApp number is in the app's code.

**Watch for:** if production ever gets its own demo business, point the link at it and set `BMS_DEMO_LINK=on` in production's
`.env`. If the demo shop is taken down, set `BMS_DEMO_LINK=off` in staging's `.env` and redeploy the live tag. A change to the
page's words needs the owner's approval first, as D4 says. Decide whether the staging platform host should be indexed at all; this
page follows whatever robots policy that host has.

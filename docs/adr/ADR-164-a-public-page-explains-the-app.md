# ADR-164: A public page explains the app, and its demo link waits for a build flag

## Status

Accepted (issue #1107, owner decisions D4 and D5 of 14 Dec 2026; the D5 comment holds the final wording). Builds on ADR-009
(one PWA, routes lazily loaded), ADR-150 (the offline shell), ADR-161 (the footer with the copyright line) and ADR-162 (the help
videos and their one `HelpVideo` block, which until now played on a help article only). The demo business it links to is issue
#1106. No migration, no endpoint and no permission.

## Context

A business shared its sign-in address with people it was telling about the app, as if it were a website, and a visitor saw only a
login. The owner asked for one simple public page that says what the app does in plain words, shows the how-to videos, offers the
demo shop and says how to get your own business set up, with wording the owner approves before it is built.

The demo business of #1106 (ADR-163) puts `demo_business` in its public branding, but its host is not live yet, and reading that
branding from another host would need the API to answer cross-origin requests, which it does not do today.

## Decision

1. **One public route, `/about`.** It needs no sign-in, sits under the shared shell with its brand bar and footer (ADR-161), and is
   linked from the staff sign-in page with the plain link "What is this app?". Its words are the owner's D5 wording, word for word,
   in `frontend/src/areas/public/about-the-app.tsx`. Phone first: one column of plain cards, left aligned, no stripe.
2. **No business data.** The page never calls the API: the root layout gives it the Rincol Tech brand without reading the host's
   branding, and the page reads only the static `/app-config.json`. It shows the same on every host.
3. **The demo link is a build flag, off by default.** Try it yourself, with Open the demo shop to
   `https://demoshop-bms-staging.rincoltech.com`, shows only in a web image built with `DEMO_LINK=on` (Vite's `VITE_BMS_DEMO_LINK`).
   It is the simpler safe choice over a cross-origin read of the demo host's `/api/v1/branding` with a timeout: no CORS change to
   the API, no request to another host from every visitor's phone, and nothing that can show a broken link when the demo host is
   down. It is turned on once the demo host answers with `demo_business` true (`docs/runbooks/public-page.md`).
4. **Search engines.** The page sets its title and the approved lead line as its description. It says `noindex` on every host but
   the platform host, so the same page is never listed once per business; on the platform host it may be indexed.
5. **Videos.** See it working shows the help videos of record a sale, buy stock and sell packs at their own price through the same
   `HelpVideo` block, under ADR-162's rules: poster, tap to play, `preload="none"`, nothing loaded before the tap, never in the
   offline precache, and offline the "needs the internet" line with the transcript. This amends ADR-162's "no other screen plays a
   video": the help article and this page do.
6. **Offline.** The page's words are in the app's own files, which the offline shell saves (ADR-150), so the text shows with no
   network once the app has been opened on that phone.
7. **Talk to us.** "Talk to us on WhatsApp" opens `https://wa.me/256775102684`, the owner's line, in a new tab.

## Consequences

**Better:** a business can share one address that explains the app, and a visitor who is sent the sign-in page is one tap from it.
The page cannot leak any business's data, since it reads none.

**Worse:** the demo link needs a new web image to come on or go off, and since the image is built once and promoted (ADR-006), a
build with it on shows it on production too. The owner's WhatsApp number is in the app's code.

**Watch for:** when the demo host is live, turn `DEMO_LINK` on and check the link opens it; if the demo host is ever taken down,
build again with it off. A change to the page's words needs the owner's approval first, as D4 says.

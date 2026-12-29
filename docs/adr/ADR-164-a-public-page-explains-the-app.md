# ADR-164: A public page explains the app, and its demo link is a runtime setting

## Status

Accepted (issue #1107, owner decisions D4 and D5 of 14 Dec 2026; the D5 comment holds the final wording). Builds on ADR-009
(one PWA, routes lazily loaded), ADR-150 (the offline shell), ADR-161 (the footer with the copyright line) and ADR-162 (the help
videos and their one `HelpVideo` block, which until now played on a help article only). The demo business it links to is issue
#1106. No migration, no endpoint and no permission.

## Context

A business shared its sign-in address with people it was telling about the app, as if it were a website, and a visitor saw only a
login. The owner asked for one simple public page that says what the app does in plain words, shows the how-to videos, offers the
demo shop and says how to get your own business set up, with wording the owner approves before it is built.

The demo business of #1106 (ADR-163) puts `demo_business` in its public branding. It went live on staging on 14 Dec 2026 as the
slug `demoshop` (#1124), and its demo login shows on its sign-in page, `https://demoshop-bms-staging.rincoltech.com/sign-in`, not
on its root. Reading that branding from another host would need the API to answer cross-origin requests, which it does not do
today. Staging serves live clients and production is not provisioned yet; the image is built once and promoted (ADR-006), so a
setting baked into the image would reach production unchanged.

## Decision

1. **One public route, `/about`.** It needs no sign-in, sits under the shared shell with its brand bar and footer (ADR-161), and is
   linked from the staff sign-in page with the plain link "What is this app?". Its words are the owner's D5 wording, word for word,
   in `frontend/src/areas/public/about-the-app.tsx`. Phone first: one column of plain cards, left aligned, no stripe.
2. **No business data.** The page makes no API data call: the root layout gives it the Rincol Tech brand without reading the
   host's branding, and the page reads only the static `/app-config.json`. Its words and brand bar are the same on every host. The
   document around it is not: like every route, the tab icon, the manifest and the home-screen icon come from the public
   `/api/v1/branding/app/*` files that `index.html` names, so on a business's host they are that business's logo and name. These are
   public branding files, not business data, and this is accepted.
3. **The demo link is a runtime setting, off when empty.** Try it yourself, with Open the demo shop, shows only when the web
   container's `BMS_DEMO_SHOP_URL` is an absolute https URL, and the button opens exactly that URL. The container serves it in
   `/app-config.json` as `demoShopUrl`, the way the hosts are served (ADR-018), and `deploy/compose.yml` and
   `deploy/compose.pi-staging.yml` pass it with an empty default. Staging sets
   `BMS_DEMO_SHOP_URL=https://demoshop-bms-staging.rincoltech.com/sign-in` in `/opt/bms/.env`; production leaves it empty. So one
   image shows the link on staging and hides it on production with no rebuild, and a promoted image cannot carry it there. It is
   the simpler safe choice over a cross-origin read of the demo host's `/api/v1/branding` with a timeout: no CORS change to the API,
   no request to another host from every visitor's phone. Anything that is not an https URL (a typo, `on`, `http://`) leaves the
   section hidden (`docs/runbooks/public-page.md`). `.env.example` leaves the value empty, and `deploy.sh` refuses to deploy when it is
   set and `BMS_ENVIRONMENT` is anything but `staging` (`deploy/tests/demo-link-guard-test.sh`).
4. **Search engines.** The page's title is the approved heading, "Run your shop from your phone", and its description the approved
   lead line, so neither adds words the owner did not approve. It says `noindex` on every host but the platform host, so the same
   page is never listed once per business; on the platform host it may be indexed. This includes staging's platform host,
   `bms-staging.rincoltech.com`, on purpose: staging serves live clients, so its platform host is the public address today, and no
   staging-wide `noindex` or `X-Robots-Tag` is added.
   Amended by issue #1620: every other host now sends `X-Robots-Tag: noindex, nofollow` on every answer, from the edge proxy, and
   so does the platform host's `/api/*`, which holds no page to find. The platform host's own pages still carry no such header.
   Superseded by the amendment of 29 December 2026 below: no host is listed.
5. **Videos.** See it working shows the help videos of record a sale, buy stock and sell packs at their own price through the same
   `HelpVideo` block, under ADR-162's rules: poster only before a tap (the poster image loads with the page, the video does not),
   tap to play, `preload="none"`, never in the
   offline precache, and offline the "needs the internet" line with the transcript. This amends ADR-162's "no other screen plays a
   video": the help article and this page do.
6. **Offline.** The page's words are in the app's own files, which the offline shell saves (ADR-150), so the text shows with no
   network once the app has been opened on that phone.
7. **Talk to us.** "Talk to us on WhatsApp" opens `https://wa.me/256775102684`, the owner's line, in a new tab.

## Consequences

**Better:** a business can share one address that explains the app, and a visitor who is sent the sign-in page is one tap from it.
The page cannot leak any business's data, since it reads none.

**Worse:** the demo link depends on an operator setting a line in each host's `/opt/bms/.env`; a missed line hides the section
rather than breaking it. `/app-config.json` gains a field that every route reads with the hosts. On a business's host the tab
icon and home-screen install are that business's, not Rincol Tech's. The owner's WhatsApp number is in the app's code.

**Watch for:** if the demo host is ever taken down or moves, empty or change `BMS_DEMO_SHOP_URL` on staging and recreate the web
container; no build is needed. A production `.env` that sets `BMS_DEMO_SHOP_URL` stops the deploy; empty it. A change to the page's
words needs the owner's approval first, as D4 says.

## Amendment, 29 December 2026: no address of the app is listed (issue #1645, amends decision 4)

**Context.** Decision 4 let search engines list `/about` on the platform host because it was the only public address there was. The
product now has a website of its own, `https://bms.rincoltech.com`, in a repository of its own, and that is the page to be found. Two
addresses that say the same thing compete, and a visitor who finds the platform host lands on the operator's sign-in.

**Decision.** The platform host answers as every business's host does: `X-Robots-Tag: noindex, nofollow` on every answer, from the
edge proxy, with no host named in the rule, so no missing or empty setting can list one. `/about` says the same in its `robots` tag on
every host. `/robots.txt` still forbids no path, because a crawler that may not fetch a page never sees the header. The proxy drops
the header the API sets on a receipt file, so an answer carries it once.

**Better:** one address to find. `noindex` only takes a page out of search results: `/about` and every other page stay open, as
before, to anyone who has the link, so a page given to a partner or on a form keeps working.

**Worse:** a page already listed leaves the results only when the search engine reads it again, which can take days or weeks.

**Watch for:** if a page of the app should ever be found again, it belongs on the website, not on an app host.

# ADR-150: The installed app opens offline from a small shell that never throws

## Status

Accepted (issue #1053, the HATS owner's second offline report, 7 Dec 2026: the installed app launched with mobile data off
showed Android Chrome's own "You're offline" page, the app icon on a purple background, instead of the app). Completes the
scope note of ADR-146, which left "a cold load of the shell itself with no network" to the service worker without proving it;
amends how ADR-009 and ADR-050's generated service worker caches the build and how ADR-095's help pictures are kept offline.
Keeps ADR-088 (safe updates), ADR-078 (previous builds' files), ADR-067, ADR-116, ADR-133 and ADR-146 unchanged. No migration,
no endpoint, no permission.

## Context

ADR-146 made every request carry a deadline and the start-up open the saved profile, and proved it in a real browser, but the
layout harness has no service worker: its page loads the app's own files from the test server. Nothing proved what a phone
does when the app itself has to come from the service worker. The live worker (vite-plugin-pwa `generateSW`, `registerType:
autoUpdate`) did `skipWaiting` and `clientsClaim`, precached `index.html`, every lazily loaded screen file of the build (hundreds
of hashed files) and about a hundred help pictures, ran `cleanupOutdatedCaches`, and answered every page with workbox's own
`NavigationRoute(createHandlerBoundToURL('index.html'))`. About ten deploys a day each changed the precache, so each deploy
re-fetched the whole of it.

A real-browser acceptance test was written first (`frontend/layout/offline-cold-start.sw.test.ts`): the production build served
as `frontend/Caddyfile` serves it, the real generated worker, then the server stopped and the browser context offline. Run
against the old worker in CI on pull request #1054 before any fix, it showed that a reload, the manifest's `start_url`
`/staff?start=main` and a deep route all opened offline once the install had finished on a good link (so the query string of
the start URL was not the cause), and it showed two ways to Chrome's own offline page:

- **One dropped file fails the whole install.** A precache install is all or nothing: one request of the hundreds that fails
  (in the test, one help picture answered 503 once) rejected the install, the registration was gone ("registered no, active
  none"), and the reload with no network was `net::ERR_INTERNET_DISCONNECTED`, Chrome's own page. (A bare connection reset was
  not enough to show it: Chrome retried the request by itself.) On
  a weak mobile link, with the whole precache fetched again after every deploy, that is the ordinary case, not the rare one.
- **A precache that is gone while the worker stays.** When the phone evicts the site's cache storage under pressure or a
  cleaner app clears it, the worker stays registered; `createHandlerBoundToURL` then throws `non-precached-url` for every page,
  the navigation fails (`net::ERR_FAILED` in the test, the worker active and controlling), and Chrome shows its own offline
  page instead of anything of ours.

The owner's video of 7 Dec (the installed app open, the data off, the banner up, then WhatsApp and back from recent apps, which
showed Chrome's page) is a fresh navigation with no network, the case above; his second repro (an iPhone Chrome tab reloaded
with the data off, Loading for ever) runs with no service worker at all and is decision 7.

Three ways were weighed:

- **Keep the full precache and retry the install.** Every deploy would still re-fetch hundreds of files on the shop's link, and
  an evicted cache would still throw.
- **Write the whole worker by hand (`injectManifest`).** Full control, but it adds workbox packages as direct dependencies and a
  second build of the worker, for what a small imported script can do beside the generated one.
- **A small precache, the rest saved at run time, and a navigation handler of our own that never throws.** Chosen.

## Decision

1. **The precache holds only the shell.** The `offlineFiles` plugin in `frontend/vite.config.ts` (after Vite's own CSS and HTML
   steps) walks the bundle from each entry chunk through its static imports and their CSS: that set, `index.html`, the icons,
   `theme-init.js`, `push-sw.js`, `offline-sw.js` and `offline-files.json` are what `manifestTransforms` keeps in the precache.
   Every other script and style is `required` in `offline-files.json`, and the fonts and the help pictures (no longer in
   `includeAssets`) are `optional`; the list carries a `build` id, the first 16 hex digits of the SHA-256 of the three lists.
   The list is itself precached, so it is always the one of the worker's own build.
2. **The rest is saved at run time, cache first.** `frontend/public/offline-sw.js`, imported by the generated worker before
   workbox sets up its own routes, answers `/assets/` and `/help/` from any cache (the precache or `bms-assets`), else the
   network, keeping what it fetched. Once active, and whenever the app starts, comes back online or sees a new worker take
   over (`BMS_SAVE_FOR_OFFLINE` from `frontend/src/offline/ready.tsx`), it saves every listed file not yet saved, four at a
   time. When every `required` file is saved it marks the build ready in the cache `bms-offline-status` with the time. A failed
   optional file never holds readiness back and is tried again next time.
3. **Two builds, a cap.** After each save the files of builds older than the previous one are dropped from `bms-assets`, and
   beyond 1,500 files the oldest go: the previous build's screen files stay because an open page may still run it until its
   safe moment to update (ADR-088), and the server keeps them too (ADR-078).
4. **A page is always answered, never thrown.** `navigateFallback` is off, so workbox registers no `NavigationRoute`;
   `offline-sw.js` answers every same-origin navigation outside `/api/`, `/healthz`, `/readyz` and `/version` (and so the
   manifest's `start_url` `/staff?start=main` and every deep route): the precached `index.html`, else the network within 6
   seconds (ADR-146's read deadline), else its own plain page, "No internet", built in the worker with no script. That page reads
   IndexedDB `bms-offline` (never creating it: an open that would upgrade is aborted) and says who is signed in, the shop, when
   the items and prices were saved and how many sales wait to send, with a Try again link. `/app-config.json` (ADR-018) is network
   first with a 4 second deadline and a kept copy, so the host's area is known offline too.
5. **Ready for offline, in plain words.** More's You card shows `OfflineReady`: "Ready for offline: yes, saved today at
   14:05." when the precached shell, the precached list, the ready mark of the same build and every `required` file are all in
   the caches, otherwise "Ready for offline: no." with what to do (NFR-OFF-12). It reads what a cold start would find, so it
   says no after a deploy until the new build is saved and after the phone cleared the caches.
6. **Keep the storage.** Once the app runs installed (`display-mode` standalone, fullscreen or minimal-ui, or iOS
   `navigator.standalone`), it asks for persistent storage (`navigator.storage.persist()`), so the phone is less likely to
   evict the app's files and saved data under pressure. The answer is not shown; readiness already says what is there.
7. **The boot always ends, with or without a worker.** The owner's second repro (an iPhone Chrome tab, which runs WebKit with no
   service worker for the app, reloaded with the data off) stayed on Loading for ever. Three waits had no end: every lazily
   loaded screen file (`screenFile` in `frontend/src/app/stale-app.tsx` now wraps every route's `import()` in
   `router.tsx`: past `SCREEN_FILE_MS`, 15 seconds, the route resolves to a stand-in screen, `ScreenNotSaved`, which says "No
   internet, and this screen is not saved on this phone yet. It opens when the internet is back." with Load the page again,
   and loads the app again by itself once back online with nothing unsaved; never a reload offline. A rejection was tried
   first and was not enough: the router forgets a lazy load that failed and asks for the file again, so each retry started its
   own deadline and the screen stayed on Loading past 30 seconds in the real-browser test); the main address's
   Loading, which waited on the branding read that React Query pauses rather than fails offline (now not waited on while
   paused) and on a lazily loaded module (now through `fileWithin`, the same deadline as a rejection); and `/app-config.json` (ADR-018), read with no deadline
   (now 4 seconds, then the copy kept on the device from the last answer, else the local hosts as before).
8. **Nothing reloads into no network.** The owner's first repro (the installed app open, the data off, a visit to WhatsApp,
   back from recent apps) passes through ADR-088's safe moments, the tab hidden and shown again. The updater and the
   stale-screen reload counted only `navigator.onLine` as offline; on a link that never answers that stays true, so an update
   flagged ready could reload the page into no network. Both now also ask the app's own connectivity
   (`appKnownOffline()` in `frontend/src/offline/connectivity.ts`, the same state as the offline banner), and apply or reload
   only when neither says offline.
9. **What stays.** `registerType: autoUpdate` with `skipWaiting` and `clientsClaim`, `cleanupOutdatedCaches`, the denylist of
   ADR-009 (the worker still caches no API answer), the safe-moment update of ADR-088, the deadlines of ADR-146 and every offline
   path of ADR-067, ADR-116 and ADR-133 are unchanged. `scripts/check-help-precache.mjs` now checks after every build that the
   precache holds the shell and nothing else of `assets/` or `help/`, that `sw.js` imports `offline-sw.js` and registers no
   `NavigationRoute`, and that `offline-files.json` names only files of the build, every help picture and the articles' script.

## Consequences

**Better:** the install after each deploy fetches a few files instead of hundreds, so a weak link finishes it; a file lost on the
way no longer costs the whole install; a page is never Chrome's own offline page while our worker is registered; the owner can
see "Ready for offline: yes" on More before he turns the data off. The real-browser test proves a reload, `/staff?start=main`,
All sales and Sell opening offline after one online visit, a dropped help picture during the install, and the caches cleared.

**Worse:** a screen opens offline only once its files are saved: right after a deploy, until the background save finishes
(usually under a minute on a working link), a screen never opened since is not on the phone yet, and More says no meanwhile.
How do I...? pictures are saved in the background rather than at install, so on a first visit they arrive a little later. The
worker now carries code of ours (`offline-sw.js`) beside the generated code, which a workbox upgrade must keep working with
(the precache cache name prefix `workbox-precache` and the revision query on `index.html`).

**Watch for:** a phone that refuses persistent storage and evicts often (the worker's own page then shows, and the app comes
back with the next online start); a browser without `indexedDB.databases()` (the worker's page then says nothing is saved
rather than risk creating the database); a build whose entry imports most of the app at once, which would grow the shell
back towards the old precache; a new top-level static path the app's pages need offline that is not under `/assets/`, `/help/`
or the shell (it must be added to the list or the precache).

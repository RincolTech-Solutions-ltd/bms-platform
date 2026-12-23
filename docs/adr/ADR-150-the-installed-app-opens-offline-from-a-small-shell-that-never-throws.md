# ADR-150: The installed app opens offline from a small shell that never throws

## Status

Accepted (issue #1053, the pilot shop's owner's second offline report, 7 Dec 2026: the installed app launched with mobile data off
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

1. **The precache holds only the shell; each build keeps its own files.** The `offlineFiles` plugin in `frontend/vite.config.ts`
   (after Vite's own CSS and HTML steps) walks the bundle from each entry chunk through its static imports and their CSS: that
   set, `index.html`, the icons, `theme-init.js`, the worker's own scripts and `offline-files.json` are what `manifestTransforms`
   keeps in workbox's precache. `offline-files.json` lists the build: its `shell`, every other script and style of the staff
   screens as `required`, and as `optional` the fonts, the help pictures (with the first 8 hex digits of their content's SHA-256
   in the query, so a changed picture under the same name is fetched again) and the chunks of the areas a business's staff never
   open on their phone (the platform console, the member area, the style guide); its `build` id is the first 16 hex digits of
   the SHA-256 of the three lists. The plugin also writes `offline-build.js` (`self.BMS_BUILD = "<build>"`), imported first by
   the generated worker, so each worker knows its own build for its whole life, and a `<meta name="bms-build">` mark into
   `index.html`. Old and new workers share workbox's one precache, so a worker's own shell and files live in a cache of its own
   build, `bms-assets-<build>`: its `index.html` and `offline-files.json` (each checked to be of that build) and every file the
   list names, copied from another build's cache when unchanged, else fetched (twice at most), never the single-page fallback
   standing in for a missing file (an HTML answer for anything but a page is refused).
2. **An update never takes over half saved.** `frontend/public/offline-sw.js` saves its build's files during its own install
   (before workbox's precache step ends the install): when a worker is already active, an install that could not save its shell
   or every needed file (the shell's scripts and styles and the `required` list) fails, and the worker already there keeps serving
   its own complete build, as the old all-in precache did (review of pull request #1054: a deploy cut off a few seconds in had
   activated a new shell whose Sell screen was nowhere on the phone). A first install, with nothing there before, does not fail
   for a missing file: the save goes on in the background, since a shell that opens beats none. Whenever the app starts, comes
   back online or sees a new worker take over (`BMS_SAVE_FOR_OFFLINE` from `frontend/src/offline/ready.tsx`), and whenever a
   page comes from the network while the build's own shell is missing (the phone cleared the caches), the worker saves what is
   missing, the shell first, so a start with the data on repairs the phone with no deploy needed. When every needed file is
   saved it marks the build ready (`bms-offline-status`) with the time.
3. **Two builds kept.** After each save the caches of builds older than the previous one go: the previous build's files stay
   because an open page may still run it until its safe moment to update (ADR-088), and the server keeps them too (ADR-078);
   a build seen after this one (a newer worker installing now) is never removed.
4. **A page is always answered, never thrown.** `navigateFallback` is off, so workbox registers no `NavigationRoute`;
   `offline-sw.js` answers every same-origin navigation outside `/api/`, `/healthz`, `/readyz` and `/version` (and so the
   manifest's `start_url` `/staff?start=main` and every deep route): the build's own `index.html`, else the precache's (a first
   install), else the network within 6 seconds (ADR-146's read deadline), else its own plain page, "No internet", built in the
   worker with no script. That page reads IndexedDB `bms-offline` (never creating it: an open that would upgrade is aborted) and
   says who is signed in, the shop, when the items and prices were saved and how many sales wait to send, with a Try again link.
   `/app-config.json` (ADR-018) is network first with a 4 second deadline and a kept copy, so the host's area is known offline.
5. **Ready for offline, in plain words.** More's You card shows `OfflineReady`: "Ready for offline: yes, saved today at
   14:05." when the active worker's build is marked saved and its own cache holds its page, its list and every needed file,
   otherwise "Ready for offline: no." with what to do (NFR-OFF-12). It reads what a cold start would find, so it says no after
   the phone cleared the caches until the next start with the data on has saved the app again.
6. **Keep the storage.** Once the app runs installed (`display-mode` standalone, fullscreen or minimal-ui, or iOS
   `navigator.standalone`), it asks for persistent storage (`navigator.storage.persist()`), so the phone is less likely to
   evict the app's files and saved data under pressure. The answer is not shown; readiness already says what is there.
7. **The boot always ends, with or without a worker.** The owner's second repro (an iPhone Chrome tab, which runs WebKit with no
   service worker for the app, reloaded with the data off) stayed on Loading for ever. Three waits had no end: every lazily
   loaded screen file (`screenFile` in `frontend/src/app/stale-app.tsx` now wraps every route's `import()` in
   `router.tsx`: past `SCREEN_FILE_MS`, 15 seconds, the route resolves to a stand-in screen, `ScreenNotSaved`, which says "No
   internet, and this screen is not saved on this phone yet. It opens when the internet is back." with Load the page again,
   and loads the app again by itself once the server answers again (the online event, or a check every 30 seconds) with nothing
   unsaved; never a reload offline. A rejection was tried
   first and was not enough: the router forgets a lazy load that failed and asks for the file again, so each retry started its
   own deadline and the screen stayed on Loading past 30 seconds in the real-browser test); the main address's
   Loading, which waited on the branding read that React Query pauses rather than fails offline (now not waited on while
   paused) and on a lazily loaded module (now through `fileWithin`, the same deadline as a rejection); and `/app-config.json` (ADR-018), read with no deadline
   (now 4 seconds, abandoned rather than aborted as ADR-146 asks, then the copy kept on the device from the last answer, else the
   local hosts as before).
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

**Better:** an update copies the unchanged files from the build before and fetches only what changed, and the first install no
longer fails for one lost file; a page is never Chrome's own offline page while our worker is registered; an update cut off by
the data going off never leaves a half-saved build in charge; a phone whose caches were cleared repairs itself on the next start
with the data on; the owner can see "Ready for offline: yes" on More before he turns the data off. The real-browser test
(`frontend/layout/offline-cold-start.sw.test.ts`, nine cases) proves each of these, a deploy to a second build with every file
renamed included (`dist-next`, built in CI with `BMS_BUILD_SALT=next`); the cut-off case was shown to fail without decision 2's
rule.

**Worse:** an update's install now waits on its changed files, so on a weak link a new version takes over later than before
(it never did before its whole precache was in either); a first install opens with its shell at once and its screens arrive in
the background, and More says no meanwhile. Each of the two builds kept has a full copy of its files (a few megabytes each).
How do I...? pictures are saved with the build rather than in the precache. The worker carries code of ours (`offline-sw.js`)
beside the generated code, which a workbox upgrade must keep working with (the precache cache name prefix `workbox-precache` and
the revision query on `index.html`, read only for a first install's shell).

**Watch for:** a phone that refuses persistent storage and evicts often (the worker's own page then shows, and the app comes
back with the next online start); a browser without `indexedDB.databases()` (the worker's page then says nothing is saved
rather than risk creating the database); a build whose entry imports most of the app at once, which would grow the shell
back towards the old precache; a new top-level static path the app's pages need offline that is not under `/assets/`, `/help/`
or the shell (it must be added to the list or the precache).

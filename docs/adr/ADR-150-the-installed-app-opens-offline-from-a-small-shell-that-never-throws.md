# ADR-150: The installed app opens offline from a small shell that never throws

## Status

Accepted (issue #1053, the pilot shop's owner's second offline report, 7 Dec 2026: the installed app launched with mobile data off
showed Android Chrome's own "You're offline" page, the app icon on a purple background, instead of the app). Completes the
scope note of ADR-146, which left "a cold load of the shell itself with no network" to the service worker without proving it;
amends how ADR-009 and ADR-050's generated service worker caches the build and how ADR-095's help pictures are kept offline.
Keeps ADR-088 (safe updates), ADR-078 (previous builds' files), ADR-067, ADR-116, ADR-133 and ADR-146 unchanged. No migration,
no endpoint, no permission.

**Amended by issue #1541 (25 Dec 2026):** decisions 10 to 13 below are added, and decisions 1, 4 and 9 and the consequences are corrected where
they spoke of the precache: it holds no file of a build any more, `offline-build.js` is gone, and an update takes its files from packs. Decision 2's rule, that a build takes
over only when it is whole, is unchanged and now checked by content. Decision 3's rule is unchanged; the code broke it for an update cut short.

**Amended by issue #1622 (28 Dec 2026):** decision 1 says which files are needed by what the staff screens import and not by the folder of their source, and
decision 10 says when the rest follows.

**Amended by issue #1670 (29 Dec 2026):** a file the worker does not have is asked for up to three times before the page hears that it failed, and a page whose
screen did not open can ask for the server's copy (`Bms-Fresh`), which takes the place of the kept one (ADR-088 decision 11).

**Amended by issue #1687 (29 Dec 2026):** the worker lets go of every answer it does not use, and gives up a file being saved when the line is silent
(ADR-088 decision 14). An answer left unread stopped an install in Chrome after three of them.

**Amended by issue #1687, opened again (1 Jan 2027):** decision 14 below is added: a worker whose own code did not come is not installed.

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

1. **Each build keeps its own files; the precache holds none of them** (it held the shell until #1541). The `offlineFiles` plugin in `frontend/vite.config.ts`
   (after Vite's own CSS and HTML steps) walks the bundle from each entry chunk through its static imports and their CSS: that
   set is the shell. Workbox's precache holds only what no build owns, the icons, `theme-init.js` and `update-cover.css`. `offline-files.json` lists the build: its `shell`, every other script and style of the staff
   screens as `required`, and as `optional` the fonts, the help pictures (with the first 8 hex digits of their content's SHA-256
   in the query, so a changed picture under the same name is fetched again) and the chunks of the areas a business's staff never
   open on their phone (the platform console, the member area, the style guide); its `build` id is the first 16 hex digits of
   the SHA-256 of the three lists and the page. Each worker carries its own build's list for its whole life (decision 11). The plugin also
   writes a `<meta name="bms-build">` mark into
   `index.html`. A chunk of such an area that a staff screen imports is `required` all the same, with everything it imports itself: until #1622 one shared
   file with its source in the console's folder was left out, so an update called itself whole and no staff screen could open before the network
   had brought that file. A worker's shell and files live in a cache of its own
   build, `bms-assets-<build>`: its `index.html` and `offline-files.json` (the page checked to be of that build) and every file the
   list names, copied from another build's cache when unchanged, else fetched (twice at most, and after 20 failed requests in a row
   one file now and then until the server is back, for some 30 seconds, ADR-088 decision 14), never the single-page fallback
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
   manifest's `start_url` `/staff?start=main` and every deep route): the build's own `index.html`,
   else the network within 6 seconds (ADR-146's read deadline), else its own plain page, "No internet" when that is known (ADR-088 decision 15), built in the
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
   unsaved and no save is without an answer, once until the screen opens (issue #1607, ADR-088 decision 11); never a reload offline. A rejection was tried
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
   path of ADR-067, ADR-116 and ADR-133 are unchanged. `scripts/check-help-precache.mjs` checks after every build that the
   precache holds nothing of `assets/` or `help/`, that `sw.js` imports the one script of decision 11 and registers no
   `NavigationRoute`, that packs and checksums are those of the files written, and that `offline-files.json` names only files of the build, every help picture and the articles' script, and as needed every script a needed one imports.

10. **An update comes in packs (added by #1541).** Measured on staging, 25 Dec: a new version took 75 seconds to save. It was 348 files, 4 at a
    time, a round trip each, and the first phone after a release finds none of them at Cloudflare's edge.
    - The build also writes the text of every needed file into `assets/offline-pack-<hash>.js`, JSON of text by path, a new one every 600,000
      characters: seven packs today, the first the shell alone. The name ends in `.js` because Cloudflare keeps that at its edge by itself and
      not `.json`; nothing runs a pack.
    - The worker first copies what another build's cache holds, then takes packs, three at a time, then fetches by itself, 12 at a time, what
      is still missing. A pack that is not there, is the page answered in its place, is cut off, or sends nothing for 10 seconds costs
      only the way it was before. Since #1687 the 10 seconds hold for every file being saved, and count from the last thing that came for any of them.
    - A pack is taken only when it costs at most 1.5 times the data of the files the phone misses from it, headers counted. A phone that
      has most files fetches the few others.
    - An install waits for the needed files only. The fonts, the pictures and the areas staff never open follow once the build is in charge
      and the page asks for them (`BMS_SAVE_THE_REST`), which it does when it has fetched nothing for some seconds, two at a time: they used to start the
      moment the worker took over, beside the first figures of the page just loaded (#1622).

    | An update in which every file changed (one build, 348 files) | Questions | Data, gzipped | Time |
    |---|---|---|---|
    | Before: file by file, 4 at a time | 348 | 1.41 MB and headers | 60 s with none at the edge, 12 s with all (measured from a computer on a good line) |
    | Only more at a time, 32 | 348 | the same | 8 to 10 s with none at the edge (scaled up from 64 files, measured in 1.8 s), 2.4 s with all (measured) |
    | Packs | 7 | 1.23 MB | 3 rounds and 1.23 MB: about 3 s with none at the edge at the same speed (calculated) |

    In the browser test on a 4G line made slow on purpose (100 ms, 8 Mbit/s) the new version was there 4.2 seconds after opening, where the same
    line took 16 to 17 seconds before (#1519).

    More at a time alone is most of the gain on a good line, and is what the fallback now does. The packs are chosen because they cost the
    phone 13% less data and no headers, ask the web server on its small computer 7 questions and not 348 for each address a business has,
    and need the fewest round trips where a round trip is long.
    **Not renaming unchanged files was weighed and left out.** Between two releases of 25 Dec that differ in five files of the source, 330 of 348
    names changed. With the names taken out of the comparison 249 files still differed, because the bundler gives the shared
    functions new short names whenever one is added. Those 249 are 1.23 MB gzipped, as much as the packs, so stable names would save nothing
    until those short names were stable too.
11. **One worker is one build.** `sw.js` imported `offline-build.js`, `offline-sw.js` and `push-sw.js` by fixed names. While a release switches, the
    old and the new web container both answer (ADR-083), so a phone could get the old `sw.js` with the new `offline-build.js`: a worker of the new
    build, which took over; the next check then found the new `sw.js` and installed a second worker of the same build, with a second notice. This
    is worked out from how a browser compares a worker's scripts and fits what was seen, a second worker 5 seconds after the switch; it was not
    caught in the act.
    Cloudflare is not the cause: it asks the server each time (`REVALIDATED`). Now `sw.js` imports one script of ours, `assets/offline-worker-<hash>.js`,
    which holds the code and the whole list of the build, and both containers serve every file under `/assets/`. The page is asked for up to six
    times, 1.5 seconds apart, while the server answers with another build's or a request is lost.
    The old container can also answer the check that follows a switch, and its `sw.js` looks like a release taken back. So a worker of a build
    the phone had before a newer one asks `/app-build.json`, a second apart, and installs only after six answers that name it. One that names another
    build ends it; a lost answer is asked for again, 15 questions in all. This makes a wrong return rare and not impossible: the proxy picks a
    container at random, so all six can come from the old one, about 1 time in 64 for a phone that asks while both run. It then goes back and, at
    its next check, forward again, whole each time. More questions would only make it rarer and a real return slower.
12. **A visit cut short goes on.** The worker in charge noted its own build as the newest each time the app opened, and so took the files of the update
    that was still installing for older ones and deleted them: every visit began from nothing. A build is now noted only when it installs,
    before its cache is made. An install also looks at its cache once more at the end, and saves again what a worker from before this change took.
13. **Checked by content.** The worker knows the start of the SHA-256 of every needed file and keeps none that differs, from a pack, from the
    network or from another build's cache; a wrong file the page itself was given is not kept either. Fonts, pictures and the areas staff never open
    have no checksum.
    **On a full phone** only an update that is installing makes room; the worker in charge takes nothing away for its pictures. The update asks
    the worker in charge, and one that is installed and waits, which build they are, and gives up every other build's files. It goes by their own
    answer and by no note in a cache: a full phone refuses notes too, so a note can name the build before. When one of them does not answer, a
    worker from before #1541 for example, nothing is deleted and the install fails. With still no room it stops asking for more.

14. **A worker is whole or it is not installed (added by #1687).** `sw.js` imports the worker's code from a second file (decision 11). When that file does not
    come, the script must fail, for then a browser throws the new worker away and the one in charge stays. Workbox's usual output did not fail: it keeps its own code in a
    file `workbox-<hash>.js` and loads everything in a promise, so the import failed after the script had already ended well. The browser installed a worker that
    listens to nothing.
    - **On an update** it waited for good and kept the new version away (ADR-088 decision 14).
    - **On a first visit** it was worse: it took charge at once, answered nothing and saved nothing, so the app did not open with the data off, and `sw.js` was the same at each later
      opening, so nothing mended it before the next release. Seen in Chromium with that file lost once: 90 seconds later More still said "Ready for offline: no". Whether a phone in use had it is not known.
    - **Now workbox's code stands in `sw.js`** (`inlineWorkboxRuntime`), and the import runs while the script does. A lost file makes the script fail, and the next ask
      begins anew. `sw.js` grows from about 1 KB to 5 KB compressed; one file less is asked for.
    - **A phone that holds an empty worker now** gets a whole one with the release that brings this, since its `sw.js` is another.
    - `src/offline/worker-file.test.ts` generates `sw.js` with our own settings and runs it with that file missing. `update-cover.sw.test.ts` and
      `offline-cold-start.sw.test.ts` do the same in a browser, for an update and for a first visit.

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
beside the generated code, which a workbox upgrade must keep working with.

**Since #1541, better:** the first phone after a release asks 7 questions and not 348; the second notice for one build is gone; six short visits add up.
On a full phone an update may drop the build before the one in charge; a page still open on it then takes its screens from the server.
**Worse:** a release that was really taken back reaches a phone five seconds later, and a phone that asks in the seconds in which both
containers answer gets it only at its next check. A cut-off visit loses the packs on their way, up to three. Each web image is 4.2 MB larger; on
the host a pack is kept one day and not 14 (`keep-assets`). A proxy that rewrote scripts on the way would keep every update out, since no
checksum would match: turn on no such setting at Cloudflare for `/assets/`.

**Watch for:** a phone that refuses persistent storage and evicts often (the worker's own page then shows, and the app comes
back with the next online start); a browser without `indexedDB.databases()` (the worker's page then says nothing is saved
rather than risk creating the database); a build whose entry imports most of the app at once, which would grow the shell
back towards the old precache; a new top-level static path the app's pages need offline that is not under `/assets/`, `/help/`
or the shell (it must be added to the list or, when no build owns it, to the precache).

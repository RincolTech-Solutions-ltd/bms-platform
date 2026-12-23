# ADR-088: Old app versions update by themselves

## Status

Proposed (issue #576, owner request 25 Oct 2026). Amends ADR-009 (one PWA with one service worker): how a running app learns of
and loads a new build. Builds on the stale-app reload of #491 and #543 (`frontend/src/app/stale-app.tsx`: one reload a minute,
none offline, wait up to 45 s for the new worker, never unregister it) and on ADR-083 (the app says it is updating during a
deploy), ADR-067 (the offline sales outbox in IndexedDB) and ADR-050 (push notices through the service worker). Renumbered at
merge if needed.

**Amended by issue #1031 (5 Dec 2026, HATS owner Hatibu):** decision 2's "at once when safe, otherwise at the next move between
screens" still reloaded the app while a person tapped from one screen to the next, which read as the app restarting under his
hands, made worse by about ten deploys to the shop's live system in one day. Decision 2 below is rewritten to apply the update
only at one of three safe moments and never at a screen change; decisions 1 and 3 are unchanged. FR-RET-103
(`docs/sdd/03-functional-requirements.md`) is the requirement this amendment satisfies. Issue #1031's other ask, that an old
build's own screen files stay servable for a while after a deploy, was already met by ADR-078 and issue #525 (the `keep-assets`
step of `deploy/deploy.sh`, `BMS_KEEP_ASSETS_DAYS` defaulting to 14 days, proven by `deploy/tests/keep-assets-test.sh`); nothing
in `deploy/` changed for this amendment.

**Amended by issue #1425 (23 Dec 2026, the product owner):** decision 5 below is added. Decision 1 learned of a new build only
through the service worker, so a browser with none for the app (Chrome on an iPhone, ADR-150) was never told: a tab loaded one
evening still ran the old app the next morning and said nothing. Decisions 2, 3 and 4 are unchanged.

**Amended again by issue #1425:** decision 6 below is added, for a browser with a service worker. The worker answers every open from
the build saved on the phone, so a person who opened a link to a new screen after a release saw the old app first.

## Context

The owner asked that "someone on an old version always gets forced to refresh and get new updates". Phones stayed on old builds
for hours: `registerSW({ immediate: true })` asked for a new service worker only when the page loaded, and Android Chrome keeps
the app's tab alive in the background for days. The pilot tenant's phone still showed the Item code box an hour after #568 was
live. With `skipWaiting` and `clientsClaim` a new worker does take over once found, but the page keeps running the old
JavaScript until it is loaded again, and the plugin's own answer to a new worker (`autoUpdate` without `onNeedReload`) is an
immediate `location.reload()`, which could land in the middle of a sale. The stale-app reload of #543 runs only when a screen
file is already gone.

A build id is the sha tag the API reports on `/version` (`sha-abc1234`). Sha tags have no order, so "older than" needs the
commit time as well.

## Decision

1. **Find out.** Every response of the API carries `Bms-Build: <sha tag>`, the value of `/version`, set by
   `core.operations.ClientBuildFilter` before anything else runs, so an error answer carries it too. The web image is built with
   the same sha tag (`VITE_BMS_BUILD`) and its commit time, UTC `YYYYMMDDHHMMSS` (`VITE_BMS_BUILT`), both build arguments the
   deploy workflow already passes to every image. An answer naming another build makes the app call `registration.update()`;
   so do the tab becoming visible, the network coming back and a timer every 15 minutes, at most once a minute and never
   offline. A development build has no build id and compares nothing.
2. **Wait for a safe moment (rewritten by #1031).** `registerSW` gets `onNeedReload`, so the plugin no longer reloads by itself.
   Once the new worker has taken over, a quiet notice says so ("A new version is ready. It starts when you are not busy.", the
   shared `Toast`'s info tone, never a coloured dialog, docs/ui-rules.md rule 32) with an Update now button, and stays up until
   the update applies. The update applies only
   at one of three safe moments, never merely because the worker took over and never at a move between screens any more (that
   was decision 2's old second bullet, and is exactly what #1031 asked to stop):
   - the tab is hidden, or is shown again after being hidden (`visibilitychange`, either transition counts);
   - 3 minutes pass with no touch, key or scroll (`IDLE_MS`, reset by `touchstart`, `keydown`, `scroll`, `pointerdown` and
     `mousedown` on `document`, `{ passive: true, capture: true }`), so a screen left open and unattended still updates;
   - the person taps Update now on the notice.
   Every one of the three is gated by the same check as before: no screen holds unsaved work, no write (a POST, PUT, PATCH or
   DELETE through the API client, counted around the whole call so a call that throws still ends) is on its way, and no
   focused field actually carries typed text (a field that merely has the focus with nothing typed into it, see the next
   paragraph, blocks nothing). Unsaved work is the small registry of before (`frontend/src/app/unsaved-work.ts`); money forms and the
   SMS wording editor register through it as before. A dark neutral toast, "Updating the app…", still shows for about a second
   right before the reload, once a safe moment has passed the check; if a save starts or someone begins typing while that second
   runs, the toast goes, the notice stays, and the reload waits for the next safe moment (nothing retries it mid-second any
   more, since a screen change can no longer be that retry). The toast shows only when the reload could be claimed (a peek at
   the one-a-minute rule), so a reload that cannot happen never flashes it. A reload held back by that rule never retries
   itself blindly once the minute is up (review of #1031: that was a fourth, unlisted safe moment too, applying the instant
   the minute happened to end, whatever the person was doing right then, exactly #1031's complaint moved one place over);
   it only unblocks whichever of the three safe moments comes next, which finds the minute over by itself (a phone clock set
   back, so the minute from its own view never ends, keeps re-arming the idle clock quietly rather than looping). Where
   reloads cannot be counted it is never tried, and a storage that takes the peek but not the claim (it forgets, or is
   full) shows the toast once and is then treated as one that cannot count. A write that never ends (a hung request on a weak
   network) stops holding every future safe moment back after two minutes, but never becomes a safe moment of its own: it
   would be a fourth, unlisted one, reloading mid-tap exactly as #1031 complained of, so it only clears the way for whichever
   of the three comes next (the idle clock keeps running on its own throughout). "Nobody is typing" itself checks whether the
   focused field actually carries text, not merely whether something has the focus: a barcode scanner's search box kept the
   focus after a scan with nothing typed into it, so it never blocks the hidden/shown moment or Update now (review of #1031,
   first found as a must-fix: the field-keeps-focus case, then found again as a must-fix the other way: ignoring the field's
   focus outright, rather than reading what is in it, would have lost text typed into a form that never registered with
   useUnsavedWork, its only other guard). A field with real typed text in it blocks every moment exactly the same as unsaved
   work does, idle, hidden, shown again or Update now alike. An idle moment, a hidden or shown tab, or an Update now tap,
   found unsafe or otherwise unable to go ahead (offline, a reload already claimed), re-arms the same clock rather than going
   quiet until the next touch, including when a save or typing starts during the toast's own second and calls the reload
   off (the same `safe` check runs again then, so typed text started during that second holds it back exactly as unsaved
   work does); it gives a short word rather than nothing: "Finish what you are doing first." only while something is
   genuinely unsafe (unsaved, typed, or on its way), "It will start in a moment." for every other reason, so the
   wording is never wrong about why. The notice falls back over an already-showing preload-error notice (next bullet) so
   a worker taking over while a screen could not open is never left unannounced.
3. **Force it for breaking changes.** The API reads `BMS_MIN_CLIENT_BUILD`, empty by default, the commit time (UTC
   `YYYYMMDDHHMMSS`) of the oldest web build it serves; any other value stops the API at start. The app sends
   `Bms-Client-Build: <sha tag>; built=<commit time>` on every request. A request under `/api/` whose build time is before the
   minimum is answered 426 `app_too_old` before tenant resolution and sign-in. A request with no build time (curl, a payment
   callback, an app from before this change) is never refused. The API image carries its own commit time (`BMS_GIT_TIME`);
   a minimum later than it is ignored with a warning at start, so a rollback to an older release with the setting left in
   `.env` does not refuse every app the web container now serves. On a 426 the app covers everything with a full screen, "A new
   version of the app is ready. Updating…", so nothing more is typed or sent, and loads the new app as #543's "Load the page
   again" does: it waits up to 45 s for the new worker, then reloads. Offline it shows "You are offline. The app will update
   when you are back online." and updates when the network returns; if it already reloaded within the minute it offers the
   button instead of reloading again.
4. **#543's guards hold, and now cover unsaved work too (#1031).** Every automatic reload claims the one reload a minute
   (`claimReload`), none runs offline, and nothing unregisters the service worker or deletes stored data: push notices keep
   working and the offline sales outbox in IndexedDB survives the reload. A sale the outbox sends and the API answers 426 waits
   for the new app and does not count towards giving up (the server never looked at it). #543's own emergency reload (a screen
   file a deploy already replaced, `vite:preloadError` in `main.tsx` and the router's `RouteError`) no longer reloads by itself
   while something is unsaved: it shows the plain "This screen could not open." notice with its own Load the page again button
   instead, through the one `AutoUpdateLayer` that draws every covering state, so there is one place in the app for all of them.
   The button still claims the one-a-minute rule, and says so rather than doing nothing when a reload just ran and the claim is
   refused. With nothing unsaved it reloads at once, as before. `RouteError`'s own offline message and its "back online, update
   by itself" listener are gated the same way: with something unsaved the screen draws nothing (the notice already covers it),
   so the network returning must not reload it behind the person's back either, the same rule the render path already gets
   right. The drafts kept for forms
   (`usePersistedDraft`, #1013, ADR-137) already come back on any of these reloads; this amendment changes only when the reload
   happens, never the kept draft itself.
5. **A browser with no service worker (added by #1425).** Where there is none, or none ever registered, a plain page load is enough to
   get the new version, so nothing has to take over (`frontend/src/app/without-worker.ts`):
   - The checks of decision 1 (an API answer naming another build, the tab shown again, back online, every 15 minutes) ask the
     web server for `/app-build.json`, a file of about 30 bytes naming the build it serves (the id of `offline-files.json`), never
     cached and never precached. The API's `Bms-Build` is only the hint to ask: in the middle of a release the API can be new while the
     web server still sends the old page. So the page itself is asked for too, and only when it carries the new build's mark is
     anything said. The first request of a phone that just woke is tried once more.
   - Then the notice, Update now and the three safe moments of decision 2 follow, with all their guards. A new version found within 12
     seconds of coming back, with nothing touched since, applies as part of coming back.
   - The reload needs the network here. The server is asked again **before** the toast, 5 seconds at most, and a sale or entry
     queued or being sent holds it. Any touch, key or scroll since the safe moment began, while the server is asked or while the
     toast shows, calls the reload off until the next safe moment.
   - Update now always says what came of it: it starts in a moment, finish what you are doing, something is still being
     sent, or the new version did not load.
   - One reload by itself for each build in a tab, kept in its session storage. A cache or a second web server may answer the screen's
     address with the old page although `/index.html` is new; the page would then come back old and reload at every safe
     moment. After that one try only the notice stays, and Update now tries again.
   - Held in every browser, since the same moments apply there: the pages of a one-time link (a new password, an invitation, the
     operator's set-up), whose token is out of the address; every step after the password of a sign-in and of turning on
     two-step sign-in, whose code step, secret and recovery codes are on that page only; and an upload or feedback on its way,
     which is sent outside the API client and was not counted as a write before.
6. **Opening the app after a release shows the new version the first time (added by #1425).** `frontend/src/app/open-newest.ts`,
   started beside the app and never before it:
   - **Finding out.** The page asks the web server for `/app-build.json` (decision 5) and waits 0.7 seconds at most. The app renders
     meanwhile as always, so an ordinary open does not wait for it. An answer slower than that means a link on which a
     screen's files cannot come in time: nothing more is fetched, and the update comes at decision 2's moments.
   - **Only when nothing can be lost.** No touch, key, wheel or input since the open, no write sent, the check of decision 2, and
     nothing in the stores: a cart or money form of this tab or one sent with no answer known, an unfinished member or loan form, a
     stock count in progress, any outbox item of anybody's that is not sent or discarded. A store that cannot be read counts as
     work. All of it is asked again right before the reload.
   - **Nobody waits.** The saved version opens at once and stays in use while the new one is fetched behind it. A touch at any time
     before the reload keeps it. A loading screen over the page during the fetch was built first and dropped: on a slow phone it
     made a shop counter wait 3 seconds for a version that then did not come.
   - **The opened screen is on the phone whole before anything opens.** The worker in charge fetches the new `index.html`, checks its
     build mark, and saves every file the opened screen needs in a cache apart (`bms-next-<build>`). Which files those are comes from
     `screen-files.json`, written by the build from `router.tsx` and the bundle; CI opens every screen of the real build and
     compares. An address it does not name is never called ready. The main address waits for the person's own first screen. Only when
     all of it is there within 3 seconds of the start does the page reload, under the app's own loading screen. Past that no
     further file is asked for, and what came stays for the next open.
   - **What the worker answers after that.** That address, and any other whose files are all there, opens the new build while there is
     a network, so a refresh stays on it. Everything else, and every open offline, is the worker's own complete build until the
     new build's worker has saved all of its files (ADR-150 decision 2). That one then clears what was kept apart. A page that
     already runs its build gets no notice and no second reload.
   - **The way back.** A screen of the new build not opened yet may be missing if the network goes away meanwhile. Load the page
     again then works offline too: when the worker holds another build than the page, it is told to open that one.
   - **One reload, counted** in the tab's session storage, never twice for one build, beside the one reload a minute of decision 4.
     Where the storage is refused, full or does not outlive a reload, there is no reload on opening at all.
   - **Address and sign-in.** The reload opens the address the person opened, its parameters and its part after the # included. It
     waits for a refresh of the session that is on its way, because leaving in the middle of one would lose the new cookie and
     end the session (ADR-014).
   - **Coming back** after 30 minutes or more in the background is an open too, at the address on screen, unless a field the
     person typed into still holds text.
7. **Old code may run after new code on one phone (#1425).** With decision 6 a page of the new build can be followed by one of the saved,
   older build, and before it by two tabs side by side. So a release that changes what is kept on the phone (IndexedDB
   `bms-offline`, its version and its stores, the outbox items, the kept forms and counts) must leave it readable and writable by the
   release before it. IndexedDB refuses to open a database at a lower version than it has, so a raised version would lock the older
   build out of the unsent sales: first release code that opens the database at whatever version it finds, raise the version one
   release later.

## Consequences

**Better:**

- A link to a new screen opens that screen the first time after a release (#1425).
- An iPhone Chrome tab left open overnight gets the new version when the person comes back to it (#1425).

- A phone left open on an old build updates within minutes of a deploy, by itself, without losing a cart or a typed form.
- A release that changes the API in a way old screens cannot handle can make every old app update before it sends anything.
- The plugin's immediate reload, which could interrupt a sale, is gone.
- The app never restarts under a person's hands any more (#1031): a move between screens can never become a reload, so tapping
  through the shop's screens feels the same during a deploy as any other day; the update happens when the person leaves, comes
  back, or has stepped away for 3 minutes, or when they ask for it.
- One quiet, persistent notice, built once in `AutoUpdateLayer`, covers both "a new version is ready" and "this screen could not
  open": no second overlay system for the app to maintain.

**Worse:**

- A screen whose form is not registered relies on the typing and write checks alone; a form with typed changes and no focus can
  be reloaded away. Forms register as they are touched.
- Two headers on every request and answer, and one more setting for operations to understand.
- An update can now wait considerably longer than before (up to 3 minutes of real idle time, or until the person next leaves or
  returns to the tab) if nobody taps Update now; a release that must land everywhere at once still forces itself through
  decision 3's 426, unaffected by this amendment.

- Every open makes one more very small request (#1425). On a link too slow for the opened screen's files the first open after a release
  still shows the old version, and so it does for a person who starts tapping at once. On a good link the old screen may
  be seen for a moment before the new one takes its place.

**Watch for:**

- The first release that carries decision 6 still opens old once: the worker and the page on the phone are from before it (#1425).
- `open-newest.ts` reads the forms' stores by the start of their keys, so as not to load the shop's and the lender's screens at the
  start. A new form that keeps work on the phone under another name must be added there; `open-newest.dom.test.tsx` fills today's stores
  with their own code, so a renamed key fails.
- `screen-routes.ts` reads `router.tsx` as text; `screen-routes.test.ts` fails when an address of the router is not found by it.

- `BMS_MIN_CLIENT_BUILD` set before the new web build is live: every app would be told to update into the same old build. The
  one-reload-a-minute rule stops a loop, but set it only once the release's web container serves (`docs/runbooks/deploy.md`).
- A field with real typed text in it blocks all three safe moments alike, not just the idle one, until the text is saved,
  cleared, or the field loses focus; only then does the next of the three apply it (there is no longer a
  move-between-screens fallback to catch it sooner). This is by design (the text must not be lost), not a gap: a field kept
  focused with nothing typed into it never blocks anything, since `typing()` reads the field's own content, not merely
  whether it holds the focus.
- The idle clock is armed only once a new worker is ready, and only reset by `touchstart`, `keydown`, `scroll`, `pointerdown`
  and `mousedown` on `document`; an input the app gains later that counts as activity through none of these would need adding
  to that list.
- `notify`'s fallback over an already-showing preload-error notice (decision 4) can trade one gap for another: with the
  preload-error notice replaced, unsaved work still registered and the claim already taken, the person is left with no
  reload button at all until a safe moment lets Update now through. Judged acceptable rather than building a combined
  notice (rule 32 allows at most one button) or a queue, since it is rarer than the notice being silently lost for good,
  which is what the fallback fixes.
- A `vite:preloadError` from a background prefetch (a hover's `preloadRoute`, not the active navigation) shows the same
  "This screen could not open." as a real stale screen, even though nothing the person is looking at actually failed, and
  if the notice was already showing it replaces that too, not coming back on its own since `workerChanged` only calls
  `notify` once (review of #1031, reconsidered and still left this way): making `reportPreloadError` skip an already-shown
  notice would fix that rare case at the cost of the common one, a genuine preload failure landing while the notice is up,
  which would then say nothing about the broken screen at all. Rare given the 14-day asset retention (#525); telling a
  stray prefetch apart from the active navigation would need the caller to say which this import was for, which nothing
  here currently does.
- `startAutoUpdate`'s document listeners and `setInterval` are not torn down; a test importing the module again under
  `vi.resetModules()` leaves the old instance's listeners in place, inert in practice (the old `updater` stays at
  `applying = true` once a test moves on), but relying on that rather than a teardown is fragile under a future refactor.
- An open question, raised by review and not yet confirmed either way: `main.tsx`'s `vite:preloadError` handler reads
  `hasUnsavedWork()` while the failing screen is (most likely) still mounted, but `RouteError` reads it again once the
  router has already swapped the route tree for the error boundary; if a screen's `useUnsavedWork` cleanup runs before
  `RouteError`'s own render in that swap, the two could read different answers for the same failure. Worth an
  integration test driving an actual lazy-import failure from a dirty screen if this becomes a reported problem; not
  reproduced or fixed here.
- `main.tsx`'s `vite:preloadError` handler checks only `hasUnsavedWork()`, not whether a focused field carries typed
  text: a form with neither registered is the one case the auto-update path itself already admits is not covered
  (two bullets up), and the same gap exists here. Narrower still than that case, since a navigation or prefetch
  failure usually follows a tap that already moved focus away from whatever was typed. Left as is rather than
  exporting `isTyping` into `main.tsx` for a case this narrow; revisit if it is ever reported as a real loss.

## Related ADRs

- ADR-009, amended here: the one service worker now updates a running app.
- ADR-050: why the service worker is never unregistered.
- ADR-067: the offline outbox that survives the reload.
- ADR-083: the deploy gap the app already explains; the 426 is the deliberate counterpart.
- ADR-078 (issue #525): why an old build's own screen files stay servable after a deploy, which #1031 also asked for and found
  already satisfied (`deploy/tests/keep-assets-test.sh`).
- ADR-137 (issue #1013): the kept drafts that come back after any of the reloads of decision 4.

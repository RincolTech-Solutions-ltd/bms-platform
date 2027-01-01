# ADR-088: Old app versions update by themselves

## Status

Proposed (issue #576, owner request 25 Oct 2026). Amends ADR-009 (one PWA with one service worker): how a running app learns of
and loads a new build. Builds on the stale-app reload of #491 and #543 (`frontend/src/app/stale-app.tsx`: one reload a minute,
none offline, wait up to 45 s for the new worker, never unregister it) and on ADR-083 (the app says it is updating during a
deploy), ADR-067 (the offline sales outbox in IndexedDB) and ADR-050 (push notices through the service worker). Renumbered at
merge if needed.

**Amended by issue #1031 (5 Dec 2026, pilot shop owner):** decision 2's "at once when safe, otherwise at the next move between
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

**Amended by issue #1519 (25 Dec 2026, the product owner):** decision 7 below is added. With a service worker, a version that arrived just
after the app was opened or come back to only showed the notice, so a person who opens the app several times a day saw the old version
first almost every time. Opening and coming back now stay a safe moment until the first touch. The toast of decision 2 is the cover
of decision 7. Decision 2's rule that nothing reloads under a person's hands (#1031) is unchanged.

**Amended by issue #1541 (25 Dec 2026):** decision 8 below is added: no notice for the build already on the page.

**Amended by issue #1594 (26 Dec 2026, the product owner):** decision 9 below is added: one update screen with a real progress bar in place
of one line of text on an empty screen. It replaces the words of decision 3's full screen, and changes two things about when a page that
is getting the new app loads again (decision 9, "What changed in the wait").

**Amended by issue #1622 (28 Dec 2026, the product owner):** decision 10 below is added: the cover says what goes on until a screen is there, after
the reload and in a browser with no service worker too. It replaces decision 7's "after two seconds at most" for a page with nothing on it yet.

**Amended by issue #1670 (29 Dec 2026, the product owner):** decision 11 below is added: a screen file that does not arrive is asked for again, and "a new
version" is said only when there is one. It replaces decision 4's rule that a failed import is by itself the sign of a new version, and the
`vite:preloadError` listener of decisions 4 and 9 is gone.

**Amended by issue #1672 (29 Dec 2026, the product owner):** decisions 12 and 13 below are added: the server's log hears of a screen file that did not
arrive, and the update screen and its cover show the business's own icon.

**Amended by issue #1709 (29 Dec 2026):** decision 14 no longer claims to explain the failed run, says that text typed in any form holds a page load back, and
names the one case where such text is lost.

**Amended by issue #1705 (29 Dec 2026):** decision 14 says what a saving does when the server only gives errors: it waits, asks now and then, and ends after about 30 seconds.

**Amended by issue #1687 (29 Dec 2026):** decision 14 below is added: an update goes on after failed answers and after a line that went dead.

**Amended by issue #1677 (29 Dec 2026):** decision 11 says what stands before Try again loads a page with something unsaved, what is said when this browser does
not read a page, that a tap asks the server before the phone's word that it is offline is believed, and that the tunnel's own errors count as a server in trouble.

**Amended by issues #1695 and #1696 (29 Dec 2026):** the words about unsaved work stand before every button of a screen that did not open, and a tap that gets
a new version asks the server too before it believes that the phone is offline (decision 11).

**Amended by issue #1715 (29 Dec 2026):** the too-old screen, which comes up by itself, asks the server too (decisions 3 and 11).

**Amended by issue #1747 (30 Dec 2026):** decision 15 below is added: a file or a page that does not come although the internet works, by a blocker or a stuck worker; and decision 16: a new worker in the place of one that answers nothing.

**Amended by issue #1717 (29 Dec 2026):** when Try again brings nothing more for a minute, the update screen says to close the app fully and open it again (decision 14). Since issue #1734 (ADR-251) a full close loses no draft and no key, and the screen asks every open tab.

**Amended by issue #1734 (30 Dec 2026):** the ordinary update waits for a tap on Update now while a save without an answer has a mark that no storage took, and that tap is told first; a mark that is stored holds nothing up (ADR-251 decision 12).

**Amended by issue #1607 (29 Dec 2026):** the screen that is not saved on the phone loads the page by itself once, until it opens (decision 11).

**Amended by issue #1687, opened again (1 Jan 2027):** decision 14 explains the failed run: the browser had installed an empty worker. ADR-150 decision 14 has the repair.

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
   version of the app is ready. Updating…" (the update screen of decision 9 since #1594), so nothing more is typed or sent, and loads the new app as #543's "Load the page
   again" does: it waits for the new worker (45 s, longer while files are being saved, decision 9), then reloads. While it waits it asks a waiting worker to take over
   (`BMS_TAKE_OVER`) at once, and an installing one as soon as it is installed (#1578); a new worker still not in charge at
   the end of the wait gets the button rather than a reload into the same old app, which the server would refuse again. Offline it says so and updates when the network returns, and it asks the server
   before it believes a phone that says it is offline (#1715, decision 11); if it already reloaded within the minute it offers the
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
   - A registration with no worker left in it (its first install failed) counts as none (#1433): the
     server is asked as above. The browser drops such a registration, so the worker is registered again, at most once an hour in a
     tab: a phone with no room for the app would fail each time. A worker removed while it is in charge of the open tab still
     counts until the tab closes; the app never removes its own.
6. **Load the page again works offline when another build is saved whole (added by #1433).** An old page kept open over later
   updates can ask for a screen file that is gone, while the worker in charge holds a complete newer build. Offline, the button
   then reloads and the worker answers with its own build (`otherBuildSaved` in `frontend/src/offline/readiness.ts`). It is a tap of the
   person's, never by itself, and the kept drafts come back. When the phone holds no other build whole, nothing reloads and the
   notice says the phone is offline.

7. **Opened or come back to, it changes by itself (added by #1519).** The phone opens at once on the version saved on it, as before, and
   asks for a new one two seconds later. When the new worker has taken over, and the app was opened or come back to at most 90 seconds ago
   and nobody has touched it since, the new version applies at once, without the notice.
   - **Nothing touched** means no touch, key, scroll, wheel, click, input, change or Back since then. A click or an input that comes alone
     counts: a screen reader, a switch control, a scanner or an autofill sends only that. The first of them ends the moment, also while
     the cover shows; the version then applies at the next hide or return, with no tap. Every guard of decision 2 holds as well.
   - **Why 90 seconds** (`ARRIVE_MS`). The worker first saves every file of the new build, about 1.7 MB in 370 files when all of them
     changed. Measured from the opening: 16 to 17 seconds on 4G (100 ms, 8 Mbit/s) and 46 seconds on 3G (300 ms, 1.6 Mbit/s). On a weaker link it
     applies at the next return. Nobody waits for the download: the figures of the saved version are on screen meanwhile.
   - **Something short on its way**, such as a waiting sale being sent as the app opens or the session being renewed, holds it; it is
     tried again each second while the moment lasts and nobody touches.
   - **A hidden page** takes it at once, also when the worker takes over while the page is hidden. The wait before that reload is 0.2 s and
     not 0.6 s, since an iPhone puts a hidden app to sleep within seconds. A reload it slept through is asked for once more at the
     return, at once and outside the minute, once per page; with anything unsaved the cover goes instead.
   - **The cover never stays.** Over the old page it stands for 5 seconds at most (`COVER_MAX_MS`), counted only while somebody can see
     it. Then it goes, a reload still on its way is stopped with it, and the notice says the version waits. This holds on every path.
   - **Work on the page** (`page-work.ts`). Once anything was typed, chosen or attached on a page and was neither saved nor left, no moment
     loads the app again by itself, opening, return, leaving and the three quiet minutes alike: only the notice shows, and Update now
     stays the person's choice. This covers every form that registers nothing with `useUnsavedWork`. Left is another address. A save
     that went through releases what is gone from the page or empty again. A registered form with nothing unsaved any more releases its
     page, so an empty Sell screen updates as before. Searching, and choosing a view on a page with no form, are no work.
     **Amended 29 December 2026 (#1651): each piece of work holds its own claim.** The end of the last registered piece used to
     release everything typed on the page, so closing a one-time link let go of an email half typed for somebody else. Now a
     registered piece that is saved, cancelled or taken off the page releases its own fields only, once, and the page is free when no
     claim is left. A field belongs to the piece whose own values change with it (`typed`, the second value of `useUnsavedWork`),
     and so does the rest of its form; a piece that gives none, such as a link shown once, has no fields. A save sent from one form
     releases nothing of another form, also when the form that sent it is gone before the answer and when it was sent with Enter
     (#1665). The form is noted when the save is sent, so a tap elsewhere before the answer changes nothing, and a search sent
     with Enter is no save (#1675). That holds for one request: a second one, started when the first went through, counts as sent from
     the form pressed last by then. A search form's own button still counts as the button of a form. A save sent by a button that stands in no form cannot be told apart, so it releases what is
     empty again anywhere on the page. In doubt a field keeps its hold until the address changes: the update waits, nothing is lost.
   - **A return no event tells of.** A page restored by the Back button (`pageshow`) counts as come back to. A page whose own clock stood
     still for a minute or more while it was in sight does not: it may have been behind the phone's camera or photo picker with a form
     open. It asks for a new version, and one that is ready waits for the next moment.
   - **Checks.** Coming back asks again unless it asked in the last ten seconds, not in the last minute. A check that got no answer is made
     once more after three seconds and does not use up the minute.
   - **Never asked while the page leaves.** WebKit, the browser of every iPhone, never answers `registration.update()` when a page asks it as
     it goes, and then answers no later one either, also in a new tab: no new version would come any more. Measured in WebKit on CI with a
     bare worker, 10 rounds each: asked as the page hides, all 10 hung; no question open, one answered late or one never answered before
     the reload, all 30 were fine. So from `pagehide` until `pageshow` the app asks nothing, whoever loads the page again: the app
     itself, Refresh, or Load the page again.
   - **A worker nobody announced.** Two causes were found. Chrome leaves a new worker waiting, for minutes, when the old one was busy at
     the moment it was installed, as it often is while the app opens; the page now asks it again to take over (`BMS_TAKE_OVER`), and so
     does "Load the page again" on the too-old screen (#1578). And
     workbox-window stops listening after one worker it did not ask for, so a version after a failed install was never told; the page
     now also compares its build with the one the worker
     says were on this phone before it (`replacedByWorker`), all of them, since a page may sleep through more than one release.
   - **The change itself** is one cover in the app's own colours with its icon and "Updating the app". The old page ends on it, the new
     page starts under it from its first paint (`public/theme-init.js`), and it goes when the screen has its figures, or two seconds after
     a screen is there without them (decision 10), at the same address and the same place on the page. An ordinary opening never shows it.
   - **A release taken back** is a new version like any other and comes the same way.
   - Opening straight on the new version (the parked #1431) was not taken up: it made the first figures wait on the network.

8. **Only another build is a new version (added by #1541).** When a new worker has taken over, the page asks it which build it is
   (`BMS_WHICH_BUILD`). Of the page's own build it says nothing and loads nothing, and a notice already showing goes. A worker that does not say
   within 1.5 seconds, one from before this change, is a new version as before. Why a second worker of one build came at all, and why an
   update now arrives in seconds, is in ADR-150 decisions 10 to 12. The 90 seconds of decision 7 stay, for a phone that has to fetch file by file.

9. **One update screen, with a share that is counted and never guessed (added by #1594).** Wherever a page stands still for a new version it
   shows the same screen (`UpdatingScreen`, `frontend/src/app/updating-screen.tsx`): the cover of decision 7 with a bar under it. That is a
   screen's own file that is gone after a deploy (`screenFileGone` for `vite:preloadError`, the way most people meet it, and `RouteError`), one
   that never came (`ScreenNotSaved`), the too-old screen of decision 3, and Load the page again on the notice of decision 4, which showed
   nothing after the tap. The `vite:preloadError` event is no longer prevented: prevented, the import gave nothing and the router showed "This
   screen could not open." over a download nobody was told of.
   - **The share** is the files of the new build saved on the phone out of the files it needs. The page reads it each second from the
     cache the new worker fills, `bms-assets-<build>`, whose first entry is the list of needed files (ADR-150). The worker sends nothing and did not
     change, so this also works with the worker of a release from before this change, as when a release is taken back.
   - **Which build:** the page asks the new worker (`BMS_WHICH_BUILD`), so a half saved build of an earlier visit is never counted. A worker
     that does not say is taken to be of the newest build noted on the phone.
   - **Files, not bytes.** A file copied from an older build and one kept from a try cut short are in the new cache like any other, so both count.
     Files arrive in packs, so the share moves in steps. Worked out on the build of 25 Dec (340 files), after each of its seven packs:
     1, 23, 39, 61, 76, 95 and 100% of the files against 14, 30, 47, 63, 79, 95 and 100% of the bytes. The two tell the same story, except that files
     say less at the start, and bytes would need a change to the worker, which decides whether a phone can update at all.
   - **Honest at the ends.** Rounded down, 99% at most until every file and the page are there, then "Opening the new version". It never goes
     back: should less be saved than was said (an even newer build, also one that begins once everything was saved, or a cleared storage), there is no number until it is past that. With
     nothing saved yet, no new worker, or a storage that cannot be read, the bar moves without a number.
   - **Words for each trouble.** Ten seconds with nothing new saved: "This part is taking a while. Keep the app open, it goes on from here."
     (until #1747 it said "Slow internet", which nobody had measured). The browser says there
     is no network: "No internet. The update goes on when the internet is back." It could not finish: "The app could not finish updating" and one
     button, Try again, which goes on with what is saved. When the phone is full it says that instead of "Check your internet", and only when it is
     known: after a failure, with no worker saving, the page tries to keep 1 MB for a moment and the browser refuses it as over its quota. Should the app be closed in that moment, the next start takes the 1 MB away. A page still there 15 seconds after it was asked to load again counts as that.
   - **Looking never holds the update.** Only the screen looks, with a limit on each look; a look that fails says nothing. `loadFreshApp` waits for no look.
   - **What changed in the wait,** each because the words above would not be true without it. (a) The 45 s limit starts over as long as the
     screen saw more files saved during it: a reload at that moment cut off a download that was getting there. While the new worker is still
     saving it also goes on with nothing new to see, since files land only when a whole pack has come: 3 minutes with no new file and 9 minutes in all
     at most, enough for three packs together at about 23 kbps and for the whole app at about 18 kbps. The wait has these limits whatever
     the worker does; since #1687 a file that never answers has one of its own (decision 14). Then the too-old screen offers Try again and the others load the page again, as before; what is saved stays. (b) With the browser offline and the new worker not in charge, nothing reloads at the end of the wait; the page says it is offline and
     goes on when the network is back, on the too-old screen without a second claim of the one reload a minute. (c) The too-old screen also
     looks each ten seconds whether it is still offline (since #1715 it asks the server), since a server that did not answer for a while brings no online event. (d) The too-old
     screen never loads the page again while a new worker was found and is not in charge, also when its install failed: the wait can now be
     longer than the minute between two reloads, so the old app, refused again, would have started over by itself. It offers Try again. When a
     worker takes over did not change. (e) For the same reason the minute between two reloads starts over at the reload itself, whoever asked for
     it. A page that comes back with its screen file still missing, because the new worker never took over or the new version lacks the file
     too, starts nothing by itself: it shows "A new version of the app is ready." and Load the page again.
   - **One screen at a time.** While the update screen of a missing file stands, the page under it starts nothing when the network drops and returns.
   - **Heard and reachable.** A screen reader hears "Updating the app" at the start, then each quarter and each change of state. A sheet the
     browser draws over everything (`showModal`) is closed when the screen comes, or its button could not be tapped. An open `Sheet` stays, and
     Try again takes the focus from it.
   - **No flash.** The icon and the title stand where the cover has them, and `loadFreshApp` marks the next page as covered (`coverStays`), so the
     old page, the reload and the new page look like one.

10. **Something moves and says so until a screen is there (added by #1622).** After the bar was full the page loaded again under a plain cover with no
    bar and no words, which went after two seconds and left an empty page or "Loading"; with no service worker there was no picture at all until the
    app's stylesheet had come.
    - **What kept the phone waiting.** A file every staff screen imports has its source in the console's folder, so the build listed it as one the
      staff never open (ADR-150 decision 1): the bar reached 100% without it, and after the reload every screen waited for the network. The new worker
      also began on the fonts and pictures the moment it took over, beside the first figures (ADR-150 decision 10). Both are mended there.
    - **The cover has the bar and the words.** It is markup in `index.html` with a stylesheet of its own, `public/update-cover.css`, and
      `public/theme-init.js` turns the words on; the app's big stylesheet is linked below it in the page, so the cover is painted without waiting for that
      file. Two things of WebKit, the browser of every iPhone, were seen on CI and measured: it runs the app's script before a stylesheet in the body has come,
      so the app waits for it itself (`once-styled.ts`); and it uses no stylesheet while its first one is unused and another is on its way, so
      `theme-init.js` stands after `update-cover.css`, which makes the browser use that one first. The words are those of decision 9. "Opening the new version" shows only when the build of the page is another than the one before the
      reload, and the bar is full only when a worker answered the page; else it moves with no share.
    - **It ends on something.** The cover stays over an empty page and over the starting screen, and goes when a screen has its figures, or by a touch or
      after two seconds once a screen is there. After 10 seconds it says that the internet is slow, and with no internet that there is none; it goes on by itself
      when the network returns, once a minute at most. A script that does not come, or three minutes with no screen, gives Try again.
    - **No service worker.** The app keeps the id of the build it last opened (`bms.lastBuild`). A page with another id, and no worker in charge, starts under
      the cover also when nobody marked it: a phone that comes back to a tab after a release. An ordinary opening of the same build never shows it.
    - **The rules of decision 7 hold.** Nothing here covers a page with somebody's work on it: the cover is on a page that is only just loading, and
      over the old page the 5 seconds stay.

11. **A screen file that does not arrive is asked for again (added by #1670).** On a real iPhone one file of the newest build did not arrive, in Safari and
    in Chrome. The app took that for a new version, loaded the whole page, met the same trouble and said "A new version of the app is ready." again,
    for ever. Stopping that one request in WebKit gives the same screen. Why it did not arrive on that phone is not known, so what follows gets out of
    each cause that was thought of: a request lost on the way, a bad copy in the browser's own cache (these files are kept for a year), a browser that
    remembers a module that failed for as long as the page lives, and a worker that misses the file and passes on a failed request.
    - **Again, quietly** (`frontend/src/app/screen-files.ts`, through which every screen of the router loads, and the camera). After 0.3, 1 and 3 seconds, and up to 0.2 seconds more so that
      phones do not all come back at once, the files of that screen
      are fetched past the browser's cache (`cache: 'reload'`), six at a time (in Chromium this replaces the bad copy; in the WebKit we test with, the good copy is kept only after the page load), and then the
      screen is imported again. No browser says for certain which file failed, so all files of the screen are asked for: its own, read from the text of the
      import, and those Vite fetches ahead for it or its script asks for. When all of these are here and the import still fails, everything its scripts import is asked for
      too, all the way down: Vite names a file that two screens share for the first one only, and a spoilt copy of it, unlike a lost one, gives no error
      that names it. Two screens that need the same file wait for one answer. Never one of another screen: a lost file that this screen can do without, such as
      the line on Home about what is new, must not keep it shut. For the same reason the import is asked after each round once the screen's own script and
      looks are here, whatever else is missing. A stylesheet that failed is put into the page again, which Vite never does. After a 502, 503 or 504, or one of the tunnel's own errors (520 to 530, #1677), the rest of the round is left out.
    - **A try ends.** The rule of the first loading holds for asking again too: when nothing has come after 15 seconds and `/healthz` does not answer
      either, or as soon as the phone is known to be offline, it stops and the offline words stand. With a server that answers, it stops after a minute with no file
      come. So the button is never busy for much longer than that unless files are arriving.
    - **Always under its own address.** Another address (`?again=1`) would get past a remembered failure without a page load, but a browser then
      makes a second copy of the module with state of its own, and what the screen imports would still be remembered as failed. So when every file has come and
      the import still fails, the page loads again: by itself once for each build in a tab, never with something unsaved, not while another screen
      still asks for its files, since there is no second time, and counted in the one reload
      a minute; after that only by a tap. It is no update, so no cover shows.
    - **The worker asks again too.** A file it does not have is asked for up to three times, and checked by content when a staff screen needs it, before the
      page hears that it failed. With the header `Bms-Fresh` it answers with the server's copy and keeps that in the place of its own; when none comes, its own
      stands in.
    - **A new version is said only when there is one** (`newVersion`): the worker in charge has a newer build, or `/app-build.json` names another build than
      the page's. When the server does not answer that, a new worker of another build that waits, or a file answered 404 twice, a second apart. A page of HTML in the place of a script is a file that did not
      come, not one that is gone. A file gone from the very build the server names is no
      new version. The page then loads that version by itself, once a minute at most and once for each build in a tab, with a mark of its own that holds the last eight builds, so that two builds in turn end too: a page that comes back as
      the same build, while the server goes on naming another, offers the button. Until #1670 it did not when the router showed this: the one load of the minute
      was claimed while the screen was being drawn, and React draws the screen after an error twice and throws the first one away, so the load was used up and
      never made, and "A new version of the app is ready." stood there with its button. It is claimed once the screen stands. The API's `Bms-Build` is not used here: during a release it can be new while the web server still sends the old page (decision 5).
    - **Else true words.** "This page did not load. Check your internet, then try again." with Try again, which does all of the above once more, and loads the page again only when every file has come and
      the browser still goes by the failure it remembers. The first tap keeps the files that have come, the second asks for all of them anew. The worker saves what it misses of its build meanwhile. With no internet: "No internet, and this screen is not saved on this
      phone yet. It opens when the internet is back.", and it does so by itself.
    - **Once by itself, until the screen opens (added by #1607).** The issue was about an old page whose missing file took over a minute to fail: the page loaded by itself each time the minute between two
      loads had run out. #1670 and #1672 ended that, with the one load for each build above. The screen that is not saved on the phone had no such count: with a server that answers now and then, silent while
      the file is waited for and there at the next look, the page loaded again about every minute for as long as that lasted. Now it loads by itself once for each screen, kept in the
      tab by the name of its file (`bms.notSavedLoad`), so another build begins anew. When the page comes back without that screen it says "This page did not load. Check your
      internet, then try again." with Load the page again, and nothing more by itself. The count goes when the screen opens. A file that comes after the screen that stands in for it was shown has
      opened nothing and does not count, and a load that did not happen (no internet after all, something typed) is not counted. A browser that keeps nothing gets the button from the start,
      since loads that cannot be counted are never made by themselves (as with the one load a minute). A full storage is such a browser too: it takes what is as long as what it has and refuses what is longer, so the longer list itself is
      written and read back before the load, and before the words promise one. The same holds for the build that a browser with no service worker was loaded for (decision 5) and for the minute that the cover counts (decision 10).
      With something unsaved on the page, or a save that has no answer yet, whose request the load would cut off, it does not load by itself once the internet is back, nor does the page for a new version; it then says "The internet is back. Tap Load the page again." The button is there in every state, and no count holds a tap back.
    - **Said before anything is lost (added by #1677).** When only a page load is left and something on the page is unsaved, Try again does not load it: it says
      "The app must load again to open this page. Anything you have not saved may be lost." with Load the page again, which does. For a second after
      the words appear a tap does nothing, and a key held down counts once, so a double tap cannot load the page before they are read. The words go when the work
      has been saved. It says the same when a part of an open screen did not come, and since #1695 Load the page again does so on "This screen could not open.", on its
      notice (decision 4) and on the screen that is not saved on the phone. The work is looked for once more just before the page goes, since the server is asked first and somebody
      can type meanwhile: then the words come and the page stays.
    - **A page this browser does not read (added by #1677).** Every file is here and the browser says that it cannot read the script. The page loads again once as
      above, since the copy may have been bad; when the same screen of the same build fails the same way on the new page, it says "This page does not open in this
      browser. Try again. If it still does not open, update the browser." It does not say that the browser is too old: half a file that keeps coming looks
      the same. The mark for it is in `sessionStorage` (`bms.unreadScreen`), is read once as a page begins, so a page load that never happened proves nothing, and
      goes when the screen opens. Two files that do not belong together (a missing export) are a `SyntaxError` too, and are not taken for this.
    - **A phone that says wrongly that it is offline (added by #1677).** On a tap `/healthz` is asked, for 3 seconds at most, before that is believed. By itself the
      app still goes by the phone's word. With no internet, Load the page again on "This screen could not open." says "You are offline. Try
      again when you are back online.", where it was busy for 15 seconds and then said nothing. Since #1696 the same holds for every tap that gets a new
      version: Load the page again on "A new version of the app is ready." and on the notice over unsaved work, Update now, and Try again on the update screen.
      Update now on a phone that is offline says "You are offline. The app will update when you are back online.", where it said that it would start in a moment.
      The too-old screen (decision 3) is the one place that asks without a tap, since #1715: it has no button while it waits for the internet, and the server
      has just answered with the refusal. It asks `/healthz` when it comes up, under "Updating the app", and then at each of its looks, ten seconds
      apart. One question at a time, for 3 seconds at most; nothing loads until the server has answered. The price: a phone that is wrong about its line, whose
      server answers `/healthz` but goes on refusing the app, may now load the page once a minute, as a phone online does, where it stood still before.
      What is on the page is then treated as on a phone that is online: this screen covers the app and loads it whatever is typed, and the kept drafts come back.
    - **Nothing else is touched.** No sale, draft, sign-in or worker registration is removed.
    - The camera of the barcode scanner loads the same way but never loads the page again: the sale behind it stays.
    - A file that neither arrives nor fails is still waited for while the server answers (ADR-150 decision 7): a big screen on 2G is slow, not missing.

12. **The server hears of a file that did not arrive (added by #1672).** The trouble of decision 11 was seen only because somebody sent a picture of a
    phone. When the app gives up on a screen's files and no other version explains it, it sends one small report to `POST /api/v1/app/lost-file`,
    once for each file and answer on a page: the file's path when it is known, the HTTP status or that nothing came, the build of the page, the build the server names, and
    whether a service worker is in charge. The API writes one line to its log (`docs/runbooks/monitoring-and-alerts.md` section 3.1).
    - **Public,** since the screen that is missing may be the sign-in page. So all of it is untrusted: 1 KB at most, JSON only, each field in its one
      shape or the report is refused. A sender can still choose the name of the file: up to about 100 characters of letters, digits, `.`, `_` and `-`, so whoever reads the log must not take it for a file that exists; it holds no space and no new line, so it cannot look like another line. The browser is read from `User-Agent` and cut down to fixed words with its main version.
      The line names no business, no person and no address, and the session cookie is not sent.
    - **Bounded:** 6 a minute from one address, an IPv6 one by its /64 (ADR-059), and 60 a minute from all, in memory, for each running API. Several networks together can still fill the 60 and so silence the others for that minute; what is lost is a line in the log. Past that a report is lost, which is right: sixty lines a minute already say that something is wrong.
    - **No table, no alert, no error tracker.** A line in the log answers the question that was open. A phone with no internet sends nothing, and nothing is kept to send later.

13. **The update screen shows the business's own icon (added by #1672).** The update screen of decision 9 and the covers of decisions 7 and 10 showed the app's
    icon to a business whose phone has its own on the home screen (ADR-066). The cover is painted before the app is there, and with no internet too, so
    the icon must be on the phone. Once the branding is read, the app fetches the business's `icon-192.png` and keeps it as text in `localStorage`
    (`bms.businessIcon`, `frontend/src/app/business-icon.ts`) with the version of the logo and colour it was drawn from; it is fetched again only when that changes, and an answer for a logo that was
    changed or taken away while it was on its way is not kept.
    `public/theme-init.js` puts it on the cover as the page is read, before the first paint, and the update screen reads the same key.
    - **Never another business's.** The storage belongs to the web address and each business has its own. Where the address has no logo the kept one is removed.
    - **It does not change on a screen that stands.** Where the phone keeps none (a first visit, no logo, a cleared storage) it is the app's icon as before, to the end.
      A kept one that cannot be drawn gives way to the app's icon too.
    - A data address, since the content security policy already allows `data:` pictures and nothing else may be fetched at that moment.

14. **An update goes on after failed answers and after a line that went dead (added by #1687).** A browser test stood on "Updating the app" for 90
    seconds after the internet was back. What was found, and how it is known:
    - **Reproduced: failed answers stop an update in Chrome for good.** While a worker installs, Chromium runs three of its requests at a time, and an
      answer keeps its place until its body is read or let go of. The worker dropped failed answers unread. After three of them, a 502 or 503 from the
      gateway, it asked for nothing any more, with the internet there all along, while the page itself loaded as usual. A bare page and worker outside
      this app, in a browser started without any test tool, do the same.
      WebKit, the browser of every iPhone, went on after them. The worker now lets go of every answer it does not use.
    - **Reproduced: three requests on a dead line stop it too, in Chromium and in WebKit.** Packs were given up after 10 seconds of silence; the files fetched one by one and the
      page's own file never were. They are now, all by one rule: a request is given up when nothing at all has come for 10 seconds, for it or for any
      other file being saved. So a slow line is not cut off, nor is a file that waits its turn behind a slow one. A file that got only silence is asked for
      again without using up its two tries; after six silences for one file, whatever failed between them, the line counts as dead and the install ends, to go on at the next one.
    - **A server that only gives errors is not asked for every file (added by #1705).** Each file that came back as an error was asked for twice, and the
      saving went through the whole list: some 740 requests from one phone, to a server already in trouble. Now 20 failed requests in a row, a refusal or a line that fails at once, stop
      the list. One good answer sets the count back.
      - **A short outage does not end the saving.** It waits and asks for one file about every 3 seconds, ten times at most. When it answers, also that a file is gone or with a page
        of HTML and status 200 (our own web server's answer for a missing file, or the sign-in page of a public Wi-Fi), which is never kept as a file, it goes on with
        the rest, also with the files that were refused meanwhile. After about 30 seconds with no answer it ends, and it waits so five times at most in one saving
        (#1722): a server that answers one question and refuses the next twenty would else be asked for minutes on end. Ending at once was tried in review: a server away for 3 to 10 seconds
        then left the too-old screen on its button, since the second start found the server still away. In all a server that stays away gets some 40 requests for files, not 740.
      - **What is saved is kept,** so the next start asks for the rest. A server back only after those 30 seconds may leave the too-old screen on its button.
      - **A 404 or a 410 does not count.** It says that one file is gone, not that the server is in trouble, and pictures gone for good must not keep a phone from the others. So nothing ends
        that case early: if every file is a 404 the phone still asks some 740 times, of a server that is well. Silence does not count either, it has its own limit above.
    - **Reproduced in both browsers: the internet was away for a moment while the new version was saved, and the saving failed once it was back.** The
      files asked for in that moment were lost, so the screen ended in "The app could not finish updating" and a button, where it had promised to go on by
      itself. On the too-old screen a saving that failed is now started once more by itself, whether or not the page noticed that the internet was
      away: a moment of a few milliseconds is not always noticed. After a saving during which it did notice that, it starts again too. Three more
      starts at most, so four savings in all, each new one after a wait of half a second to three seconds, not the same on every phone, so that many phones that come back together do not all
      ask at the same moment; then the button comes. What was saved is kept, so each go fetches only the rest. With the internet away by the
      app's own word at the end, the screen says so and waits.
    - **Reproduced in WebKit: the new version was in charge and the button still showed.** The app's own check when the internet is back may start a
      saving too. In a trace that one took over 17 ms after the first had failed, while the page waited for nobody, so the page's own next try found nothing
      new and showed the button for good. The page now looks at who is in charge, besides listening for it. Should the new version take over
      after the button came, the screen goes on by itself as well, also when another version was ready before that screen came. Never
      with anything on the page that could be lost, typed in a form that registers itself or not, nor with a save on its way: then the button stays. A failed CI run had ended on
      the same state in both browsers: the new version saved whole and the old page on its button.
    - **Load the page again does not cut a saving short, nor wait for ever.** When an update answered that the phone is offline and the server answers
      all the same (decision 11), the page loads as it is. While a new version is being saved it first waits for that to end, for 45 seconds at most: in one
      traced WebKit run an installing worker stood still and never finished, and the page must load all the same. After the tap the button shows
      that it is busy while the server is asked; then the update screen stands, with no word of no internet. 45 seconds is what every other wait for a new version gets (`UPDATE_LIMIT_MS`): a phone on mobile data needs far
      more than a few seconds, and with a shorter limit each tap would cut the saving off again.
    - **A worker that stands still in its install (seen in WebKit, not explained).** On the too-old screen the person sees "Updating the app" and, after 3
      minutes with nothing new saved, the button. The same worker is still there, so each tap can wait 3 minutes more. So once Try again was
      pressed and nothing was saved for 60 seconds, the screen says how to get out (#1717): "Close the app fully, then open it
      again to finish the update." In a browser tab there is no app to close: "Close the browser fully, then open it again to finish the update." Try again
      is there with it. The 3 minutes before the first button stay; 3 more after the tap were too long, since a person left in the dark gives up.
      The load goes on underneath: any file saved takes the words away and starts the 60 seconds again, and an update that does go on takes the screen away as before.
      It looks each second, also once the load has given up. With no new worker left its install failed, and with the internet gone the screen says that: closing the app would help with neither.
      - **What a full close would lose is kept from it.** Drafts of the money forms, their idempotency keys and the marks of saves with no answer outlive a full
        close since #1734 (ADR-251). While a save has no answer yet, in this tab or in another that is open, the screen still never says to close the app, and its usual
        words and Try again stay. Only when a draft could not be kept (a browser with no locks, a full phone) does it say first
        "Something you typed is not saved. It will be lost if you close the app." (in a tab, "the browser").
      - **Try again is remembered as long as the page.** The screen can close for the words about unsaved work (#1709) and a new one open at the next tap: the 60 seconds
        count there too.
      - Nobody is told to clear data or to delete the app: entries that wait to be sent are kept there, and a full close leaves them alone.
      - **What is known.** In a WebKit test build, older than today's Safari, the browser ended the worker in the middle of its saving and went on
        saying "installing". Asking for an update, registering again, loading the page again and a new tab did not free it. Ending the browser fully did, in the one
        run that tried it; so did a newer release once every page of the app was closed, in two. The app opened on the old version meanwhile.
      - **What is not known.** How often a real iPhone does this, and whether closing helps there. On a line so slow that nothing is saved for 60 seconds the words come
        too. Closing the app costs little then: every file already saved stays, also when a saving was cut short, and the next opening fetches only the rest
        (`offline-sw.test.ts`, "a visit cut short"). Only what was on its way is lost, three packs at most, some 170 KB each. So on a line that needs more than a
        minute for each pack, somebody who closes again and again may get no further; the words go as soon as a file is saved. Text in a form that keeps no draft goes, as with
        every load on this screen; for a draft see above.
      - **Not done.** The app does nothing by itself about such a worker. That is taken up only if phones still stick after these words.
    - **Seen in every run: the update went on 6 to 11 seconds after the internet was back.** At the browser's `online` event the app's own word still
      said offline, so only the next look, every 10 seconds, went on. The server is now asked at that event.
    - **The failed run itself: an empty worker (found on 1 Jan 2027).** The same test failed again, and this time it printed its state: the new worker was installed
      and waiting, yet nothing of the new version was saved. Repeated 60 times on a CI runner, with the whole state printed, the test failed 3 times, each time alike:
      `sw.js` of the new version had come, the internet went before the one file it imports was there, and Chromium still installed the worker, with nothing in it. It
      does not listen, so it never takes over and never says which build it is. Each later ask for a new version found the same `sw.js` and so nothing new. The
      screen stood on "Updating the app" for 90 seconds and then on its button, which was no help either. How that can be, and the repair, are in ADR-150
      decision 14.
      - **A real phone can meet it.** With that one file refused once, Chromium and WebKit, the browser of every iPhone, both stood there each time. It needs only an internet that goes between two small files. Waiting does not end it, nor does Try again. By the
        browser's own rules closing every window of the app does, and then the empty worker is in charge until the next release.
      - **The screen asks again by itself.** Without that file there is now no new worker at all, and the browser's answer to the ask is an error. That counts as a
        saving that failed: on the too-old screen it is asked again after half a second to three seconds, by the same limits as above.
      - **What the earlier print got wrong.** It gave the words of the cover that was hidden, all of them at once, so it seemed to say "No internet" with the
        internet there. The test now prints only what can be seen, and which build each worker is.
    - **Text in a form that does not register holds a page load too (added by #1709).** Two screens that load a new version by themselves, the one that is not saved
      on the phone and the one whose files a newer version replaced, looked only at forms that register their work. They now
      look at the page as well (decision 7). Text typed after the second one came holds its load back too: once the internet is back it no longer says that
      the phone is offline, and Load the page again says first what can be lost, as on the other screens (decision 11). The same holds for Try again on the update
      screen over it, when a load did not go: text typed behind that screen, where the cursor can still be, is not lost without the words, a load that was agreed to is not asked about twice, and with no
      internet it says so and goes on when that is back. `load-button-cases.dom.test.tsx` goes through every case.
    - **One case where typed text is lost, by choice (#1709).** When the too-old screen says "The update goes on when the internet is back", the page loads
      once it is back, whatever is on it, as it does when that screen first comes (decision 3). Forms that keep a draft bring it back; text typed in a form that does not register is lost. The server refuses
      this app by then, so it could not be saved from this page, and the screen has promised to go on. Only after the button came does typed text hold the load back.
    - **A takeover that the browser does not tell of (added by #1709).** With a version ready before, the too-old screen's button stayed until a tap. The page
      looks who is in charge when it is shown again and when a worker says that its build is saved; that look now makes the screen go on too. On a phone that says it is offline the
      server is asked first (#1715), so a phone that is wrong keeps its button until the update begins, with not a word of no internet.

15. **A file or a page that does not come although the internet works (added by #1747).** On an iPhone with fast internet a page said "This page did not load.
    Check your internet, then try again.", Try again did not help, and an opening after an update stood on a full bar with "Slow internet". The API's log named the same file
    three times out of three, `analytics-ui`, with `network`, a worker in charge and the newest build.
    - **What gives exactly that.** One content blocker rule on `/assets/analytics-` in the Mac's own WebKit, with the whole build saved and its worker in charge: the
      browser refuses the file before the worker is asked, so the saved copy is no help, and the staff frame needs that file, so no screen opens. The report names that file and no
      other, and the cover says its words after ten seconds, while the app asks for the files of the frame again. **Confirmed on the Mac, not on the phone:** which app there would bring such a
      rule is not known, and no public list that was looked at has one. A Safari blocker does not explain Chrome on an iPhone (#1670).
    - **What does not give it,** each tried in WebKit: a storage that hangs (nothing is said and nothing reported, the old screen stays), a worker whose requests fail and a saved copy that
      cannot be read (the same words, but the report names the screen's own script, which is asked for first), a worker that answers nothing (every request of the page waits for it, so no report could leave the phone).
    - **No script has a name a blocker looks for.** `scriptName` in `vite.config.ts` calls a file with such a word in its name (analytics, track, ad, banner and the like) `part-<hash>.js`. One place
      for all files, so the next one cannot bring it back. The source files keep their names. A test reads the names of the real build (`layout/script-names.sw.test.ts`).
    - **The worker waits for the phone's storage 3 seconds,** then asks the network as well, for the page and its files, and goes on listening to the storage: the first good answer wins.
      One that is not worth keeping (an error, a page in the place of a script, a file that is not the one the build made, a page without the `bms-build` mark that every build has since 8 December) and one whose
      body breaks off never comes before the saved file: the body is read whole before it may win. Nor does one from a silent line: nothing at all for 30 seconds (10 when the page asked for the server's own copy and the phone has one too), for it or for any file beside it, as in decision 14.
      **Once the storage has said that it holds nothing, or that it cannot be read, nobody gives up sooner than before #1747:** the server's answer is taken whatever it is and however long it takes, and one that
      was bad before the storage said so is asked for once more. Only the page's own 6 seconds for the first word of an answer stay (ADR-146).
      The worker's own page (ADR-150) says "No internet" only when the phone says so, that the internet works only when `/healthz` has just answered, and that the phone cleared the app's files only when its
      storage said that it holds none. Else its title is "The app did not open" and it says to tap Open again; it never says to wait, for nothing happens on it by itself. Once the network gave nothing good the storage has
      30 seconds more, for the host configuration too, so a slow phone on a dead line or with the server down opens as before (ADR-146, ADR-222). With a storage that says nothing and a network that gives nothing good the worker's own page comes
      after 33 to 66 seconds, up to about 6 more when the first word of an answer is late. **One case opened before and now does not at once:** a storage that needs about 40 seconds to find the saved copy, with a network that gives nothing
      good. The screen was empty for those 40 seconds and then the app opened; now the worker's own page comes after 33 to 36, with Open again. Every wait ends after 3 minutes: with the file, when the phone has found it by then, also when the
      page asked for the server's own copy, else with an error and not silence.
    - **The way round the worker.** When a file gives nothing and `/healthz` answers, the page asks the worker to stand aside (`BMS_STEP_ASIDE`): for ten minutes, or until it is started anew, it leaves
      to the browser the files that were lost and all that it does not hold; with a storage that hangs that is everything, the page too. What it holds it goes on answering, and with no internet
      everything, so a start without the internet, also one the phone does not know of, opens from the saved copy as before. The file is asked for again at once. A browser that remembers the
      failure needs a page load, which stays the one of decision 11: once for each build, never over unsaved work, and now never by itself while a save has no answer either.
      Nothing is unregistered or deleted: push notices, the outbox, drafts and what is saved stay. For a worker that answers nothing at all this is no help: that is decision 16.
    - **True words.** "This page did not open, but the internet works. Tap Try again." when the server has just answered; the words about the internet only when it has not. The cover of a page that
      loads says after ten seconds "This is taking longer than usual. Keep waiting, or tap Open again.", and Open again loads the page round the worker. An update that failed says "What is already saved stays on the phone. Try again.", with no word of the internet, which nobody asked. No screen says "Slow internet" any more: the app does not measure it.
    - **The report says more** (decision 12): how many files of how many did not come, after how many milliseconds that was known (a blocker refuses in a few), how fast the worker answered, and
      whether going round it helped. Still no person and no business. An app from before sends less and is read as before.
    - **Not done.** A request in the worker that never ends is still waited for while the server answers (decision 11).

16. **A worker that answers nothing at all gets a new one in its place (added by #1747).** Every request of the page, those to the server too, then waits for that worker, for more than a minute in
    WebKit and in Chromium, and with it any report. No phone is known to have met this; it was found while looking for the cause of decision 15.
    - **When.** A screen that neither came nor failed after 5 seconds has the page ask the worker itself for its build. That needs no network, so a slow line is never taken for this. Nothing for 4
      seconds is dead. They are counted in 16 looks and not as one wait, so a page that was itself too busy, or asleep, counts none of that time. Open again on the covers asks the same.
    - **How.** `/sw.js?again` is registered, or `/sw.js` when the dead one is that one: another address of the same script makes the browser install it anew **in the same registration**, and it finds what is saved by build. A sign-up for push notices belongs to the
      registration, so it should stay. **That was not tried on a real iPhone,** and the test in Chromium does not show it, for there the old worker stays in charge. Nothing is unregistered. Two tabs ask for the same address, which the browser installs once. At most once in the life of a page; one that could
      not be fetched or installed, as with no internet, is asked for again at the next Try again or the next screen, and never by itself. The next start registers `/sw.js` again, which installs once more
      from what is on the phone.
    - **The words (added by #1760).** With a dead worker the app is offline as it is with a dead line, and what is saved then is kept on the phone in the same way. But nobody knows how the internet is, so it is not blamed. Each longer sentence is written once, for a dead line, and goes through `reachWords` where it is shown, which says BMS in place of the internet while the worker is dead (#1766); that something needs the internet is true in both and stays. A look at the worker counts only when the one in charge is still the one that was asked.
      Beside each ping, and when a read gets no answer, the page asks the worker for its build. While it says nothing for 1.5 seconds and the phone itself reports a network, the screens say "BMS cannot be reached" in place of "No internet"
      and "You are offline". That is true on a slow phone too, whose worker is only late; it is asked again up to three times and the words are put right. This decides words alone, never what is stored or sent.
    - **The page.** What waited for the dead worker is never answered in WebKit, not after the new one is there either, so the import hangs. The files are asked for through the new worker and the page then loads once,
      by the rules of decision 11: never by itself over unsaved work or a save with no answer; then the words with Try again stand, and the second tap loads it.
      Judged is the worker the import was asked through, not the one in charge now: another tab may have put the new one there a moment after the tap, and on a slow line one may take charge minutes after it was asked for. The page looks every 5 seconds, and
      every second once that worker is known to be dead. Nothing of the app got through the dead one, so by then the app may take the internet for gone; the server is asked before that is believed. On a line where the script itself takes 11 seconds
      the new one took over after about 40, since the browser first finishes the app's own checks for a new version, and Home was there after 46, by itself (WebKit, `layout/stuck-worker.sw.test.ts`). After 18 seconds the stand-in of issue #1053 may show until then.
      A living worker that an ordinary update replaces while a screen's file is still on its way is judged like a dead one: with nothing unsaved that costs one page load, on a screen the person waits for anyway.
    - **No import is waited for without an end.** One that neither came nor failed after 5 minutes, counted in looks (about 6 with the time of asking), is treated the same way whoever it was asked through: a worker that lives, or none. That is more than any screen takes on a
      line that still brings something; before, such an import was waited for as long as the page lived.
    - **A part of a page** (the camera scanner, and the reader inside it) never loads the page by itself. The browser would join a second try to the import that hangs, so it is not tried: the person reads "The camera did not load. Load the page
      again, or type the barcode." with the button Load the page again, which says first what it can cost while something is unsaved.
    - **Sends.** One that is with the server already goes on, for the worker had passed it by. One that waits for the dead worker has not left the phone; the client's own time limit ends it, and it is sent
      again under the same key, so the server records it once, also when the first one leaves after all.
    - **Only where the browser lets the new one in, which is WebKit, so every browser on an iPhone.** There it is in charge within a tenth of a second. Chromium installs it as fast and then holds it back for as
      long as the dead one is in charge: watched for more than three minutes, and closing and opening the app within a minute did not help either, with a new worker or without. The app does not look at the browser's
      name. It tries, and when the new one is installed but not in charge 3 seconds later it goes on as if there were none: the screen comes when the old worker answers again, as before and as late.
      The new one stays installed and takes over when the browser lets it, which changes nothing for the person: it is the same build. Open again waits those 3 seconds more before it loads the page.

## Consequences

**Better:**

- On an iPhone a worker that has died no longer holds the app until the browser finds out by itself (#1747). In Chromium it still does.
- A phone whose browser refuses files by their names, or whose worker's storage or requests fail, opens the app, and no screen blames the internet without knowing (#1747).

- One lost file no longer closes the app: the screen opens some seconds later, or says what is true with a button that can help (#1670).
- An iPhone Chrome tab left open overnight gets the new version when the person comes back to it (#1425).

- A phone left open on an old build updates within minutes of a deploy, by itself, without losing a cart or a typed form.
- A release that changes the API in a way old screens cannot handle can make every old app update before it sends anything.
- The plugin's immediate reload, which could interrupt a sale, is gone.
- The app never restarts under a person's hands any more (#1031): a move between screens can never become a reload, so tapping
  through the shop's screens feels the same during a deploy as any other day; the update happens when the person leaves, comes
  back, or has stepped away for 3 minutes, or when they ask for it.
- One quiet, persistent notice, built once in `AutoUpdateLayer`, covers both "a new version is ready" and "this screen could not
  open": no second overlay system for the app to maintain.

- Opened or come back to after a release, the app is on the new version some seconds later with no tap (#1519).
- Somebody who has to wait for a new version sees how far it is, and what to do when it does not move (#1594).
- After the reload the app's own files come from the phone, and the cover speaks until a screen is there, on an iPhone's Chrome too (#1622).

- What a phone met when a screen file did not come can be read in the log, without asking its owner (#1672).
- The update screen looks like the business's own app (#1672).

**Worse:**

- One more public address, which can fill at most sixty lines of the log a minute (#1672).
- The business's icon is on the phone a second time, some tens of kilobytes at most as text, and an update that comes before it is kept shows the app's (#1672).
- A screen file that a release really replaced is found out about a second and a half later, since it is asked for twice more first (#1670).
- A screen whose files never arrive says so after some five seconds at best, with the pauses, where the wrong words stood at once (#1670).
- The update screen covers the whole app, also on a stale screen, where the one line before it left the menu usable (#1594). It was going to
  load the page again in any case.
- On a very slow line with no service worker the cover stands until the app has come, where an empty page stood before; the wait itself is no shorter (#1622).
- The words of the cover are in `index.html` a second time, since nothing of the app has loaded yet; a test keeps them the same as the app's (#1622).
- The share stands still between two packs, for some seconds on a slow link; only the light on the bar moves then (#1594).

- Somebody who opens the app and only reads sees the old version for some seconds, then the cover for about a second (#1519).

- A page where something was typed and then left standing, a filter for example, keeps the notice until the person goes to another page
  or taps Update now (#1519). That is the price of never losing a form that registered nothing.
- A choice made with a button in a form that is no `<form>` and holds no field is not seen as work.
- A select, a date or a tick outside a `<form>` is not seen as work either: that one choice has to be made again.
- A field that is gone from the page holds nothing, even when the form keeps its value for a later step. A form with steps must register
  with `useUnsavedWork`. No form today loses work this way (checked in the review of #1519).
- Two headers on every request and answer, and one more setting for operations to understand.
- An update can now wait considerably longer than before (up to 3 minutes of real idle time, or until the person next leaves or
  returns to the tab) if nobody taps Update now; a release that must land everywhere at once still forces itself through
  decision 3's 426, unaffected by this amendment.

**Watch for:**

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
- (No longer so since #1670: the listener is gone, and only a screen that is opened is told of.) A `vite:preloadError` from a background prefetch (a hover's `preloadRoute`, not the active navigation) shows the same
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
- (Gone with the listener, #1670.) `main.tsx`'s `vite:preloadError` handler checks only `hasUnsavedWork()`, not whether a focused field carries typed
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

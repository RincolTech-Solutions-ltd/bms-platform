# ADR-146: A deadline on every request turns a hang into offline

## Status

Accepted (issue #1032, the pilot shop's owner's report of 5 Dec 2026: the owner turned his mobile data off, opened the app in
Chrome, and it stayed on "Loading" for ever, because nothing failed, it only never answered). Amends ADR-067
decision 4 and NFR-OFF-08; builds on ADR-116 and ADR-133, which already read offline as a reason to show what is
saved rather than wait. No migration, no endpoint, no permission.

Its scope note (a cold load of the shell itself with no network is the service worker's job) is completed by ADR-150 (issue
#1053), which proves that cold start through the real service worker and makes the worker's shell small and its navigation
handler never throw.

## Context

Every offline path already written (the saved profile of ADR-067 decision 9, the kept reads of ADR-116, the saved
reports of ADR-133) starts only once something actually fails: a rejected fetch, or the browser's own offline event.
On a phone with mobile data off but a network card that still reports "connected" (`navigator.onLine` stays `true`),
or on a captive portal, a weak signal or a server that stopped answering, a request can hang indefinitely instead of
failing. Nothing in the app ever told the difference between "still loading" and "will never answer": the start-up
effect in `frontend/src/areas/staff/route.tsx` called `refreshSession()` with no limit of its own, so a hung refresh
left `restoring` `true` and the branded loader on screen for ever, never reaching the saved-profile fallback that
already existed for an actual failure.

Three ways were weighed:

- **Rely on the browser's online and offline events alone.** Already in place (ADR-067 decision 4, `navigator.onLine`
  and the health ping), and still the fastest signal when it fires. Refused as the only mechanism: it is exactly what
  did not fire in the owner's case, and a read or the session refresh never went through the ping at all.
- **Abort every request with an `AbortController` at its deadline.** Simplest to reason about, but a write whose
  answer might still arrive (a sale, a daily entry) would have that chance taken away before the server's own answer
  could record it, undoing ADR-067 decision 14's race, which abandons but never cancels a sale's own request so a
  late answer can still be the one that counts. The same drawback applies to every write, and aborting a read loses
  nothing it would otherwise show, but needs its own code path apart from a plain network failure.
- **A deadline that abandons the request, never aborts it, and reads exactly as a dropped connection.** The real
  fetch keeps running in case its answer still lands (nothing waits on it any further); past the deadline the caller
  sees the very `TypeError` the app already marks `droppedConnection` for a lost connection, so every path already
  written for one (the read cache quiets it, the deploy-gap middleware's words, ADR-067's sale and daily-form races)
  takes over unchanged, with no new error shape to teach them. Chosen.

## Decision

1. **A deadline on every request.** The typed API client (`frontend/src/api/client.ts`) passes a wrapped `fetch` to
   `openapi-fetch`: a read (`GET`, `HEAD`) keeps `REQUEST_DEADLINE_MS` (6 seconds); every other method (a
   sale sent, every other write) keeps the longer `WRITE_DEADLINE_MS` (30 seconds). Both constants live in
   `frontend/src/offline/connectivity.ts`, beside the health ping's own `PING_TIMEOUT_MS`, since they feed the same
   state (decision 2). Past its deadline a request is abandoned, never aborted (its real answer is left to arrive or
   not; nothing further awaits it), and the call rejects with `markDropped(new TypeError(...))`, the same mark
   `droppedConnection()` already recognises. A read that fetches a file (a photo, a receipt PDF, a CSV, `FILE_READ`
   in `client.ts`) keeps the write's deadline, since it is as slow as an upload on a weak link. A file upload itself
   goes through `postFile` (`lending-forms.ts`, an `XMLHttpRequest` for its progress bar), outside the typed client,
   and keeps its own 120 second timeout. A request this page's own code aborted (a superseded search, a query
   React Query cancelled) is left exactly as it was: its `AbortError` is neither replaced nor counted.
2. **The connectivity state follows real traffic too.** Two reads in a row that get no answer (`noteRequestTimedOut`:
   past their deadline, or a fetch rejected at once, which is no answer either; never a file read),
   counted beside, not instead of, the health ping's own two misses (ADR-067 decision 4), say offline the same way.
   A write's miss never counts: a slow write on a link that still answers reads is slow, not offline. One answer
   from our own server (`noteRequestAnswered`, only for a response carrying `Bms-Build`, which the API sends on every
   response, ADR-088) says online again at once, with no need to wait for the next ping; a captive portal's page or a
   gateway's 502 while the API is out of reach carries no `Bms-Build` and changes nothing. An answer that lands after
   its own deadline never reaches it either (the caller was already given up on): the next ping or request says so. The ping keeps its own "one slow ping is retried at once" trick for its own fast within-call
   convergence (about 6 seconds by itself); a plain request has no such retry, so two separate ones in a row are
   asked for instead. Only the one Connectivity a mounted `OfflineProvider` has started hears either channel
   (`registerLiveConnectivity`); before anything is mounted, or once it is stopped, a deadline miss changes nothing.
3. **Start-up never waits past its own deadline.** `refreshSession()` (`frontend/src/auth/session.ts`) races the same
   `REQUEST_DEADLINE_MS` against its own shared, never-aborted request (a bespoke `setTimeout`, not the `deadline()`
   helper `endPendingLogout` keeps, which does abort: aborting the rotation itself would risk the very reuse the
   function's own comment warns against), so a start-up on a connection that never answers reads as
   `refreshFailedOffline()` within 6 seconds, exactly as an actual network failure already did, and falls back to the
   saved profile and the offline banner (ADR-067 decision 9) instead of waiting on the loader. A late rotation still
   stores its token, and a second caller before it settles shares the one real rotation rather than starting another.
4. **Reads pause, as ADR-116 already has them do.** A read past its deadline is the dropped connection the read
   cache's `followConnectivity` and `quietable` already expect (issue #763): it is quieted rather than shown as an
   error, and the kept figures (or the loading state, with nothing kept) stay on screen until the connection answers
   again. Nothing here changes what is kept, for how long, or when it is shown; only how soon a hang is recognised as
   the same thing as a failure.
5. **Offline support believes a known miss at once, instead of re-learning it.** Offline support (`OfflineProvider`,
   `useOfflineSupport`) only mounts, and so only calls `Connectivity.start()`, once a profile is known; on a cold
   start that is only after `refreshSession()` has already missed its own deadline. Asking its own health ping to
   say so again would cost a further two misses of its own (up to `2 * PING_TIMEOUT_MS`), on top of the deadline
   already spent, which risks the offline banner itself missing the 10 second budget of issue #1032's real-browser
   test. `ConnectivityDeps.knownOffline` (`frontend/src/offline/connectivity.ts`) lets `start()` ask what the app
   already found out instead: `browserConnectivity` takes it as a parameter, and `browserServices` passes
   `refreshFailedOffline` (`frontend/src/auth/session.ts`). The ping still runs as before, to confirm it and to
   notice the connection coming back.
6. **The patient backstop goes on, not only relabels, whatever is still not answering.** `usePatientLabel` turns
   patient past `PATIENT_LOADING_MS` (8 seconds) over the *whole* gate (`restoring`, the profile, `useActiveBranch`'s
   stock read behind `ready`, and `useMainEntry`'s own routing behind `opening`; `frontend/src/areas/staff/route.tsx`
   and `branch-picker.tsx`), not only the session restore's own first step: the loading screen's own label turns to
   "No internet. Opening what is saved on this phone.". Decision 3's own `refreshFailedOffline()` only covers a
   refresh that itself failed; a refresh that *succeeded*, with a later `fetchMe` or the stock read still hanging
   past its own deadline, never reaches it, and the patient label alone left the screen blocked behind it regardless.
   Once patient, `usePatientFallbackProfile` asks `lastProfile()` again for whichever profile this device last saved
   (null while there is already one, or none was ever saved) and `storedOrDefaultBranch` gives `useActiveBranch`'s
   own best guess with no stock information, the same guess a skipped stock read already makes; `StaffLayout`'s gate
   then goes on once patient and some profile is known (live, decision 3's own fallback, or this one), whatever of
   `restoring`, `ready` or `opening` is still not true, since each of those is itself only ever cleared by a live,
   non-fallback profile arriving. `useMainEntry` itself (the installed app's or the main address's own routing) is
   left to the live profile, since it is never what this fallback needs to go on with; it still runs its redirect
   once that profile does arrive, a little later than the screen it no longer holds back.
   **Amended by issue #1587 (29 Dec 2026):** the 8 seconds used to start when the loader first showed, so the time the
   app took to start came on top: 1.7 seconds on a busy test machine, which left 0.2 of the promised 10. The person
   counts from opening the app, so the wait now also ends after 6 seconds of silence (a request's whole deadline), once the
   app has been open for 8 seconds. Said plainly: 8 seconds from opening the app, and after those first seconds "6
   seconds of silence", also on a later visit to the staff area and after a sign-in. The 8 seconds behind the loader stay
   as the most it ever takes. Silence means that no read went out, first or again, and no headers of an answer came
   (`onLineMoved`, `frontend/src/offline/connectivity.ts`, told by the API client and the session refresh), so a slow
   line that answers is not taken for none. Two exceptions, both accepted. A body that needs more than 6 seconds after
   its headers counts as silence, since nobody hears of it, and what is saved then opens up to 2 seconds sooner than
   before. And a first try with no answer at all ends the silence at 6 seconds, while the second goes out about 1 second
   later (React Query's own pause): when that one is answered at once, the saved screen opens at 6 seconds and the live
   profile takes over at 7, the same moment as before. In both the live profile takes its place when it is here. A start that itself takes longer than 2 seconds adds its time beyond those two.
7. **Only a start-up or a reconnect is ever given up on at its own deadline.** `refreshSession(startup)`
   (`frontend/src/auth/session.ts`) only races `REQUEST_DEADLINE_MS` against its shared rotation, and only sets
   `refreshFailedOffline()` true from that timer, when the caller passes `startup: true`: `useSessionRestore`, the
   back-online reconnect handler in `StaffLayout`, `landing.tsx`'s own main-address check and `platform/route.tsx`'s
   session restore, each about the session's own identity, behind a loader that must not hang. A mid-session 401
   retry (`client.ts`'s interceptor, `lending-forms.ts`, `feedback.ts`, `sync-engine.ts`'s outbox sync) calls it with
   no argument: it is about one unrelated request on an otherwise working connection (its last request got an
   actual 401, not silence), and a timed-out `false` reads exactly the same to every one of those callers as a real
   refusal, which sends the person to sign-in or stops the outbox (issue #1032 review). So a mid-session caller is
   never given one: it shares the one real rotation with no deadline of its own, past `REQUEST_DEADLINE_MS` and
   beyond, exactly as every caller did before this issue, and its own patience never flips `useActiveBranch`'s
   skipped stock read or a newly started `Connectivity`'s `knownOffline` either. A real rejected fetch (not just a
   caller's own patience) still sets `refreshFailedOffline()` and resolves every caller, regardless of who asked,
   since that is a genuine failure of the one shared request every caller races against, and a 401 itself resolves a
   mid-session caller at once, no differently from before.

## Consequences

**Better:** the owner's case (mobile data off, a Chrome tab, "connected" yet unreachable) now opens on the saved profile
and the saved figures within seconds, as AppSheet did, with the offline banner up, and a cash sale can still be built
from the catalogue a first online visit saved and kept on the phone. A real-browser test
(`frontend/layout/offline-start.layout.test.ts`) proves it through the app's own route tree: the real `StaffLayout`
at `/staff/retail/sale`, the real Sell screen and the real All sales screen at `/staff/retail/sales` with the figures
a first online visit kept, in four cold starts: every request rejecting at once; a black hole (`navigator.onLine`
true, nothing ever answers), which must also show the offline banner; the session refresh answering while every
other request hangs (decision 6's patient backstop); and a black hole with nothing saved, which must reach the
sign-in page. The first three record a cash sale into the outbox on the real Sell screen, counted waiting by the
staff bar's sync button. The same deadline covers every screen, not only Sell, since it sits in the one API client
every screen uses.

**Worse:** a request that is simply slow, not dropped, past 6 or 30 seconds is indistinguishable from an offline one
until it is retried (there was no such distinction before this change either, only no limit at all); the abandoned
real fetch keeps the network busy until the browser itself gives up, exactly as a sale's own 8 second race already
accepted (ADR-067 decision 14), now true of every request rather than only a sale's.

**Watch for:** a backend endpoint that legitimately needs longer than 30 seconds to answer a write (none does today),
or a file larger than a 2G link fetches in 30 seconds; a photo or file upload on a 2G link does not race this deadline
at all (issue #1032 review), since every one of them (`postFile`, `lending-forms.ts`) goes by its own `XMLHttpRequest`
with its own 120 second timeout, never through the typed API client this ADR wraps; a read of figures that is
legitimately slow (a report on a large business) now fails at 6 seconds and, with React Query's one retry, can say
offline on a working link: today the file reads have their own deadline (`FILE_READ`) and the data download is a link
the server prepares, not a read, but a report route measured slower than 6 seconds needs its own entry before it
ships; the deadline covers the answer's headers, not its body, so a server or
proxy that sends headers and then stalls the body is not cut off by it;
the ping's own roughly 6 second convergence and the deadline's own two-miss convergence running independently, which
can flip the banner at a slightly different moment than either alone would; a caller that passes its own
`AbortSignal` with a shorter fuse than the deadline, whose cancellation must keep reading as a plain abort, never a
dropped connection; a mid-session refresh (decision 7) has no deadline of its own, so if the refresh endpoint itself
hangs rather than the request that found it expired, that one background rotation waits with it rather than giving
up, since a timed-out `false` would read as a refusal to its caller (the request it was retrying stays failed either
way, since nothing here aborts or replays it a second time).

**Scope note:** the layout harness has no service worker, so the app's own files load from the test server in
every case; a cold load of the shell itself with no network is the service worker's job (NFR-OFF-01), the same in an
installed app and a Chrome tab, and is not what this test proves. `route.dom.test.tsx` adds the main-address
`opening` path, which the browser test's own address never starts.

## Related ADRs

ADR-067 (the offline sale and daily-form outbox, decisions 4, 9 and 14), ADR-116 (the figures kept for reading
offline), ADR-133 (the reports open offline from the saved copy), ADR-083 (the client's own handling of a deploy's
gap, which a deadline miss now also feeds into unchanged).

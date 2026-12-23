# ADR-222: An answer that is not from our API counts as offline

## Status

Accepted (issue #1450, 23 Dec 2026). Amends ADR-067 decision 9 (when a session ends), ADR-083 (a gateway's answer on a form kept on
the phone) and ADR-146 (what counts as offline).

## Context

With the server or its tunnel off, the phone still has internet and every request succeeds: Cloudflare answers for us with 530, 52x or
502 to 504 and an HTML page. The app only knew "no answer". The session refresh took the page for a refusal and sent the person to
Sign in; a 530 on a save was a refusal in the form; and what waited on the phone was given up on after eight such answers.

## Decision

1. **One rule** (`offline/reach.ts`). Our API puts `Bms-Build` on every answer (ADR-088). Without it, a 52x or 530, a 502 to 504 that is
   not JSON, `Bms-Not-Delivered`, or an HTML page with any status is not ours.
2. **The session.** Only our API's own refusal of the refresh cookie ends a session: a 4xx that carries `Bms-Build`, such as its 401, or
   its 404 for a business that does not exist. A proxy's 403 or 404, in plain text or with no body, a 5xx, 408, 425, 426 or 429 reads
   as no answer, so the app opens on the saved profile. A refresh on its way when somebody starts to sign in is stopped and ignored.
3. **Requests.** Such an answer is the `app_updating` problem of ADR-083, and `droppedConnection` knows it: a sale or an entry is kept
   on the phone under its key, and a kept read stays on the screen. A 401 followed by a refresh with no real answer is read the same
   way: the 401 proves nothing was saved, and nobody ended the session. A refresh still running when
   a form stops waiting has refused nothing either, so Sell keeps the sale as the other forms do. The outbox does not count such a try towards giving up,
   unless our server answers the ping at that moment: then only this record is being stopped on its way (a firewall rule), so it is
   given up on and reported after the usual tries, and what waits behind it goes.
4. **Connectivity.** Such an answer asks the ping at once, so the app is offline within seconds. A ping answered by a page is offline.
5. **Sign in** says that BMS cannot be reached. When the person was sent there only because the server was away, the page asks for the
   session again every 15 seconds, as a reload would, until somebody types or the server refuses. Never after an offline sign-out.
6. **The service worker** uses its kept host configuration, and its own page when the app's files are gone, for a gateway's page too.
   A logo that cannot be read is the name in words.

## Consequences

- The app opens and works while the server is off, for a person whose session on that phone is still good. Signing in needs the server.
- An access taken away while the server is off is seen when it answers again, as with no network (ADR-067).
- A browser with no service worker cannot open the app cold while the server is off: the page itself comes from the server.
- Watch for: a new route of ours that answers HTML must pass through `ClientBuildFilter`, as every route does now.

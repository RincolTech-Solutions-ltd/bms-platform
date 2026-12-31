# ADR-014: Staff authentication: argon2id, TOTP with recovery codes, signed access tokens and server-side sessions

## Status

Accepted (2026-09-29). Implements chapter 7 section 7.4 and chapter 8 section 8.2 for tenant staff
and platform operators in MVP increment 1 (issue #7). Takes in review items 1 and 2 of
`docs/meetings/2026-09-29/spec-review-recommendations.md`, accepted on PR #8. Member sign-in (phone
and PIN, FR-IAM-09) is phase 2 and will reuse the session design below. Amended 2026-10-28 (issue #644): the
staff idle limit is 7 days. Amended again 2026-10-28 (issue #647): staff idle 30 days, absolute 90 days, and sign out
everywhere for oneself and for one staff member. Amended 2026-12-21 (issue #1347): the app refreshes an expired access token
and sends the request once more, writes included. Amended 2026-12-24 (issue #1489): a refresh whose reply was lost can be
sent again. Amended 2026-12-25 (issue #1537): a renewed token keeps the page on screen. Amended 2026-12-28 (issue #1633): for staff
a lost reply can be sent again for three days, not one hour. Amended 2026-12-28 (issue #1649): the one-time link opens over the
staff list, and closing it unsent asks first.

## Context

Increment 1 replaces the development header stub with real sign-in. Chapter 8 already fixes the
shape: passwords hashed with argon2id, TOTP for tenant admins and super admins, a 15 minute access
token, a rotating refresh token whose reuse revokes the family, revocation checked on every
request, lockout after five failures. What was open: the libraries, the token format and key,
where the TOTP secret lives, what happens when an admin loses the phone, and how an invitation
reaches someone before any email or SMS provider is chosen (pending ADR-013 for SMS; no email
provider yet).

Options considered for each part:

- Password hashing: argon2id through Spring Security's crypto module (Bouncy Castle underneath);
  bcrypt; PBKDF2. Chapter 8 names argon2id.
- Access tokens: a signed JWT (ES256 or EdDSA) through Nimbus JOSE; an opaque token looked up on
  every request; Spring Security's resource server with its whole filter chain.
- TOTP: a library; RFC 6238 written in place (about 40 lines, tested against the RFC vectors).
- Lost second factor: recovery codes only; an admin reset only; both.
- Invitation delivery: wait for providers; show the link to the inviting admin as well.

## Decision

- **Passwords** are hashed with argon2id (memory 64 MiB, 3 iterations, parallelism 1, 16 byte
  salt, 32 byte hash) by `Argon2PasswordEncoder` from `spring-security-crypto`, stored in PHC
  string form so the parameters travel with each hash. Only the crypto module is used; there is
  no Spring Security filter chain. Passwords are 10 to 128 characters and are checked against a
  common password list (`common-passwords.txt`). A sign-in for an unknown account costs the same
  hash as a real one, and the error never says which it was.
- **Access tokens** are ES256 JWS (Nimbus JOSE) with a `kid`, 15 minutes, claims `sub`, `tid`,
  `knd`, `sid`, `iat`, `exp`, `iss`, plus `pur` (purpose). The same key signs the 5 minute MFA
  token handed out between the password and the second factor (`pur=mfa`, no session). The key is
  an EC P-256 private JWK in `BMS_TOKEN_SIGNING_JWK`; `java -jar bms-api.jar keys` generates one.
  Outside the dev and test profiles the API refuses to start without it.
- **Sessions are server side.** Each refresh token is 256 random bits in an
  `HttpOnly; Secure; SameSite=Strict` cookie scoped to the auth path, stored as a SHA-256 hash, one
  `auth_sessions` row per token. Rotation marks the row rotated and inserts the next row of the
  family; presenting a rotated token revokes the whole family (one exception since issue #1489: its reply was lost). The authentication filter checks
  the session row and the user's status on every request, so sign-out, deactivation and an MFA
  reset take effect on the next request. Staff: idle 30 days, absolute 90 days (idle 12 hours and
  absolute 7 days until the amendments of 2026-10-28, issues #644 and #647). Platform
  operators: idle 2 hours, absolute 12 hours (`platform_sessions`).
- **TOTP** is RFC 6238 with the defaults every authenticator app supports (HMAC-SHA1, 6 digits,
  30 seconds, 160 bit secret), implemented in place and tested against the RFC vectors. One step
  of drift either side is accepted, and a code is accepted at most once (the last used step is
  stored, and advanced only by a conditional update that fails for a step already used, so the
  rule holds for concurrent requests; the failure counter and the lock are likewise one atomic
  statement, chapter 8 section 8.2). The secret is encrypted with AES-256-GCM under the application data key
  (`BMS_DATA_KEY`, key id in each ciphertext, chapter 8 section 8.7). Tenant admins and platform
  operators must enrol, at first sign-in if not before; a tenant setting can require it of all
  staff (FR-IAM-06).
- **Recovery codes (FR-IAM-11).** Enrolment issues ten single-use codes (50 random bits each,
  `XXXXX-XXXXX`, no ambiguous characters), shown once and stored as SHA-256 hashes. A code works
  in place of a TOTP code; using one is audited. The user can replace all codes with a current TOTP
  code. Failed codes count toward the lockout like wrong passwords.
- **Admin MFA reset (FR-IAM-12).** A tenant admin can clear another staff user's second factor;
  every session of that user ends and the next sign-in enrols again. A tenant admin cannot reset
  their own. When a tenant's only admin is locked out, a platform operator resets that admin
  through the platform API, audited in both audit logs. This is **not** a maker-checker action:
  with a single admin locked out there is no second person who can sign in to check it. It is an
  audited security event (FR-AUD-03) and the user sees it at their next sign-in.
- **Invitations (FR-IAM-01 as amended).** An invitation is a 256 bit one-time token, stored as a
  SHA-256 hash, valid 72 hours, carried in the link's fragment (`/accept-invitation#token=...`)
  so it never reaches a server log. The link is returned once to the inviting admin in the API
  response and shown in the UI (audited as `core.invitation.link_revealed`, without the token),
  and is also sent through the notification port. Until a provider is chosen the port has only a
  fake adapter that records messages, so staging never blocks on a provider. A new link replaces
  the previous one.
- The development header stub stays for curl and tests in the dev and test profiles; a bearer
  token always takes precedence over it.

## Consequences

**Better:**

- Revocation is immediate without Redis (ADR-008): one primary key lookup per request.
- A lost phone no longer locks a tenant out of its admin-only actions.
- Invitations work on staging and in demos today, with or without a provider.
- The token format and key rotation (`kid`) follow a widely used standard; the cryptographic
  primitives come from maintained libraries and the JDK.

**Worse:**

- Two new libraries (Nimbus JOSE, Bouncy Castle through Spring Security crypto) to keep patched.
- Every host needs two new secrets in its env file, and losing the data key makes every enrolled
  TOTP secret unreadable (everyone would enrol again after an admin reset).
- The admin who invites sees a working link for 72 hours; the reveal is audited, but a careless
  admin can leak it.
- The per-request session and permission lookups cost two small queries per request; chapter 7
  allows a 60 second cache, not built yet.

**Watch for:**

- The in-process per-login rate limit of chapter 7 section 7.10 is not built yet; the lockout is
  the only brake on guessing until it is.
- Rotating the signing key needs two keys valid during the change; today one key is configured.
- When the email provider is chosen, the invitation keeps showing the link to the admin unless
  chapter 3 is changed again.

## Amendment of 2026-10-28 (issue #644): staff stay signed in for a week

A tester on a phone was sent back to Staff sign-in every day: a shop owner who opens the app each morning has been idle
for more than 12 hours overnight, so every morning began with the password. The owner asked on 28 October 2026 that the
app remember the device for about a week.

1. **The staff idle limit is 7 days**, the same as the absolute limit (`StaffAccounts.idleTtl`). A staff session now
   lasts 7 days from sign-in however rarely it is used; a refresh still rotates the token, and the rotated session keeps
   the family's absolute expiry, so using the app never extends the week. The refresh cookie's `Max-Age` was already the
   absolute 7 days and is unchanged. No migration: `auth_sessions.idle_expires_at` is written by the application, and a
   session open at release keeps its 12 hour idle expiry until its next refresh.
2. **Platform operators are unchanged**: idle 2 hours, absolute 12 hours.
3. **What ends a session at once is unchanged**: sign-out (the family), deactivation, a password reset, an
   administrator's or operator's MFA reset and the step-up lock (every session of the user), and a reused refresh token
   (the family). The authentication filter still checks the session row and the user on every request.
4. **The trade-off.** An unlocked phone left with someone else, or a copied refresh cookie, now stays usable for up to
   7 days instead of 12 idle hours. The mitigations are those of point 3: anyone can sign out, an administrator can
   deactivate a person or reset their sign-in, and a password reset ends every session. The phone's own screen lock is
   the first line, and the sign-in help says so.
5. **Tests**: `SessionLimitsTest` pins both principals' limits; `StaffAuthIT` shows that a session used again after 13
   hours still refreshes without moving the week on, and that one past its 7 days absolute is refused with
   `session_expired`.

## Amendment of 2026-10-28 (issue #647): stay signed in while used, and sign out everywhere

The week of issue #644 still sent a shop owner back to the password every seven days, however often the phone was used. The
owner decided on 28 October 2026 (D71) that a phone in use stays signed in, with a way to sign a lost one out.

1. **Staff: idle 30 days, absolute 90 days** (`StaffAccounts.idleTtl`, `absoluteTtl`). Every refresh rotates the token and
   gives the new row another 30 idle days, so a phone that opens BMS at least once a month stays signed in; the family keeps
   the absolute expiry of its sign-in, so after 90 days the person types the password again, however often they used it. The
   refresh cookie's `Max-Age` follows the absolute limit and is now 90 days. This replaces point 1 of the amendment of issue
   #644. No migration: both expiries are written by the application, and a session open at release keeps its 7 day absolute
   expiry.
2. **Platform operators are unchanged**: idle 2 hours, absolute 12 hours.
3. **Sign out everywhere, for oneself.** `POST /auth/logout-everywhere` (any signed-in staff user) revokes every session of
   the caller, this one included, with `revoked_reason = sign_out`, clears the refresh cookie and is audited
   `core.auth.signed_out_everywhere` with `sessions_ended`. The person menu offers it as Sign out everywhere, after a question;
   with no answer from the server nothing is signed out on the phone either, since only the server can end the other devices.
   It is allowed for a suspended business, like sign-out.
4. **Sign out one staff member's devices.** `POST /users/{user_id}/sign-out` (`core.users.manage`) revokes every session of
   another staff user with `revoked_reason = admin` and is audited `core.user.signed_out_everywhere` with `sessions_ended`,
   by the acting administrator. The person stays active and signs in again with the password; it is for a lost or stolen
   phone. Another administrator's devices only by the Owner (403 `owner_only`, `owner_protected` on the Owner), as every
   other change to an administrator (ADR-062); oneself is refused (422 `cannot_sign_out_self_here`), since the person menu
   does that. An unknown id, another business's user and a person outside the caller's branches are 404 before anything is
   revoked (the branch rule of the reset of a sign-in, ADR-017); someone invited or deactivated is 409, having no session. Not a maker-checker action: like the MFA reset it must work with one administrator.
5. **Both act at once**: the authentication filter checks the session row on every request, so a still-valid access token
   of a signed-out device is refused (`session_revoked`) on its next request, and its refresh cookie too. A refresh now locks
   the user's row before its session row, the order in which every revocation of all of a user's sessions locks (sign out
   everywhere, deactivation, a password or MFA reset), so a refresh running at the same moment either finishes first and its
   new session is revoked, or waits and finds its session revoked; before, a refresh could add a session the revocation did
   not see.
6. **What ends every session is unchanged**: a password reset, deactivation, an MFA reset and the step-up lock. Since issue #1792 each of
   them also stops notifications on the person's devices (`Accounts.endEverywhere`, ADR-050 decision 12c).
7. **The trade-off.** An unlocked phone, or a copied refresh cookie, stays usable for up to 30 idle days and 90 in all, not 7.
   The controls are the phone's screen lock, Sign out everywhere from any other device, an administrator's Sign out their
   devices, deactivation and a new password. The help article "My phone was lost. How do I sign it out?" says so.
8. **Tests**: `SessionLimitsTest` pins both principals' limits; `StaffAuthIT` shows a session used again after 29 days still
   refreshing with its 90 days unmoved and a 90 day cookie, one idle for 30 days refused, one past 90 days refused however
   recently used, Sign out everywhere ending every device (a refreshed session too) and its audit row, and the per-staff
   sign-out with and without the permission, outside the caller's branches, for another business's user and for someone not
   active, and its audit row; `SuspendedTenantInterceptorTest` lets both sign-outs through for a suspended business;
   `TenantOwnerIT` holds the Owner rule; the deactivation, MFA reset and password reset tests
   still show every session ending.

## Amendment of 2026-12-21 (issue #1347): an expired access token is refreshed and the request sent once more, writes included

**Context.** A pilot shop owner, using the app all along, tapped Add supplier in the sheet over Buy stock and was told
"Your session has ended. Sign in again." The session was healthy: a refresh rotation succeeded seconds later and nothing was
revoked. The access token had simply expired. The API client (`frontend/src/api/client.ts`) refreshed and retried only a
`GET`; every other request handed its 401 straight to the screen, which shows `token_expired` and `unauthenticated` as the
session having ended. The refresh itself was already single flight inside one tab (`refreshSession` shares one rotation),
so this was not a rotation race and not reuse: the write never asked for a refresh at all.

**Decision.**

1. **Any request answered 401 outside the sign-in paths is refreshed once and sent once more**, a write as much as a read.
   A 401 comes from the authentication filter, which answers before any controller runs and before any Idempotency-Key is
   recorded, so the first attempt did nothing and sending it again is safe. The copy sent again is taken before the first
   attempt (its body is spent by then), with the same body and the same headers, the `Idempotency-Key` included, and goes
   through the client's own fetch with its deadline (ADR-146). Only once: a second 401 is handed back.
2. **"Your session has ended" only when the refresh is refused.** A refused refresh clears the token and hands the 401
   back, and the screens say so as before. A refresh with no real answer (no network, or the server away) keeps the
   token, and the request reads as not reached, never as an ended session (ADR-222).
3. **Single flight.** Concurrent 401s share the one rotation in flight; a 401 that comes back after another request already
   rotated (the token in memory differs from the one it went out with) is sent again with the new token, with no second
   rotation. Two rotations of one refresh cookie would look like reuse and revoke the family.
4. **A write goes again only under the same person** (issue #852): when the refreshed token is for another subject, or the
   write went out with no token at all, the 401 is handed back and the screen or the outbox decides, as before.
5. **Sell**: a sale refused 401 whose refresh our server also refused is never kept on the phone as saved: the form says to sign in.
   While the refresh is still running after the sale's 8 second wait, or got no real answer, nobody ended the session, so the
   sale stays on the phone under the same key and is recorded once (changed by issue #1456, ADR-222; until then such a sale was
   taken off the phone).
6. **Unchanged:** the sign-in paths, `lending-forms.ts` and `feedback.ts` (their own fetch with the same one refresh), and
   the outbox's own refresh in `sync-engine.ts`, which now rarely sees a 401.

**Consequences.** An expired access token no longer shows as the end of the session, on any write. A write refused 401 is
sent twice in all, never more. A shared entry kept on the phone (`keep-entry.tsx`) whose 401 waits on a refresh past its
8 seconds is kept on the phone under its key like any unanswered entry, and the outbox sends it with its own refresh check.
Watch for: a new 401 from inside a controller would now be sent twice; any such code must not change state before it
answers 401. Two tabs refreshing at the same instant still share one cookie with no lock across tabs (not the cause here;
a revoked family would show it). Unsaved Buy stock and Sell already stay in this tab as a draft across a sign-in
(`usePersistedDraft`); the typed name in the Add a supplier sheet does not, which is a follow-up.

**Tests.** `api/refresh-retry.test.ts` (Add supplier and Save the purchase through the real client both succeed after one
refresh, the purchase with the same Idempotency-Key and body; two concurrent writes, one refresh; a 401 after another
request rotated, no second refresh; a refused refresh shows the sign-in message; one retry only; another person's session
or no token, not sent again; sign-in paths never refreshed), `areas/staff/retail/supplier-expired-token.dom.test.tsx` (the
Add a supplier sheet adds and chooses the supplier with no message, and shows the sign-in message only when the refresh is
refused), `offline/offline-sale.dom.test.tsx` (a 401 with a refused
refresh is never kept and says to sign in; with a slow refresh, or one with no real answer, the sale is kept and recorded once).

## Amendment of 2026-12-21 (issue #1348): back to the screen after a sign-in, one rotation at a time across tabs

**Context.** Since issue #1347 a sign-in in the middle of work happens only when the session really ended. It then opened the
main address, not the form the person was on, and the name typed in the Add a supplier sheet was lost. The review of #1349
also found that two tabs refreshing at the same instant share one refresh cookie with no lock across tabs, that a resend
after a 401 skipped the deploy-gap wording, that the list of keys waiting on a refresh could be cleared by one of two attempts
under the same key, that a write body was copied up to three times, and that two tokens the page cannot read counted as the
same person.

**Decision.**

1. **Back to the screen, same person, this tab.** When the staff shell sends someone to sign-in because the refresh was
   refused, it keeps the screen on show (its path and search) in session storage with the person of the last token this tab
   held (`sentToSignIn`, `auth/return-to.ts`). The end of the sign-in (`openMainAddress`) opens it again only when the person
   who signed in is that person, and only once; anyone else gets the main address, as before. Only paths inside `/staff` are
   kept. An evening link still wins (ADR-204). A sign-out on purpose (`signedOutOnPurpose`) keeps nothing and forgets whose the
   tab was. Buy stock and Sell already keep their draft per person in this tab (`usePersistedDraft`), so the form opens with
   what was typed.
2. **The typed name of an add sheet is kept.** `AddByName` keeps its name in session storage under a key the caller gives,
   which names the person (Buy stock: with the form's draft name; the purchasing forms: the user id and the field). It is
   forgotten once the row is added, on every close of the sheet (Cancel, its X, Escape, the backdrop) and when the sheet
   leaves the screen while the session is alive (a route change). A deliberate sign-out forgets every kept name in the tab
   (`forgetEveryAddName`, issue #1344). It outlives the sheet only when the session ended, and the
   sheet (`useAddInPlace`) opens again with it only on the screen a sign-in just brought the same person back to
   (`backFromSignIn`, ended by the next route change); anywhere else a kept name is stale and forgotten (review of #1350). The
   staff shell sets this policy (`setKeptAddPolicy`), since the kit knows nothing of the session.
3. **One rotation at a time across tabs.** `refreshSession` rotates the cookie under a browser lock (`navigator.locks`,
   `bms.session-refresh`), so the next tab sends the cookie the first was given, an ordinary rotation, never a reuse. The lock is
   held while the rotation is in flight, never longer than 15 seconds, and the rotation call itself is ended after 15 seconds
   too, so the call cannot outlive the lock (a hidden tab aligns a single timer to about a second, so both fire near 15
   seconds); an ended call reads as
   no answer, as a dropped one does. Without the Web Locks API, or when it is refused, the rotation runs as before. A server
   grace window for the previous refresh token was left out here; the amendment of issue #1489 builds one. **Accepted as rare:** a rotation that hung
   past 15 seconds and still reaches the server after another tab has rotated, and used what it got, is a reuse, and the server ends the session
   (the person signs in again); the lock removes the common case, two tabs refreshing together.
4. **A resend meets a deploy like any request.** The resend after a refresh goes through the same deploy-gap rules (ADR-083):
   a 502, 503 or 504 that is not the API's own is worded, and a keyed write is sent once more. The other way round as well: a
   deploy-gap resend that meets an access token that expired during its wait keeps a body, so it is refreshed and sent once
   more, never "Your session has ended" while the session lives (review of #1350).
5. **One copy of a request.** The client takes one copy before sending, shared by the refresh resend and the deploy-gap
   resend, and drops it once the answer shows none is needed; a resend takes a copy of its own only if it may need one.
6. **Waiting keys are no longer counted.** The count told Sell which sale waited on a refresh; Sell keeps such a sale now, so it
   went with issue #1456.
7. **Two unreadable tokens are not the same person**: a write is sent again only when both tokens name the same subject.

**Consequences.** A session that ends mid-work costs a sign-in and nothing else: the screen, its draft and the typed supplier
name come back for that person, and never for another on the same tab. Two tabs no longer revoke the session by refreshing
together, on browsers with the Web Locks API. Watch for: a screen whose draft is not kept per person (`usePersistedDraft`)
still opens empty after the sign-in; a new add sheet keeps its name only when given a `keep` key that names the person.

**Tests.** `areas/staff/retail/sign-in-return.dom.test.tsx` (a refused refresh during Save the purchase, the same person
signs in and Buy stock opens with its line, another person sees none; the kept screen opens once, for its person only, never
after a sign-out on purpose, never outside `/staff`), `areas/staff/retail/supplier-expired-token.dom.test.tsx` (the typed
supplier name comes back in its sheet for the same person only after a sign-in, never by itself; closed by Cancel, its X,
Escape, the backdrop or leaving the screen, it is forgotten and the form opens again with no sheet), `auth/refresh-lock.test.ts`
(the rotation waits on another tab's lock, the lock is never held past its cap, the rotation call ends at the cap, no lock
still rotates), `api/refresh-retry.test.ts` (a resend that meets a 502 is sent once more or worded, a deploy-gap resend that
meets a 401 is refreshed and sent again, a file upload is sent again whole, two unreadable tokens are not the same person, a
key waits while any attempt under it waits).

## Amendment of 2026-12-24 (issue #1489): a refresh whose reply was lost can be sent again

**Context.** In 14 days, 9 sessions of a pilot shop ended as `rotation_reuse`. Time from the last rotation to the
reuse: six under 1 minute, then about 6 minutes, 39 minutes and 2 hours 17 minutes. The server had rotated the token, but the page was reloaded or closed, or the signal dropped, before the
reply arrived. The browser still held the old cookie, sent it again, and the server took it for a stolen one. The browser lock
of issue #1348 cannot help: a page that is gone gives up its lock, and its reply is lost all the same. The amendment of issue
#1348 left a server window out as not needed. That was wrong.

**Decision.**

1. **A rotated token may be sent again while nobody has used its successor.** The successor is then revoked (`reply_lost`) and
   another takes its place, so one successor lives at a time. Used means its refresh token was exchanged, or one request came
   with its access token. From the first use on, the old token is a reuse and ends the family, as before.
2. **The first use is recorded.** The authentication filter sets `first_used_at` on the session row at the first request made
   with its access token, before the request is served: written once per session, not per request (of requests sent together the first writes, the rest
   wait for it and write nothing). When it cannot be written the request is not served. Without it a thief with
   the old cookie could take over a session its owner was working in, unnoticed until the owner's next refresh.
3. **Only the direct predecessor, for one hour, three times.** (Changed on 2026-12-28, issue #1633: three days for staff.) The rotated row names its successor (`replaced_by`); an older token is always a
   reuse. The hour counts from the first rotation, so sending the token again never extends it. Eight of the nine measured cases fall
   within it. One token is accepted again at most three times (`lost_replies`, counted under the row's lock, so requests sent together
   cannot pass it); the next time is a reuse. That bounds the rows a token can write, since `/auth/refresh` has no throttle. Both are second limits: what
   protects the session is point 1. An unused successor means that the old token is still the newest one anybody has worked
   with, no more useful to a thief than before the rotation.
4. **A successor revoked as lost that is presented after all is a reuse.** Its reply did reach somebody, so two holders exist, and
   the family ends.
5. **No limit moves.** The new successor takes the idle expiry of the lost one and the family's absolute expiry. A token past its
   own idle or absolute expiry brings nothing back.
6. **What ends a session still ends it.** Sign-out, sign out everywhere, deactivation, a password reset and an MFA reset revoke the rotated row too,
   which refuses the old token before any of this. A person who is not active, or who now needs a second factor, is refused as at any refresh.
7. **One at a time.** A refresh locks the user's row and then its session row. The first use and the replacement are each one conditional
   `UPDATE` of the successor's row, so only one of them can succeed. Sign-out of one session now locks the user's row first too: a refresh running at the same moment
   could add a session the sign-out did not see.
8. **Audited** as `core.auth.refresh_reply_lost` with the family and, since issue #1636, `seconds_since_rotation` (from the first rotation of that
   token), `address_changed` and `browser_changed`: whether the request differs from the one whose reply was lost. Yes or no only: the
   data never holds the address or the browser itself. A reply really lost comes back soon and unchanged; a phone moving from Wi-Fi to mobile data
   changes its address, and an updated browser its name, so one change alone is no proof of a thief. A reuse stays `core.auth.refresh_token_reused`, written once per family ended.
9. **Platform operators have the same rules** (`platform_sessions`) for five minutes, not an hour (staff: three days since issue #1633): no operator is known to have been
   signed out this way, and their sessions are worth more to a thief.

**Two holders of one cookie.**

| What happens | Result |
|---|---|
| The person works with the new session, the thief sends the old cookie | Reuse: the family ends |
| The thief refreshes first and works, the person sends the old cookie | Reuse: the family ends |
| The thief refreshes first and waits, the person sends the old cookie | The person goes on; what the thief holds is dead, and showing its cookie ends the family |
| The thief sends the old cookie before the person has used the new session | **New.** The thief gets a session; the person's next request is refused, the app refreshes, and that ends the family |
| The person's reply was lost and only the thief sends the old cookie, within the limit | **New.** The thief gets a session until the person next opens the app, which ends the family. The same as a cookie stolen before its rotation |

In the two rows marked new, the thief's attempt ended the family at once before this amendment. Row 4 needs no lost reply, only an answer not used
yet. **The upper bound:** the thief is found out by the person's next request or refresh from that browser. If that browser never comes
back, the thief goes on by ordinary rotation until the family's absolute limit, 90 days from the sign-in for staff and 12 hours for
operators, unless the session is ended another way (sign out everywhere, an administrator, a password reset). That is also the bound for a cookie stolen before its rotation.

**Alternatives.** Accept the old token for some seconds whatever happened to its successor (common, simpler, no migration): it lets a thief
in beside a working session. Give the same successor back: only its hash is stored, and storing the token itself
would be worse than the fault. Have the app confirm each new cookie: one more call that can be lost the same way.
Fix it in the app alone: the cookie is `HttpOnly` and the page that asked is gone.

**What still ends a session.** A reply lost and the app opened again more than an hour later (one of the nine measured cases; three days since issue #1633; five minutes for an operator); a fourth lost reply of one cookie; an old request that reaches the
server after a newer one, when the newer one's answer was already used or is the one replaced; two tabs refreshing together in a browser with no Web Locks API, when the first
has used its session before the second asks; a token rotated by the release before this one.

**Consequences.** Migration `V198` adds `first_used_at`, `replaced_by` and `lost_replies` to both session tables and the reason `reply_lost`.
While two versions of the api run side by side (a deploy or a rollback, ADR-083), the old one records no first use: a session the new one gave out and
that was used only on the old one still looks unused, so the old cookie is accepted until that session's next request to the new one. One
successor lives at a time all the same, and the person's next request finds a thief out. Watch for: how
often `core.auth.refresh_reply_lost` is written, and whether `rotation_reuse` goes on for honest people after an hour (it did: issue #1633, the amendment of 2026-12-28); the
lengths are `StaffAccounts.lostReplyLimit` and `PlatformAccounts.lostReplyLimit`, the cap is `AuthFlow.MAX_LOST_REPLIES`. A new way to authenticate with an access token must go through the filter, or its
use is not recorded.

**Tests.** `LostRefreshReplyIT` (each point and each row of the table but the last, the races of the first use, of the new cookie and of a sign-out against the old cookie, the first use and the sign-out also
with their order fixed by a held lock, a first use that cannot be written, and an operator), `AuthConcurrencyIT` (one token sent 4 times at once leaves one session,
8 times ends the family after the fourth answer), `PasswordResetIT` (a reset after a lost reply), `SessionLimitsTest` (both limits), `StaffAuthIT` (reuse as before).

## Amendment of 2026-12-25 (issue #1537): a renewed token keeps the page on screen

**Context.** The staff shell kept the profile (`GET /me`) by access token. Each renewal, every 15 minutes of use, was a key with
no answer yet, so the shell drew the loader for about 0.4 seconds and built every screen under it again: the keyboard closed, the
place on the page was lost, and what was typed came back only on a form that keeps itself.

**Decision.** The profile is kept by person, the `sub` of the token (`useProfile` in `areas/staff/route.tsx`). A new token of the
same person leaves the page as it is and reads the profile again behind it, once, as each new token did before. Another person is
another key, so nothing of the last one is shown, and `showsFor` still drops the last one's reads first (issue #1393). A token the
page cannot read is its own key, as before.

When the profile then shows other rights (`rereadUnderNewRights` in `offline/read-cache.ts`), the page is told, since it is no longer
built again: with any right lost, every answer read under the old ones is dropped, on screen too, and what is on screen is read
again (an answer can depend on the rights while its key does not, such as all sellers' sales or one's own, ADR-055, ADR-116); with
rights only gained, or a feature of the business switched on or off, it is read again quietly, so a form is never taken away from an owner who has just switched something on.

**Consequences.** Rights changed by an administrator still reach the screen at the next renewal at the latest. A list left open is
no longer read again at each renewal, which was a side effect of building the page again: it is read again as any other, on coming
back to the app, on Refresh and by its own polling. When that read
fails the page goes on with the profile it has, where it showed "Could not load your profile." before; the server checks every
request itself, so an old profile opens nothing. The operator portal (`areas/platform/route.tsx`) still keeps its profile by token.

## Amendment of 2026-12-28 (issue #1633): a lost reply can be sent again for three days

**Context.** After the amendment of issue #1489 one person of a pilot shop was still signed out: the phone lost the reply in the morning and
was opened again 3 hours 39 minutes later. Nobody had used the new session, but the hour had passed. It is the only forced
sign-out in the pilot shops since that amendment. With the case of 2 hours 17 minutes before it, two measured cases fall outside the hour.
A phone in a shop is put away for the night or a weekend, so an hour is the wrong length.

**Decision.** `StaffAccounts.lostReplyLimit` is three days, from one hour. Nothing else moves: only the direct predecessor, only while
its successor was never used, three times at most, counted from the first rotation, never past the token's own idle or absolute
expiry. Platform operators keep five minutes.

**Why it is safe to be longer.** The hour was a second limit. What protects the session is that nobody has used the successor: the old
token is then still the newest one anybody has worked with. Left unrotated, the same token would have been good for up to 30 idle days, so three
days give it less than it had. Checked for the longer time:

- *Rows still there.* No job deletes or prunes session rows, and the application role has no `DELETE` on them; only closing a
  business removes them, all at once. A successor that is missing or already revoked makes the old token a reuse, never good again.
- *Something in between.* Sign-out, sign out everywhere, deactivation, a password reset and an MFA reset revoke the rotated row too,
  however long ago it was rotated. A person not active, or who now needs a second factor, is refused at the refresh itself.
- *Clock.* The rotation, the limit and both expiries are read from the server's clock (`BusinessClock`); the phone's is not used.

**What a thief gains.** Time, in the two rows marked new in the table above and in no other row. With the old cookie of a session whose successor was never used, a thief
gets a session for three days after the rotation, where from the second hour on the attempt ended the family. The person's
next opening of the app still ends it for both, and the upper bound is the same: the family's absolute limit, 90 days from the sign-in,
if that browser never comes back. Such an attempt is audited as `core.auth.refresh_reply_lost`, not as a reuse, until then. Once the
successor has been used, the old cookie ends the family at once, as before.

"Never used" means no request reached the server with it (issue #1636). A phone that did get the new cookie but has worked only offline since
counts as never used too. If the old cookie is used meanwhile, the new one is revoked, and the person is signed out on coming back online; what they
kept offline stays on the phone and is sent after they sign in again.

**Consequences.** Tokens rotated up to three days before the release are covered too. The side by side gap named under issue #1489 (a session used only on a release that
records no first use) now lasts up to three days instead of an hour, still only until that session's next request to the new
release; it needs a rollback to before `V198`. A reply lost and the app opened again after three days still signs the person out. Watch
for `rotation_reuse` for honest people after three days, and for more `core.auth.refresh_reply_lost` than lost replies explain, above all with both the address and the browser changed (issue #1636).

**How to go back.** Set `StaffAccounts.lostReplyLimit` to one hour again and release: no migration, no stored value to change. An old
token past the hour is then a reuse again; a session already given back stays.

**Alternatives.** One day: covers a night, not a weekend. No limit but the token's own expiry: the reasoning above would allow it, but
nothing measured needs it, and a second limit is worth keeping.

**Tests.** `LostRefreshReplyIT` (accepted after 3 hours 39 minutes and 5 minutes before the three days end, refused at three days with
the family ended, an idle and an absolute expiry inside the three days, a thief who comes alone on the second day), `SessionLimitsTest`.

## Amendment of 2026-12-28 (issue #1649): the one-time link opens over the staff list

**Context.** The link is shown once to the administrator, who passes it on; the app sends it to nobody. The staff list showed it in a
box above the search. For a person far down the list on a phone the box opened off screen, under a button that said "Send a new link".
The tap looked as if it did nothing, so it was tapped again, and each new link ended the one before it, also one already passed on.

**Decision.**

1. On the staff list the link opens in the app's own sheet over the page, with the focus on its heading. This holds for a new
   invitation link and for the link of Reset sign-in (ADR-042 decision 9). After a first invitation it stays on its own page.
2. The words say that the app does not send it. Send on WhatsApp is the main button and Copy the link the second. The button on the
   card says "Get a new link".
3. Closing the sheet, by any way including the phone's Back, asks first while the link was neither copied nor opened in WhatsApp,
   since it cannot be shown again. After either it closes at once.
4. What protects the link does not change: it is in the screen's own state only, never in a cache, the storage, the address or a log.
5. While the link is on the screen, copied or not, the app does not update itself (`useUnsavedWork`), so no reload takes it away.
6. The words of a new invitation link say that any link made before has stopped working. When no link could be made, the card of the
   person says why.

**Consequences.** The sheet covers the list, so a second link cannot be made by a tap on a page that seems not to answer. The app knows that
WhatsApp was opened, not that the message was sent. An administrator who writes the link down by hand is asked once more.

**Alternatives.** Scrolling to the box: it can still be passed over, and it moves the list. Sending the link by email or SMS for the
administrator is a separate decision (its cost, and a one-time link leaving by a channel).

**Tests.** `users.dom.test.tsx`, `Sheet.dom.test.tsx`, `layout/invite-link-box.layout.test.ts`.

## Amendment of 2026-12-31 (issue #1539): a server that refuses the tokens it gives out is not asked without end

**Context.** Each 401 renews the sign-in (issue #1347) and each new token reads the profile again (issue #1537). With a server that
refuses the tokens it has just given out (clocks far apart, a wrong key after a release), the two went round without a pause or an end.

**Decision.**

1. The app counts the renewed tokens the server refuses with 401, each token once, and only within a minute of its renewal: refused
   later it has simply ended, as every token does. A request sent again after a renewal and answered, or the profile answered, sets the
   count back to none. No other read does: a server that refuses the profile alone would otherwise never be stopped.
2. After three such tokens in a row the next renewal waits a minute (`RENEWALS_REFUSED_MOST`, `SIGN_IN_PAUSE_MS` in
   `auth/session.ts`). After that one renewal is let through each minute, or at once when the person presses Try again.
3. While it waits a renewal reads as "no answer", never as a refusal (ADR-222): nobody is signed out, and a sale stays on the phone. Only our
   API's own refusal of the refresh cookie ends a session, as before.
4. The staff area says "Your sign-in could not be checked", that the person is still signed in, and offers Try again. The open page stays.
   The platform console says the same while its profile is not there, and offers Try again too when the profile got no answer.
5. An upload and feedback, sent outside the API client, say the same words while it waits, and that it was not sent. When the renewal got no
   answer they say to check the connection. "Your session has ended" stays for a session the server ended.

A slow or missing network never counts: an answer that was lost and a failure of the server (5xx) say nothing about the token. If every
answer after a renewal is lost, nothing is counted and nothing waits; each try then ends with its own lost answer, so it is no endless run.

**Consequences.** The phone recovers by itself within a minute of the server being right again. Until then each open tab renews once a
minute. **Tests.** `refresh-retry.test.ts`, `post-file.test.ts`, and `route.dom.test.tsx` of the staff area and of the platform console.

### Added on 2027-01-01 (issue #1816), after the live check

1. A request sent again with the token just given out and refused once more says the same from the first time, not only once renewing waits: a
   save, an upload and feedback say that the sign-in could not be checked and that it was not sent, and a list that it could not be shown. The
   status stays 401, which the outbox reads as not taken in (code `sign_in_unchecked`). A save that a gateway may have let through on the way
   still says that it may have been saved.
2. While the notice above the page says it, with its own Try again, a list that will be read again by itself shows neither words nor a button.
   Anything else that failed keeps both where it is.
3. Once the wait of point 2 above is over and the server takes the sign-in, the lists and figures on the page that had failed by then are read
   again by themselves (`app/sign-in-back.ts`), each once until it has loaded well since. So a server that takes the profile and refuses the
   lists is not asked for all of them each minute; after that one read they wait for their own Try again. What loaded well is left alone. A
   list refused when no wait came of it (fewer than three refused tokens in a row) keeps its words and its Try again, as any failed list does.

**Tests.** The files above and `sign-in-back.dom.test.tsx`.

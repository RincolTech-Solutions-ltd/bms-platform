# ADR-050: BMS installs as an app, and tells a signed-in person on their own devices when something needs them, by Web Push

## Status

Proposed (owner request, 20 Oct 2026). Builds on ADR-009 (the PWA with vite-plugin-pwa), ADR-024 (the notification outbox),
ADR-036 (a channel of the outbox that answers sent, deferred, unknown or refused), ADR-003 (row-level security), ADR-014 (staff
sessions) and ADR-015 (maker-checker). Does not supersede any of them. The contract is in chapter 7 section 7.11.7, the tables in
chapter 6 section 6.5 (`push_subscriptions`) and the threat model in chapter 8 section 8.2b. The operations note is
`docs/runbooks/push-notifications.md`.

Extended by ADR-057 (issue #412): five everyday notices with per-business switches, a one-tap turn-on card, and two new audiences
(`BranchStaff`, `AnyOf`). No decision here changes.

Amended by ADR-066 (issue #446): the manifest and the iPhone icon of decision 1 now come from the API per host, with the business's
name, colour and logo, and the BMS icons as the fallback. The rest of decision 1 and every other decision stand.

Amended for issue #1520 (owner request, Dec 2026): decision 2a. After the sign-in of staff on a phone or tablet, one full page asked
once a day takes the place of the small card and its 30 days of silence. The card stays on a laptop and on the pages before the sign-in.

Amended for issue #1779 (Dec 2026): decision 12a. The switch and the card are one path, and neither says that turning on failed before the
server's own list has been read.

Amended for issue #1782 (Dec 2026): decision 12b. Off, and Remove on this device, hold after a lost answer and after the app is opened again.

Amended for issue #1792 (Dec 2026): decision 12c. The server remembers a device that was removed, or whose person was signed out everywhere, and
only a tap there turns it on again. Decision 5 stands for an ordinary sign-out.

## Context

The staff app is a PWA (ADR-009) with a service worker, but it was not installable in any way a person would recognise: the manifest
named it "BMS Platform", had one SVG icon and started at `/`, there was no install offer, and an iPhone gave no hint that "Add to
Home Screen" exists. People who run a shop or a loan book keep the phone in their pocket; an app on the home screen that opens
without browser bars is how they use everything else.

The second gap is being told. Things happen in a business that the owner would want to know within a minute and not the next time
they open the app: a sale was voided, a debt was written off by one administrator with nobody to approve it, an approval limit was
raised so that a second person is no longer asked, stock was sent to their branch, an approval is waiting for their decision. Email
is slow and already used for links; SMS costs money and is for members (ADR-036). A browser push notification is free, arrives on the
lock screen and opens the right page. It is also the one channel where a mistake is visible to a bystander: a notification lies on a
locked phone, so what it says must be chosen with that in mind.

Five things had to be decided: how the app becomes installable and how the offer is made, how push is built (a library or the
protocol), who may be pushed to and how a device belongs to a person, which events notify whom, and what a notification may say.

## Decision

1. **Installable.** The manifest says name and short name `BMS`, a fixed `id` and start page `/staff`, standalone display, a theme
   colour, and icons of 192 and 512 pixels and a maskable pair, all PNG (`frontend/public/icons/`, made from the existing icon);
   `index.html` adds the iOS touch icon and the web-app meta tags. The generated service worker loads `public/push-sw.js` with
   `importScripts`, so installing and pushing share one worker and one update.
2. **The offer.** `frontend/src/install/` captures `beforeinstallprompt` when the module loads (it fires once and early) and replays
   it on a tap. The offer (`InstallPrompt`) shows after sign-in under the staff bar, on the sign-in page, on the invitation page where
   the first password is chosen (and after it), and on the forgot and reset password pages. It shows only when this device can
   install: the browser gave a prompt (Android, desktop Chrome and Edge), or it is an iPhone or iPad, where there is no prompt and the
   person is told the steps in Safari: a normal tab rather than a Private one, Share (with what to do when it is hidden, behind the
   toolbar or the ⋯ button), Add to Home Screen, Add. It never shows to someone already running the installed app.
   "Not now" is remembered on this device in `localStorage` for 30 days (per device, not per account, since the question is about the
   device). The staff area also has a permanent control, Notifications and app (`/staff/notifications`), with the install button or
   the steps, whatever was dismissed.
   **2a. One full page for staff on a phone or tablet (issue #1520).** Staff who use BMS in a phone's browser miss what the installed
   app gives, and a small card was waved away for a month. So `InstallPage` covers the screen with one line of why and the one way of
   the browser in hand (`browser.ts`): one tap where the browser gave its prompt; short steps for Safari, for Chrome on an iPhone or
   iPad and for Chrome on Android before its prompt; and for any other browser, or a page opened inside another app, which browser to
   open (Safari or Chrome) with a button that copies the address.
   - It is **not a block**: "Carry on in the browser", Back and Escape close it.
   - It asks **once a calendar day per device**, on the business's calendar (`bms.install.askedOn`), only as Home opens (where a sign-in lands) and before the
     person has touched it. Never on another address, over typed changes, a half made sale, an open sheet, a tour or one about to
     start, a shop's first steps or a two-step set-up, nor while something of the person's is unsent. **Never under the cover of a new
     version** (ADR-088): it waits until the cover has gone. **Never while offline**, and the
     day is not used up then: the new app could not open or sign in without the internet, nor could another browser. A Not now on the
     card of the sign-in pages counts as that day's asking. When Home gives way under it (the set-up checklist) the page goes and the
     day is given back. Where the day cannot be remembered it does not ask. While it is up the app's own update waits (ADR-088).
   - It never shows in the installed app, on a laptop or to a member.
   - **What stays behind is said first.** An app on an iPhone's home screen keeps its own storage, so an unfinished form and entries
     another person left unsent are named on the page, and the person's own unsent entries on the Notifications and app page, with the
     words that they must be finished in this browser. The steps say to sign in once more. Chrome's app on Android shares what Chrome
     keeps, so nothing is said there.
   - **Installed already?** On Android the device remembers an accepted install at once, and the browser confirms it (`appinstalled`);
     the page then says to open BMS from its icon, once a week and not every day, until the browser offers the install again or the
     person cannot find the icon. An iPhone never says, so the page only asks "Do you have the BMS icon
     already?" and claims nothing. `getInstalledRelatedApps` is not used: it needs the manifest to name itself as a related app.
   - The steps follow Apple's iPhone User Guide ("Turn a website into an app in Safari": Share, behind the ⋯ button in the newer
     layout, Add to Home Screen, Edit Actions when it is missing, Open as Web App, Add) and Google's Chrome Help (iPhone: Share at the
     right of the address bar; Android: the three dots, Install and create shortcut, Install). View More is what a pilot phone showed;
     neither guide names it. Chrome on an iPhone older than iOS 16.4 cannot add to the home screen, so there the page names Safari. A
     browser that offered the install itself and was refused (Samsung Internet) keeps its own menu, not a way to Chrome.
3. **Web Push, written on the JDK.** The message encryption (RFC 8291 with the `aes128gcm` coding of RFC 8188, one record) and the
   VAPID proof (RFC 8292, an ES256 token over the push service's origin, valid 12 hours) are about 250 lines in `WebPushCrypto` and
   use only the JDK's EC, ECDH, HMAC and AES-GCM. A library was considered and not taken: the maintained Java ones carry an older
   BouncyCastle and HTTP stack than this build pins, add a dependency to a module that otherwise has none, and the protocol is small
   and has published test vectors, which the unit test uses. The sender is a port (`PushSender`): the real one posts with the JDK's
   HTTP client (redirects never followed, ten second budget); tests use a recording fake, so no test touches a network.
4. **VAPID keys come from the environment**: `BMS_PUSH_VAPID_PUBLIC_KEY`, `BMS_PUSH_VAPID_PRIVATE_KEY` (both unpadded base64url, the
   65 byte point and the 32 byte scalar, made once per environment with `npx web-push generate-vapid-keys`) and `BMS_PUSH_SUBJECT`
   (a `mailto:` or `https:` contact for the push services). They are checked as a pair at start (a mismatch or half-set pair stops
   the application) and never logged. With none set push is off: no channel, no queued row, the settings switch says it is not
   switched on. The dev profile generates an ephemeral pair at every start (`bms.push.ephemeral-keys`, refused when
   `BMS_ENVIRONMENT` is staging or production), and the integration tests do the same with a fake sender. Changing the pair later
   strands every existing subscription (the browser bound it to the old key); the app notices on the next staff page load and
   subscribes again without a new permission question.
5. **A subscription belongs to one user on one device.** Table `push_subscriptions` (migration V68): tenant, user, the endpoint and its SHA-256, the subscription's public key and secret, a short user agent,
   created and last used. Tenant-owned, forced row-level security with the standard policy, composite foreign key to the user. The
   endpoint is the device, so it is unique within the tenant: when a second person turns notifications on from a device the first
   person used, the row moves to them, and the first person stops hearing. A person keeps at most ten devices, the least recently
   used going first. Sign-out removes this device's row on the server (the browser keeps its subscription), and the staff area
   registers the device again, quietly, under whoever is signed in next, but only if that browser already holds a subscription and permission (so a shared device is registered for the next person only after someone on it turned notifications on; a person who never did is never registered without their own tap); turning the switch off removes both, and so does Remove on this device (decision 12b). A device that was removed, or signed out everywhere, is not registered this way (decision 12c).
6. **Routes are the caller's own.** `GET /notifications/push/config`, `GET` and `POST /notifications/push/subscriptions`,
   `POST /notifications/push/subscriptions/unsubscribe`, `DELETE /notifications/push/subscriptions/{device_id}`: all
   `authenticated` for a staff principal with no permission, because the user is the principal and never a parameter. The API
   never returns an endpoint or a key; a device is shown by a label ("Chrome on Android"), when it was added and when it was last
   used. Subscribing and unsubscribing are audited (`core.push.subscribed`, `core.push.unsubscribed`) without the address.
7. **Where a message may be posted is a list.** The endpoint is typed by a browser but sent by whoever calls the API, so it is a
   server-side request forgery risk. It must be `https`, port 443, no credentials, a name and not an address, and a host that is one
   of the known push services or a subdomain of one (Chrome and Edge `fcm.googleapis.com`, Firefox `push.services.mozilla.com`,
   Safari and iOS `push.apple.com`, Windows `notify.windows.com`), or one named in `BMS_PUSH_EXTRA_ENDPOINT_HOSTS`. It is checked
   when a device subscribes and again before every send. The subscription's point is checked to be on the P-256 curve.
8. **A channel of the outbox, with its rules.** `push` is a new channel value (the CHECK widened in V68). A row is addressed
   `user:<id>`, carries its tenant, expires in 12 hours, and is sent by its own 10 second sender (the 30 second general sender would
   also pick it up). The channel sends to every device of the person in a short tenant transaction of its own, outside any
   transaction for the network call: sent when at least one device took it; a device the push service says is gone (404, 410) is
   deleted; a device it rejects for another reason is kept, so a key mismatch can never wipe the devices; every device answering
   with a temporary problem is a clean failure and the outbox retries at its own backoff (1 then 5 minutes) and marks the row
   failed on the third attempt; no device left is refused, never retried. The push service is told a time to live no longer than the
   row's expiry and never more than a day.
9. **Modules publish a notice, they do not call a channel.** `PushNotice` (in the kernel) is an application event published in the
   transaction of the cause; `core.notifications` handles it synchronously inside a savepoint, so a failure of any kind is skipped
   and the business event goes on, and a rolled-back event notifies nobody. An event is an outbox row per person who has a device,
   with the key `push:<template>:<event>:<user>`, so a retried cause never notifies twice. The event, not a call, also keeps the tenancy
   and approvals modules (which `core.notifications` depends on) free of a dependency cycle.
10. **Which events notify whom** (first set):
    - a sale voided: the active holders of `core.settings.manage` (the administrators), except the person who voided it;
    - a debt written off alone: the administrators who are told by email today, with the same people and the same key reference
      (the push rendering reuses the template key `retail.write_off_alone`);
    - an approval limit raised, or two-step sign-in no longer required of every user (the safeguards of FR-IAM-06 and ADR-015 loosened):
      the administrators, except the person who changed it;
    - a stock transfer sent to a branch with the transfer receipt capability: the holders of `retail.stock.transfer` at the
      destination branch, except the sender;
    - an approval waiting: the holders of the action's checker permission at the request's branch, except the maker;
    - a waiting approval that ended because its subject was changed or cancelled (issue #1835): whoever was told that it waits, and the
      maker, each once, except the person who changed it.
11. **A notification says what happened and where to look, nothing more.** The title and body come from a push template per
    key, never carry a name, a phone number, an identity number or an amount (a test fails a template that asks for one), are cut to 80
    and 200 characters, and a tap opens an app route: one leading slash, no scheme, no second slash, else the staff home. The service
    worker enforces the same rule on the page it opens, and always shows a notification for a push it cannot read, because a browser
    requires it.
12. **Asked only on a tap.** The settings switch (Notifications on this device) asks the browser for permission only when it is
    tapped, never when a page loads. A refusal is a state shown in words with where to allow it again, not an
    error. On an iPhone the switch explains that notifications need the app on the home screen first, which is how iOS works.
    **12a. On is the server's word, and so is not on (issue #1779).** An iPhone's owner allowed notifications, the server stored the device,
    and the app said that it had failed: the answer to the request was lost, and a lost answer read as a failure.
    - The switch and the card run the same `enable`: the browser's question first, before anything is awaited, then the server's key, the
      worker, the subscription, and the `POST`.
    - The `POST` is an upsert on the device's address, so with no answer it is sent again, three tries of 8 seconds. With still no answer
      the person's list is read. The list never says an address, so this device is known by the id the server gave when it was stored,
      kept in `localStorage` (`bms.push.device`), or by being the one id that was not in the list before the tap. Only then is it a failure.
    - "On" means that the server lists this device for the person signed in, not only that the browser holds a subscription.
    - A tap waits up to 30 seconds for all that comes before the `POST`, since the first open of an installed app is still installing its
      worker; the phone's question has a minute. After the answer to it the whole ends in about a minute. Looking, the quiet registering
      and sign-out keep their 2 seconds for the worker, and a sign-out in the middle stops the tries, so the next person never gets the device.
    - A failure says what is so, one thing to do, and offers Try again in the same place. What the browser console gets is a code of the
      step and the kind of error (`no_answer:TypeError`), never an address, a key or an error's own text.
    - The list as it was before a failed tap is kept for five minutes, for Try again. After that a device in the list may be another one
      of the same person, turned on since (issue #1782).

    **12b. Off holds (issue #1782).** Turning off told the server first and the browser after it. When the server's answers were lost the
    browser kept its subscription, the page said "not off yet", and the next open registered the device again. Remove deleted the server's row
    only, with the same end.
    - The tap first writes a note on the device (`localStorage` `bms.push.off`), then the browser drops its subscription, then the server is
      told, three tries of 8 seconds. Without a subscription nothing can arrive here, so it is off then, whether the server answered or not.
      It is a failure only when the browser kept the subscription and the server still lists the device or cannot be asked;
      a browser with no worker to ask counts as one that kept it.
    - While the note is there the quiet registering registers nothing: it ends what was left (the browser, the server) and removes the
      note. The note holds the address that the server still has to forget. The browser has dropped that address, so it is dead, and it never
      leaves the device but to our server. Turning on removes the note. A device turned off stays off for the next person on it, as before.
    - Remove on this device is the same as the switch off. Which one this is, is the kept id; where none is kept the device is registered
      once more, which answers with it, and with no answer or a refusal nothing is removed and the page says so. A removal is sent again after a lost
      answer, and "no such device" is then what was asked for.
    - Remove of **another** device, and Sign out everywhere, are decision 12c.
    - Where the quiet registering got no answer or was refused, and no id is kept, the switch does not say Off, which could be false: it asks once more,
      then says that it could not check, with Try again and Turn off on this device there. The second is the way out where the server goes on
      refusing this browser: it does not need the server, and after it other devices can be removed from here again.
    - After a change of the server's key the quiet registering gives the browser 30 seconds to subscribe again, not 2. The 2 seconds for the
      worker stay.
    - The code of a failed turning off or removal keeps its cause (`off:no_answer:TypeError`, `remove:refused:internal_error`).

    **12c. A lost phone is one tap, and the server decides (issue #1792).** A device removed from a laptop registered itself again when BMS was
    opened on it, and Sign out everywhere ended the sessions only, so a lost phone went on showing notifications.
    - Table `push_device_endings` (migration V206) holds one row for each device where notifications ended: the hash of its address, whose it was, and
      `stays_off`. It holds no address and no key, so nothing can be sent from it. The row goes when the device is registered again.
    - `stays_off` is set by Remove of a device and by **whatever ends every session of a person** (ADR-014): Sign out everywhere, an
      administrator who signs their devices out, a new password by a reset, a reset of the second factor, the lock after five wrong
      codes, and switching the person off. One method does both (`Accounts.endEverywhere`), so a new way to end every session cannot forget
      the devices. It covers the devices the person had signed out of before, also the one in hand, which the app signs out just before.
    - The app says `?tapped=true` when a person turned notifications on there just now, and nothing when it registers quietly as it opens. Quiet, a
      device that stays off is refused with 409 `push_device_off`, for whoever is signed in there, since it is about the device. A tap
      ends that. It is in the query because a server of the release before refuses a field it does not know.
    - **An ordinary sign-out is as decision 5 says**: `stays_off` is false, and the next sign-in there turns notifications on again.
    - The Notifications page then says that they stopped here, why, and that a tap on the switch turns them on.
    - **The turn-on card says it too, after the next sign-in**: on Home at once, elsewhere with the next page, since after a new password or five wrong codes the person did nothing that
      they know stops notifications, and would miss the safeguard notices without knowing. In the state `stopped` it is a message and not
      ADR-057's offer: it shows also where the card had turned notifications on before or was refused three times, and in a browser tab.
      Not now hides it for 3 days, each time again, until notifications are on. It keeps away from the Sell screen and from the Notifications
      page, whose switch says the same.
    - **The card never moves a page that is already drawn**, neither as this message nor as the offer. It stands above the page and its
      answer takes seconds, so it could push another request's Approve under the finger. The answer is kept, and the card is drawn together
      with the next page. Home holds links only, so there it comes at once. A page gone back to is as it was left. "Drawn" is the page on the screen
      (`useDrawnPage`), not the address, which changes while the page before can still be tapped. What could not be read, with no internet, is asked
      again when the connection is back and as the next page opens.
    - A request that was on its way takes the person's row, as everything that ends their sessions does, and then finds its session ended.
      A message for several devices asks about each one again just before it is sent there.
    - What the push service had accepted before the tap cannot be called back: a phone that was off can still show it when it comes on, for up to
      the 12 hours the message lives. It holds no name and no amount (decision 11). The help article says so.
    - After a change of the server's key the device gets a new address. The app registers the old one quietly first, and changes it only when the
      server took it, so a device that stays off cannot come back under a new address.
    - **An app of the release before** says nothing of a tap, so its tap on such a device is refused too: never on by mistake. The app updates itself
      as it opens (ADR-088), and turning off and on again there gives the device a new address. A server of the release before may still add
      a row for such a device while both run; the sender and the list leave it out.
    - Rows are not cleaned up: one short row for each device. Those with `stays_off` must stay for as long as the browser there may hold its
      subscription. An old row without it does nothing any more but let the device be stopped later with its person, so one that is some years
      old, or of a person switched off long ago, may go if the table ever needs it.
    - The address is known to the device's own browser only, so turning off by the address ends the row also when it is still the person's
      who used the device before. It takes that person's row before the device, in the order in which Sign out everywhere takes them.
    - Sign-outs and turnings off are counted in the device's storage (`bms.push.endings`), so a window that is still subscribing hears an
      off that was tapped in another one.
13. **Tours.** The Notifications and app page has a page tour (the install control, the switch, the device list), and the welcome tours
    of administrators, sellers and other staff have one step pointing at the Notifications tab.

## Consequences

**Better:**

- A phone shows BMS as an app, and a person hears within a minute of the five things that matter, with a tap that opens the right
  page. Nothing here costs per message.
- A push never touches a business transaction: it is an event handled in a savepoint, a row in the existing outbox with its retry,
  expiry and failed list, and a sender that owns no database connection while it waits on the network.
- The lock-screen text cannot leak a name or an amount by construction, and a stolen subscription address is useless without the
  server's VAPID key, while a forged one cannot make the server call an arbitrary host.
- One device, one person: a shared phone does not keep telling the last user's news to the next.

**Worse:**

- We own about 250 lines of cryptography. They follow two RFCs and are tested against the RFC's worked example and a round trip,
  but a protocol change at a push service would be ours to follow.
- Safari on iOS delivers push only to a web app that is on the home screen (iOS 16.4 and later), so on an iPhone the switch cannot be
  used from the browser tab, and there is no way for the server to know.
- Delivery is the push service's promise, not ours: a phone that is off or has the app's notifications muted hears nothing, and
  the outbox row reads sent because the push service accepted it.
- The allowed push hosts are a list that has to be extended (`BMS_PUSH_EXTRA_ENDPOINT_HOSTS`) when a vendor adds one.

**Watch for:**

- The install steps name buttons Apple and Google move between versions. Check both guides when a new iOS comes out.
- The browser is known by its user agent only. Safari opened inside another app names itself as Safari does, so it is given Safari's
  steps, which may not be there.
- Rotating the VAPID pair: every device resubscribes on its next staff page load, and a device nobody opens stays silent until
  then. Do it outside working hours and tell the owners (runbook).
- A new notice must pass the lock-screen rule: no name, number or amount in its template; the test `everyPushTemplateRendersFromItsPlaceholdersAndFitsALockScreen`
  fails otherwise.
- Who is notified is read from roles at publish time. A person who holds the permission through a role with no branch holds it
  everywhere; a branch-scoped holder is matched by the event's branch.
- `push_device_endings` is not cleaned up: a browser may hold its subscription for years. It is one short row for a device, and goes with the
  business.
- Deactivating a user deletes their devices in the same transaction, and a deactivated user is never selected as a recipient.
  The one notice that reaches a closed branch is `retail.transfer_dispatched`, because a closed branch still receives what is on
  its way; every other branch-scoped notice needs an active branch.
- **Release note:** the manifest `id` moved from `/` to `/staff`. A browser treats a changed `id` as a different app, so a phone
  that installed BMS earlier may show a second BMS icon after this release. Remove the old one; nothing is lost, since the account
  lives on the server.
- The service worker file is loaded by `importScripts`, which a browser may serve from its HTTP cache: the web container serves
  `/push-sw.js` with `Cache-Control: no-cache`, as it does `/sw.js`.

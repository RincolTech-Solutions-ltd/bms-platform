# Runbook: the public page that explains the app

The page is `/about` on every host (issue #1107, ADR-164, FR-TEN-14), linked from the staff sign-in page as "What is this app?".
It needs no sign-in and reads no business data. Its words are the owner's approved wording (D5 on issue #1107); change them only
after the owner approves the new words.

## Turn the demo shop link on or off

Try it yourself, with Open the demo shop to `https://demoshop-bms-staging.rincoltech.com/sign-in` (the demo business of #1106, slug
`demoshop`, #1124), shows only where the host's `/app-config.json` says `"demoLink":"on"`. The web container serves that from its
environment variable `BMS_DEMO_LINK`: `deploy/compose.pi-staging.yml` defaults it to `on`, `deploy/compose.yml` (production) to
`off`. Nothing is rebuilt to change it, and a promoted image shows no demo link on production.

1. Check the demo host answers and is the demo business:

   ```bash
   curl -s https://demoshop-bms-staging.rincoltech.com/api/v1/branding | grep -o '"demo_business":[a-z]*'
   ```

   It must print `"demo_business":true`. If it prints nothing or `false`, turn the link off.
2. To turn it off on staging, add `BMS_DEMO_LINK=off` to `/opt/bms/.env` on the staging host; to turn it back on, remove the line
   (or set `on`). Then recreate the web container the usual way: `deploy.sh` with the tag that is live (`docs/runbooks/deploy.md`).
3. Check what the host serves, and open `/about` on a phone:

   ```bash
   curl -s https://bms-staging.rincoltech.com/app-config.json
   ```

   With the link on it ends `"demoLink":"on"}`, and Try it yourself shows, its button opening the demo shop's sign-in page.

A phone that has the app installed reads `/app-config.json` again when the app starts, and keeps the last answer for when it has no
network.

## Search engines

On the platform host the page may be indexed. On every other host it says `noindex`, so it is never listed once per business.
Check with the browser's developer tools: `<meta name="robots">` in the head of `/about`.

## Videos

See it working shows three help videos through the help's own block (ADR-162). They are the files of the help videos release; if
they are missing the block shows its line and the transcript. See `docs/runbooks/help-videos.md`.

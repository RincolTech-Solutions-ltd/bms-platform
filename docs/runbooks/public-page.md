# Runbook: the public page that explains the app

The page is `/about` on every host (issue #1107, ADR-164, FR-TEN-14), linked from the staff sign-in page as "What is this app?".
It needs no sign-in and reads no business data. Its words are the owner's approved wording (D5 on issue #1107); change them only
after the owner approves the new words.

## Turn the demo shop link on or off

Try it yourself, with Open the demo shop to `https://demoshop-bms-staging.rincoltech.com` (issue #1106), is hidden unless the web
image was built with the build argument `DEMO_LINK=on`. It is off by default in the Dockerfile; the Deploy workflow turns it
on (14 Dec 2026, the demo went live as `demoshop`, #1124). Turn it off there before the first production release.

1. Check the demo host answers and is the demo business:

   ```bash
   curl -s https://demoshop-bms-staging.rincoltech.com/api/v1/branding | grep -o '"demo_business":[a-z]*'
   ```

   It must print `"demo_business":true`. If it prints nothing or `false`, leave the link off.
2. Build the web image with the argument, for example `docker build --build-arg DEMO_LINK=on frontend`, or add
   `DEMO_LINK=on` to the web image's build arguments in the Deploy workflow (`.github/workflows/deploy.yml`) in a reviewed pull
   request.
3. After the deploy, open `/about` on a phone and check Try it yourself shows and its button opens the demo shop.

The image is built once and promoted to production (ADR-006), so a build with the link on shows it on production too. To take the
link down (the demo host is gone or broken), build again without the argument.

## Search engines

On the platform host the page may be indexed. On every other host it says `noindex`, so it is never listed once per business.
Check with the browser's developer tools: `<meta name="robots">` in the head of `/about`.

## Videos

See it working shows three help videos through the help's own block (ADR-162). They are the files of the help videos release; if
they are missing the block shows its line and the transcript. See `docs/runbooks/help-videos.md`.

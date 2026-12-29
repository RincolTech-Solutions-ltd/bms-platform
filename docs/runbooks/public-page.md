# Runbook: the public page that explains the app

The page is `/about` on every host (issue #1107, ADR-164, FR-TEN-14), linked from the staff sign-in page as "What is this app?".
It needs no sign-in, reads no business data and makes no API data call. Like every route, its tab icon, manifest and home-screen
icon are the host's public `/api/v1/branding/app/*` files, so on a business's host they are that business's. Its words are the
owner's approved wording (D5 on issue #1107); change them only after the owner approves the new words.

## Turn the demo shop link on or off

Try it yourself, with Open the demo shop (the demo business of issue #1106, live as `demoshop`, #1124), is a runtime setting of
the web container, not of the build (ADR-164 decision 3, the same way as the hosts, ADR-018). The container serves the variable
`BMS_DEMO_SHOP_URL` from `/opt/bms/.env` in `/app-config.json` as `demoShopUrl`; `deploy/compose.yml` and
`deploy/compose.pi-staging.yml` pass it to `web` with an empty default. The section shows only when the value is an absolute https
URL, and the button opens exactly that URL. Empty, unset or anything else (`on`, `http://...`, a path) hides it.

- **Staging** sets, in `/opt/bms/.env`:

  ```bash
  BMS_DEMO_SHOP_URL=https://demoshop-bms-staging.rincoltech.com/sign-in
  ```

  The `/sign-in` page, not the root, shows the demo login and its one-tap button.
- **Production** leaves it empty (no line, or `BMS_DEMO_SHOP_URL=`). It has no demo business, and the same image is promoted from
  staging (ADR-006), so the setting is the only thing that decides. `deploy.sh` refuses to deploy when `BMS_DEMO_SHOP_URL`
  is set and `BMS_ENVIRONMENT` is anything but `staging`, and records `refused-demo-link` in `history.log`.

Write the value plain, with no quotes or spaces: it is placed inside the JSON of `/app-config.json` as it is.

1. Check the demo host answers and is the demo business:

   ```bash
   curl -s https://demoshop-bms-staging.rincoltech.com/api/v1/branding | grep -o '"demo_business":[a-z]*'
   ```

   It must print `"demo_business":true`. If it prints nothing or `false`, leave the value empty.
2. Set or empty the line in `/opt/bms/.env` (edit as `bms`) and recreate web the usual way (`deploy.sh` with the tag that is live
   now). No new image is needed.
3. Check the container serves it:

   ```bash
   curl -s https://bms-staging.rincoltech.com/app-config.json
   ```

   It must name `"demoShopUrl":"https://demoshop-bms-staging.rincoltech.com/sign-in"` on staging and `"demoShopUrl":""` on
   production.
4. Open `/about` on a phone and check Try it yourself shows (staging) or is absent (production), and that its button opens the
   demo shop's sign-in page.

To take the link down (the demo host is gone or broken), empty the value and recreate web as in step 2.

## Search engines

No address of the app is listed, the platform host's `/about` included: the public website, `https://bms.rincoltech.com`, is the page
to be found (ADR-164, amendment of 29 December 2026). The page stays open to anyone who has its link; `noindex` only keeps it out of
search results. A page listed earlier goes when the search engine reads it again, which can take days or weeks.

Every host sends the header `X-Robots-Tag: noindex, nofollow` on every answer (issues #1620 and #1645,
`docs/sdd/08-security-design.md` section 8.8). It is fixed in the proxy's own configuration, so no setting in `/opt/bms/.env` turns it
on or off. Check it after a release:

```bash
curl -s -o /dev/null -D - https://<tenant host>/sign-in | grep -i x-robots-tag     # noindex, nofollow
curl -s -o /dev/null -D - https://<platform host>/about | grep -i x-robots-tag     # noindex, nofollow
curl -s -D - https://<tenant host>/robots.txt                                      # content-type text/plain, "Allow: /", no Disallow
```

## Videos

See it working shows three help videos through the help's own block (ADR-162). They are the files of the help videos release; if
they are missing the block shows its line and the transcript. See `docs/runbooks/help-videos.md`.

# ADR-161: The app shows its version and build number, and the footer a copyright line

## Status

Accepted (issue #1097, owner ask of 14 Dec 2026; the issue's Decisions section is final). Builds on ADR-088 (the web app knows
its own build: the sha tag `VITE_BMS_BUILD` and the commit time, passed into the web image's build, #576) and on FR-TEN-08 (the
shared shell draws the non-removable Powered-by footer). Adds a nullable column to `feedback_items` (migration `V167`) and three
optional form fields to `POST /feedback`; no permission added, no behaviour change to sales, money or stock.

## Context

The owner asked that the app's version and build number be visible somewhere, and that the footer name Rincol Tech the way
professional products do. Until now the only build id a person could find was the sha tag in the API's `/version`, which has no
order and means nothing to a shop owner. A report sent through in-app feedback carried the server's version, but the phone can
run an older or newer web app than the server for a while (ADR-088), so a report did not say which app the sender was on. The
backend's Maven version is `0.1.0-SNAPSHOT`, a word for developers.

## Decision

1. **Version format.** The version is Semantic Versioning (semver.org) from `frontend/package.json`, pre-1.0 (0.x) while the
   product is in active development, plus a build number that only ever goes up, as Apple's CFBundleVersion and Android's
   versionCode are. It is shown as "Version 0.1.0 (build 412)". Only MAJOR.MINOR.PATCH is read, so the Maven `0.1.0-SNAPSHOT`
   string never shows. A build without the number, a local or a test build, shows "Version 0.1.0 (dev build)", never an empty or
   broken line. The code is `frontend/src/app/about.tsx`.
2. **Build number.** The build number is `github.run_number` of the Deploy workflow (`.github/workflows/deploy.yml`), resolved in
   its `meta` job and passed to the web image as the build argument `BUILD_NUMBER`, which `frontend/Dockerfile` hands to Vite as
   `VITE_BMS_BUILD_NUMBER`, beside `VITE_BMS_BUILD` and `VITE_BMS_BUILT` (#576). GitHub gives every new run of a workflow the next
   number, a push to main and a hand dispatch alike, and keeps the number on a re-run of the same run, which builds the same
   commit, so a later build never has a lower number. The `meta` job refuses a run number that is not a positive whole number,
   so no image is built with a broken one. The sha tag (`sha-xxxxxxx`) stays as the secondary detail for support.
3. **Where it shows.** An About row at the bottom of More and of the settings pages (Business set-up and Retail settings), the
   pattern Slack, WhatsApp and banking apps use: the heading About, the version line, and the sha tag smaller under it when the
   build has one. The sign-in page shows the version line in small quiet text under the form. Every feedback item carries the
   version, the build number and the sha tag (`client_version`, `client_build_number`, `client_sha` on the form); the server keeps
   each only in its own shape, never refuses the send over them, stores them as one line in `feedback_items.client_build`
   ("Version 0.1.0 (build 412), sha-abc1234") and gives it to the operator's feedback list beside the server's own version.
4. **Footer.** The footer keeps the non-removable Powered by and the Rincol Tech logo and adds one quiet line: "© 2026 Rincol Tech
   Solutions Ltd. All rights reserved.", the year taken from the date at run time so it never goes stale. The copyright sign
   only: no ® (only for a registered trademark) and no ™ unless the owner asks. On a business's branded host the line still names
   Rincol Tech Solutions Ltd as the maker of the software, next to Powered by. The footer shows where it already showed (the
   public pages, sign-in among them, More and the settings pages, `showsFooter` of `frontend/src/app/router.tsx`) and never on
   the working screens (Sell, Stock and the rest), which keep their space for work.
5. **Look.** The product UI rules: small text from the size tokens, the neutral muted colour token, no box and no stripe, plain
   words with no dashes, laid out at 360 and 412px with nothing scrolling sideways (`docs/ui-rules.md` rule 46).

## Consequences

**Better:** a report from the shop names the exact app build it came from, and a person can read the version in a place they
already know to look. The footer reads as a finished product's, with a year that is always right.

**Worse:** two version numbers now exist side by side, the web app's semver and the backend's Maven version, and the build number
is the web image's alone; the API still reports only its sha tag on `/version`. A version bump is a hand edit of
`frontend/package.json`.

**Watch for:** the run number restarts only if the Deploy workflow is deleted and made again or renamed into a new workflow file;
if that ever happens, raise the starting point (for example by an offset in the `meta` job) so the number never goes down. A
build made outside the Deploy workflow (`make build`, `docker compose`) shows "(dev build)" by design.

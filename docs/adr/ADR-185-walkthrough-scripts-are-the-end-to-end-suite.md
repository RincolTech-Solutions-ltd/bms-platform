# ADR-185: Walkthrough scripts are the end-to-end suite: mock per pull request, staging nightly, one e2e issue

## Status

Accepted (parent issue #1197, slice issue #1198; the owner's ask of 17 Dec 2026: "walk through the whole app creating such videos
for both the loans modules and the retail/wholesale modules ... all walk through for everything in the app plus the advantage we
get by it being our e2e tests"). Builds on ADR-162 (videos recorded from the app as code) and ADR-183 (the house style and the
recorder as the only way to make a video), and uses the demo business of ADR-163. Frontend and tooling only: no migration, no
endpoint, no permission added.

## Context

The how-to videos are scripts that really tap and type in the app (ADR-183). Until now a script ran only when a video was
recorded, about once a week, so a screen change that broke a step showed late, and the steps checked nothing about the outcome.
The app had no end-to-end tests of whole jobs: the screen tests render one component against the retail mock, and the backend
tests stop at the API. The owner wants a video for every job in the app (retail shops, wholesale and lending), and the same
walkthroughs to be the end-to-end tests. Writing a second, separate end-to-end suite would describe every job twice and the two
would drift.

## Decision

1. **One script, three uses.** A video script (`frontend/src/help/videos/<article>.video.mjs`) is the how-to video, the
   end-to-end test on the mock, and the nightly test on staging. Every job in `docs/ui/walkthrough-map.md` gets one; the map
   says which exist, which seed each needs and its priority (daily jobs first).
2. **Test mode of the driver.** `driver(page, { mode })` runs a script as a test (`mock` or `staging`): no overlay, no voice, no
   recording, pauses cut to 150 ms (only for the screen to settle), typing still key by key at 15 ms (so a check made while
   typing still runs). `d.see(target, what)` is a check: in a video it is one more wait, in a test a check that fails fails the
   step with its words. The runner `walkthrough.mjs` (`npm run walkthrough`, `make walkthrough`) stops a script at the first
   step that cannot find its control (15 s on the mock, 45 s on staging) or whose check fails, and writes the step's number and
   caption, the error and a screenshot to `frontend/walkthrough-results/` (results.json, summary.md, one PNG per failed step).
3. **Mock per pull request.** On every pull request that changes `frontend/src` (and the workflow), the Walkthrough tests
   workflow runs every script on the mock, each on its own fabricated seed, with the recorder's own Vite dev server: no backend,
   no tenant, no secret. A screen change that breaks a video fails the pull request that made it, not the next weekly recording.
4. **Staging nightly.** At 00:30 UTC (03:30 in Kampala, after the demo business's 02:00 reset) and by hand, the workflow runs
   every script that names its `staging` business against `https://<tenant>-bms-staging.rincoltech.com`, signed in with
   `WALKTHROUGH_<TENANT>_LOGIN` and `WALKTHROUGH_<TENANT>_PASSWORD` (GitHub secrets the operator adds; the names are in the
   runbook). The runner refuses any business but the fabricated staging demos (`demoshop`, `retaildemo`, `tradedemo`,
   `lendingdemo`); `demoshop`'s login is public on its sign-in page (ADR-163) and needs no secret. A script with no `staging`
   names why in `stagingSkip` and is listed as skipped. The first-run tour is closed when it shows: on our own demo businesses
   with "Do not show tours again" ticked, saved on that login; never on `demoshop`, whose login every prospect shares. The nightly
   reset puts that login's preferences back (`DemoLoginService` sets them to `{}`), but a run at 03:30 would turn the tour off for
   every visitor of that day, so there the runner only taps "Skip the tour", after each page load.
8. **Pull request code never meets a secret.** The workflow has two jobs. `mock` runs on pull requests (and by hand with target
   mock) with `contents: read` only and no secret. `staging` runs only on the schedule and by hand with target staging, only on
   `main` of this repository (never a pull request or a fork), on a GitHub-hosted runner thrown away after the job; it alone gets
   the logins and `issues: write`. Both check out with `persist-credentials: false`.
5. **Repeatable on the same data.** A staging run never relies on what an earlier run left. A script either works on a business
   reset every night (`demoshop`), or gives every name it makes the run's mark (`d.unique('Baby romper')` is "Baby romper
   d1217k3f" on staging and "Baby romper" in a video), or makes what it needs once and finds it on later nights (the Baby clothes
   category). A script's setup through the mock API (`d.seed`) works on the mock only; a staging setup goes through the screens.
6. **One e2e issue.** A failing night opens one issue labelled `e2e` with the table of failed scripts, their steps and errors, and
   the run's address (the screenshots are in its artifact), or updates the open one (its body and a dated comment). The first
   whole night that passes closes it. Pull requests and mock runs never touch it.
7. **Seeds for every kind of business.** A script names its seed. The first new seed is `clothes-shop`, a fabricated clothes and
   bedding shop (baby clothes, clothes, school uniforms, bedding) whose items come in sizes and colours through the real variants
   feature (ADR-051) and carry made-up photos drawn in code (`pictures.mjs`, flat drawings with no text and no brand, today's one
   photo per item and per size, ADR-053). Wholesale (slice 2) and lending (slice 3) get their own seeds.

## Consequences

**Better:** Every job described once, in the plain words of its video, is tested on each pull request and every night against the
real server. A failure names the step a person would be stuck on, with a picture of the screen. Videos stay recordable, because a
broken step shows the same day. The map shows what is left.

**Worse:** The mock run adds about three minutes to a pull request that touches the screens. A staging run depends on the staging
host and its demo businesses; a staging outage fails the night (the one issue says so). Each staging night adds an item with six
sizes to `retaildemo` (unique names, never cleaned up); the demo business's nightly reset is the model if that grows too much.
Scripts written for the mock seed do not yet run on `demoshop`, whose import writes names in title case and calls its branch Demo
Shop (DS): those scripts say so in `stagingSkip` until slice 4 makes their labels match.

**Watch for:** A script that only taps and never checks passes when the outcome is wrong: end every script with a `d.see` of its
result. Never add a client's business to `STAGING_TENANTS`. Never print a staging password; the workflow passes the secrets
through the environment only.

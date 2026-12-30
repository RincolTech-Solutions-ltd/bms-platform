# Runbook: re-record the help videos

**Requirements:** FR-HLP-16 to FR-HLP-21 (issues #1098, #1197, #1198) · **Decision:** ADR-162 (amends ADR-095), house style ADR-183 and ADR-252,
walkthrough tests ADR-185 ·
**Design:** `docs/ui-rules.md` rule 47, SDD chapter 3 section 3.35.1

The how-to videos at the top of some help articles are recorded from the app by scripts, not by hand. Re-record them whenever a
screen they show changes, so a video never shows an old screen. The recorder is the only way to make one (ADR-183): every video
has the same house style, and that style lives only in `record.mjs`, `driver.mjs` and `frame.mjs`.

## The house style

- **The app is never covered (ADR-252).** The app's screen stands whole in a phone on the brand's near-black (#05090c); the step's
  number and caption stand in a band above it. Nothing is written on the app and nothing is dimmed.
- **One calm blue ring (#00aeef)** round the control in use, cut to its own shape. A "?" is ringed on its small circle, not on its wide tap area. It follows the control and goes just before the tap. No
  red: that is the app's colour for errors.
- **Opening and closing**, about 2 seconds each: the article's own title, spoken, then the outcome in one line (`outcome`).
- **Voice:** Kokoro (the Kokoro-82M model, Apache-2.0, through kokoro-onnx), voice `af_heart`, speed 0.95, offline. The sentences
  of a step are spread over what is done in it, so no silence passes 3 seconds.
- **Real interaction:** the app is really tapped and typed into, letter by letter at about 90 ms a key. A soft mark glides to
  each target and fades as it taps.
- **Frames:** headless Chromium at 412 x 900, device scale 2, DevTools screencast; the finished MP4 is 888 x 2024. Each step lasts
  at least as long as its voice.

## What it uses

- `frontend/src/help/videos/<article>.video.mjs`: one script per video, next to the articles, a list of steps. Each step has
  `caption` (the band's words, 44 letters at most), `say` (the words spoken, in the captions file and the transcript, plain simple
  English, the bold labels of the article), `run` (what is done in the app while they are said, through `driver.mjs`: `tap`,
  `type`, `choose`, `show` to ring controls without a tap, `scrollTo`, `pause`, `hide`) and optionally `after` (a hidden step
  between steps, such as opening another screen with `go`, cut out of the video). Never write "demo", "fabricated", "fake" or
  "mock" in a caption or `say`: the recorder refuses it. Every script has an `outcome`, the closing line (64 letters at most). A step
  that shows an error on purpose (a price that is refused) says so with `meant: /its words/`; any other error on the screen fails the video. A script may have a hidden `setup` that seeds the fabricated shop
  through the mock API (`seed`), `routes(context)` that answers a screen the retail mock does not (the staff list of invite
  someone) with fabricated data in the browser, `seed: 'new-shop'` for a first-day video (the same shop with no item yet) or `seed: 'unnamed-shop'` (one branch still called Head Office, before the Name your shop step), and
  `pending: '<why>'` for a screen that has not shipped (it is skipped unless named on the command line), `seed: 'clothes-shop'`
  for the clothes and bedding shop (items in sizes and colours, with photos drawn in code by `pictures.mjs`), and `staging:
  '<tenant>'` or `stagingSkip: '<why not yet>'` for the nightly walkthrough test (below). `seed: 'wholesaler'` is the
  wholesaler of slice 2 (`retail-mock-wholesaler.ts`: cartons and pieces, Retail and Wholesale price lists, customer groups,
  credit customers, suppliers and orders under way), whose trade part the mock makes through its own API when it starts; its
  scripts share `trade.mjs` (open a screen from the Retail tab, the pickers, a date field, the customer ageing `routes`).
  `seed: 'lending-group'` is the savings and loans group of slice 3: its scripts set `routes: (context) => lendingRoutes(context,
  { setup })` (`lending.mjs`), which answers every lending screen from a fresh copy of the book in `lending-book.mjs` (members,
  loans with their schedules, collateral, savings, investments; `setup(book)` arranges a case first), and share `openFromMore`,
  `loanRow` and `balance`. A lending screen the server does not answer yet gets its answers in its area's `lending-<area>.mjs`.
  `d.see(target, 'what')` is a check:
  end every script with one on its outcome. `d.unique('Baby romper')` is the name in a video and on the mock, and the name with
  the run's mark on staging. `d.photo('romper', 'Blue')` is a made-up PNG for a file input (Choose a photo).
- `frontend/src/help/videos/practice.mjs`: the figures of the server's own reports that a video passes (the dashboard of Retail, Home,
  items by shop), answered for every script on a mock seed. A script's own `routes` win over it.
- `frontend/src/help/videos/frame.mjs`: the phone, the band and the two cards round the app, and the only place with their colours.
- `frontend/src/help/videos/tts.py`: the Kokoro voice, run by the recorder once per video.
- `frontend/src/help/videos/record.mjs`: the recorder. It starts its own Vite dev server on the retail mock with the
  fabricated seed (`frontend/src/api/retail-mock-demo-shop.ts`: the Demo Shop, or `new-shop`); there is no backend, no tenant
  and no secret. The names on the screen are plain shop names (Mango Tree Shop, Main Shop, Back Store), never "demo".
- Output: `frontend/public/help-videos/<article>.mp4`, `.jpg` (poster) and `.vtt` (captions), and the entry in
  `frontend/src/help/videos/manifest.json` (title, length, size, hash, each file's SHA-256, transcript) that the article reads.
- The files are **not in git** (`frontend/public/help-videos/` is ignored; ADR-162 decision 9, issue #1105). They are assets of the
  rolling release `help-videos` of this repository, named `<article>-<version>.<kind>`. `frontend/scripts/help-videos.mjs`
  publishes them (`npm run help:videos:publish`, `make help-videos-publish`) and fetches them (`npm run help:videos:fetch`,
  `make help-videos-fetch`), checking each against the manifest's SHA-256. A file that did not arrive whole is tried 3 times in all, with a
  pause of 5 and then 20 seconds. One request may take 60 seconds and all files together 10 minutes, which for all 195 files takes a line
  of about 3.6 Mbit/s; after that nothing more is asked for. A file that keeps failing, was not reached or is not on the release (404) is named, and the build stops. Files that did
  arrive are kept, so on a slow line run it again. The web image's
  Dockerfile and CI's unit test and build parts fetch them, so Caddy serves `/help-videos/*` from the image as before.

Never point the recorder at a client tenant, a staging or production address, or a browser profile of a real person. It only
ever uses the server it starts itself.

## Tools, once

- Node 20.19 or later and `npm ci` in `frontend/`, then `npx playwright install --only-shell chromium` (headless only).
- Python 3.10 to 3.13 (kokoro-onnx 0.6.1 does not install on 3.14) with Kokoro and the packages it runs on, pinned:
  `python3 -m pip install --require-hashes -r frontend/src/help/videos/tts-requirements.txt`, then `python3 -m pip check` (a
  virtual environment is fine; `python3` on the PATH must import them). The workflow sets up Python 3.12. The lock is made
  from `tts-requirements.in` with uv; the command is in that file.
- ffmpeg with libx264 (Ubuntu: `sudo apt-get install ffmpeg`; macOS: `brew install ffmpeg`).
- The voice model (`kokoro-v1.0.onnx` and `voices-v1.0.bin`, about 350 MB) is downloaded on the first run from the kokoro-onnx
  release on GitHub into `~/.cache/bms-help-videos/kokoro-v1.0` and checked by its SHA-256 (`kokoro-model.json`, which also keys the workflow's model cache). A machine
  that already has the two files sets `HELP_VIDEOS_KOKORO_DIR` to their folder; they are checked the same.
- `HELP_VIDEOS_KEEP_WORK=1` keeps each video's frames and voice files and prints where.

## Re-record

```bash
make help-videos                         # every video
make help-videos VIDEOS=record-a-sale    # one or more, by article id
# or: cd frontend && npm run help:videos -- buy-stock
```

Each video takes about two minutes, so the whole set takes over two hours; the workflow's record job allows 180 minutes, raised
from 45 when the 31st video ran past it and from 90 when slice 3 brought the lending videos (about 70 in all), and needs raising
again as the set grows (`videos.test.ts` checks two minutes a video plus ten). Record only the videos you changed, by id. The recorder prints the length, size and encoding of each one and fails (exit 1) if a video
is not H.264 High, `yuv420p` and AAC, is not 30 to 90 seconds or is over 8 MB. It makes no video at all when a ring is off its control or
over a neighbour, when an error shows that no step meant, or when the page loads for more than 1.5 seconds; it names the step and puts a picture of the
screen in `frontend/help-videos-faults/` (ignored by git; in the workflow's artifact). Then:

1. Watch every video you re-recorded, start to end, with sound: every ring is on the control the words name, the band shows the
   right step, the result shows at the end, and only the made-up shop names and prices appear. Then look at about 30 frames
   spread across it (`ffmpeg -ss <t> -i <video> -frames:v 1 ...` at even times): the control named in the caption is whole on the
   screen, the buttons and pages are called what the caption calls them, no "Loading", no empty page, no "UGX 0" as the main figure,
   no "demo" or "fabricated" anywhere on the screen.
2. Check the encoding: `ffprobe -v error -show_entries stream=codec_name,profile,pix_fmt -of csv=p=0 frontend/public/help-videos/<article>.mp4`
   says `h264,High,yuv420p` and `aac`.
3. Run `cd frontend && npx vitest run src/help/videos src/areas/staff/help`.
4. Publish the new files to the release: `GITHUB_TOKEN=<a token with contents: write> make help-videos-publish` (it uploads only
   the assets the release does not hold yet, and refuses a file that is not the one the manifest names).
5. Commit `manifest.json` (and the scripts). Never commit the `.mp4`, `.jpg` or `.vtt`: git ignores them. CI fetches the files
   the manifest names from the release, so a manifest whose files were not published fails the pull request.

Without the tools, run the **Help videos** workflow (Actions, Run workflow, optionally the article ids, and tick **publish**).
It records, its publish job adds the files to the release, and the `help-videos` artifact holds the videos to watch and the
`manifest.json` to commit. Unticked, it only records. The workflow also runs every Monday, on a GitHub-hosted runner so it
never fails or waits when the self-hosted machine is off, and on a pull request that changes a script, the recorder or the
seed, so a selector broken by a screen change shows within a week. On a GitHub-hosted runner (thrown away after the job) it
installs ffmpeg with apt; on a self-hosted runner it never uses sudo, and the runner's owner installs ffmpeg once.

A re-record adds new assets to the release and changes only the manifest in git, so the history grows by a few kilobytes.
Never delete a release asset that a released build's manifest names: that build could not be rebuilt.

## Add a video

1. Copy a script, name it after the article (`<article>.video.mjs`) and set `article`, `title` and `start` (the first screen).
2. Write steps of a short caption and one or two short sentences each, using the article's bold labels; end on the result; show
   the common mistake where one is often made. Keep it to one task and 30 to 90 seconds.
3. If the shop needs something the seed does not have, add it in `setup` (through the mock API), or to the Demo Shop seed with
   made-up names only.
4. Record it, watch it, publish it and commit the manifest as above. `videos.test.ts` fails until the manifest, the files and
   the script agree (a script not recorded yet is named in its `NOT_YET_RECORDED` list until it is).

## When a script fails

The error names the step (a Playwright locator that timed out). Open the app the way the recorder does to see the screen:

```bash
cd frontend
VITE_DEV_TENANT=demo VITE_RETAIL_MOCK=1 VITE_RETAIL_MOCK_SEED=demo-shop VITE_RETAIL_MOCK_CAPS=units npx vite --port 5174
```

then open http://localhost:5174 at a 412px wide window (`new-shop` or `unnamed-shop` in place of `demo-shop` for a first-day video), follow the steps, and fix the label or the step in the script. The
mock keeps what a video saved only until the page reloads, so a script moves between screens with `go` (no reload).

## Walkthrough tests (end to end)

Every script is also an end-to-end test (ADR-185, the job map `docs/ui/walkthrough-map.md`). The runner
`frontend/src/help/videos/walkthrough.mjs` runs the same steps in headless Chromium with no overlay, no voice and no recording,
pausing only for the screen to settle.

```bash
make walkthrough                                # every script on its mock seed (about 3 minutes)
make walkthrough VIDEOS="record-a-sale"         # some
make walkthrough STAGING=1                      # against the staging demo businesses (needs the logins below)
# or: cd frontend && npm run walkthrough -- [--staging] [article-id ...]
```

**Where it runs.** The **Walkthrough tests** workflow (`.github/workflows/walkthrough-e2e.yml`) runs it on the mock on every pull
request that changes `frontend/src`, and against staging every night at 00:30 UTC (03:30 in Kampala, after the demo business's
reset) and by hand (Actions, Walkthrough tests, Run workflow: target staging or mock, and optionally the article ids). Against
staging a script runs only if it names its business (`staging: 'retaildemo'`); the others are listed as skipped with their
`stagingSkip`. The runner refuses any business but `demoshop`, `retaildemo`, `tradedemo` and `lendingdemo`.

**The logins (GitHub secrets).** The operator adds these repository secrets (Settings, Secrets and variables, Actions); nothing
else holds them and the workflow passes them through the environment only:

| Secret | What |
|---|---|
| `WALKTHROUGH_RETAILDEMO_LOGIN` | Email or phone of a staff login on `retaildemo` that may manage items, sell, buy and count stock (an owner) |
| `WALKTHROUGH_RETAILDEMO_PASSWORD` | Its password |
| `WALKTHROUGH_TRADEDEMO_LOGIN` | The same on `tradedemo`: an owner who may manage price lists, customer accounts, documents and purchasing, and sell (slice 2, wholesale) |
| `WALKTHROUGH_TRADEDEMO_PASSWORD` | Its password |
| `WALKTHROUGH_LENDINGDEMO_LOGIN` | The same on `lendingdemo`, a loan officer who may also approve (used from slice 3, lending) |
| `WALKTHROUGH_LENDINGDEMO_PASSWORD` | Its password |

**tradedemo is not added yet (slice 2, #1213).** The two `WALKTHROUGH_TRADEDEMO_*` secrets are not set, and `tradedemo` holds
other made-up items, customers and orders than the `wholesaler` seed the thirteen wholesale scripts use, so they say so in
`stagingSkip` (`TRADEDEMO_SKIP` in `trade.mjs`) and the nightly run lists them as skipped. To turn them on: (1) make a staff login
on `tradedemo` with the owner's permissions and no two-step sign-in, and add the two secrets; (2) load the wholesaler seed's
items, cartons, price lists, groups, customers, suppliers and orders onto `tradedemo` through the API (names as in
`retail-mock-wholesaler.ts`), and reset or mark them so nights repeat (ADR-185 decision 5); (3) replace a script's `stagingSkip`
with `staging: 'tradedemo'` and run it by hand (Actions, Walkthrough tests, target staging, its id) before the nightly run takes
it. Never print the password; the workflow passes the secrets through the environment only.

**lendingdemo is not added yet (slice 3, #1197).** The two `WALKTHROUGH_LENDINGDEMO_*` secrets are not set, and `lendingdemo`
holds another made-up loan book than the `lending-group` seed the 34 lending scripts use, so they say so in `stagingSkip`
(`LENDINGDEMO_SKIP` in `lending.mjs`). To turn them on: (1) make a staff login on `lendingdemo` with the owner's lending
permissions (as `lendingGroupMe` in `retail-mock.ts`) and no two-step sign-in, and add the two secrets, plus a second login that
approves what the first requests (disbursements, write-offs, renewals); (2) load the seed of `lending-book.mjs` (`LENDING_GROUP`:
branches, members, products, loans) and the savings and investment seeds of `lending-savings.mjs` and `lending-investments.mjs`
onto `lendingdemo` through the API, back-dating the disbursements and repayments by the same days so the arrears read as in the
videos, and reset them nightly or mark new names (ADR-185 decision 5); (3) replace a script's `stagingSkip` with
`staging: 'lendingdemo'` and run it by hand before the nightly run takes it.

`demoshop` needs none: its login is shown on its own sign-in page (ADR-163), and the runner reads it from
`/api/v1/branding`. The login must have no two-step sign-in. When the first-run tour shows, the runner ticks Do not show tours
again on our own demo businesses; on `demoshop`, whose login every prospect shares, it only taps Skip the tour (ADR-185 decision
4), so prospects still get the tour.

The logins are used only by the workflow's `staging` job, which runs on the schedule or by hand, on `main`, on a GitHub-hosted
runner; the `mock` job that runs pull request code has no secret and no write permission (ADR-185 decision 8).

**Repeatable data.** A staging script never relies on an earlier run: `demoshop` is reset every night; on `retaildemo` a script
gives what it makes the run's mark (an item called "Baby Romper d1217k3f": the server writes names in title case), or makes what
it needs once and finds it the next night (the Baby Clothes category, the baby sizes). Each night adds one item with six sizes to
`retaildemo`; clear old ones by hand if the list grows too long.

**How to read a failure.** The run's summary (and `frontend/walkthrough-results/summary.md` locally) is a table: the script, where
it ran, passed, failed or skipped, the failing step's number and caption, and what went wrong:

- `locator.click: Timeout` or `locator.waitFor: Timeout`: the step could not find its control. A label or a screen changed: open
  the screenshot `<article>-step-<n>.png` (in the run's `walkthrough-results-<target>` artifact, or `frontend/walkthrough-results/`
  locally), and fix the script, or the screen if the screen is wrong.
- `the target is not on the screen`, and it passes on a re-run: the step's words matched something that showed and then went
  (most often a toast saying the same name) before the thing meant was there. Point the step at the element itself (the line
  card, the row), with `d.see` on it first, never at bare words with `.first()`, and never raise the wait (issue #1231).
- `check failed: <what>`: the step ran but its outcome is not on the screen (the sale not saved, a count not matching). This is
  most likely an app bug: reproduce it on the screen named and file it.
- `sign in, the first screen or the setup`: the login failed (a wrong or missing secret, the error names it), staging is down, or
  the first screen did not load.

A failing night opens one issue labelled `e2e` (or updates the open one with the new table and a dated comment); the first night
on which every script passes closes it. Fix the script or the app in a pull request that names that issue.

## Size

The videos are about 3 to 5 MB each; keep each under 8 MB (the recorder raises the CRF to get there). The repository's history
grows only by the manifest; the release holds every version of every file (ADR-162 decision 9).

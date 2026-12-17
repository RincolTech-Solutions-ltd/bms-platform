# Runbook: re-record the help videos

**Requirements:** FR-HLP-16 to FR-HLP-19 (issue #1098) · **Decision:** ADR-162 (amends ADR-095), house style ADR-183 ·
**Design:** `docs/ui-rules.md` rule 47, SDD chapter 3 section 3.35.1

The how-to videos at the top of some help articles are recorded from the app by scripts, not by hand. Re-record them whenever a
screen they show changes, so a video never shows an old screen. The recorder is the only way to make one (ADR-183): every video
has the same house style, the one the owner approved on 17 Dec 2026, and that style lives only in `record.mjs` and `driver.mjs`.

## The house style

- **Voice:** Kokoro (the Kokoro-82M model, Apache-2.0, through kokoro-onnx), voice `af_heart`, speed 0.95, offline.
- **Real interaction:** the app is really tapped and typed into, letter by letter at about 110 ms a key. A finger dot glides to
  each target, with a red ripple on every tap.
- **Highlights:** a pulsing red ring (#e0201b) and a spotlight that dims the rest of the screen round the control in use. The
  ring goes at once after each tap.
- **Caption bar:** dark (#111827), a red numbered step badge, the step's short caption. It covers the app's top bar, is right on
  the first frame, moves to the bottom while a full-screen search shows, and only its words fade when the step changes.
- **Frames:** headless Chromium at 412 x 900, device scale 2, DevTools screencast: 824 x 1800 MP4. Each step lasts at least as
  long as its voice.

## What it uses

- `frontend/src/help/videos/<article>.video.mjs`: one script per video, next to the articles, a list of steps. Each step has
  `caption` (the bar's words, 44 letters at most), `say` (the words spoken, in the captions file and the transcript, plain simple
  English, the bold labels of the article), `run` (what is done in the app while they are said, through `driver.mjs`: `tap`,
  `type`, `choose`, `show` to ring controls without a tap, `scrollTo`, `pause`, `hide`) and optionally `after` (a hidden step
  between steps, such as opening another screen with `go`, cut out of the video). Never write "demo", "fabricated", "fake" or
  "mock" in a caption or `say`: the recorder refuses it. A script may have a hidden `setup` that seeds the fabricated shop
  through the mock API (`seed`), `routes(context)` that answers a screen the retail mock does not (the staff list of invite
  someone) with fabricated data in the browser, `seed: 'new-shop'` for a first-day video (the same shop with no item yet) or `seed: 'unnamed-shop'` (one branch still called Head Office, before the Name your shop step), and
  `pending: '<why>'` for a screen that has not shipped (it is skipped unless named on the command line).
- `frontend/src/help/videos/tts.py`: the Kokoro voice, run by the recorder once per video.
- `frontend/src/help/videos/record.mjs`: the recorder. It starts its own Vite dev server on the retail mock with the
  fabricated seed (`frontend/src/api/retail-mock-demo-shop.ts`: the Demo Shop, or `new-shop`); there is no backend, no tenant
  and no secret. The names on the screen are plain shop names (Mango Tree Shop, Main Shop, Back Store), never "demo".
- Output: `frontend/public/help-videos/<article>.mp4`, `.jpg` (poster) and `.vtt` (captions), and the entry in
  `frontend/src/help/videos/manifest.json` (title, length, size, hash, each file's SHA-256, transcript) that the article reads.
- The files are **not in git** (`frontend/public/help-videos/` is ignored; ADR-162 decision 9, issue #1105). They are assets of the
  rolling release `help-videos` of this repository, named `<article>-<version>.<kind>`. `frontend/scripts/help-videos.mjs`
  publishes them (`npm run help:videos:publish`, `make help-videos-publish`) and fetches them (`npm run help:videos:fetch`,
  `make help-videos-fetch`), checking each against the manifest's SHA-256. The web image's Dockerfile and CI's frontend job
  fetch them, so Caddy serves `/help-videos/*` from the image as before.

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

Each video takes about two minutes. The recorder prints the length, size and encoding of each one and fails (exit 1) if a video
is not H.264 High, `yuv420p` and AAC, is not 30 to 90 seconds or is over 8 MB. Then:

1. Watch every video you re-recorded, start to end, with sound: every tap lands on the right place, the caption bar shows the
   right step, the result shows at the end, and only the made-up shop names and prices appear. Then look at about 30 frames
   spread across it (`ffmpeg -ss <t> -i <video> -frames:v 1 ...` at even times): no red ring left on a control the screen has
   moved away from, the caption bar never missing or see-through, no "demo" or "fabricated" anywhere on the screen.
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

## Size

The videos are about 3 to 5 MB each; keep each under 8 MB (the recorder raises the CRF to get there). The repository's history
grows only by the manifest; the release holds every version of every file (ADR-162 decision 9).

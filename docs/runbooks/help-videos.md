# Runbook: re-record the help videos

**Requirements:** FR-HLP-16 to FR-HLP-19 (issue #1098) · **Decision:** ADR-162 (amends ADR-095) ·
**Design:** `docs/ui-rules.md` rule 47, SDD chapter 3 section 3.35.1

The how-to videos at the top of some help articles are recorded from the app by scripts, not by hand. Re-record them whenever a
screen they show changes, so a video never shows an old screen.

## What it uses

- `frontend/src/help/videos/<article>.video.mjs`: one script per video, next to the articles, a list of scenes. Each scene has
  `say` (the words spoken and captioned, plain simple English, the bold labels of the article), `run` (what is done in the app
  while they are said, through `driver.mjs`: `tap`, `type`, `choose`, `scrollTo`, `pause`, `hide`) and optionally `after` (a
  hidden step between scenes, such as opening another screen with `go`, which the crossfade covers). A script may have a
  hidden `setup` that seeds the fabricated shop through the mock API (`seed`), and `routes(context)` that answers a screen the
  retail mock does not (the staff list of invite someone) with fabricated data in the browser.
- `frontend/src/help/videos/record.mjs`: the recorder. It starts its own Vite dev server on the retail mock with the fabricated
  Demo Shop seed (`frontend/src/api/retail-mock-demo-shop.ts`); there is no backend, no tenant and no secret.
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

- Node 20.19 or later and `npm ci` in `frontend/`, then `npx playwright install chromium` (in a Claude cloud session Chromium is
  already there).
- Python 3 with Piper: `python3 -m pip install piper-tts==1.9.1` (a virtual environment is fine; `python3 -m piper` must work).
- ffmpeg with libx264 and libass (Ubuntu: `sudo apt-get install ffmpeg fonts-dejavu-core`).
- The voice is downloaded on the first run from the Piper release on GitHub into `~/.cache/bms-help-videos` and checked by its
  SHA-256 (`VOICE` in `record.mjs`). A host that cannot reach github.com can copy that folder from another machine.

## Re-record

```bash
make help-videos                         # every video
make help-videos VIDEOS=record-a-sale    # one or more, by article id
# or: cd frontend && npm run help:videos -- buy-stock
```

Each video takes about two minutes. The recorder prints the length, size and encoding of each one and fails (exit 1) if a video
is not H.264 High, `yuv420p` and AAC, is not 30 to 90 seconds or is over 8 MB. Then:

1. Watch every video you re-recorded, start to end, with sound: every tap lands on the right place, the captions match the voice,
   the result shows at the end, and only Demo Shop names and made-up prices appear.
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
2. Write scenes of one or two short sentences each, using the article's bold labels; end on the result; show the common mistake
   where one is often made. Keep it to one task and 30 to 90 seconds.
3. If the shop needs something the seed does not have, add it in `setup` (through the mock API), or to the Demo Shop seed with
   made-up names only.
4. Record it, watch it, publish it and commit the manifest as above. `videos.test.ts` fails until the manifest, the files and
   the script agree.

## When a script fails

The error names the step (a Playwright locator that timed out). Open the app the way the recorder does to see the screen:

```bash
cd frontend
VITE_DEV_TENANT=demo VITE_RETAIL_MOCK=1 VITE_RETAIL_MOCK_SEED=demo-shop VITE_RETAIL_MOCK_CAPS=units npx vite --port 5174
```

then open http://localhost:5174 at a 412px wide window, follow the scenes, and fix the label or the step in the script. The
mock keeps what a video saved only until the page reloads, so a script moves between screens with `go` (no reload).

## Size

The videos are about 3 to 6 MB each; keep each under 8 MB (the recorder raises the CRF to get there). The repository's history
grows only by the manifest; the release holds every version of every file (ADR-162 decision 9).

# ADR-162: Help videos are recorded from the app as code, and served outside the offline precache

## Status

Accepted (issue #1098, owner ask of 14 Dec 2026; the issue's Decisions section is the owner's and is not re-decided here). Amends
ADR-095 (the help corpus): an article may have a how-to video at its top. Builds on ADR-150 (the offline shell and the run-time
list of files) and ADR-025 and ADR-049 (tours). Frontend and tooling only: no migration, no endpoint, no permission added. The
first pull request holds the recorder and three videos (record a sale, buy stock, sell packs at their own price) for the owner to
review; later pull requests add the other scenarios in batches. Amended for the second batch (issue #1105, 14 Dec 2026): decision 9
now measures the growth of the repository's history, and the video files left git before that batch. Amended by ADR-183 (issue
#1192, the owner's approval of 17 Dec 2026): decisions 3, 4 and 6 are replaced by its house style (Kokoro voice, real typing and
taps with a finger, red rings and a spotlight, a caption bar over the app's top bar, the DevTools screencast at device scale 2, no
crossfades and no band), decision 2 is partly amended by its decision 10 (the names a viewer reads are plain shop names, not
Demo names, and a second seed, `new-shop`, is the shop on its first day), and the recorder is the only way to make a how-to
video.

## Context

The client walkthrough videos were slideshows of screenshots, made by hand for one business and naming it. They went stale as
soon as a screen changed, could not be shared with another business, and did not show where to tap. The owner asked for generic
how-to videos, one per task, inside the in-app help, that scroll and tap the real screen.

## Decision

1. **Docs as code, re-recorded from the app.** Each video is a script next to its article,
   `frontend/src/help/videos/<article>.video.mjs`: a list of scenes, each with the words said (`say`) and what is done in the app
   while they are said (`run`), and hidden steps between scenes (`after`). `record.mjs` records them; `npm run help:videos`
   (`make help-videos`) re-records every video, so a video never shows an old screen. It runs locally or in the Help videos
   workflow, never against a client tenant and never in the owner's own browser.
2. **A fabricated Demo Shop.** *(Partly amended by ADR-183 decision 10: the names on the screen are now plain shop names.)* The recorder starts its own Vite dev server on the retail mock (the fabricated data path the help
   pictures already use, ADR-095 decision 3) with `VITE_RETAIL_MOCK_SEED=demo-shop`, which swaps the mock's test data for
   `frontend/src/api/retail-mock-demo-shop.ts`, marked FABRICATED: Demo Shop and Demo Store, made-up items, prices, suppliers,
   a customer with a `+2567000000NN` phone and people named Demo Owner and Demo Seller. A production build never holds the mock,
   so it never holds the seed. A video's own setup (a carton unit, the owner's minimum profit) goes through the mock's API in the
   page. The lending videos will use "Demo Savings Group" through `make seed` and `make seed-lending` (ADR-026, ADR-032).
3. **Phone first, real interaction.** *(Replaced by ADR-183.)* Chromium at 412 x 860, light theme, touch, recorded with Playwright video. A tap layer
   added by an init script (`driver.mjs`, pointer events off, outside the app) shows a soft circle gliding to each tap, with a
   short press ripple, then fading; the page scrolls smoothly to the target first; typing goes at about eight letters a second,
   with short pauses. The recording is cut into its scenes and joined with 0.5 s crossfades, so a hidden step (opening another
   screen) never shows as a jump in the middle of an action.
4. **Voice and captions.** *(Replaced by ADR-183.)* Piper, a free open-source neural voice that runs offline on Linux, speaks each sentence in a female
   en_GB voice (`en-gb-southern_english_female-low`, CC BY-SA 4.0, downloaded from the Piper release on GitHub and checked by its
   SHA-256), a little slower than its own pace. No paid API. Each sentence is one caption: burned into a dark band under the
   screen, so it never covers a button, and written to a WebVTT file. A video lasts 30 to 90 seconds and shows one task.
5. **The outcome and the common mistake.** A video ends on the result (the sale saved with its receipt and the sales total, the
   purchase saved, the carton sold at its own price). Where a step is often missed it shows what happens: Buy stock saved with no
   supplier asks for one; a carton price below the owner's minimum profit is refused.
6. **Encoding.** *(Replaced by ADR-183.)* MP4, H.264 High profile, `yuv420p` (yuv444p plays with no picture on Android phones), 30 frames a second, AAC
   mono, `+faststart`, drawn at twice the phone's size (824 x 1920 with the band) so captions stay sharp. The recorder raises the
   CRF until a video is under 8 MB and fails if a video is not High, yuv420p and AAC, or not 30 to 90 seconds. Each video has a
   JPEG poster taken from its outcome.
7. **In the app.** `public/help-videos/<article>.{mp4,jpg,vtt}` (fetched there, decision 9) and
   `frontend/src/help/videos/manifest.json` (title, length, size, a content hash, each file's SHA-256 and the transcript, written by
   the recorder). An article with a video shows it right under its title
   (`HelpVideo`, `areas/staff/help/video.tsx`): the poster, tap to play, inline (`playsInline`), with controls, never autoplay,
   `preload="none"` so nothing loads before the tap, the English captions track (off until turned on, since the captions are
   burned in and would otherwise show twice; there for a person or a screen reader who turns it on), a title, a line with its
   length that says it needs the internet, and the transcript under it. With no network neither the video nor its poster can
   load (neither is saved for offline), so the block shows no player and no empty poster box, only the line that it needs the
   internet and the transcript, which is part of the app (issue #1105). Addresses carry the hash (`?v=`), so a re-recorded video is
   fetched again.
8. **Outside the offline precache.** The videos are static files in their own folder, not `public/help`: the precache holds only
   scripts, styles, pages and `offline-files.json` (ADR-150), and `offline-files.json` names only the help pictures, so neither
   ever holds a video and the app shell does not grow. `videos.test.ts` and `scripts/check-help-precache.mjs` (after the build in
   CI) fail if one does. The web image's Caddy serves `/help-videos/*` with range requests, `.vtt` as `text/vtt`, and never
   through the single-page fallback.
9. **The video files are not in git; the measure is the history.** What limits the videos is the growth of the repository's
   history, not the size of the current set: git keeps every version of a binary for good, recording is timing driven so every
   re-record writes new bytes, and a full set of about 35 videos (about 4 MB each) would add about 150 MB to the public history
   at each re-record. So no MP4, poster or captions file is committed (`frontend/public/help-videos/` is in `.gitignore`; the
   first batch's files were removed from the tree in issue #1105, and the history keeps only that one set, about 13 MB, without
   a rewrite). Each file is an asset of the rolling GitHub release `help-videos` of this repository (no new paid service), named
   `<article>-<version>.<kind>` where version is the hash the addresses already carry; assets are only added, never replaced, so
   an older build still finds its own. `frontend/scripts/help-videos.mjs publish` adds what the recorder wrote (by hand, or the
   Help videos workflow run by hand with publish, whose publish job alone may write); `fetch` downloads every file the manifest
   names and checks it against the manifest's SHA-256. The web image's Dockerfile runs `fetch` before `npm run build`, so the
   files are in `/srv/help-videos` and Caddy serves `/help-videos/*` exactly as before; CI runs it before the
   unit tests and before the build (the parts `frontend-unit` and `frontend-app`, ADR-248), so a manifest naming a file the release does not hold fails the pull request. Git then grows only by the manifest (a
   few kilobytes per re-record). Measure: the history must not grow by more than about 100 KB per re-record of the whole set;
   `videos.test.ts` fails if `.gitignore` stops ignoring the folder.

## Consequences

**Better:** A video shows the screens that ship, taps the real places and is re-made with one command after a screen changes.
It names no business, so every client gets the same help. Captions and a transcript make it usable with no sound and by a
screen reader. The offline shell is unchanged.

**Worse:** The history keeps the first three videos (about 13 MB) for good; later videos live on the release, so a web image
build needs github.com, and a release asset deleted by hand breaks the build that names it (the fetch fails, nothing ships
without its video). Recording takes about two minutes a video
and needs Python, Piper, ffmpeg and Chromium. The low-quality Piper voice is clear but not as natural as a paid one. A video
shows the retail mock's answers, not the server's: a screen whose words come only from the server (Home's figures) is not
filmed until the recorder runs against a seeded local API. The retail mock now sells a line in a pack as the server does
(the pack's price, its pieces off the stock), which the sell packs video needed; the server and the app are unchanged.

**Watch for:** A screen change elsewhere breaks a script's selector. The Help videos workflow runs every Monday (on a GitHub-hosted
runner, free while the repository is public, so it neither fails nor queues when the self-hosted machine is off) as well as on a
pull request that changes a script, so a broken step shows within a week; re-record then. Never delete an asset of the
`help-videos` release that a released build's manifest names. Keep the words in a script the same as the article's bold labels. Do not commit a video recorded
against anything but the Demo Shop seed.

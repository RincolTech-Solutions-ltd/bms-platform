# ADR-183: How-to videos are screen-recorded walkthroughs in one house style, made only by the recorder

## Status

Accepted (issue #1098, slice issue #1192; the owner's approval of 17 Dec 2026 of a screen-recorded walkthrough: "I want all videos
in that quality and style"). Amends ADR-162 decisions 3, 4 and 6 (interaction, voice and captions, encoding) and partly amends
its decision 2 (the fabricated seed keeps its items, prices and stock, and stays fabricated, but the names a viewer reads are plain
shop names, decision 10 below). ADR-162's other decisions (scripts as code next to the articles, the outcome and the common
mistake, the player in the app, outside the offline precache, the files on the help-videos release) stand. ADR-163's demo
business keeps its Demo names: it is openly a demo, and only its items, prices and stock must match the videos' seed. Frontend and tooling only: no migration, no endpoint, no
permission added.

Amended by ADR-252 (issue #1773): decisions 4, 5 and 7 are replaced or changed there. The words stand in a band above the app and
never on it, the ring is one calm blue, nothing is dimmed, and the recorder refuses a video with a ring off its control, an error
or a loading screen.

## Context

The first how-to videos (ADR-162) were recorded with Playwright video at screen resolution, joined scene by scene with crossfades,
with a Piper voice and captions burned into a band under the screen. On 17 Dec 2026 the owner saw a walkthrough recorded another
way for a client (a script outside this repository): the real app typed into letter by letter and tapped, a finger gliding to
each control, a pulsing red ring and a dimmed screen round the control in use, a dark caption bar with a numbered step, sharp
frames, and a natural voice. He asked that every video be made in that quality and style. A video made by hand, or by another
tool, would drift from it.

## Decision

1. **One way to make a how-to video.** Every how-to video of the in-app help is a script next to its article
   (`frontend/src/help/videos/<article>.video.mjs`) recorded by `record.mjs` with the driver `driver.mjs`. No video is made by
   hand, with a screen recorder, from screenshots, or by another tool; the house style lives in the recorder and the driver and is
   never set per video. A change of style is a change of these two files, and every video is then re-recorded.
2. **Steps.** A script is a list of steps. Each step has a short `caption` (44 letters at most, plain words, shown in the bar with
   its number), the words said (`say`, the voice, the captions file and the transcript), and `run`, which uses the app through
   the driver while they are said. `after` is a hidden step between two steps (opening another screen); it is cut out of the
   video. A step lasts at least as long as its voice: 0.4 s before it and 0.6 s after it. A caption or a sentence never says
   "demo", "fabricated", "fake" or "mock"; the recorder refuses such a script (`problemsOf`).
3. **Real interaction.** The app is really tapped and really typed into, letter by letter at about 110 ms a key. A finger dot
   glides to each target, and a red ripple marks every tap. A native select is chosen as a phone shows it, after the same tap.
4. **Highlights.** The control in use gets a pulsing red ring (#e0201b) and a spotlight that dims the rest of the screen. The ring
   and the finger are cleared at once after each tap, so a ring never rests on a spot the screen has moved away from; `show`
   rings controls without a tap, for the viewer to look at, until the step ends.
5. **Caption bar.** A dark bar (#111827) with a red numbered step badge, at the top, covering the app's own top bar (the business
   name and the icons). It is in the page before the first navigation, so the first frame already shows step 1, and a page that
   loads again opens with the caption it had. While a full-screen search shows (its box is at the top) the bar moves to the
   bottom, and back to the top once the search closes. When the step changes only the words fade out and in; the bar itself never
   leaves the screen and never goes see-through.
6. **Inline styles and the Web Animations API only.** The overlay (caption bar, finger, rings, ripple) is plain DOM added by an
   init script, with inline styles and `Element.animate`, because the app's Content-Security-Policy blocks an injected `<style>`.
   It takes no pointer events and is never part of the app.
7. **Frames.** Headless Chromium at 412 x 900 CSS pixels, device scale 2, recorded with the Chrome DevTools screencast: sharp
   JPEG frames at the device's pixels (824 x 1800), each with its own time, each held until the next. Never a headed browser and
   never anyone's own browser.
8. **Voice.** Kokoro, a free open-source neural voice that runs offline (the Kokoro-82M model, Apache-2.0, through kokoro-onnx,
   MIT), voice `af_heart` at speed 0.95, spoken by the small Python helper `tts.py`. The model files are downloaded once from the
   kokoro-onnx release on GitHub and checked by their SHA-256. It replaces Piper: no paid API, nothing sent anywhere.
9. **Encoding and files.** As ADR-162 says, with the band gone: MP4 H.264 High, `yuv420p` (the screencast's full-range JPEG frames
   are converted to the limited range), 30 frames a second, AAC mono, `+faststart`, under 8 MB, 30 to 90 seconds, a JPEG poster of
   the outcome, a WebVTT file with one cue per sentence, the transcript and the SHA-256 of each file in `manifest.json`, the files
   on the help-videos release. The captions track in the app stays off by default, since the caption bar is in the picture.
10. **What the viewer reads is a shop, not a test.** The fabricated seed stays fabricated and says so in its code and its tests,
    but the names on the screen are plain shop names, made up so that they match no real business (Mango Tree Shop, Main Shop,
    Back Store, Bluebird Wholesalers, Amina Owner, Sam Seller), and a receipt carries the seed's shop, seller and the total in
    words. Two more seeds serve the first-day videos (issue #1153): `new-shop`, the same shop on its first day with its shop
    named and no item, and `unnamed-shop`, the business as activation makes it (one branch still called Head Office, no item),
    on which the Name your shop step (ADR-182) stands in front of Retail. A script names its seed (`seed`); the recorder starts
    one server for each.
11. **A script of a screen not shipped yet** carries `pending` (why it waits) and is not recorded until it is dropped, so the
    weekly run never fails on it. The name your shop video waited this way until pull request #1191 (ADR-182) merged; it now
    records on the `unnamed-shop` seed.

## Consequences

**Better:** Every video looks and sounds the same, as the owner approved, and shows exactly where to tap. The frames are twice as
sharp as before, the voice is natural, and the screen gets the full height of the video (no band under it). The step number and
caption let a viewer follow with the sound off.

**Worse:** The Kokoro model is about 350 MB, downloaded once per machine (the workflow caches it). A recording takes about as long
as the video plus its typing, so the whole set takes several minutes more than before. Cutting out a hidden step is a hard cut,
not a crossfade. Videos recorded before this ADR keep the old style until they are re-recorded and published.

**Watch for:** A screen change that moves a control breaks a step (the recorder names it and fails). A full-screen screen other
than the item and supplier pickers that puts its box at the top needs its class added to the driver's full-screen search check.
Keep the caption short enough for one or two lines; check a sheet of frames from each re-recorded video for a stale ring, the
right caption and no "demo" or "fabricated" text before publishing (docs/runbooks/help-videos.md).

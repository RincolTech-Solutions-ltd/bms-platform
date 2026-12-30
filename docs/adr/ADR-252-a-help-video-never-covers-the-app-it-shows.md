# ADR-252: A help video never covers the app it shows, and the recorder refuses one that is not right

## Status

Accepted (issue #1773; the owner's words of 30 Dec 2026: "Please review all your videos and pictures. I hate such slop"). Amends
ADR-183 decision 4 (highlights), decision 5 (caption bar) and decision 7 (frames), and with them the ripple of decision 3 and the
poster of decision 9. Everything else of ADR-183 stands: one recorder, scripts as steps, real taps and typing, the voice, the
files. Frontend and tooling only: no migration, no endpoint, no permission.

## Context

The videos of ADR-183 were made in one style, but the style covered what it should show. The caption bar lay over the app's own
top bar and often over the page's heading. The rest of the screen was dimmed, so a new user could not see where on the page he was.
The ring was the red the app keeps for errors, and it sat half on a neighbour or on a control that had moved. Some scenes showed
"Loading", a red "Not here." box or "UGX 0" as the main figure. Captions named buttons that had since been renamed. Nothing
checked any of this: a person had to see it, and did, after the videos were published.

## Decision

1. **The app is never covered (replaces ADR-183 decision 5).** The recording of the app, all 412 x 900 of it, stands in a plain
   phone frame on the near-black of the Rincol BMS brand (#05090c). The step's number and caption stand in a band above the phone.
   Nothing we write is ever drawn on the app. The picture is 888 x 2024, of which the app fills 93 percent of the width; the help
   player is up to 360 px wide (320 before) and no taller than what shows between the top bar and the tabs, so the band and the
   player's controls are seen together. It is never narrower than 240 px, or its column, because a narrower player loses its play and
   full-screen buttons: on a small phone, one held sideways or at a large zoom it is taller than the screen, and the page scrolls.
   On a phone the app's words are too small to read at that size, so the tap on Play shows the video full screen (issue #1784): the
   iPhone's own player, by leaving out `playsinline`; elsewhere `requestFullscreen` in the same tap, and in the page where it is refused.
2. **One calm blue ring, no red (replaces ADR-183 decision 4).** The control in use gets one still ring in the brand's blue
   (#00aeef), cut to the control's own rounded shape. It is drawn once the scrolling has ended, reads the control's place again on
   every frame and follows it, and goes just before the tap changes the screen. The rest of the screen is not dimmed. A tap is a
   small soft blue mark that fades. Red is the app's own colour for errors, so the videos never use it.
3. **An opening and a closing.** A video opens on its article's own title, spoken, for about two seconds, and the phone slides up.
   It closes on one line, the script's `outcome` (64 letters at most), for about two seconds.
4. **No dead air (amends ADR-183 decision 7).** The sentences of a step are spread over what is done in it. A step that still takes
   longer plays up to two times faster, so no silence passes 3 seconds; a step that needs more is refused, and gets more words or
   less to do. A hidden step stays cut out.
5. **The recorder refuses a video that is not right.** It makes no video, says the step and why, and keeps a picture of the screen
   in `frontend/help-videos-faults/`, when: a ring is off its control, not whole on the screen, partly under something else, or
   over a neighbour's words; an error is on the screen, unless the step says it is what it shows (`meant: /words/`); the page is
   loading or empty for more than 1.5 seconds; or the words of the band, the title or the outcome do not fit. A shorter wait is
   left out of the picture: the screen before it stays until the next one is ready.
6. **Practice data for every screen a video passes.** The reports only the server makes (the dashboard of Retail, Home, items by
   shop) are answered by one shared file, `practice.mjs`, with made-up figures that fit each other. A scene shows no
   "UGX 0" as its main figure where the seed can avoid it.
7. **The style lives in three files:** `record.mjs` (the timing and the checks), `driver.mjs` (the ring and the mark) and
   `frame.mjs` (the phone, the band, the two cards, the colours). A script sets words and steps, never style.

## Consequences

**Better:** The viewer sees the whole screen as it is on his own phone, with its heading, and what to tap on it. Most faults a
viewer would see now stop the recording, so a screen change that breaks a scene shows in the weekly run and not to a customer.

**Worse:** The app is drawn 7 percent smaller than when it filled the picture. A video is about five seconds longer. A recording
fails more often, on purpose, and a script that shows an error on purpose has to say so.

**Watch for:** The checks see what is in the page, not whether the words said fit it: look at six frames or more of every video
before publishing (docs/runbooks/help-videos.md). A new way for the app to say it is loading or could not load needs its words in
`WAITING` or `BROKEN` of `driver.mjs`. Videos recorded before this ADR keep the old style until the new ones are published.

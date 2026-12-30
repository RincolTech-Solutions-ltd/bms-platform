// The picture round the app in every how-to video (issue #1773, ADR-252): a simple phone on the near-black of the Rincol BMS brand,
// with the step's number and words in a band ABOVE the phone, so nothing we add ever covers the app. A video opens on its article's
// own title, the phone slides up into its place, and at the end it slides down again under one line that says the outcome.
//
// The band and the cards are drawn by the recorder's own Chromium in the app's own typeface and saved as pictures (drawParts);
// ffmpeg then lays them round the recording (pictureFilter). This is the only place that knows the sizes and the colours.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FRONTEND = fileURLToPath(new URL('../../../', import.meta.url));

/** The brand's blue and near-black (public/icon.svg). Red is for errors in the app, so the videos never use it. */
export const BLUE = '#00aeef';
export const INK = '#05090c';

/** The app's own picture, 412 x 900 at device scale 2. */
export const APP = { w: 824, h: 1800 };
const BEZEL = 14;
const SIDE = 18;
const BAND = 176;
const FOOT = 20;
/** The whole picture: 888 x 2024, of which the app fills 93 percent of the width, so its text stays large on a phone. */
export const CANVAS = { w: APP.w + 2 * (BEZEL + SIDE), h: BAND + APP.h + 2 * BEZEL + FOOT, band: BAND };
/** How far down the phone stands while a card shows: its top part peeks up from the bottom. */
export const DOWN = 1010;
/** How long the phone takes to slide, and the words of the band to fade, in seconds. */
export const SLIDE = 0.55;
export const FADE = 0.22;

/** A caption of the band: at most two lines on every video. */
export const CAPTION_MAX = 44;
/** The closing line: at most three lines of the card. */
export const OUTCOME_MAX = 64;

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');

function page(body) {
  const font = readFileSync(join(FRONTEND, 'node_modules/@fontsource-variable/open-sans/files/open-sans-latin-wght-normal.woff2')).toString('base64');
  return `<!doctype html><meta charset="utf-8"><style>
    @font-face { font-family: 'Open Sans Variable'; font-weight: 300 800; src: url(data:font/woff2;base64,${font}) format('woff2'); }
    * { box-sizing: border-box; margin: 0; }
    body { background: transparent; color: #fff; font-family: 'Open Sans Variable'; width: ${CANVAS.w}px; }
    #band { width: ${CANVAS.w}px; height: ${BAND}px; display: flex; align-items: center; gap: 26px; padding: 8px 40px 0; }
    #band b { flex: none; width: 74px; height: 74px; border-radius: 50%; background: ${BLUE}; color: ${INK}; font-size: 40px; font-weight: 750;
      display: flex; align-items: center; justify-content: center; font-variant-numeric: tabular-nums; }
    #band span { font-size: 44px; line-height: 1.2; font-weight: 650; text-wrap: balance; }
    .card { width: ${CANVAS.w}px; height: ${DOWN + BAND - 40}px; padding: 84px 64px 0; }
    .mark { display: flex; align-items: center; gap: 24px; font-size: 38px; font-weight: 600; }
    .mark svg { width: 84px; height: 84px; }
    .card h1 { margin-top: 210px; font-size: 80px; line-height: 1.16; font-weight: 720; letter-spacing: -0.015em; text-wrap: balance; }
    .done { margin-top: 190px; width: 104px; height: 104px; display: block; }
    .done + h1 { margin-top: 44px; font-size: 68px; line-height: 1.2; }
    #phone { width: ${CANVAS.w}px; height: ${APP.h + 2 * BEZEL}px; background: ${INK}; position: relative; }
    #phone i { position: absolute; left: ${SIDE}px; top: 0; width: ${APP.w + 2 * BEZEL}px; height: ${APP.h + 2 * BEZEL}px; border-radius: 60px;
      background: #18222b; box-shadow: inset 0 0 0 2px #35434f; }
  </style>${body}`;
}

const mark = () => `<div class="mark">${readFileSync(join(FRONTEND, 'public/icon.svg'), 'utf8')}<span>Rincol BMS</span></div>`;

/**
 * Draws the pictures of one video into `dir`: the phone with a clear window for the app, the band of each step, the opening card
 * with the article's title and the closing card with the outcome. Fails when words do not fit their place, so none is ever cut.
 */
export async function drawParts(browser, { title, captions, outcome }, dir) {
  const context = await browser.newContext({ viewport: { width: CANVAS.w, height: CANVAS.h }, deviceScaleFactor: 1 });
  const tab = await context.newPage();
  const draw = async (body, id, name) => {
    await tab.setContent(page(body));
    await tab.evaluate(() => document.fonts.ready);
    const box = tab.locator(id);
    const over = await box.evaluate((el) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1
      || [...el.querySelectorAll('span')].some((s) => s.getBoundingClientRect().height > 120));
    if (over) throw new Error(`the words do not fit their place: ${name}`);
    const file = join(dir, `${name}.png`);
    await box.screenshot({ path: file, omitBackground: true });
    return file;
  };
  try {
    const bands = [];
    for (const [i, text] of captions.entries()) bands.push(await draw(`<div id="band"><b>${i + 1}</b><span>${esc(text)}</span></div>`, '#band', `band-${i}`));
    const open = await draw(`<div class="card">${mark()}<h1>${esc(title)}</h1></div>`, '.card', 'open');
    const tick = `<svg class="done" viewBox="0 0 48 48"><circle cx="24" cy="24" r="24" fill="${BLUE}"/><path d="M14 25l7 7 14-15" fill="none" stroke="${INK}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    const close = await draw(`<div class="card">${mark()}${tick}<h1>${esc(outcome)}</h1></div>`, '.card', 'close');
    // The phone, with its window cut out: the app shows through it, its corners rounded as a phone's are.
    await tab.setContent(page('<div id="phone"><i></i></div>'));
    const r = 46;
    const { w, h } = APP;
    const x = SIDE + BEZEL;
    const y = BEZEL;
    const all = `M0 0H${CANVAS.w}V${h + 2 * BEZEL}H0Z`;
    const hole = `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
    await tab.evaluate((d) => { document.getElementById('phone').style.clipPath = `path(evenodd, "${d}")`; }, `${all}${hole}`);
    const phone = join(dir, 'phone.png');
    await tab.locator('#phone').screenshot({ path: phone, omitBackground: true });
    return { bands, open, close, phone };
  } finally {
    await context.close();
  }
}

/**
 * The ffmpeg filter that puts the picture together. Input 0 is the recording; from input `first` on come the phone, the opening
 * card, the closing card and one band per step. `opening` and `closing` are the cards' lengths, `marks` each step's start and end
 * in the recording. All colours are written as BT.709, so the brand's blue is the same blue on every screen.
 */
export function pictureFilter({ marks, total, opening, closing, first }) {
  const t = (n) => n.toFixed(3);
  const end = opening + total;
  const length = end + closing;
  const png = `scale=out_color_matrix=bt709:out_range=limited,format=yuva420p`;
  const ease = (from) => `(1-pow(1-min(1,max(0,(t-${t(from)})/${SLIDE})),3))`;
  const up = opening - SLIDE;
  const y = `${BAND}+${DOWN - BAND}*(1-${ease(up)}+${ease(end)})`;
  const out = [
    `[0:v]scale=${APP.w}:${APP.h}:flags=lanczos:in_range=full:in_color_matrix=bt601:out_range=limited:out_color_matrix=bt709,fps=30,format=yuv420p,` +
      `tpad=start_duration=${t(opening)}:start_mode=clone:stop_duration=${t(closing + 1)}:stop_mode=clone,` +
      `pad=${CANVAS.w}:${APP.h + 2 * BEZEL}:${SIDE + BEZEL}:${BEZEL}:color=${INK}[app]`,
    `[${first}:v]${png}[phone]`,
    `[app][phone]overlay=0:0[set]`,
    `color=c=${INK}:s=${CANVAS.w}x${CANVAS.h}:r=30:d=${t(length)},scale=out_color_matrix=bt709:out_range=limited,format=yuv420p[ground]`,
    `[ground][set]overlay=x=0:y='${y}':eval=frame:shortest=1[v0]`,
    `[${first + 1}:v]${png},fade=t=out:st=${t(up)}:d=${t(FADE)}:alpha=1[open]`,
    `[v0][open]overlay=0:0:enable='lt(t,${t(opening)})'[v1]`,
    `[${first + 2}:v]${png},fade=t=in:st=${t(end + 0.2)}:d=0.3:alpha=1[close]`,
    `[v1][close]overlay=0:0:enable='gte(t,${t(end)})'[v2]`,
  ];
  marks.forEach((m, i) => {
    const from = opening + m.start;
    const to = i + 1 < marks.length ? opening + marks[i + 1].start : end;
    out.push(`[${first + 3 + i}:v]${png},fade=t=in:st=${t(from)}:d=${FADE}:alpha=1,fade=t=out:st=${t(to - FADE)}:d=${FADE}:alpha=1[b${i}]`);
    out.push(`[v${i + 2}][b${i}]overlay=0:0:enable='between(t,${t(from)},${t(to)})'[v${i + 3}]`);
  });
  out.push(`[v${marks.length + 2}]format=yuv420p[vout]`);
  return { filter: out, length };
}

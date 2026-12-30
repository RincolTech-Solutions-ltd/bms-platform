// The how-to video recorder (issue #1098, ADR-162, house style of ADR-183 and ADR-252). Re-records the help videos from the current app, so a
// video never shows an old screen, and every video in the one house style in one place (frame.mjs, driver.mjs):
//
//   npm run help:videos [-- article-id ...]      (make help-videos from the repository root)
//
// For each `<article>.video.mjs` next to this file it:
//   1. speaks every sentence of each step with Kokoro, a free open-source neural voice that runs offline (the Kokoro-82M model,
//      Apache-2.0, through kokoro-onnx; voice af_heart at speed 0.95), by the small Python helper tts.py. The model is downloaded
//      once from the kokoro-onnx release on GitHub and checked by its SHA-256;
//   2. starts its own Vite dev server on a fabricated seed (VITE_RETAIL_MOCK_SEED=demo-shop, or the script's `seed`; no backend,
//      no tenant), opens the real app in headless Chromium at 412 x 900, device scale 2, in the light theme, and records it with
//      the Chrome DevTools screencast, sharp frames at the device's pixels, while the steps run. The driver (driver.mjs) really taps
//      and types letter by letter and draws only a calm blue ring and a soft tap mark on the app, and each step lasts at least as
//      long as its voice. A ring off its control, an error on the screen or a long wait makes no video (ADR-252);
//   3. puts the frames in a phone on the brand's near-black, the step's number and words in a band above it (frame.mjs), with a
//      short opening (the article's title) and closing (the outcome), lays the voice under them and encodes MP4 (H.264 High,
//      yuv420p, AAC) under 8 MB, plus a poster and a WebVTT captions file;
//   4. writes public/help-videos/<article>.{mp4,jpg,vtt} and the entry in manifest.json that the help article reads, with each
//      file's SHA-256. The files are not committed: `npm run help:videos:publish` adds them to the help-videos release, which the
//      web image fetches them from (scripts/help-videos.mjs, issue #1105).
//
// Needs Node 20.19 or later, Python 3.10 to 3.13 with `pip install -r tts-requirements.txt`, ffmpeg with libx264, and Chromium for
// Playwright. Never run it against a client tenant: it starts and uses only its own local server (docs/runbooks/help-videos.md).
// This is the only way the how-to videos are made (ADR-183).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { driver, overlayInit } from './driver.mjs';
import { practiceRoutes } from './practice.mjs';
import { CANVAS, CAPTION_MAX, OUTCOME_MAX, SLIDE, drawParts, pictureFilter } from './frame.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const MODEL = JSON.parse(readFileSync(join(HERE, 'kokoro-model.json'), 'utf8'));
const FRONTEND = fileURLToPath(new URL('../../../', import.meta.url));
const OUT = join(FRONTEND, 'public/help-videos');
const MANIFEST = join(HERE, 'manifest.json');
/** A picture of the screen at each fault, to see what is wrong without recording again (git ignores the folder). */
const FAULTS = join(FRONTEND, 'help-videos-faults');

/** The phone: 412 x 900 CSS pixels, drawn at device scale 2, so the app is 824 x 1800 in the video and sharp on a phone. */
export const W = 412;
export const H = 900;
export const SCALE = 2;
/** A step's voice starts this long after the step starts, and the step holds this long after the voice ends. */
export const LEAD = 0.4;
export const TAIL = 0.6;
/** The silence between two sentences of one step, at the least. */
export const GAP = 0.3;
/** A step that takes longer than its words spreads them: at most this much more silence after each sentence, so none passes 3 s. */
export const SPREAD = 1.7;
/** Typing and waiting that is longer still is played faster, at most this much; a step beyond it needs more words or less to do. */
export const FASTEST = 2;
/** The shortest opening (the article's title, spoken) and the closing (the outcome), in seconds. */
export const OPENING = 2;
export const CLOSING = 2.2;
/** A wait of the app up to this long is left out of the picture (the screen before it stays); a longer one fails the video. */
export const LONGEST_WAIT = 1.5;
/** An error that goes sooner than this was never readable. */
const BLINK = 0.25;
/** The browser may send the last frame of a loading screen this long after the page said it was ready. */
const LATE_FRAME = 0.15;
const MAX_BYTES = 8 * 1024 * 1024;

export const VOICE = {
  engine: 'kokoro',
  voice: 'af_heart',
  speed: 0.95,
  // The Kokoro-82M model (Apache-2.0) and its voices, as kokoro-onnx publishes them; the workflow's model cache is keyed on this file.
  files: MODEL.files,
};

/** The business name each fabricated seed shows (the seeds in src/api/retail-mock-*.ts); a seed not named here is the Demo Shop's. */
export const BUSINESS = { 'demo-shop': 'Mango Tree Shop', 'clothes-shop': 'Sunbird Kids and Home', wholesaler: 'Riverside Wholesale Traders', 'lending-group': 'Hillside Savings Group' };

/** Words that never go in a caption or the voice: the viewer is shown a shop, not told it is made up (ADR-183). */
export const UNSAID = /\b(demo|fabricated|fake|mock)\b/i;

const log = (...parts) => console.log('[help-videos]', ...parts);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024, ...opts });
const seconds = (file) => Number(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());

/** The sentences of a step's words: one piece of speech and one WebVTT cue each. */
export function sentences(text) {
  return text.trim().split(/(?<=[.?!])\s+/).filter(Boolean);
}

/** A time as WebVTT writes it, 00:01:02.500. */
export function vttTime(t) {
  const ms = Math.round(t * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}

/** The WebVTT file of a video's cues. */
export function vtt(cues) {
  return `WEBVTT\n\n${cues.map((c, i) => `${i + 1}\n${vttTime(c.start)} --> ${vttTime(c.end)}\n${c.text}\n`).join('\n')}`;
}

/** The title of an article, as its own page shows it: what the opening says. */
export function articleTitle(id) {
  const title = /^title:\s*(.+)$/m.exec(readFileSync(join(HERE, '../articles', `${id}.md`), 'utf8'))?.[1];
  if (!title) throw new Error(`the article ${id} has no title`);
  return title.trim().replace(/^(['"])(.*)\1$/, '$2');
}

/** How long a step lasts at the least: its sentences, with the lead before them, a short silence between and the tail after. */
export function stepLength(lengths) {
  return LEAD + lengths.reduce((a, b) => a + b, 0) + GAP * Math.max(0, lengths.length - 1) + TAIL;
}

/**
 * How a step of `recorded` seconds plays: its length in the video, where each sentence starts in it, and how many times faster its
 * picture runs. The words are spread over the step, so the voice goes with what is done; never more than 3 s of silence. After the
 * `last` step comes the closing, which is silent: its slack goes between its sentences, not after them.
 */
export function pace(recorded, lengths, last = false) {
  const least = stepLength(lengths);
  const slots = last ? lengths.length - 1 : lengths.length;
  const length = Math.min(Math.max(least, recorded), least + SPREAD * slots);
  const more = slots ? (length - least) / slots : 0;
  let at = LEAD;
  const starts = lengths.map((l) => {
    const start = at;
    at += l + GAP + more;
    return start;
  });
  return { length, starts, speed: recorded / length };
}

/** The steps that would have to play more than FASTEST times faster, each in words: such a video is not made. */
export function tooFast(steps, marks, lengths) {
  return marks.flatMap((m, i) => {
    const { speed } = pace(m.end - m.start, lengths[i], i === marks.length - 1);
    return speed > FASTEST ? [`step ${i + 1} (${steps[i].caption}) would play ${speed.toFixed(1)} times faster: it has too much to do for its words`] : [];
  });
}

/** Moves each frame to where its step plays: `from` and `to` are the steps' starts and ends in the recording and in the video. */
export function retime(frames, from, to) {
  const map = (t) => {
    const i = Math.max(0, from.findLastIndex((m) => m.start <= t));
    const share = Math.min(1, Math.max(0, (t - from[i].start) / (from[i].end - from[i].start)));
    return to[i].start + share * (to[i].end - to[i].start);
  };
  return frames.map((f) => ({ file: f.file, start: map(f.start), seconds: map(f.start + f.seconds) - map(f.start) })).filter((f) => f.seconds > 0.0005);
}

/**
 * What the overlay said of the screen (`said`: the time and waiting, error or ready) as spans, the last one open until `end`. A
 * span of the same kind that goes on under other words is one span.
 */
export function spans(said, end) {
  const out = [];
  for (const [i, s] of said.entries()) {
    if (s.kind === 'ready') continue;
    const to = said[i + 1]?.at ?? end;
    const last = out.at(-1);
    if (last && last.kind === s.kind && s.kind === 'waiting' && last.to === s.at) last.to = to;
    else out.push({ from: s.at, to, kind: s.kind, what: s.what });
  }
  return out;
}

/**
 * The screencast's frames on the video's timeline. The browser sends a frame only when the screen changes, each with its own wall
 * time, so each frame holds until the next one. A hidden step between two steps (`after`) is cut out: its frames are dropped and
 * the frames after it move back by its length. A frame of a screen that was still loading (`waits`) is dropped too, and the picture
 * before it stays until the screen is ready. Returns each kept frame with its start and length in seconds, the first from 0.
 */
export function timeline(frames, pauses, t0, total, waits = []) {
  const cutBefore = (ts) => pauses.reduce((sum, p) => sum + (p.to <= ts ? p.to - p.from : 0), 0);
  // The frame of a loading screen may come just after the page said it was ready; it goes too when the ready one follows it.
  const late = (f, i) => waits.some((w) => f.ts >= w.to && f.ts < w.to + LATE_FRAME) && (frames[i + 1]?.ts ?? Infinity) < f.ts + 2 * LATE_FRAME;
  const kept = frames
    .filter((f, i) => !pauses.some((p) => f.ts > p.from && f.ts < p.to) && !waits.some((w) => f.ts >= w.from && f.ts < w.to) && !late(f, i))
    .map((f) => ({ ...f, at: f.ts - t0 - cutBefore(f.ts) }))
    .sort((a, b) => a.at - b.at);
  // A frame from before the first step (the page settling) is the first picture, shown from 0.
  const last = kept.findLastIndex((f) => f.at <= 0);
  const shown = last > 0 ? kept.slice(last) : kept;
  return shown
    .map((f, i) => {
      const start = i === 0 ? 0 : Math.max(0, f.at);
      const end = i + 1 < shown.length ? Math.max(0, shown[i + 1].at) : total;
      return { file: f.file, start, seconds: end - start };
    })
    .filter((f) => f.seconds > 0);
}

/** What is wrong with a video script, if anything: every step needs a short caption and the words said, in plain words. */
export function problemsOf(script) {
  const problems = [];
  if (!script.article || !script.title || !script.start) problems.push('article, title and start are needed');
  if (!script.outcome) problems.push('the outcome is needed: the closing line');
  if (script.outcome && script.outcome.length > OUTCOME_MAX) problems.push(`the outcome is longer than ${OUTCOME_MAX} letters`);
  if (UNSAID.test(script.outcome ?? '') || /[\u2013\u2014]/.test(script.outcome ?? '')) problems.push('the outcome: plain words, no long dashes');
  if (!Array.isArray(script.steps) || script.steps.length === 0) problems.push('no steps');
  for (const [i, step] of (script.steps ?? []).entries()) {
    const n = `step ${i + 1}`;
    if (!step.caption || !step.say) problems.push(`${n}: caption and say are both needed`);
    if (typeof step.run !== 'function') problems.push(`${n}: run is needed`);
    if (step.caption && step.caption.length > CAPTION_MAX) problems.push(`${n}: the caption is longer than ${CAPTION_MAX} letters`);
    if (UNSAID.test(`${step.caption ?? ''} ${step.say ?? ''}`)) problems.push(`${n}: never say demo, fabricated, fake or mock`);
    if (/[\u2013\u2014]/.test(`${step.caption ?? ''} ${step.say ?? ''}`)) problems.push(`${n}: no long dashes`);
  }
  return problems;
}

const sha256 = (file) =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file).on('data', (b) => hash.update(b)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
  });

/**
 * The Kokoro model, downloaded once into the cache and checked by its SHA-256. HELP_VIDEOS_KOKORO_DIR names a folder that already
 * holds the two files (a machine that cannot reach github.com, or one that has them for another tool); they are checked the same.
 */
async function voiceModel() {
  const dir = process.env.HELP_VIDEOS_KOKORO_DIR ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'bms-help-videos', 'kokoro-v1.0');
  mkdirSync(dir, { recursive: true });
  for (const f of VOICE.files) {
    const file = join(dir, f.name);
    if (!existsSync(file)) {
      log('downloading the voice', f.url);
      run('curl', ['-sSfL', '--retry', '3', '-o', `${file}.part`, f.url]);
      renameSync(`${file}.part`, file);
    }
    const sum = await sha256(file);
    if (sum !== f.sha256) {
      // A bad or cut download is removed, so the next run downloads it again rather than failing on it for good.
      if (!process.env.HELP_VIDEOS_KOKORO_DIR) rmSync(file, { force: true });
      throw new Error(`${file} has SHA-256 ${sum}, not ${f.sha256}`);
    }
  }
  return dir;
}

/** The voice of a video: one WAV and its length for each sentence of the title and of each step. One Python run speaks them all. */
function voiceOver(model, title, script, work) {
  const said = [[title], ...script.steps.map((step) => sentences(step.say))].flatMap((texts, i) => texts.map((text, j) => ({ part: i, text, file: join(work, `s${i}-${j}.wav`) })));
  const lengths = JSON.parse(
    run('python3', [join(HERE, 'tts.py'), model], {
      input: JSON.stringify(said.map(({ text, file }) => ({ text, file }))),
      env: { ...process.env, HELP_VIDEO_VOICE: VOICE.voice, HELP_VIDEO_SPEED: String(VOICE.speed) },
    }).toString(),
  );
  const parts = [[], ...script.steps.map(() => [])];
  said.forEach((p, k) => parts[p.part].push({ text: p.text, file: p.file, length: lengths[k] }));
  return { title: parts[0][0], steps: parts.slice(1) };
}

/** Starts the app on a fabricated seed: a Vite dev server of its own, on the retail mock, with no backend. */
export async function startApp(seed) {
  Object.assign(process.env, { VITE_DEV_TENANT: 'demo', VITE_RETAIL_MOCK: '1', VITE_RETAIL_MOCK_SEED: seed, VITE_RETAIL_MOCK_CAPS: 'units' });
  const { createServer } = await import('vite');
  const server = await createServer({ root: FRONTEND, configFile: join(FRONTEND, 'vite.config.ts'), server: { port: 5199, strictPort: false }, logLevel: 'warn' });
  await server.listen();
  const url = server.resolvedUrls?.local?.[0]?.replace(/\/$/, '') ?? 'http://localhost:5199';
  return { url, close: () => server.close() };
}

/**
 * A phone-sized browser context as every video and walkthrough test uses: 412 x 900, device scale 2, touch, the light theme, and
 * no question about the phone's position. On the mock (`mock`, the default) no backend runs: a call the retail mock does not
 * answer is answered empty in the browser, never sent anywhere, and the script's own `routes` answer screens the mock does not.
 * Against staging (walkthrough tests, ADR-185) nothing is answered in the browser: the real server answers every call.
 */
export async function openContext(browser, script, { mock = true, overlay = true } = {}) {
  const context = await browser.newContext({
    viewport: { width: W, height: H },
    deviceScaleFactor: SCALE,
    isMobile: true,
    hasTouch: true,
    colorScheme: 'light',
    locale: 'en-GB',
    timezoneId: 'Africa/Kampala',
  });
  // The app's light theme and no question about the phone's position.
  await context.addInitScript(() => {
    try {
      localStorage.setItem('bms.theme', 'light');
      localStorage.setItem('bms.entry-location', 'no');
      // The development build mounts each part twice, which takes a photo's preview away before it shows; the built app does not.
      URL.revokeObjectURL = () => undefined;
    } catch {
      // A page that keeps nothing still records; the questions then show.
    }
  });
  // A walkthrough test draws no overlay: it runs the app as it is.
  if (overlay) await context.addInitScript(overlayInit());
  if (!mock) return context;
  // No backend runs: a call the retail mock does not answer (Ask BMS) is answered empty, never sent anywhere.
  await context.route(/\/api\/v1\//, (route) => route.fulfill({ status: 404, json: { code: 'not_found', detail: 'Not here.' } }));
  // The server's own reports a video passes (the dashboard of Retail, Home, leaks) show made-up figures, not zeros or an error box.
  await practiceRoutes(context, script.seed);
  // An item's stock level is the server's alone; the seed sets none, so the item page shows no error box in a video.
  await context.route(/\/api\/v1\/retail\/products\/[^/]+\/stock-minimum$/, (route) =>
    route.fulfill({ json: { product_id: route.request().url().split('/').at(-2), branches: [], can_set_every_branch: true } }));
  // The lending-group seed is a lending business (issue #1256): its branding names the lending module, every other seed's retail.
  await context.route('**/api/v1/branding', (route) =>
    route.fulfill({ json: { display_name: BUSINESS[script.seed] ?? BUSINESS['demo-shop'], modules: script.seed === 'lending-group' ? ['lending'] : ['retail'] } }));
  // A screen whose data is not the retail mock's (the staff list) is answered by the script's own fabricated routes.
  if (script.routes) await script.routes(context);
  return context;
}

/** Records one video's steps: its frames on the timeline, each step's start and end on it, and the length. */
async function record(browser, base, script, voices, work) {
  const context = await openContext(browser, script);
  // What the overlay sees of the screen: loading, an error, ready again, each with its time.
  const said = [];
  await context.exposeBinding('__wtSay', (_source, m) => { said.push(m); });
  const page = await context.newPage();
  // A cold dev server bundles and serves hundreds of modules on the first load, so loading a page may take a minute.
  page.setDefaultNavigationTimeout(60000);
  page.setDefaultTimeout(60000);
  const d = driver(page);
  try {
    await page.goto(base + script.start);
    await page.waitForLoadState('networkidle');
    if (script.setup) await script.setup(d);
    await d.ready();
  } catch (e) {
    await context.close();
    return { frames: [], marks: [], total: 0, failures: [`the first screen or the setup: ${String(e.message ?? e).split('\n')[0]}`] };
  }
  // From here a step that cannot find its control fails within 15 s, not after a minute, and the video is not made. 15 s leaves
  // room for a screen the cold dev server has not served yet.
  page.setDefaultTimeout(15000);
  await d.pause(800);

  // Sharp frames straight from the browser, at the device's pixels, each with its own time.
  const cdp = await context.newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', (ev) => {
    const file = join(work, `f${String(frames.length).padStart(5, '0')}.jpg`);
    writeFileSync(file, Buffer.from(ev.data, 'base64'));
    frames.push({ ts: ev.metadata.timestamp, file });
    cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => undefined);
  });
  const cast = () => cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: W * SCALE, maxHeight: H * SCALE, everyNthFrame: 1 });
  const wall = () => Date.now() / 1000;
  const pauses = [];
  const t0 = wall();
  const now = () => wall() - t0 - pauses.reduce((s, p) => s + (p.to - p.from), 0);
  await cast();
  const marks = [];
  const failures = [];
  const picture = async (n) => {
    const file = join(FAULTS, `${script.article}-step-${n}.png`);
    mkdirSync(FAULTS, { recursive: true });
    await page.screenshot({ path: file }).catch(() => undefined);
    return file;
  };
  for (const [i, step] of script.steps.entries()) {
    const start = now();
    // The band above the phone changes its words first; then the hand moves.
    await d.pause(i > 0 ? 350 : 500);
    try {
      await step.run(d);
      await d.check();
    } catch (e) {
      const shot = await picture(i + 1);
      failures.push(`step ${i + 1} (${step.caption}): ${String(e.message ?? e).split('\n')[0]} (screen: ${shot})`);
      marks.push({ start, end: now() });
      break;
    }
    // A ring off its control or over a neighbour shows the viewer the wrong thing: the video is not made that way.
    const wrong = [...new Set(d.faults())];
    if (wrong.length > 0) await picture(i + 1);
    for (const f of wrong) failures.push(`step ${i + 1} (${step.caption}): ${f}`);
    const left = stepLength(voices.steps[i].map((v) => v.length)) - (now() - start);
    if (left > 0) await d.pause(Math.round(left * 1000));
    await d.hide();
    marks.push({ start, end: now() });
    if (step.after) {
      // A hidden step (another screen opened) is cut out of the video, so no jump shows in the middle of an action.
      const from = wall();
      await cdp.send('Page.stopScreencast');
      await step.after(d);
      await d.pause(300);
      pauses.push({ from, to: wall() });
      await cast();
    }
  }
  const total = now();
  await cdp.send('Page.stopScreencast').catch(() => undefined);
  await d.pause(200);
  await context.close();
  // The time of a moment in the video: the hidden steps are cut out.
  const at = (ts) => ts - t0 - pauses.reduce((sum, p) => sum + (p.to <= ts ? p.to - p.from : 0), 0);
  const waits = [];
  for (const s of spans(said, t0 + 1e9)) {
    if (s.to <= t0 || pauses.some((p) => s.from >= p.from && s.to <= p.to)) continue;
    const from = at(Math.max(s.from, t0));
    if (from >= total) continue;
    const i = Math.max(0, marks.findLastIndex((m) => m.start <= from));
    const where = `step ${i + 1} (${script.steps[i].caption})`;
    // An error that stands for less than a blink, while the app takes a saved form away, is left out as a wait is.
    if (s.kind === 'error' && at(s.to) - from < BLINK) waits.push(s);
    else if (s.kind === 'error' && !script.steps[i].meant?.test(s.what)) failures.push(`${where}: an error is on the screen: "${s.what}"`);
    if (s.kind === 'waiting') {
      waits.push(s);
      const length = Math.min(at(s.to), total) - from;
      if (length > LONGEST_WAIT) failures.push(`${where}: "${s.what}" is on the screen for ${length.toFixed(1)} s`);
    }
  }
  return { frames: timeline(frames, pauses, t0, total, waits), marks, total, failures };
}

/** Puts the picture together, lays the voice under it and encodes one video; returns its length, size and transcript. */
function compose(id, recording, voices, parts, work) {
  // Each step plays at the pace of its words; the frames move with it.
  const paces = recording.marks.map((m, i) => pace(m.end - m.start, voices.steps[i].map((v) => v.length), i === recording.marks.length - 1));
  let at = 0;
  const marks = paces.map((p) => ({ start: at, end: (at += p.length) }));
  const total = at;
  const frames = retime(recording.frames, recording.marks, marks);
  const list = join(work, 'frames.txt');
  writeFileSync(list, `${frames.map((f) => `file '${f.file}'\nduration ${f.seconds.toFixed(3)}`).join('\n')}\nfile '${frames.at(-1).file}'\n`);

  const opening = Math.max(OPENING, 0.3 + voices.title.length + SLIDE);
  const spoken = [{ ...voices.title, start: 0.3 }, ...voices.steps.flatMap((v, i) => v.map((s, j) => ({ ...s, start: opening + marks[i].start + paces[i].starts[j] })))];
  const cues = spoken.map((s) => ({ text: s.text, start: s.start, end: s.start + s.length }));
  const pictures = [parts.phone, parts.open, parts.close, ...parts.bands];
  const { filter, length } = pictureFilter({ marks, total, opening, closing: CLOSING, first: 1 });
  const voiceAt = 1 + pictures.length;
  const a = spoken.map((s, i) => `[${voiceAt + i}:a]aresample=48000,adelay=${Math.round(s.start * 1000)}:all=1[a${i}]`);
  a.push(`${spoken.map((_, i) => `[a${i}]`).join('')}amix=inputs=${spoken.length}:normalize=0:dropout_transition=0,apad,atrim=0:${length.toFixed(3)},highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]`);

  const mp4 = join(OUT, `${id}.mp4`);
  let crf = 23;
  for (;;) {
    run('ffmpeg', [
      '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list,
      ...pictures.flatMap((file) => ['-loop', '1', '-framerate', '30', '-t', (length + 1).toFixed(3), '-i', file]), ...spoken.flatMap((s) => ['-i', s.file]),
      '-filter_complex', [...filter, ...a].join(';'), '-map', '[vout]', '-map', '[aout]', '-t', length.toFixed(3),
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
      '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'slow', '-crf', String(crf), '-r', '30', '-g', '60',
      '-c:a', 'aac', '-b:a', '96k', '-ac', '1', '-movflags', '+faststart', mp4,
    ]);
    if (statSync(mp4).size <= MAX_BYTES * 0.95 || crf >= 35) break;
    crf += 3;
    log(`${id}: over the size, again at CRF ${crf}`);
  }
  // The poster is the outcome: the end of the last step, when the result is on the screen.
  run('ffmpeg', ['-v', 'error', '-y', '-ss', (opening + total - 0.4).toFixed(3), '-i', mp4, '-frames:v', '1', '-q:v', '4', join(OUT, `${id}.jpg`)]);
  writeFileSync(join(OUT, `${id}.vtt`), vtt(cues));
  return { seconds: Number(seconds(mp4).toFixed(1)), bytes: statSync(mp4).size, transcript: cues.map((c) => c.text), crf };
}

/** What ffprobe says of a video: codec, profile, pixel format, size and audio codec. */
export function probe(file) {
  const out = JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]).toString());
  const video = out.streams.find((s) => s.codec_type === 'video');
  const audio = out.streams.find((s) => s.codec_type === 'audio');
  return { codec: video.codec_name, profile: video.profile, pix_fmt: video.pix_fmt, width: video.width, height: video.height, audio: audio?.codec_name, seconds: Number(out.format.duration), bytes: Number(out.format.size) };
}

async function main() {
  const wanted = process.argv.slice(2);
  const names = readdirSync(HERE).filter((n) => n.endsWith('.video.mjs')).sort();
  const chosen = names.filter((n) => wanted.length === 0 || wanted.includes(n.replace(/\.video\.mjs$/, '')));
  if (chosen.length === 0) throw new Error(`no video script for ${wanted.join(', ')}`);
  const scripts = [];
  for (const name of chosen) {
    const script = (await import(pathToFileURL(join(HERE, name)).href)).default;
    const wrong = problemsOf(script);
    if (wrong.length > 0) throw new Error(`${name}:\n- ${wrong.join('\n- ')}`);
    // A script of a screen that has not shipped yet waits; naming it records it anyway, to try it.
    if (script.pending && wanted.length === 0) {
      log(`${script.article}: not recorded yet, ${script.pending}`);
      continue;
    }
    scripts.push(script);
  }
  mkdirSync(OUT, { recursive: true });
  const manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : {};
  const model = await voiceModel();
  const browser = await chromium.launch();
  const problems = [];
  try {
    // One server for each seed: the Demo Shop with its items, or a new shop with none.
    for (const seed of [...new Set(scripts.map((s) => s.seed ?? 'demo-shop'))]) {
      const app = await startApp(seed);
      try {
        for (const script of scripts.filter((s) => (s.seed ?? 'demo-shop') === seed)) {
          const id = script.article;
          const work = mkdtempSync(join(tmpdir(), `help-video-${id}-`));
          // One video that fails (the voice, the first screen, a step, the encoding) never stops the others.
          try {
            log(`${id}: voice`);
            const title = articleTitle(id);
            const voices = voiceOver(model, title, script, work);
            log(`${id}: recording ${script.steps.length} steps`);
            const recording = await record(browser, app.url, script, voices, work);
            if (recording.failures.length > 0) {
              for (const f of recording.failures) problems.push(`${id}: ${f}`);
              log(`${id}: not made, a step failed; the screen is in ${FAULTS}`);
              rmSync(work, { recursive: true, force: true });
              continue;
            }
            const slow = tooFast(script.steps, recording.marks, voices.steps.map((step) => step.map((v) => v.length)));
            if (slow.length > 0) {
              for (const f of slow) problems.push(`${id}: ${f}`);
              log(`${id}: not made, a step is too fast`);
              rmSync(work, { recursive: true, force: true });
              continue;
            }
            log(`${id}: composing ${recording.frames.length} frames`);
            const parts = await drawParts(browser, { title, captions: script.steps.map((s) => s.caption), outcome: script.outcome }, work);
            const made = compose(id, recording, voices, parts, work);
            const facts = probe(join(OUT, `${id}.mp4`));
            if (facts.width !== CANVAS.w || facts.height !== CANVAS.h) problems.push(`${id}: ${facts.width}x${facts.height}, not ${CANVAS.w}x${CANVAS.h}`);
            if (facts.profile !== 'High' || facts.pix_fmt !== 'yuv420p' || facts.audio !== 'aac') problems.push(`${id}: ${JSON.stringify(facts)}`);
            if (made.seconds < 30 || made.seconds > 90) problems.push(`${id}: ${made.seconds} s, not 30 to 90 s`);
            if (made.bytes > MAX_BYTES) problems.push(`${id}: ${made.bytes} bytes, over 8 MB`);
            // Each file's SHA-256: the web image fetches them from the help-videos release and checks them (scripts/help-videos.mjs).
            const sums = Object.fromEntries(['mp4', 'jpg', 'vtt'].map((kind) => [kind, createHash('sha256').update(readFileSync(join(OUT, `${id}.${kind}`))).digest('hex')]));
            manifest[id] = { title: script.title, seconds: made.seconds, bytes: made.bytes, width: facts.width, height: facts.height, version: sums.mp4.slice(0, 8), sha256: sums, transcript: made.transcript };
            log(`${id}: ${made.seconds} s, ${(made.bytes / 1048576).toFixed(2)} MB, ${facts.width}x${facts.height} ${facts.codec} ${facts.profile} ${facts.pix_fmt}, ${facts.audio}, CRF ${made.crf}`);
            if (process.env.HELP_VIDEOS_KEEP_WORK) log(`${id}: work kept in ${work}`);
            else rmSync(work, { recursive: true, force: true });
          } catch (e) {
            problems.push(`${id}: ${String(e.message ?? e).split('\n')[0]}; its work is kept in ${work}`);
          }
        }
      } finally {
        await app.close();
      }
    }
  } finally {
    await browser.close();
  }
  const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(MANIFEST, `${JSON.stringify(sorted, null, 2)}\n`);
  if (problems.length > 0) {
    console.error(`[help-videos] not right:\n- ${problems.join('\n- ')}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}

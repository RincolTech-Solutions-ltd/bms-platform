// The how-to video recorder (issue #1098, ADR-162). Re-records the help videos from the current app, so a video never shows an old
// screen:
//
//   npm run help:videos [-- article-id ...]      (make help-videos from the repository root)
//
// For each `<article>.video.mjs` next to this file it:
//   1. speaks every sentence of each scene with Piper, a free open-source neural voice that runs offline on Linux (a female en_GB
//      voice, CC BY-SA 4.0, downloaded once from the Piper release on GitHub and checked by its SHA-256);
//   2. starts its own Vite dev server on the fabricated Demo Shop seed (VITE_RETAIL_MOCK_SEED=demo-shop, no backend, no tenant),
//      opens the real app in Chromium at 412 x 860 in the light theme and records it with Playwright video while the scenes run;
//   3. cuts the recording into its scenes, joins them with 0.5 s crossfades, burns the captions into a band under the screen, lays
//      the voice under it and encodes MP4 (H.264 High, yuv420p, AAC) under 8 MB, plus a poster and a WebVTT captions file;
//   4. writes public/help-videos/<article>.{mp4,jpg,vtt} and the entry in manifest.json that the help article reads, with each
//      file's SHA-256. The files are not committed: `npm run help:videos:publish` adds them to the help-videos release, which the
//      web image fetches them from (scripts/help-videos.mjs, issue #1105).
//
// Needs Node 20.19 or later, Python 3 with `pip install piper-tts==1.9.1`, ffmpeg with libx264 and libass, and Chromium for
// Playwright. Never run it against a client tenant: it starts and uses only its own local server (docs/runbooks/help-videos.md).

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { TAP_LAYER, driver } from './driver.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const FRONTEND = fileURLToPath(new URL('../../../', import.meta.url));
const OUT = join(FRONTEND, 'public/help-videos');
const MANIFEST = join(HERE, 'manifest.json');

const W = 412;
const H = 860;
/** The output is drawn at twice the phone's size, so the burned-in captions stay sharp on a phone screen. */
const SCALE = 2;
/** The caption band under the screen, in output pixels: the captions never cover a button of the app. */
const BAND = 200;
const FADE = 0.5;
/** The voice starts this long after a scene starts, and a scene holds this long after the voice ends. */
const LEAD = 0.35;
const TAIL = 0.75;
const GAP = 0.3;
const MAX_BYTES = 8 * 1024 * 1024;

export const VOICE = {
  name: 'en-gb-southern_english_female-low',
  url: 'https://github.com/rhasspy/piper/releases/download/v0.0.2/voice-en-gb-southern_english_female-low.tar.gz',
  sha256: '7c1bbe23e61a57bdb450b137f69a83ff5358159262e1ed7d2308fa14f4924da9',
  // A little slower than the voice's own pace: calm, and easier for a viewer whose first language is not English.
  lengthScale: '1.12',
};

const log = (...parts) => console.log('[help-videos]', ...parts);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'], ...opts });
const seconds = (file) => Number(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());

/** The sentences of a scene's words: one caption and one piece of speech each. */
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

/** Where each scene starts in the joined video: every crossfade overlaps two scenes by FADE seconds. */
export function sceneStarts(durations, fade = FADE) {
  const starts = [];
  let at = 0;
  for (const d of durations) {
    starts.push(at);
    at += d - fade;
  }
  return starts;
}

/** The Piper voice, downloaded once into the cache and checked by its SHA-256. */
function voiceModel() {
  const cache = join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'bms-help-videos');
  const model = join(cache, VOICE.name, `${VOICE.name}.onnx`);
  if (existsSync(model)) return model;
  mkdirSync(cache, { recursive: true });
  const archive = join(cache, `${VOICE.name}.tar.gz`);
  log('downloading the voice', VOICE.url);
  run('curl', ['-sSfL', '-o', archive, VOICE.url]);
  const sum = createHash('sha256').update(readFileSync(archive)).digest('hex');
  if (sum !== VOICE.sha256) throw new Error(`the voice archive has SHA-256 ${sum}, not ${VOICE.sha256}`);
  mkdirSync(join(cache, VOICE.name), { recursive: true });
  run('tar', ['xzf', archive, '-C', join(cache, VOICE.name)]);
  rmSync(archive);
  return model;
}

/** Speaks one sentence into a WAV file. */
function speak(model, text, file) {
  const said = spawnSync('python3', ['-m', 'piper', '-m', model, '-f', file, '--length-scale', VOICE.lengthScale], { input: text, stdio: ['pipe', 'ignore', 'pipe'] });
  if (said.status !== 0) throw new Error(`piper failed: ${said.stderr}`);
}

/** Every scene's voice: one WAV per scene, and each sentence's start and end inside it. */
function voiceOver(model, script, work) {
  return script.scenes.map((scene, i) => {
    const parts = sentences(scene.say).map((text, j) => {
      const file = join(work, `s${i}-${j}.wav`);
      speak(model, text, file);
      return { text, file, length: seconds(file) };
    });
    const list = join(work, `s${i}.txt`);
    const silence = join(work, 'gap.wav');
    if (!existsSync(silence)) run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', String(GAP), silence]);
    writeFileSync(list, parts.flatMap((p, j) => [`file '${p.file}'`, ...(j < parts.length - 1 ? [`file '${silence}'`] : [])]).join('\n'));
    const file = join(work, `s${i}.wav`);
    run('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', file]);
    let at = 0;
    const cues = parts.map((p) => {
      const cue = { text: p.text, start: at, end: at + p.length };
      at += p.length + GAP;
      return cue;
    });
    return { file, length: seconds(file), cues };
  });
}

/** Starts the app on the fabricated Demo Shop: a Vite dev server of its own, on the retail mock, with no backend. */
async function startApp() {
  Object.assign(process.env, { VITE_DEV_TENANT: 'demo', VITE_RETAIL_MOCK: '1', VITE_RETAIL_MOCK_SEED: 'demo-shop', VITE_RETAIL_MOCK_CAPS: 'units' });
  const { createServer } = await import('vite');
  const server = await createServer({ root: FRONTEND, configFile: join(FRONTEND, 'vite.config.ts'), server: { port: 5199, strictPort: false }, logLevel: 'warn' });
  await server.listen();
  const url = server.resolvedUrls?.local?.[0]?.replace(/\/$/, '') ?? 'http://localhost:5199';
  return { url, close: () => server.close() };
}

/** Records one video's scenes: the recording and each scene's start and end in it, in seconds. */
async function record(browser, base, script, voices, work) {
  const context = await browser.newContext({
    viewport: { width: W, height: H },
    isMobile: true,
    hasTouch: true,
    colorScheme: 'light',
    locale: 'en-GB',
    timezoneId: 'Africa/Kampala',
    recordVideo: { dir: work, size: { width: W, height: H } },
  });
  // The app's light theme, no question about the phone's position, and the Demo Shop's name from the branding a server would send.
  await context.addInitScript(() => {
    try {
      localStorage.setItem('bms.theme', 'light');
      localStorage.setItem('bms.entry-location', 'no');
    } catch {
      // A page that keeps nothing still records; the questions then show.
    }
  });
  await context.addInitScript(TAP_LAYER);
  // No backend runs: a call the retail mock does not answer (Home's figures, Ask BMS) is answered empty, never sent anywhere.
  await context.route(/\/api\/v1\//, (route) => route.fulfill({ status: 404, json: { code: 'not_found', detail: 'Not in the demo.' } }));
  // An item's stock level is the server's alone; the Demo Shop sets none, so the item page shows no error box in a video.
  await context.route(/\/api\/v1\/retail\/products\/[^/]+\/stock-minimum$/, (route) =>
    route.fulfill({ json: { product_id: route.request().url().split('/').at(-2), branches: [], can_set_every_branch: true } }));
  await context.route('**/api/v1/branding', (route) => route.fulfill({ json: { display_name: 'Demo Shop', modules: ['retail'] } }));
  // A screen whose data is not the retail mock's (the staff list) is answered by the script's own fabricated routes.
  if (script.routes) await script.routes(context);
  const t0 = Date.now();
  const page = await context.newPage();
  const now = () => (Date.now() - t0) / 1000;
  const d = driver(page);
  await page.goto(base + script.start);
  await page.waitForLoadState('networkidle');
  if (script.setup) await script.setup(d);
  await d.pause(800);
  const marks = [];
  for (const [i, scene] of script.scenes.entries()) {
    const start = now();
    await d.pause(Math.round(LEAD * 1000));
    await scene.run(d);
    const wanted = LEAD + voices[i].length + TAIL;
    const left = wanted - (now() - start);
    await d.pause(Math.max(400, Math.round(left * 1000)));
    marks.push({ start, end: now() });
    if (scene.after) await scene.after(d);
  }
  await page.close();
  const video = await page.video().path();
  await context.close();
  return { video, marks };
}

/** The ASS subtitles burned into the band: white plain words on the dark band, one sentence at a time. */
function ass(cues, height) {
  const time = (t) => {
    const cs = Math.round(t * 100);
    return `${Math.floor(cs / 360000)}:${String(Math.floor((cs % 360000) / 6000)).padStart(2, '0')}:${String(Math.floor((cs % 6000) / 100)).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
  };
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${W * SCALE}`,
    `PlayResY: ${height}`,
    'WrapStyle: 0',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Band,DejaVu Sans,38,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,48,48,52,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...cues.map((c) => `Dialogue: 0,${time(c.start)},${time(c.end)},Band,,0,0,0,,${c.text.replace(/\n/g, ' ')}`),
  ].join('\n');
}

/** Cuts, crossfades, captions, voices and encodes one video; returns its length in seconds and size in bytes. */
function compose(id, recording, voices, work) {
  const durations = recording.marks.map((m) => m.end - m.start);
  const starts = sceneStarts(durations);
  const total = starts[starts.length - 1] + durations[durations.length - 1];
  const cues = voices.flatMap((v, i) => v.cues.map((c) => ({ text: c.text, start: starts[i] + LEAD + c.start, end: starts[i] + LEAD + c.end })));
  // A caption stays up until just before the next one, so the band never flickers empty between two sentences of a scene.
  const shown = cues.map((c, i) => ({ ...c, end: Math.min(cues[i + 1]?.start ?? total, c.end + 0.6) - 0.05 }));
  const height = H * SCALE + BAND;
  const subs = join(work, `${id}.ass`);
  writeFileSync(subs, ass(shown, height));

  const v = recording.marks.map((m, i) => `[0:v]trim=start=${m.start.toFixed(3)}:end=${m.end.toFixed(3)},setpts=PTS-STARTPTS,fps=30,scale=${W * SCALE}:${H * SCALE}:flags=lanczos,format=yuv420p,settb=1/30[c${i}]`);
  let last = 'c0';
  let offset = 0;
  for (let i = 1; i < durations.length; i++) {
    offset += durations[i - 1] - FADE;
    v.push(`[${last}][c${i}]xfade=transition=fade:duration=${FADE}:offset=${offset.toFixed(3)}[x${i}]`);
    last = `x${i}`;
  }
  v.push(`[${last}]pad=${W * SCALE}:${height}:0:0:color=0x111827,subtitles=${subs}:fontsdir=/usr/share/fonts,fade=t=in:st=0:d=0.3,fade=t=out:st=${(total - 0.4).toFixed(3)}:d=0.4[vout]`);
  const a = voices.map((voice, i) => `[${i + 1}:a]aresample=48000,adelay=${Math.round((starts[i] + LEAD) * 1000)}:all=1[a${i}]`);
  a.push(`${voices.map((_, i) => `[a${i}]`).join('')}amix=inputs=${voices.length}:normalize=0:dropout_transition=0,apad,atrim=0:${total.toFixed(3)},highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]`);

  const mp4 = join(OUT, `${id}.mp4`);
  let crf = 24;
  for (;;) {
    run('ffmpeg', [
      '-v', 'error', '-y', '-i', recording.video, ...voices.flatMap((voice) => ['-i', voice.file]),
      '-filter_complex', [...v, ...a].join(';'), '-map', '[vout]', '-map', '[aout]',
      '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'slow', '-crf', String(crf), '-r', '30', '-g', '60',
      '-c:a', 'aac', '-b:a', '96k', '-ac', '1', '-movflags', '+faststart', mp4,
    ]);
    if (statSync(mp4).size <= MAX_BYTES * 0.95 || crf >= 36) break;
    crf += 3;
    log(`${id}: over the size, again at CRF ${crf}`);
  }
  // The poster is the outcome: the last scene, a second before the end, when the result is on the screen.
  run('ffmpeg', ['-v', 'error', '-y', '-ss', (total - 1.2).toFixed(3), '-i', mp4, '-frames:v', '1', '-q:v', '4', join(OUT, `${id}.jpg`)]);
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
  const scripts = readdirSync(HERE).filter((n) => n.endsWith('.video.mjs')).sort();
  const chosen = scripts.filter((n) => wanted.length === 0 || wanted.includes(n.replace(/\.video\.mjs$/, '')));
  if (chosen.length === 0) throw new Error(`no video script for ${wanted.join(', ')}`);
  mkdirSync(OUT, { recursive: true });
  const manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : {};
  const model = voiceModel();
  const app = await startApp();
  const browser = await chromium.launch();
  const problems = [];
  try {
    for (const name of chosen) {
      const script = (await import(pathToFileURL(join(HERE, name)).href)).default;
      const id = script.article;
      const work = mkdtempSync(join(tmpdir(), `help-video-${id}-`));
      log(`${id}: voice`);
      const voices = voiceOver(model, script, work);
      log(`${id}: recording ${script.scenes.length} scenes`);
      const recording = await record(browser, app.url, script, voices, work);
      log(`${id}: composing`);
      const made = compose(id, recording, voices, work);
      const facts = probe(join(OUT, `${id}.mp4`));
      if (facts.profile !== 'High' || facts.pix_fmt !== 'yuv420p' || facts.audio !== 'aac') problems.push(`${id}: ${JSON.stringify(facts)}`);
      if (made.seconds < 30 || made.seconds > 90) problems.push(`${id}: ${made.seconds} s, not 30 to 90 s`);
      if (made.bytes > MAX_BYTES) problems.push(`${id}: ${made.bytes} bytes, over 8 MB`);
      // Each file's SHA-256: the web image fetches them from the help-videos release and checks them (scripts/help-videos.mjs).
      const sha256 = Object.fromEntries(['mp4', 'jpg', 'vtt'].map((kind) => [kind, createHash('sha256').update(readFileSync(join(OUT, `${id}.${kind}`))).digest('hex')]));
      const version = sha256.mp4.slice(0, 8);
      manifest[id] = { title: script.title, seconds: made.seconds, bytes: made.bytes, width: facts.width, height: facts.height, version, sha256, transcript: made.transcript };
      log(`${id}: ${made.seconds} s, ${(made.bytes / 1048576).toFixed(2)} MB, ${facts.codec} ${facts.profile} ${facts.pix_fmt}, ${facts.audio}, CRF ${made.crf}`);
      rmSync(work, { recursive: true, force: true });
    }
  } finally {
    await browser.close();
    await app.close();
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

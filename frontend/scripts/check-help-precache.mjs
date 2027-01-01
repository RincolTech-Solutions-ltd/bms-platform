// After `npm run build` (issues #598, #1053 and #1541, ADR-095, ADR-150): the worker is decided by sw.js alone (it imports one script,
// named by its content, which knows its build), the packs and checksums in it are those of the files written, workbox's precache holds no
// file of a build, and offline-files.json lists everything saved at run time, the help articles' script and every help picture included,
// so How do I...? still works offline once the app has saved itself. The how-to videos (issue #1098, ADR-162) are in neither:
// they load only when played. A change to the PWA's config that breaks one of these fails here, not on a shop's phone.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const dist = new URL('../dist/', import.meta.url);
const sw = readFileSync(new URL('sw.js', dist), 'utf8');
const files = JSON.parse(readFileSync(new URL('offline-files.json', dist), 'utf8'));
const problems = [];

// The precache: what no build owns. Workbox fetches it one file after the other during an install, so it stays small.
const precached = [...sw.matchAll(/url"?:\s*"([^"]+)"/g)].map((m) => m[1]);
for (const need of ['theme-init.js', 'update-cover.css', 'icon.svg']) if (!precached.includes(need)) problems.push(`the precache misses ${need}`);
const extra = precached.filter((u) => /^(assets|help)\//.test(u) || /^(index\.html|offline-.*|push-sw\.js)$/.test(u));
if (extra.length > 0) problems.push(`the precache holds ${extra.length} file(s) that belong to the build's own cache: ${extra.slice(0, 5).join(', ')}`);

// The worker: one import, named by its content, so two web servers answering in a release cannot mix two builds. Nothing is imported in a promise, as
// workbox's loader does: a browser would install a worker whose own code was lost on the way (issue #1687, src/offline/worker-file.test.ts).
const own = [...sw.matchAll(/importScripts\(([^)]*)\)/g)].flatMap((m) => [...m[1].matchAll(/["']([^"']+)["']/g)].map((n) => n[1]));
if (/self\.define\b/.test(sw)) problems.push("sw.js loads its parts with workbox's loader (inlineWorkboxRuntime is off), so a part that is lost leaves an empty worker");
let worker = null;
if (own.length !== 1 || !/^assets\/offline-worker-[0-9a-f]{16}\.js$/.test(own[0])) problems.push(`sw.js imports ${own.join(', ') || 'nothing'}, not the one assets/offline-worker-<hash>.js`);
else if (!existsSync(new URL(own[0], dist))) problems.push(`sw.js imports ${own[0]}, which the build does not have`);
else worker = JSON.parse(/^self\.BMS_FILES = (.*);$/m.exec(readFileSync(new URL(own[0], dist), 'utf8'))[1]);

// Its list, checksums and packs are those of the files as written, every needed file is in exactly one pack, and the shell is the first.
if (worker) {
  const { checks, packs, ...list } = worker;
  if (JSON.stringify(list) !== JSON.stringify(files)) problems.push('the worker and offline-files.json do not name the same build');
  const needed = [...files.shell, ...files.required];
  if (checks.length !== needed.length) problems.push('the worker has not one checksum for each needed file');
  let next = 0;
  for (const [name, , from, count] of packs) {
    // The host deletes these after a day by this name (keep-assets in deploy/compose*.yml).
    if (!/^assets\/offline-pack-[0-9a-f]{16}\.js$/.test(name)) problems.push(`${name} is not named assets/offline-pack-<hash>.js`);
    const held = JSON.parse(readFileSync(new URL(name, dist), 'utf8'));
    if (from !== next || Object.keys(held).length !== count) problems.push(`${name} does not hold the files the worker expects`);
    for (let i = from; i < from + count; i++) {
      const bytes = readFileSync(new URL(needed[i], dist));
      if (!createHash('sha256').update(bytes).digest('hex').startsWith(checks[i]?.[0] ?? '?')) problems.push(`the checksum of ${needed[i]} is not that of the file`);
      if (held[`/${needed[i]}`] !== bytes.toString('utf8')) problems.push(`${name} does not hold ${needed[i]} as it is`);
    }
    next = from + count;
  }
  if (next !== needed.length || packs[0]?.[3] !== files.shell.length) problems.push('the packs do not hold the shell first and then every needed file');
}
if (!readFileSync(new URL('index.html', dist), 'utf8').includes(`<meta name="bms-build" content="${files.build}" />`)) problems.push('index.html does not carry the build mark the worker checks');
// The app's stylesheet stands below the cover of an update (issue #1622): in the head it would keep the cover from being drawn until it is here.
if (!/href="\/update-cover\.css"[\s\S]*<script src="\/theme-init\.js"/.test(readFileSync(new URL('index.html', dist), 'utf8'))) problems.push("index.html has theme-init.js above update-cover.css, so WebKit draws no cover while the app's stylesheet is on its way (issue #1622)");
if (!/<div id="update-cover"[\s\S]*<link rel="stylesheet"[^>]* href="\/assets\//.test(readFileSync(new URL('index.html', dist), 'utf8'))) problems.push("index.html has the app's stylesheet above the cover of an update");
// What a browser with no service worker asks the server (issue #1425) names this build and is never answered from the phone.
if (JSON.parse(readFileSync(new URL('app-build.json', dist), 'utf8')).build !== files.build) problems.push('app-build.json does not name the build of offline-files.json');
if (precached.includes('app-build.json')) problems.push('the precache holds app-build.json, so an old app would never learn of a new build');
if (precached.includes('robots.txt')) problems.push('the precache holds robots.txt, which only search engines read');
// The how-to videos (issue #1098, ADR-162) are static files fetched only when played: never in the precache. A build without them
// would pass the two checks of the videos without checking anything, so they are fetched before it (issue #1678).
const videoFolder = new URL('help-videos/', dist);
if (!existsSync(videoFolder) || !readdirSync(videoFolder).some((n) => n.endsWith('.mp4'))) problems.push('the build holds no help video: run npm run help:videos:fetch before npm run build');
const videos = precached.filter((u) => u.startsWith('help-videos/') || /\.(mp4|vtt)$/.test(u));
if (videos.length > 0) problems.push(`the precache holds help video file(s): ${videos.join(', ')}`);
if (sw.includes('NavigationRoute')) problems.push("sw.js registers workbox's own NavigationRoute, which throws once the precache is gone");

// The run-time list: every file it names is in the build, every help picture is there, and the script holding the articles.
for (const name of [...files.required, ...files.optional].map((n) => n.split('?')[0])) {
  if (!existsSync(new URL(name, dist))) problems.push(`offline-files.json names ${name}, which the build does not have`);
}
const savedVideos = [...files.required, ...files.optional].filter((n) => n.startsWith('help-videos/') || /\.(mp4|vtt)(\?|$)/.test(n));
if (savedVideos.length > 0) problems.push(`offline-files.json saves help video file(s) at run time: ${savedVideos.join(', ')}`);
// Every script a needed one imports is needed too (issue #1622): one left out is fetched after the update said that everything was saved.
const need = new Set([...files.shell, ...files.required]);
for (const name of need) {
  if (!name.endsWith('.js')) continue;
  for (const [, used] of readFileSync(new URL(name, dist), 'utf8').matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g)) {
    if (!need.has(`assets/${used}`)) problems.push(`${name} imports assets/${used}, which offline-files.json does not count as needed`);
  }
}
const pictures = readdirSync(new URL('../public/help/', import.meta.url)).filter((n) => n.endsWith('.webp'));
const missing = pictures.filter((name) => !files.optional.some((n) => n.startsWith(`help/${name}?v=`)));
if (pictures.length === 0 || missing.length > 0) problems.push(`offline-files.json misses ${missing.length || 'every'} help picture(s): ${missing.join(', ')}`);
const articles = new URL('../src/help/articles/', import.meta.url);
const title = /^title: (.+)$/m.exec(readFileSync(new URL('count-stock.md', articles), 'utf8'))?.[1] ?? '';
const scripts = readdirSync(new URL('assets/', dist)).filter((n) => n.endsWith('.js') && !/^offline-(pack|worker)-/.test(n));
const holding = scripts.filter((n) => readFileSync(new URL(`assets/${n}`, dist), 'utf8').includes(title));
const listed = [...files.shell, ...files.required];
if (title === '' || holding.length === 0 || !holding.every((n) => listed.includes(`assets/${n}`))) {
  problems.push(`the script holding the help articles is not saved for offline (${holding.join(', ') || 'none found'})`);
}

if (problems.length > 0) {
  console.error(`The offline shell is wrong:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
const kb = (n) => `${Math.round(n / 1000)} kB`;
const needs = [...files.shell, ...files.required].length;
console.log(
  `The precache holds ${precached.length} files, none of them of a build. The worker saves ${needs} scripts and styles (${kb(worker.checks.reduce((sum, c) => sum + c[1], 0))} ` +
    `gzipped one by one, ${kb(worker.packs.reduce((sum, p) => sum + p[1], 0))} in ${worker.packs.length} packs) and ${files.optional.length} fonts, pictures and other files, ` +
    `all ${pictures.length} help pictures and the articles (${holding.join(', ')}) among them, and no help video. Build ${files.build}.`,
);

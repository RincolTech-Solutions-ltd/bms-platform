// After `npm run build` (issues #598 and #1053, ADR-095, ADR-150): the built service worker precaches only the small offline shell
// and offline-files.json lists everything else it saves at run time, the help articles' script and every help picture included,
// so How do I...? still works offline once the app has saved itself. The how-to videos (issue #1098, ADR-162) are in neither:
// they load only when played. A change to the PWA's config that drops a picture, puts the
// whole build back into the precache or brings back workbox's own navigation route fails here, not on a shop's phone.
import { gzipSync } from 'node:zlib';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const dist = new URL('../dist/', import.meta.url);
const sw = readFileSync(new URL('sw.js', dist), 'utf8');
const files = JSON.parse(readFileSync(new URL('offline-files.json', dist), 'utf8'));
const problems = [];

// The precache: every shell file, offline-files.json and index.html, and no other file of assets/ nor any help picture.
const precached = [...sw.matchAll(/url"?:\s*"([^"]+)"/g)].map((m) => m[1]);
for (const need of ['index.html', 'offline-files.json', 'offline-build.js', 'offline-sw.js', ...files.shell]) {
  if (!precached.includes(need)) problems.push(`the precache misses ${need}`);
}
const extra = precached.filter((u) => (u.startsWith('assets/') && !files.shell.includes(u)) || u.startsWith('help/'));
if (extra.length > 0) problems.push(`the precache holds ${extra.length} file(s) that belong to the run-time list: ${extra.slice(0, 5).join(', ')}`);
if (!/importScripts\(["']offline-build\.js["'],\s*["']offline-sw\.js["']/.test(sw)) problems.push('sw.js does not import offline-build.js and offline-sw.js first');
if (readFileSync(new URL('offline-build.js', dist), 'utf8') !== `self.BMS_BUILD = ${JSON.stringify(files.build)};\n`) problems.push('offline-build.js does not name the build of offline-files.json');
if (!readFileSync(new URL('index.html', dist), 'utf8').includes(`<meta name="bms-build" content="${files.build}" />`)) problems.push('index.html does not carry the build mark the worker checks');
// What a browser with no service worker asks the server (issue #1425) names this build and is never answered from the phone.
if (JSON.parse(readFileSync(new URL('app-build.json', dist), 'utf8')).build !== files.build) problems.push('app-build.json does not name the build of offline-files.json');
if (precached.includes('app-build.json')) problems.push('the precache holds app-build.json, so an old app would never learn of a new build');
// The list a worker reads to open a new build ahead of its install (issue #1425): of this build, with every file in it, Sell's own included.
const screens = JSON.parse(readFileSync(new URL('screen-files.json', dist), 'utf8'));
if (screens.build !== files.build) problems.push('screen-files.json does not name the build of offline-files.json');
if (precached.includes('screen-files.json')) problems.push('the precache holds screen-files.json');
const gone = screens.files.filter((n) => !existsSync(new URL(n, dist)));
if (gone.length > 0) problems.push(`screen-files.json names files the build does not have: ${gone.join(', ')}`);
for (const n of files.shell.filter((f) => f.startsWith('assets/'))) if (!screens.always.map((i) => screens.files[i]).includes(n)) problems.push(`screen-files.json misses ${n} in always`);
for (const path of ['/staff', '/staff/retail/sale', '/staff/retail/sales', '/sign-in']) if (!screens.screens[path]?.length) problems.push(`screen-files.json has no files for ${path}`);
// The how-to videos (issue #1098, ADR-162) are static files fetched only when played: never in the precache.
const videos = precached.filter((u) => u.startsWith('help-videos/') || /\.(mp4|vtt)$/.test(u));
if (videos.length > 0) problems.push(`the precache holds help video file(s): ${videos.join(', ')}`);
if (sw.includes('NavigationRoute')) problems.push("sw.js registers workbox's own NavigationRoute, which throws once the precache is gone");

// The run-time list: every file it names is in the build, every help picture is there, and the script holding the articles.
for (const name of [...files.required, ...files.optional].map((n) => n.split('?')[0])) {
  if (!existsSync(new URL(name, dist))) problems.push(`offline-files.json names ${name}, which the build does not have`);
}
const savedVideos = [...files.required, ...files.optional].filter((n) => n.startsWith('help-videos/') || /\.(mp4|vtt)(\?|$)/.test(n));
if (savedVideos.length > 0) problems.push(`offline-files.json saves help video file(s) at run time: ${savedVideos.join(', ')}`);
const pictures = readdirSync(new URL('../public/help/', import.meta.url)).filter((n) => n.endsWith('.webp'));
const missing = pictures.filter((name) => !files.optional.some((n) => n.startsWith(`help/${name}?v=`)));
if (pictures.length === 0 || missing.length > 0) problems.push(`offline-files.json misses ${missing.length || 'every'} help picture(s): ${missing.join(', ')}`);
const articles = new URL('../src/help/articles/', import.meta.url);
const title = /^title: (.+)$/m.exec(readFileSync(new URL('count-stock.md', articles), 'utf8'))?.[1] ?? '';
const scripts = readdirSync(new URL('assets/', dist)).filter((n) => n.endsWith('.js'));
const holding = scripts.filter((n) => readFileSync(new URL(`assets/${n}`, dist), 'utf8').includes(title));
const listed = [...files.shell, ...files.required];
if (title === '' || holding.length === 0 || !holding.every((n) => listed.includes(`assets/${n}`))) {
  problems.push(`the script holding the help articles is not saved for offline (${holding.join(', ') || 'none found'})`);
}

if (problems.length > 0) {
  console.error(`The offline shell is wrong:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
const sellKb = Math.round([...screens.always, ...(screens.screens['/staff/retail/sale'] ?? [])].reduce((sum, i) => sum + gzipSync(readFileSync(new URL(screens.files[i], dist))).length, 0) / 1024);
console.log(`Opening Sell on a new build needs ${screens.always.length + screens.screens['/staff/retail/sale'].length} files, ${sellKb} KB gzipped; ${Object.keys(screens.screens).length} addresses are listed.`);
console.log(
  `The precache holds the shell only (${precached.length} files, ${files.shell.length} of them scripts and styles of assets/); ` +
    `offline-files.json saves ${files.required.length} scripts and styles and ${files.optional.length} fonts and pictures at run time, ` +
    `all ${pictures.length} help pictures and the articles (${holding.join(', ')}) among them, and no help video. Build ${files.build}.`,
);

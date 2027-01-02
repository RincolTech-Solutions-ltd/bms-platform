/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { defineConfig, type Plugin, type Rollup } from 'vite';
import { VitePWA, type VitePWAOptions } from 'vite-plugin-pwa';

// One PWA with a staff area and a member area, split by route and lazily loaded (ADR-009).
// In development the API runs on :8080 (make dev); the dev server proxies to it so the app is
// same-origin, as it is behind the reverse proxy on staging and production.
const api = process.env.VITE_API_PROXY ?? 'http://localhost:8080';

// The help corpus (issue #598, ADR-095): the articles in src/help/articles ship inside the bundle as `virtual:help-corpus`, with
// their revision, the first 16 hex digits of the SHA-256 of every file's name and raw bytes in name order (.gitattributes keeps
// them LF on every checkout, so #20 on the server gets the same revision). A changed, added or removed
// article changes the revision, which #20 puts in its answer cache key.
const HELP_DIR = fileURLToPath(new URL('./src/help/articles/', import.meta.url));
const HELP_ID = 'virtual:help-corpus';

export function helpCorpus(): Plugin {
  return {
    name: 'bms-help-corpus',
    resolveId: (id) => (id === HELP_ID ? `\0${HELP_ID}` : undefined),
    // An article added or removed while the dev server runs is picked up; a changed one is watched by load below.
    configureServer(server) {
      server.watcher.add(HELP_DIR);
      const changed = (file: string) => {
        if (!file.startsWith(HELP_DIR)) return;
        const corpus = server.moduleGraph.getModuleById(`\0${HELP_ID}`);
        if (corpus) server.moduleGraph.invalidateModule(corpus);
        server.ws.send({ type: 'full-reload' });
      };
      server.watcher.on('add', changed);
      server.watcher.on('unlink', changed);
    },
    load(id) {
      if (id !== `\0${HELP_ID}`) return undefined;
      const names = readdirSync(HELP_DIR).filter((n) => n.endsWith('.md')).sort();
      const hash = createHash('sha256');
      const sources: Record<string, string> = {};
      for (const name of names) {
        const bytes = readFileSync(HELP_DIR + name);
        this.addWatchFile(HELP_DIR + name);
        hash.update(`${name}\0`);
        hash.update(bytes);
        hash.update('\0');
        sources[name.replace(/\.md$/, '')] = bytes.toString('utf8');
      }
      return `export const sources = ${JSON.stringify(sources)};\nexport const revision = ${JSON.stringify(hash.digest('hex').slice(0, 16))};\n`;
    },
  };
}

// The offline shell (issues #1053 and #1541, ADR-150). Everything a build needs to open is saved by public/offline-sw.js in a cache of
// the build's own; workbox's precache holds only what no build owns (the icons, theme-init.js, update-cover.css). `shell` are the entry scripts with
// every script they import at once and their CSS; `required` the scripts and styles of the staff screens; `optional` the fonts, the
// help pictures (with a content hash in the query, so a changed picture is fetched again) and the areas a business's staff never
// open on their phone (the platform console, the member area, the style guide), welcome but never what readiness waits for.
//
// Three things a release needs to reach a phone fast and once (issue #1541):
// - the packs, `assets/offline-pack-<hash>.js`: the text of every needed file by path, in about seven files instead of 350. They are JSON; the
//   name ends in .js because that is what Cloudflare keeps at its edge by itself, and nothing ever runs one;
// - the worker's own code with the list of its build in one file named by its content, `assets/offline-worker-<hash>.js`, so sw.js alone
//   decides which build a worker is: two web containers answering during a release can no longer mix two builds into one worker;
// - a checksum of every needed file, so a wrong or cut-off file is never saved as a good one.
const SHELL = new Set<string>();
/** The one script the generated worker imports, named while the bundle is written: the plugin below puts it in the list workbox reads. */
const WORKER_SCRIPTS: string[] = [];
const HELP_PICTURES = fileURLToPath(new URL('./public/help/', import.meta.url));
const WORKER_SOURCES = ['./public/offline-sw.js', './public/push-sw.js'].map((name) => fileURLToPath(new URL(name, import.meta.url)));
const NOT_STAFF = /\/src\/areas\/(platform|member|style)\//;
/** A pack is closed once it holds this much text: small enough for an iPhone's worker, and little is lost when a visit is cut short. */
const PACK_CHARS = 600_000;

const sha = (data: string | Uint8Array, digits: number) => createHash('sha256').update(data).digest('hex').slice(0, digits);

/** What the worker knows of its build (self.BMS_FILES). */
export interface OfflineFiles {
  build: string;
  shell: string[];
  required: string[];
  optional: string[];
  /** For each needed file, the shell's first and then the required ones: the start of its SHA-256 and its gzipped size. */
  checks: [string, number][];
  /** Each pack: its path, its gzipped size, and which of the needed files it holds (the first, and how many). The first is the shell. */
  packs: [string, number, number, number][];
}

/**
 * The page with the app's stylesheet under the cover of an update instead of in the head (issue #1622): a browser paints nothing before the
 * stylesheets of the head are there, so one with no service worker showed an empty page until this one had come. It paints what stands above a
 * stylesheet in the body. WebKit does not hold the app's script back for it: src/app/once-styled.ts does.
 */
export function styleBelowCover(html: string): string {
  const links = html.match(/[ \t]*<link rel="stylesheet"[^>]* href="\/assets\/[^>]*>\n?/g) ?? [];
  return links.reduce((page, link) => page.replace(link, ''), html).replace(/[ \t]*<\/body>/, (end) => `${links.join('')}${end}`);
}

export function offlineFiles(): Plugin {
  return {
    name: 'bms-offline-files',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      // After Vite's own steps, which still write into the files here (the CSS, the page, the list of what each import() preloads):
      // the packs and checksums must hold the text a browser gets. check-help-precache.mjs compares them with the files written.
      order: 'post',
      handler(_options, bundle) {
        SHELL.clear();
        const chunks = new Map<string, Rollup.OutputChunk>();
        for (const file of Object.values(bundle)) if (file.type === 'chunk') chunks.set(file.fileName, file);
        const visit = (name: string) => {
          const chunk = chunks.get(name);
          if (!chunk || SHELL.has(name)) return;
          SHELL.add(name);
          for (const css of chunk.viteMetadata?.importedCss ?? []) SHELL.add(css);
          chunk.imports.forEach(visit);
        };
        for (const chunk of chunks.values()) if (chunk.isEntry) visit(chunk.fileName);
        const names = Object.keys(bundle).sort();
        const scripts = names.filter((n) => /\.(js|css)$/.test(n) && !SHELL.has(n));
        const ofAnotherArea = (n: string) => {
          const chunk = chunks.get(n);
          return chunk !== undefined && chunk.moduleIds.length > 0 && chunk.moduleIds.every((id) => NOT_STAFF.test(id));
        };
        // A file of another area that a staff screen imports is needed as much as the screen (issue #1622): the staff layout imports one of the
        // console's, so no screen opened after an update until that one had come over the network, and with no internet none did.
        const needs = new Set(scripts.filter((n) => !ofAnotherArea(n)));
        for (const n of needs) for (const used of chunks.get(n)?.imports ?? []) if (!SHELL.has(used)) needs.add(used);
        const elsewhere = (n: string) => !needs.has(n);
        const required = scripts.filter((n) => !elsewhere(n));
        const pictures = readdirSync(HELP_PICTURES)
          .filter((n) => n.endsWith('.webp'))
          .sort()
          .map((n) => `help/${n}?v=${sha(readFileSync(HELP_PICTURES + n), 8)}`);
        const optional = [...scripts.filter(elsewhere), ...names.filter((n) => /\.woff2?$/.test(n)), ...pictures];
        const shell = [...SHELL].sort();
        const page = bundle['index.html'];
        const pageSource = page?.type === 'asset' ? styleBelowCover(String(page.source)) : '';
        const build = sha(JSON.stringify([shell, required, optional, pageSource]), 16);

        const text = (name: string) => {
          const file = bundle[name];
          if (file?.type === 'chunk') return file.code ?? '';
          return typeof file?.source === 'string' ? file.source : Buffer.from(file?.source ?? '').toString('utf8');
        };
        const needed = [...shell, ...required];
        const texts = needed.map(text);
        const checks = texts.map((t): [string, number] => [sha(t, 16), gzipSync(t).length]);
        const packs: OfflineFiles['packs'] = [];
        let from = 0;
        let size = 0;
        for (let i = 0; i < needed.length; i++) {
          size += texts[i]!.length;
          // The shell is a pack of its own: a first visit has its files already, from opening the page.
          // It stays whole however long its script grows (issue #1391).
          if (i < shell.length - 1 || (size < PACK_CHARS && i !== shell.length - 1 && i !== needed.length - 1)) continue;
          const source = JSON.stringify(Object.fromEntries(needed.slice(from, i + 1).map((n, k) => [`/${n}`, texts[from + k]])));
          const fileName = `assets/offline-pack-${sha(source, 16)}.js`;
          this.emitFile({ type: 'asset', fileName, source });
          packs.push([fileName, gzipSync(source).length, from, i + 1 - from]);
          from = i + 1;
          size = 0;
        }

        this.emitFile({ type: 'asset', fileName: 'offline-files.json', source: JSON.stringify({ build, shell, required, optional }) });
        const files: OfflineFiles = { build, shell, required, optional, checks, packs };
        const code = [`self.BMS_FILES = ${JSON.stringify(files)};`, ...WORKER_SOURCES.map((path) => readFileSync(path, 'utf8'))].join('\n');
        const worker = `assets/offline-worker-${sha(code, 16)}.js`;
        this.emitFile({ type: 'asset', fileName: worker, source: code });
        WORKER_SCRIPTS.splice(0, WORKER_SCRIPTS.length, worker);
        // The build the server serves now: what a browser with no service worker asks (issue #1425), and a worker that would take the phone
        // back to an earlier build (issue #1541). Never precached, never cached.
        this.emitFile({ type: 'asset', fileName: 'app-build.json', source: JSON.stringify({ build }) });
        // The worker checks that the page it saves is of its own build by this mark.
        if (page?.type === 'asset') page.source = pageSource.replace('<head>', `<head>\n    <meta name="bms-build" content="${build}" />`);
      },
    },
  };
}

// A second build with other file names, for the real-browser test of a deploy (offline-cold-start.sw.test.ts, issue #1053): CI
// builds dist-next with BMS_BUILD_SALT=next, so every script and style is a new file, as after a real deploy. Unset, nothing changes.
const SALT = process.env.BMS_BUILD_SALT ? `-${process.env.BMS_BUILD_SALT}` : '';

/** Words by which ad and tracking blockers know a file. */
const BLOCKED_WORDS = /analytic|advert|banner|beacon|metric|pixel|popup|promo|sponsor|telemetry|track|(^|[-_.])ads?([-_.]|$)/i;

/**
 * The name of a script in the build: its own, or `part` where a blocker could take it for tracking (issue #1747). A phone that refuses one file by
 * its address refuses every screen that imports it, before the service worker is asked, and no saved copy helps.
 */
export const scriptName = (name: string): string => (BLOCKED_WORDS.test(name) ? 'part' : name);

/** How sw.js is generated. */
export const WORKER_FILE: VitePWAOptions['workbox'] = {
  // Workbox's own code stands in sw.js (issue #1687). As a file of its own it makes the script import the rest in a promise: with the internet gone
  // at that moment the script still ended well, and the browser installed a worker with nothing in it, which kept the new version away.
  inlineWorkboxRuntime: true,
  // The push and notification-click handlers (ADR-050, public/push-sw.js) and the offline shell (public/offline-sw.js: every page, the
  // saving of the build's files and its readiness, ADR-150) run inside the generated worker. Both come in one file named by its
  // content (offlineFiles above), imported first so its fetch listener answers before workbox's.
  importScripts: WORKER_SCRIPTS,
  // The build's own files are not precached: workbox fetches its list one file after the other, and offline-sw.js saves them (#1541).
  globPatterns: ['theme-init.js'],
  manifestTransforms: [
    async (entries) => ({
      manifest: entries,
      warnings: SHELL.size === 0 ? ['bms-offline-files found no entry script: the offline shell is empty'] : [],
    }),
  ],
  // No NavigationRoute of workbox's own: its createHandlerBoundToURL throws once the precache is gone (evicted or cleared)
  // while the worker stays, which showed Chrome's own offline page. offline-sw.js answers every page instead and never throws.
  navigateFallback: null,
  // API calls always go to the network; the service worker caches no staff data (ADR-009). Retail sales offline
  // keep their own copy in IndexedDB (ADR-067, frontend/src/offline/). Member read caches arrive with the member area.
  // The manifest and icons of the business (ADR-066) are under /api/ too, so they always come from the network.
  navigateFallbackDenylist: [/^\/api\//, /^\/healthz/, /^\/readyz/, /^\/version/],
};

export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        entryFileNames: `assets/[name]-[hash]${SALT}.js`,
        chunkFileNames: ({ name }) => `assets/${scriptName(name)}-[hash]${SALT}.js`,
        assetFileNames: ({ names }) => `assets/${BLOCKED_WORDS.test(names[0] ?? '') ? 'part' : '[name]'}-[hash]${SALT}[extname]`,
      },
    },
  },
  plugins: [
    react(),
    helpCorpus(),
    offlineFiles(),
    VitePWA({
      registerType: 'autoUpdate',
      // The app is installable (ADR-050). Its manifest is the business's own, served by the API at
      // /api/v1/branding/app/manifest.webmanifest with icons drawn from the business's logo (ADR-066), and index.html
      // links it, so the plugin writes and injects no manifest of its own. The BMS icons stay here as the fallback the
      // API points to for a business with no logo.
      includeAssets: [
        'icon.svg',
        'icons/apple-touch-icon.png',
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/icon-maskable-192.png',
        'icons/icon-maskable-512.png',
        'theme-init.js',
        'update-cover.css',
        // The pictures of the help articles (issue #598) are saved at run time since issue #1053 (offline-files.json, ADR-150),
        // so How do I...? still works offline once the app has saved itself, without one picture failing the install.
      ],
      manifest: false,
      workbox: WORKER_FILE,
    }),
  ],
  server: {
    port: 5173,
    proxy: {
      '/api': api,
      '/healthz': api,
      '/readyz': api,
      '/version': api,
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/test-utils/fixed-day.ts', 'src/test-utils/reset-address.ts', 'src/test-utils/no-bar-wait.ts', 'src/test-utils/let-timers-finish.ts'],
  },
});

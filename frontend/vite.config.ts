/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin, type Rollup } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { screenRoutes } from './src/app/screen-routes';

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

// The offline shell (issue #1053, ADR-150). The service worker precaches only what a cold start needs before any screen opens:
// index.html, the entry scripts with every script they import at once and their CSS (SHELL, filled while the bundle is
// written), the icons and the worker's own scripts. One dropped file of a weak link fails a whole install, so the hundreds of
// screen files and the help pictures are no longer in it: they are listed in offline-files.json, which the precache holds,
// and public/offline-sw.js saves them (during an update's install, and in the background after a first install) and says when
// the build is ready for offline. `required` are the scripts and styles of the staff screens; `optional` the fonts, the help
// pictures (with a content hash in the query, so a changed picture is fetched again) and the areas a business's staff never
// open on their phone (the platform console, the member area, the style guide), welcome but never what readiness waits for.
const SHELL = new Set<string>();
const HELP_PICTURES = fileURLToPath(new URL('./public/help/', import.meta.url));
const NOT_STAFF = /\/src\/areas\/(platform|member|style)\//;

export function offlineFiles(): Plugin {
  return {
    name: 'bms-offline-files',
    apply: 'build',
    // After Vite's own CSS and HTML steps, so the bundle it reads is final (a chunk holding only CSS is gone by then).
    enforce: 'post',
    generateBundle(_options, bundle) {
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
      const elsewhere = (n: string) => {
        const chunk = chunks.get(n);
        return chunk !== undefined && chunk.moduleIds.length > 0 && chunk.moduleIds.every((id) => NOT_STAFF.test(id));
      };
      const scripts = names.filter((n) => /\.(js|css)$/.test(n) && !SHELL.has(n));
      const required = scripts.filter((n) => !elsewhere(n));
      const pictures = readdirSync(HELP_PICTURES)
        .filter((n) => n.endsWith('.webp'))
        .sort()
        .map((n) => `help/${n}?v=${createHash('sha256').update(readFileSync(HELP_PICTURES + n)).digest('hex').slice(0, 8)}`);
      const optional = [...scripts.filter(elsewhere), ...names.filter((n) => /\.woff2?$/.test(n)), ...pictures];
      const shell = [...SHELL].sort();
      const build = createHash('sha256').update(JSON.stringify([shell, required, optional])).digest('hex').slice(0, 16);
      this.emitFile({ type: 'asset', fileName: 'offline-files.json', source: JSON.stringify({ build, shell, required, optional }) });
      // The worker learns its own build from a script it imports at install (kept with it for its whole life), and checks the
      // page it saves as its shell is of that build by the mark in the page itself: old and new workers share one precache.
      this.emitFile({ type: 'asset', fileName: 'offline-build.js', source: `self.BMS_BUILD = ${JSON.stringify(build)};\n` });
      // What an open app asks the server: the build it serves now (issue #1425). Never precached, never cached.
      this.emitFile({ type: 'asset', fileName: 'app-build.json', source: JSON.stringify({ build }) });
      // Which files each screen needs, so an app opened after a release goes to the new build only once its screen is there whole.
      const at = (file: string) => fileURLToPath(new URL(file, new URL('./src/app/', import.meta.url)));
      const plain = (id: string | null) => id?.replace(/\.tsx?$/, '');
      // Its own chunk, or the shared one that took it in.
      const chunkOf = (module: string) =>
        [...chunks.values()].find((c) => plain(c.facadeModuleId) === module) ?? [...chunks.values()].find((c) => c.moduleIds.some((id) => plain(id) === module));
      const needs = (start: Rollup.OutputChunk[]) => {
        const all = new Set<string>();
        const walk = (name: string) => {
          const chunk = chunks.get(name);
          if (!chunk || all.has(name)) return;
          all.add(name);
          for (const css of chunk.viteMetadata?.importedCss ?? []) all.add(css);
          chunk.imports.forEach(walk);
        };
        start.forEach((chunk) => walk(chunk.fileName));
        return all;
      };
      const router = at('router.tsx');
      const entries = [...chunks.values()].filter((c) => c.isEntry);
      // What the start itself loads beside the router's screens (the main address's profile, the worker's registration).
      const beside = entries
        .flatMap((c) => c.moduleIds)
        .filter((id) => id !== router)
        .flatMap((id) => this.getModuleInfo(id)?.dynamicallyImportedIds ?? [])
        .flatMap((id) => chunkOf(plain(id) ?? '') ?? []);
      const always = needs([...entries, ...beside]);
      const screens = screenRoutes(readFileSync(router, 'utf8')).flatMap(({ path, files }) => {
        const own = files.map((file) => chunkOf(at(file)));
        // A screen whose file is not found is left out: its address then opens the saved version.
        return own.every((c) => c !== undefined) ? [[path, [...needs(own)].filter((n) => !always.has(n))] as const] : [];
      });
      const listed = [...new Set([...always, ...screens.flatMap(([, names]) => names)])].sort();
      const place = new Map(listed.map((n, i) => [n, i]));
      const numbers = (names: Iterable<string>) => [...names].map((n) => place.get(n));
      this.emitFile({
        type: 'asset',
        fileName: 'screen-files.json',
        source: JSON.stringify({ build, files: listed, always: numbers(always), screens: Object.fromEntries(screens.map(([path, names]) => [path, numbers(names)])) }),
      });
      const page = bundle['index.html'];
      if (page?.type === 'asset') page.source = String(page.source).replace('<head>', `<head>\n    <meta name="bms-build" content="${build}" />`);
    },
  };
}

// A second build with other file names, for the real-browser test of a deploy (offline-cold-start.sw.test.ts, issue #1053): CI
// builds dist-next with BMS_BUILD_SALT=next, so every script and style is a new file, as after a real deploy. Unset, nothing changes.
const SALT = process.env.BMS_BUILD_SALT ? `-${process.env.BMS_BUILD_SALT}` : '';

export default defineConfig({
  ...(SALT && {
    build: {
      rollupOptions: {
        output: {
          entryFileNames: `assets/[name]-[hash]${SALT}.js`,
          chunkFileNames: `assets/[name]-[hash]${SALT}.js`,
          assetFileNames: `assets/[name]-[hash]${SALT}[extname]`,
        },
      },
    },
  }),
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
        'push-sw.js',
        'offline-sw.js',
        'theme-init.js',
        // The pictures of the help articles (issue #598) are saved at run time since issue #1053 (offline-files.json, ADR-150),
        // so How do I...? still works offline once the app has saved itself, without one picture failing the install.
      ],
      manifest: false,
      workbox: {
        // The push and notification-click handlers (ADR-050) live in public/push-sw.js and run inside the generated worker; the
        // offline shell's navigations, the run-time saving of the build's files and its readiness in public/offline-sw.js
        // (issue #1053, ADR-150), imported first so its fetch listener answers before workbox's; offline-build.js names the build.
        importScripts: ['offline-build.js', 'offline-sw.js', 'push-sw.js'],
        // Only the shell is precached (offlineFiles above); offline-files.json lists the rest and is versioned with it.
        globPatterns: ['**/*.{js,css,html}', 'offline-files.json'],
        manifestTransforms: [
          async (entries) => ({
            manifest: entries.filter((e) => !/^assets\//.test(e.url) || SHELL.has(e.url)),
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
      },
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
    setupFiles: ['src/test-utils/reset-address.ts'],
  },
});

// The installed app opens with no network (issue #1053, ADR-150, NFR-OFF-01). The generated service worker loads this file
// with importScripts (vite.config.ts, workbox.importScripts) before it sets up its own precache, so the fetch listener below
// runs first and answers what it handles on its own (stopImmediatePropagation), leaving the rest to workbox.
//
// The precache holds only the small shell: index.html, the entry scripts and their CSS, the icons and offline-files.json,
// so one dropped file of a weak link never fails the install of the whole app. Every other file of the build (the screens'
// scripts and styles, the fonts, the help pictures) is listed in offline-files.json and saved here at run time, cache first:
// a file a screen fetched is kept, and once the worker is active it saves the rest of the list in the background ("saving
// for offline"), then marks the build ready. A navigation never throws: the precached shell, else the network, else a plain
// page of this worker's own that says what is saved on the phone.

const BMS_ASSETS = 'bms-assets';
const BMS_STATUS = 'bms-offline-status';
const BMS_READY_KEY = '/__bms-offline-ready';
const BMS_PREVIOUS_KEY = '/__bms-offline-previous';
const BMS_CONFIG = '/app-config.json';
// About two builds' worth of screen files, fonts and help pictures: the current build and the one an open page may still run.
const BMS_ASSETS_MAX = 1500;
// A navigation with no saved shell waits this long for the network before the worker's own page (ADR-146's read deadline).
const BMS_NAVIGATION_MS = 6000;
const BMS_CONFIG_MS = 4000;
const BMS_SAVE_PARALLEL = 4;
const BMS_NOT_PAGES = [/^\/api\//, /^\/healthz/, /^\/readyz/, /^\/version/];

/** A file of the precache (workbox keeps index.html under a revision query, so the query is ignored). */
async function bmsPrecached(path) {
  for (const name of await caches.keys()) {
    if (!name.startsWith('workbox-precache')) continue;
    const hit = await (await caches.open(name)).match(path, { ignoreSearch: true });
    if (hit) return hit;
  }
  return undefined;
}

/** fetch with a deadline: past it the answer is abandoned, never aborted, as the app's own client does (ADR-146). */
function bmsFetch(request, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new TypeError('no answer in time')), ms);
    fetch(request).then(
      (response) => {
        clearTimeout(timer);
        resolve(response);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Reads what the app saved on this phone (frontend/src/offline/store.ts), never creating the database when it is not there. */
async function bmsSaved() {
  try {
    if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return null;
    if (!(await indexedDB.databases()).some((d) => d.name === 'bms-offline')) return null;
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open('bms-offline');
      // A database that did not exist is never created here: the app's own upgrade must make its stores.
      r.onupgradeneeded = () => r.transaction.abort();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      if (!db.objectStoreNames.contains('kv') || !db.objectStoreNames.contains('outbox')) return null;
      const ask = (store, work) =>
        new Promise((resolve, reject) => {
          const r = work(db.transaction(store, 'readonly').objectStore(store));
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
      const host = self.location.host;
      const person = await ask('kv', (s) => s.get(`last:${host}`));
      if (!person) return { person: null };
      const scope = `${host}|${person}`;
      const profile = await ask('kv', (s) => s.get(`profile:${scope}`));
      const catalogue = await ask('kv', (s) => s.get(`catalogue:${scope}`));
      const waiting = await ask('outbox', (s) => s.index('scope').count(scope));
      return { person, profile, catalogue, waiting };
    } finally {
      db.close();
    }
  } catch (e) {
    return null;
  }
}

function bmsEscape(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function bmsWhen(iso) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return at.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** The worker's own page when neither the saved shell nor the network can open the app: plain words, no script. */
async function bmsOfflinePage(url) {
  const saved = await bmsSaved();
  const lines = [];
  if (saved && saved.profile) {
    const me = saved.profile;
    lines.push(`Signed in: ${bmsEscape(me.full_name || 'you')}`);
    const shop = Array.isArray(me.branches) ? me.branches.find((b) => b && b.id === me.default_branch_id) : null;
    if (shop && shop.name) lines.push(`Shop: ${bmsEscape(shop.name)}`);
    if (saved.catalogue && saved.catalogue.pricesAsOf) lines.push(`Items and prices saved ${bmsEscape(bmsWhen(saved.catalogue.pricesAsOf))}`);
    const waiting = Number(saved.waiting) || 0;
    lines.push(
      waiting === 0
        ? 'No sales waiting to send.'
        : `${waiting === 1 ? '1 sale is' : `${waiting} sales are`} waiting on this phone. They are safe and send when the app opens with the internet.`,
    );
  }
  const savedPart =
    lines.length > 0
      ? `<h2>Saved on this phone</h2><ul>${lines.map((l) => `<li>${l}</li>`).join('')}</ul>`
      : '<p>Nothing of yours is saved on this phone yet.</p>';
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>No internet</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; padding: 24px 16px; font: 16px/1.5 system-ui, sans-serif; background: #ffffff; color: #1b1f24; }
main { max-width: 32rem; margin: 0 auto; }
h1 { font-size: 1.5rem; margin: 0 0 8px; }
h2 { font-size: 1.1rem; margin: 24px 0 8px; }
ul { padding-left: 1.2rem; }
a.button { display: inline-block; margin-top: 16px; padding: 12px 20px; border-radius: 8px; background: #0077b6; color: #ffffff; text-decoration: none; font-weight: 600; }
@media (prefers-color-scheme: dark) { body { background: #111418; color: #e8eaed; } }
</style></head>
<body><main>
<h1>No internet</h1>
<p>The app's own files are not on this phone right now (the phone cleared them), so it cannot open until the internet is back. Nothing you saved is lost.</p>
${savedPart}
<p>Turn on mobile data or Wi-Fi, then tap Try again. The app then saves itself on this phone again for the next time.</p>
<a class="button" href="${bmsEscape(url)}">Try again</a>
</main></body></html>`;
  return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

async function bmsNavigate(request) {
  try {
    const shell = await bmsPrecached('/index.html');
    if (shell) return shell;
  } catch (e) {
    // The cache could not be read; the network or the worker's own page answers instead.
  }
  try {
    return await bmsFetch(request, BMS_NAVIGATION_MS);
  } catch (e) {
    return bmsOfflinePage(request.url);
  }
}

/** A file of the build, cache first: the precache or the saved files, else the network, kept for next time. */
async function bmsAsset(request) {
  try {
    const hit = await caches.match(request, { ignoreSearch: true, ignoreVary: true });
    if (hit) return hit;
  } catch (e) {
    // Fall through to the network.
  }
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') {
    const copy = response.clone();
    caches
      .open(BMS_ASSETS)
      .then((cache) => cache.put(request, copy))
      .catch(() => {});
  }
  return response;
}

/** The host configuration (ADR-018), network first, else the copy kept from the last answer. */
async function bmsConfig(request) {
  try {
    const response = await bmsFetch(request, BMS_CONFIG_MS);
    if (response.ok) {
      const copy = response.clone();
      caches
        .open(BMS_STATUS)
        .then((cache) => cache.put(BMS_CONFIG, copy))
        .catch(() => {});
    }
    return response;
  } catch (e) {
    const kept = await caches.match(BMS_CONFIG, { cacheName: BMS_STATUS }).catch(() => undefined);
    if (kept) return kept;
    throw e;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    if (BMS_NOT_PAGES.some((pattern) => pattern.test(url.pathname))) return;
    event.respondWith(bmsNavigate(request));
    event.stopImmediatePropagation();
    return;
  }
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/help/')) {
    event.respondWith(bmsAsset(request));
    event.stopImmediatePropagation();
    return;
  }
  if (url.pathname === BMS_CONFIG) {
    event.respondWith(bmsConfig(request));
    event.stopImmediatePropagation();
  }
});

/** Drops saved files of builds older than the previous one, then the oldest beyond BMS_ASSETS_MAX. */
async function bmsPrune(cache, keep) {
  const keys = await cache.keys();
  let left = keys.length;
  for (const key of keys) {
    if (!keep.has(new URL(key.url).pathname)) {
      await cache.delete(key);
      left -= 1;
    }
  }
  if (left <= BMS_ASSETS_MAX) return;
  for (const key of await cache.keys()) {
    if (left <= BMS_ASSETS_MAX) break;
    await cache.delete(key);
    left -= 1;
  }
}

let bmsSaving = null;

/**
 * Saves every file offline-files.json lists that is not saved yet, a few at a time, and marks the build ready for offline
 * once every script and style is saved (the help pictures and fonts are welcome but never required). Runs once at a time.
 */
function bmsSaveForOffline() {
  if (bmsSaving) return bmsSaving;
  bmsSaving = (async () => {
    const listed = await bmsPrecached('/offline-files.json');
    if (!listed) return false;
    const files = await listed.json();
    const required = (files.required || []).map((p) => `/${p}`);
    const optional = (files.optional || []).map((p) => `/${p}`);
    const cache = await caches.open(BMS_ASSETS);
    const status = await caches.open(BMS_STATUS);
    let missing = 0;
    const queue = [...required.map((path) => [path, true]), ...optional.map((path) => [path, false])];
    const worker = async () => {
      for (;;) {
        const next = queue.shift();
        if (!next) return;
        const [path, needed] = next;
        try {
          if (await caches.match(path, { ignoreSearch: true, ignoreVary: true })) continue;
          const response = await fetch(path, { cache: 'no-cache' });
          if (response.ok) await cache.put(path, response);
          else if (needed) missing += 1;
        } catch (e) {
          if (needed) missing += 1;
        }
      }
    };
    await Promise.all(Array.from({ length: BMS_SAVE_PARALLEL }, worker));
    const json = (key) => status.match(key).then((r) => (r ? r.json() : null)).catch(() => null);
    const ready = await json(BMS_READY_KEY);
    const previous = await json(BMS_PREVIOUS_KEY);
    // The build saved until now becomes the previous one once this build is saved: its files stay, since an open page may still
    // run it until its safe moment to update (ADR-088). Anything older goes.
    const earlier = ready && ready.build !== files.build ? ready : previous;
    const keep = new Set([...required, ...optional, ...((earlier && earlier.files) || [])]);
    await bmsPrune(cache, keep);
    if (missing > 0) return false;
    if (ready && ready.build !== files.build) await status.put(BMS_PREVIOUS_KEY, new Response(JSON.stringify({ build: ready.build, files: ready.files || [] })));
    const savedAt = ready && ready.build === files.build ? ready.savedAt : new Date().toISOString();
    await status.put(BMS_READY_KEY, new Response(JSON.stringify({ build: files.build, savedAt, files: [...required, ...optional] })));
    return true;
  })()
    .catch(() => false)
    .then(async (ok) => {
      bmsSaving = null;
      for (const client of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
        client.postMessage({ type: 'BMS_OFFLINE_SAVED', ok });
      }
      return ok;
    });
  return bmsSaving;
}

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'BMS_SAVE_FOR_OFFLINE') event.waitUntil(bmsSaveForOffline());
});

// A newly active worker starts saving at once; the app also asks (frontend/src/offline/ready.ts), which keeps the worker alive
// for it. Never inside the activate event's waitUntil: the page's requests wait for activation to finish.
self.addEventListener('activate', () => {
  bmsSaveForOffline();
});

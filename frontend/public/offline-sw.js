// The installed app opens with no network (issue #1053, ADR-150, NFR-OFF-01). The generated service worker loads this file
// with importScripts (vite.config.ts, workbox.importScripts) after offline-build.js, which names this worker's own build
// (self.BMS_BUILD), and before workbox sets up its own precache, so the fetch listener below runs first and answers what it
// handles on its own (stopImmediatePropagation), leaving the rest to workbox.
//
// Each build keeps its own files in a cache of its own, `bms-assets-<build>`: its index.html (checked to be of this build by
// the mark vite.config.ts writes into it), its offline-files.json (the list of every file of the build) and every file the
// list names. Old and new workers share workbox's one precache, so the shell a worker serves comes from its own build's cache:
// - an update's install saves its build's files before the new worker may take over: an update whose staff screens cannot all
//   be saved fails its install, and the worker already there keeps serving its own complete build;
// - after a first install, with nothing there before, the save goes on in the background (a shell that opens beats none);
// - whenever the app asks (every start, back online, a new worker) and after the phone cleared the caches, what is missing is
//   saved again, the shell first, then the build is marked ready.
// A navigation never throws: the build's own shell, else the precache's (a first install), else the network, else a plain
// page of this worker's own that says what is saved on the phone.

const BMS_BUILD = self.BMS_BUILD || '';
const BMS_ASSETS = 'bms-assets-';
const BMS_OWN = BMS_ASSETS + BMS_BUILD;
const BMS_STATUS = 'bms-offline-status';
const BMS_READY_KEY = '/__bms-offline-ready';
const BMS_ACTIVE_KEY = '/__bms-offline-active';
const BMS_BUILDS_KEY = '/__bms-offline-builds';
const BMS_CONFIG = '/app-config.json';
// A navigation with no saved shell waits this long for the network before the worker's own page (ADR-146's read deadline).
const BMS_NAVIGATION_MS = 6000;
const BMS_CONFIG_MS = 4000;
const BMS_SAVE_PARALLEL = 4;
const BMS_NOT_PAGES = [/^\/api\//, /^\/healthz/, /^\/readyz/, /^\/version/];

/** A file of workbox's precache (index.html is kept under a revision query, so the query is ignored). */
async function bmsPrecached(path) {
  for (const name of await caches.keys()) {
    if (!name.startsWith('workbox-precache')) continue;
    const hit = await (await caches.open(name)).match(path, { ignoreSearch: true });
    if (hit) return hit;
  }
  return undefined;
}

/** Every file of a list to save: the shell's own scripts and styles and the required files are needed, the rest welcome. */
function bmsEntries(files) {
  const needed = [...(files.shell || []).filter((p) => p.startsWith('assets/')), ...(files.required || [])];
  return [...needed.map((p) => [`/${p}`, true]), ...(files.optional || []).map((p) => [`/${p}`, false])];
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

/** A file worth keeping as a build's file: answered, and not the single-page fallback answering for a file that is not there. */
function bmsKeepable(response, path) {
  if (!response || !response.ok || response.type !== 'basic') return false;
  const type = response.headers.get('Content-Type') || '';
  return !(type.includes('text/html') && !path.endsWith('.html'));
}

/**
 * Saves into `cache` every entry not in it yet: a copy of the same file from another cache (an unchanged hashed file, a help
 * picture of the same content hash), else the network, tried twice. Returns how many needed files could not be saved.
 */
async function bmsSaveInto(cache, entries, parallel = BMS_SAVE_PARALLEL, until = Infinity) {
  let missing = 0;
  const queue = [...entries];
  const worker = async () => {
    for (;;) {
      const next = queue.shift();
      if (!next) return;
      const [path, needed] = next;
      if (Date.now() >= until) {
        if (needed) missing += 1;
        return;
      }
      try {
        if (await cache.match(path)) continue;
        const kept = await caches.match(path);
        if (kept) {
          await cache.put(path, kept);
          continue;
        }
        let response = await fetch(path, { cache: 'no-cache', priority: 'low' }).catch(() => null);
        if (!bmsKeepable(response, path)) response = await fetch(path, { cache: 'no-cache' }).catch(() => null);
        if (bmsKeepable(response, path)) await cache.put(path, response);
        else if (needed) missing += 1;
      } catch (e) {
        if (needed) missing += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  return missing;
}

async function bmsStatus(key) {
  try {
    const r = await (await caches.open(BMS_STATUS)).match(key);
    return r ? await r.json() : null;
  } catch (e) {
    return null;
  }
}

async function bmsPutStatus(key, value) {
  await (await caches.open(BMS_STATUS)).put(key, new Response(JSON.stringify(value)));
}

/** Notes a build as seen, in order, so a prune never removes the cache of a newer build still installing. */
async function bmsNoteBuild() {
  const builds = (await bmsStatus(BMS_BUILDS_KEY)) || [];
  if (builds[builds.length - 1] === BMS_BUILD) return;
  await bmsPutStatus(BMS_BUILDS_KEY, [...builds.filter((b) => b !== BMS_BUILD), BMS_BUILD].slice(-10));
}

/**
 * Puts this build's index.html and offline-files.json into its own cache when they are not there, from the network, each
 * checked to be of this build. False when they could not be had (no network, or the server already serves a newer build).
 */
async function bmsEnsureShell(cache) {
  if ((await cache.match('/index.html')) && (await cache.match('/offline-files.json'))) return true;
  try {
    const [page, listed] = await Promise.all([fetch('/index.html', { cache: 'no-cache' }), fetch('/offline-files.json', { cache: 'no-cache' })]);
    if (!bmsKeepable(page, '/index.html') || !bmsKeepable(listed, '/offline-files.json')) return false;
    const text = await page.clone().text();
    const files = await listed.clone().json();
    if (files.build !== BMS_BUILD || !text.includes(`name="bms-build" content="${BMS_BUILD}"`)) {
      // The server serves another build: a newer worker is what the phone needs now.
      self.registration.update().catch(() => {});
      return false;
    }
    await cache.put('/index.html', page);
    await cache.put('/offline-files.json', listed);
    return true;
  } catch (e) {
    return false;
  }
}

/** This build's list of files, from its own cache. */
async function bmsOwnList(cache) {
  try {
    const listed = await cache.match('/offline-files.json');
    return listed ? await listed.json() : null;
  } catch (e) {
    return null;
  }
}

// An update's install saves its build's files before it may take over (ADR-150 decision 2). Registered before workbox's own
// install listener; both run, and the install ends when both are done.
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const updating = Boolean(self.registration.active);
      const cache = await caches.open(BMS_OWN);
      await bmsNoteBuild();
      const files = (await bmsEnsureShell(cache)) ? await bmsOwnList(cache) : null;
      if (!files) {
        if (updating) throw new Error('the shell of the new build could not be saved; the build on the phone stays');
        return;
      }
      const missing = await bmsSaveInto(cache, bmsEntries(files));
      if (missing > 0 && updating) throw new Error(`${missing} files of the new build could not be saved; the build on the phone stays`);
    })(),
  );
});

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

let bmsSaving = null;

/**
 * Saves what is missing of this build (its shell first, after a cleared cache too), drops the caches of builds older than
 * the previous one, and marks the build ready for offline once every needed file is saved. Runs once at a time; tells every
 * open page when it is done.
 */
function bmsSaveForOffline() {
  if (bmsSaving) return bmsSaving;
  bmsSaving = (async () => {
    await bmsPutStatus(BMS_ACTIVE_KEY, { build: BMS_BUILD });
    const cache = await caches.open(BMS_OWN);
    if (!(await bmsEnsureShell(cache))) return false;
    const files = await bmsOwnList(cache);
    if (!files) return false;
    await bmsNoteBuild();
    const missing = await bmsSaveInto(cache, bmsEntries(files));
    const ready = await bmsStatus(BMS_READY_KEY);
    const builds = (await bmsStatus(BMS_BUILDS_KEY)) || [];
    // Kept: this build, the one saved before it (an open page may still run it until its safe moment, ADR-088) and any build
    // seen after this one (a newer worker installing now). Anything older goes.
    const keep = new Set([BMS_BUILD, ...builds.slice(builds.indexOf(BMS_BUILD) + 1)]);
    const previous = ready && ready.build !== BMS_BUILD ? ready.build : ready && ready.previous;
    if (previous) keep.add(previous);
    for (const name of await caches.keys()) {
      if (name.startsWith(BMS_ASSETS) && !keep.has(name.slice(BMS_ASSETS.length))) await caches.delete(name);
    }
    if (missing > 0) return false;
    const savedAt = ready && ready.build === BMS_BUILD ? ready.savedAt : new Date().toISOString();
    await bmsPutStatus(BMS_READY_KEY, { build: BMS_BUILD, savedAt, previous: previous || null });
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

// Opening the app after a release shows the new version the first time (issue #1425, ADR-088 decision 6). The page that just opened
// finds out the server has another build and asks this worker for it. Its index.html, its screen-files.json (which files each
// screen needs) and every file of the opened screen are saved in a cache apart, `bms-next-<build>`, and only then is the page told
// to load again. From then on that address, and any other whose files are all there, opens the new build while there is a network;
// everything else, and every open offline, is still this worker's own complete build until the new build's worker takes over.
const BMS_NEXT = 'bms-next-';
const BMS_OPENED_KEY = '/__bms-next-opened';
// More at a time than an install: a person is waiting for these.
const BMS_OPEN_PARALLEL = 12;

const bmsMark = (build) => `name="bms-build" content="${build}"`;
const bmsAddress = (url) => {
  const { pathname, search } = new URL(url);
  return pathname + search;
};

/** The files `url`'s screen needs beyond the page's own, or null for an address the build does not name. */
function bmsScreen(listed, url) {
  const parts = new URL(url).pathname.replace(/\/+$/, '').split('/');
  const fits = (path) => {
    const own = path.replace(/\/+$/, '').split('/');
    return own.length === parts.length && own.every((p, i) => p === parts[i] || (p.startsWith('$') && parts[i] !== ''));
  };
  const found = Object.keys(listed.screens).filter(fits);
  // An address written out comes before one with a parameter in its place.
  found.sort((a, b) => a.split('$').length - b.split('$').length);
  return found.length > 0 ? listed.screens[found[0]].map((n) => `/${listed.files[n]}`) : null;
}

/** The page of `build` and its list, saved together; null when the server answers another build. */
async function bmsNextList(cache, build) {
  const kept = await cache.match('/screen-files.json');
  if (kept && (await cache.match('/index.html'))) return kept.json();
  const [page, list] = await Promise.all([fetch('/index.html', { cache: 'no-cache' }), fetch('/screen-files.json', { cache: 'no-cache' })]);
  if (!bmsKeepable(page, '/index.html') || !bmsKeepable(list, '/screen-files.json')) return null;
  const listed = await list.clone().json();
  if (listed.build !== build || !(await page.clone().text()).includes(bmsMark(build))) return null;
  await cache.put('/index.html', page);
  await cache.put('/screen-files.json', list);
  return listed;
}

/** Saves what `urls` need of `build`, asking for nothing more past `until`; false when any is missing. What came stays for the next try. */
async function bmsPrepareBuild(build, urls, until) {
  if (!/^[0-9a-f]{16}$/.test(build)) return false;
  // This worker is the new build's own: it took over while the page asked.
  if (build === BMS_BUILD) return Boolean(await (await caches.open(BMS_OWN)).match('/index.html'));
  const cache = await caches.open(BMS_NEXT + build);
  const listed = await bmsNextList(cache, build);
  if (!listed) return false;
  const screens = urls.map((url) => bmsScreen(listed, url));
  if (screens.includes(null)) return false;
  const files = new Set([...listed.always.map((n) => `/${listed.files[n]}`), ...screens.flat()]);
  return (await bmsSaveInto(cache, [...files].map((path) => [path, true]), BMS_OPEN_PARALLEL, until)) === 0;
}

/** Notes that `url` was opened on `build`; a build prepared before it goes. */
async function bmsOpened(build, url) {
  const cache = await caches.open(BMS_NEXT + build);
  const kept = await cache.match(BMS_OPENED_KEY);
  const urls = kept ? await kept.json() : [];
  await cache.put(BMS_OPENED_KEY, new Response(JSON.stringify([...new Set([...urls, bmsAddress(url)])].slice(-50))));
  for (const name of await caches.keys()) if (name.startsWith(BMS_NEXT) && name !== BMS_NEXT + build) await caches.delete(name);
}

/** The new build's page for `url`, when it was opened there or holds all its files; undefined offline and before any was opened. */
async function bmsNextPage(url) {
  if (self.navigator && self.navigator.onLine === false) return undefined;
  for (const name of await caches.keys()) {
    if (!name.startsWith(BMS_NEXT) || name === BMS_NEXT + BMS_BUILD) continue;
    const cache = await caches.open(name);
    const opened = await cache.match(BMS_OPENED_KEY);
    if (!opened) continue;
    if ((await opened.json()).includes(bmsAddress(url))) return cache.match('/index.html');
    // The main address only leads elsewhere, to a screen it does not name.
    if (/^\/(staff\/?)?$/.test(new URL(url).pathname)) continue;
    const files = bmsScreen(await (await cache.match('/screen-files.json')).json(), url);
    if (files && (await Promise.all(files.map((path) => cache.match(path)))).every(Boolean)) return cache.match('/index.html');
  }
  return undefined;
}

/** The next loads are this worker's own complete build again; false when it has none to open. */
async function bmsOpenSaved() {
  for (const name of await caches.keys()) if (name.startsWith(BMS_NEXT)) await (await caches.open(name)).delete(BMS_OPENED_KEY);
  return Boolean(await (await caches.open(BMS_OWN)).match('/index.html'));
}

async function bmsNavigate(event) {
  try {
    const next = await bmsNextPage(event.request.url);
    if (next) return next;
  } catch (e) {
    // The build already saved opens instead.
  }
  try {
    const shell = (await (await caches.open(BMS_OWN)).match('/index.html')) || (await bmsPrecached('/index.html'));
    if (shell) return shell;
  } catch (e) {
    // The cache could not be read; the network or the worker's own page answers instead.
  }
  try {
    const page = await bmsFetch(event.request, BMS_NAVIGATION_MS);
    // The phone cleared the caches: this start, with the network, saves the app again.
    if (bmsKeepable(page, '/index.html')) event.waitUntil(bmsSaveForOffline());
    return page;
  } catch (e) {
    return bmsOfflinePage(event.request.url);
  }
}

/** A file of the build, cache first: this build's own copy, else any cache, else the network, kept for next time. */
async function bmsAsset(request) {
  const path = new URL(request.url).pathname;
  let own = null;
  try {
    own = await caches.open(BMS_OWN);
    const mine = await own.match(request, { ignoreSearch: true, ignoreVary: true });
    if (mine) return mine;
    const hit = await caches.match(request, { ignoreSearch: true, ignoreVary: true });
    if (hit) return hit;
  } catch (e) {
    // Fall through to the network.
  }
  const response = await fetch(request);
  if (own && path.startsWith('/assets/') && bmsKeepable(response, path)) {
    const copy = response.clone();
    own.put(request, copy).catch(() => {});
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
    event.respondWith(bmsNavigate(event));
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

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'BMS_SAVE_FOR_OFFLINE') event.waitUntil(bmsSaveForOffline());
  const port = event.ports && event.ports[0];
  if (!event.data || !port) return;
  if (event.data.type === 'BMS_WHICH_BUILD') port.postMessage({ build: BMS_BUILD });
  if (event.data.type === 'BMS_OPEN_SAVED') event.waitUntil(bmsOpenSaved().catch(() => false).then((ok) => port.postMessage({ ok })));
  if (event.data.type === 'BMS_OPEN_BUILD') {
    const { build, urls, within } = event.data;
    const until = Date.now() + Number(within);
    event.waitUntil(
      bmsPrepareBuild(String(build), urls, until)
        .then(async (ok) => {
          // Too late for the page that asked: it opened the saved build and must not be handed the new one behind its back. What
          // was saved is there for the next open.
          if (!ok || Date.now() >= until) return false;
          if (build !== BMS_BUILD) await bmsOpened(build, urls[0]);
          return true;
        })
        .catch(() => false)
        .then((ok) => port.postMessage({ ok })),
    );
  }
});

// A newly active worker says which build is active and saves what is missing. Not inside the activate event's waitUntil: the
// page's requests wait for activation to finish. An update saved everything during its install already; after a first install
// every open page also asks (frontend/src/offline/ready.tsx), which keeps the worker alive for it.
self.addEventListener('activate', () => {
  bmsSaveForOffline();
  // What was opened ahead of this worker, whichever build it was, is not needed any more: this one is saved whole.
  caches
    .keys()
    .then((names) => Promise.all(names.filter((name) => name.startsWith(BMS_NEXT)).map((name) => caches.delete(name))))
    .catch(() => {});
});
